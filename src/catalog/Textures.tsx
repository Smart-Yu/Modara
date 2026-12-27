import { heading, tr, term, amount, language } from '../i18n'
import { useEffect, useState, useRef } from 'react'
import { FileImage, FolderOpen, ImageOff, LoaderCircle, X, Box, Search } from 'lucide-react'
import { createPortal } from 'react-dom'
import { previewFile, imagePreview } from './assets'
import { api, modelUrl, type GameModelInfo } from '../native/bridge'
import { DialogLayer } from '../projects/ProjectDialog'
import type { Model } from './types'
import './textures.css'

import TextureUsage from './TextureUsage'
import {
  textureLinks,
  usageLabel,
  textureTitle,
  textureSearchText,
  linkOrigin,
  type Link,
} from './textureLinks'
function MapImage({ link, report }: { link: Link; report?: (size: string) => void }) {
  const { texture, index, model, file } = link
  const source = previewFile(model).id
  const ref = useRef<HTMLSpanElement>(null)
  const [src, setSrc] = useState(''),
    [failed, setFailed] = useState(false)
  useEffect(() => {
    if (file || texture.missing || !ref.current) return
    let url = '',
      alive = true
    const observer = new IntersectionObserver(
      ([item]) => {
        if (!item.isIntersecting) return
        observer.disconnect()
        api
          .texture(source, index)
          .then((bytes) => {
            if (!alive) return
            url = URL.createObjectURL(new Blob([bytes]))
            setSrc(url)
          })
          .catch(() => {
            if (alive) setFailed(true)
          })
      },
      { rootMargin: '120px' },
    )
    observer.observe(ref.current)
    return () => {
      alive = false
      observer.disconnect()
      if (url) URL.revokeObjectURL(url)
    }
  }, [source, index, texture.missing, file])
  return (
    <span className="map-image" ref={ref}>
      {failed || texture.missing || (file && !imagePreview(file)) ? (
        <>
          <ImageOff size={16} />
          {texture.missing ? tr('贴图缺失') : tr('暂不支持预览')}
        </>
      ) : src || file ? (
        <img
          src={file ? modelUrl(file) : src}
          alt={textureTitle(texture)}
          onError={() => setFailed(true)}
          onLoad={(e) => report?.(e.currentTarget.naturalWidth + ' × ' + e.currentTarget.naturalHeight)}
        />
      ) : (
        <LoaderCircle className="spin" size={18} />
      )}
    </span>
  )
}
function TextureDialog({
  link,
  close,
  open,
}: {
  link: Link
  close: () => void
  open?: (m: Model) => void
}) {
  const [size, setSize] = useState(''),
    [message, setMessage] = useState('')
  const { model, texture, index } = link
  return createPortal(
    <DialogLayer close={close}>
      <section
        className="dialog texture-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={tr('贴图预览')}
        onKeyDown={(e) => {
          e.stopPropagation()
          if (e.key === 'Escape') close()
        }}
      >
        <h2>
          <FileImage size={18} />
          <span>{textureTitle(texture)}</span>
          <button className="plain" title={tr('关闭贴图预览')} onClick={close}>
            <X size={18} />
          </button>
        </h2>
        <MapImage link={link} report={setSize} />
        <div className="map-detail">
          <strong>{usageLabel(texture)}</strong>
          {texture.evidence === 'material' && <span>{tr('来自材质槽')}</span>}
          <span>{size}</span>
          <span>{term(linkOrigin(link))}</span>
        </div>
        <p>{texture.path || model.path}</p>
        {!texture.embedded && (
          <TextureUsage
            id={link.file?.id ?? previewFile(model).id}
            index={link.file ? undefined : index}
            path={texture.path}
            close={close}
          />
        )}
        {message && <p role="alert">{message}</p>}
        <div className="map-owner">
          <span>
            {linkOrigin(link) === '附近候选' ? tr('附近模型') : tr('所属模型')} · {model.name}
          </span>
          {!texture.embedded && !texture.missing && (
            <button
              className="action"
              onClick={() =>
                (link.file
                  ? api.open('reveal', link.file.id)
                  : api.revealTexture(previewFile(model).id, index)
                ).catch((e) => setMessage(String(e)))
              }
            >
              <FolderOpen size={15} />
              {tr('定位贴图')}
            </button>
          )}
          {open && (
            <button
              className="action black"
              onClick={() => {
                close()
                open(model)
              }}
            >
              <Box size={14} />
              {tr('查看模型')}
            </button>
          )}
        </div>
      </section>
    </DialogLayer>,
    document.body,
  )
}
export function GameInfo({ model, detail = false }: { model: Model; detail?: boolean }) {
  const [info, setInfo] = useState<GameModelInfo | null>(null),
    [problem, setProblem] = useState(false)
  const [active, setActive] = useState<Link | null>(null)
  useEffect(() => {
    let alive = true
    api
      .gameInfo(previewFile(model).id)
      .then((data) => {
        if (alive) setInfo(data)
      })
      .catch(() => {
        if (alive) setProblem(true)
      })
    return () => {
      alive = false
    }
  }, [model])
  if (!info && !problem) return <p className="asset-extra">{tr('正在读取模型与贴图…')}</p>
  const links = textureLinks(model, info?.textures ?? [])
  if (!info && !links.length) return <p className="asset-extra">{tr('无法读取资产信息')}</p>
  return (
    <div className="asset-extra">
      {!detail && info && info.triangles !== null && (
        <div className="game-stats">
          {!detail && (
            <span>
              {tr('三角面')} <b>{info.triangles.toLocaleString(language())}</b>
            </span>
          )}
          <span>
            {heading('材质')} <b>{info.materials ?? '—'}</b>
          </span>
          {!!info.bones && (
            <span>
              {heading('骨骼')} <b>{info.bones}</b>
            </span>
          )}
          {!!info.animations && (
            <span>
              {heading('动画')} <b>{info.animations}</b>
            </span>
          )}
        </div>
      )}
      <h4>
        {detail ? tr('当前文件贴图') : tr('关联贴图')} · {links.length}
      </h4>
      {!links.length && <p>{detail ? tr('该文件未识别到贴图') : tr('没有识别到关联贴图')}</p>}
      {links.map((link) => (
        <button className="map-link" key={link.index} onClick={() => setActive(link)}>
          <MapImage link={link} />
          <span>
            <b>{usageLabel(link.texture)}</b>
            <small>{textureTitle(link.texture)}</small>
          </span>
        </button>
      ))}
      {active && <TextureDialog link={active} close={() => setActive(null)} />}
    </div>
  )
}

