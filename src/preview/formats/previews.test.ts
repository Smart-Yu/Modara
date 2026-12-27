import { it, expect, describe } from 'vitest'
import { readFileSync } from 'node:fs'
import { parseMaya } from './maya'
import { parseModel, inspectModel, disposeTree } from '../renderer'
import { animationController, formatTime } from '../motion'
import * as THREE from 'three'
const source = (name: string) => readFileSync('assets/studio/' + name)
describe('local authoring previews', () => {
  it('uses vertices, oriented edges, transforms and polyFaces in Maya ASCII without running MEL', () => {
    const root = parseMaya(
      'createNode transform -n "box"; setAttr ".t" -type "double3" 4 5 6; createNode mesh -n "boxShape" -p "box";setAttr -s 4 ".vt[0:3]" 0 0 0 1 0 0 1 1 0 0 1 0;setAttr ".ed[0:3]" 0 1 0 1 2 0 2 3 0 0 3 0;setAttr ".fc[0]" -type "polyFaces" f 4 0 1 2 -4; python("ignored");',
    )
    const bounds = new THREE.Box3().setFromObject(root)
    expect(bounds.min.toArray()).toEqual([4, 5, 6])
    expect(bounds.max.toArray()).toEqual([5, 6, 6])
    expect(inspectModel(root).stats.triangles).toBe(2)
    expect(() => parseMaya('createNode mesh -n "bad"; setAttr ".vt[0:999999999999]" 1 2 3;')).toThrow()
    disposeTree(root)
  })
  it.each([
    ['ma', 'RedKnight.ma'],
    ['3ds', 'RedKnight.3ds'],
  ])('reads all surfaces of the original %s fixture', async (ext, name) => {
    const buf = source(name)
    const model = await parseModel(Uint8Array.from(buf).buffer, ext)
    const { stats } = inspectModel(model)
    expect(stats.meshes).toBe(11)
    expect(stats.triangles).toBe(9044)
    disposeTree(model)
  })
  it('rounds elapsed time across minute boundaries without ever displaying 60 seconds', () => {
    expect(formatTime(59.97)).toBe('1:00.0')
    expect(formatTime(62.56)).toBe('1:02.6')
    expect(formatTime(0)).toBe('0:00.0')
  })
  it('does not create motion for a static model, an empty track list, or a zero-duration take', () => {
    const rig = new THREE.Group()
    expect(animationController(rig).clips).toEqual([])
    rig.animations = [
      new THREE.AnimationClip('Unkeyed take', 2, []),
      new THREE.AnimationClip('Pose', 0, [new THREE.NumberKeyframeTrack('.position[x]', [0], [1])]),
    ]
    const motion = animationController(rig)
    motion.play(true)
    expect(motion.playing()).toBe(false)
    rig.add(new THREE.Mesh(new THREE.BoxGeometry()))
    expect(inspectModel(rig).stats.clips).toBe(0)
    disposeTree(rig)
    expect(motion.clips).toEqual([])
    motion.dispose()
  })
  it('advances time, scrubs, pauses, clamps, changes clips and stops at the end', () => {
    const rig = new THREE.Group()
    rig.animations = [
      new THREE.AnimationClip('Guard', 2, [
        new THREE.NumberKeyframeTrack('.position[x]', [0, 2], [0, 4]),
      ]),
      new THREE.AnimationClip('Salute', 1, [
        new THREE.NumberKeyframeTrack('.position[y]', [0, 1], [0, 2]),
      ]),
    ]
    const motion = animationController(rig)
    expect(motion.clips).toHaveLength(2)
    motion.seek(0.5)
    expect(rig.position.x).toBeCloseTo(1)
    motion.play(true)
    motion.speed(2)
    motion.update(0.25)
    expect(rig.position.x).toBeCloseTo(2)
    motion.play(false)
    motion.update(0.4)
    expect(rig.position.x).toBeCloseTo(2)
    motion.select(1)
    expect(motion.time()).toBe(0)
    motion.loop(false)
    motion.play(true)
    motion.update(0.8)
    expect(motion.time()).toBeCloseTo(1)
    expect(motion.playing()).toBe(false)
    motion.select(0)
    motion.seek(9)
    expect(motion.time()).toBe(2)
    motion.dispose()
  })
})
