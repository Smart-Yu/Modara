import { tr, amount, useLanguage, phrase } from './i18n'
import LaunchPrompt from './native/LaunchPrompt'
import { useMemo, useState, useEffect, useRef, useCallback } from 'react'
import {
  Archive,
  History,
  RotateCcw,
  ArrowLeft,
  Plus,
  Settings2,
  Copy,
  ChevronDown,
  FolderOpen,
  FolderPlus,
  Heart,
  LayoutGrid,
  LoaderCircle,
  PanelLeft,
  Pencil,
  Search,
  Trash2,
  Upload,
  X,
  Box,
  ExternalLink,
} from 'lucide-react'
import GroupEditor, { type GroupRequest, type GroupHandle } from './catalog/GroupEditor'
import { looseFileIds, assetCatalog, patchGroup, previewFile, assetFiles } from './catalog/assets'
import { api } from './native/bridge'
import { useDesktopEvents } from './native/useDesktopEvents'
import type { Catalog, Model, Project, Audit, ModelChanges } from './catalog/types'
import { useCatalogView } from './catalog/useCatalogView'
import { readable } from './catalog/format'
import Detail from './preview/Detail'
import type { GameKind } from './catalog/categories'
import { modeName, type Workflow } from './catalog/workflows'
import HistoryDialog from './history/HistoryDialog'
import type { Pending } from './history/types'
import Library from './history/Library'
import SavedViews from './history/SavedViews'
import RelinkDialog from './projects/RelinkDialog'
import TextureGrid from './catalog/Textures'
import { TextureAssets } from './catalog/TextureUsage'
import Gallery from './catalog/Gallery'
import Toolbar from './catalog/Toolbar'
import Sidebar from './projects/Sidebar'
import AuditReport from './projects/AuditReport'
import ProjectDialog, { DialogLayer, type Dialog } from './projects/ProjectDialog'
import ContextMenu, { type Menu, type MenuItem } from './Menu'
import { useSkin } from './skins'
import SkinSlot from './skins/SkinSlot'
import LanguagePicker from './i18n/LanguagePicker'
import './app.css'
import './catalog/gallery.css'
import './projects/dialogs.css'

import Home, { useHome } from './projects/Home'
import ProjectOptions, { type Options } from './projects/ProjectOptions'
import FolderTree from './projects/FolderTree'
import FolderDialog from './projects/FolderDialog'
import { homeId, fileName, manualFolder } from './projects/projects'
import { useSelection } from './catalog/useSelection'
import './projects/workspace.css'

const empty: Catalog = { models: [], projects: [], skipped: 0 }

