import { describe, it, expect } from 'vitest'
import type { Model } from './types'
import type { Texture } from '../native/bridge'
import { textureLinks, usageLabel, linkOrigin } from './textureLinks'
const file = {
  id: 9,
  name: 'Oak_N',
  format: 'png',
  path: 'C:/models/Oak_N.png',
  usageHint: '法线',
  missing: false,
  offline: false,
} as Model
const asset = { id: -1, asset: { members: [{ role: 'texture', file }] } } as Model
const slot: Texture = {
  name: 'Oak_N.png',
  path: 'c:\\models\\Oak_N.png',
  usage: '基础色',
  evidence: 'material',
  missing: false,
  embedded: false,
}
describe('贴图用途证据', () => {
  it('保留材质的用途且同一路径只显示一次，同时显示模型内部的贴图', () => {
    const links = textureLinks(asset, [{ ...slot, embedded: true, path: '', name: '其它' }, slot])
    expect(links).toHaveLength(2)
    expect(links.find((l) => l.file)?.texture.usage).toBe('基础色')
    expect(links.find((l) => l.file)?.texture.evidence).toBe('material')
    expect(links.find((l) => l.texture.embedded)?.index).toBe(0)
  })
  it('仅从命名得知的用途明确标为推测，无线索的文件不冒充已识别', () => {
    const [item] = textureLinks(asset, [])
    expect(usageLabel(item.texture)).toBe('法线 · 名称推测')
    const unknown = { ...file, usageHint: undefined, name: 'abnormal', path: 'C:/models/abnormal.png' }
    expect(
      usageLabel(
        textureLinks(
          { ...asset, asset: { ...asset.asset!, members: [{ role: 'texture', file: unknown }] } },
          [],
        )[0].texture,
      ),
    ).toBe('用途未标注')
  })
  it('用途线索和关联依据分开，只有文件名相似时显示候选', () => {
    const nearby = { ...slot, candidate: true, evidence: 'name' as const }
    expect(linkOrigin(textureLinks({ id: 1 } as Model, [nearby])[0])).toBe('附近候选')
    expect(linkOrigin(textureLinks(asset, [nearby])[0])).toBe('手动关联')
    expect(linkOrigin(textureLinks(asset, [slot])[0])).toBe('文件引用')
    expect(linkOrigin(textureLinks(asset, [{ ...slot, embedded: true }])[0])).toBe('内嵌贴图')
  })
  it('不同路径下的同名图不能串用模型材质', () => {
    const links = textureLinks(asset, [{ ...slot, path: 'C:/另一个/Oak_N.png' }])
    expect(links).toHaveLength(2)
    expect(links.find((l) => l.file)?.texture.evidence).toBe('name')
  })
})
