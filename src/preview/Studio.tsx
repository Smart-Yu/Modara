import { tr, term } from '../i18n'
import { type ComponentProps, useEffect, useState } from 'react'
import { Box, FileBox, LoaderCircle, RefreshCw, FolderSearch } from 'lucide-react'
import type { Model } from '../catalog/types'
import { fileName } from '../projects/projects'
import { api, studioUrl, modelUrl, type StudioInfo } from '../native/bridge'
import Viewer from './Viewer'
import { neighbor } from './formats/companion'
import { ensurePoster } from './posters'
import './studio.css'
type Props = {
  file: Model
  peers: Model[]
  open: (model: Model) => void
  related: Model[]
  onStats: ComponentProps<typeof Viewer>['onStats']
  onReady: (m: Model) => void
  choose: (id: number) => void
}
export default function Studio({ file, peers, open, related, onStats, onReady, choose }: Props) {
  const [info, setInfo] = useState<StudioInfo>()
  const [busy, setBusy] = useState(false)
  const [error, fail] = useState('')
  const [version, bump] = useState(0)
  const [maFailed, setMaFailed] = useState(false)
  const { id, format } = file
  const key = file.mtime + '-' + file.bytes
  const [imageError, setImageError] = useState(false)
  useEffect(() => {
    let live = true
    api
      .studioInfo(id)
      .then((value) => {
        if (live) setInfo(value)
      })
      .catch((e) => {
        if (live) fail(String(e))
      })
    return () => {
      live = false
    }
  }, [id, key])
  const canConvert = format === 'blend'
  const cached = canConvert && info?.cached
  const versionName = info
    ? [info.application, info.version].filter(Boolean).join(' ')
    : format.toUpperCase()
  const isAscii = format === 'ma' && !maFailed
  const adjacent = neighbor(file, [...related, ...peers])
  const adjacentLink = adjacent && (
    <button
      className="action studio-neighbor"
      disabled={busy}
      title={fileName(adjacent.path)}
      onClick={() => (related.some((x) => x.id === adjacent.id) ? choose(adjacent.id) : open(adjacent))}
    >
      {tr('查看相邻导出件 ·')} {adjacent.format.toUpperCase()}
    </button>
  )
  const exportFile = related.find(
    (f) =>
      f.id !== id &&
      f.id !== adjacent?.id &&
      !f.offline &&
      !f.missing &&
      ['glb', 'fbx', 'obj', '3ds'].includes(f.format),
  )
  async function generate(chooseExe: boolean) {
    if (!info || busy) return
    setBusy(true)
    fail('')
    try {
      await api.convert(id, chooseExe)
      setInfo({ ...info, cached: true })
      bump((n) => n + 1)
      ensurePoster(file, () => true).then((ok) => {
        if (ok) onReady(file)
      })
    } catch (e) {
      fail(String(e))
    } finally {
      setBusy(false)
    }
  }
  const selectTool = (
    <button
      disabled={busy}
      onClick={() => generate(true)}
      title={tr('选择本机 Blender 程序并生成预览')}
      aria-label={tr('选择 Blender')}
    >
      <FolderSearch size={15} />
    </button>
  )
  const cover = info?.source && !imageError
  if (!info && !error)
    return (
      <div className="fv-notice">
        <LoaderCircle className="fv-spin" />
        {tr('读取工程信息')}
      </div>
    )
  return (
    <>
      {cached || isAscii ? (
        <>
          <Viewer
            key={version}
            url={cached ? studioUrl(file, 'preview') + '&refresh=' + version : modelUrl(file)}
            format={cached ? 'glb' : 'ma'}
            poster={null}
            onStats={onStats}
            onFailure={isAscii ? setMaFailed : undefined}
          />
          <div className="studio-head">
            <span>
              {versionName} · {cached ? tr('三维预览副本') : tr('静态网格')}
            </span>
            {adjacentLink}
            {canConvert && (
              <>
                <button
                  disabled={busy}
                  onClick={() => generate(false)}
                  aria-label={tr('刷新预览')}
                  title={tr('重新生成三维预览')}
                >
                  <RefreshCw size={14} className={busy ? 'fv-spin' : ''} />
                </button>
                {selectTool}
              </>
            )}
          </div>
        </>
      ) : (
        <div className="studio-empty">
          {cover ? (
            <img
              alt={term(info.source)}
              src={studioUrl(file, 'thumb')}
              onError={() => setImageError(true)}
            />
          ) : (
            <FileBox size={36} strokeWidth={1.3} />
          )}
          <strong>
            {versionName}
            {cover ? ' · ' + term(info.source) : ''}
          </strong>
          {(info?.author || info?.title) && (
            <span>{[info.title, info.author].filter(Boolean).join(' · ')}</span>
          )}
          {canConvert ? (
            <p>
              {tr('仅对信任的工程使用本机 Blender 转换。')}
              <br />
              {tr('禁用自动脚本，预览副本保存在本地。')}
            </p>
          ) : (
            <p>
              {maFailed ? tr('未检测到可直接读取的静态网格。') : !cover ? tr('未找到可用缩略图。') : ''}
              {exportFile
                ? tr('可以单独查看此资产的导出件。')
                : adjacent
                  ? tr('检测到同目录下的三维预览文件。')
                  : tr('可关联导出件，或用配套工具生成同名 .preview.fbx。')}
            </p>
          )}
          <div className="studio-actions">
            {canConvert && info && (
              <>
                <button className="action black" disabled={busy} onClick={() => generate(false)}>
                  {busy ? <LoaderCircle className="fv-spin" size={16} /> : <Box size={16} />}
                  {busy ? tr('生成预览中…') : tr('生成三维预览')}
                </button>
                {selectTool}
              </>
            )}
            {adjacentLink}
            {exportFile && (
              <button
                className={canConvert ? 'action' : 'action black'}
                title={fileName(exportFile.path)}
                onClick={() => choose(exportFile.id)}
              >
                {tr('查看关联导出件 ·')} {exportFile.format.toUpperCase()}
              </button>
            )}
          </div>
        </div>
      )}
      {error && (
        <p role="alert" className="studio-error">
          {error}
        </p>
      )}
    </>
  )
}
