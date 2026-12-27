import { expect, it } from 'vitest'
import type { Model } from '../catalog/types'
import type { Version, VersionFile } from './types'
import { diffFiles, pickFile, filterLibrary, versionMembers, savedResults, decodeViews } from './logic'
import { allFormats, allTags } from '../catalog/query'

const glb = {
  id: 1,
  relative: 'actor.glb',
  preview: true,
  modelId: 21,
  digest: 'abc',
  format: 'glb',
  role: 'export',
  bytes: 4,
} as VersionFile
const jpg = {
  ...glb,
  id: 2,
  modelId: 22,
  relative: 'maps/red.jpg',
  preview: false,
  format: 'jpg',
  role: 'texture',
} as VersionFile
const version = {
  id: 5,
  entity: -2,
  workflow: 'character',
  name: '演员',
  tags: ['外套'],
  files: [jpg, glb],
  project: '冬季',
} as Version
it('compares contents, relative paths and roles independently of file order and mtime', () => {
  const old = [glb, jpg]
  expect(diffFiles(old, [{ ...jpg, mtime: 123 }, glb])).toEqual([])
  expect(
    diffFiles(old, [
      { ...jpg, digest: 'xyz' },
      { ...glb, role: 'low' },
    ])
      .map((x) => x.kind)
      .sort(),
  ).toEqual(['modified', 'role'])
  expect(
    diffFiles(old, [{ ...jpg, relative: 'other.jpg' }])
      .map((x) => x.kind)
      .sort(),
  ).toEqual(['added', 'removed', 'removed'])
})
it('selects a renderable version member and preserves historical file IDs even after a relink', () => {
  expect(pickFile(version.files)?.id).toBe(glb.id)
  expect(pickFile([{ ...glb, format: 'max' }, jpg, { ...glb, id: 9, preview: false }])?.id).toBe(9)
  const model = { id: -2, name: '编辑中', missing: true } as Model
  const items = versionMembers(model, {
    ...version,
    files: [...version.files, { ...jpg, modelId: null }],
  })
  expect(items.map((x) => x.file.id)).toEqual([22, 21])
  expect(items[1].file.asset).toBeUndefined()
  expect(items[1].file.missing).toBe(false)
})
it('finds saved versions by mode and combined name, project, file and tags', () => {
  const list = [{ version, usages: [] }]
  expect(filterLibrary(list, '冬季 外套 actor', 'character')).toEqual(list)
  expect(filterLibrary(list, '演员', 'game')).toEqual([])
  expect(filterLibrary(list, '演员', 'all')).toEqual(list)
})
it('saved collections carry predicates only and re-evaluate with the working state', () => {
  const spec = {
    id: 'a',
    name: '外套搜索',
    folder: 'C:/items',
    query: '外套',
    sort: 0,
    tag: allTags,
    format: allFormats,
  }
  const [view] = decodeViews(JSON.stringify([spec, {}, null]))
  expect(view).toEqual(spec)
  expect(decodeViews('{')).toEqual([])
  const m = {
    name: '外套',
    format: 'glb',
    path: 'C:/items/c.glb',
    tags: [],
  } as unknown as Model
  expect(savedResults([m], view)).toHaveLength(1)
  expect(savedResults([{ ...m, name: '窗户' }], view)).toHaveLength(0)
  expect(savedResults([m], { ...view, format: 'FBX' })).toHaveLength(0)
})
