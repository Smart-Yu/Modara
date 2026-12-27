import { heading, tr, term, amount, language, phrase, englishTerm, dateTime } from '../i18n'
import React, { useEffect, useRef, useState } from 'react'
import {
  PackageOpen,
  History,
  Box,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  ExternalLink,
  FileQuestion,
  Folder,
  FolderOpen,
  Heart,
  PanelLeft,
  ChevronDown,
  ArrowLeft,
  Layers,
  Image as ImageIcon,
  FolderTree,
  Files,
  Search,
  Pencil,
  Plus,
  Triangle,
  Waypoints,
  X,
} from 'lucide-react'
import type { GameKind } from '../catalog/categories'
import CategoryPicker from '../catalog/CategoryPicker'
import { fileName } from '../projects/projects'
import { category, kindsFor } from '../catalog/categories'
import { modelUrl, imageUrl } from '../native/bridge'
import {
  workspaceKey,
  assetMembers,
  previewFile,
  roles,
  missingFiles,
  imagePreview,
  textureFile,
} from '../catalog/assets'
import Poster from '../catalog/Poster'
import { GameInfo } from '../catalog/Textures'
import TextureUsage from '../catalog/TextureUsage'
import DeliveryDialog from '../delivery/DeliveryDialog'
import Viewer from './Viewer'
import Studio from './Studio'
import { studioFormat } from './posters'
import type { Model, ModelChanges } from '../catalog/types'
import './detail.css'
import './workspace.css'

type DetailProps = {
  reclassify: (m: Model, kind: GameKind | 'auto') => void
  appearance: React.ReactNode
  model: Model
  peers: Model[]
  setCover: (m: Model) => void
  history: (model: Model) => void
  onPick: (m: Model) => void
  manage: () => void

  onClose: () => void
  onUpdate: (patch: ModelChanges) => void
  onReveal: (m: Model) => void
  onOpen: (m: Model) => void
  onNavigate: (delta: number) => void
  hasPrev: boolean
  hasNext: boolean
  position: number
  total: number
}

type Stats = {
  triangles: number
  vertices: number
  meshes: number
  materials: number
  bones: number
  clips: number
  maps: number
}
type EditorProps = Pick<DetailProps, 'model' | 'onUpdate'>

function fileSize(bytes: number) {
  const unit = Math.min(4, Math.floor(Math.log2(Math.max(1, bytes)) / 10))
  return (
    (bytes / 1024 ** unit).toLocaleString(language(), { maximumFractionDigits: 2 }) +
    ' ' +
    ['B', 'KB', 'MB', 'GB', 'TB'][unit]
  )
}

function MetadataEditor({ model, onUpdate }: EditorProps) {
  const [editing, setEditing] = useState<'name' | 'tags' | null>(null)
  const [value, setValue] = useState('')

  function begin(field: 'name' | 'tags') {
    setValue(field === 'name' ? model.name : '')
    setEditing(field)
  }

  function commit() {
    const text = value.trim()
    if (text && editing === 'name' && text !== model.name) onUpdate({ name: text })
    if (text && editing === 'tags') {
      const tags = new Set(model.tags)
      for (const tag of text.split(/[,，、\n]/)) if (tag.trim()) tags.add(tag.trim())
      if (tags.size !== model.tags.length) onUpdate({ tags: Array.from(tags) })
    }
    setEditing(null)
  }

  function input(field: 'name' | 'tags') {
    const name = field === 'name'
    return (
      <div
        className="fd-input"
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) commit()
        }}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return
          if (event.key === 'Escape') {
            event.stopPropagation()
            setEditing(null)
          } else if (event.key === 'Enter' && event.target instanceof HTMLInputElement) {
            event.preventDefault()
            commit()
          }
        }}
      >
        <input
          autoFocus
          aria-label={name ? tr('显示名称') : tr('新标签')}
          placeholder={name ? tr('显示名称') : tr('用逗号分隔多个标签')}
          value={value}
          onChange={(event) => setValue(event.target.value)}
          onFocus={(event) => event.target.select()}
        />
        <button className="fd-icon" title={tr('确认')} aria-label={tr('确认')} onClick={commit}>
          <Check size={16} />
        </button>
        <button
          className="fd-icon"
          title={tr('取消')}
          aria-label={tr('取消')}
          onClick={() => setEditing(null)}
        >
          <X size={16} />
        </button>
      </div>
    )
  }

  return (
    <>
      {editing === 'name' ? (
        <div>
          {input('name')}
          <p className="fd-hint">{tr('仅更改显示名称，原文件名保持不变。')}</p>
        </div>
      ) : (
        <h2 className="fd-name">
          <button
            onClick={() => begin('name')}
            title={model.name + (' ' + tr('· 编辑显示名称'))}
            aria-label={tr('编辑显示名称') + ' ' + model.name}
          >
            <span>{model.name}</span>
            <Pencil size={15} />
          </button>
        </h2>
      )}
      <section className="fd-tags" aria-label={tr('标签')}>
        {model.tags.map((tag) => (
          <span className="fd-tag" key={tag}>
            <span title={tag}>{tag}</span>
            <button
              title={tr('移除标签') + ' ' + tag}
              aria-label={tr('移除标签') + ' ' + tag}
              onClick={() => onUpdate({ tags: model.tags.filter((item) => item !== tag) })}
            >
              <X size={12} />
            </button>
          </span>
        ))}
        {editing === 'tags' ? (
          input('tags')
        ) : (
          <button className="fd-add" onClick={() => begin('tags')}>
            <Plus size={14} />
            {tr('添加标签')}
          </button>
        )}
      </section>
    </>
  )
}

