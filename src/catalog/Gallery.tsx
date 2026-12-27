import { tr, term, amount, language, phrase } from '../i18n'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  Layers,
  LoaderCircle,
  FolderOpen,
  FolderSearch,
  Ellipsis,
  Heart,
  Check,
  FolderPlus,
  Upload,
} from 'lucide-react'
import type { Model } from './types'
import type { CatalogView } from './useCatalogView'
import Poster from './Poster'
import { missingFiles } from './assets'
import { category, type GameKind } from './categories'
import Inspector from './Inspector'
import type { useSelection } from './useSelection'
import { manualFolder } from '../projects/projects'
import { readable } from './format'
const stamp = (t: number) => new Date(t).toLocaleDateString(language())

type Props = {
  grouping: () => void
  view: CatalogView
  busy: boolean
  ready: boolean
  mode: string
  width: number
  problem: string
  start: () => void
  open: (model: Model) => void
  setCover: (m: Model) => void
  favorite: (m: Model) => void
  modelMenu: (e: React.MouseEvent, m: Model, context?: boolean) => void
  switchTo: (id: number) => void
  refresh: () => void
  importFiles: () => void
  connectFolder: () => void
  createFolder: () => void
  openFolder: () => void
  projectModels: Model[]
  history: (model: Model) => void
  reclassify: (model: Model, kind: GameKind | 'auto') => void
  selection: ReturnType<typeof useSelection>
  reveal: (m: Model) => void
  batchFavorite: (models: Model[], value: boolean) => void
}

