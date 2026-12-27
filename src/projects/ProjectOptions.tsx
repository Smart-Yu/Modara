import { tr, term, amount, phrase } from '../i18n'
import type { Workflow } from '../catalog/workflows'
import WorkflowPicker from './WorkflowPicker'
import { useState } from 'react'
import { Archive, FolderPlus, Settings2, Unplug } from 'lucide-react'
import type { Project, ProjectStatus, Model } from '../catalog/types'
import { DialogLayer } from './ProjectDialog'
import { statuses, affectedModels } from './projects'

export type Options =
  | { type: 'info' | 'archive'; project: Project }
  | { type: 'disconnect'; project: Project; path: string }
  | { type: 'folder' | 'drop' | 'files'; project?: Project }

type Props = {
  options: Options
  models: Model[]
  paths?: string[]
  projects: Project[]
  busy: boolean
  close: () => void
  save: (project: Project) => void
  disconnect: (p: Project, path: string, keep: boolean) => void
  connect: (mode: 'folder' | 'drop' | 'files', id: number | null, workflow?: Workflow) => void
}

export default function ProjectOptions({
  options,
  models,
  paths,
  projects,
  busy,
  close,
  save,
  disconnect,
  connect,
}: Props) {
  const { project, type } = options
  const importing = type === 'drop' || type === 'files' || type === 'folder'
  const [workflow, setWorkflow] = useState<Workflow | undefined>(
    importing ? undefined : project?.workflow,
  )
  const [status, setStatus] = useState<ProjectStatus>(project?.status ?? 'active')
  const [description, setDescription] = useState(project?.description ?? '')
  const [target, setTarget] = useState(project?.id ?? 0)
  const needsMode = importing && !target && !workflow
  const [keep, setKeep] = useState(true)
  const affected =
    options.type === 'disconnect' ? affectedModels(options.project, models, options.path) : []
  const Icon =
    type === 'info'
      ? Settings2
      : type === 'archive'
        ? Archive
        : type === 'disconnect'
          ? Unplug
          : FolderPlus
  function confirm() {
    if (busy || needsMode) return
    if (options.type === 'disconnect') disconnect(options.project, options.path, keep)
    else if (importing) connect(type, target || null, target ? undefined : workflow)
    else if (project && workflow)
      save({ ...project, description, workflow, status, archived: type === 'archive' })
  }
  return (
    <DialogLayer close={close}>
      <form
        className="dialog project-dialog project-options"
        role="dialog"
        aria-modal="true"
        aria-labelledby="options-name"
        onSubmit={(e) => {
          e.preventDefault()
          confirm()
        }}
      >
        <h2 id="options-name">
          <Icon size={19} />
          {
            {
              info: tr('项目设置'),
              archive: tr('归档项目'),
              files: tr('导入文件'),
              folder: tr('连接文件夹'),
              drop: tr('导入到项目'),
              disconnect: tr('断开目录'),
            }[type]
          }
        </h2>
        {type === 'info' && (
          <>
            <p>{project?.name}</p>
            <WorkflowPicker mode={workflow} change={setWorkflow} />
            <label htmlFor="life">{tr('项目状态')}</label>
            <select
              id="life"
              value={status}
              onChange={(e) => setStatus(e.target.value as ProjectStatus)}
            >
              {Object.entries(statuses).map(([k, v]) => (
                <option key={k} value={k}>
                  {term(v)}
                </option>
              ))}
            </select>
            <label htmlFor="notes">{tr('项目说明')}</label>
            <textarea
              id="notes"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              maxLength={2000}
              rows={4}
              placeholder={tr('记录用途、进度或交付要求')}
            />
          </>
        )}
        {type === 'archive' && <p>{phrase('archive', { name: project?.name ?? '' })}</p>}
        {importing && (
          <>
            {paths?.length ? (
              <p className="launch-files" title={paths.join('\n')}>
                {phrase('received', { items: amount(paths.length, 'item'), path: paths[0] })}
                {paths.length > 1 ? ' …' : ''}
              </p>
            ) : null}
            <label htmlFor="dest">{tr('目标项目')}</label>
            <select id="dest" value={target} onChange={(e) => setTarget(Number(e.target.value))}>
              <option value={0}>
                {type === 'folder'
                  ? tr('按目录创建或打开项目')
                  : type === 'files'
                    ? tr('单独导入')
                    : tr('按目录归入项目，散文件归入「单独导入」')}
              </option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.demo ? tr('示例 ·') + ' ' : ''}
                  {p.name}
                  {projects.some((other) => other.id !== p.id && other.name === p.name)
                    ? ' · ' + (p.root || '#' + p.id)
                    : ''}
                </option>
              ))}
            </select>
            <p>
              {target
                ? tr('沿用目标项目的工作模式。')
                : tr('以下选择仅用于新建项目，已有项目保留原模式。')}
              {tr('仅建立索引，原文件保留在本地。')}
            </p>
          </>
        )}
        {importing && !target && <WorkflowPicker mode={workflow} change={setWorkflow} />}
        {options.type === 'disconnect' && (
          <>
            <p>{options.path}</p>
            <p>{phrase('disconnect', { files: amount(affected.length, 'file') })}</p>
            {affected.length > 0 && (
              <label className="keep-ref">
                <input type="checkbox" checked={keep} onChange={(e) => setKeep(e.target.checked)} />
                {tr('保留为单独导入，继续管理标签与收藏')}
              </label>
            )}
            {!keep && <p className="critical">{phrase('dropEntries', { count: affected.length })}</p>}
          </>
        )}
        <div className="dialog-actions">
          <button type="button" className="action" onClick={close}>
            {tr('取消')}
          </button>
          <button
            className={'action black' + (!keep ? ' destructive' : '')}
            disabled={busy || needsMode}
          >
            {
              {
                info: tr('保存'),
                archive: tr('确认归档'),
                disconnect: tr('确认断开'),
                files: tr('选择文件'),
                folder: tr('选择文件夹'),
                drop: tr('确认导入'),
              }[type]
            }
          </button>
        </div>
      </form>
    </DialogLayer>
  )
}
