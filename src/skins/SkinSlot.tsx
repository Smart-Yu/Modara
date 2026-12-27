import { tr, term } from '../i18n'
import { useEffect, useId, useRef, useState } from 'react'
import { Check, ChevronUp, Palette } from 'lucide-react'
import { skins, type Skin } from './index'
import './slot.css'

type Props = { skin: Skin; choose: (skin: Skin) => void; compact?: boolean }

export default function SkinSlot({ skin, choose, compact }: Props) {
  const [open, setOpen] = useState(false)
  const groupId = useId()
  const slot = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!open) return
    const root = slot.current
    root?.querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus()
    function dismiss(e: Event) {
      if (e.target instanceof Node && !root?.contains(e.target)) setOpen(false)
    }
    document.addEventListener('pointerdown', dismiss)
    document.addEventListener('focusin', dismiss)
    return () => {
      document.removeEventListener('pointerdown', dismiss)
      document.removeEventListener('focusin', dismiss)
    }
  }, [open])
  function close() {
    setOpen(false)
    trigger.current?.focus()
  }
  return (
    <div
      className={'skin-slot' + (compact ? ' compact' : '')}
      ref={slot}
      onKeyDown={(event) => {
        if (!open) return
        if (event.key === 'Escape') {
          event.stopPropagation()
          close()
        } else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
          event.stopPropagation()
          const options = [
            ...event.currentTarget.querySelectorAll<HTMLButtonElement>('[data-skin-option]'),
          ]
          const current = options.findIndex((b) => b === document.activeElement)
          const delta = event.key === 'ArrowLeft' ? -1 : 1
          options[(current + delta + options.length) % options.length]?.focus()
          event.preventDefault()
        }
      }}
    >
      <button
        ref={trigger}
        className="skin-trigger"
        aria-label={tr('切换皮肤')}
        title={tr('切换皮肤 ·') + ' ' + term(skin.label)}
        aria-expanded={open}
        aria-controls={open ? groupId : undefined}
        onClick={() => setOpen(!open)}
      >
        <Palette size={17} />
        {!compact && (
          <>
            <span>{tr('界面皮肤')}</span>
            <small>{term(skin.label)}</small>
            <ChevronUp size={14} />
          </>
        )}
      </button>
      {open && (
        <div className="skin-options" id={groupId} role="group" aria-label={tr('界面皮肤')}>
          {skins.map((option) => (
            <button
              key={option.id}
              data-skin-option={option.id}
              aria-pressed={option.id === skin.id}
              onClick={() => {
                choose(option)
                close()
              }}
            >
              <span data-skin={option.id} className="skin-sample" aria-hidden="true">
                <i />
                <i />
                <i />
                <i />
              </span>
              <span>
                {term(option.label)}
                {option.id === skin.id && <Check size={14} />}
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
