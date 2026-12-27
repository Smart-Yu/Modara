import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Model } from '../catalog/types'
import { api } from '../native/bridge'
import { makePoster } from './renderer'
import { ensurePoster } from './posters'

vi.mock('../native/bridge', () => ({
  api: { storeCover: vi.fn() },
  imageUrl: (model: Model) => 'cover-' + model.id + '?v=' + model.mtime,
  modelUrl: (model: Model) => 'source-' + model.id,
}))
vi.mock('./renderer', () => ({
  models: new Set(['glb']),
  makePoster: vi.fn(async () => new Blob([new Uint8Array([1, 2, 3])])),
}))

const model: Model = {
  id: 5,
  projectId: 1,
  project: 'Test',
  name: 'Lamp',
  path: '/lamp.glb',
  relative: 'lamp.glb',
  format: 'glb',
  bytes: 100,
  mtime: 3,
  favorite: false,
  missing: false,
  manual: false,
  offline: false,
  tags: [],
  demo: false,
  thumbnail: false,
  viewed: 0,
}

describe('thumbnail queue', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })
  it('shares pending work across a rescan and uses the new card visibility', async () => {
    const initial = ensurePoster(model, () => false)
    const replaced = ensurePoster({ ...model }, () => true)
    expect(initial).toBe(replaced)
    expect(await replaced).toBe(true)
    expect(makePoster).toHaveBeenCalledTimes(1)
    expect(api.storeCover).toHaveBeenCalledWith(model, new Uint8Array([1, 2, 3]))
  })
  it('skips offscreen work and retries when visible', async () => {
    expect(await ensurePoster(model, () => false)).toBe(false)
    expect(makePoster).not.toHaveBeenCalled()
    expect(await ensurePoster(model, () => true)).toBe(true)
  })
  it('recovers after a write error and processes the next model', async () => {
    vi.mocked(api.storeCover).mockRejectedValueOnce(new Error('write failed'))
    const failed = ensurePoster(model, () => true)
    const other = ensurePoster({ ...model, id: 2 }, () => true)
    expect(await Promise.all([failed, other])).toEqual([false, true])
    expect(await ensurePoster(model, () => true)).toBe(true)
  })
})
