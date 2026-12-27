import { collator, englishTerm } from '../i18n'
import { assetFiles } from './assets'
import type { Model } from './types'
import { category } from './categories'

export const views = ['全部模型', '最近浏览', '我的收藏', '文件缺失']
export const sorts = ['默认排序', '最近修改', '名称排序', '文件大小', '文件格式']
export const allTags = '全部'
export const allFormats = '全部格式'

type CatalogFilter = {
  query: string
  tag: string
  format: string
  sort: number
}

export function collections(models: Model[]) {
  return [
    models,
    models.filter((m) => m.viewed > 0).sort((a, b) => b.viewed - a.viewed),
    models.filter((m) => m.favorite),
    models.filter((m) => assetFiles(m).some((file) => file.missing)),
  ]
}

export function categoryTabs(scope: Model[]) {
  // Only primary tags are tabs. Count secondary uses when ranking them.
  const primary = new Set(scope.map((model) => model.tags[0]))
  const counts = new Map<string, number>()
  for (const model of scope) {
    for (const tag of model.tags) {
      if (tag !== allTags && primary.has(tag)) counts.set(tag, (counts.get(tag) ?? 0) + 1)
    }
  }
  const ordered = [...counts].sort((a, b) => b[1] - a[1])
  return [allTags, ...ordered.slice(0, 6).map(([tag]) => tag)]
}
// Match translated categories in either language without changing saved filters.
function searchCategories(model: Model) {
  const kind = category(model)
  return [kind, englishTerm(kind)]
}

export function filterModels(
  scope: Model[],
  { query, tag, format, sort }: CatalogFilter,
  compareNames = collator(),
) {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
  const matches = scope.filter((model) => {
    if (tag !== allTags && !model.tags.includes(tag)) return false
    if (format !== allFormats && !assetFiles(model).some((file) => file.format.toUpperCase() === format))
      return false
    if (!words.length) return true
    const text = [
      model.name,
      model.project,
      model.classification,
      ...searchCategories(model),
      ...model.tags,
      ...assetFiles(model).flatMap((file) => [
        file.name,
        file.relative,
        file.path,
        file.format,
        ...file.tags,
      ]),
    ]
      .join(' ')
      .toLowerCase()
    return words.every((word) => text.includes(word))
  })
  switch (sort) {
    case 1:
      return matches.sort((a, b) => b.mtime - a.mtime)
    case 2:
      return matches.sort((a, b) => compareNames.compare(a.name, b.name))
    case 3:
      return matches.sort((a, b) => b.bytes - a.bytes)
    case 4:
      return matches.sort((a, b) => a.format.localeCompare(b.format))
    default:
      return matches
  }
}
