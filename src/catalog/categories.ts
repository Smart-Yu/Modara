import type { Workflow } from './workflows'
import type { Model } from './types'
type Rule = readonly [string, RegExp]
const rules = {
  game: [
    [
      '角色',
      /角色|人物|怪物|英雄|敌人|生物|^(characters?|chars?|creatures?|monsters?|heroes?|npcs?|enemies|avatars?|sk|chr|ch|hero)$/i,
    ],
    [
      '场景',
      /场景|环境|地形|建筑|植被|^(scenes?|environments?|env|levels?|landscape|foliage|terrains?|architecture|buildings?|nature|biomes?)$/i,
    ],
    [
      '道具',
      /道具|武器|物品|装备|装饰|载具|^(props?|items?|weapons?|wep|vehicles?|pickups?|equipment|gear|loot|prp)$/i,
    ],
  ],
  general: [
    ['组件', /部件|组件|零件|^(parts?|components?|assemblies)$/i],
    ['场景', /场景|环境|^(scenes?|env|environments?)$/i],
    ['参考', /参考|^(ref|references?)$/i],
    ['模型', /模型|^(mesh|meshes|models?)$/i],
  ],
  architecture: [
    ['建筑外观', /立面|外观|外墙|^(facades?|exterior|buildings?|architecture)$/i],
    ['室内', /室内|大厅|客厅|卧室|厨房|^(interiors?|rooms?|kitchen|lobby|indoor)$/i],
    ['家具', /家具|桌|椅|沙发|^(furniture|desk|table|chairs?|sofa|bed)$/i],
    ['景观', /场地|园林|景观|植被|^(landscape|garden|trees?|site|foliage)$/i],
    ['构件', /构件|门窗|楼梯|柱|梁|^(elements?|stairs?|columns?|doors?|windows?|beams?)$/i],
  ],
  character: [
    ['头部', /头部|头雕|脸部|表情|^(face|head|eyes?|teeth|expressions?)$/i],
    ['身体', /身体|躯干|肢体|^(torso|body|arms?|legs?|hand|foot|anatomy)$/i],
    ['发型', /发型|毛发|头发|^(hair|groom|brows|beard)$/i],
    ['服装', /服装|衣服|服饰|^(outfits?|garment|clothes|cloth|costumes?|dress|clothing)$/i],
    ['配饰', /配饰|饰品|武器|^(accessories|accessory|weapons?|props?)$/i],
    ['骨骼', /骨骼|绑定|^(rig|skeleton|bones?|skel)$/i],
    ['动作', /动作|动画|^(animations?|anims?|motion|mocap|poses?)$/i],
    ['整身', /完整人物|整身|角色|人物|^(characters?|avatars?|hero|sk|char)$/i],
  ],
} as const satisfies Record<Workflow, readonly Rule[]>
export type GameKind = (typeof rules)[Workflow][number][0] | '未分类'
export const kindsFor = (mode: Workflow = 'general'): GameKind[] => [
  ...rules[mode].map(([kind]) => kind),
  '未分类',
]
function infer(name: string, mode: Workflow) {
  for (const token of name.split(/[ ._-]+/)) {
    const match = rules[mode].find(([, re]) => re.test(token))
    if (match) return match[0]
  }
}
export function category(
  m: Pick<Model, 'path' | 'tags' | 'name' | 'workflow' | 'classification'>,
): GameKind {
  const mode = m.workflow ?? 'general'
  const kinds = kindsFor(mode)
  const manual = kinds.find((kind) => kind === m.classification)
  if (manual) return manual
  const explicit = m.tags.find((tag): tag is GameKind => kinds.some((k) => k === tag))
  if (explicit) return explicit
  const parts = m.path.split(/[\\/]/)
  const file = parts.pop() ?? ''
  for (const part of parts.reverse()) {
    const match = infer(part, mode)
    if (match) return match
  }
  return infer(file, mode) ?? infer(m.name, mode) ?? (mode === 'general' ? '模型' : '未分类')
}
