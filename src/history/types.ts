import type { FileRole } from '../catalog/types'
import type { Workflow } from '../catalog/workflows'
import type { Target } from '../delivery/targets'

export type VersionFile = {
  id: number
  modelId: number | null
  relative: string
  role: FileRole | 'buffer'
  preview: boolean
  format: string
  mtime: number
  bytes: number
  digest: string
}
export type Version = {
  id: number
  entity: number
  projectId: number
  project: string
  name: string
  tags: string[]
  workflow: Workflow
  number: number
  created: number
  note: string
  shared: boolean
  files: VersionFile[]
}
export type Delivery = {
  versionId: number | null
  target: Target
  entry: string
  folder: string
  count: number
  digest: string
  created: number
}
export type Change = {
  relative: string
  kind: 'missing' | 'removed' | 'modified' | 'role' | 'replaced' | 'added'
}
export type Timeline = {
  versions: Version[]
  deliveries: Delivery[]
  changes: Change[]
  origin: Version | null
}
export type Usage = {
  entity: number
  projectId: number
  project: string
  number: number
  created: number
  archived: boolean
}
export type LibraryItem = { version: Version; usages: Usage[] }
export type Pending = { entity: number; number: number; count: number; missing: boolean; first: string }
export type SavedView = {
  id: string
  name: string
  folder: string
  query: string
  sort: number
  tag: string
  format: string
}
