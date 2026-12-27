import { tr, term, amount, phrase } from '../i18n'
import LibrarySpace from './LibrarySpace'
import WorkflowPicker from './WorkflowPicker'
import type { Workflow } from '../catalog/workflows'
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { FolderOpen, FolderPlus, FolderPen, HardDrive, Trash2 } from 'lucide-react'
import type { Project, Model } from '../catalog/types'
export type Dialog = { type: 'new' | 'rename' | 'remove' | 'about'; project?: Project }

const titles = {
  new: '新建项目',
  rename: '重命名项目',
  remove: '移除项目',
  about: '本地资料库',
}
const icons = { new: FolderPlus, rename: FolderPen, remove: Trash2, about: HardDrive }

// Keep the overlay inside the app so API error notifications remain visible.
const controls = 'input:enabled, textarea:enabled, select:enabled, button:enabled, summary'
export function DialogLayer({ children, close }: { children: ReactNode; close?: () => void }) {
  const layer = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const previous = document.activeElement
    const first =
      layer.current?.querySelector<HTMLElement>('[data-dialog-focus]') ??
      layer.current?.querySelector<HTMLElement>(controls)
    first?.focus({ preventScroll: true })
    if (first instanceof HTMLInputElement) first.select()
    return () => {
      if (previous instanceof HTMLElement) previous.focus({ preventScroll: true })
    }
  }, [])
  return (
    <div
      ref={layer}
      className="veil"
      onMouseDown={(e) => {
        if (e.button === 0 && e.target === e.currentTarget) close?.()
      }}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) {
          e.stopPropagation()
          return
        }
        if (e.key !== 'Tab') return
        const items = e.currentTarget.querySelectorAll<HTMLElement>(controls)
        const first = items[0],
          last = items[items.length - 1]
        if (e.target === (e.shiftKey ? first : last)) {
          e.preventDefault()
          ;(e.shiftKey ? last : first).focus()
        }
      }}
    >
      {children}
    </div>
  )
}

type Props = {
  projects: Project[]
  models: Model[]
  busy: boolean
  dialog: Dialog
  close: () => void
  submit: (name: string, workflow: Workflow) => void
  openTools: () => void
  openData: () => void
}
export default function ProjectDialog({
  dialog,
  close,
  submit,
  openData,
  openTools,
  projects,
  models,
  busy,
}: Props) {
  const [workflow, setWorkflow] = useState<Workflow | undefined>(
    dialog.type === 'new' ? undefined : (dialog.project?.workflow ?? 'general'),
  )
  const [name, setName] = useState(dialog.type === 'new' ? '' : (dialog.project?.name ?? ''))
  const [confirmed, setConfirmed] = useState(false)
  const matches = projects.filter(
    (p) => p.id !== dialog.project?.id && p.name.toLowerCase() === name.trim().toLowerCase(),
  )
  const duplicate = (dialog.type === 'new' || dialog.type === 'rename') && matches.length > 0
  const affected = models.filter((m) => m.projectId === dialog.project?.id)
  const Icon = icons[dialog.type]
  return (
    <DialogLayer close={close}>
      <form
        className={'dialog project-dialog ' + dialog.type}
        role="dialog"
        aria-modal="true"
        aria-labelledby="project-title"
        onSubmit={(e) => {
          e.preventDefault()
          if (busy || !workflow) return
          if (duplicate && !confirmed) {
            setConfirmed(true)
            return
          }
          if (dialog.type === 'about') close()
          else submit(name, workflow)
        }}
      >
        <h2 id="project-title">
          <Icon size={19} aria-hidden="true" />
          {term(titles[dialog.type])}
          {dialog.type === 'about' && <small>{tr('模栈 Modara')}</small>}
        </h2>
        {dialog.type === 'about' ? (
          <>
            <LibrarySpace />
            <details>
              <summary>{tr('使用提示与快捷键')}</summary>
              <p>
                {tr('连接目录和单独导入的文件会自动跟踪变化。按')} <kbd>F5</kbd> {tr('可手动刷新，按')}{' '}
                <kbd>Ctrl+Shift+N</kbd> {tr('新建文件夹。')}
              </p>
              <p>
                {tr('在项目中多选文件，按')} <kbd>Ctrl+G</kbd>{' '}
                {tr('归组。双击资产，在「版本记录」保存当前文件，再选择对比、恢复、交付或加入资产库。')}
              </p>
              <p>
                {tr(
                  'Blender 可直接生成预览副本。使用 Blender、Maya 或 3ds Max 的配套脚本，也可以从制作工具同步一个相邻的三维预览文件。',
                )}
              </p>
            </details>
          </>
        ) : dialog.type === 'remove' ? (
          <p>
            {phrase('removeProject', {
              name: dialog.project?.name ?? '',
              assets: amount(affected.length, 'asset'),
              favorites: affected.filter((m) => m.favorite).length,
              tagged: affected.filter((m) => m.tags.length).length,
            })}
          </p>
        ) : (
          <>
            <label htmlFor="project-name">{tr('项目名称')}</label>
            <input
              id="project-name"
              aria-describedby="project-hint"
              maxLength={80}
              value={name}
              onChange={(e) => {
                setName(e.target.value)
                setConfirmed(false)
              }}
              autoComplete="off"
            />
            {dialog.type === 'new' && <WorkflowPicker mode={workflow} change={setWorkflow} />}
            {duplicate && (
              <div className="duplicate-info" role="alert">
                <b>{tr('有同名项目')}</b>
                {matches.map((p) => (
                  <p key={p.id}>
                    {p.archived ? tr('已归档 ·') + ' ' : ''}
                    {p.name} · {p.folders.map((f) => f.path).join('、') || tr('未连接目录')}
                  </p>
                ))}
                {confirmed && tr('请确认是否使用相同名称。')}
              </div>
            )}
            <p id="project-hint">
              {dialog.type === 'new'
                ? tr('创建后可将不同文件夹的模型加入此项目，文件保留在原位置。')
                : tr('仅修改客户端中的显示名称。')}
            </p>
          </>
        )}
        <div className="dialog-actions">
          {dialog.type === 'about' ? (
            <>
              <button type="button" className="action" onClick={openTools}>
                <FolderOpen size={16} />
                {tr('配套工具与说明')}
              </button>
              <button type="button" className="action" onClick={openData}>
                <FolderOpen size={16} aria-hidden="true" />
                {tr('打开数据目录')}
              </button>
            </>
          ) : (
            <button className="action" type="button" onClick={() => close()}>
              {tr('取消')}
            </button>
          )}
          <button
            data-dialog-focus={dialog.type === 'about' ? '' : undefined}
            className={'action black ' + (dialog.type === 'remove' ? 'destructive' : '')}
            disabled={busy || !workflow || (['new', 'rename'].includes(dialog.type) && !name.trim())}
          >
            {duplicate && confirmed
              ? dialog.type === 'new'
                ? tr('仍然创建')
                : tr('确认重名')
              : { new: tr('创建项目'), rename: tr('保存'), remove: tr('确认移除'), about: tr('完成') }[
                  dialog.type
                ]}
          </button>
        </div>
      </form>
    </DialogLayer>
  )
}
