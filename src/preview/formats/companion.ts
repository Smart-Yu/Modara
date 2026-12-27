import type { Model } from '../../catalog/types'
import { pathKey } from '../../projects/projects'

export function neighbor(file: Model, peers: Model[]) {
  const base = pathKey(file.path).replace(/\.[^./]+$/, '')
  const same = peers.filter(
    (p) => p.projectId === file.projectId && p.id !== file.id && !p.offline && !p.missing && !p.asset,
  )
  const formats = ['ma', 'mb', 'max'].includes(file.format)
    ? ['fbx', 'glb', 'obj', '3ds']
    : ['glb', 'fbx', 'obj', '3ds']
  for (const ext of formats) {
    const other = same.find((p) => pathKey(p.path) === base + '.preview.' + ext)
    if (other) return other
  }
}
