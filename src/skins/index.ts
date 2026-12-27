import { useLayoutEffect, useState } from 'react'
import './themes.css'

// Register a skin here and define its token overrides in themes.css.
export const skins = [
  { id: 'light', label: '瓷白' },
  { id: 'graphite', label: '石墨' },
  { id: 'dark', label: '夜幕' },
] as const
export type Skin = (typeof skins)[number]
const preference = 'forma.appearance.skin'

function initialSkin() {
  try {
    const id = localStorage.getItem(preference)
    return skins.find((entry) => entry.id === id) ?? skins[0]
  } catch {
    return skins[0]
  }
}

export function useSkin() {
  const [skin, setSkin] = useState<Skin>(initialSkin)
  useLayoutEffect(() => {
    document.documentElement.dataset.skin = skin.id
  }, [skin])

  function choose(next: Skin) {
    setSkin(next)
    try {
      localStorage.setItem(preference, next.id)
    } catch {
      // A locked WebView profile can still switch appearance for this session.
    }
  }
  return { skin, choose }
}