export default function Gallery({
  grouping,
  view,
  mode,
  width,
  problem,
  busy,
  ready,
  start,
  open,
  setCover,
  favorite,
  modelMenu,
  switchTo,
  refresh,
  importFiles,
  connectFolder,
  createFolder,
  openFolder,
  projectModels,
  selection,
  reclassify,
  history,
  reveal,
  batchFavorite,
}: Props) {
  const { results, project, location, filtered } = view
  const projectList = project && mode === 'list'
  const scroll = useRef<HTMLDivElement>(null)
  // A view switch can remount the gallery after the user has scrolled past the first page.
  const [cap, setCap] = useState(() => {
    const chosen = selection.selected
    const last = chosen[chosen.length - 1]
    return last ? Math.max(80, results.indexOf(last) + 1) : 80
  })
  useLayoutEffect(() => {
    scroll.current?.querySelector('article.selected')?.scrollIntoView({ block: 'nearest' })
  }, [mode])
  const selected = new Set(selection.selected.map((m) => m.id))
  // A bottom drawer would cover the second click on the last visible row.
  // Select immediately, but defer the compact drawer over that hit area.
  const [edgeCard, setEdgeCard] = useState<HTMLElement | null>(null)
  useEffect(() => {
    if (!edgeCard) return
    const timer = window.setTimeout(() => {
      setEdgeCard(null)
      requestAnimationFrame(() => {
        if (edgeCard.matches('.selected')) edgeCard.scrollIntoView({ block: 'nearest' })
      })
    }, 450)
    return () => window.clearTimeout(timer)
  }, [edgeCard])
  function choose(m: Model, e: React.MouseEvent<HTMLElement>) {
    if (!project) return open(m)
    const bounds = e.currentTarget.closest('.catalog-body')?.getBoundingClientRect()
    if (e.detail < 2)
      setEdgeCard(
        !selected.size && bounds && bounds.width < 960 && e.clientY > bounds.bottom - 100
          ? e.currentTarget
          : null,
      )
    selection.select(m, e)
  }
  function noResultsAction() {
    if (!ready) return null
    if (filtered)
      return (
        <button className="action" onClick={() => switchTo(location)}>
          {tr('清空筛选')}
        </button>
      )
    if (project && view.folder && view.folder !== manualFolder)
      return (
        <div className="workspace-empty-actions">
          <button type="button" className="action" onClick={createFolder} disabled={busy}>
            <FolderPlus size={15} />
            {tr('新建子文件夹')}
          </button>
          <button type="button" className="action black" onClick={openFolder}>
            <FolderOpen size={15} />
            {tr('打开当前文件夹')}
          </button>
        </div>
      )
    if (project && view.folder)
      return (
        <button className="action" onClick={() => view.setFolder('')}>
          {tr('查看项目全部模型')}
        </button>
      )
    if (project && !projectModels.length)
      return (
        <div className="workspace-empty-actions">
          <button className="action" onClick={importFiles} disabled={busy}>
            <Upload size={15} />
            {tr('导入文件')}
          </button>
          <button className="action black" onClick={connectFolder} disabled={busy}>
            <FolderPlus size={15} />
            {tr('连接文件夹')}
          </button>
        </div>
      )
    return location < 0 ? (
      <button className="action" onClick={() => switchTo(0)}>
        {tr('查看全部模型')}
      </button>
    ) : (
      <button className="action black" onClick={() => (project?.root ? refresh() : importFiles())}>
        {project?.root ? tr('重新扫描') : tr('导入模型')}
      </button>
    )
  }
  return (
    <div className="catalog-body">
      <div
        ref={scroll}
        className="scroll"
        onClick={(e) => {
          if (e.target === e.currentTarget || (e.target as Element).classList.contains('gallery'))
            selection.clear()
        }}
        onScroll={(e) => {
          const el = e.currentTarget
          if (cap < results.length && el.scrollHeight - el.scrollTop - el.clientHeight < 700)
            setCap((c) => c + 80)
        }}
      >
        {!ready && !problem ? (
          <div
            className="gallery grid loading-grid"
            role="status"
            aria-label={tr('正在准备本地模型')}
            style={{ '--card-width': width + 'px' } as React.CSSProperties}
          >
            {Array.from({ length: 8 }, (_, key) => (
              <div key={key}>
                <div className="poster" />
              </div>
            ))}
          </div>
        ) : !results.length ? (
          <div className="empty">
            {busy ? <LoaderCircle className="spin" size={31} /> : <FolderSearch size={34} />}
            <h2>
              {problem
                ? tr('索引暂时不可用')
                : filtered
                  ? tr('没有找到匹配的模型')
                  : location === -3
                    ? tr('所有文件均可访问')
                    : location === -1
                      ? tr('暂无浏览记录')
                      : location === -2
                        ? tr('还没有收藏')
                        : view.folder
                          ? tr('此目录还没有模型')
                          : tr('此项目还没有模型')}
            </h2>
            <p>
              {problem ||
                (filtered
                  ? tr('试试其他关键词，或清空筛选条件。')
                  : location === -3
                    ? tr('原文件移动或被删除后，会出现在这里。')
                    : location === -2
                      ? tr('点击模型旁的爱心即可收藏。')
                      : location === -1
                        ? tr('打开模型详情后，可在这里找到它。')
                        : view.folder
                          ? view.folder === manualFolder
                            ? tr('可通过「导入文件」加入单独的模型。')
                            : tr('将模型放入这个文件夹，工作台会自动更新。')
                          : tr('拖入模型文件或连接本地文件夹。'))}
            </p>
            {problem ? (
              <button className="action" onClick={start}>
                {tr('重新打开索引')}
              </button>
            ) : (
              noResultsAction()
            )}
          </div>
        ) : (
          <div
            className={'gallery ' + mode + (projectList ? ' project-list' : '')}
            style={{ '--card-width': width + 'px' } as React.CSSProperties}
          >
            {mode === 'list' && (
              <div className="list-head" aria-hidden="true">
                <span>{tr('模型名称')}</span>
                {project ? (
                  <>
                    <span>{tr('分类')}</span>
                    <span>{tr('格式')}</span>
                    <span>{tr('大小')}</span>
                    <span>{tr('修改日期')}</span>
                  </>
                ) : (
                  <>
                    <span>{tr('格式')}</span>
                    <span>{tr('大小')}</span>
                    <span>{tr('所属项目')}</span>
                  </>
                )}
                <span>{tr('操作')}</span>
              </div>
            )}
            {results.slice(0, cap).map((m) => (
              <article
                key={m.id}
                className={selected.has(m.id) ? 'selected' : undefined}
                onClick={(e) => choose(m, e)}
                onDoubleClick={(e) => {
                  if (
                    project &&
                    !e.ctrlKey &&
                    !e.metaKey &&
                    !e.shiftKey &&
                    !(e.target as Element).closest('.heart,.more')
                  )
                    open(m)
                }}
                onContextMenu={(e) => modelMenu(e, m, true)}
              >
                <div className="picture">
                  <Poster
                    key={[m.mtime, m.bytes, m.thumbnail, m.missing].join(':')}
                    m={m}
                    onReady={setCover}
                  />
                  {mode === 'grid' && m.asset && (
                    <span
                      className={'asset-stack' + (missingFiles(m).length ? ' has-gap' : '')}
                      title={missingFiles(m).length ? tr('包含缺失或离线文件') : tr('已归组')}
                    >
                      <Layers size={13} />
                      {amount(m.asset.members.length, 'file')}
                    </span>
                  )}
                  {selected.has(m.id) && (
                    <span className="selection-mark" aria-hidden="true">
                      <Check size={13} />
                    </span>
                  )}
                  <button
                    className={'heart ' + (m.favorite ? 'liked' : '')}
                    aria-pressed={m.favorite}
                    aria-label={(m.favorite ? tr('取消收藏') + ' ' : tr('收藏') + ' ') + m.name}
                    title={m.favorite ? tr('取消收藏') : tr('收藏')}
                    onClick={(e) => {
                      e.stopPropagation()
                      favorite(m)
                    }}
                  >
                    <Heart size={16} fill={m.favorite ? 'currentColor' : 'none'} />
                  </button>
                </div>
                <div className="caption">
                  <button
                    className="name"
                    title={m.name}
                    aria-pressed={project ? selected.has(m.id) : undefined}
                    aria-label={(project ? tr('选择模型') + ' ' : tr('查看模型详情') + ' ') + m.name}
                  >
                    {m.name}
                  </button>
                  {projectList ? (
                    <p>
                      <span className="art-info">
                        {term(category(m))}
                        {m.asset ? <small>{amount(m.asset.members.length, 'file')}</small> : null}
                      </span>
                      <span className="art-format">{m.format.toUpperCase()}</span>
                      <span className="art-size">{readable(m.bytes)}</span>
                      <span className="art-date">{stamp(m.mtime)}</span>
                    </p>
                  ) : (
                    <p>
                      <span className="file-format">{m.format.toUpperCase()}</span>
                      <span className="file-size">{readable(m.bytes)}</span>
                      {project ? (
                        <span className="subproject" title={term(category(m))}>
                          {term(category(m))}
                        </span>
                      ) : (
                        <span className="subproject" title={m.project}>
                          {m.project}
                        </span>
                      )}
                    </p>
                  )}
                  {mode === 'list' && (
                    <span title={m.path} className="path">
                      <bdi>{m.path}</bdi>
                    </span>
                  )}
                  <button
                    className="more"
                    aria-label={phrase('more', { name: m.name })}
                    aria-haspopup="menu"
                    title={tr('更多操作')}
                    onClick={(e) => modelMenu(e, m)}
                  >
                    <Ellipsis size={19} />
                  </button>
                </div>
              </article>
            ))}
          </div>
        )}
        {results.length > cap && (
          <button className="next" onClick={() => setCap((c) => c + 80)}>
            {tr('显示更多')}
          </button>
        )}
      </div>
      {project && !(edgeCard && selected.size) && (
        <Inspector
          key={
            selection.selected.length === 1
              ? selection.selected[0].id
              : selection.selected.length
                ? 'multiple'
                : 'overview'
          }
          grouping={grouping}
          project={project}
          models={projectModels}
          selected={selection.selected}
          reclassify={reclassify}
          history={history}
          clear={selection.clear}
          busy={busy}
          setCover={setCover}
          open={open}
          reveal={reveal}
          favorite={favorite}
          batchFavorite={batchFavorite}
        />
      )}
    </div>
  )
}
