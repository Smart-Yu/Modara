import type { Workflow } from './workflows'
export type FileRole =
  | 'source'
  | 'high'
  | 'low'
  | 'texture'
  | 'export'
  | 'lod'
  | 'rig'
  | 'animation'
  | 'reference'
  | 'material'
  | 'other'
export type FileLink = { fileId: number; role: FileRole }
export type AssetDraft = {
  id?: number
  generation?: number
  projectId: number
  name: string
  previewId: number
  members: FileLink[]
}
export type AssetGroup = Required<AssetDraft> &
  Pick<Model, 'favorite' | 'tags' | 'viewed' | 'classification'>
export type Member = { file: Model; role: FileRole }
export interface Model {
  classification?: string | null
  workflow?: Workflow
  auxiliary?: boolean
  usageHint?: string
  asset?: { id: number; generation: number; preview: Model; members: Member[] }
  id: number
  projectId: number
  project: string
  name: string
  path: string
  relative: string
  format: string
  bytes: number
  mtime: number
  favorite: boolean
  missing: boolean
  offline: boolean
  manual: boolean
  tags: string[]
  demo: boolean
  thumbnail: boolean
  viewed: number
}
export type ProjectStatus = 'active' | 'review' | 'done'
export interface ProjectFolder {
  directories?: string[]
  path: string
  offline: boolean
}
export interface Project {
  localRoot?: string
  workflow?: Workflow
  status: ProjectStatus
  archived: boolean
  description: string
  openedAt: number
  folders: ProjectFolder[]
  id: number
  name: string
  root: string
  demo: boolean
  offline: boolean
}
export interface Catalog {
  groups?: AssetGroup[]
  projects: Project[]
  models: Model[]
  skipped: number
  activeId?: number
}

export interface Audit {
  files: number
  missing: number[]
  duplicates: number[][]
  dependencies: [number, string[]][]
}

export type ModelChanges = Partial<Pick<Model, 'name' | 'tags' | 'favorite' | 'viewed'>>
