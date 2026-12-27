import { tr } from '../i18n'
export const workflows = {
  general: {
    name: '通用三维',
    hint: '模型、场景、组件与参考文件',
  },
  game: {
    name: '游戏美术',
    hint: '角色、场景、道具与引擎导出',
  },
  architecture: {
    name: '建筑可视化',
    hint: '建筑外观、室内、家具、景观与构件',
  },
  character: {
    name: '人物与角色',
    hint: '整身、头部、身体、发型、服装、配饰、骨骼与动作',
  },
} as const
export type Workflow = keyof typeof workflows
export const modeName = (mode: Workflow = 'general') => tr(workflows[mode].name)
