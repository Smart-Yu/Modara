import { tr, term, amount, phrase } from '../i18n'
import { useEffect, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { api, type LibraryUsage } from '../native/bridge'
import { readable } from '../catalog/format'

const buckets = [
  ['managed', '库内项目与副本', '新建目录、复用、恢复和示例文件'],
  ['versions', '保存的版本', '同一份文件内容只计一次'],
  ['deliveries', '交付包', '导出到资料库的文件和清单'],
  ['index', '索引与备份', '目录、标签、收藏、归组和版本记录'],
  ['previews', '预览缓存', '缩略图和 Blender 生成的预览'],
] as const

export default function LibrarySpace() {
  const [info, setInfo] = useState<LibraryUsage>()
  const [pending, setPending] = useState(true)
  const [confirm, setConfirm] = useState(false)
  const [error, setError] = useState('')
  const [note, setNote] = useState('')
  const [revision, refresh] = useState(0)

  function reset() {
    setPending(true)
    setConfirm(false)
    setError('')
    setNote('')
  }
  useEffect(() => {
    let live = true
    api
      .libraryUsage()
      .then((v) => {
        if (live) setInfo(v)
      })
      .catch((e) => {
        if (live) setError(String(e))
      })
      .finally(() => {
        if (live) setPending(false)
      })
    return () => {
      live = false
    }
  }, [revision])

  async function clean() {
    if (!info || !confirm || pending || info.partial) return
    reset()
    try {
      setInfo(await api.cleanPreviews(info.token))
      setNote(
        phrase('cleaned', {
          previews: amount(info.staleCount, 'stale'),
          size: readable(info.staleBytes),
        }),
      )
    } catch (e) {
      setError(String(e))
    } finally {
      setPending(false)
    }
  }
  const total = info ? buckets.reduce((sum, [key]) => sum + info[key], 0) : 0
  const mode = info?.portable ? tr('便携模式') : tr('本机模式')
  return (
    <section className="library-space" aria-label={tr('资料库占用')} aria-busy={pending}>
      <div className="ls-heading">
        <strong>{info ? readable(total) : tr('正在统计…')}</strong>
        <span>{info && (info.partial ? tr('已统计 ·') + ' ' : tr('库内文件 ·') + ' ') + mode}</span>
        <button
          type="button"
          className="ls-refresh"
          disabled={pending}
          title={tr('刷新占用')}
          aria-label={tr('刷新占用')}
          onClick={() => {
            reset()
            refresh((v) => v + 1)
          }}
        >
          <RefreshCw size={15} className={pending ? 'fv-spin' : ''} />
        </button>
      </div>
      {info && (
        <>
          <div className="ls-path" title={info.location}>
            {info.location}
          </div>
          <div aria-hidden="true" className="ls-track">
            {buckets.map(([key]) => (
              <span key={key} className={'ls-' + key} style={{ flexGrow: info[key] }} />
            ))}
          </div>
          <dl>
            {buckets.map(([key, label, hint]) => (
              <div key={key}>
                <dt>
                  <span className={'ls-' + key} />
                  {term(label)}
                </dt>
                <dd>{term(hint)}</dd>
                <dd>{readable(info[key])}</dd>
              </div>
            ))}
          </dl>
          <p>{tr('外部原件不计入占用。备份时请退出模栈，分别复制整个资料库和外部原件。')}</p>
          {info.partial && (
            <p role="alert">
              {tr('部分目录无法读取或已跳过，暂不能清理。请检查目录权限和链接后刷新。')}
            </p>
          )}
          {!info.partial && !error && (
            <div className={'ls-clean' + (confirm ? ' confirming' : '')} role="status">
              {confirm ? (
                <>
                  <span>
                    {phrase('confirmClean', {
                      previews: amount(info.staleCount, 'stale'),
                      size: readable(info.staleBytes),
                    })}
                  </span>
                  <button type="button" className="action" onClick={() => setConfirm(false)}>
                    {tr('取消')}
                  </button>
                  <button type="button" className="action black" onClick={() => void clean()}>
                    {tr('确认清理')}
                  </button>
                </>
              ) : (
                <>
                  <span>
                    {pending
                      ? tr('正在处理…')
                      : note ||
                        (info.staleCount
                          ? phrase('stale', { n: info.staleCount, size: readable(info.staleBytes) })
                          : tr('没有过期预览'))}
                  </span>
                  {info.staleCount > 0 && (
                    <button
                      type="button"
                      className="action"
                      disabled={pending}
                      onClick={() => setConfirm(true)}
                    >
                      {tr('清理过期预览')}
                    </button>
                  )}
                </>
              )}
            </div>
          )}
        </>
      )}
      {error && (
        <p role="alert">
          {error} {tr('请刷新后重试。')}
        </p>
      )}
    </section>
  )
}
