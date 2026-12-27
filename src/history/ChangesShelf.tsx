import { tr, amount } from '../i18n'
import { useState } from 'react'
import { FileClock, CircleAlert, History } from 'lucide-react'
import type { Model } from '../catalog/types'
import type { Pending } from './types'
type Props = {
  updates: Pending[]
  models: Model[]
  history: (model: Model) => void
  open: (model: Model) => void
}
export default function ChangesShelf({ updates, models, history, open }: Props) {
  const [all, expand] = useState(false)
  if (!updates.length) return null
  const byId = new Map(models.map((m) => [m.id, m]))
  const list = updates.flatMap((item) => {
    const model = byId.get(item.entity)
    return model ? [{ item, model }] : []
  })
  if (!list.length) return null
  return (
    <section className="project-shelf md-alerts">
      <div className="shelf-head">
        <h2>{tr('文件变化')}</h2>
        <small>{list.length}</small>
        <div className="space" />
        {list.length > 4 && (
          <button className="plain" onClick={() => expand(!all)}>
            {all ? tr('收起') : tr('查看全部')}
          </button>
        )}
      </div>
      {(all ? list : list.slice(0, 4)).map(({ item, model }) => (
        <div key={model.id} className="md-alert-row" data-missing={item.missing}>
          {item.missing ? <CircleAlert size={16} /> : <FileClock size={16} />}
          <button title={model.project + ' / ' + model.name} onClick={() => open(model)}>
            <b>{model.name}</b>
            <small>{model.project}</small>
          </button>
          <span title={item.first}>{item.first}</span>
          <em>
            V{String(item.number).padStart(2, '0')} ·{' '}
            {item.missing ? tr('文件缺失或离线') : amount(item.count, 'change')}
          </em>
          <button className="plain" onClick={() => history(model)}>
            <History size={14} />
            {tr('查看变化')}
          </button>
        </div>
      ))}
    </section>
  )
}