export default function App() {
  useLanguage()
  const appearance = useSkin()
  const [group, setGroup] = useState<GroupRequest | null>(null)
  const groupRef = useRef<GroupHandle>(null)
  const [raw, setData] = useState<Catalog>(empty),
    [ready, setReady] = useState(false)
  const data = useMemo(() => assetCatalog(raw), [raw])
  const home = useHome()
  const catalog = useMemo(() => {
    const archived = new Set(data.projects.filter((p) => p.archived).map((p) => p.id))
    if (!archived.size) return data
    return {
      ...data,
      projects: data.projects.filter((p) => !p.archived),
      models: data.models.filter((m) => !archived.has(m.projectId)),
    }
  }, [data])
  const view = useCatalogView(catalog)
  const selection = useSelection(view)
  const { location, project, title, size, results } = view
  const loose = useMemo(() => (project ? looseFileIds(raw, project.id).size : 0), [raw, project])
  const atHome = location === homeId
  const archive = atHome && home.filter === 'archive'
  const { query, setQuery } = atHome ? home : view
  const [newFolder, showFolderDialog] = useState<{ project: Project; parent: string } | null>(null)
  const [options, setOptions] = useState<Options | null>(null)
  const [mode, setMode] = useState('grid')
  const [width, setWidth] = useState(184),
    [side, setSide] = useState(true)
  const [selected, setSelected] = useState<number | null>(null),
    [menu, setMenu] = useState<Menu | null>(null)
  const [dialog, setDialog] = useState<Dialog | null>(null),
    [note, setNote] = useState(''),
    [busy, setBusy] = useState('')
  const [problem, setProblem] = useState(''),
    [drag, setDrag] = useState(false)

  const [audit, setAudit] = useState<Audit | null>(null)
  const [remove, setRemove] = useState<Model | null>(null)

  const search = useRef<HTMLInputElement>(null),
    blocked = useRef(false)
  const timer = useRef(0)
  const dirty = useRef(false)
  const { projects, models } = catalog
  const [historyId, setHistoryId] = useState<number | null>(null)
  const [library, setLibrary] = useState<number | null>(null)
  const [relink, setRelink] = useState<{ project: Project; path: string } | null>(null)
  const [editingView, editView] = useState(false)
  const [updates, setUpdates] = useState<Pending[]>([])
  const [revision, requestUpdates] = useState(0)
  const historyModel =
    historyId === null
      ? undefined
      : (models.find((m) => m.id === historyId) ?? raw.models.find((m) => m.id === historyId))
  const modal = !!historyModel || library !== null || !!relink || editingView
  useEffect(() => {
    if (!ready) return
    let live = true
    const handle = window.setTimeout(() => {
      api
        .changes()
        .then((changes) => {
          if (live) setUpdates(changes)
        })
        .catch((e) => {
          if (live) say(String(e))
        })
    }, 230)
    return () => {
      live = false
      window.clearTimeout(handle)
    }
  }, [ready, raw.projects, revision])
  function history(model: Model) {
    setMenu(null)
    setHistoryId(model.id)
  }
  function say(text: string) {
    clearTimeout(timer.current)
    setNote(text)
    timer.current = window.setTimeout(() => setNote(''), 3600)
  }

  function switchTo(id: number, showArchive = false) {
    if (id === homeId && (home.filter === 'archive') !== showArchive) home.reset(showArchive)
    if (id > 0 && location !== id) {
      const openedAt = Date.now()
      setData((old) => ({
        ...old,
        projects: old.projects.map((p) => (p.id === id ? { ...p, openedAt } : p)),
      }))
      api.touchProject(id, openedAt).catch((e) => say(String(e)))
    }
    setMode((old) => (old === 'textures' ? 'grid' : old))
    view.select(id)
    selection.clear()
    setMenu(null)
    setSelected(null)
  }
  function ask(type: Dialog['type'], p?: Project) {
    setMenu(null)
    setDialog({ type, project: p })
  }
  function askFolder(p: Project, parent?: string) {
    setMenu(null)
    showFolderDialog({ project: p, parent: parent ?? (project?.id === p.id ? view.folder : '') })
  }
  const active = selected
    ? (models.find((m) => m.id === selected) ?? raw.models.find((m) => m.id === selected))
    : undefined
  const peers = useMemo(
    () => (active ? models.filter((m) => m.projectId === active.projectId) : []),
    [active, models],
  )
  function grouping(items = selection.selected) {
    const projectId = items[0]?.projectId ?? project?.id
    if (!projectId) return
    if (items.some((m) => m.projectId !== projectId)) {
      say(tr('请在同一项目中选择文件'))
      return
    }
    if (items.filter((m) => m.asset).length > 1) {
      say(tr('请只选择一项已有资产，再添加未归组的文件'))
      return
    }
    setMenu(null)
    setGroup({ projectId, models: items })
  }
  function saved(data: Catalog, id: number | null) {
    setData(data)
    setGroup(null)
    selection.clear()
    if (group && group.projectId === location && !active) view.select(location)
    setSelected(id)
    say(id ? tr('资产文件已保存') : tr('已解除归组，原文件保留在原处'))
  }
  const searchPosition = selected ? results.findIndex((m) => m.id === selected) : -1
  const sequence = atHome || searchPosition < 0 ? peers : results
  const position = sequence === peers ? peers.findIndex((m) => m.id === selected) : searchPosition

  const pendingChange = useRef(0)
  async function task<T>(
    text: string,
    run: () => Promise<T>,
    done: (value: T) => void,
    background = false,
  ) {
    if (blocked.current) return
    blocked.current = true
    setBusy(text)
    if (!background) setMenu(null)
    try {
      done(await run())
      setProblem('')
    } catch (err) {
      say(String(err))
      if (!ready) setProblem(String(err))
    } finally {
      blocked.current = false
      setBusy('')
      if (dirty.current) {
        dirty.current = false
        directory()
      }
    }
  }
  function refresh(auto = false) {
    if (blocked.current) {
      dirty.current = true
      return
    }
    task(
      tr('扫描中'),
      () => api.scan(auto ? null : (project?.id ?? null)),
      (next) => {
        setData(next)
        if (!auto)
          say(
            next.skipped ? phrase('scanned', { items: amount(next.skipped, 'item') }) : tr('索引已更新'),
          )
      },
      auto,
    )
  }
  function add(which: 'drop' | 'files' | 'folder') {
    if (which !== 'files' || !project) {
      setOptions({ type: which, project })
      return
    }
    beginImport('files', project?.id ?? null)
  }
  function beginImport(which: 'drop' | 'files' | 'folder', id: number | null, workflow?: Workflow) {
    if (blocked.current) return
    setOptions(null)
    task(
      which === 'folder' ? tr('正在连接') : tr('正在导入'),
      () => api.add(which, id, workflow),
      (next) => {
        if (!next) return
        setData(next)
        switchTo(next.activeId || 0)
        const n = assetCatalog(next).models.filter((m) => m.projectId === next.activeId).length
        say(
          phrase('imported', { assets: amount(n, 'asset') }) +
            (next.skipped ? phrase('skipped', { items: amount(next.skipped, 'item') }) : ''),
        )
      },
    )
  }
  function saveProject(p: Project) {
    const restoring = !p.archived && !!data.projects.find((item) => item.id === p.id)?.archived
    task(
      tr('更新项目'),
      () => api.projectInfo(p),
      (next) => {
        setData(next)
        setOptions(null)
        if (p.archived) {
          if (location === p.id) switchTo(homeId)
          say(phrase('archived', { name: p.name }))
        } else if (restoring) {
          home.reset()
          switchTo(p.id)
          say(tr('已恢复项目'))
        } else say(tr('项目设置已保存'))
      },
    )
  }
  function disconnect(p: Project, path: string, keep: boolean) {
    task(
      tr('断开目录'),
      () => api.disconnect(p.id, path, keep),
      (next) => {
        setData(next)
        setOptions(null)
        view.setFolder('')
        selection.clear()
        say(tr('目录已断开，磁盘原件未改动'))
      },
    )
  }
  function batchFavorite(items: Model[], favorite: boolean) {
    const changed = items.filter((m) => m.favorite !== favorite)
    if (!changed.length) return
    task(
      tr('更新收藏'),
      () =>
        api.setFavorites(
          changed.map((m) => m.id),
          favorite,
        ),
      (next) => {
        setData(next)
        say(phrase(favorite ? 'fav' : 'unfav', { models: amount(changed.length, 'model') }))
      },
    )
  }
  function changeProject(name: string, workflow: Workflow) {
    if (!dialog) return
    const remove = dialog.type === 'remove'
    if (!remove && !name.trim()) return
    task(
      tr('更新项目'),
      () => api.editProject(dialog.project?.id ?? null, name, remove, workflow),
      (next) => {
        setData(next)
        setDialog(null)
        if (next.activeId) switchTo(next.activeId)
        if (remove && dialog.project?.id === location) switchTo(homeId)
        if (remove) say(tr('已移除项目索引，原文件保留在磁盘中'))
      },
    )
  }
  const classificationQueue = useRef(Promise.resolve())
  function reclassify(m: Model, kind: GameKind | 'auto') {
    const mode = m.workflow ?? projects.find((p) => p.id === m.projectId)?.workflow
    if (!mode) return
    // The native index lock serializes folder scans and edits. Never discard a user's selection during refresh.
    classificationQueue.current = classificationQueue.current
      .then(async () => {
        const next = await api.classify(m.id, mode, kind === 'auto' ? null : kind)
        setData(next)
      })
      .catch((e) => {
        say(String(e))
        refresh(true)
      })
  }
  function patch(m: Model, changes: ModelChanges) {
    const next = { ...m, ...changes }
    const merge = (v: Model) => (v.id === m.id ? { ...v, ...changes } : v)
    setData((old) =>
      m.asset
        ? { ...old, groups: old.groups?.map((g) => (g.id === m.asset?.id ? patchGroup(g, changes) : g)) }
        : { ...old, models: old.models.map(merge) },
    )
    api.update(next).catch((e) => {
      say(String(e))
      refresh(true)
    })
  }
  const setCover = useCallback((m: Model) => {
    setData((old) => ({
      ...old,
      models: old.models.map((v) =>
        v.id === m.id && v.mtime === m.mtime ? { ...v, thumbnail: true } : v,
      ),
    }))
  }, [])
  function open(m: Model) {
    setSelected(m.id)
    setMenu(null)
    if (location !== -1) patch(m, { viewed: Date.now() })
  }
  function shell(kind: 'folder' | 'tools' | 'data' | 'open' | 'reveal', id = 0) {
    api.open(kind, id).catch((e) => say(String(e)))
  }
  function inspect() {
    task(
      tr('检查重复与依赖'),
      () => api.audit(project?.id ?? null),
      (result) => setAudit(result),
    )
  }

  function popup(e: React.MouseEvent, items: MenuItem[], context = false) {
    e.preventDefault()
    e.stopPropagation()
    const r = e.currentTarget.getBoundingClientRect()
    const x = context ? e.clientX : r.right
    const y = context ? e.clientY : r.bottom + 4
    setMenu({ x, y, items, context })
  }
  function projectMenu(e: React.MouseEvent, p: Project, context = false) {
    const items: MenuItem[] = p.archived
      ? [[tr('恢复项目'), () => saveProject({ ...p, archived: false }), RotateCcw]]
      : [
          [tr('项目设置'), () => setOptions({ type: 'info', project: p }), Settings2],
          [tr('重命名项目'), () => ask('rename', p), Pencil],
        ]
    if (!p.archived) {
      items.push([tr('新建文件夹'), () => askFolder(p), FolderPlus])
      if (p.root) items.push([tr('打开项目文件夹'), () => shell('folder', p.id), FolderOpen])
      items.push([tr('归档项目'), () => setOptions({ type: 'archive', project: p }), Archive])
    }
    items.push([tr('移除项目'), () => ask('remove', p), Trash2])
    popup(e, items, context)
  }
  function modelMenu(e: React.MouseEvent, m: Model, context = false) {
    const items: MenuItem[] = [
      [tr('查看资产详情'), () => open(m), Box],
      [tr('版本记录'), () => history(m), History],
      [
        m.asset ? tr('管理文件') : tr('文件归组'),
        () => grouping(selection.selected.includes(m) ? selection.selected : [m]),
        FolderPlus,
      ],
      [m.favorite ? tr('取消收藏') : tr('添加收藏'), () => patch(m, { favorite: !m.favorite }), Heart],
      [
        tr('复制路径'),
        () =>
          navigator.clipboard
            .writeText(m.path)
            .then(() => say(tr('已复制模型路径')))
            .catch(() => say(tr('无法写入剪贴板'))),
        Copy,
      ],
    ]
    if (!m.missing && !m.offline)
      items.push(
        [tr('打开所在位置'), () => shell('reveal', previewFile(m).id), FolderOpen],
        [tr('默认程序打开'), () => shell('open', previewFile(m).id), ExternalLink],
      )
    if (m.manual && !m.asset) items.push([tr('移出项目'), () => setRemove(m), Trash2])
    popup(e, items, context)
  }

  function start() {
    task(tr('打开索引'), api.load, ([next, showcase, pendingImport]) => {
      setReady(true)
      setData(next)
      if (pendingImport) setOptions({ type: 'drop' })
      else if (showcase) {
        const examples = assetCatalog(next).models.filter((m) => m.asset && !m.missing && !m.offline)
        const sample = next.projects
          .filter((p) => p.demo && !p.archived)
          .map((p) => examples.find((m) => m.projectId === p.id))
          .find((m) => m !== undefined)
        if (sample) {
          switchTo(sample.projectId)
          setSelected(sample.id)
        }
      }
      directory()
    })
  }
  function directory() {
    clearTimeout(pendingChange.current)
    pendingChange.current = window.setTimeout(() => refresh(true), 950)
  }
  function dropped() {
    setDrag(false)
    if (group) {
      groupRef.current?.drop()
      return
    }
    if (!modal && !dialog && !options && !active && !audit && !remove && !newFolder) add('drop')
  }
  function keyboard(e: KeyboardEvent) {
    if (
      group ||
      e.isComposing ||
      e.defaultPrevented ||
      modal ||
      document.querySelector('.texture-dialog,.launch-prompt,.delivery')
    )
      return
    if (newFolder) {
      if (e.key === 'Escape' && !busy) showFolderDialog(null)
      return
    }
    if (options) {
      if (e.key === 'Escape') setOptions(null)
      return
    }
    if (audit || remove) {
      if (e.key === 'Escape') {
        setAudit(null)
        setRemove(null)
      }
      return
    }
    if (dialog || selected) {
      if (e.key === 'Escape' && dialog) setDialog(null)
      return
    }
    const target = e.target instanceof HTMLElement ? e.target : null
    const editing = target?.matches('input:not([type=range]),textarea,select,[contenteditable=true]')
    if (e.key === 'Escape') {
      if (menu) setMenu(null)
      else if (!editing && selection.selected.length) selection.clear()
      else {
        setQuery('')
        search.current?.blur()
      }
    }
    if (menu || (editing && !((e.metaKey || e.ctrlKey) && ['k', 'f'].includes(e.key.toLowerCase()))))
      return
    if (
      e.code === 'Space' &&
      selection.selected.length === 1 &&
      !target?.closest('button:not(.name),input')
    ) {
      e.preventDefault()
      if (!e.repeat) open(selection.selected[0])
      return
    }
    if (e.altKey && e.key === 'ArrowLeft' && !atHome) {
      e.preventDefault()
      switchTo(homeId)
      return
    }
    if (e.ctrlKey || e.metaKey) {
      if (project && e.key.toLowerCase() === 'g') {
        e.preventDefault()
        grouping()
        return
      }
      if (['k', 'f', 'o', 'n', 'r'].includes(e.key.toLowerCase())) e.preventDefault()
      if (['k', 'f'].includes(e.key.toLowerCase())) search.current?.select()
      if (e.key.toLowerCase() === 'o') add(e.shiftKey ? 'folder' : 'files')
      if (e.key.toLowerCase() === 'n') {
        if (project && e.shiftKey) askFolder(project)
        else ask('new')
      }
      if (e.key.toLowerCase() === 'r') refresh()
    }
    if (e.key === 'F5') {
      e.preventDefault()
      refresh()
    }
  }

  useDesktopEvents({
    onKey: keyboard,
    onResize: () => setMenu(null),
    onDirectory: directory,
    onDrop: dropped,
    onDrag: setDrag,
  })
  const openInitialCatalog = useRef(start)
  useEffect(() => {
    openInitialCatalog.current()
    return () => {
      clearTimeout(timer.current)
      clearTimeout(pendingChange.current)
    }
  }, [])

  return (
    <TextureAssets.Provider
      value={{
        models,
        open: (m) => {
          if (project && project.id !== m.projectId) switchTo(m.projectId)
          open(m)
        },
      }}
    >
      <div className={'frame ' + (side ? '' : 'minimized')} onClick={() => menu && setMenu(null)}>
        {side && (
          <Sidebar
            appearance={
              <>
                <LanguagePicker disabled={!!busy} />
                <SkinSlot {...appearance} />
              </>
            }
            view={view}
            projects={projects}
            tree={
              project && (
                <FolderTree
                  key={project.id}
                  project={project}
                  models={view.projectModels}
                  folder={view.folder}
                  onChoose={view.setFolder}
                  create={(parent) => askFolder(project, parent)}
                  connect={() => add('folder')}
                  open={(path) => api.openFolder(project.id, path).catch((e) => say(String(e)))}
                  relink={(path) => setRelink({ project, path })}
                  disconnect={(path) => setOptions({ type: 'disconnect', project, path })}
                  popup={popup}
                />
              )
            }
            archive={archive}
            archiveCount={data.projects.length - projects.length}
            showArchive={() => switchTo(homeId, true)}
            busy={!!busy}
            switchTo={switchTo}
            collapse={() => setSide(false)}
            ask={ask}
            connect={() => add('folder')}
            projectMenu={projectMenu}
            library={() => setLibrary(0)}
            inspect={inspect}
          />
        )}
        <main>
          <header>
            {!side && (
              <>
                <button className="plain" title={tr('展开侧栏')} onClick={() => setSide(true)}>
                  <PanelLeft size={20} />
                </button>
                <LanguagePicker compact disabled={!!busy} />
                <SkinSlot {...appearance} compact />
              </>
            )}
            <div className="view-title">
              {(!atHome || archive) && (
                <button
                  className="plain back-home"
                  aria-label={tr('返回项目首页')}
                  title={tr('返回项目首页  Alt+←')}
                  onClick={() => switchTo(homeId)}
                >
                  <ArrowLeft size={19} />
                </button>
              )}
              <h1 title={title}>{archive ? tr('已归档') : title}</h1>
              {project && (
                <button
                  className="plain"
                  title={tr('项目选项')}
                  onClick={(e) => projectMenu(e, project)}
                >
                  <ChevronDown size={17} />
                </button>
              )}
              {project && (
                <button
                  className="mode-shortcut"
                  onClick={() => setOptions({ type: 'info', project })}
                  title={tr('切换项目工作模式')}
                >
                  {modeName(project.workflow)}
                </button>
              )}
              {!atHome && (!side || view.filtered) && (
                <span className="result-count" aria-label={amount(results.length, 'asset')}>
                  {results.length}
                </span>
              )}
            </div>
            <div className="lookup">
              <Search size={16} />
              <input
                ref={search}
                type="search"
                aria-label={tr('搜索')}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={atHome ? tr('搜索项目、说明或目录') : tr('搜索资产、文件名或标签')}
              />
              {query ? (
                <button
                  aria-label={tr('清除搜索')}
                  onClick={() => {
                    setQuery('')
                    search.current?.focus()
                  }}
                >
                  <X size={15} />
                </button>
              ) : (
                <kbd>Ctrl K</kbd>
              )}
            </div>
            {atHome ? (
              <>
                <button className="action" onClick={() => add('folder')} disabled={!!busy || !ready}>
                  <FolderPlus size={16} />
                  {tr('连接文件夹')}
                </button>
                <button className="action black" onClick={() => ask('new')} disabled={!!busy || !ready}>
                  <Plus size={17} />
                  {tr('新建项目')}
                </button>
              </>
            ) : (
              <>
                <button
                  className="action"
                  onClick={() => add('files')}
                  title={tr('导入模型、工程和贴图  Ctrl+O')}
                  disabled={!!busy}
                >
                  <Upload size={16} />
                  {tr('导入文件')}
                </button>
                <button
                  className="action black"
                  onClick={() => add('folder')}
                  title={tr('连接项目目录  Ctrl+Shift+O')}
                  disabled={!!busy}
                >
                  <FolderPlus size={16} />
                  {tr('连接文件夹')}
                </button>
              </>
            )}
          </header>
          {atHome ? (
            <Home
              data={data}
              state={home}
              popup={popup}
              ready={ready}
              problem={problem}
              busy={busy}
              start={start}
              switchTo={switchTo}
              connect={() => add('folder')}
              projectMenu={projectMenu}
              restore={(p) => saveProject({ ...p, archived: false })}
              open={open}
              setCover={setCover}
              recent={view.subsets[1]}
              openGroup={(id, kind) => {
                switchTo(id)
                view.setTag(kind)
              }}
              updates={updates}
              history={history}
            />
          ) : (
            <>
              {project && view.folder && (
                <div
                  className="path-crumb"
                  title={view.folder === manualFolder ? tr('单独导入') : view.folder}
                >
                  <FolderOpen size={14} />
                  <span>{view.folder === manualFolder ? tr('单独导入') : fileName(view.folder)}</span>
                  <button
                    className="plain"
                    onClick={() => view.setFolder('')}
                    title={tr('查看项目内全部')}
                  >
                    <X size={14} />
                  </button>
                </div>
              )}
              <Toolbar
                view={view}
                busy={!!busy}
                mode={mode}
                setMode={(value) => {
                  if (value === 'textures') selection.clear()
                  setMode(value)
                }}
                popup={popup}
                refresh={refresh}
              />
              {project?.offline && (
                <aside className="offline">
                  {phrase('offline', {
                    folders: amount(project.folders.filter((f) => f.offline).length, 'folder'),
                  })}

                  {!project.demo && project.folders.filter((f) => f.offline).length === 1 && (
                    <button
                      className="md-find-folder"
                      onClick={() => {
                        const folder = project.folders.find((f) => f.offline)
                        if (folder) setRelink({ project, path: folder.path })
                      }}
                    >
                      {tr('重新定位目录')}
                    </button>
                  )}
                </aside>
              )}

              {project && (
                <SavedViews
                  key={JSON.stringify([project.id, ...project.folders.map((f) => f.path)])}
                  view={view}
                  loose={loose}
                  grouping={() => grouping()}
                  say={say}
                  onEditing={editView}
                />
              )}
              {project && mode === 'textures' ? (
                <TextureGrid key={project.id} models={results} open={open} />
              ) : (
                <Gallery
                  grouping={() => grouping()}
                  history={history}
                  reclassify={reclassify}
                  key={JSON.stringify([
                    location,
                    view.folder,
                    view.sort,
                    view.tag,
                    mode,
                    query,
                    view.format,
                  ])}
                  view={view}
                  mode={mode}
                  width={width}
                  busy={!!busy}
                  ready={ready}
                  problem={problem}
                  start={start}
                  open={open}
                  setCover={setCover}
                  favorite={(m) => patch(m, { favorite: !m.favorite })}
                  modelMenu={modelMenu}
                  switchTo={switchTo}
                  refresh={refresh}
                  importFiles={() => add('files')}
                  selection={selection}
                  projectModels={view.projectModels}
                  connectFolder={() => add('folder')}
                  createFolder={() => project && askFolder(project)}
                  openFolder={() =>
                    project && api.openFolder(project.id, view.folder).catch((e) => say(String(e)))
                  }
                  reveal={(m) => shell('reveal', previewFile(m).id)}
                  batchFavorite={batchFavorite}
                />
              )}
              <footer>
                <span className="total" aria-live="polite" aria-atomic="true">
                  {selection.selected.length > 0 && (
                    <>
                      {tr('已选')} {selection.selected.length}
                      <span> / </span>
                    </>
                  )}
                  {amount(results.length, 'asset')}
                  <span> · </span>
                  {amount(view.fileCount, 'file')}
                  <span> · </span>
                  {readable(size)}
                  {project?.offline ? tr('（含离线估算）') : ''}
                </span>
                <div className="space" />
                <span className="watch">
                  {busy ? (
                    <>
                      <LoaderCircle className="spin" size={13} />
                      {busy}
                    </>
                  ) : project?.root ? (
                    <button title={project.root} onClick={() => shell('folder', project.id)}>
                      <FolderOpen size={14} />
                      <span>{project.demo ? tr('示例项目 /') + ' ' + project.name : project.root}</span>
                    </button>
                  ) : null}
                </span>
                {mode === 'grid' && (
                  <div className="zoom">
                    <LayoutGrid size={12} aria-hidden="true" />
                    <input
                      type="range"
                      min={152}
                      max={345}
                      step={1}
                      value={width}
                      aria-label={tr('缩略图大小')}
                      onChange={(e) => setWidth(+e.target.value)}
                    />
                    <LayoutGrid size={17} aria-hidden="true" />
                  </div>
                )}
              </footer>
            </>
          )}
        </main>

        {newFolder && (
          <FolderDialog
            project={newFolder.project}
            initial={newFolder.parent}
            busy={!!busy}
            onClose={() => showFolderDialog(null)}
            create={(parent, name) =>
              task(
                tr('正在创建文件夹'),
                () => api.createFolder(newFolder.project.id, parent, name),
                ([next, path]) => {
                  setData(next)
                  switchTo(newFolder.project.id)
                  view.setFolder(path)
                  showFolderDialog(null)
                  setSide(true)
                  say(tr('已创建文件夹 ·') + ' ' + name)
                },
              )
            }
          />
        )}
        {menu && <ContextMenu menu={menu} close={() => setMenu(null)} />}
        {group && (
          <GroupEditor
            ref={groupRef}
            request={group}
            data={raw}
            setCover={setCover}
            imported={setData}
            saved={saved}
            close={() => setGroup(null)}
          />
        )}
        {active && (
          <Detail
            key={active.projectId}
            appearance={
              <>
                <LanguagePicker compact disabled={!!busy} />
                <SkinSlot {...appearance} compact />
              </>
            }
            model={active}
            reclassify={reclassify}
            position={position}
            total={sequence.length}
            peers={peers}
            setCover={setCover}
            history={history}
            onPick={open}
            manage={() => grouping([active])}

            onClose={() => setSelected(null)}
            onUpdate={(changes) => patch(active, changes)}
            onReveal={(m) => shell('reveal', m.id)}
            onOpen={(m) => shell('open', m.id)}
            hasPrev={position > 0}
            hasNext={position >= 0 && position < sequence.length - 1}
            onNavigate={(n) => {
              if (sequence[position + n]) open(sequence[position + n])
            }}
          />
        )}

        {relink && (
          <RelinkDialog
            {...relink}
            close={() => setRelink(null)}
            done={(next, path) => {
              setData(next)
              switchTo(relink.project.id)
              view.setFolder(path)
              setRelink(null)
              say(tr('目录位置已更新'))
            }}
          />
        )}
        {historyModel && (
          <HistoryDialog
            key={historyModel.id}
            model={historyModel}
            close={() => setHistoryId(null)}
            changed={() => requestUpdates((n) => n + 1)}
            openLibrary={(id) => {
              setHistoryId(null)
              setSelected(null)
              setLibrary(id)
            }}
          />
        )}
        {library !== null && (
          <Library
            initial={library}
            projects={projects}
            close={() => setLibrary(null)}
            done={(entity, next) => {
              const copied = assetCatalog(next).models.find((m) => m.id === entity)
              setData(next)
              switchTo(copied?.projectId ?? next.activeId ?? 0)
              setLibrary(null)
              setSelected(entity)
              say(tr('已打开项目中的独立副本'))
            }}
          />
        )}
        {audit && (
          <AuditReport
            audit={audit}
            models={raw.models}
            projectName={project?.name}
            close={() => setAudit(null)}
            open={(file) =>
              open(
                models.find((m) => m.id === file.id || assetFiles(m).some((f) => f.id === file.id)) ??
                  file,
              )
            }
          />
        )}
        {remove && (
          <DialogLayer>
            <section className="dialog" role="dialog" aria-modal="true" aria-label={tr('移出项目')}>
              <h2>{tr('移出项目')}</h2>
              <p>{phrase('removeFile', { project: remove.project, name: remove.name })}</p>
              <div className="dialog-actions">
                <button className="action" onClick={() => setRemove(null)}>
                  {tr('取消')}
                </button>
                <button
                  className="action black destructive"
                  onClick={() =>
                    task(
                      tr('更新索引'),
                      () => api.removeReference(remove.id),
                      (next) => {
                        setData(next)
                        setRemove(null)
                        say(tr('已移出项目，原文件未改动'))
                      },
                    )
                  }
                >
                  {tr('移出项目')}
                </button>
              </div>
            </section>
          </DialogLayer>
        )}

        <LaunchPrompt
          ready={ready}
          idle={
            !modal &&
            !busy &&
            !active &&
            !options &&
            !dialog &&
            !newFolder &&
            !group &&
            !remove &&
            !menu &&
            !audit
          }
          projects={projects}
          say={say}
          done={(next) => {
            setData(next)
            switchTo(next.activeId || 0)
            say(tr('已将文件加入项目'))
          }}
        />
        {options && (
          <ProjectOptions
            options={options}
            models={raw.models}
            projects={projects}
            busy={!!busy}
            close={() => setOptions(null)}
            save={saveProject}
            disconnect={disconnect}
            connect={beginImport}
          />
        )}
        {dialog && (
          <ProjectDialog
            dialog={dialog}
            busy={!!busy}
            models={raw.models}
            projects={data.projects}
            close={() => setDialog(null)}
            submit={changeProject}
            openData={() => shell('data')}
            openTools={() => shell('tools')}
          />
        )}
        {note && (
          <div role="status" className="toast">
            {note}
          </div>
        )}
        {drag && (
          <div className="drag">
            <FolderPlus size={42} />
            {group ? tr('松开后导入并加入当前选择') : tr('松开后选择目标项目')}
          </div>
        )}
      </div>
    </TextureAssets.Provider>
  )
}
