import { tr, term, amount } from '../i18n'
import { useEffect, useState } from 'react'
import { ArrowUpCircle, CopyPlus, FolderOpen, LibraryBig, LoaderCircle, Search, X } from 'lucide-react'
import type { Catalog, Project } from '../catalog/types'
import { readable } from '../catalog/format'
import { modeName, workflows, type Workflow } from '../catalog/workflows'
import { api } from '../native/bridge'
import { DialogLayer } from '../projects/ProjectDialog'
import Compare from './Compare'
import { filterLibrary, shortDate, versionName } from './logic'
import type { LibraryItem, Usage } from './types'
import './history.css'

type Props = {
  initial: number
  projects: Project[]
  close: () => void
  done: (entity: number, next: Catalog) => void
}

export default function Library({ initial, projects, close, done }: Props) {
  const [items, receive] = useState<LibraryItem[]>()
  const [key, pick] = useState(initial)
  const [target, choose] = useState(0)
  const [query, search] = useState('')
  const [workflow, selectMode] = useState<Workflow | 'all'>('all')
  const [busy, lock] = useState(false)
  const [error, report] = useState('')
  const [restored, setPath] = useState('')
  const [epoch, reload] = useState(0)
  useEffect(() => {
    let live = true
    api
      .library()
      .then((list) => {
        if (live) receive(list)
      })
      .catch((e) => {
        if (live) report(String(e))
      })
    return () => {
      live = false
    }
  }, [epoch])
  const matches = filterLibrary(items ?? [], query, workflow)
  const selected = matches.find((x) => x.version.id === key) ?? matches[0]
  const version = selected?.version
  const destinations = projects.filter((p) => !p.archived && p.id !== version?.projectId)
  const project = destinations.find((p) => p.id === target)
  const leave = () => {
    if (!busy) close()
  }
  function reset() {
    report('')
    setPath('')
  }
  async function copy(usage?: Usage) {
    const pid = usage?.projectId ?? project?.id
    if (!pid || !version || busy) return
    lock(true)
    reset()
    try {
      done(...(await api.reuse(version.id, pid, usage?.entity ?? null)))
    } catch (e) {
      report(String(e))
      lock(false)
    }
  }
  async function restore() {
    if (!version || busy) return
    lock(true)
    reset()
    try {
      setPath(await api.restore(version.id))
    } catch (e) {
      report(String(e))
    } finally {
      lock(false)
    }
  }
  return (
    <DialogLayer close={leave}>
      <section
        className="md-sheet library-layer"
        role="dialog"
        aria-modal="true"
        aria-label={tr('资产库')}
        onKeyDown={(e) => {
          if (e.key === 'Escape' && !e.nativeEvent.isComposing) {
            e.stopPropagation()
            leave()
          }
        }}
      >
        <div className="md-bar">
          <LibraryBig size={19} />
          <b>{tr('资产库')}</b>
          <span>{items ? amount(items.length, 'version') : tr('读取中')}</span>
          <div className="space" />
          <select
            aria-label={tr('筛选工作模式')}
            disabled={busy}
            value={workflow}
            onChange={(e) => {
              reset()
              selectMode(e.target.value as Workflow | 'all')
            }}
          >
            <option value="all">{tr('所有模式')}</option>
            {Object.entries(workflows).map(([k, w]) => (
              <option value={k} key={k}>
                {term(w.name)}
              </option>
            ))}
          </select>
          <label className="md-search">
            <Search size={14} />
            <input
              type="search"
              value={query}
              disabled={busy}
              aria-label={tr('搜索资产库')}
              placeholder={tr('名称、项目、文件或标签')}
              data-dialog-focus
              onChange={(e) => {
                reset()
                search(e.target.value)
              }}
            />
          </label>
          <button className="plain" aria-label={tr('关闭资产库')} onClick={leave} disabled={busy}>
            <X size={18} />
          </button>
        </div>
        {error && (
          <div className="md-banner alert" role="alert">
            {error}
            {!items ? (
              <button
                className="action"
                onClick={() => {
                  reset()
                  reload((x) => x + 1)
                }}
              >
                {tr('重试')}
              </button>
            ) : (
              <button className="plain" onClick={reset} aria-label={tr('关闭提示')}>
                <X size={14} />
              </button>
            )}
          </div>
        )}
        {!items ? (
          <div className="md-empty">{!error && <LoaderCircle className="spin" />}</div>
        ) : !version ? (
          <div className="md-empty">
            <LibraryBig size={36} />
            <h2>{items.length ? tr('没有匹配的资产') : tr('还没有入库的版本')}</h2>
            {items.length ? (
              <button
                className="action"
                onClick={() => {
                  search('')
                  selectMode('all')
                }}
              >
                {tr('清空筛选')}
              </button>
            ) : (
              <>
                <p>{tr('在项目中打开资产，进入「版本记录」，保存版本后选择「加入资产库」。')}</p>
                <button className="action" onClick={leave}>
                  {tr('返回工作台')}
                </button>
              </>
            )}
          </div>
        ) : (
          <div className="md-body">
            <div className="md-time">
              <h4>
                {tr('本地资产 ·')} {matches.length}
              </h4>
              {matches.map(({ version: v }) => (
                <button
                  className="md-entry"
                  key={v.id}
                  title={v.name + ' · ' + v.project + ' · ' + versionName(v)}
                  aria-pressed={v.id === version.id}
                  disabled={busy}
                  onClick={() => {
                    reset()
                    pick(v.id)
                  }}
                >
                  <span>
                    <b>{v.name}</b>
                    <small>{versionName(v)}</small>
                  </span>
                  <span className="md-note">{v.project}</span>
                  <time>
                    {shortDate(v.created)} · {amount(v.files.length, 'file')}
                  </time>
                </button>
              ))}
            </div>
            <div className="md-center">
              <div className="md-tools">
                <b title={version.name}>{version.name}</b>
                <small>{versionName(version)}</small>
                <div className="space" />
                <small>{modeName(version.workflow)}</small>
              </div>
              <Compare version={version} key={version.id} />
              <div className="md-under">
                {restored && (
                  <button
                    className="md-path"
                    title={restored}
                    onClick={() => api.openRestored(restored).catch((e) => report(String(e)))}
                  >
                    <FolderOpen size={14} />
                    <span>{restored}</span>
                  </button>
                )}
                <div className="md-actions">
                  <span className="md-source" title={version.project}>
                    {version.project}
                  </span>
                  <small>
                    {amount(version.files.length, 'file')} ·{' '}
                    {readable(version.files.reduce((n, f) => n + f.bytes, 0))}
                  </small>
                  <div className="space" />
                  <button className="action" disabled={busy} onClick={() => void restore()}>
                    <CopyPlus size={15} />
                    {tr('恢复为副本')}
                  </button>
                </div>
              </div>
            </div>
            <div className="md-info">
              <h3>{tr('在项目中使用')}</h3>
              {destinations.length > 0 ? (
                <>
                  <label>
                    {tr('目标项目')}
                    <select
                      value={project?.id ?? 0}
                      disabled={busy}
                      onChange={(e) => choose(Number(e.target.value))}
                    >
                      <option value={0} disabled>
                        {tr('选择项目')}
                      </option>
                      {destinations.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <button
                    className="action black md-full"
                    onClick={() => void copy()}
                    disabled={!project || busy}
                  >
                    {busy ? <LoaderCircle size={14} className="spin" /> : <CopyPlus size={15} />}
                    {tr('创建独立副本')}
                  </button>
                  <p className="md-muted">
                    {tr('副本与来源分开保存。来源更新时，副本会停留在当前版本。')}
                  </p>
                </>
              ) : (
                <p className="md-muted">{tr('新建另一个项目后，即可在这里选择目标项目。')}</p>
              )}
              <h4>{tr('版本说明')}</h4>
              <p className="md-description">{version.note || tr('未填写版本说明')}</p>
              {version.tags.length > 0 && <p className="md-muted">{version.tags.join(' · ')}</p>}
              <h4>
                {tr('使用此资产 ·')} {selected.usages.length}
              </h4>
              {selected.usages.length === 0 && <p className="md-muted">{tr('尚未在其他项目中使用')}</p>}
              {selected.usages.map((u) => (
                <div key={u.entity} className="md-event">
                  <b>{u.project}</b>
                  <time>
                    V{String(u.number).padStart(2, '0')} ·{' '}
                    {u.archived ? tr('已归档') : shortDate(u.created)}
                  </time>
                  {u.number < version.number && !u.archived && (
                    <button className="action" disabled={busy} onClick={() => void copy(u)}>
                      <ArrowUpCircle size={15} />
                      {tr('升级副本至')} {versionName(version)}
                    </button>
                  )}
                </div>
              ))}
              {selected.usages.some((u) => !u.archived && u.number < version.number) && (
                <p className="md-muted">
                  {tr('升级只切换选中的副本，保留旧目录。发现本地改动时会停止。')}
                </p>
              )}
            </div>
          </div>
        )}
      </section>
    </DialogLayer>
  )
}
