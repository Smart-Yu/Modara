import { useSyncExternalStore } from 'react'
import workspace from './en/workspace'
import assets from './en/assets'
import projects from './en/projects'
import { phrases } from './phrases'

export type Language = 'zh-CN' | 'en'
type NativeSync = (next: Language) => Promise<void>
const preference = 'forma.appearance.language'
const listeners = new Set<() => void>()
let current: Language = 'zh-CN'

export const language = () => current
export function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
export function useLanguage() {
  return useSyncExternalStore(subscribe, language)
}

async function activate(next: Language, sync: NativeSync) {
  await sync(next)
  current = next
  if (typeof document !== 'undefined') {
    document.documentElement.lang = next
    document.title = tr('模栈 Modara · 本地三维资产工作台')
  }
  listeners.forEach((notify) => notify())
}
export async function restoreLanguage(sync: NativeSync) {
  let saved: Language = 'zh-CN'
  try {
    if (localStorage.getItem(preference) === 'en') saved = 'en'
  } catch {
    // Storage can be locked in a portable WebView session.
  }
  await activate(saved, sync)
}
export async function changeLanguage(next: Language, sync: NativeSync) {
  if (next !== 'en' && next !== 'zh-CN') throw new Error('Unsupported language')
  if (next === current) return
  await activate(next, sync)
  try {
    localStorage.setItem(preference, next)
  } catch {
    // Keep the new selection for this session even without writable settings.
  }
}

// Keys are the Simplified Chinese source strings. Pass only UI text here.
const en = { ...workspace, ...assets, ...projects }
export type Message = keyof typeof en
export function tr(key: Message, locale = current): string {
  return locale === 'en' ? en[key] : key
}
// For controlled vocabulary from the native catalog. Never pass user text, tags or paths.
export function term(key: string, locale = current): string {
  return locale === 'en' ? englishTerm(key) : key
}
export function englishTerm(key: string): string {
  return Object.prototype.hasOwnProperty.call(en, key) ? en[key as Message] : key
}

// A file role names one item. Pane headings describe a collection or a count.
const headings = {
  贴图: 'Textures',
  骨骼: 'Bones',
  材质: 'Materials',
  动画: 'Clips',
  动作: 'Clips',
  示例项目: 'Sample projects',
  资产分类: 'Asset categories',
} as const satisfies Partial<Record<Message, string>>
export function heading(key: keyof typeof headings) {
  return current === 'en' ? headings[key] : key
}

const units = {
  asset: ['项资产', 'asset', 'assets'],
  version: ['个版本', 'version', 'versions'],
  model: ['个模型', 'model', 'models'],
  file: ['个文件', 'file', 'files'],
  linked: ['个关联文件', 'linked file', 'linked files'],
  loose: ['个辅助文件未关联', 'unlinked support file', 'unlinked support files'],
  item: ['项', 'item', 'items'],
  group: ['组', 'group', 'groups'],
  change: ['处变化', 'change', 'changes'],
  clip: ['段', 'clip', 'clips'],
  bone: ['根', 'bone', 'bones'],
  material: ['个', 'material', 'materials'],
  texture: ['张颜色贴图', 'color map', 'color maps'],
  stale: ['个过期预览', 'stale preview', 'stale previews'],
  folder: ['个目录', 'folder', 'folders'],
} as const

export function amount(n: number, unit: keyof typeof units): string {
  const [zh, one, other] = units[unit]
  return n + ' ' + (current === 'en' ? (n === 1 ? one : other) : zh)
}

type Tokens<T extends string> = T extends `${string}{${infer Name}}${infer Rest}`
  ? Name | Tokens<Rest>
  : never
type Phrases = typeof phrases
export function phrase<K extends keyof Phrases>(
  key: K,
  values: Record<Tokens<Phrases[K][0]>, string | number>,
  locale = current,
) {
  const template = phrases[key][locale === 'en' ? 1 : 0]
  return template.replace(/\{(\w+)\}/g, (_, name: Tokens<Phrases[K][0]>) => String(values[name]))
}

const collators = {
  'zh-CN': new Intl.Collator('zh-CN', { numeric: true }),
  en: new Intl.Collator('en', { numeric: true }),
}
export const collator = () => collators[current]

const dates = new Map<Language, Intl.DateTimeFormat>()
export function dateTime(value: number) {
  let formatter = dates.get(current)
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(current, {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    })
    dates.set(current, formatter)
  }
  return formatter.format(value)
}
