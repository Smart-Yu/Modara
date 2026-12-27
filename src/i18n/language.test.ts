import workspace from './en/workspace'
import assets from './en/assets'
import projects from './en/projects'
import { phrases } from './phrases'
import { roles } from '../catalog/assets'
import { statuses } from '../projects/projects'
import { changeLabels } from '../history/logic'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { category, kindsFor } from '../catalog/categories'
import { allFormats, allTags, categoryTabs, filterModels } from '../catalog/query'
import type { Model } from '../catalog/types'
import { modeName, workflows } from '../catalog/workflows'
import { usageLabel, textureTitle, textureSearchText } from '../catalog/textureLinks'
import {
  heading,
  changeLanguage,
  restoreLanguage,
  language,
  subscribe,
  tr,
  term,
  amount,
  phrase,
} from './index'

const chinese = 'zh-CN'
const native = async () => {}
afterEach(async () => {
  vi.unstubAllGlobals()
  await changeLanguage(chinese, native)
})

describe('interface language', () => {
  it('starts in Chinese, remembers an explicit choice, and ignores invalid values', async () => {
    const storage = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      setItem: (k: string, v: string) => storage.set(k, v),
      getItem: (k: string) => storage.get(k),
    })
    const sync = vi.fn(native)
    await restoreLanguage(sync)
    expect(language()).toBe(chinese)
    expect(tr('新建项目')).toBe('新建项目')
    await changeLanguage('en', sync)
    expect([...storage.values()]).toEqual(['en'])
    expect(tr('新建项目')).toBe('New project')
    expect(modeName('general')).toBe('General 3D')
    expect(sync).toHaveBeenLastCalledWith('en')
    await restoreLanguage(sync)
    expect(language()).toBe('en')
    storage.set([...storage.keys()][0], 'unknown')
    await restoreLanguage(sync)
    expect(language()).toBe(chinese)
    expect(modeName('general')).toBe('通用三维')
  })
  it('keeps the session usable without storage and only switches after the native layer accepts', async () => {
    const error = () => {
      throw new Error('storage disabled')
    }
    vi.stubGlobal('localStorage', { getItem: error, setItem: error })
    await restoreLanguage(native)
    const refresh = vi.fn()
    const off = subscribe(refresh)
    try {
      await expect(changeLanguage('en', async () => error())).rejects.toThrow()
      expect(language()).toBe(chinese)
      expect(refresh).not.toHaveBeenCalled()
      await changeLanguage('en', native)
      expect(language()).toBe('en')
      expect(refresh).toHaveBeenCalledOnce()
    } finally {
      off()
    }
  })
  it('uses English plurals and preserves user input containing braces and replacement tokens', async () => {
    expect(amount(2, 'asset')).toBe('2 项资产')
    await changeLanguage('en', native)
    expect(amount(0, 'asset')).toBe('0 assets')
    expect(amount(1, 'file')).toBe('1 file')
    expect(amount(3, 'file')).toBe('3 files')
    expect(phrase('openProject', { name: '角色 · $& {name}' })).toBe('Open project 角色 · $& {name}')
    expect(term('constructor')).toBe('constructor')
    expect(term('custom role')).toBe('custom role')
  })
  it('keeps file roles, category ids, filenames and tags independent of interface language', async () => {
    const model = {
      classification: '角色',
      tags: ['场景'],
      name: '角色',
      workflow: 'game',
      project: '测试',
      path: 'C:/测试/模型.glb',
      relative: '模型.glb',
      format: 'glb',
    } as Model
    const before = JSON.stringify(model)
    const labels = kindsFor('game')
    const filter = { query: '角色', tag: '场景', format: allFormats, sort: 0 }
    await changeLanguage('en', native)
    expect(category(model)).toBe('角色')
    expect(term(category(model))).toBe('Characters')
    expect(kindsFor('game')).toEqual(labels)
    expect(categoryTabs([model])).toEqual([allTags, '场景'])
    expect(filterModels([model], filter)).toEqual([model])
    expect(filterModels([model], { ...filter, query: 'characters' })).toEqual([model])
    expect(JSON.stringify(model)).toBe(before)
    await changeLanguage(chinese, native)
    expect(filterModels([model], { ...filter, query: 'characters' })).toEqual([model])
    expect(term(category(model))).toBe('角色')
  })
  it('translates known texture hints and generated names only', async () => {
    const map = {
      path: '',
      name: '内嵌贴图 2 · 基础色',
      usage: '基础色',
      embedded: true,
      evidence: 'material' as const,
      missing: false,
    }
    expect(textureTitle(map)).toBe(map.name)
    const generated = { ...map, generatedNameNumber: 2 }
    const searchable = textureSearchText(generated)
    expect(searchable).toContain('Embedded texture 2 · Base color')
    expect(searchable).toContain('内嵌贴图 2 · 基础色')
    await changeLanguage('en', native)
    expect(usageLabel(map)).toBe('Base color')
    expect(textureSearchText(generated)).toBe(searchable)
    expect(textureTitle(map)).toBe(map.name)
    expect(textureTitle({ ...map, generatedNameNumber: 2 })).toBe('Embedded texture 2 · Base color')
    expect(usageLabel({ ...map, usage: '自发光' })).toBe('Emission')
    expect(usageLabel({ ...map, usage: 'MetallicDetail_001' })).toBe('MetallicDetail_001')
  })
})

describe('translation catalog', () => {
  it('covers built-in modes, classifications, roles and statuses and separates context-specific terms', async () => {
    await changeLanguage('en', native)
    for (const value of [
      ...Object.values(roles),
      ...Object.values(statuses),
      ...Object.values(changeLabels),
      ...Object.values(workflows).flatMap((x) => [x.name, x.hint]),
      ...kindsFor('general'),
      ...kindsFor('character'),
      ...kindsFor('game'),
      ...kindsFor('architecture'),
    ]) {
      expect(term(value)).not.toMatch(/[\u3400-\u9fff]/u)
    }
    expect(term('骨骼')).toBe('Rig')
    expect(heading('骨骼')).toBe('Bones')
    expect(heading('贴图')).toBe('Textures')
    await changeLanguage('zh-CN', native)
    expect(heading('骨骼')).toBe('骨骼')
  })
  it('keeps all placeholders, has no duplicate keys and uses only English in translations', () => {
    const keys = new Set<string>()
    for (const dictionary of [workspace, assets, projects]) {
      for (const [key, value] of Object.entries(dictionary)) {
        expect(keys.has(key), key).toBe(false)
        expect(value.trim().length, key).toBeGreaterThan(0)
        expect(value, key).not.toMatch(/[\u3400-\u9fff]/u)
        keys.add(key)
      }
    }
    const tokens = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort()
    for (const [key, [zh, en]] of Object.entries(phrases)) {
      expect(tokens(zh), key).toEqual(tokens(en))
      expect(en, key).not.toMatch(/[\u3400-\u9fff]/u)
    }
  })
})
