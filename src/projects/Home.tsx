import { heading, tr, term, amount, phrase, collator } from '../i18n'
import { useMemo, useState, useRef, useLayoutEffect } from 'react'
import {
  Archive,
  ArrowDownWideNarrow,
  ArrowRight,
  ChevronDown,
  Ellipsis,
  Folder,
  FolderOpen,
  FolderSearch,
  LoaderCircle,
  RefreshCw,
  RotateCcw,
  SlidersHorizontal,
  Box,
  Boxes,
  Layers,
} from 'lucide-react'
import type { Catalog, Model, Project } from '../catalog/types'
import { fileSummary, missingFiles } from '../catalog/assets'
import { modeName } from '../catalog/workflows'
import { category, kindsFor, type GameKind } from '../catalog/categories'
import type { Pending } from '../history/types'
import ChangesShelf from '../history/ChangesShelf'
import Poster from '../catalog/Poster'
import { canPreview, maxPosterBytes } from '../preview/posters'
import { readable } from '../catalog/format'
import { featureArt } from './projects'
import { imageUrl } from '../native/bridge'
import type { Popup, MenuItem } from '../Menu'
import { projectCards, projectSorts, statuses, type HomeFilter, type ProjectCardData } from './projects'
import './home.css'
import './game-home.css'

export function useHome() {
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<HomeFilter>('all')
  const [sort, setSort] = useState(0)
  const scrollTop = useRef(0)
  function reset(archive = false) {
    setFilter(archive ? 'archive' : 'all')
    setQuery('')
    scrollTop.current = 0
  }
  return { query, setQuery, filter, setFilter, sort, setSort, scrollTop, reset }
}

type Props = {
  data: Catalog
  state: ReturnType<typeof useHome>
  popup: Popup
  ready: boolean
  problem: string
  busy: string
  start: () => void
  switchTo: (id: number) => void
  connect: () => void
  projectMenu: (e: React.MouseEvent, p: Project, context?: boolean) => void
  restore: (p: Project) => void
  open: (m: Model) => void
  setCover: (m: Model) => void
  recent: Model[]
  openGroup: (id: number, kind: GameKind) => void
  updates: Pending[]
  history: (model: Model) => void
}

