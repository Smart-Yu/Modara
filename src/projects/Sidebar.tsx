import { heading, tr, term, language, phrase } from '../i18n'
import { useMemo } from 'react'
import {
  House,
  LibraryBig,
  Archive,
  Clock3,
  Ellipsis,
  FileQuestion,
  FolderPlus,
  Folder,
  Heart,
  Info,
  LayoutGrid,
  PanelLeft,
  Plus,
  HardDrive,
  FolderSearch,
} from 'lucide-react'
import type { Project } from '../catalog/types'
import type { CatalogView } from '../catalog/useCatalogView'
import { views } from '../catalog/query'
import logo from '../assets/mark.svg'

import { homeId } from './projects'

const sidebarIcons = [LayoutGrid, Clock3, Heart, FileQuestion]

type Props = {
  library: () => void
  appearance: React.ReactNode
  tree: React.ReactNode
  archive: boolean
  archiveCount: number
  showArchive: () => void
  view: CatalogView
  projects: Project[]
  busy: boolean
  switchTo: (id: number) => void
  collapse: () => void
  ask: (type: 'new' | 'about') => void
  connect: () => void
  projectMenu: (e: React.MouseEvent, p: Project, context?: boolean) => void
  inspect: () => void
}
export default function Sidebar({
  appearance,
  library,
  tree,
  archive,
  archiveCount,
  showArchive,
  view,
  projects,
  busy,
  switchTo,
  collapse,
  ask,
  connect,
  projectMenu,
  inspect,
}: Props) {
  const { location, subsets } = view
  const counts = useMemo(() => {
    const totals = new Map<number, number>()
    for (const m of subsets[0]) totals.set(m.projectId, (totals.get(m.projectId) ?? 0) + 1)
    return totals
  }, [subsets])
  function projectGroup(demo: boolean) {
    const items = projects.filter((p) => p.demo === demo)
    if ((demo || location === homeId || !!view.project) && !items.length) return null
    return (
      <section className="projects">
        <div className="group-title">
          {demo ? heading('示例项目') : tr('我的项目')}
          {!demo && (
            <button
              aria-label={tr('新建项目')}
              title={tr('新建项目  Ctrl+N')}
              onClick={() => ask('new')}
            >
              <Plus size={16} />
            </button>
          )}
        </div>
        {!items.length && (
          <button className="connect-empty" onClick={connect} disabled={busy}>
            <FolderPlus size={16} />
            {tr('连接本地文件夹')}
          </button>
        )}
        {items.map((p) => (
          <div
            key={p.id}
            className={'project-row ' + (location === p.id ? 'on' : '')}
            onContextMenu={(e) => projectMenu(e, p, true)}
          >
            <button
              className="side-item"
              title={p.root || p.name}
              aria-current={location === p.id ? 'page' : undefined}
              onClick={() => switchTo(p.id)}
            >
              {p.offline ? (
                <FileQuestion size={17} className="unavailable" aria-label={tr('离线')} />
              ) : (
                <Folder size={17} className="project-folder" />
              )}
              <span>{p.name}</span>
              <small>{counts.get(p.id) ?? 0}</small>
            </button>
            <button
              className="project-menu"
              title={tr('项目选项')}
              aria-label={phrase('projectOptions', { name: p.name })}
              aria-haspopup="menu"
              onClick={(e) => projectMenu(e, p)}
            >
              <Ellipsis size={17} />
            </button>
          </div>
        ))}
      </section>
    )
  }

  return (
    <aside>
      <div className="brand">
        <img width="25" src={logo} alt="" />
        <div className="brand-name" title={tr('模栈 Modara · 本地三维资产工作台')}>
          {language() === 'en' ? (
            'Modara'
          ) : (
            <>
              {tr('模栈')} <small>Modara</small>
            </>
          )}
        </div>
        <button className="plain panel-button" onClick={collapse} title={tr('收起侧栏')}>
          <PanelLeft size={18} />
        </button>
      </div>
      <nav className="sidenav" aria-label={tr('模型库')}>
        <section>
          <button
            className={'side-item ' + (location === homeId && !archive ? 'on' : '')}
            aria-current={location === homeId && !archive ? 'page' : undefined}
            onClick={() => switchTo(homeId)}
          >
            <House size={17} />
            <span>{tr('项目首页')}</span>
          </button>
          <button className="side-item" onClick={library}>
            <LibraryBig size={17} />
            <span>{tr('资产库')}</span>
          </button>
          {views.map((v, i) => {
            const Icon = sidebarIcons[i]
            return (
              <button
                key={v}
                aria-current={location === -i ? 'page' : undefined}
                onClick={() => switchTo(-i)}
                className={'side-item ' + (location === -i ? 'on' : '')}
              >
                <Icon size={17} />
                <span>{term(v)}</span>
                <small>{subsets[i].length}</small>
              </button>
            )
          })}
          <button
            className="side-item"
            title={tr('检查重复模型和缺失的外部资源')}
            disabled={!!busy}
            onClick={inspect}
          >
            <FolderSearch size={17} />
            <span>{tr('项目检查')}</span>
          </button>
        </section>
        {tree}
        {projectGroup(false)}
        {projectGroup(true)}
        <section className="archives">
          <button
            className={'side-item ' + (archive ? 'on' : '')}
            aria-current={archive ? 'page' : undefined}
            onClick={showArchive}
          >
            <Archive size={17} />
            <span>{tr('已归档')}</span>
            <small>{archiveCount}</small>
          </button>
        </section>
      </nav>
      {appearance}
      <button
        className="bottom-info"
        title={tr('查看资料库位置和空间占用，管理过期预览')}
        onClick={() => ask('about')}
      >
        <span className="disk">
          <HardDrive size={18} />
        </span>
        <span>
          {tr('本地资料库')}
          <small>{phrase('stats', { models: subsets[0].length, projects: projects.length })}</small>
        </span>
        <Info size={15} />
      </button>
    </aside>
  )
}
