import { language } from '../i18n'
import { category } from '../catalog/categories'
import type { Member, Model } from '../catalog/types'
import { type Workflow } from '../catalog/workflows'
import { allTags, filterModels, sorts } from '../catalog/query'
import { inFolder, fileName } from '../projects/projects'
import type { Change, Version, VersionFile, LibraryItem, SavedView } from './types'

export const shortDate = (time: number) =>
  new Date(time).toLocaleString(language(), {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  })
export const changeLabels = {
  missing: '缺失或离线',
  modified: '内容变化',
  removed: '移除',
  added: '新增',
  role: '文件用途变化',
  replaced: '路径变化',
}
export const versionName = (v: Version) => 'V' + String(v.number).padStart(2, '0')

export function diffFiles(a: VersionFile[], b: VersionFile[]): Change[] {
  const index = new Map(a.map((f) => [f.relative, f]))
  const out: Change[] = []
  for (const file of b) {
    const previous = index.get(file.relative)
    const kind = !previous
      ? 'added'
      : previous.digest !== file.digest
        ? 'modified'
        : previous.role !== file.role || previous.preview !== file.preview
          ? 'role'
          : null
    if (kind) out.push({ relative: file.relative, kind })
    index.delete(file.relative)
  }
  for (const relative of index.keys()) out.push({ kind: 'removed', relative })
  return out
}
export const viewable = new Set(['glb', 'gltf', 'obj', 'stl', 'ply', 'fbx', 'ma', '3ds'])
export const mapTypes = new Set(['jpg', 'jpeg', 'png', 'webp', 'bmp'])
export function pickFile(files: VersionFile[]) {
  const compatible = files.filter((f) => viewable.has(f.format))
  return (
    compatible.find((f) => f.preview) ??
    compatible.find((f) => f.format === 'glb') ??
    compatible[0] ??
    files.find((f) => mapTypes.has(f.format)) ??
    files[0]
  )
}
export function versionMembers(model: Model, v: Version): Member[] {
  return v.files.flatMap((f) =>
    f.modelId === null || f.role === 'buffer'
      ? []
      : [
          {
            role: f.role,
            file: {
              ...model,
              asset: undefined,
              id: f.modelId,
              name: fileName(f.relative),
              path: f.relative,
              relative: f.relative,
              format: f.format,
              mtime: f.mtime,
              bytes: f.bytes,
              offline: false,
              missing: false,
            },
          },
        ],
  )
}
export function filterLibrary(items: LibraryItem[], query: string, workflow: Workflow | 'all') {
  const words = query.trim().toLowerCase().split(/\s+/)
  return items.filter(({ version: v }) => {
    if (workflow !== 'all' && v.workflow !== workflow) return false
    const text = [v.name, v.project, v.note, ...v.tags, ...v.files.map((x) => x.relative)]
      .join(' ')
      .toLowerCase()
    return words.every((w) => text.includes(w))
  })
}
export function savedResults(models: Model[], view: SavedView) {
  return filterModels(
    models.filter((m) => inFolder(m, view.folder) && (view.tag === allTags || category(m) === view.tag)),
    { ...view, tag: allTags, sort: 0 },
  )
}
export function decodeViews(input: string | null): SavedView[] {
  try {
    const list = JSON.parse(input ?? '[]')
    if (!Array.isArray(list)) return []
    return list.filter(
      (view) =>
        view &&
        ['name', 'id', 'folder', 'query', 'tag', 'format'].every((k) => typeof view[k] === 'string') &&
        view.name.trim() &&
        view.id &&
        Number.isInteger(view.sort) &&
        sorts[view.sort],
    )
  } catch {
    return []
  }
}
