import { tr } from './i18n'
import { useLayoutEffect, useRef } from 'react'
import { Check, type LucideIcon } from 'lucide-react'
export type MenuItem = [string, () => void, LucideIcon?, boolean?]

export type Menu = { x: number; y: number; items: MenuItem[]; context: boolean }

export type Popup = (e: React.MouseEvent, items: MenuItem[], context?: boolean) => void
export default function ContextMenu({ menu, close }: { menu: Menu; close: () => void }) {
  const panel = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const el = panel.current
    if (!el) return
    const trigger = document.activeElement
    const left = menu.context ? menu.x : menu.x - el.offsetWidth
    el.style.left = Math.max(8, Math.min(left, window.innerWidth - el.offsetWidth - 8)) + 'px'
    el.style.top = Math.max(8, Math.min(menu.y, window.innerHeight - el.offsetHeight - 8)) + 'px'
    const initial =
      el.querySelector<HTMLButtonElement>('[aria-checked="true"]') ?? el.querySelector('button')
    initial?.focus()
    return () => {
      if (trigger instanceof HTMLElement) trigger.focus({ preventScroll: true })
    }
  }, [menu])
  function navigate(e: React.KeyboardEvent<HTMLDivElement>) {
    if (e.key === 'Tab' || e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      close()
      return
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return
    e.preventDefault()
    const buttons = [...e.currentTarget.querySelectorAll('button')]
    const index = buttons.findIndex((b) => b === document.activeElement)
    const delta = e.key === 'ArrowDown' ? 1 : -1
    const next =
      e.key === 'Home'
        ? 0
        : e.key === 'End'
          ? buttons.length - 1
          : (index + delta + buttons.length) % buttons.length
    buttons[next]?.focus()
  }
  return (
    <div
      className="menu-bg"
      onContextMenu={(e) => {
        e.preventDefault()
        close()
      }}
    >
      <div role="menu" ref={panel} className="menu" onKeyDown={navigate}>
        {menu.items.map(([s, f, I, on]) => (
          <button
            key={s}
            role={on === undefined ? 'menuitem' : 'menuitemradio'}
            aria-checked={on}
            tabIndex={-1}
            className={s === tr('移除项目') || s === tr('移出项目') ? 'danger' : ''}
            onClick={() => {
              close()
              f()
            }}
          >
            {I && <I size={16} />}
            <span>{s}</span>
            {on && <Check size={15} />}
          </button>
        ))}
      </div>
    </div>
  )
}
