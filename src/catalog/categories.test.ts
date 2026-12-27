import { describe, it, expect } from 'vitest'
import { category } from './categories'

describe('game art categories', () => {
  const detect = (path: string, tags: string[] = []) =>
    category({ path, tags, name: 'sample', workflow: 'game' })
  it('recognizes Chinese and English game art directories, nearest first', () => {
    expect(detect('C:\\Production\\Characters\\Warrior\\body.glb')).toBe('角色')
    expect(detect('/game/Environment/Ruins/pillar.fbx')).toBe('场景')
    expect(detect('/Content/角色/Weapons/Sword.fbx')).toBe('道具')
    expect(detect('/Asset/Unknown/SM_tree.glb')).toBe('未分类')
    expect(detect('/SourceArt/SK_Knight.glb')).toBe('角色')
  })
  it('changes category without discarding other tags and can return to automatic classification', () => {
    const file = {
      path: '/角色/a.glb',
      tags: ['角色', '蓝色', '史诗'],
      name: 'sample',
      workflow: 'game' as const,
    }
    expect(category({ ...file, classification: '道具' })).toBe('道具')
    expect(category({ ...file, classification: null })).toBe('角色')
    expect(file.tags).toEqual(['角色', '蓝色', '史诗'])
  })
})
