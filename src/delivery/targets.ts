import type { Member } from '../catalog/types'
export const targets = {
  unity: {
    label: 'Unity',
    formats: ['fbx'],
    hint: '将校验后的文件导入 Unity 项目的 Assets / Modara 新目录。',
  },
  unreal: {
    label: 'Unreal Engine',
    formats: ['fbx'],
    hint: '在 UE 编辑器中运行包内的 import_project.py，按清单导入 FBX。',
  },
  godot: {
    label: 'Godot',
    formats: ['glb', 'fbx'],
    hint: '将文件放进 Godot 项目的 Modara 新目录，交给编辑器导入。',
  },
  custom: {
    label: '自研引擎',
    formats: ['glb', 'fbx'],
    hint: '读取 manifest.json 的 entry 字段，按相对路径加载模型及贴图。',
  },
}
export type Target = keyof typeof targets
export function candidates(members: Member[], target: Target) {
  const { formats } = targets[target]
  const rank = (m: Member) => formats.indexOf(m.file.format) * 2 + Number(m.role !== 'export')
  return members
    .filter(
      (m) =>
        !m.file.offline &&
        !m.file.missing &&
        formats.includes(m.file.format) &&
        !['texture', 'material', 'reference'].includes(m.role),
    )
    .sort((a, b) => rank(a) - rank(b))
    .map((m) => m.file)
}
export type DeliveryRequest = { assetId: number; modelId: number; target: Target; versionId?: number }
export type DeliveryPlan = {
  libraryId: string
  versionId?: number
  versionNumber?: number
  entry: string
  files: { role: string; path: string; bytes: number }[]
}
export type Receipt = { path: string; count: number; entry: string }
