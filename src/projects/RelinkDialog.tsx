import { tr, term, language, phrase } from '../i18n'
import { invoke } from '@tauri-apps/api/core'
import { FolderOpen, FolderSearch, LoaderCircle } from 'lucide-react'
import { useLayoutEffect, useRef, useState } from 'react'
import type { Catalog, Project } from '../catalog/types'
import { DialogLayer } from './ProjectDialog'
import './relink.css'

type Props = {
  project: Project
  path: string
  close: () => void
  done: (catalog: Catalog, path: string) => void
}
const categories = {
  matched: '匹配',
  changed: '有变化',
  missing: '缺失',
  added: '新增',
  occupied: '已占用',
  conflicts: '冲突',
}
type Section = keyof typeof categories
type Preview = Record<Section, string[]> & { token: string | null; destination: string }
const perPage = 50

function Results({ plan }: { plan: Preview }) {
  const first =
    (['occupied', 'conflicts', 'missing', 'changed', 'matched', 'added'] as const).find(
      (key) => plan[key].length,
    ) ?? 'matched'
  const [section, select] = useState<Section>(first)
  const [page, show] = useState(0)
  const rows = plan[section]
  const pages = Math.ceil(rows.length / perPage)
  return (
    <section className="relink-files" aria-label={tr('目录核对结果')}>
      <div className="relink-counts" role="group" aria-label={tr('按结果查看路径')}>
        {(Object.keys(categories) as Section[]).map((key) => (
          <button
            key={key}
            type="button"
            aria-pressed={section === key}
            disabled={!plan[key].length}
            onClick={() => {
              select(key)
              show(0)
            }}
          >
            {term(categories[key])} <b>{plan[key].length.toLocaleString(language())}</b>
          </button>
        ))}
      </div>
      <ul
        key={section + page}
        aria-label={phrase('statusPath', { status: term(categories[section]) })}
        data-kind={section}
      >
        {rows.slice(page * perPage, (page + 1) * perPage).map((item, i) => (
          <li key={i}>{item}</li>
        ))}
      </ul>
      {pages > 1 && (
        <div className="relink-pages">
          <button type="button" disabled={!page} onClick={() => show(page - 1)}>
            {tr('上一页')}
          </button>
          <span aria-live="polite">
            {page + 1} / {pages}
          </span>
          <button type="button" disabled={page + 1 === pages} onClick={() => show(page + 1)}>
            {tr('下一页')}
          </button>
        </div>
      )}
    </section>
  )
}

export default function RelinkDialog({ project, path, close, done }: Props) {
  const [plan, setPlan] = useState<Preview | null>(null)
  const [error, report] = useState('')
  const [busy, setBusy] = useState<'pick' | 'confirm' | null>(null)
  const [checked, check] = useState(false)
  const dialog = useRef<HTMLDivElement>(null)
  const picker = useRef<HTMLButtonElement>(null)
  const running = useRef(false)
  const incomplete = !!(plan?.changed.length || plan?.missing.length)
  const safe =
    plan?.token &&
    plan.matched.length > 0 &&
    !plan.occupied.length &&
    !plan.conflicts.length &&
    (!incomplete || checked)
  useLayoutEffect(() => {
    if (busy) dialog.current?.focus({ preventScroll: true })
    else picker.current?.focus({ preventScroll: true })
  }, [busy])

  function back() {
    if (running.current) return
    if (plan?.token) {
      void invoke('confirm_relink', { token: plan.token, discard: true }).catch(() => {})
    }
    close()
  }
  async function run(action: 'pick' | 'confirm') {
    if (running.current || (action === 'confirm' && !safe)) return
    running.current = true
    setBusy(action)
    report('')
    try {
      if (action === 'pick') {
        setPlan(null)
        check(false)
        setPlan(await invoke<Preview | null>('preview_relink', { projectId: project.id, path }))
      } else if (plan?.token) {
        const catalog = await invoke<Catalog>('confirm_relink', {
          token: plan.token,
          discard: false,
          accepted: checked,
        })
        done(catalog, plan.destination)
      }
    } catch (e) {
      setPlan(null)
      report(String(e))
    } finally {
      running.current = false
      setBusy(null)
    }
  }
  return (
    <DialogLayer close={back}>
      <div
        className="dialog relink-dialog"
        ref={dialog}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="relink-title"
        aria-busy={!!busy}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault()
            e.stopPropagation()
            if (!e.nativeEvent.isComposing) back()
          }
          if (busy && e.key === 'Tab') e.preventDefault()
        }}
      >
        <h2 id="relink-title">
          <FolderSearch size={20} aria-hidden="true" />
          {tr('重新定位目录')}
        </h2>
        <p>{phrase('folderStatus', { name: project.name })}</p>
        <dl className="relink-locations">
          <dt>{tr('原目录')}</dt>
          <dd title={path}>{path}</dd>
          {plan && (
            <>
              <dt>{tr('新目录')}</dt>
              <dd title={plan.destination}>{plan.destination}</dd>
            </>
          )}
        </dl>
        {plan && (
          <>
            <Results key={plan.token ?? plan.destination} plan={plan} />
            {plan.occupied.length || plan.conflicts.length ? (
              <p className="relink-danger" role="alert">
                {plan.occupied.length ? tr('目录或文件已被占用。') : tr('存在冲突，无法重新定位。')}
                {tr('请核对路径或选择其他目录。')}
              </p>
            ) : (
              <div className="relink-notes">
                <p>{tr('按相对路径、大小和修改时间匹配。有对应版本摘要时会核对文件内容。')}</p>
                {plan.added.length > 0 && <p>{tr('新增文件会在下次刷新时加入。')}</p>}
                {incomplete && (
                  <label className="relink-accept">
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={!!busy}
                      onChange={(e) => check(e.target.checked)}
                    />
                    <span>
                      {tr('我已核对变化或缺失的文件。')}
                      {plan.missing.some((item) => item.endsWith('/'))
                        ? tr('带 / 的缺失项是空子目录。')
                        : plan.missing.length > 0 && tr('缺失记录会保留，补回文件后可刷新。')}
                    </span>
                  </label>
                )}
              </div>
            )}
          </>
        )}
        {busy ? (
          <p role="status" className="relink-wait">
            <LoaderCircle size={15} aria-hidden="true" />
            {busy === 'pick' ? tr('请选择移动后的目录，随后将核对文件…') : tr('正在复核文件并更新索引…')}
          </p>
        ) : error ? (
          <p role="alert" className="relink-danger">
            {error}
          </p>
        ) : (
          !plan && <p>{tr('请选择移动后的整个目录，核对文件后再确认。')}</p>
        )}
        <div className="dialog-actions">
          <button type="button" className="action" onClick={back} disabled={!!busy}>
            {tr('取消')}
          </button>
          <button
            type="button"
            className={plan ? 'action' : 'action black'}
            data-dialog-focus
            ref={picker}
            disabled={!!busy}
            onClick={() => run('pick')}
          >
            <FolderOpen size={16} aria-hidden="true" />
            {plan ? tr('重新选择') : tr('选择新目录')}
          </button>
          {plan && (
            <button
              type="button"
              className="action black"
              disabled={!!busy || !safe}
              onClick={() => run('confirm')}
            >
              {tr('确认重新定位')}
            </button>
          )}
        </div>
      </div>
    </DialogLayer>
  )
}
