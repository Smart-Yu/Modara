import { useMemo, useState } from 'react'
import type { Model } from './types'
import type { CatalogView } from './useCatalogView'

type Choice = { ids: Set<number>; anchor: number }
type Keys = Pick<React.MouseEvent, 'ctrlKey' | 'metaKey' | 'shiftKey'>

// Resolve ranges against the current sort order. Store IDs, never stale model snapshots.
export function nextChoice(
  previous: Choice | null,
  results: Pick<Model, 'id'>[],
  id: number,
  { ctrlKey, metaKey, shiftKey }: Keys,
): Choice | null {
  const additive = ctrlKey || metaKey
  const ids = new Set(additive ? previous?.ids : [])
  if (shiftKey && previous) {
    const start = results.findIndex((m) => m.id === previous.anchor)
    const end = results.findIndex((m) => m.id === id)
    if (start >= 0 && end >= 0) {
      for (let i = Math.min(start, end); i <= Math.max(start, end); i++) ids.add(results[i].id)
      return { ids, anchor: previous.anchor }
    }
  }
  if (ids.delete(id)) return ids.size ? { ids, anchor: [...ids][ids.size - 1] } : null
  ids.add(id)
  return { ids, anchor: id }
}

export function useSelection(view: CatalogView) {
  const { location, folder, query, tag, format, results } = view
  const scope = JSON.stringify([location, folder, query, tag, format])
  const [saved, setSaved] = useState<(Choice & { scope: string }) | null>(null)
  // Reset on scope changes only. Refreshing data, changing layout or skin keeps the selection.
  if (saved && saved.scope !== scope) setSaved(null)
  const selected = useMemo(
    () => (saved?.scope === scope ? results.filter((m) => saved.ids.has(m.id)) : []),
    [results, saved, scope],
  )
  function select(model: Model, event: React.MouseEvent) {
    const choice = nextChoice(saved, results, model.id, event)
    setSaved(choice && { ...choice, scope })
  }
  return { selected, select, clear: () => setSaved(null) }
}
