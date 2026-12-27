import { tr, term, collator } from '../i18n'
import { assetFiles, fileSummary } from './assets'
import { useMemo, useState } from 'react'
import { collections, categoryTabs, filterModels, views, allTags, allFormats } from './query'
import { category, kindsFor } from './categories'
import { homeId, inFolder } from '../projects/projects'
import type { Catalog } from './types'

export function useCatalogView({ models, projects }: Catalog) {
  // Positive IDs point to local projects. Nonpositive IDs select fixed sidebar views.
  const [location, setLocation] = useState(homeId)
  const [folder, setFolder] = useState('')
  const [query, setQuery] = useState('')
  const [selectedTag, setTag] = useState(allTags)
  const [sort, setSort] = useState(0)
  const [selectedFormat, setFormat] = useState(allFormats)
  const project = projects.find((p) => p.id === location)
  const title =
    location === homeId ? tr('项目首页') : (project?.name ?? term(views[-location] ?? views[0]))
  const compareNames = sort === 2 ? collator() : undefined
  const subsets = useMemo(() => collections(models), [models])
  const projectModels = useMemo(
    () => (project ? models.filter((m) => m.projectId === project.id) : []),
    [project, models],
  )
  const scope = useMemo(
    () => (project ? projectModels.filter((m) => inFolder(m, folder)) : (subsets[-location] ?? models)),
    [project, subsets, location, models, projectModels, folder],
  )
  const labels = useMemo(
    () =>
      project
        ? [
            allTags,
            ...kindsFor(project.workflow).filter(
              (k) => k !== '未分类' || scope.some((m) => category(m) === k),
            ),
          ]
        : categoryTabs(scope),
    [scope, project],
  )
  const counts = useMemo(() => {
    const result: Record<string, number> = { [allTags]: scope.length }
    if (project)
      for (const m of scope) {
        const k = category(m)
        result[k] = (result[k] ?? 0) + 1
      }
    return result
  }, [project, scope])
  const formats = useMemo(
    () => [...new Set(scope.flatMap((m) => assetFiles(m).map((f) => f.format.toUpperCase())))].sort(),
    [scope],
  )
  const tag =
    (project && selectedTag === '未分类') || labels.includes(selectedTag) ? selectedTag : allTags
  const format = project || formats.includes(selectedFormat) ? selectedFormat : allFormats
  const results = useMemo(
    () =>
      filterModels(
        project && tag !== allTags ? scope.filter((m) => category(m) === tag) : scope,
        {
          query,
          tag: project ? allTags : tag,
          format,
          sort,
        },
        compareNames,
      ),
    [scope, query, sort, tag, format, project, compareNames],
  )
  const { bytes: size, files: fileCount } = useMemo(() => fileSummary(results), [results])

  function select(id: number) {
    setLocation(id)
    setFolder('')
    setQuery('')
    setFormat(allFormats)
    setTag(allTags)
    if (id === -1) setSort(0)
  }
  return {
    location,
    projectModels,
    folder,
    setFolder,
    select,
    project,
    title,
    subsets,
    formats,
    labels,
    counts,
    results,
    filtered: Boolean(query.trim() || tag !== allTags || format !== allFormats),
    size,
    fileCount,
    query,
    setQuery,
    tag,
    setTag,
    sort,
    setSort,
    format,
    setFormat,
  }
}

export type CatalogView = ReturnType<typeof useCatalogView>