function ProjectArt({ files, onReady }: { files: Model[]; onReady: (m: Model) => void }) {
  const available = files.filter((m) => m.thumbnail && !m.missing && !m.offline)
  const pending = files.filter(
    (m) => !m.thumbnail && !m.offline && !m.missing && canPreview(m) && m.bytes <= maxPosterBytes,
  )
  const pair =
    available.length || pending.length ? [...available, ...pending].slice(0, 2) : files.slice(0, 1)
  return (
    <div className={'cover-stage size-' + pair.length}>
      {pair.length === 0 ? (
        <FolderOpen className="empty-folder" size={65} strokeWidth={1.2} />
      ) : (
        pair.map((m) => (
          <Poster key={[m.id, m.mtime, m.bytes, m.thumbnail].join(':')} m={m} onReady={onReady} />
        ))
      )}
    </div>
  )
}
function Card({ item, actions }: { item: ProjectCardData; actions: Props }) {
  const { p, files, bytes } = item
  const { switchTo, restore, projectMenu, setCover } = actions
  const missing = files.filter((m) => missingFiles(m).length).length
  return (
    <div className="home-card" onContextMenu={(e) => projectMenu(e, p, true)}>
      <button
        className="home-open"
        aria-label={phrase(p.archived ? 'restoreProject' : 'openProject', { name: p.name })}
        onClick={() => (p.archived ? restore(p) : switchTo(p.id))}
        title={[p.name, p.description, ...p.folders.map((f) => f.path)].filter(Boolean).join('\n')}
      >
        <ProjectArt files={files} onReady={setCover} />
        <span className="home-name">
          <Folder size={17} />
          <b>{p.name}</b>
        </span>
        <span className="home-metrics">
          {modeName(p.workflow)}
          <span>·</span>
          {amount(files.length, 'asset')}
          <span>·</span>
          {readable(bytes)}
        </span>
        <span className={'home-state ' + (p.archived ? 'archive' : p.status)}>
          {p.archived ? (
            <>
              <RotateCcw size={13} />
              {tr('恢复项目')}
            </>
          ) : (
            term(statuses[p.status])
          )}
        </span>
        {(p.offline || missing > 0) && (
          <span className="home-warning">
            {p.offline ? tr('目录离线 · 含离线估算') : phrase('missingCount', { n: missing })}
          </span>
        )}
      </button>
      <button
        className="plain home-menu"
        aria-label={phrase('options', { name: p.name })}
        aria-haspopup="menu"
        onClick={(e) => projectMenu(e, p)}
      >
        <Ellipsis size={18} />
      </button>
    </div>
  )
}
function FeaturedProject({ item, actions }: { item: ProjectCardData; actions: Props }) {
  const { p, files } = item
  const featured = files.find((m) => m.asset && !m.offline && !m.missing)
  const art = featureArt(files)
  const groups = kindsFor(p.workflow)
    .map((kind) => ({ kind, models: files.filter((m) => category(m) === kind) }))
    .filter((group) => group.models.length)
  return (
    <section className="game-home">
      <div className="game-feature" onContextMenu={(e) => actions.projectMenu(e, p, true)}>
        <div className="first-project game-open">
          <span className="first-copy">
            <span className="feature-type">
              <Boxes size={18} />
              {modeName(p.workflow)} · {p.demo ? tr('示例项目') : tr('我的项目')}
            </span>
            <b>{p.name}</b>
            <span>
              {amount(files.length, 'asset')} · {amount(fileSummary(files).files, 'file')} ·{' '}
              {term(statuses[p.status])}
            </span>
            <span className="feature-links">
              <button
                className="feature-enter"
                aria-label={phrase('openProject', { name: p.name })}
                onClick={() => actions.switchTo(p.id)}
              >
                <strong>
                  {tr('进入工作区')}
                  <ArrowRight size={15} />
                </strong>
              </button>
              {featured && (
                <button
                  className="feature-asset"
                  title={featured.name + ' · ' + amount(featured.asset?.members.length ?? 1, 'linked')}
                  onClick={() => actions.open(featured)}
                >
                  <Layers size={15} />
                  {tr('查看资产详情')}
                </button>
              )}
            </span>
          </span>
          <span className="feature-models" aria-hidden="true">
            {art.map((m) => (
              <img key={m.id} src={imageUrl(m)} draggable="false" alt="" />
            ))}
          </span>
        </div>
        <button
          className="plain home-menu"
          aria-label={phrase('options', { name: p.name })}
          onClick={(e) => actions.projectMenu(e, p)}
        >
          <Ellipsis size={19} />
        </button>
      </div>
      <section className="project-shelf">
        <div className="shelf-head">
          <h2>{heading('资产分类')}</h2>
          <button className="shelf-more" onClick={() => actions.switchTo(p.id)}>
            {tr('全部模型')}
            <ArrowRight size={15} />
          </button>
        </div>
        <div className="home-grid game-groups">
          {groups.map(({ kind, models }) => {
            const list = models
            return (
              <div className="home-card" key={kind}>
                <button
                  className="home-open"
                  aria-label={phrase('browse', { kind: term(kind) })}
                  onClick={() => actions.openGroup(p.id, kind)}
                >
                  <ProjectArt files={list} onReady={actions.setCover} />
                  <span className="group-label">
                    <b>{term(kind)}</b>
                    <small>{amount(models.length, 'asset')}</small>
                    <ArrowRight size={15} />
                  </span>
                </button>
              </div>
            )
          })}
        </div>
      </section>
    </section>
  )
}
function FirstProject({ examples, connect }: { examples: Model[]; connect: () => void }) {
  return (
    <button className="first-project" onClick={connect} aria-label={tr('从文件夹创建项目')}>
      <span className="first-copy">
        <b>{tr('拖入文件夹，创建第一个项目')}</b>
        <span>{tr('自动索引目录中的 3D 模型，原文件保留在原处。')}</span>
        <strong>
          {tr('选择本地文件夹')} <ArrowRight size={15} />
        </strong>
      </span>
      <span className="sample-folder" aria-hidden="true">
        <i className="folder-back" />
        {examples.map((m) => (
          <img key={m.id} src={imageUrl(m)} alt="" draggable="false" />
        ))}
        <span className="folder-glass">
          <Box size={25} />
        </span>
      </span>
    </button>
  )
}

