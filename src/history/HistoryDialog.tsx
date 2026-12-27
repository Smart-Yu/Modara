import { tr, term, amount, language } from '../i18n'
import { useEffect, useState } from 'react'
import {
  ArrowRight,
  Check,
  ChevronRight,
  Clock3,
  CopyPlus,
  FolderOpen,
  GitCompare,
  History,
  LibraryBig,
  LoaderCircle,
  PackageOpen,
  Plus,
  X,
} from 'lucide-react'
import { assetFiles, assetMembers, roles } from '../catalog/assets'
import { readable } from '../catalog/format'
import type { Model } from '../catalog/types'
import DeliveryDialog from '../delivery/DeliveryDialog'
import { targets } from '../delivery/targets'
import { api } from '../native/bridge'
import { DialogLayer } from '../projects/ProjectDialog'
import { fileName } from '../projects/projects'
import Compare from './Compare'
import { changeLabels, diffFiles, shortDate, versionName } from './logic'
import type { Change, Timeline, Version } from './types'
import './history.css'

type Props = { model: Model; close: () => void; changed: () => void; openLibrary: (id: number) => void }
function Changes({ items }: { items: Change[] }) {
  return items.length ? (
    <div className="md-changes">
      {items.map((x, i) => (
        <div key={i} title={x.relative}>
          <span>{x.relative}</span>
          <em data-kind={x.kind}>{term(changeLabels[x.kind])}</em>
        </div>
      ))}
    </div>
  ) : (
    <p className="md-muted">{tr('文件内容与归组一致')}</p>
  )
}
function Files({ model, version }: { model: Model; version?: Version }) {
  const files = version
    ? version.files
    : assetMembers(model).map(({ file, role }) => ({
        relative: fileName(file.path),
        role,
        bytes: file.bytes,
        digest: '',
        format: file.format,
      }))
  return (
    <details className="md-file-list">
      <summary>
        {tr('文件清单 ·')} {files.length}
        <span>{readable(files.reduce((n, f) => n + f.bytes, 0))}</span>
      </summary>
      {files.map((file, i) => (
        <div key={i} title={file.relative + (file.digest ? ' · SHA-256 ' + file.digest : '')}>
          <span>{file.relative}</span>
          <em>{file.role === 'buffer' ? tr('缓冲数据') : term(roles[file.role])}</em>
        </div>
      ))}
      {!version && <p className="md-muted">{tr('保存时一并检查并收录引用的本地依赖。')}</p>}
    </details>
  )
}
export default function HistoryDialog({ model, close, changed, openLibrary }: Props) {
  const [timeline, setTimeline] = useState<Timeline>()
  const [busy, work] = useState('')
  const [error, report] = useState('')
  const [success, notify] = useState('')
  const [selected, select] = useState<number>()
  const [comparison, compare] = useState<number>()
  const [draft, edit] = useState('')
  const [restorePath, restored] = useState('')
  const [delivery, deliver] = useState<Version>()
  const [showDeliveryLog, toggleLog] = useState(false)
  const [epoch, reload] = useState(0)
  const versions = timeline?.versions ?? []
  const current = selected === 0 ? undefined : (versions.find((v) => v.id === selected) ?? versions[0])
  const other =
    comparison === undefined ? undefined : (versions.find((v) => v.id === comparison) ?? null)
  const changes = timeline?.changes ?? []
  const stamp = assetFiles(model)
    .map((f) => [f.id, f.bytes, f.mtime, f.missing, f.offline].join(':'))
    .join(',')
  useEffect(() => {
    let live = true
    api
      .history(model.id)
      .then((data) => {
        if (live) setTimeline(data)
      })
      .catch((e) => {
        if (live) report(String(e))
      })
    return () => {
      live = false
    }
  }, [model.id, stamp, epoch])

  function resetFeedback() {
    report('')
    notify('')
    restored('')
  }
  function pick(id: number) {
    if (busy) return
    select(id)
    resetFeedback()
    toggleLog(false)
    if (!id || comparison === id) compare(undefined)
  }
  async function task(text: string, run: () => Promise<void>) {
    if (busy) return
    resetFeedback()
    work(text)
    try {
      await run()
      reload((n) => n + 1)
      changed()
    } catch (e) {
      report(String(e))
    } finally {
      work('')
    }
  }
  function save() {
    void task(tr('正在保存文件'), async () => {
      const key = await api.saveVersion(model.id, draft.trim())
      edit('')
      select(key)
      compare(undefined)
      notify(tr('版本已保存。'))
    })
  }
  const canClose = !busy && !delivery
  const quit = () => {
    if (canClose) close()
  }
  const locked = !!busy
  const target = timeline?.origin
  const deliveries = timeline?.deliveries ?? []
  return (
    <>
      <DialogLayer close={quit}>
        <section
          className="md-sheet history-layer"
          role="dialog"
          aria-modal="true"
          aria-label={tr('版本记录 ·') + ' ' + model.name}
          onKeyDown={(e) => {
            if (e.key === 'Escape' && !e.nativeEvent.isComposing) {
              e.stopPropagation()
              quit()
            }
          }}
        >
          <div className="md-bar">
            <History size={19} />
            <b>{tr('版本记录')}</b>
            <ChevronRight size={15} />
            <span>{model.project}</span>
            <ChevronRight size={15} />
            <strong title={model.name}>{model.name}</strong>
            <div className="space" />
            {busy && (
              <small role="status">
                <LoaderCircle size={14} className="fv-spin" />
                {busy}
              </small>
            )}
            <button
              className="plain md-log-switch"
              aria-pressed={showDeliveryLog}
              onClick={() => toggleLog(!showDeliveryLog)}
            >
              <PackageOpen size={16} />
              {tr('交付记录 ·')} {deliveries.length}
            </button>
            <button
              data-dialog-focus
              className="plain"
              aria-label={tr('关闭版本记录')}
              disabled={locked}
              onClick={quit}
            >
              <X size={19} />
            </button>
          </div>
          {error && (
            <div className="md-banner alert" role="alert">
              {error}
              <button className="plain" onClick={() => report('')}>
                <X size={14} />
              </button>
            </div>
          )}
          {timeline ? (
            <div className="md-body">
              <div className="md-time">
                <button className="action black" onClick={() => pick(0)} disabled={locked}>
                  <Plus size={15} />
                  {tr('保存新版本')}
                </button>
                <button
                  aria-pressed={!current}
                  className="md-entry"
                  onClick={() => pick(0)}
                  disabled={locked}
                >
                  <span>
                    <b>{tr('工作副本')}</b>
                  </span>
                  <small>
                    {!versions.length
                      ? tr('还没有保存版本')
                      : changes.length
                        ? amount(changes.length, 'change')
                        : tr('与最新版本一致')}
                  </small>
                </button>
                <h4>
                  {tr('已保存 ·')} {versions.length}
                </h4>
                {versions.map((v) => (
                  <button
                    key={v.id}
                    className="md-entry"
                    disabled={locked}
                    aria-pressed={v.id === current?.id}
                    onClick={() => pick(v.id)}
                    title={v.note}
                  >
                    <span>
                      <b>{versionName(v)}</b>
                      {v.shared && <LibraryBig size={14} />}
                      <small>{amount(v.files.length, 'file')}</small>
                    </span>
                    {v.note && <span className="md-note">{v.note}</span>}
                    <time>{shortDate(v.created)}</time>
                  </button>
                ))}
                {!versions.length && (
                  <p className="md-muted">
                    {tr('保存后，可以对比模型、找回文件，或在其他项目中复用。')}
                  </p>
                )}
              </div>
              <div className="md-center">
                <div className="md-tools">
                  <b>{current ? versionName(current) : tr('工作副本')}</b>
                  <small>{current ? shortDate(current.created) : tr('本地文件')}</small>
                  <div className="space" />
                  {current && comparison !== undefined && (
                    <>
                      <ArrowRight size={14} />
                      <select
                        aria-label={tr('选择对照版本')}
                        value={comparison}
                        onChange={(e) => compare(Number(e.target.value))}
                      >
                        <option value={0}>{tr('工作副本')}</option>
                        {versions
                          .filter((x) => x.id !== current.id)
                          .map((v) => (
                            <option key={v.id} value={v.id}>
                              {versionName(v)}
                            </option>
                          ))}
                      </select>
                    </>
                  )}
                  {current && (
                    <button
                      className="action"
                      aria-pressed={comparison !== undefined}
                      onClick={() => {
                        resetFeedback()
                        compare(comparison === undefined ? 0 : undefined)
                      }}
                    >
                      <GitCompare size={15} />
                      {comparison === undefined ? tr('版本对比') : tr('结束对比')}
                    </button>
                  )}
                </div>
                <Compare
                  key={(current?.id ?? 0) + '-' + String(comparison)}
                  version={current ?? null}
                  against={other}
                  model={model}
                />
                <div className="md-under">
                  {success && (
                    <p className="md-success" role="status">
                      <Check size={14} />
                      {success}
                    </p>
                  )}
                  {restorePath && (
                    <button
                      className="md-path"
                      title={restorePath}
                      onClick={() => api.openRestored(restorePath).catch((e) => report(String(e)))}
                    >
                      <FolderOpen size={14} />
                      <span>{restorePath}</span>
                    </button>
                  )}
                  {current ? (
                    <div className="md-actions">
                      <button
                        className="action"
                        disabled={locked}
                        onClick={() =>
                          void task(tr('正在恢复副本'), async () => {
                            const path = await api.restore(current.id)
                            restored(path)
                            notify(tr('副本已保存到新目录，原件保持不变。'))
                          })
                        }
                      >
                        <CopyPlus size={15} />
                        {tr('恢复为副本')}
                      </button>
                      <div className="space" />
                      {current.shared && (
                        <button
                          className="plain"
                          onClick={() => openLibrary(current.id)}
                          disabled={locked}
                        >
                          <LibraryBig size={16} />
                          {tr('查看资产库')}
                        </button>
                      )}
                      <button
                        className="action black"
                        onClick={() => deliver(current)}
                        disabled={locked}
                      >
                        <PackageOpen size={15} />
                        {tr('交付此版本')}
                      </button>
                    </div>
                  ) : (
                    <p className="md-muted">
                      {tr('保存当前关联的文件和本地依赖。在工作目录继续修改时，已保存的内容会保留。')}
                    </p>
                  )}
                </div>
              </div>
              <div className="md-info">
                {showDeliveryLog ? (
                  <>
                    <h3>{tr('交付记录')}</h3>
                    <p className="md-muted">{tr('已在本机生成的包。接收状态由目标工程记录。')}</p>
                    {!deliveries.length && <div className="md-placeholder">{tr('还没有交付记录')}</div>}
                    {deliveries.map((d) => (
                      <div className="md-event" key={d.folder}>
                        <b>
                          {d.versionId
                            ? 'V' +
                              String(versions.find((v) => v.id === d.versionId)?.number ?? '').padStart(
                                2,
                                '0',
                              )
                            : tr('工作副本')}{' '}
                          · {term(targets[d.target].label)}
                        </b>
                        <time>{shortDate(d.created)}</time>
                        <p>
                          {fileName(d.entry)} · {amount(d.count, 'file')}
                        </p>
                        <code title={d.digest}>SHA-256 {d.digest.slice(0, 12)}…</code>
                        <button
                          className="plain"
                          title={d.folder}
                          onClick={() => api.openDelivery(d.folder).catch((e) => report(String(e)))}
                        >
                          <FolderOpen size={14} />
                          {tr('打开交付包')}
                        </button>
                      </div>
                    ))}
                  </>
                ) : !current ? (
                  <form
                    onSubmit={(e) => {
                      e.preventDefault()
                      save()
                    }}
                  >
                    <h3>{versions.length ? tr('保存下一版') : tr('保存第一个版本')}</h3>
                    {target && (
                      <p className="md-origin">
                        {tr('复用自')} {target.project} · {target.name} · {versionName(target)}
                      </p>
                    )}
                    <label>
                      {tr('版本说明')}
                      <textarea
                        value={draft}
                        maxLength={1000}
                        onChange={(e) => edit(e.target.value)}
                        placeholder={tr('记录这次修改（选填）')}
                      />
                    </label>
                    <button className="action black md-full" disabled={locked}>
                      <History size={15} />
                      {tr('保存版本')}
                    </button>
                    {versions.length > 0 && (
                      <>
                        <h4>
                          {tr('相对')} {versionName(versions[0])}
                        </h4>
                        <Changes items={changes} />
                      </>
                    )}
                    <Files model={model} />
                  </form>
                ) : (
                  <>
                    <div className="md-info-title">
                      <h3>{tr('版本说明')}</h3>
                      {current.shared && <span>{tr('已入库')}</span>}
                    </div>
                    <p className="md-description">{current.note || tr('未填写版本说明')}</p>
                    <div className="md-date">
                      <Clock3 size={13} />
                      {new Date(current.created).toLocaleString(language(), { hour12: false })}
                    </div>
                    <button
                      className={'action md-full ' + (current.shared ? '' : 'black')}
                      disabled={locked}
                      onClick={() =>
                        void task(tr('更新资产库'), async () => {
                          await api.share(current.id, !current.shared)
                          notify(
                            current.shared
                              ? tr('该版本已从资产库移出。')
                              : tr('已加入资产库，可在其他项目中使用。'),
                          )
                        })
                      }
                    >
                      <LibraryBig size={15} />
                      {current.shared ? tr('移出资产库') : tr('加入资产库')}
                    </button>
                    {comparison !== undefined && (
                      <div className="md-compare-diff">
                        <h4>{tr('文件差异')}</h4>
                        {other ? (
                          <Changes items={diffFiles(current.files, other.files)} />
                        ) : current.id === versions[0].id ? (
                          <Changes items={changes} />
                        ) : (
                          <p className="md-muted">
                            {tr('右侧为实时工作副本。切换到已保存版本可核对文件摘要。')}
                          </p>
                        )}
                      </div>
                    )}
                    <Files model={model} version={current} />
                    {target && (
                      <p className="md-origin">
                        {tr('复用自')} {target.project} · {target.name} · {versionName(target)}
                      </p>
                    )}
                    {!current.shared && (
                      <p className="md-muted">
                        {tr('加入资产库后，其他项目可以从这个版本创建独立副本。')}
                      </p>
                    )}
                    {comparison === undefined && (
                      <>
                        <h4>
                          {tr('工作副本 · 相对')} {versionName(versions[0])}
                        </h4>
                        <Changes items={changes} />
                      </>
                    )}
                    {deliveries.some((d) => d.versionId === current.id) && (
                      <div className="md-log">
                        <h4>{tr('已交付到')}</h4>
                        {deliveries
                          .filter((d) => d.versionId === current.id)
                          .slice(0, 4)
                          .map((d) => (
                            <button
                              className="md-path"
                              key={d.folder}
                              title={d.folder}
                              onClick={() => api.openDelivery(d.folder).catch((e) => report(String(e)))}
                            >
                              <FolderOpen size={14} />
                              {term(targets[d.target].label)} <time>{shortDate(d.created)}</time>
                            </button>
                          ))}
                      </div>
                    )}
                  </>
                )}
              </div>
            </div>
          ) : (
            <div className="md-empty">
              {error ? (
                <button
                  className="action"
                  onClick={() => {
                    report('')
                    reload((v) => v + 1)
                  }}
                >
                  {tr('重新读取')}
                </button>
              ) : (
                <>{tr('正在核对文件…')}</>
              )}
            </div>
          )}
        </section>
      </DialogLayer>
      {delivery && (
        <DeliveryDialog
          version={delivery}
          model={model}
          published={() => {
            reload((n) => n + 1)
            changed()
          }}
          close={() => deliver(undefined)}
        />
      )}
    </>
  )
}
