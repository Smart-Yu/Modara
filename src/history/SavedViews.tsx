import { tr, term, amount } from '../i18n'
import { useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { Bookmark, BookmarkPlus, Ellipsis, FolderPlus, Trash2 } from 'lucide-react'
import type { CatalogView } from '../catalog/useCatalogView'
import { allTags, sorts } from '../catalog/query'
import { api } from '../native/bridge'
import { DialogLayer } from '../projects/ProjectDialog'
import { manualFolder } from '../projects/projects'
import { decodeViews, savedResults } from './logic'
import type { SavedView } from './types'
import './views.css'

type Props = {
  view: CatalogView
  loose: number
  grouping: () => void
  say: (msg: string) => void
  onEditing: (value: boolean) => void
}
function describe(item: SavedView) {
  return [
    item.folder === manualFolder ? tr('单独导入') : item.folder,
    item.query.trim(),
    term(item.tag),
    term(item.format),
    term(sorts[item.sort]),
  ]
    .filter(Boolean)
    .join(' · ')
}
function same(a: SavedView, b: SavedView) {
  return (
    a.folder === b.folder &&
    a.tag === b.tag &&
    a.format === b.format &&
    a.sort === b.sort &&
    a.query === b.query
  )
}

export default function SavedViews({ view, loose, grouping, say, onEditing }: Props) {
  const key = 'views:' + view.location
  const [list, setList] = useState<SavedView[]>()
  const [draft, edit] = useState<SavedView | null>(null)
  const [busy, lock] = useState(false)
  const [error, report] = useState('')
  const models = view.projectModels
  const chips = useMemo(
    () => list?.map((v) => ({ v, count: savedResults(models, v).length })),
    [list, models],
  )
  const current = {
    id: '',
    name: '',
    folder: view.folder,
    query: view.query,
    sort: view.sort,
    tag: view.tag,
    format: view.format,
  }
  useEffect(() => {
    let live = true
    api
      .preference(key)
      .then((text) => {
        if (live) setList(decodeViews(text))
      })
      .catch((e) => {
        if (live) report(String(e))
      })
    return () => {
      live = false
      onEditing(false)
    }
  }, [key, onEditing])
  function apply(v: SavedView) {
    if (v.tag !== allTags && !view.labels.includes(v.tag) && v.tag !== '未分类') {
      say(tr('当前工作模式没有这个分类，请调整筛选后重新保存。'))
      return
    }
    view.setFolder(v.folder)
    view.setQuery(v.query)
    view.setTag(v.tag)
    view.setSort(v.sort)
    view.setFormat(v.format)
  }
  function start(v: SavedView | null) {
    if (busy) return
    onEditing(v !== null)
    edit(v)
    report('')
  }
  async function save(remove = false) {
    if (!draft || !list || busy) return
    const name = draft.name.trim()
    if (!remove && !name) return
    if (!remove && list.some((v) => v.id !== draft.id && v.name === name)) {
      report(tr('已存在同名筛选'))
      return
    }
    const next = remove
      ? list.filter((v) => v.id !== draft.id)
      : draft.id
        ? list.map((v) => (v.id === draft.id ? { ...draft, name } : v))
        : [...list, { ...draft, name, id: crypto.randomUUID() }]
    lock(true)
    try {
      await api.preference(key, JSON.stringify(next))
      setList(next)
      start(null)
      say(remove ? tr('已移除筛选，项目文件保持不变') : tr('筛选已保存'))
    } catch (e) {
      report(String(e))
    } finally {
      lock(false)
    }
  }
  return (
    <div className="md-views">
      <button
        className="plain md-bookmark"
        disabled={!list}
        onClick={() => start(current)}
        title={error || tr('保存当前目录、搜索、分类、格式和排序')}
      >
        <BookmarkPlus size={15} />
        {tr('保存筛选')}
      </button>
      <div className="md-chips">
        {chips?.map(({ v, count }) => (
          <div className="md-chip" key={v.id}>
            <button title={describe(v)} aria-pressed={same(v, current)} onClick={() => apply(v)}>
              <span>{v.name}</span>
              <small>{count}</small>
            </button>
            <button
              title={tr('编辑筛选')}
              aria-label={tr('编辑筛选') + ' ' + v.name}
              onClick={() => start(v)}
            >
              <Ellipsis size={14} />
            </button>
          </div>
        ))}
      </div>
      {loose > 0 && (
        <button className="md-loose" title={tr('查看未关联的辅助文件')} onClick={grouping}>
          <span>{amount(loose, 'loose')}</span>
        </button>
      )}
      <button className="asset-group-button" onClick={grouping} title={tr('文件归组  Ctrl+G')}>
        <FolderPlus size={15} />
        {tr('文件归组')}
      </button>
      {draft &&
        createPortal(
          <DialogLayer close={() => start(null)}>
            <form
              className="dialog project-dialog md-save-dialog"
              role="dialog"
              aria-modal="true"
              aria-label={tr('保存筛选')}
              onKeyDown={(e) => {
                if (e.key === 'Escape' && !e.nativeEvent.isComposing) {
                  e.stopPropagation()
                  start(null)
                }
              }}
              onSubmit={(e) => {
                e.preventDefault()
                void save()
              }}
            >
              <h2>
                <Bookmark size={18} />
                {draft.id ? tr('编辑筛选') : tr('保存筛选')}
              </h2>
              <label htmlFor="md-filter-name">{tr('筛选名称')}</label>
              <input
                data-dialog-focus
                id="md-filter-name"
                value={draft.name}
                maxLength={60}
                disabled={busy}
                onChange={(e) => edit({ ...draft, name: e.target.value })}
              />
              <p>{describe(draft)}</p>
              {draft.id && !same(current, draft) && (
                <button
                  type="button"
                  className="plain"
                  disabled={busy}
                  onClick={() => edit({ ...current, name: draft.name, id: draft.id })}
                >
                  {tr('改用当前筛选条件')}
                </button>
              )}
              {error && <p role="alert">{error}</p>}
              <div className="dialog-actions">
                {draft.id && (
                  <>
                    <button
                      className="plain"
                      type="button"
                      disabled={busy}
                      onClick={() => void save(true)}
                    >
                      <Trash2 size={15} />
                      {tr('移除筛选')}
                    </button>
                    <div className="space" />
                  </>
                )}
                <button type="button" className="action" disabled={busy} onClick={() => start(null)}>
                  {tr('取消')}
                </button>
                <button className="action black" disabled={busy || !draft.name.trim()}>
                  {tr('保存')}
                </button>
              </div>
            </form>
          </DialogLayer>,
          document.body,
        )}
    </div>
  )
}
