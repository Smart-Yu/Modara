import { describe, it, expect } from 'vitest'
import { categoryTabs, collections, filterModels, allFormats, allTags } from './query'
import type { Model } from './types'

const base: Model = {
  id: 1,
  projectId: 5,
  project: '产品设计',
  name: 'Camera 10',
  path: 'D:/cyan/10.glb',
  relative: '10.glb',
  format: 'glb',
  bytes: 200,
  mtime: 2,
  favorite: true,
  missing: false,
  manual: false,
  offline: false,
  tags: ['相机', '复古'],
  demo: false,
  thumbnail: true,
  viewed: 35,
}
const sample = [
  base,
  {
    ...base,
    id: 2,
    name: 'Camera 2',
    path: 'D:/2.obj',
    relative: '2.obj',
    format: 'obj',
    tags: ['配件', '相机'],
    missing: true,
    viewed: 100,
    bytes: 300,
    mtime: 1,
  },
  {
    ...base,
    id: 3,
    name: 'Camera 3',
    path: 'D:/3.glb',
    relative: '3.glb',
    tags: [],
    favorite: false,
    viewed: 0,
    mtime: 3,
    bytes: 100,
  },
]
const ids = (models: Model[]) => models.map((m) => m.id)
const filter = { tag: allTags, format: allFormats, query: '', sort: 0 }

describe('catalog', () => {
  it('keeps recent, favorites and missing files independent', () => {
    expect(collections(sample).map(ids)).toEqual([[1, 2, 3], [2, 1], [1, 2], [2]])
  })
  it('matches all words across fields, regardless of spacing or case', () => {
    expect(ids(filterModels(sample, { ...filter, query: '  CAMERA   产品 CYAN  复古 ' }))).toEqual([1])
    expect(filterModels(sample, { ...filter, query: 'cyan  配件' })).toEqual([])
  })
  it('combines a secondary tag with a format filter', () => {
    expect(ids(filterModels(sample, { ...filter, tag: '相机', format: 'OBJ' }))).toEqual([2])
  })
  it('limits tabs to six ranked primary tags plus the all tab', () => {
    expect(categoryTabs(sample)).toEqual(['全部', '相机', '配件'])
    const many = Array.from({ length: 8 }, (_, i) => ({ ...base, tags: ['tag' + i, 'tag7'] }))
    expect(categoryTabs(many)).toEqual(['全部', 'tag7', 'tag0', 'tag1', 'tag2', 'tag3', 'tag4'])
    expect(categoryTabs([{ ...base, tags: ['全部'] }])).toEqual(['全部'])
  })
  it('sorts naturally without changing the source order', () => {
    const sorted = (sort: number) => ids(filterModels(sample, { ...filter, sort }))
    expect(sorted(1)).toEqual([3, 1, 2])
    expect(sorted(2)).toEqual([2, 3, 1])
    expect(sorted(3)).toEqual([2, 1, 3])
    expect(sorted(4)).toEqual([1, 3, 2])
    expect(ids(sample)).toEqual([1, 2, 3])
  })
})
