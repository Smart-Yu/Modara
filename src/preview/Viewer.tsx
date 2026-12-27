import { tr, phrase, language } from '../i18n'
import { useEffect, useRef, useState } from 'react'
import {
  Bone,
  Box,
  FileBox,
  LoaderCircle,
  Maximize2,
  Minimize2,
  Rotate3d,
  Scan,
  type LucideIcon,
} from 'lucide-react'
import { models, images, fetchModel, mountModel, disposeTree } from './renderer'
import Player from './Player'
import { withTextures, MissingGeometry, issueText, type TextureIssue } from './sidecars'
import './viewer.css'

type ToolProps = { label: string; icon: LucideIcon; pressed?: boolean; onClick: () => void }
type Stage = ReturnType<typeof mountModel>
type ViewerProps = {
  onFailure?: (failed: boolean) => void
  id?: number
  url: string
  format: string
  poster: string | null
  onStats: (stats: Stage['stats']) => void
}
type Status = 'loading' | 'ready' | 'image' | 'unsupported' | 'webgl' | 'error'

function Tool({ label, icon: Icon, pressed, onClick }: ToolProps) {
  return (
    <button
      type="button"
      className="fv-tool"
      data-tip={label}
      aria-label={label}
      aria-pressed={pressed}
      onClick={onClick}
    >
      <Icon size={18} strokeWidth={1.75} aria-hidden="true" />
    </button>
  )
}

export default function Viewer({ id, onFailure, url, format, poster, onStats }: ViewerProps) {
  const root = useRef<HTMLDivElement>(null)
  const host = useRef<HTMLDivElement>(null)
  const stage = useRef<Stage | null>(null)
  const isImage = images.has(format)
  const [status, setStatus] = useState<Status>(
    url && models.has(format) ? 'loading' : isImage && url ? 'image' : 'unsupported',
  )
  const [current, setCurrent] = useState<Stage | null>(null)
  const [bones, showBones] = useState(false)
  const [loadIssue, setLoadIssue] = useState<MissingGeometry | null>(null)
  const [issues, setMissing] = useState<TextureIssue[]>([])
  const [hasMeshes, setHasMeshes] = useState(false)
  const [wireframe, setWireframe] = useState(false)
  const [rotating, setRotating] = useState(false)
  const [fullscreen, setFullscreen] = useState(false)
  const [brokenPoster, setBrokenPoster] = useState('')

  useEffect(() => {
    const change = () => setFullscreen(document.fullscreenElement === root.current)
    document.addEventListener('fullscreenchange', change)
    return () => document.removeEventListener('fullscreenchange', change)
  }, [])

  useEffect(() => {
    if (!url || !models.has(format)) return
    const controller = new AbortController()
    const { signal } = controller
    async function load() {
      let model
      try {
        model = await withTextures(
          id,
          format,
          async (resources, issues) => {
            const scene = await fetchModel(url, format, signal, resources)
            if (!signal.aborted) setMissing(issues)
            return scene
          },
          signal,
        )
        if (signal.aborted || !host.current) return disposeTree(model)
        stage.current = mountModel(host.current, model)
        setCurrent(stage.current)
        setHasMeshes(stage.current.stats.meshes > 0)
        setStatus('ready')
      } catch (err) {
        disposeTree(model)
        if (!signal.aborted) setLoadIssue(err instanceof MissingGeometry ? err : null)
        if (!signal.aborted && !/WebGL/i.test(String(err))) onFailure?.(true)
        if (!signal.aborted) setStatus(/WebGL/i.test(String(err)) ? 'webgl' : 'error')
        return
      }
      onStats(stage.current.stats)
    }
    load()
    return () => {
      controller.abort()
      stage.current?.dispose()
      stage.current = null
    }
  }, [url, format, onStats, id, onFailure])

  const messages: Partial<Record<Status, string>> = {
    unsupported: tr('暂不支持预览此格式'),
    error: isImage
      ? tr('图片加载失败')
      : loadIssue?.description || tr('模型加载失败，请检查文件及关联资源'),
    webgl: tr('当前设备无法使用 WebGL 2'),
  }
  const message = messages[status]
  const missing = issues.map(issueText)
  const picture = status === 'image' ? url : message && poster && poster !== brokenPoster ? poster : null
  return (
    <div ref={root} className="fv-viewer" data-wireframe={wireframe && status === 'ready'}>
      <div
        ref={host}
        className="fv-stage"
        onDoubleClick={() => {
          stage.current?.reset()
          setRotating(false)
        }}
      />
      {picture && (
        <img
          className="fv-picture"
          src={picture}
          alt={tr('文件预览')}
          onError={() => {
            setBrokenPoster(picture)
            if (status === 'image') setStatus('error')
          }}
        />
      )}
      {status === 'loading' && (
        <div className="fv-notice" role="status">
          <LoaderCircle size={22} className="fv-spin" />
          {tr('正在加载模型')}
        </div>
      )}
      {message && (
        <div className={picture ? 'fv-note' : 'fv-notice'} role="status">
          {!picture && <FileBox size={34} strokeWidth={1.4} />}
          {message}
        </div>
      )}
      {status === 'ready' && current && current.motion.clips.length > 0 && (
        <Player motion={current.motion} />
      )}
      {status === 'ready' && missing.length > 0 && (
        <div className="fv-sidecar-warning" title={missing.join(language() === 'en' ? ', ' : '、')}>
          {tr('未加载贴图 ·')}{' '}
          {missing.length > 1
            ? phrase('missingTextures', { first: missing[0], n: missing.length })
            : missing[0]}
        </div>
      )}
      {(status === 'ready' || status === 'image') && (
        <div className="fv-tools" role="group" aria-label={tr('预览工具')}>
          {status === 'ready' && (
            <>
              {!!current?.stats.bones && (
                <Tool
                  icon={Bone}
                  label={tr('显示骨骼')}
                  pressed={bones}
                  onClick={() => {
                    current.showBones(!bones)
                    showBones(!bones)
                  }}
                />
              )}
              {hasMeshes && (
                <Tool
                  label={tr('线框模式')}
                  icon={Box}
                  pressed={wireframe}
                  onClick={() => {
                    stage.current?.setWireframe(!wireframe)
                    setWireframe(!wireframe)
                  }}
                />
              )}
              <Tool
                label={tr('自动旋转')}
                icon={Rotate3d}
                pressed={rotating}
                onClick={() => {
                  stage.current?.rotate(!rotating)
                  setRotating(!rotating)
                }}
              />
              <Tool
                label={tr('重置视角')}
                icon={Scan}
                onClick={() => {
                  stage.current?.reset()
                  setRotating(false)
                }}
              />
              {document.fullscreenEnabled && <span className="fv-divider" />}
            </>
          )}
          {document.fullscreenEnabled && (
            <Tool
              label={fullscreen ? tr('退出全屏') : tr('全屏查看')}
              icon={fullscreen ? Minimize2 : Maximize2}
              onClick={() => {
                if (fullscreen) document.exitFullscreen().catch(() => {})
                else root.current?.requestFullscreen().catch(() => {})
              }}
            />
          )}
        </div>
      )}
    </div>
  )
}
