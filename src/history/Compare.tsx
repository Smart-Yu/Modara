import { heading, tr, term, language, phrase } from '../i18n'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Box, LoaderCircle, Play, Pause, Scan, Grid2X2, Link2, Link2Off } from 'lucide-react'
import { assetFiles, previewFile } from '../catalog/assets'
import { readable } from '../catalog/format'
import type { Model } from '../catalog/types'
import { modelUrl } from '../native/bridge'
import { fileName } from '../projects/projects'
import { disposeTree, fetchModel, mountModel } from '../preview/renderer'
import { withTextures } from '../preview/sidecars'
import { versionUrl } from './api'
import { mapTypes, pickFile, versionName, viewable } from './logic'
import type { Version, VersionFile } from './types'

type Stage = ReturnType<typeof mountModel>
type Source = {
  id: number
  url: string
  relative: string
  format: string
  bytes: number
  version?: Version
  live?: Model
}
type Panel = { label: string; options: Source[]; preferred: number }
function sources(version: Version | null, model?: Model): Panel {
  if (version)
    return {
      label: versionName(version),
      preferred: pickFile(version.files).id,
      options: version.files.map((f) => ({
        id: f.id,
        url: versionUrl(f.id),
        relative: f.relative,
        format: f.format,
        bytes: f.bytes,
        version,
      })),
    }
  const files = model ? assetFiles(model) : []
  const options = files.map((f) => ({
    id: f.id,
    url: f.missing || f.offline ? '' : modelUrl(f),
    relative: f.relative,
    format: f.format,
    bytes: f.bytes,
    live: f,
  }))
  const primary = model && previewFile(model)
  return {
    label: '工作副本',
    options,
    preferred:
      primary && viewable.has(primary.format)
        ? primary.id
        : ((files.find((f) => viewable.has(f.format)) ?? primary)?.id ?? 0),
  }
}

