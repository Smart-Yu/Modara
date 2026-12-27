import { tr } from '../i18n'
import { useState, useEffect, useRef } from 'react'
import { LoaderCircle, ImageOff, FileBox, FileQuestion } from 'lucide-react'
import { previewFile, imagePreview } from './assets'
import { imageUrl, modelUrl } from '../native/bridge'
import { canPreview, ensurePoster, maxPosterBytes } from '../preview/posters'
import type { Model } from './types'

export default function Poster({ m: model, onReady }: { m: Model; onReady: (m: Model) => void }) {
  const m = previewFile(model)
  const ref = useRef<HTMLDivElement>(null),
    [failed, setFailed] = useState(false)
  const [loading, setLoading] = useState(false)
  useEffect(() => {
    if (
      m.thumbnail ||
      m.missing ||
      m.offline ||
      !canPreview(m) ||
      !ref.current ||
      m.bytes > maxPosterBytes
    )
      return
    let alive = true,
      visible = false
    const io = new IntersectionObserver(
      (entries) => {
        visible = entries[0].isIntersecting
        if (!visible) return
        setLoading(true)
        ensurePoster(m, () => alive && visible).then((ok) => {
          if (!alive) return
          setLoading(false)
          if (ok) onReady(m)
        })
      },
      { rootMargin: '170px' },
    )
    io.observe(ref.current)
    return () => {
      alive = false
      io.disconnect()
    }
  }, [m, onReady])
  return (
    <div ref={ref} className="poster">
      {(m.thumbnail || (imagePreview(m) && !m.missing && !m.offline)) && !failed ? (
        <img
          loading="lazy"
          alt={model.name}
          src={m.thumbnail ? imageUrl(m) : modelUrl(m)}
          draggable={false}
          onError={() => setFailed(true)}
        />
      ) : (
        <div className="format-cover">
          {loading ? <LoaderCircle className="spin" /> : failed ? <ImageOff /> : <FileBox />}
          <b>{m.format.toUpperCase()}</b>
        </div>
      )}
      {(m.missing || m.offline) && (
        <div className="miss">
          <FileQuestion size={15} />
          {m.offline ? tr('目录离线') : tr('原件缺失')}
        </div>
      )}
    </div>
  )
}
