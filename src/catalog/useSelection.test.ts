import { describe, expect, it } from 'vitest'
import { nextChoice } from './useSelection'

const rows = [7, 4, 12, 25, 8].map((id) => ({ id }))
const click = { ctrlKey: false, metaKey: false, shiftKey: false }
const ctrl = { ...click, ctrlKey: true }
const shift = { ...click, shiftKey: true }

describe('project selection', () => {
  it('uses one item for a plain click, and toggles with Ctrl or Command', () => {
    const a = nextChoice(null, rows, 12, click)
    const b = nextChoice(a, rows, 7, ctrl)
    expect(b?.ids).toEqual(new Set([12, 7]))
    expect(a?.ids).toEqual(new Set([12]))
    expect(nextChoice(b, rows, 8, click)?.ids).toEqual(new Set([8]))
    const c = nextChoice(b, rows, 7, { ...click, metaKey: true })
    expect(c?.ids).toEqual(new Set([12]))
    expect(nextChoice(c, rows, 12, ctrl)).toBeNull()
  })
  it('follows the visible order in either direction and keeps the Shift anchor', () => {
    const a = nextChoice(null, rows, 12, click)
    const b = nextChoice(a, rows, 7, shift)
    expect(b?.ids).toEqual(new Set([7, 4, 12]))
    expect(nextChoice(b, rows, 8, shift)?.ids).toEqual(new Set([12, 25, 8]))
    const sorted = [7, 12, 4, 8, 25].map((id) => ({ id }))
    expect(nextChoice(b, sorted, 8, shift)?.ids).toEqual(new Set([12, 4, 8]))
  })
  it('combines disjoint selections, and safely restarts after removal of the anchor', () => {
    const first = nextChoice(null, rows, 7, click)
    const anchor = nextChoice(first, rows, 25, ctrl)
    const selection = nextChoice(anchor, rows, 8, { ...ctrl, shiftKey: true })
    expect(selection?.ids).toEqual(new Set([7, 25, 8]))
    expect(nextChoice(selection, rows.slice(0, 3), 4, shift)?.ids).toEqual(new Set([4]))
  })
})
