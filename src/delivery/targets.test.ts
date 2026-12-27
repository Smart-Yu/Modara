import { describe, it, expect } from 'vitest'
import { candidates } from './targets'
import type { Member, Model } from '../catalog/types'
const model = (id: number, format: string, role: Member['role'] = 'export', missing = false) => ({
  file: { format, id, missing } as Model,
  role,
})
const files = [
  model(1, 'blend', 'source'),
  model(2, 'glb'),
  model(3, 'fbx', 'high'),
  model(4, 'fbx', 'export'),
  model(5, 'fbx', 'export', true),
  model(6, 'png', 'texture'),
]
describe('export format by delivery target', () => {
  it('prioritizes live, compatible export files and keeps the other models selectable', () => {
    expect(candidates(files, 'unity').map((m) => m.id)).toEqual([4, 3])
    expect(candidates(files, 'unreal').map((m) => m.id)).toEqual([4, 3])
    expect(candidates(files, 'godot').map((m) => m.id)).toEqual([2, 4, 3])
    expect(candidates(files, 'custom').map((m) => m.id)).toEqual([2, 4, 3])
  })
  it('does not offer images or a DCC project as a delivery model', () => {
    expect(candidates([files[0], files[5]], 'custom')).toEqual([])
  })
})
