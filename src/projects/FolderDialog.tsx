import { tr } from '../i18n'
import { useState } from 'react'
import { FolderPlus } from 'lucide-react'
import type { Project } from '../catalog/types'
import { DialogLayer } from './ProjectDialog'
import { folderChoices, folderNameError, manualFolder } from './projects'
type Props = {
  project: Project
  initial: string
  busy: boolean
  onClose: () => void
  create: (path: string | null, name: string) => void
}

export default function FolderDialog({ project, initial, busy, onClose, create }: Props) {
  const [name, change] = useState('')
  const { choices, parent: preferred } = folderChoices(project.folders, initial)
  const [selected, select] = useState(preferred)
  const parent = choices.includes(selected) ? selected : ''
  const managed = !project.folders.length && (!initial || initial === manualFolder)
  const dest = managed ? project.localRoot : parent
  const clean = name.trim()
  const error = folderNameError(clean)
  const invalid = !!error
  const sep = dest?.includes('\\') ? '\\' : '/'
  return (
    <DialogLayer close={busy ? undefined : onClose}>
      <form
        role="dialog"
        aria-modal="true"
        aria-labelledby="folder-new-title"
        className="dialog project-dialog folder-dialog"
        onSubmit={(event) => {
          event.preventDefault()
          if (!invalid && !busy && clean && dest) create(managed ? null : parent, clean)
        }}
      >
        <h2 id="folder-new-title">
          <FolderPlus size={19} />
          {tr('新建文件夹')}
        </h2>
        <label htmlFor="folder-name">{tr('文件夹名称')}</label>
        <input
          id="folder-name"
          data-dialog-focus
          value={name}
          onChange={(e) => change(e.target.value)}
          placeholder={tr('输入名称')}
          maxLength={200}
          autoComplete="off"
          aria-invalid={invalid}
        />
        {invalid && <p role="alert">{error}</p>}
        <label className="folder-label" htmlFor="folder-parent">
          {tr('创建位置')}
        </label>
        {(choices.length > 1 || (choices.length > 0 && !preferred)) && (
          <select id="folder-parent" value={parent} onChange={(e) => select(e.target.value)}>
            {!parent && (
              <option value="" disabled>
                {tr('请选择可用目录')}
              </option>
            )}
            {choices.map((path) => (
              <option key={path} value={path}>
                {path}
              </option>
            ))}
          </select>
        )}
        {dest ? (
          <p className="folder-target">
            {dest.replace(/[/\\]+$/, '')}
            {sep}
            <b>{invalid ? '' : clean}</b>
          </p>
        ) : (
          <p role="alert">{tr('所选目录已离线或不再可用，请重新选择创建位置。')}</p>
        )}
        {managed && <p>{tr('此项目还没有连接目录。将在本机资料库内创建项目目录并自动连接。')}</p>}
        <div className="dialog-actions">
          <button type="button" className="action" disabled={busy} onClick={onClose}>
            {tr('取消')}
          </button>
          <button className="action black" disabled={busy || !clean || invalid || !dest}>
            {tr('创建文件夹')}
          </button>
        </div>
      </form>
    </DialogLayer>
  )
}
