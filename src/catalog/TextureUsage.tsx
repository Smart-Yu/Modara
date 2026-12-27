import { tr, amount } from '../i18n'
import { createContext, useContext, useEffect, useState } from 'react'
import { ChevronRight, Link2, LoaderCircle } from 'lucide-react'
import { api, type TextureImpact } from '../native/bridge'
import { pathKey } from '../projects/projects'
import type { Model } from './types'
import './usage.css'

export const TextureAssets = createContext<{ models: Model[]; open: (m: Model) => void } | null>(null)
type Props = { id: number; path: string; index?: number; close?: () => void }

function Results({ id, path, index, close }: Props) {
  const scope = useContext(TextureAssets)
  const [result, receive] = useState<TextureImpact>()
  const [error, report] = useState('')
  useEffect(() => {
    let current = true
    api
      .references(id, index ?? null)
      .then((data) => {
        if (!current) return
        if (pathKey(path) !== pathKey(data.path)) {
          report(tr('贴图位置已变化，请刷新后重新打开。'))
          return
        }
        receive(data)
      })
      .catch((e) => {
        if (current) report(String(e))
      })
    return () => {
      current = false
    }
  }, [id, index, path])
  if (error) return <p role="alert">{error}</p>
  if (!scope || !result)
    return (
      <small>
        <LoaderCircle className="spin" size={13} />
        {tr('正在核对文件…')}
      </small>
    )
  const names = new Map(scope.models.map((m) => [m.id, m]))
  const list = result.users.flatMap((row) => {
    const model = names.get(row.entity)
    return model ? [{ model, ...row }] : []
  })
  return (
    <div className="texture-uses" role="region" aria-label={tr('贴图使用位置')}>
      <b>
        {list.length ? tr('使用此贴图 ·') + ' ' + amount(list.length, 'asset') : tr('未找到明确引用')}
      </b>
      <div className="texture-uses-list">
        {list.map(({ model, declared, assigned }) => (
          <button
            key={model.id}
            title={model.project + ' / ' + model.name + ' · ' + model.path}
            onClick={() => {
              close?.()
              scope.open(model)
            }}
          >
            <span>
              <strong>{model.name}</strong>
              <small>{model.project}</small>
            </span>
            <em>
              {declared && assigned ? tr('引用与归组') : declared ? tr('文件引用') : tr('手动关联')}
            </em>
            <ChevronRight size={14} />
          </button>
        ))}
      </div>
      <p>{tr('检查未归档项目中的归组和 GLB、glTF、OBJ、FBX 本地引用。仅同名的候选图不计入。')}</p>
      {(result.partial > 0 || result.users.length !== list.length) && (
        <p className="use-limited">{tr('部分文件无法完整核对，结果可能不全。')}</p>
      )}
    </div>
  )
}

export default function TextureUsage(props: Props) {
  const [expanded, show] = useState(false)
  return (
    <div className="usage-wrap">
      <button className="plain texture-impact" aria-expanded={expanded} onClick={() => show(!expanded)}>
        <Link2 size={14} />
        {expanded ? tr('收起使用位置') : tr('查看使用位置')}
      </button>
      {expanded && <Results {...props} />}
    </div>
  )
}