function Path({ path }: { path: string }) {
  const field = useRef<HTMLTextAreaElement>(null)
  const [status, setStatus] = useState<'copied' | 'manual' | null>(null)
  useEffect(() => {
    if (!status) return
    const timer = window.setTimeout(() => setStatus(null), 2400)
    return () => window.clearTimeout(timer)
  }, [status])

  async function copy() {
    try {
      await navigator.clipboard.writeText(path)
      setStatus('copied')
    } catch {
      field.current?.focus()
      field.current?.select()
      setStatus(document.execCommand('copy') ? 'copied' : 'manual')
    }
  }

  return (
    <section className="fd-path">
      <div>
        <h3>{tr('文件路径')}</h3>
        <button
          onClick={copy}
          aria-label={tr('复制完整路径')}
          title={tr('复制完整路径')}
          aria-live="polite"
        >
          {status === 'copied' ? (
            <>
              <Check size={14} />
              {tr('已复制')}
            </>
          ) : status === 'manual' ? (
            tr('请按 Ctrl+C')
          ) : (
            <>
              <Copy size={14} />
              {tr('复制')}
            </>
          )}
        </button>
      </div>
      <textarea
        ref={field}
        rows={2}
        title={path}
        readOnly
        aria-label={tr('完整路径')}
        value={path}
        spellCheck={false}
      />
    </section>
  )
}

type TreeProps = Pick<DetailProps, 'peers' | 'onPick' | 'model' | 'setCover'>
function AssetTree({ peers, onPick, model, setCover }: TreeProps) {
  const [search, setSearch] = useState('')
  const [closed, setClosed] = useState<string[]>([])
  const [limit, setLimit] = useState(60)
  const rail = useRef<HTMLDivElement>(null)
  const q = search.trim().toLowerCase()
  const filtered = React.useMemo(
    () =>
      peers.filter(
        (p) =>
          !q ||
          [
            p.name,
            ...p.tags,
            category(p),
            englishTerm(category(p)),
            ...assetMembers(p).map(({ file }) => fileName(file.path)),
          ]
            .join(' ')
            .toLowerCase()
            .includes(q),
      ),
    [q, peers],
  )
  useEffect(() => {
    rail.current?.querySelector('[aria-current=true]')?.scrollIntoView({ block: 'nearest' })
  }, [model.id])
  return (
    <aside className="asset-tree">
      <div className="asset-tree-title">
        <FolderTree size={16} />
        {tr('项目资产')}
        <small>{peers.length}</small>
      </div>
      <label>
        <Search size={15} />
        <input
          aria-label={tr('筛选项目资产')}
          type="search"
          placeholder={tr('搜索资产或文件')}
          value={search}
          onChange={(e) => {
            setSearch(e.target.value)
            setLimit(60)
          }}
          onKeyDown={(e) => {
            if (e.key === 'Escape' && search) {
              e.stopPropagation()
              setSearch('')
            }
          }}
        />
      </label>
      <div className="asset-tree-content" ref={rail}>
        {kindsFor(model.workflow).map((kind) => {
          const list = filtered.filter((m) => category(m) === kind)
          if (!list.length) return null
          const expanded = q || !closed.includes(kind)
          const shown = list.slice(0, limit)
          if (!shown.includes(model) && list.includes(model)) shown.push(model)
          return (
            <div className="asset-branch" key={kind}>
              <button
                className="branch-name"
                aria-expanded={!!expanded}
                onClick={() => {
                  setSearch('')
                  setClosed(expanded ? [...closed, kind] : closed.filter((k) => k !== kind))
                }}
              >
                <ChevronDown size={14} />
                {term(kind)}
                <small>{list.length}</small>
              </button>
              {expanded &&
                shown.map((m) => (
                  <button
                    className="branch-asset"
                    aria-current={m.id === model.id}
                    title={m.name}
                    key={m.id}
                    onClick={() => onPick(m)}
                  >
                    <Poster m={m} onReady={setCover} />
                    <span>{m.name}</span>
                    {m.asset && <Layers size={13} />}
                  </button>
                ))}
              {expanded && list.length > limit && (
                <button className="next" onClick={() => setLimit((n) => n + 60)}>
                  {tr('显示更多')}
                </button>
              )}
            </div>
          )
        })}
        {!filtered.length && <div className="rail-empty">{tr('未找到匹配的资产')}</div>}
      </div>
    </aside>
  )
}

