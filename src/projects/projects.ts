import { tr, collator } from '../i18n'
import { assetFiles, fileSummary } from '../catalog/assets'
import type { Model, Project, ProjectStatus } from '../catalog/types'

export const homeId = -4
export const manualFolder = ':manual:'
export const statuses: Record<ProjectStatus, string> = {
  active: '进行中',
  review: '整理中',
  done: '已完成',
}
export const projectSorts = ['最近打开', '项目名称', '模型数量', '文件大小']
export type HomeFilter = ProjectStatus | 'all' | 'archive'

export function pathKey(path: string) {
  const key = path.replaceAll('\\', '/').replace(/\/+$/, '')
  return /^[A-Za-z]:\//.test(path.replaceAll('\\', '/')) || key.startsWith('//')
    ? key.toLowerCase()
    : key
}
export function belongs(file: string, folder: string) {
  return pathKey(file).startsWith(pathKey(folder) + '/')
}
export function fileName(path: string) {
  return (
    path
      .replace(/[\\/]+$/, '')
      .split(/[\\/]/)
      .pop() || path
  )
}
export function inFolder(model: Model, folder: string) {
  return (
    !folder ||
    (folder === manualFolder
      ? model.manual
      : assetFiles(model).some((file) => belongs(file.path, folder)))
  )
}
export function affectedModels(project: Project, models: Model[], path: string) {
  return models.filter(
    (m) =>
      m.projectId === project.id &&
      !m.manual &&
      belongs(m.path, path) &&
      !project.folders.some((f) => f.path !== path && belongs(m.path, f.path)),
  )
}
export interface Branch {
  path: string
  name: string
  count: number
  missing: number
  offline: boolean
  children: Map<string, Branch>
}
function makeBranch(path: string, offline: boolean): Branch {
  return { path, name: fileName(path), count: 0, missing: 0, offline, children: new Map() }
}
export function treeFor(path: string, offline: boolean, models: Model[], directories: string[] = []) {
  const root = makeBranch(path, offline)
  const base = path.replace(/[\\/]+$/, '')
  function descendant(current: Branch, part: string) {
    let child = current.children.get(part)
    if (!child) {
      child = makeBranch(
        current.path.replace(/[\\/]+$/, '') + (path.includes('\\') ? '\\' : '/') + part,
        offline,
      )
      current.children.set(part, child)
    }
    return child
  }
  for (const relative of directories) {
    let current = root
    for (const part of relative.split('/')) {
      if (!part || part === '.' || part === '..') break
      current = descendant(current, part)
    }
  }
  for (const model of models) {
    const counted = new Set<Branch>(),
      missing = new Set<Branch>()
    for (const m of assetFiles(model)) {
      if (!belongs(m.path, path)) continue
      let current = root
      counted.add(root)
      if (m.missing) missing.add(root)
      for (const part of m.path
        .slice(base.length + 1)
        .split(/[\\/]/)
        .slice(0, -1)) {
        if (!part) continue
        const child = descendant(current, part)
        counted.add(child)
        if (m.missing) missing.add(child)
        current = child
      }
    }
    for (const node of counted) node.count++
    for (const node of missing) node.missing++
  }
  return root
}
export function projectCards(
  projects: Project[],
  models: Model[],
  query: string,
  filter: HomeFilter,
  sort: number,
  compareNames = collator(),
) {
  const groups = new Map<number, Model[]>()
  for (const model of models) {
    let group = groups.get(model.projectId)
    if (!group) {
      group = []
      groups.set(model.projectId, group)
    }
    group.push(model)
  }
  const words = query.toLowerCase().trim().split(/\s+/)
  const visible = projects.filter((p) => {
    if (
      p.archived !== (filter === 'archive') ||
      (filter !== 'all' && filter !== 'archive' && filter !== p.status)
    )
      return false
    const text = [p.name, p.description, ...p.folders.map((f) => f.path)].join(' ').toLowerCase()
    return words.every((w) => text.includes(w))
  })
  return visible
    .map((p) => {
      const files = groups.get(p.id) ?? []
      const { bytes } = fileSummary(files)
      return { p, files, bytes }
    })
    .sort((a, b) => {
      if (sort === 1) return compareNames.compare(a.p.name, b.p.name)
      if (sort === 2) return b.files.length - a.files.length
      if (sort === 3) return b.bytes - a.bytes
      return b.p.openedAt - a.p.openedAt
    })
}
export type ProjectCardData = ReturnType<typeof projectCards>[number]

// Show a grouped asset in the center when possible. Never depend on a particular file or project name.
export function featureArt(files: Model[]) {
  const visible = files.filter((m) => m.thumbnail && !m.offline && !m.missing)
  const lead = visible.find((m) => !!m.asset) ?? visible.find((m) => m.favorite) ?? visible[0]
  if (!lead) return []
  const rest = visible.filter((m) => m.id !== lead.id)
  return rest.length ? [rest[0], lead, ...rest.slice(1, 2)] : [lead]
}

export function folderChoices(folders: Project['folders'], initial: string) {
  const choices = folders.filter((root) => !root.offline).map((root) => root.path)
  if (!initial || initial === manualFolder) return { choices, parent: choices[0] ?? '' }
  const owner = folders
    .filter((root) => pathKey(root.path) === pathKey(initial) || belongs(initial, root.path))
    .sort((left, right) => pathKey(right.path).length - pathKey(left.path).length)[0]
  if (!owner || owner.offline) return { choices, parent: '' }
  if (!choices.includes(initial)) choices.unshift(initial)
  return { choices, parent: initial }
}
export function folderNameError(name: string) {
  if (!name) return ''
  if ([...name].length > 100 || new TextEncoder().encode(name).length > 255)
    return tr('名称过长，最多 100 个字符，且不能超过 255 字节。')
  const stem = name.split('.')[0].trimEnd()
  return /^[.]|[\\/:*?"<>|]|[.]$|^node_modules$/i.test(name) ||
    /^(con|prn|aux|nul|com[\d¹²³]|lpt[\d¹²³])$/i.test(stem) ||
    /\p{Cc}/u.test(name)
    ? tr('名称中不能包含路径、保留名称或不支持的符号。')
    : ''
}
