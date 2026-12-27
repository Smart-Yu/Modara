import { tr, term, amount, phrase } from '../i18n'
import { useState, useMemo, useRef, useImperativeHandle, useLayoutEffect, forwardRef } from 'react'
import {
  Layers,
  Search,
  X,
  FolderInput,
  Undo2,
  Link2Off,
  Plus,
  Check,
  PackageOpen,
  SquareMousePointer,
  Boxes,
} from 'lucide-react'
import type { Catalog, FileRole, Member, Model } from './types'
import {
  looseFileIds,
  assetMembers,
  bestPreview,
  previewFile,
  roles,
  roleOptions,
  suggestRole,
} from './assets'
import { api } from '../native/bridge'
import { DialogLayer } from '../projects/ProjectDialog'
import { fileName } from '../projects/projects'
import { readable } from './format'
import Poster from './Poster'
import './grouping.css'

export type GroupRequest = { projectId: number; models: Model[] }
export type GroupHandle = { drop: () => void }
type Props = {
  request: GroupRequest
  data: Catalog
  setCover: (m: Model) => void
  imported: (data: Catalog) => void
  saved: (data: Catalog, id: number | null) => void
  close: () => void
}
function initial(request: GroupRequest) {
  const group = request.models.find((m) => m.asset)
  const rows = request.models.flatMap(assetMembers)
  if (!group) return rows
  const mainId = previewFile(group).id
  return rows.sort((a, b) => Number(b.file.id === mainId) - Number(a.file.id === mainId))
}
function directoryLabel(file: Model) {
  const name = fileName(file.path)
  const folder = file.relative.slice(0, -name.length).replace(/[\\/]+$/, '')
  return folder || fileName(file.path.slice(0, -name.length))
}
function describe(file: Model) {
  return file.offline
    ? tr('目录离线')
    : file.missing
      ? tr('原件缺失')
      : file.format.toUpperCase() + ' · ' + readable(file.bytes)
}

