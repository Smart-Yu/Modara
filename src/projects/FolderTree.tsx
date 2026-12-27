import { tr, amount, phrase, collator } from '../i18n'
import { useState, useMemo, useRef, useEffect } from 'react'
import {
  ChevronRight,
  Files,
  Folder,
  FolderOpen,
  HardDrive,
  FolderPlus,
  Plus,
  Ellipsis,
  Unplug,
  FolderSync,
  Boxes,
  CircleAlert,
} from 'lucide-react'
import { belongs, manualFolder, treeFor, type Branch } from './projects'
import type { Model, Project } from '../catalog/types'
import type { Popup, MenuItem } from '../Menu'

type Props = {
  project: Project
  models: Model[]
  folder: string
  onChoose: (path: string) => void
  connect: () => void
  create: (parent?: string) => void
  open: (path: string) => void
  relink: (path: string) => void
  disconnect: (path: string) => void
  popup: Popup
}

function TreeRow({ branch, depth, actions }: { branch: Branch; depth: number; actions: Props }) {
  const [toggle, setToggle] = useState<{ path: string; expanded: boolean } | null>(null)
  const row = useRef<HTMLDivElement>(null)
  const { folder, onChoose, popup, open, disconnect } = actions
  const { path, offline, missing, count, children } = branch
  const name = path === actions.project.localRoot ? actions.project.name : branch.name
  const active = folder === path
  const expanded = toggle?.path === folder ? toggle.expanded : depth === 0 || belongs(folder, path)
  useEffect(() => {
    if (active) row.current?.scrollIntoView({ block: 'nearest' })
  }, [active])
  const Icon = depth === 0 ? HardDrive : expanded && children.size ? FolderOpen : Folder
  const more = (e: React.MouseEvent, context = false) => {
    const items: MenuItem[] = []
    if (!offline) {
      items.push([tr('新建文件夹'), () => actions.create(path), FolderPlus])
      items.push([tr('打开文件夹'), () => open(path), FolderOpen])
    }
    if (depth === 0 && offline && !actions.project.demo)
      items.push([tr('重新定位目录'), () => actions.relink(path), FolderSync])
    if (depth === 0) items.push([tr('断开目录'), () => disconnect(path), Unplug])
    if (!items.length) return
    popup(e, items, context)
  }
  return (
    <>
      <div
        ref={row}
        className={'tree-row' + (active ? ' on' : '')}
        style={{ paddingLeft: Math.min(depth, 4) * 12 }}
        onContextMenu={(e) => more(e, true)}
      >
        {children.size > 0 ? (
          <button
            className="tree-expand"
            aria-label={(expanded ? tr('折叠') + ' ' : tr('展开') + ' ') + name}
            aria-expanded={expanded}
            onClick={() => setToggle({ path: folder, expanded: !expanded })}
          >
            <ChevronRight size={13} />
          </button>
        ) : (
          <span className="tree-indent" />
        )}
        <button
          className="tree-node"
          aria-pressed={active}
          title={
            path +
            (offline
              ? ' ' + tr('· 离线')
              : missing
                ? ' ' + tr('· 缺失') + ' ' + amount(missing, 'file')
                : '')
          }
          onClick={() => onChoose(path)}
        >
          <Icon size={15} />
          <span>{name}</span>
          {offline ? (
            <em>{tr('离线')}</em>
          ) : missing ? (
            <CircleAlert size={14} aria-label={tr('缺失') + ' ' + amount(missing, 'file')} />
          ) : (
            <small>{count}</small>
          )}
        </button>
        {(depth === 0 || !offline) && (
          <button
            className="folder-menu"
            title={tr('目录选项')}
            aria-label={phrase('folderOptions', { name })}
            onClick={(e) => more(e)}
          >
            <Ellipsis size={15} />
          </button>
        )}
      </div>
      {expanded &&
        [...children.values()]
          .sort((a, b) => collator().compare(a.name, b.name))
          .map((child) => (
            <TreeRow key={child.path} branch={child} depth={depth + 1} actions={actions} />
          ))}
    </>
  )
}

export default function FolderTree(props: Props) {
  const { project, models, folder, onChoose, connect } = props
  const roots = useMemo(
    () => project.folders.map((f) => treeFor(f.path, f.offline, models, f.directories)),
    [project, models],
  )
  const manual = models.filter((m) => m.manual).length
  return (
    <section className="projects folder-tree">
      <div className="group-title">
        {tr('项目目录')}
        <span className="tree-add">
          <button
            type="button"
            title={tr('向当前项目连接文件夹')}
            aria-label={tr('连接项目文件夹')}
            onClick={connect}
          >
            <FolderPlus size={15} />
          </button>
          <button
            type="button"
            title={tr('新建文件夹  Ctrl+Shift+N')}
            aria-label={tr('新建文件夹')}
            onClick={() => props.create()}
          >
            <Plus size={17} />
          </button>
        </span>
      </div>
      <button
        className={'side-item' + (!folder ? ' on' : '')}
        aria-pressed={!folder}
        onContextMenu={(e) =>
          props.popup(
            e,
            [
              [tr('新建文件夹'), () => props.create(''), FolderPlus],
              [tr('连接文件夹'), connect, FolderOpen],
            ],
            true,
          )
        }
        onClick={() => onChoose('')}
      >
        <Boxes size={16} />
        <span>{tr('项目内全部')}</span>
        <small>{models.length}</small>
      </button>
      {roots.map((node) => (
        <TreeRow key={node.path} depth={0} branch={node} actions={props} />
      ))}
      {manual > 0 && (
        <button
          className={'side-item' + (folder === manualFolder ? ' on' : '')}
          aria-pressed={folder === manualFolder}
          onClick={() => onChoose(manualFolder)}
        >
          <Files size={16} />
          <span>{tr('单独导入')}</span>
          <small>{manual}</small>
        </button>
      )}
      {!roots.length && (
        <button className="connect-empty" onClick={connect}>
          <FolderPlus size={16} />
          {tr('连接项目目录')}
        </button>
      )}
    </section>
  )
}