async function frozenModel(src: Source, files: VersionFile[], signal: AbortSignal) {
  const maps = new Map<string, string>()
  let bytes = 0
  try {
    if (['fbx', 'glb', 'gltf'].includes(src.format)) {
      const folder = src.relative.slice(0, src.relative.lastIndexOf('/') + 1)
      const candidates = files
        .filter((f) => f.relative.startsWith(folder) && (mapTypes.has(f.format) || f.format === 'bin'))
        .sort((a, b) => a.relative.length - b.relative.length)
      for (const f of candidates) {
        if (signal.aborted) break
        const part = f.relative.slice(folder.length)
        const key = src.format === 'fbx' ? fileName(part).toLowerCase() : part
        if (maps.has(key) || bytes + f.bytes > 192 * 1024 * 1024) continue
        const response = await fetch(versionUrl(f.id), { signal })
        if (!response.ok) continue
        const blob = await response.blob()
        bytes += blob.size
        maps.set(key, URL.createObjectURL(blob))
      }
    }
    return await fetchModel(src.url, src.format, signal, { paths: maps })
  } finally {
    for (const url of maps.values()) URL.revokeObjectURL(url)
  }
}
function Viewport({
  src,
  stage,
  paired,
}: {
  src: Source
  stage: (s: Stage | null) => void
  paired: boolean
}) {
  const host = useRef<HTMLDivElement>(null)
  const [failed, fail] = useState(false)
  const [ready, show] = useState(false)
  const [size, setSize] = useState('')
  const image = mapTypes.has(src.format)
  const supported = viewable.has(src.format)
  const [angle, report] = useState('')
  useEffect(() => {
    if (!src.url || !viewable.has(src.format)) return
    const abort = new AbortController()
    const { signal } = abort
    let item: Stage | undefined, off: (() => void) | undefined
    async function load() {
      let object
      try {
        object = src.version
          ? await frozenModel(src, src.version.files, signal)
          : await withTextures(
              src.live?.id,
              src.format,
              (resources) => fetchModel(src.url, src.format, signal, resources),
              signal,
            )
        if (signal.aborted || !host.current) return disposeTree(object)
        item = mountModel(host.current, object, { paired, insetTools: false })
        const angleOf = ({ eye }: ReturnType<Stage['pose']>) =>
          report(
            tr('水平') +
              ' ' +
              Math.round((Math.atan2(eye[0], eye[2]) * 180) / Math.PI) +
              (tr('° · 缩放') + ' ') +
              Math.round(100 / Math.hypot(...eye)) +
              '%',
          )
        angleOf(item.pose())
        off = item.onView(angleOf, true)
        stage(item)
        show(true)
      } catch {
        if (!item) disposeTree(object)
        if (!signal.aborted) fail(true)
      }
    }
    void load()
    return () => {
      abort.abort()
      off?.()
      item?.dispose()
      stage(null)
    }
  }, [src, stage, paired])
  return (
    <div className={'md-render' + (image ? ' is-map' : '')}>
      <div className="md-render-host" ref={host} aria-description={angle || undefined} />
      {!src.url || failed || (!image && !supported) ? (
        <div className="md-render-fallback">
          <Box size={28} />
          <b>
            {!src.url
              ? tr('文件缺失或离线')
              : failed
                ? tr('无法读取预览')
                : tr('此文件需在制作工具中打开')}
          </b>
          <span>
            {src.format.toUpperCase()} · {readable(src.bytes)}
          </span>
        </div>
      ) : image ? (
        <img
          src={src.url}
          alt={src.relative}
          onLoad={(e) => setSize(e.currentTarget.naturalWidth + ' × ' + e.currentTarget.naturalHeight)}
          onError={() => fail(true)}
        />
      ) : (
        !ready && <LoaderCircle className="fv-spin md-render-wait" size={20} />
      )}
      {(size || angle) && <small className="md-angle">{size || angle}</small>}
    </div>
  )
}
function Pane({
  panel,
  connect,
  current,
  paired,
}: {
  panel: Panel
  connect: (stage: Stage | null) => void
  current: Stage | null
  paired: boolean
}) {
  const [chosen, pick] = useState(panel.preferred)
  const file = panel.options.find((item) => item.id === chosen) ?? panel.options[0]
  const stats = current?.stats
  const count = (n: number | undefined) => (n === undefined ? '—' : n.toLocaleString(language()))
  if (!file) return <div className="md-empty">{tr('当前没有可预览文件')}</div>
  return (
    <div className="md-pane">
      <div className="md-caption">
        <strong>{term(panel.label)}</strong>
        <select
          aria-label={phrase('versionFile', { label: term(panel.label) })}
          value={file.id}
          title={file.relative}
          onChange={(e) => pick(Number(e.target.value))}
        >
          {panel.options.map((f) => (
            <option key={f.id} value={f.id}>
              {f.relative}
            </option>
          ))}
        </select>
      </div>
      <Viewport key={file.id + file.url} src={file} stage={connect} paired={paired} />
      <div className="md-metrics">
        {viewable.has(file.format) ? (
          <>
            <span>
              {tr('三角面')} <b>{count(stats?.triangles)}</b>
            </span>
            <span>
              {heading('材质')} <b>{count(stats?.materials)}</b>
            </span>
            <span>
              {heading('骨骼')} <b>{count(stats?.bones)}</b>
            </span>
            <span>
              {heading('动作')} <b>{count(stats?.clips)}</b>
            </span>
          </>
        ) : (
          <span>
            {file.format.toUpperCase()} <b>{readable(file.bytes)}</b>
          </span>
        )}
      </div>
    </div>
  )
}