export default function TextureGrid({ models, open }: { models: Model[]; open: (m: Model) => void }) {
  const [progress, setProgress] = useState({ models, links: [] as Link[], read: 0, failed: 0 })
  const [query, setQuery] = useState('')
  const [active, setActive] = useState<Link | null>(null)
  const { links, read, failed } =
    progress.models === models ? progress : { links: [] as Link[], read: 0, failed: 0 }
  const [page, setPage] = useState({ models, query, limit: 80 })
  const limit = page.models === models && page.query === query ? page.limit : 80
  function more() {
    setPage({ models, query, limit: limit + 80 })
  }
  const scroll = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (scroll.current) scroll.current.scrollTop = 0
  }, [models, query])
  useEffect(() => {
    let alive = true
    // Limit IO concurrency. Publish a page at a time rather than re-rendering for every file.
    async function scan() {
      let lost = 0
      const rows: Link[] = []
      for (let i = 0; i < models.length && alive; i += 4) {
        const batch = models.slice(i, i + 4)
        const parts = await Promise.all(
          batch.map(async (m) => {
            const primary = previewFile(m)
            if (primary.offline || primary.missing) {
              lost++
              return textureLinks(m, [])
            }
            try {
              return textureLinks(m, (await api.gameInfo(primary.id)).textures)
            } catch {
              lost++
              return textureLinks(m, [])
            }
          }),
        )
        if (!alive) return
        rows.push(...parts.flat())
        if (i % 32 === 0 || i + 4 >= models.length)
          setProgress({ models, links: rows.slice(), read: i + batch.length, failed: lost })
      }
    }
    void scan()
    return () => {
      alive = false
    }
  }, [models])
  const normalized = query.trim().toLowerCase()
  const visible = !normalized
    ? links
    : links.filter(({ texture, model }) =>
        (textureSearchText(texture) + ' ' + model.name).toLowerCase().includes(normalized),
      )
  return (
    <section className="texture-page">
      <div className="texture-stats">
        <strong>{tr('关联贴图')}</strong>
        <span>{amount(visible.length, 'item')}</span>
        {failed > 0 && (
          <span>
            {tr('跳过')} {amount(failed, 'model')}
          </span>
        )}
        {read < models.length && (
          <span>
            {tr('读取中')} {read} / {models.length}
          </span>
        )}
        <label>
          <Search size={14} />
          <input
            type="search"
            aria-label={tr('查找贴图')}
            placeholder={tr('贴图名称、用途或路径')}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                setQuery('')
                e.stopPropagation()
              }
            }}
          />
        </label>
      </div>
      <div
        className="texture-scroll"
        ref={scroll}
        onScroll={(e) => {
          const el = e.currentTarget
          if (limit < visible.length && el.scrollHeight - el.scrollTop - el.clientHeight < 550) more()
        }}
      >
        {!visible.length && (
          <div className="empty">
            <FileImage size={30} />
            <h2>{read < models.length ? tr('正在读取贴图') : tr('没有找到关联贴图')}</h2>
            <p>{tr('检查当前筛选或查看模型目录与 Textures 子目录中的贴图。')}</p>
          </div>
        )}
        <div className="texture-grid">
          {visible.slice(0, limit).map((link) => (
            <button
              key={[link.model.id, link.index, link.texture.name, link.model.mtime].join(':')}
              className="texture-card"
              title={textureTitle(link.texture)}
              onClick={() => setActive(link)}
            >
              <MapImage link={link} />
              <b>{link.model.name}</b>
              <small>
                {usageLabel(link.texture)} · {link.texture.missing ? tr('缺失') : term(linkOrigin(link))}
              </small>
            </button>
          ))}
        </div>
        {visible.length > limit && (
          <button className="next" onClick={() => more()}>
            {tr('显示更多')}
          </button>
        )}
      </div>
      {active && <TextureDialog link={active} close={() => setActive(null)} open={open} />}
    </section>
  )
}
