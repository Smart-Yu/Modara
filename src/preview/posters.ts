import { withTextures } from './sidecars'
import type { Model } from '../catalog/types'
import { api, imageUrl, modelUrl, studioUrl } from '../native/bridge'
import { models, makePoster } from './renderer'

export const studioFormat = (format: string) => ['blend', 'max', 'ma', 'mb'].includes(format)
export const canPreview = (m: Model) => models.has(m.format) || studioFormat(m.format)
async function poster(m: Model) {
  if (studioFormat(m.format)) {
    if (m.format === 'ma') {
      const direct = await makePoster(modelUrl(m), m.format)
      if (direct) return direct
    }
    const info = await api.studioInfo(m.id)
    if (info.cached) return makePoster(studioUrl(m, 'preview'), 'glb')
    return info.source ? makePoster(studioUrl(m, 'thumb'), 'png') : null
  }
  return withTextures(m.id, m.format, (resources) => makePoster(modelUrl(m), m.format, resources))
}
export const maxPosterBytes = 150 * 1024 * 1024

// Only visible items request a thumbnail. Serialize WebGL work to limit memory use.
type Job = { result: Promise<boolean>; visible: () => boolean }
const jobs = new Map<string, Job>()
let tail = Promise.resolve()
export function ensurePoster(m: Model, visible: () => boolean) {
  const key = imageUrl(m)
  const known = jobs.get(key)
  if (known) {
    // A rescan can replace a card while its thumbnail is still in the queue.
    known.visible = visible
    return known.result
  }
  const result = tail
    .then(async () => {
      if (!jobs.get(key)?.visible()) return false
      const image = await poster(m)
      if (!image) return false
      const bytes = new Uint8Array(await image.arrayBuffer())
      await api.storeCover(m, bytes)
      return true
    })
    .catch(() => false)
    .finally(() => {
      jobs.delete(key)
    })
  jobs.set(key, { result, visible })
  tail = result.then(() => new Promise<void>((resolve) => setTimeout(resolve, 60)))
  return result
}