type Clip = { name: string; duration: number }
function Motion({ left, right }: { left: Stage | null; right: Stage | null }) {
  const a: Clip[] = left?.motion.clips ?? [],
    b: Clip[] = right?.motion.clips ?? []
  const [index, select] = useState(0)
  const [playing, play] = useState(false)
  const [time, seek] = useState(0)
  const clips = a.length ? a : b
  const active = clips[index] ?? clips[0]
  const find = (list: Clip[]) => {
    const i = list.findIndex((item) => item.name === active?.name)
    return i >= 0 ? i : Math.min(index, list.length - 1)
  }
  const first = find(a),
    second = find(b)
  const duration = active?.duration ?? 0
  const position = useCallback(
    (ratio: number) => {
      if (left && first >= 0) left.motion.seek(left.motion.clips[first].duration * ratio)
      if (right && second >= 0) right.motion.seek(right.motion.clips[second].duration * ratio)
    },
    [left, right, first, second],
  )
  const value = useRef(0)
  useEffect(() => {
    if (first >= 0) left?.motion.select(first)
    if (second >= 0) right?.motion.select(second)
    value.current = 0
    position(0)
  }, [left, right, first, second, position])
  useEffect(() => {
    if (!duration || !playing) return
    let previous = performance.now(),
      frame = 0
    const tick = (now: number) => {
      value.current =
        (value.current + Math.max(0, Math.min(now - previous, 125)) / (1000 * duration)) % 1
      position(value.current)
      seek(value.current)
      previous = now
      frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [playing, position, duration])
  if (!active) return null
  return (
    <div className="md-motion">
      <button
        className="plain"
        aria-label={playing ? tr('暂停动作') : tr('播放动作')}
        onClick={() => play(!playing)}
      >
        {playing ? <Pause size={15} /> : <Play size={15} />}
      </button>
      <select
        aria-label={tr('对照动作')}
        value={Math.min(clips.length - 1, index)}
        onChange={(e) => {
          select(Number(e.target.value))
          seek(0)
        }}
      >
        {clips.map((clip, i) => (
          <option value={i} key={i}>
            {clip.name}
          </option>
        ))}
      </select>
      {first >= 0 && second >= 0 && a[first].name !== b[second].name && (
        <span title={b[second].name}>↔ {b[second].name}</span>
      )}
      <input
        aria-label={tr('动作进度')}
        type="range"
        min={0}
        max={1}
        step={0.001}
        value={time}
        onChange={(e) => {
          const n = Number(e.target.value)
          value.current = n
          position(n)
          seek(n)
        }}
      />
      <small>
        {(time * duration).toFixed(1)} / {duration.toFixed(1)} {tr('秒')}
      </small>
    </div>
  )
}

export default function Compare({
  version,
  against,
  model,
}: {
  version: Version | null
  against?: Version | null
  model?: Model
}) {
  const paired = against !== undefined
  const primary = useMemo(() => sources(version, model), [version, model])
  const other = useMemo(() => sources(against ?? null, model), [against, model])
  const [left, setLeft] = useState<Stage | null>(null)
  const [right, setRight] = useState<Stage | null>(null)
  const [linked, link] = useState(true)
  const [wire, outline] = useState(false)
  useEffect(() => {
    if (!linked || !left || !right) return
    right.matchPose(left.pose())
    const stopA = left.onView(right.matchPose),
      stopB = right.onView(left.matchPose)
    return () => {
      stopA()
      stopB()
    }
  }, [left, right, linked])
  useEffect(() => {
    left?.setWireframe(wire)
    right?.setWireframe(wire)
  }, [wire, left, right])
  return (
    <div className={'md-proof' + (paired ? ' paired' : '')}>
      <div className="md-panes">
        <Pane panel={primary} connect={setLeft} current={left} paired={paired} />
        {paired && <Pane panel={other} connect={setRight} current={right} paired={paired} />}
      </div>
      <div className="md-playbar">
        <Motion left={left} right={right} />
        <div className="space" />
        {paired && (
          <button
            className="plain"
            title={tr('同步旋转、平移和缩放')}
            aria-label={tr('同步视角')}
            aria-pressed={linked}
            disabled={!left || !right}
            onClick={() => link(!linked)}
          >
            {linked ? <Link2 size={15} /> : <Link2Off size={15} />}{' '}
            <span>{linked ? tr('同步视角') : tr('独立视角')}</span>
          </button>
        )}
        <button
          className="plain"
          aria-label={tr('显示线框')}
          title={tr('显示线框')}
          aria-pressed={wire}
          disabled={!left && !right}
          onClick={() => outline(!wire)}
        >
          <Grid2X2 size={15} />
        </button>
        <button
          className="plain"
          title={tr('重置视角')}
          aria-label={tr('重置视角')}
          disabled={!left && !right}
          onClick={() => {
            left?.reset()
            right?.reset()
          }}
        >
          <Scan size={16} />
        </button>
      </div>
    </div>
  )
}
