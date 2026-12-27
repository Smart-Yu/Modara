import { invoke, convertFileSrc } from '@tauri-apps/api/core'
import type { Catalog } from '../catalog/types'
import type { Timeline, Pending, LibraryItem } from './types'
export const versionUrl = (id: number) => convertFileSrc('version-' + id, 'model')
export const historyApi = {
  history: (id: number) => invoke<Timeline>('asset_history', { id }),
  changes: () => invoke<Pending[]>('version_changes'),
  saveVersion: (id: number, note: string) => invoke<number>('save_version', { id, note }),
  share: (key: number, shared: boolean) => invoke<void>('share_version', { key, shared }),
  library: () => invoke<LibraryItem[]>('shared_library'),
  restore: (key: number) => invoke<string>('restore_version', { key }),
  openRestored: (path: string) => invoke<void>('open_location', { kind: 'restored', id: 0, path }),
  reuse: (key: number, pid: number, upgrade: number | null) =>
    invoke<[number, Catalog]>('reuse_version', { key, pid, upgrade }),
  preference: (key: string, value: string | null = null) =>
    invoke<string | null>('preference', { key, value }),
}
