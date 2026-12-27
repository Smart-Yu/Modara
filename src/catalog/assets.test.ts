import { describe, it, expect } from 'vitest'
import type { Model, Catalog } from './types'
import { inFolder, treeFor } from '../projects/projects'
import { filterModels, collections } from './query'
import * as assets from './assets'
function file(id: number, relative: string): Model {
  return {
    id,
    path: 'D:/Art/' + relative,
    relative,
    format: relative.split('.').pop()!,
    name: relative.split('/').pop()!,
    project: 'P',
    projectId: 1,
    tags: [],
    bytes: 20,
    mtime: 100,
    thumbnail: false,
    missing: false,
    offline: false,
    demo: false,
    favorite: false,
    manual: false,
    viewed: 0,
  }
}
const inputs = [
  file(9, '角色/SK_Atlas.glb'),
  file(10, 'DCC/Hero_Source.blend'),
  file(11, 'DCC/Body_High.fbx'),
  { ...file(12, 'Images/BC.png'), auxiliary: true },
  file(13, '场景/Tree.fbx'),
]
const group = {
  id: 1,
  name: '骑士',
  projectId: 1,
  generation: 1,
  tags: ['角色'],
  favorite: true,
  viewed: 12,
  previewId: 9,
  members: [
    { fileId: 10, role: 'source' },
    { fileId: 11, role: 'high' },
    { fileId: 12, role: 'texture' },
    { fileId: 9, role: 'export' },
  ],
} as const
function catalog(models: Model[] = inputs): Catalog {
  return {
    projects: [],
    models,
    skipped: 0,
    groups: [{ ...group, tags: [...group.tags], members: [...group.members] }],
  }
}
describe('project asset records', () => {
  it('can locate any member when searching and collapse files under one stable identity', () => {
    const data = assets.assetCatalog(catalog())
    expect(data.models).toHaveLength(2)
    const first = data.models[0]
    expect(first).toMatchObject({ id: -1, name: '骑士', format: 'glb', bytes: 80 })
    expect(assets.previewFile(first).id).toBe(9)
    expect(assets.assetFiles(first)).toHaveLength(4)
    for (const query of ['Hero_Source.blend', '骑士 atlas 角色', '骑士 bc.PnG', 'Body_High', 'BC.png']) {
      expect(filterModels(data.models, { tag: '全部', query, sort: 0, format: '全部格式' })).toEqual([
        first,
      ])
    }
    expect(filterModels(data.models, { tag: '全部', query: '', sort: 0, format: 'PNG' })).toEqual([
      first,
    ])
    expect(inFolder(first, 'D:/Art/DCC')).toBe(true)
    const tree = treeFor('D:/Art', false, data.models)
    expect(tree.count).toBe(2)
    expect(tree.children.get('DCC')?.count).toBe(1)
    expect(tree.children.get('Images')?.count).toBe(1)
  })
  it('keeps originals after split and exposes a missing texture without disabling preview', () => {
    const data = catalog(inputs.map((m) => ({ ...m, missing: m.id === 12 })))
    const [first] = assets.assetCatalog(data).models
    expect(collections([first])[3]).toEqual([first])
    expect(first.missing).toBe(false)
    expect(assets.assetCatalog({ ...data, groups: [] }).models.map((m) => m.id)).toEqual([9, 10, 11, 13])
    expect(data.models).toHaveLength(5)
    expect(data.models[0].asset).toBeUndefined()
  })
  it('suggests roles and chooses the renderable export over the DCC source', () => {
    expect(inputs.slice(0, 4).map(assets.suggestRole)).toEqual(['export', 'source', 'high', 'texture'])
    expect(assets.suggestRole(file(6, '角色/Knight_Low.obj'))).toBe('low')
    expect(assets.bestPreview([inputs[1], inputs[3], inputs[0]])?.id).toBe(9)
    expect(assets.bestPreview([inputs[3]])).toBeUndefined()
  })
  it('counts a texture used by two assets once at project level', () => {
    const raw = catalog()
    raw.groups!.push({
      ...raw.groups![0],
      id: 2,
      name: '古树',
      previewId: 13,
      members: [
        { fileId: 13, role: 'export' },
        { fileId: 12, role: 'texture' },
      ],
    })
    const data = assets.assetCatalog(raw)
    expect(data.models.map((m) => m.id)).toEqual([-1, -2])
    expect(assets.fileSummary(data.models)).toEqual({ files: 5, bytes: 100 })
    expect(assets.missingFiles(data.models[0])).toEqual([])
  })
  it('finds loose support files in just the current project, without counting shared maps', () => {
    const material = { ...file(14, 'Materials/Metal.spp'), auxiliary: true }
    const raw = catalog([...inputs, material, { ...material, id: 22, projectId: 3 }])
    expect([...assets.looseFileIds(raw, 1)]).toEqual([14])
    expect([...assets.looseFileIds({ ...raw, groups: [] }, 1)]).toEqual([12, 14])
    expect([...assets.looseFileIds(raw, 3)]).toEqual([22])
  })
  it('resets a file preview after membership or primary changes, but keeps it during metadata edits', () => {
    const raw = catalog()
    const current = () => assets.workspaceKey(assets.assetCatalog(raw).models[0])
    const key = current()
    raw.groups![0].name = '前卫'
    raw.groups![0].name = '新名称'
    raw.groups![0].generation++
    expect(current()).toEqual(key)
    raw.groups![0].members.splice(1, 1)
    const removed = current()
    expect(removed).not.toEqual(key)
    raw.groups![0].previewId = 10
    expect(current()).not.toEqual(removed)
  })
})
