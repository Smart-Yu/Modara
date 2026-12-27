import { useEffect, useLayoutEffect, useRef } from 'react'
import { api } from './bridge'

type Handlers = {
  onKey: (event: KeyboardEvent) => void
  onResize: () => void
  onDirectory: () => void
  onDrop: () => void
  onDrag: (dragging: boolean) => void
}

export function useDesktopEvents(handlers: Handlers) {
  // Subscribe once and dispatch to the most recent render's callbacks.
  const latest = useRef(handlers)
  useLayoutEffect(() => {
    latest.current = handlers
  }, [handlers])
  useEffect(() => {
    const key = (event: KeyboardEvent) => latest.current.onKey(event)
    const resize = () => latest.current.onResize()
    const context = (event: MouseEvent) => {
      if (!(event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement))
        event.preventDefault()
    }
    window.addEventListener('keydown', key)
    window.addEventListener('resize', resize)
    window.addEventListener('contextmenu', context)
    const listeners = [
      api.on('directory-changed', () => latest.current.onDirectory()),
      api.on('drop-ready', () => latest.current.onDrop()),
      api.on('tauri://drag-enter', () => latest.current.onDrag(true)),
      api.on('tauri://drag-leave', () => latest.current.onDrag(false)),
    ]
    return () => {
      listeners.forEach((listener) => void listener.then((unlisten) => unlisten()))
      window.removeEventListener('keydown', key)
      window.removeEventListener('resize', resize)
      window.removeEventListener('contextmenu', context)
    }
  }, [])
}