export default function Home(props: Props) {
  const { data, state, popup, ready, problem, busy, start, switchTo, connect, setCover, open, recent } =
    props
  const { query, filter, setFilter, sort, setSort, scrollTop, reset } = state
  const scroll = useRef<HTMLDivElement>(null)
  const filtered = !!query.trim() || (filter !== 'archive' && filter !== 'all')
  const archived = filter === 'archive'
  const compareNames = collator()
  const items = useMemo(
    () => projectCards(data.projects, data.models, query, filter, sort, compareNames),
    [data, query, filter, sort, compareNames],
  )
  const own = items.filter((i) => !i.p.demo)
  const samples = items.filter((i) => i.p.demo)
  const fresh = !filtered && !archived && !own.length
  const featuredProject = fresh ? samples.find(({ files }) => files.length > 0) : undefined
  const demoArt = featureArt(samples.flatMap((i) => i.files))
  const other = (own.length ? own : samples).flatMap((i) => i.files).sort((a, b) => b.mtime - a.mtime)
  const strip = recent.length ? recent.slice(0, 6) : other.slice(0, 6)
  useLayoutEffect(() => {
    const el = scroll.current
    if (!el) return
    el.scrollTop = scrollTop.current
    return () => {
      scrollTop.current = el.scrollTop
    }
  }, [scrollTop])
  function filters() {
    return (
      <div className="home-controls">
        {!archived && (
          <button
            className="plain"
            aria-label={tr('筛选项目状态')}
            aria-haspopup="menu"
            onClick={(e) =>
              popup(e, [
                [tr('全部状态'), () => setFilter('all'), undefined, filter === 'all'],
                ...Object.entries(statuses).map(([id, label]): MenuItem => [
                  term(label),
                  () => setFilter(id as HomeFilter),
                  undefined,
                  filter === id,
                ]),
              ])
            }
          >
            <SlidersHorizontal size={15} />
            {filter === 'all' ? tr('全部状态') : term(statuses[filter])}
            <ChevronDown size={13} />
          </button>
        )}
        <button
          className="plain"
          aria-haspopup="menu"
          aria-label={tr('项目排序')}
          onClick={(e) =>
            popup(
              e,
              projectSorts.map((s, n) => [term(s), () => setSort(n), undefined, n === sort]),
            )
          }
        >
          <ArrowDownWideNarrow size={16} />
          {term(projectSorts[sort])}
          <ChevronDown size={13} />
        </button>
      </div>
    )
  }
  function group(title: string, cards: ProjectCardData[], controls: boolean) {
    return (
      <section className="project-shelf">
        <div className="shelf-head">
          <h2>{title}</h2>
          <small>{cards.length}</small>
          {controls && filters()}
        </div>
        <div className="home-grid">
          {cards.map((item) => (
            <Card key={item.p.id} item={item} actions={props} />
          ))}
        </div>
      </section>
    )
  }
  return (
    <div className="home-scroll" ref={scroll}>
      {!ready ? (
        <div className="empty">
          {problem ? (
            <>
              <h2>{tr('索引暂时不可用')}</h2>
              <p>{problem}</p>
              <button className="action" onClick={start}>
                <RefreshCw size={16} />
                {tr('重新打开索引')}
              </button>
            </>
          ) : (
            <LoaderCircle className="spin" />
          )}
        </div>
      ) : (
        <>
          {fresh && !featuredProject && (
            <FirstProject examples={demoArt.slice(0, 2)} connect={connect} />
          )}
          {!items.length && (filtered || archived) ? (
            <div className="empty">
              {filtered ? <FolderSearch size={36} /> : <Archive size={36} />}
              <h2>{filtered ? tr('没有找到匹配的项目') : tr('还没有归档项目')}</h2>
              <p>
                {filtered
                  ? tr('可以搜索项目名称、说明或文件夹路径。')
                  : tr('从项目菜单中归档后，项目记录将保留在这里。')}
              </p>
              <button className="action" onClick={() => reset(archived && filtered)}>
                {filtered ? tr('清空筛选') : tr('返回项目首页')}
              </button>
            </div>
          ) : (
            <>
              {archived ? (
                group(tr('归档项目'), items, true)
              ) : (
                <>
                  {own.length > 0 && group(tr('我的项目'), own, true)}
                  {!filtered && (
                    <ChangesShelf
                      updates={props.updates}
                      models={items.flatMap((x) => x.files)}
                      history={props.history}
                      open={open}
                    />
                  )}
                  {featuredProject ? (
                    <>
                      <FeaturedProject item={featuredProject} actions={props} />
                      {samples.length > 1 && (
                        <details className="legacy-samples">
                          <summary>
                            {tr('其他示例项目 ·')} {samples.length - 1}
                          </summary>
                          {group(
                            tr('其他示例'),
                            samples.filter((item) => item !== featuredProject),
                            false,
                          )}
                        </details>
                      )}
                    </>
                  ) : (
                    samples.length > 0 && group(heading('示例项目'), samples, !own.length)
                  )}
                  {!filtered && (!featuredProject || recent.length > 0) && strip.length > 0 && (
                    <section className="project-shelf quick-shelf">
                      <div className="shelf-head">
                        <h2>{recent.length ? tr('最近浏览') : tr('最近修改')}</h2>
                        <button className="shelf-more" onClick={() => switchTo(recent.length ? -1 : 0)}>
                          {recent.length ? tr('查看全部') : tr('全部模型')}
                          <ArrowRight size={15} />
                        </button>
                      </div>
                      <div className="home-strip">
                        {strip.map((m) => (
                          <button
                            className="quick-model"
                            key={m.id}
                            onClick={() => open(m)}
                            title={m.name + ' · ' + m.project}
                          >
                            <Poster m={m} onReady={setCover} />
                            <span>{m.name}</span>
                          </button>
                        ))}
                      </div>
                    </section>
                  )}
                </>
              )}
            </>
          )}
          {busy && (
            <div className="home-progress" role="status">
              <LoaderCircle className="spin" size={14} />
              {busy}
            </div>
          )}
        </>
      )}
    </div>
  )
}
