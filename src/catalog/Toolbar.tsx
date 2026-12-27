import { heading, tr, term, phrase } from '../i18n'
import {
  Images,
  SlidersHorizontal,
  RefreshCw,
  ChevronDown,
  LayoutGrid,
  List,
  ArrowDownWideNarrow,
} from 'lucide-react'
import type { CatalogView } from './useCatalogView'
import type { Popup } from '../Menu'
import { allTags, allFormats, sorts } from './query'

type Props = {
  view: CatalogView
  busy: boolean
  mode: string
  setMode: (mode: string) => void
  popup: Popup
  refresh: () => void
}
export default function Toolbar({ view, busy, mode, setMode, popup, refresh }: Props) {
  const { labels, tag, setTag, format, setFormat, formats, sort, setSort } = view
  const label = (value: string) => (view.project || value === allTags ? term(value) : value)
  return (
    <div className="tools">
      <div className="tabs" role="group" aria-label={tr('模型分类')}>
        {labels.map((t) => (
          <button
            key={t}
            title={label(t)}
            className={tag === t ? 'active' : ''}
            aria-pressed={tag === t}
            onClick={() => setTag(t)}
          >
            {label(t)}
            {view.project && <small>{view.counts[t] ?? 0}</small>}
          </button>
        ))}
      </div>
      <div className="space" />
      <div className="tool-actions">
        <button className="plain" title={tr('刷新索引  F5')} disabled={!!busy} onClick={() => refresh()}>
          <RefreshCw size={16} className={busy ? 'spin' : ''} />
        </button>
        <button
          className={'plain filter ' + (format !== allFormats ? 'active' : '')}
          title={tr('按格式筛选')}
          aria-haspopup="menu"
          aria-label={phrase('setFormat', { format: term(format) })}
          onClick={(e) =>
            popup(
              e,
              [allFormats, ...formats].map((s) => [
                term(s),
                () => setFormat(s),
                undefined,
                s === format,
              ]),
            )
          }
        >
          <SlidersHorizontal size={16} />
          {format !== allFormats ? format : <span className="filter-label">{tr('筛选')}</span>}
        </button>
        <button
          className={sort ? 'sort active' : 'sort'}
          title={tr('排序 ·') + ' ' + term(sorts[sort])}
          aria-label={phrase('sortBy', { sort: term(sorts[sort]) })}
          aria-haspopup="menu"
          onClick={(e) =>
            popup(
              e,
              sorts.map((s, i) => [term(s), () => setSort(i), undefined, i === sort]),
            )
          }
        >
          <ArrowDownWideNarrow size={15} />
          <span>{term(sorts[sort])}</span>
          <ChevronDown size={14} />
        </button>
      </div>
      {view.project && (
        <button
          title={tr('浏览项目贴图')}
          aria-pressed={mode === 'textures'}
          className={'plain texture-toggle' + (mode === 'textures' ? ' active' : '')}
          onClick={() => setMode(mode === 'textures' ? 'grid' : 'textures')}
        >
          <Images size={16} />
          {heading('贴图')}
        </button>
      )}
      <div className="mode-switch" role="group" aria-label={tr('视图')}>
        <button
          className={'plain ' + (mode === 'grid' ? 'active' : '')}
          title={tr('网格视图')}
          aria-pressed={mode === 'grid'}
          onClick={() => setMode('grid')}
        >
          <LayoutGrid size={16} />
        </button>
        <button
          className={'plain ' + (mode === 'list' ? 'active' : '')}
          title={tr('列表视图')}
          aria-pressed={mode === 'list'}
          onClick={() => setMode('list')}
        >
          <List size={17} />
        </button>
      </div>
    </div>
  )
}