type BodyProps = Pick<
  DetailProps,
  | 'model'
  | 'peers'
  | 'onPick'
  | 'setCover'
  | 'manage'
  | 'onUpdate'
  | 'reclassify'
  | 'onOpen'
  | 'onReveal'
>
function AssetBody({
  model,
  peers,
  onPick,
  setCover,
  manage,
  onUpdate,
  reclassify,
  onOpen,
  onReveal,
}: BodyProps) {
  const primary = previewFile(model)
  const [fileId, setFileId] = useState(primary.id)
  const [stats, setStats] = useState<Stats | null>(null)
  const [maps, setMaps] = useState(false)
  const members = assetMembers(model)
  const textures = members.filter((m) => m.role === 'texture')
  const all = [...members].sort(
    (a, b) => Number(b.file.id === primary.id) - Number(a.file.id === primary.id),
  )
  const current = all.find((m) => m.file.id === fileId) ?? all[0]
  const { file, role } = current
  const filename = fileName(file.path)
  const missing = missingFiles(model)
  const isTex = imagePreview(file)
  const poster = file.thumbnail ? imageUrl(file) : null
  const offline = file.offline || file.missing
  function choose(id: number) {
    if (id !== file.id) {
      setStats(null)
      setFileId(id)
    }
  }
  return (
    <>
      <section className="fd-preview" aria-label={tr('文件预览')}>
        {!offline && studioFormat(file.format) ? (
          <Studio
            key={[file.id, file.bytes, file.mtime].join(':')}
            file={file}
            peers={peers}
            open={onPick}
            related={all.map((row) => row.file)}
            onStats={setStats}
            onReady={setCover}
            choose={choose}
          />
        ) : !offline ? (
          <Viewer
            key={[file.id, file.mtime, file.bytes].join(':')}
            id={file.id}
            url={modelUrl(file)}
            format={file.format}
            poster={poster}
            onStats={setStats}
          />
        ) : (
          <div className="fd-fallback">
            {poster && <img src={poster} alt={file.name} />}
            <span>
              <FileQuestion size={17} />
              {file.offline ? tr('所在目录已离线') : tr('未找到原文件')}
            </span>
          </div>
        )}
        <span className="fd-format">
          {isTex ? <ImageIcon size={15} /> : <Box size={15} />}
          {file.format.toUpperCase()}
          <i />
          {term(roles[role])}
        </span>
        <span className="asset-stage-title" title={filename}>
          {file.id === primary.id && <b>{tr('主预览')}</b>}
          {filename}
        </span>
      </section>
      <section className="asset-dock">
        <div className="asset-dock-head">
          <button aria-pressed={!maps} onClick={() => setMaps(false)}>
            <Files size={16} />
            {tr('关联文件')}
            <small>{members.length}</small>
          </button>
          {!!textures.length && (
            <button
              aria-pressed={maps}
              onClick={() => {
                setMaps(true)
                if (role !== 'texture') choose(textures[0].file.id)
              }}
            >
              <ImageIcon size={15} />
              {heading('贴图')}
              <small>{textures.length}</small>
            </button>
          )}
          <div className="space" />
          <button className="manage-asset" onClick={manage}>
            <Layers size={15} />
            {model.asset ? tr('管理文件') : tr('关联更多文件')}
          </button>
        </div>
        <div
          className="asset-strip"
          onWheel={(e) => {
            if (e.deltaY && Math.abs(e.deltaY) > Math.abs(e.deltaX))
              e.currentTarget.scrollLeft += e.deltaY
          }}
        >
          {(maps ? textures : all).map(({ file: entry, role: use }) => (
            <button
              key={entry.id}
              className="asset-file"
              aria-pressed={file.id === entry.id}
              title={entry.path}
              onClick={() => choose(entry.id)}
            >
              <Poster m={entry} onReady={setCover} />
              <span>
                {term(roles[use])}
                {entry.id === primary.id && <b>{tr('主')}</b>}
              </span>
              <small>{fileName(entry.path)}</small>
            </button>
          ))}
          {!model.asset && (
            <button className="asset-add" onClick={manage}>
              <Plus size={22} />
              <span>{tr('关联文件')}</span>
            </button>
          )}
        </div>
      </section>
      <div className="fd-side">
        <div className="fd-info">
          <div className="asset-code">
            {model.asset ? tr('资产') : tr('单文件')} · {model.asset ? 'A' : 'F'}
            {String(Math.abs(model.id)).padStart(5, '0')}
          </div>
          <MetadataEditor model={model} onUpdate={onUpdate} />
          <CategoryPicker model={model} reclassify={reclassify} />
          {!!missing.length && (
            <p className="fd-warning">{phrase('missing', { files: amount(missing.length, 'file') })}</p>
          )}
          {stats && !offline && !isTex && (
            <dl className="fd-geometry" aria-label={tr('模型几何信息')}>
              <div>
                <dt>
                  <Waypoints size={14} aria-hidden="true" />
                  {tr('顶点数')}
                </dt>
                <dd>{stats.vertices.toLocaleString(language())}</dd>
              </div>
              {!!stats.meshes && (
                <>
                  <div>
                    <dt>
                      <Triangle size={14} aria-hidden="true" />
                      {tr('三角面数')}
                    </dt>
                    <dd>{stats.triangles.toLocaleString(language())}</dd>
                  </div>
                  <div>
                    <dt>
                      <Box size={14} aria-hidden="true" />
                      {tr('网格数')}
                    </dt>
                    <dd>{stats.meshes.toLocaleString(language())}</dd>
                  </div>
                </>
              )}
            </dl>
          )}

          <section className="fd-properties">
            <h3>{tr('当前文件')}</h3>
            <dl>
              {stats && (
                <>
                  <dt>{heading('材质')}</dt>
                  <dd className="material-info">
                    {language() === 'en' ? stats.materials : amount(stats.materials, 'material')}
                    {stats.maps > 0
                      ? ' ' +
                        (language() === 'en' ? '·' : tr('· 已加载')) +
                        ' ' +
                        amount(stats.maps, 'texture')
                      : ''}
                  </dd>
                  {stats.bones > 0 && (
                    <>
                      <dt>{heading('骨骼')}</dt>
                      <dd>{amount(stats.bones, 'bone')}</dd>
                    </>
                  )}
                  <dt>{tr('自带动作')}</dt>
                  <dd>{stats.clips ? amount(stats.clips, 'clip') : tr('未检测到可播放片段')}</dd>
                </>
              )}
              <dt>{tr('文件名')}</dt>
              <dd title={filename}>{filename}</dd>
              <dt>{tr('格式')}</dt>
              <dd>{file.format.toUpperCase()}</dd>
              <dt>{tr('大小')}</dt>
              <dd title={file.bytes.toLocaleString(language()) + ' ' + tr('字节')}>
                {fileSize(file.bytes)}
              </dd>
              <dt>{tr('修改时间')}</dt>
              <dd>{file.mtime > 0 ? dateTime(file.mtime) : '—'}</dd>
            </dl>
          </section>
          {textureFile(file) && <TextureUsage key={file.id} id={file.id} path={file.path} />}
          {!offline && !file.auxiliary && !studioFormat(file.format) && (
            <GameInfo key={file.id + ':' + file.mtime} model={file} detail />
          )}
          <Path key={file.path} path={file.path} />
        </div>
        <div className="fd-actions">
          <button
            className="fd-reveal"
            onClick={() => onReveal(file)}
            disabled={file.offline || file.missing}
            title={tr('在文件资源管理器中显示')}
          >
            <FolderOpen size={17} />
            {tr('定位文件')}
          </button>
          <button
            className="fd-open"
            disabled={file.missing || file.offline}
            onClick={() => onOpen(file)}
            title={tr('使用默认程序打开')}
          >
            <ExternalLink size={16} />
            {tr('默认程序打开')}
          </button>
        </div>
      </div>
    </>
  )
}

