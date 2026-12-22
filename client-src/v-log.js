/**
 * Commit log view with per-commit revert action.
 */
const { h, ICONS, React } = require('./dom')
const { useStore, setState } = require('./store')
const { t } = require('./i18n')
const { run, confirmThen, getApi, registerTabLoader } = require('./control')

function timeAgo(at) {
  if (!at) return ''
  const delta = Date.now() / 1000 - at
  if (delta < 60) return `${Math.max(1, Math.round(delta))}s`
  if (delta < 3600) return `${Math.round(delta / 60)}m`
  if (delta < 86400) return `${Math.round(delta / 3600)}h`
  if (delta < 86400 * 30) return `${Math.round(delta / 86400)}d`
  return new Date(at * 1000).toLocaleDateString()
}

function LogView() {
  const [query, setQuery] = React.useState('')
  const [limit, setLimit] = React.useState(100)
  const logPath = useStore((s) => s.logPath)
  const commits = useStore((s) => s.commits)
  const logError = useStore((s) => s.logError)
  const cwd = useStore((s) => s.cwd)
  const busy = useStore((s) => s.busy)

  React.useEffect(() => registerTabLoader('log', async (w) => {
    const r = await getApi().log(w, limit, logPath)
    return { commits: r.commits }
  }, 'logError'), [cwd, limit, logPath])

  const revertCommit = (commit) => {
    confirmThen({
      body: t('confirm.revert', { commit: commit.hash.slice(0, 8) }),
      action: () => run(t('action.revert'), () => getApi().revert(cwd, commit.hash)),
    })
  }

  return h('div', { className: 'gg-log' },
    logPath && h('div', { className: 'gg-branch-actions' },
      h('button', { className: 'gg-mini-btn', type: 'button',
        onClick: () => setState({ logPath: null, commits: [], logError: null }) }, t('log.all')),
      h('span', { className: 'gg-diff-path' }, logPath)),
    logError && h('div', { className: 'gg-empty gg-empty-err' }, logError),
    !logError && !commits.length && h('div', { className: 'gg-empty' }, t('commit.noCommits')),
    h('input', { className: 'gg-input gg-filter', type: 'search', placeholder: t('search.log'),
      value: query, onChange: (e) => setQuery(e.target.value) }),
    commits.filter((c) => [c.subject, c.author, c.email, c.hash, ...c.refs].join(' ').toLowerCase()
      .includes(query.trim().toLowerCase())).map((c) => h('div', { className: 'gg-log-row', key: c.hash },
      h('div', { className: 'gg-log-main' },
        h('span', { className: 'gg-log-subject' }, c.subject),
        h('span', { className: 'gg-log-meta' },
          c.refs.map((r) => h('span', { className: 'gg-chip', key: r }, r)),
          h('span', { className: 'gg-log-hash' }, c.hash.slice(0, 8)),
          h('span', {}, c.author),
          h('span', { className: 'gg-log-time' }, timeAgo(c.time)),
        )),
      h('button', { type: 'button', className: 'gg-mini-btn', disabled: busy,
        onClick: () => run(c.subject, () => getApi().preview(cwd, c.hash, false), false),
      }, t('action.preview')),
      !logPath && h('button', {
        type: 'button',
        className: 'gg-icon-btn gg-row-btn',
        disabled: busy,
        title: t('action.revert'),
        onClick: () => revertCommit(c),
      }, ICONS.undo),
    )),
    commits.length >= limit && limit < 500 && h('button', { className: 'gg-btn', type: 'button',
      onClick: () => setLimit(limit + 100) }, t('log.more')))
}

module.exports = { LogView }