const GroupEditor = forwardRef<GroupHandle, Props>(function GroupEditor(
  { request, data, setCover, imported, saved, close },
  ref,
) {
  const { projectId } = request
  const existing = request.models.find((m) => m.asset)
  const project = data.projects.find((p) => p.id === projectId)
  const [rows, setRows] = useState<Member[]>(() => initial(request))
  const [primary, setPrimary] = useState<number | undefined>(() =>
    existing ? previewFile(existing).id : undefined,
  )
  const [name, setName] = useState<string | null>(existing?.name ?? null)
  const [query, setQuery] = useState('')
  const [onlyLoose, setOnlyLoose] = useState(false)
  const loose = useMemo(() => looseFileIds(data, projectId), [data, projectId])
  const showLoose = onlyLoose && loose.size > 0
  const [limit, setLimit] = useState(80)
  const [warning, setWarning] = useState('')
  const [confirm, setConfirm] = useState(false)
  const [working, setWorking] = useState(false)
  const scroller = useRef<HTMLDivElement>(null)
  const dialog = useRef<HTMLElement>(null)
  const searchField = useRef<HTMLInputElement>(null)
  useLayoutEffect(() => {
    // A file row or confirmation panel may disappear while it owns focus.
    if (document.activeElement === document.body) {
      dialog.current
        ?.querySelector<HTMLElement>('input:enabled, button:enabled')
        ?.focus({ preventScroll: true })
    }
  }, [rows, confirm, working])
  const files = useMemo(
    () => data.models.filter((m) => m.projectId === projectId),
    [data.models, projectId],
  )
  const byId = useMemo(() => new Map(files.map((m) => [m.id, m])), [files])
  const chosen = useMemo(() => new Set(rows.map((row) => row.file.id)), [rows])
  const { taken, shared } = useMemo(() => {
    const taken = new Set<number>()
    const shared = new Set<number>()
    for (const g of data.groups ?? [])
      if (g.projectId === projectId && g.id !== existing?.asset?.id) {
        for (const link of g.members) (link.role === 'texture' ? shared : taken).add(link.fileId)
      }
    return { taken, shared }
  }, [data.groups, existing, projectId])
  const choices = useMemo(() => {
    const words = query.toLowerCase().trim().split(/\s+/).filter(Boolean)
    return files.filter(
      (file) =>
        !taken.has(file.id) &&
        (!showLoose || loose.has(file.id)) &&
        words.every((s) => (file.name + ' ' + file.path).toLowerCase().includes(s)),
    )
  }, [files, taken, query, loose, showLoose])
  const selectedFiles = rows.map((row) => byId.get(row.file.id) ?? row.file)
  const preview = selectedFiles.find((f) => f.id === primary) ?? bestPreview(selectedFiles)
  const title = name ?? preview?.name ?? ''
  const unavailable = rows.some(({ file }) => !byId.has(file.id) || taken.has(file.id))
  const auto = preview && !existing
  const missing = selectedFiles.filter((m) => m.missing || m.offline).length
  const addable = choices.filter((f) => !chosen.has(f.id))
  const valid = rows.length >= 2 && preview && title.trim() && !unavailable && !working
  const update = (next: Member[]) => {
    setWarning('')
    setRows(next)
    if (!next.some((r) => r.file.id === primary)) setPrimary(undefined)
  }
  const add = (list: Model[]) =>
    update([
      ...rows,
      ...list
        .filter((f) => !chosen.has(f.id) && !taken.has(f.id))
        .map((file) => ({ file, role: suggestRole(file) })),
    ])
  const remove = (id: number) => update(rows.filter((row) => row.file.id !== id))
  const back = () => {
    if (!working) {
      if (confirm) {
        setConfirm(false)
        setWarning('')
      } else close()
    }
  }
  async function run(action: () => Promise<void>) {
    if (working) return
    setWorking(true)
    setWarning('')
    try {
      await action()
    } catch (e) {
      setWarning(String(e))
    } finally {
      setWorking(false)
    }
  }
  async function load(mode: 'files' | 'drop') {
    await run(async () => {
      const next = await api.add(mode, projectId)
      if (!next) return
      imported(next)
      const added = next.models.filter((m) => m.projectId === projectId && !byId.has(m.id))
      if (added.length) {
        add(added)
        setOnlyLoose(false)
        setQuery('')
      } else setWarning(tr('文件已在项目中，可从左侧选择。'))
    })
  }
  useImperativeHandle(ref, () => ({
    drop: () => {
      if (!confirm) void load('drop')
    },
  }))
  function submit() {
    if (!valid || !preview) return
    void run(async () => {
      const [id, next] = await api.saveAsset({
        projectId,
        id: existing?.asset?.id,
        generation: existing?.asset?.generation,
        name: title.trim(),
        previewId: preview.id,
        members: rows.map(({ file, role }) => ({ fileId: file.id, role })),
      })
      saved(next, -id)
    })
  }
  function split() {
    const group = existing?.asset
    if (group)
      void run(async () => saved(await api.splitAsset(projectId, group.id, group.generation), null))
  }
  return (
    <DialogLayer close={back}>
      <section
        ref={dialog}
        className={'group-editor dialog' + (confirm ? ' group-confirm' : '')}
        role="dialog"
        aria-modal="true"
        aria-label={confirm ? tr('解除归组') : existing ? tr('管理资产文件') : tr('文件归组')}
        onKeyDown={(e) => {
          e.stopPropagation()
          if (e.key === 'Escape' && !e.nativeEvent.isComposing) back()
        }}
      >
        {confirm ? (
          <>
            <h2>
              <Link2Off size={19} />
              {phrase('ungroup', { name: existing?.name ?? '' })}
            </h2>
            <p>
              {phrase('ungroupFiles', { files: amount(existing?.asset?.members.length ?? 0, 'file') })}
            </p>
            <p>{tr('仅保存在此资产上的名称、收藏和制作记录会移除。其他资产使用的贴图不受影响。')}</p>
            {warning && <p role="alert">{warning}</p>}
            <div className="dialog-actions">
              <button className="action" onClick={back} disabled={working}>
                {tr('取消')}
              </button>
              <button className="action black destructive" disabled={working} onClick={split}>
                {tr('确认解除')}
              </button>
            </div>
          </>
        ) : (
          <>
            <div className="group-head">
              <Layers size={21} />
              <h2>{existing ? tr('管理资产文件') : tr('文件归组')}</h2>
              <span>{project?.name}</span>
              <div className="space" />
              <button className="plain" disabled={working} title={tr('关闭')} onClick={back}>
                <X size={18} />
              </button>
            </div>
            <div className="group-body">
              <div className="group-library">
                <div className="group-line">
                  <strong>{tr('项目文件')}</strong>
                  <small>{choices.length}</small>
                  <div className="space" />
                  <button
                    className="plain"
                    disabled={working}
                    title={tr('导入本地文件到项目，取消归组时仍保留项目索引')}
                    onClick={() => load('files')}
                  >
                    <FolderInput size={15} />
                    {tr('导入文件')}
                  </button>
                </div>
                <label className="group-find">
                  <Search size={15} />
                  <input
                    ref={searchField}
                    type="search"
                    placeholder={tr('搜索文件名或路径')}
                    aria-label={tr('搜索项目文件')}
                    value={query}
                    onChange={(e) => {
                      setLimit(80)
                      setQuery(e.target.value)
                      if (scroller.current) scroller.current.scrollTop = 0
                    }}
                  />
                </label>
                <div className="group-options">
                  <button
                    onClick={() => {
                      // Move focus before disabling this button. WebView2 blurs it after layout.
                      searchField.current?.focus({ preventScroll: true })
                      add(addable)
                    }}
                    disabled={!addable.length || working}
                  >
                    {tr('全选可用文件')}
                  </button>
                  {loose.size > 0 ? (
                    <button
                      className="only-loose"
                      aria-label={tr('仅显示未关联的辅助文件')}
                      aria-pressed={showLoose}
                      title={tr('仅显示尚未关联的贴图、材质和工程文件')}
                      onClick={() => {
                        setOnlyLoose(!showLoose)
                        setLimit(80)
                        if (scroller.current) scroller.current.scrollTop = 0
                      }}
                    >
                      {showLoose && <Check size={13} />}
                      {tr('未关联辅助文件 ·')} {loose.size}
                    </button>
                  ) : (
                    <span>
                      {query
                        ? tr('仅当前结果')
                        : taken.size
                          ? tr('已隐藏其他资产的独占文件')
                          : tr('可拖入文件')}
                    </span>
                  )}
                </div>
                <div
                  className="group-choices"
                  ref={scroller}
                  onScroll={(e) => {
                    const el = e.currentTarget
                    if (limit < choices.length && el.scrollHeight - el.scrollTop - el.clientHeight < 400)
                      setLimit((n) => n + 80)
                  }}
                >
                  {choices.slice(0, limit).map((file) => {
                    const checked = chosen.has(file.id)
                    return (
                      <button
                        className="group-choice"
                        title={file.path}
                        aria-pressed={checked}
                        disabled={working}
                        key={file.id}
                        onClick={() => (checked ? remove(file.id) : add([file]))}
                      >
                        <span className="group-check">{checked && <Check size={13} />}</span>
                        <Poster m={file} onReady={setCover} />
                        <span className="group-filename">
                          <b>{fileName(file.path)}</b>
                          <small>
                            <bdi>{directoryLabel(file)}</bdi>
                          </small>
                        </span>
                      </button>
                    )
                  })}
                  {!choices.length && (
                    <div className="group-placeholder">
                      <PackageOpen size={28} />
                      {query ? tr('没有匹配的文件') : tr('从本地导入美术文件')}
                    </div>
                  )}
                  {limit < choices.length && (
                    <button className="next" onClick={() => setLimit((n) => n + 80)}>
                      {tr('显示更多')}
                    </button>
                  )}
                </div>
              </div>
              <div className="group-main">
                <div className="group-name">
                  <label htmlFor="asset-title">{tr('资产名称')}</label>
                  <input
                    id="asset-title"
                    data-dialog-focus
                    aria-label={tr('资产名称')}
                    value={title}
                    maxLength={260}
                    disabled={working}
                    placeholder={tr('输入资产名称')}
                    onChange={(e) => setName(e.target.value)}
                  />
                </div>
                <div className="group-columns">
                  <span>
                    {tr('关联文件 ·')} {rows.length}
                  </span>
                  <span>{tr('文件用途')}</span>
                  <span>{tr('主预览')}</span>
                  <button
                    className="plain"
                    title={tr('重置本次修改')}
                    onClick={() => {
                      setName(existing?.name ?? null)
                      update(initial(request))
                      setPrimary(existing ? previewFile(existing).id : undefined)
                    }}
                    disabled={working}
                  >
                    <Undo2 size={15} />
                  </button>
                </div>
                <div className="group-rows">
                  {rows.map(({ role }, i) => {
                    const file = selectedFiles[i],
                      fn = fileName(file.path)
                    return (
                      <div
                        className={'group-entry' + (file.id === preview?.id ? ' primary' : '')}
                        key={file.id}
                      >
                        <div title={file.path}>
                          <Poster m={file} onReady={setCover} />
                          <span className="group-filename">
                            <b>{fn}</b>
                            <small className={file.offline || file.missing ? 'bad' : ''}>
                              {describe(file)}
                              {shared.has(file.id) ? ' ' + tr('· 共用贴图') : ''}
                            </small>
                          </span>
                        </div>
                        <select
                          disabled={working || shared.has(file.id)}
                          title={shared.has(file.id) ? tr('其他资产也在使用该贴图') : undefined}
                          value={role}
                          aria-label={phrase('fileRole', { name: fn })}
                          onChange={(e) =>
                            update(
                              rows.map((row) =>
                                row.file.id === file.id
                                  ? { file, role: e.target.value as FileRole }
                                  : row,
                              ),
                            )
                          }
                        >
                          {roleOptions(file).map((r) => (
                            <option key={r} value={r}>
                              {term(roles[r])}
                            </option>
                          ))}
                        </select>
                        <input
                          type="radio"
                          name="primary"
                          title={file.auxiliary ? tr('请用三维模型作为主预览') : tr('用作主预览')}
                          aria-label={tr('主预览') + ' ' + fn}
                          checked={file.id === preview?.id}
                          disabled={working || file.auxiliary}
                          onChange={() => setPrimary(file.id)}
                        />
                        <button
                          className="plain"
                          disabled={working}
                          aria-label={tr('取消关联') + ' ' + fn}
                          onClick={() => remove(file.id)}
                        >
                          <X size={15} />
                        </button>
                      </div>
                    )
                  })}
                  {!rows.length && (
                    <div className="group-placeholder">
                      <SquareMousePointer size={31} />
                      <strong>{tr('从左侧选择文件')}</strong>
                      <span>{tr('选择模型、源工程和贴图，再指定主预览。')}</span>
                      <button className="action" disabled={working} onClick={() => load('files')}>
                        <Plus size={15} />
                        {tr('从本地导入')}
                      </button>
                    </div>
                  )}
                </div>
                <div className="group-info">
                  {warning || unavailable ? (
                    <span role="alert">
                      {warning || tr('部分文件已移除或被其他资产使用，请移除这些项后重试。')}
                    </span>
                  ) : rows.length < 2 ? (
                    tr('选择至少 2 个文件，其中至少 1 个是三维模型。')
                  ) : !preview ? (
                    tr('需要一个三维模型作为主预览。')
                  ) : missing ? (
                    phrase('unavailable', { files: amount(missing, 'file') })
                  ) : auto ? (
                    tr('新资产继承主预览的分类、收藏与制作信息。')
                  ) : (
                    tr('更换主预览不影响资产的制作信息。')
                  )}
                </div>
              </div>
            </div>
            <div className="group-bottom">
              {existing ? (
                <button
                  className="plain group-remove"
                  disabled={working}
                  onClick={() => setConfirm(true)}
                >
                  <Link2Off size={15} />
                  {tr('解除归组')}
                </button>
              ) : (
                <span>
                  <Boxes size={16} />
                  {tr('仅建立关联，原文件保留在原处')}
                </span>
              )}
              <div className="space" />
              <span>
                {amount(rows.length, 'file')} ·{' '}
                {readable(selectedFiles.reduce((s, m) => s + m.bytes, 0))}
              </span>
              <button className="action" onClick={back} disabled={working}>
                {tr('取消')}
              </button>
              <button className="action black" disabled={!valid} onClick={submit}>
                {working ? tr('处理中…') : existing ? tr('保存更改') : tr('创建资产')}
              </button>
            </div>
          </>
        )}
      </section>
    </DialogLayer>
  )
})
export default GroupEditor
