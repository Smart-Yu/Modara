import { invoke, isTauri } from '@tauri-apps/api/core'
import type { Language } from './index'

export async function syncLanguage(language: Language) {
  if (isTauri()) await invoke<void>('set_ui_language', { language })
}
