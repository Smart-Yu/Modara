import { tr, amount } from '../i18n'
import { ChevronRight, CircleCheck, FileBox, FileQuestion, FolderSearch, X } from 'lucide-react'
import type { Audit, Model } from '../catalog/types'
import { DialogLayer } from './ProjectDialog'

type Props = {
  audit: Audit
  models: Model[]
  projectName?: string
  close: () => void
  open: (model: Model) => void
}
export default function AuditReport({ audit, models, projectName, close, open }: Props) {
  const lookup = new Map(models.map((m) => [m.id, m]))
  const clear = !audit.duplicates.length && !audit.dependencies.length && !audit.missing.length
  function auditRow(id: number, messages: string[] = []) {
    const m = lookup.get(id)
    if (!m) return null
    return (
      <button
        key={id}
        title={m.path}
        onClick={() => {
          close()
          open(m)
        }}
      >
        {m.missing ? <FileQuestion size={18} /> : <FileBox size={18} />}
        <span>
          <strong title={m.name}>{m.name}</strong>
          <small>
            <bdi dir="ltr">{m.path}</bdi>
          </small>
          {messages.map((msg) => (
            <em key={msg}>{msg}</em>
          ))}
        </span>
        <ChevronRight size={16} />
      </button>
    )
  }

  return (
    <DialogLayer close={close}>
      <section role="dialog" aria-modal="true" aria-label={tr('项目检查')} className="dialog report">
        <h2>
          <FolderSearch size={19} aria-hidden="true" />
          {tr('项目检查')}
          <button onClick={close} title={tr('关闭')} aria-label={tr('关闭')} className="plain">
            <X size={18} />
          </button>
        </h2>
        <p className="report-scope">
          <span title={projectName}>{projectName || tr('全部项目')}</span> {tr('· 已检查')}{' '}
          {amount(audit.files, 'file')}
        </p>
        <div className="summary">
          <span>
            {tr('重复模型')} <b>{amount(audit.duplicates.length, 'group')}</b>
          </span>
          <span>
            {tr('依赖异常')} <b>{amount(audit.dependencies.length, 'item')}</b>
          </span>
          <span>
            {tr('原件不可用')} <b>{amount(audit.missing.length, 'item')}</b>
          </span>
        </div>
        <div className="report-results">
          {clear && (
            <p className="report-clear">
              <CircleCheck size={18} aria-hidden="true" />
              {audit.files ? tr('未发现重复模型、依赖异常或不可用的原件') : tr('暂无可检查的模型')}
            </p>
          )}
          {audit.duplicates.map((group, i) => (
            <section key={i}>
              <h3>
                {tr('重复组')} {i + 1} {tr('· 内容相同')}
              </h3>
              {group.map((id) => auditRow(id))}
            </section>
          ))}
          {!!audit.dependencies.length && (
            <section>
              <h3>{tr('缺失或无法检查的外部资源')}</h3>
              {audit.dependencies.map(([id, list]) => auditRow(id, list))}
            </section>
          )}
          {!!audit.missing.length && (
            <section>
              <h3>{tr('找不到原文件或无法读取')}</h3>
              {audit.missing.map((id) => auditRow(id))}
            </section>
          )}
        </div>
        <p className="report-note">
          {tr(
            '按模型文件内容查重。外部资源检查覆盖 glTF 引用的本地图片与缓冲文件、OBJ 的材质及贴图。检查不会改动或删除任何模型。',
          )}
        </p>
      </section>
    </DialogLayer>
  )
}
