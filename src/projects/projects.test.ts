import { expect, it, describe } from 'vitest'
import {
  featureArt,
  folderChoices,
  folderNameError,
  belongs,
  manualFolder,
  inFolder,
  treeFor,
  affectedModels,
  projectCards,
} from './projects'
import type { Project, Model } from '../catalog/types'
const root = 'D:/资料/工程'
const p: Project = {
  id: 1,
  name: '海岸酒店',
  description: '样板间',
  status: 'review',
  archived: false,
  root,
  openedAt: 8,
  demo: false,
  offline: false,
  folders: [
    { path: root, offline: false },
    { path: root + '/家具', offline: false },
  ],
}
const chair: Model = {
  id: 1,
  name: 'chair',
  relative: '家具/chair.glb',
  path: root + '/家具/chair.glb',
  projectId: 1,
  project: p.name,
  manual: false,
  missing: false,
  offline: false,
  tags: [],
  format: 'glb',
  mtime: 8,
  bytes: 200,
  thumbnail: false,
  viewed: 0,
  demo: false,
  favorite: false,
}
const files = [
  chair,
  { ...chair, id: 2, path: root + '/灯具/台灯.glb', missing: true },
  { ...chair, id: 3, manual: true, path: 'E:/单独.glb' },
]
describe('project home and local folders', () => {
  it('searches across the project name, description and all connected paths', () => {
    const items = projectCards([p], files, '酒店 家具 样板', 'review', 0)
    expect(items).toHaveLength(1)
    expect(items[0].bytes).toBe(600)
    expect(projectCards([p], files, '', 'done', 0)).toHaveLength(0)
  })
  it('keeps archived projects separate and sorts on open time, not model dates', () => {
    const projects = [p, { ...p, id: 2, openedAt: 9 }, { ...p, id: 3, openedAt: 12, archived: true }]
    expect(projectCards(projects, files, '', 'all', 0).map((i) => i.p.id)).toEqual([2, 1])
    expect(projectCards(projects, files, '', 'archive', 0).map((i) => i.p.id)).toEqual([3])
    expect(projectCards(projects, files, '', 'all', 2)[0].p.id).toBe(1)
    expect(projects[0].id).toBe(1)
  })
  it('uses path components and handles Windows, UNC and POSIX roots', () => {
    expect(belongs('d:\\资料\\工程\\test.glb', root + '/')).toBe(true)
    expect(belongs(root + '2/other.glb', root)).toBe(false)
    expect(belongs('//disk/mount/A.glb', '//Disk/Mount')).toBe(true)
    expect(belongs('/models/a.glb', '/Models')).toBe(false)
    expect(belongs('/models/a.glb', '/')).toBe(true)
  })
  it('counts descendants and missing items and isolates manual references', () => {
    const tree = treeFor(root, false, files)
    expect([tree.count, tree.missing]).toEqual([2, 1])
    expect(tree.children.get('灯具')?.missing).toBe(1)
    expect(files.filter((m) => inFolder(m, manualFolder)).map((m) => m.id)).toEqual([3])
    expect(files.filter((m) => inFolder(m, root + '/家具'))).toEqual([chair])
  })
  it('counts only references that would lose their last folder', () => {
    expect(affectedModels(p, files, root).map((m) => m.id)).toEqual([2])
    expect(affectedModels(p, files, root + '/家具')).toEqual([])
  })
})

it('chooses available project art using the contents even if every display name changes', () => {
  const cover = { ...chair, thumbnail: true }
  const files = [
    { ...cover, id: 7, missing: true },
    { ...cover, id: 3, name: 'a' },
    { ...cover, id: 14, name: 'b' },
    { ...cover, id: 12, name: 'c', favorite: true },
  ]
  expect(featureArt(files).map((m) => m.id)).toEqual([3, 12, 14])
  expect(featureArt(files.map((m) => ({ ...m, name: '未命名' }))).map((m) => m.id)).toEqual([3, 12, 14])
  expect(featureArt([chair])).toHaveLength(0)
})

it('keeps new empty directories in the tree and merges their first indexed model', () => {
  const tree = treeFor(root, false, [chair], ['家具', '家具/备选', '地面', '地面/未分类'])
  expect(tree.count).toBe(1)
  expect(tree.children.get('家具')?.count).toBe(1)
  expect(tree.children.get('家具')?.children.get('备选')?.count).toBe(0)
  expect(tree.children.get('地面')?.children.get('未分类')?.path).toBe(root + '/地面/未分类')
  expect(
    treeFor('D:\\资料', false, [], ['空/子目录']).children.get('空')?.children.get('子目录')?.path,
  ).toBe('D:\\资料\\空\\子目录')
})

it('does not redirect creation from an offline directory to a different project root', () => {
  const folders = [...p.folders, { path: root + '/离线', offline: true }]
  expect(folderChoices(folders, root + '/离线').parent).toBe('')
  expect(folderChoices(folders, root + '/离线/模型').parent).toBe('')
  expect(folderChoices(folders, root + '/家具/椅子').parent).toBe(root + '/家具/椅子')
  expect(folderChoices(folders, '').parent).toBe(root)
  expect(folderChoices(folders, 'D:/别处').parent).toBe('')
})
it('uses the same portable folder limits as the desktop', () => {
  expect(folderNameError('树'.repeat(86))).toBeTruthy()
  expect(folderNameError('树'.repeat(85))).toBe('')
  for (const name of [
    'con.txt',
    'nul .txt',
    'a?',
    'com¹',
    '.git',
    'a/b',
    'a\\b',
    '截图.',
    'node_modules',
    'a'.repeat(101),
  ])
    expect(folderNameError(name)).toBeTruthy()
})
