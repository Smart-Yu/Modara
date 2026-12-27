import { tr, term, phrase, language } from '../i18n'
import type { Texture } from '../native/bridge'
import type { Model } from './types'
import { pathKey } from '../projects/projects'

export type Link = { file?: Model; model: Model; texture: Texture; index: number }
export function linkOrigin({ file, texture }: Link) {
  if (texture.embedded) return '内嵌贴图'
  if (file && texture.candidate) return '手动关联'
  return texture.candidate ? '附近候选' : '文件引用'
}
export function usageLabel(t: Texture, locale = language()) {
  if (t.evidence === 'unknown') return tr('用途未标注', locale)
  const usage = term(t.usage, locale)
  return t.evidence === 'name' ? usage + ' ' + tr('· 名称推测', locale) : usage
}
export function textureTitle(texture: Texture, locale = language()) {
  return texture.embedded && texture.generatedNameNumber
    ? phrase(
        'texture',
        { index: texture.generatedNameNumber, usage: term(texture.usage, locale) },
        locale,
      )
    : texture.name
}

// Build the same searchable text in either language. Author-supplied names are never translated.
export function textureSearchText(t: Texture) {
  return [
    t.name,
    t.path,
    t.usage,
    usageLabel(t, 'zh-CN'),
    usageLabel(t, 'en'),
    ...(t.embedded && t.generatedNameNumber ? [textureTitle(t, 'zh-CN'), textureTitle(t, 'en')] : []),
  ].join(' ')
}

// Match a reference by full path. Two files with the same basename can serve different materials.
// The native inspector owns naming conventions for the entire workspace.
export function textureLinks(model: Model, textures: Texture[]): Link[] {
  const grouped = new Map(
    (model.asset?.members ?? [])
      .filter((m) => m.role === 'texture')
      .map(({ file }) => [pathKey(file.path), file]),
  )
  const links: Link[] = textures.map((texture, index) => {
    const key = pathKey(texture.path)
    const file = texture.embedded ? undefined : grouped.get(key)
    if (file) grouped.delete(key)
    return { model, texture, index, file }
  })
  for (const file of grouped.values()) {
    links.push({
      file,
      model,
      index: links.length,
      texture: {
        name: file.name,
        candidate: true,
        path: file.path,
        usage: file.usageHint ?? '用途未标注',
        evidence: file.usageHint ? 'name' : 'unknown',
        missing: file.missing || file.offline,
        embedded: false,
      },
    })
  }
  const primary = ({ texture: t }: Link) => Number(t.evidence === 'material' && t.usage === '基础色')
  return links.sort((a, b) => primary(b) - primary(a))
}
