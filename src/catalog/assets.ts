import type { Catalog, Model, FileRole, Member, AssetGroup, ModelChanges } from './types'

export const roles: Record<FileRole, string> = {
  source: '源工程',
  high: '高模',
  low: '低模',
  texture: '贴图',
  export: '引擎导出',
  lod: 'LOD',
  rig: '骨骼',
  animation: '动画',
  material: '材质',
  reference: '参考图',
  other: '其他',
}
const images = new Set([
  'png',
  'jpg',
  'jpeg',
  'webp',
  'tga',
  'exr',
  'hdr',
  'tif',
  'tiff',
  'bmp',
  'dds',
  'ktx2',
  'psd',
])
const renderable = new Set(['glb', 'gltf', 'obj', 'fbx', 'ply', 'stl', 'ma', '3ds'])
export const textureFile = (m: Model) => images.has(m.format)
export const imagePreview = (m: Model) =>
  ['png', 'jpg', 'jpeg', 'webp', 'bmp'].includes(m.format) && m.bytes <= 32 * 1024 * 1024
export const previewFile = (model: Model) => model.asset?.preview ?? model
export const assetFiles = (model: Model) => model.asset?.members.map((item) => item.file) ?? [model]
export const missingFiles = (model: Model) =>
  assetFiles(model).filter((file) => file.missing || file.offline)
export const assetMembers = (model: Model): Member[] =>
  model.asset?.members ?? [{ file: model, role: suggestRole(model) }]
// A metadata edit should not reset the camera, but removing an open file must invalidate its viewer.
export const workspaceKey = (m: Model) =>
  [m.id, previewFile(m).id, ...assetMembers(m).map(({ file, role }) => file.id + '-' + role)].join(':')
export const roleOptions = (m: Model) =>
  Object.keys(roles).filter((r) =>
    m.auxiliary
      ? ['other', 'reference', 'material', 'source', ...(textureFile(m) ? ['texture'] : [])].includes(r)
      : !['reference', 'texture'].includes(r),
  ) as FileRole[]
export function suggestRole(file: Model): FileRole {
  if (textureFile(file)) return 'texture'
  if (file.auxiliary) return 'material'
  const stem =
    file.path
      .split(/[\\/]/)
      .pop()
      ?.replace(/\.[^.]+$/, '') ?? file.name
  const match = (s: string) => new RegExp('(^|[._ -])(' + s + ')($|[._ -])', 'i').test(stem)
  if (
    ['blend', 'ma', 'mb', 'max', 'c4d', 'zpr', 'ztl'].includes(file.format) ||
    match('source|src|work|master') ||
    /工程|源文件/.test(stem)
  )
    return 'source'
  if (match('hp|hi|high|highpoly|high_poly') || /高模/.test(stem)) return 'high'
  if (match('lp|lo|low|lowpoly|low_poly') || /低模/.test(stem)) return 'low'
  if (match('lod[0-9]+')) return 'lod'
  if (match('rig|skeleton') || /骨骼/.test(stem)) return 'rig'
  if (match('anim|animation') || /动画/.test(stem)) return 'animation'
  if (match('export|final|game|sk|sm') || /导出/.test(stem) || file.format === 'glb') return 'export'
  return 'other'
}
export function bestPreview(files: Model[]) {
  const weight = (m: Model) =>
    Number(!m.missing && !m.offline) * 10 +
    Number(renderable.has(m.format)) * 5 +
    Number(suggestRole(m) === 'export') * 2 +
    Number(m.format === 'glb')
  return files.filter((m) => !m.auxiliary).sort((a, b) => weight(b) - weight(a))[0]
}
// Standalone model cards are already visible. Only surface support files with no asset link here.
export function looseFileIds(raw: Catalog, projectId: number) {
  const unlinked = new Set<number>()
  for (const m of raw.models) if (m.projectId === projectId && m.auxiliary) unlinked.add(m.id)
  for (const g of raw.groups ?? [])
    if (g.projectId === projectId) for (const link of g.members) unlinked.delete(link.fileId)
  return unlinked
}
export function fileSummary(items: Model[]) {
  const seen = new Set<number>()
  let bytes = 0
  for (const model of items)
    for (const m of assetFiles(model))
      if (!seen.has(m.id)) {
        seen.add(m.id)
        bytes += m.bytes
      }
  return { bytes, files: seen.size }
}
export function patchGroup(group: AssetGroup, changes: ModelChanges) {
  return {
    ...group,
    ...changes,
    generation: group.generation + Number(changes.name !== undefined && changes.name !== group.name),
  }
}

// Negative UI keys identify groups. File URLs and native file operations always use a positive member ID.
// Collapse at the preview position, so a rescan or a new support file doesn't move an asset to the top.
export function assetCatalog(raw: Catalog): Catalog {
  const byId = new Map(raw.models.map((m) => [m.id, m]))
  const hidden = new Set<number>(),
    display = new Map<number, Model>()
  for (const g of raw.groups ?? []) {
    const preview = byId.get(g.previewId)
    if (!preview || preview.projectId !== g.projectId) continue
    const members: Member[] = []
    for (const link of g.members) {
      const file = byId.get(link.fileId)
      if (file && file.projectId === g.projectId) members.push({ file, role: link.role })
    }
    if (members.length !== g.members.length) continue
    let bytes = 0,
      mtime = preview.mtime,
      manual = false
    for (const { file } of members) {
      bytes += file.bytes
      mtime = Math.max(mtime, file.mtime)
      manual ||= file.manual
      hidden.add(file.id)
    }
    const asset = { id: g.id, generation: g.generation, preview, members }
    display.set(preview.id, {
      ...preview,
      id: -g.id,
      name: g.name,
      tags: g.tags,
      classification: g.classification,
      viewed: g.viewed,
      favorite: g.favorite,
      bytes,
      mtime,
      manual,
      asset,
    })
  }
  const models: Model[] = []
  for (const file of raw.models) {
    const group = display.get(file.id)
    if (group) models.push(group)
    else if (!hidden.has(file.id) && !file.auxiliary) models.push(file)
  }
  const modes = new Map(raw.projects.map((p) => [p.id, p.workflow]))
  return {
    ...raw,
    models: models.map((m) => {
      const workflow = modes.get(m.projectId)
      return workflow ? { ...m, workflow } : m
    }),
  }
}
