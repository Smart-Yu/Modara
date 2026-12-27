import { historyApi } from '../history/api'
import type { DeliveryRequest, DeliveryPlan, Receipt } from '../delivery/targets'
import { previewFile } from '../catalog/assets'
import { invoke, convertFileSrc } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import type { AssetDraft, Catalog, Model, Audit, Project } from '../catalog/types'

export type TextureImpact = {
  path: string
  partial: number
  users: { entity: number; declared: boolean; assigned: boolean }[]
}
export type Texture = {
  generatedNameNumber?: number
  candidate?: boolean
  evidence?: 'material' | 'name' | 'unknown'
  name: string
  path: string
  usage: string
  missing: boolean
  embedded: boolean
}
export type GameModelInfo = {
  textures: Texture[]
  triangles: number | null
  materials: number | null
  bones: number | null
  animations: number | null
}
export type LibraryUsage = {
  location: string
  portable: boolean
  index: number
  managed: number
  versions: number
  deliveries: number
  previews: number
  staleCount: number
  staleBytes: number
  token: string
  partial: boolean
}
export type StudioInfo = {
  application: string
  version: string
  author: string
  title: string
  source: string
  cached: boolean
}
export const studioUrl = (file: Model, kind: 'preview' | 'thumb') =>
  convertFileSrc(kind + '-' + file.id, 'model') + '?v=' + file.mtime + '-' + file.bytes
export const api = {
  ...historyApi,
  libraryUsage: () => invoke<LibraryUsage>('library_usage'),
  cleanPreviews: (token: string) => invoke<LibraryUsage>('clean_stale_previews', { token }),
  createFolder: (projectId: number, parent: string | null, name: string) =>
    invoke<[Catalog, string]>('create_project_folder', { projectId, parent, name }),
  classify: (id: number, workflow: string, kind: string | null) =>
    invoke<Catalog>('classify_asset', { id, workflow, kind }),
  plan: (request: DeliveryRequest) => invoke<DeliveryPlan>('delivery_plan', { request }),
  publish: (request: DeliveryRequest) => invoke<Receipt>('publish_delivery', { request }),
  openDelivery: (path: string) => invoke<void>('open_location', { kind: 'delivery', id: 0, path }),
  studioInfo: (id: number) => invoke<StudioInfo>('studio_info', { id }),
  convert: (id: number, choose: boolean) => invoke<void>('convert_blend', { id, choose }),
  saveAsset: (draft: AssetDraft) => invoke<[number, Catalog]>('save_asset', { draft }),
  splitAsset: (projectId: number, id: number, generation: number) =>
    invoke<Catalog>('split_asset', { projectId, id, generation }),
  references: (id: number, index: number | null) =>
    invoke<TextureImpact>('texture_references', { id, index }),
  gltfPart: (id: number, image: boolean, index: number) =>
    invoke<ArrayBuffer>('read_gltf_part', { id, image, index }),
  gameInfo: (id: number) => invoke<GameModelInfo>('game_model_info', { id }),
  texture: (id: number, index: number) => invoke<ArrayBuffer>('read_game_texture', { id, index }),
  revealTexture: (id: number, index: number) => invoke<void>('reveal_game_texture', { id, index }),
  audit: (projectId: number | null) => invoke<Audit>('inspect_project', { projectId }),
  removeReference: (id: number) => invoke<Catalog>('remove_reference', { id }),
  load: () => invoke<[Catalog, boolean, boolean]>('load_catalog'),
  scan: (projectId: number | null) => invoke<Catalog>('rescan', { projectId }),
  add: (mode: 'files' | 'folder' | 'drop', projectId: number | null, workflow?: Project['workflow']) =>
    invoke<Catalog | null>('import_models', { mode, projectId, workflow }),
  editProject: (id: number | null, name: string, remove: boolean, workflow?: Project['workflow']) =>
    invoke<Catalog>('edit_project', { id, name, remove, workflow }),
  setFavorites: (ids: number[], favorite: boolean) =>
    invoke<Catalog>('set_favorites', { ids, favorite }),
  touchProject: (id: number, openedAt: number) => invoke<void>('touch_project', { id, openedAt }),
  projectInfo: ({ id, status, description, archived, workflow }: Project) =>
    invoke<Catalog>('update_project_info', { id, status, description, archived, workflow }),
  disconnect: (id: number, path: string, keep: boolean) =>
    invoke<Catalog>('disconnect_folder', { id, path, keep }),
  openFolder: (id: number, path: string) =>
    invoke<void>('open_location', { kind: 'project_folder', id, path }),
  update: ({ id, name, tags, favorite, viewed }: Model) =>
    invoke<void>('update_model', { id, name, tags, favorite, viewed }),
  open: (kind: 'data' | 'tools' | 'folder' | 'reveal' | 'open', id = 0) =>
    invoke<void>('open_location', { kind, id }),
  storeCover: (m: Model, bytes: Uint8Array) =>
    invoke<void>('store_cover', { id: m.id, mtime: m.mtime, bytes: m.bytes, image: Array.from(bytes) }),
  on: (event: string, fn: () => void) => listen(event, fn),
}
export const modelUrl = (model: Model) => {
  const m = previewFile(model)
  return convertFileSrc('source-' + m.id, 'model') + '?v=' + m.mtime + '-' + m.bytes
}
export const imageUrl = (model: Model) => {
  const m = previewFile(model)
  return convertFileSrc('cover-' + m.id, 'model') + '?v=' + m.mtime + '-' + m.bytes
}
