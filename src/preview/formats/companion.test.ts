import { expect, it } from 'vitest'
import type { Model } from '../../catalog/types'
import { neighbor } from './companion'
const file = (id: number, path: string) =>
  ({ id, path, projectId: 3, format: path.split('.').pop() }) as Model
it('only links a matching adjacent preview from the same project', () => {
  const original = file(1, 'C:/Art/模型 1.mb')
  const glb = file(2, 'C:/Art/模型 1.preview.glb')
  const fbx = file(3, 'C:/Art/模型 1.preview.fbx')
  expect(
    neighbor(original, [
      file(4, 'C:/Other/模型 1.preview.glb'),
      { ...fbx, missing: true },
      { ...glb, projectId: 2 },
    ]),
  ).toBeUndefined()
  expect(neighbor(original, [file(5, 'C:/Art/模型 1.fbx'), fbx, glb])?.id).toBe(3)
  expect(neighbor(original, [fbx, { ...glb, offline: true }])?.id).toBe(3)
})

it('prefers the export produced by each DCC connector and falls back if it is missing', () => {
  const glb = file(7, '/work/Model.preview.glb')
  const fbx = file(8, '/work/Model.preview.fbx')
  for (const ext of ['max', 'ma', 'mb', 'blend']) {
    const project = file(1, '/work/Model.' + ext)
    expect(neighbor(project, [glb, fbx])).toBe(ext === 'blend' ? glb : fbx)
    expect(neighbor(project, [glb, { ...fbx, offline: true }])).toBe(glb)
  }
})
