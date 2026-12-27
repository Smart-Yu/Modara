import { tr, term, amount, phrase } from '../i18n'
import { useEffect, useState } from 'react'
import { PackageOpen, FolderOpen, CheckCircle2, Box, Image, LoaderCircle } from 'lucide-react'
import { api } from '../native/bridge'
import { DialogLayer } from '../projects/ProjectDialog'
import { fileName } from '../projects/projects'
import { assetMembers } from '../catalog/assets'
import type { Model } from '../catalog/types'
import { targets, candidates, type Target, type Receipt, type DeliveryPlan } from './targets'
import type { Version } from '../history/types'
import { versionMembers, versionName } from '../history/logic'
import './delivery.css'

type Props = { model: Model; close: () => void; version?: Version; published?: () => void }
function total(bytes: number) {
  return bytes > 1024 * 1024 ? (bytes / 1024 / 1024).toFixed(1) + ' MB' : Math.ceil(bytes / 1024) + ' KB'
}
export default function DeliveryDialog({ model, close, version, published }: Props) {
  const members = version ? versionMembers(model, version) : assetMembers(model)
  const versionId = version?.id
  const [target, select] = useState<Target>(() =>
    candidates(members, 'unity').length ? 'unity' : 'custom',
  )
  const [file, pick] = useState(0)
  const [done, finish] = useState<Receipt>()
  const [error, report] = useState('')
  const [busy, lock] = useState(false)
  const [plan, show] = useState<DeliveryPlan>()
  const options = candidates(members, target)
  const modelId = options.find((f) => f.id === file)?.id ?? options[0]?.id
  const assetId = model.id
  useEffect(() => {
    if (!modelId) return
    let live = true
    api
      .plan({ assetId, modelId, target, versionId })
      .then((p) => {
        if (live) show(p)
      })
      .catch((e) => {
        if (live) report(String(e))
      })
    return () => {
      live = false
    }
  }, [modelId, assetId, target, versionId])
  function reset() {
    show(undefined)
    report('')
  }
  function back() {
    if (!busy) close()
  }
  async function publish() {
    if (!modelId || busy || !plan) return
    report('')
    lock(true)
    try {
      finish(await api.publish({ assetId, modelId, target, versionId }))
      published?.()
    } catch (e) {
      report(String(e))
    } finally {
      lock(false)
    }
  }
  return (
    <DialogLayer close={back}>
      <div
        className="dialog delivery"
        role="dialog"
        aria-modal="true"
        aria-labelledby="delivery-title"
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.stopPropagation()
            back()
          }
        }}
      >
        <h2 id="delivery-title">
          {done ? (
            <>
              <CheckCircle2 size={20} />
              {tr('交付包已生成')}
            </>
          ) : (
            <>
              <PackageOpen size={20} />
              {tr('交付资产')}
            </>
          )}
        </h2>
        <div className="delivery-asset">
          <strong>{version?.name ?? model.name}</strong>
          <span>{version ? versionName(version) + (' ' + tr('· 保存的版本')) : tr('工作副本')}</span>
        </div>
        {done ? (
          <div className="delivery-done">
            <b>
              {term(targets[target].label)} · {amount(done.count, 'file')}
            </b>
            <p>{term(targets[target].hint)}</p>
            <code>{done.path}</code>
            <p>
              {version
                ? target === 'unreal'
                  ? tr('在 UE 编辑器里通过 sync_unreal 预演，再更新同一资产。')
                  : tr(
                      '要保留工程引用，从第一次接收起使用 --sync --dry-run 预演，核对后移除 --dry-run。',
                    )
                : tr('工作副本用于独立导入。要在工程中原位更新，请从版本记录交付。')}{' '}
              {tr('详见 README.txt。')}
            </p>
          </div>
        ) : (
          <>
            <h3>{tr('交付目标')}</h3>
            <div role="group" aria-label={tr('交付目标')} className="target-pills">
              {(Object.keys(targets) as Target[]).map((k) => (
                <button
                  key={k}
                  disabled={busy}
                  aria-pressed={target === k}
                  onClick={() => {
                    if (k !== target) {
                      reset()
                      select(k)
                      pick(0)
                    }
                  }}
                >
                  {term(targets[k].label)}
                </button>
              ))}
            </div>
            <p>{term(targets[target].hint)}</p>
            <label htmlFor="output-model">{tr('交付模型')}</label>
            {modelId ? (
              <select
                id="output-model"
                value={modelId}
                disabled={busy}
                onChange={(e) => {
                  reset()
                  pick(Number(e.target.value))
                }}
              >
                {options.map((item) => (
                  <option value={item.id} key={item.id}>
                    {options.some((x) => x.id !== item.id && fileName(x.path) === fileName(item.path))
                      ? item.relative
                      : fileName(item.path)}
                  </option>
                ))}
              </select>
            ) : (
              <p className="delivery-alert">
                {phrase('deliveryFile', {
                  format: targets[target].formats.map((f) => f.toUpperCase()).join(' ' + tr('或') + ' '),
                })}
              </p>
            )}
            {plan ? (
              <div className="delivery-review">
                <h3>
                  {tr('文件清单 ·')} {plan.files.length}
                  <span>{total(plan.files.reduce((sum, f) => sum + f.bytes, 0))}</span>
                </h3>
                <ul>
                  {plan.files.map((f) => (
                    <li key={f.path}>
                      {f.role === 'model' ? <Box size={15} /> : <Image size={15} />}
                      <span title={f.path}>{f.path.replace(/^payload\//, '')}</span>
                      <small>{f.role === 'model' ? tr('模型文件') : tr('贴图')}</small>
                    </li>
                  ))}
                </ul>
                <p>
                  {version
                    ? tr('按保存时的内容生成。附带版本编号、校验值和增量接收脚本。')
                    : tr('独立导入包。需要更新已有引用时，请从保存的版本交付。')}
                </p>
              </div>
            ) : modelId && !error ? (
              <p>{tr('正在核对文件…')}</p>
            ) : null}
          </>
        )}
        {error && (
          <p role="alert" className="delivery-alert">
            {error}
          </p>
        )}
        <div className="dialog-actions">
          <button className="action" disabled={busy} onClick={back}>
            {done ? tr('完成') : tr('取消')}
          </button>
          {done ? (
            <button
              className="action black"
              onClick={() => api.openDelivery(done.path).catch((e) => report(String(e)))}
            >
              <FolderOpen size={16} />
              {tr('打开交付包')}
            </button>
          ) : (
            <button className="action black" disabled={!plan || busy} onClick={publish}>
              {busy && <LoaderCircle size={15} className="fv-spin" />}
              {busy ? tr('正在生成…') : tr('生成交付包')}
            </button>
          )}
        </div>
      </div>
    </DialogLayer>
  )
}