export default function Detail(props: DetailProps) {
  const { model, onClose, hasNext, hasPrev, position, total, onNavigate, appearance, onUpdate } = props
  const [delivery, deliver] = useState(false)
  const [tree, toggleTree] = useState(() => window.innerWidth >= 1060)
  const dialog = useRef<HTMLDivElement>(null)
  const favoriteLabel = model.favorite ? tr('取消收藏') : tr('收藏')
  React.useLayoutEffect(() => {
    const previous = document.activeElement
    const overflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    dialog.current?.focus({ preventScroll: true })
    return () => {
      document.body.style.overflow = overflow
      if (previous instanceof HTMLElement) previous.focus({ preventScroll: true })
    }
  }, [])

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (
        event.isComposing ||
        document.fullscreenElement ||
        document.querySelector('.texture-dialog,.group-editor,.delivery,.md-sheet')
      )
        return
      const target = event.target
      if (event.key === 'Escape' && !(target instanceof HTMLElement && target.closest('.fd-input'))) {
        event.stopPropagation()
        onClose()
      }
      if (event.key === 'Tab') {
        const focusable = dialog.current?.querySelectorAll<HTMLElement>(
          'button:not(:disabled),input,textarea,select',
        )
        if (!focusable?.length) return
        const visible = Array.from(focusable).filter(
          (el) => el.offsetWidth && el.offsetHeight && !el.hasAttribute('disabled'),
        )
        if (!visible.length) return
        const first = visible[0],
          last = visible[visible.length - 1]
        const outside = target === dialog.current || target === document.body
        if (event.shiftKey && (target === first || outside)) {
          event.preventDefault()
          last.focus()
        } else if (!event.shiftKey && (target === last || outside)) {
          event.preventDefault()
          first.focus()
        }
      }
      if (
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey
      )
        return
      if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        event.preventDefault()
        event.stopPropagation()
        if (event.key === 'ArrowLeft' && hasPrev) onNavigate(-1)
        if (event.key === 'ArrowRight' && hasNext) onNavigate(1)
      }
    }
    // Let the focused popover or field handle its own arrows and Escape first.
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [hasPrev, hasNext, onNavigate, onClose])

  return (
    <div className="fd-backdrop">
      <div
        ref={dialog}
        className={'fd-dialog' + (tree ? '' : ' no-tree')}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={tr('模型详情 ·') + ' ' + model.name}
      >
        <div className="asset-header">
          <button
            className="plain detail-back"
            title={tr('返回上一级 (Esc)')}
            aria-label={tr('返回')}
            onClick={onClose}
          >
            <ArrowLeft size={18} />
          </button>
          <button
            className="plain"
            aria-label={tree ? tr('收起资产树') : tr('展开资产树')}
            title={tree ? tr('收起资产树') : tr('展开资产树')}
            onClick={() => toggleTree(!tree)}
          >
            <PanelLeft size={16} />
          </button>
          <i />
          <Folder size={16} />
          <span title={model.project}>{model.project}</span>
          <ChevronRight size={14} />
          <span>{term(category(model))}</span>
          <ChevronRight size={14} />
          <strong>{model.name}</strong>
          <div className="space" />
          <div className="fd-navigate" role="group" aria-label={tr('切换模型')}>
            <button
              className="fd-icon"
              aria-label={tr('上一个模型')}
              title={tr('上一个模型 (←)')}
              disabled={!hasPrev}
              onClick={() => onNavigate(-1)}
            >
              <ChevronLeft size={18} />
            </button>
            {position >= 0 && position < total && (
              <span className="fd-position">
                <strong>{position + 1}</strong> / {total}
              </span>
            )}
            <button
              className="fd-icon"
              aria-label={tr('下一个模型')}
              title={tr('下一个模型 (→)')}
              disabled={!hasNext}
              onClick={() => onNavigate(1)}
            >
              <ChevronRight size={18} />
            </button>
          </div>

          <i />
          <button
            className="action history-open"
            onClick={() => props.history(model)}
            aria-label={tr('版本记录')}
            title={tr('版本记录')}
          >
            <History size={15} />
            <span>{tr('版本')}</span>
          </button>
          <button className="action black delivery-open" onClick={() => deliver(true)}>
            <PackageOpen size={15} />
            {tr('交付')}
          </button>
          {appearance}
          <button
            className="fd-icon fd-favorite"
            aria-pressed={model.favorite}
            title={favoriteLabel}
            aria-label={favoriteLabel}
            onClick={() => onUpdate({ favorite: !model.favorite })}
          >
            <Heart size={18} fill={model.favorite ? 'currentColor' : 'none'} />
          </button>
          <button
            className="fd-icon fd-close"
            title={tr('关闭 (Esc)')}
            aria-label={tr('关闭')}
            onClick={onClose}
          >
            <X size={18} />
          </button>
        </div>
        {tree && <AssetTree {...props} />}
        <AssetBody key={workspaceKey(model)} {...props} />
        {delivery && (
          <DeliveryDialog key={workspaceKey(model)} model={model} close={() => deliver(false)} />
        )}
      </div>
    </div>
  )
}
