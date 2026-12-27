import { describe, it, expect } from 'vitest'
import { category, kindsFor } from './categories'
import { modeName } from './workflows'
import { assetCatalog } from './assets'
import type { Catalog } from './types'
const original = { path: 'D:/Art/Buildings/Facade/window.fbx', tags: ['场景', '一号楼'], name: 'window' }
describe('project workflows', () => {
  it('changes the vocabulary and inferred kind per project without dropping previous tags', () => {
    expect(category({ ...original, workflow: 'game' })).toBe('场景')
    expect(category({ ...original, workflow: 'architecture' })).toBe('建筑外观')
    expect(category({ ...original, classification: '室内', workflow: 'architecture' })).toBe('室内')
    expect(category({ ...original, classification: '室内', workflow: 'game' })).toBe('场景')
    expect(original.tags).toEqual(['场景', '一号楼'])
    expect(
      category({ ...original, path: 'D:/Characters/Hair/bangs.blend', workflow: 'character' }),
    ).toBe('发型')
    expect(category({ ...original, path: 'D:/Body/Rig/avatar.fbx', workflow: 'character' })).toBe('骨骼')
    expect(kindsFor('general')).toContain('模型')
    expect(modeName('game')).toBe('游戏美术')
    expect(modeName('architecture')).toBe('建筑可视化')
  })
  it('projects workflows into ungrouped and grouped asset cards, preserving the raw index', () => {
    const data = {
      projects: [{ id: 3, workflow: 'character' }],
      models: [{ ...original, id: 1, projectId: 3 }],
      skipped: 0,
    } as unknown as Catalog
    expect(assetCatalog(data).models[0].workflow).toBe('character')
    expect(data.models[0].workflow).toBeUndefined()
  })
})
