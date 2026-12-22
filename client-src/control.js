/**
 * Panel controller: workspace/session sync, polling, and operation runner.
 * Shared by the sidebar entry button and the overlay panel.
 */
const { setState, getState, resetWorkspace } = require('./store')
const { t } = require('./i18n')

let api = null
let pollTimer = null
let tabLoaders = {}   // tab -> loader fn
let statusRequest = 0
let diffRequest = 0
let lastBadgeAt = 0
let lastStatusAt = 0

const OPEN_POLL_MS = 2000
const BADGE_POLL_MS = 5000

function startController(gitApi) {
  api = gitApi
  if (pollTimer !== null) return
  pollTimer = setInterval(() => {
    try {
      tick()
    } catch { /* poller must never throw */ }
  }, 1000)
  if (pollTimer.unref) pollTimer.unref()
}

function getApi() {
  return api
}

/**
 * Apply a sessions snapshot (already selected via the useSessions hook in a
 * component) to the store: session id, workspace cwd, and running flag.
 * Called from effects only (never during render).
 */
function applySession(sessions) {
  const currentId = sessions.current
  const summary = currentId !== undefined ? sessions.byId[currentId] : undefined
  const cwd = typeof summary?.cwd === 'string' && summary.cwd !== '' ? summary.cwd : null
  const running = summary?.running === true
  const s = getState()
  if (s.sessionRunning !== running) setState({ sessionRunning: running })
  if (s.sessionId !== currentId || (cwd !== null && s.cwd !== cwd)) {
    if (cwd !== null && s.cwd !== cwd) {
      resetWorkspace(cwd, currentId ?? null)
      refreshCheck()
      refreshStatus()
      refreshRemotes()
      refreshTabData()
    } else if (cwd === null && s.cwd !== null) {
      resetWorkspace(null, currentId ?? null)
    } else if (currentId !== undefined && s.sessionId !== currentId) {
      setState({ sessionId: currentId })
    }
  }
}

/** Load the configured remotes for the current workspace. */
async function refreshRemotes() {
  const s = getState()
  if (!api || s.cwd === null) return
  try {
    const result = await api.remoteList(s.cwd)
    if (getState().cwd !== s.cwd) return
    setState({ remotes: result.remotes ?? [] })
  } catch {
    if (getState().cwd !== s.cwd) return
    setState({ remotes: [] })
  }
}

function tick() {
  const s = getState()
  if (s.cwd === null || s.check?.repo !== true) return
  if (s.busy) return
  const now = Date.now()
  if (s.open) {
    // status refresh while the panel is open: at most every 2s
    if (now - lastStatusAt < OPEN_POLL_MS) return
    lastStatusAt = now
    refreshStatus()
    if (s.tab === 'timeline') refreshTabData()
  } else if (now - lastBadgeAt >= BADGE_POLL_MS) {
    lastBadgeAt = now
    refreshStatus()
  }
}

async function refreshCheck() {
  const s = getState()
  if (!api || s.cwd === null) return
  try {
    const result = await api.check(s.cwd)
    if (getState().cwd !== s.cwd) return
    setState({ check: result })
    if (result.repo) refreshStatus()
  } catch (error) {
    if (getState().cwd !== s.cwd) return
    setState({ check: { repo: false, gitVersion: '', error: error.message } })
  }
}

async function refreshStatus(force = false) {
  const s = getState()
  if (!api || s.cwd === null || s.check?.repo !== true) return
  if (s.busy && !force) return
  const request = ++statusRequest
  const stale = () => request !== statusRequest || getState().cwd !== s.cwd
  try {
    const result = await api.status(s.cwd)
    if (stale()) return
    setState({ status: result, statusError: null })
  } catch (error) {
    if (stale()) return
    setState({ statusError: String(error?.message ?? error) })
  }
}

async function refreshDiff() {
  const s = getState()
  const selected = s.selected
  if (!api || s.cwd === null || selected === null) return
  const request = ++diffRequest
  const key = { ...selected }
  setState({ diff: { ...key, loading: true, error: null, data: null } })
  try {
    const result = selected.cat === true
      ? await api.cat(s.cwd, selected.path)
      : await api.diff(s.cwd, selected.path, selected.staged, null, selected.untracked)
    if (request !== diffRequest || s.cwd !== getState().cwd) return
    const current = getState()
    const cur = current.selected
    if (cur === null || cur.path !== selected.path || cur.staged !== selected.staged
      || cur.untracked !== selected.untracked || cur.cat !== selected.cat) return
    setState({ diff: { ...key, loading: false, error: null, data: result } })
  } catch (error) {
    if (request !== diffRequest || s.cwd !== getState().cwd) return
    const current = getState()
    const cur = current.selected
    if (cur === null || cur.path !== selected.path) return
    setState({ diff: { ...key, loading: false, error: String(error?.message ?? error), data: null } })
  }
}

function registerTabLoader(tab, load, errorKey) {
  let version = 0
  const loader = async (cwd) => {
    const request = ++version
    const current = () => request === version && getState().cwd === cwd && tabLoaders[tab] === loader
    try {
      const patch = await load(cwd)
      if (current()) setState({ ...patch, [errorKey]: null })
    } catch (error) {
      if (current()) setState({ [errorKey]: String(error?.message ?? error) })
    }
  }
  tabLoaders[tab] = loader
  refreshTabData()
  return () => { if (tabLoaders[tab] === loader) delete tabLoaders[tab] }
}

async function refreshTabData() {
  const s = getState()
  const loader = tabLoaders[s.tab]
  if (loader && s.cwd !== null && s.check?.repo === true) {
    try {
      await loader(s.cwd)
    } catch (error) {
      setState({ toast: { kind: 'error', text: String(error?.message ?? error) } })
    }
  }
}

/** Run one user operation: busy state, error toast, refresh afterwards. */
async function run(label, fn, refresh = true) {
  const s = getState()
  if (s.busy) {
    setState({ toast: { kind: 'warn', text: t('toast.busy') } })
    return false
  }
  setState({ busy: true, busyLabel: label })
  try {
    const result = await fn()
    if (s.cwd !== getState().cwd) return false
    if (result && result.output !== undefined && result.output !== '') {
      setState({ output: { title: label, text: result.output, expanded: !refresh } })
    }
    if (refresh) {
      await Promise.allSettled([refreshStatus(true), refreshDiff(), refreshTabData()])
    }
    return true
  } catch (error) {
    if (s.cwd !== getState().cwd) return false
    setState({
      toast: { kind: 'error', text: String(error?.message ?? error) },
      output: { title: label, text: String(error?.detail ?? error?.message ?? error) },
    })
    if (refresh) await Promise.allSettled([refreshStatus(true), refreshDiff(), refreshTabData()])
    return false
  } finally {
    if (s.cwd === getState().cwd) setState({ busy: false, busyLabel: '' })
  }
}

/** Ask a confirmation, then run the operation when confirmed. */
function confirmThen({ body, danger, action }) {
  setState({ confirm: { body, danger, action } })
}

/** Settle the open confirm dialog: run the stored action when ok=true. */
function settleConfirm(ok) {
  const s = getState()
  const confirm = s.confirm
  setState({ confirm: null })
  if (ok && confirm) {
    const action = confirm.action
    setTimeout(() => { action() }, 0)
  }
}

module.exports = {
  startController,
  getApi,
  applySession,
  refreshCheck,
  refreshStatus,
  refreshDiff,
  refreshRemotes,
  refreshTabData,
  registerTabLoader,
  run,
  confirmThen,
  settleConfirm,
}
