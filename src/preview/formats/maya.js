// Read a limited, declarative subset of Maya ASCII. Never evaluate MEL, plugins or referenced files.
import * as THREE from 'three'
const maxIndex = 2_000_000
const shortName = (value) => value?.split('|').at(-1)
const triple = (body) => body.trim().split(/\s+/).slice(-3).map(Number)
function checkedIndex(n) {
  if (!Number.isInteger(n) || n < 0 || n >= maxIndex) throw Error('Invalid Maya index')
  return n
}
function setArray(array, offset, width, body) {
  const fields = body
    .trim()
    .replace(/^-type\s+"[^"]+"\s*/, '')
    .trim()
    .split(/\s+/)
  if (!body.trim() || fields.length % width) return
  checkedIndex(offset + fields.length / width - 1)
  for (let i = 0; i < fields.length; i++) {
    const v = Number(fields[i])
    if (!Number.isFinite(v)) throw Error('Invalid coordinate')
    array[offset * width + i] = v
  }
}
function unpackFaces(node, body) {
  const tokens = body.trim().split(/\s+/)
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i] !== 'f') continue
    const n = Number(tokens[++i])
    if (!Number.isInteger(n) || n < 3 || n > 4096 || i + n >= tokens.length)
      throw Error('Invalid polygon')
    const face = []
    for (let j = 0; j < n; j++) {
      const edge = Number(tokens[++i])
      const index = checkedIndex(edge < 0 ? -1 - edge : edge)
      const v = checkedIndex(node.ed[index * 3 + (edge < 0 ? 1 : 0)])
      if (node.vt[v * 3] == null) throw Error('Missing vertex')
      face.push(v)
    }
    if (face.length === 3) node.indices.push(...face)
    else {
      // Project along the largest normal component before triangulating concave polygons.
      const points = face.map((v) => new THREE.Vector3().fromArray(node.vt, v * 3))
      const normal = new THREE.Vector3()
      for (let j = 0; j < n; j++)
        normal.add(new THREE.Vector3().crossVectors(points[j], points[(j + 1) % n]))
      const { x, y, z } = normal
      const axis = Math.max(Math.abs(x), Math.abs(y), Math.abs(z))
      const polygon = points.map((p) =>
        axis === Math.abs(z)
          ? new THREE.Vector2(p.x, p.y)
          : axis === Math.abs(y)
            ? new THREE.Vector2(p.x, p.z)
            : new THREE.Vector2(p.y, p.z),
      )
      for (const tri of THREE.ShapeUtils.triangulateShape(polygon, []))
        node.indices.push(...tri.map((j) => face[j]))
    }
    if (node.indices.length > maxIndex * 6) throw Error('Too many faces')
  }
}
export function parseMaya(source) {
  if (source.length > 96 * 1024 * 1024) throw Error('Maya ASCII too large')
  const root = new THREE.Group()
  const nodes = [],
    groups = new Map(),
    shaderFor = new Map(),
    assignments = new Map(),
    shaders = new Map()
  let current
  for (const line of source.replace(/^\s*\/\/[^\n]*/gm, '').split(';')) {
    const cmd = line.trim()
    if (cmd.startsWith('createNode ')) {
      const name = cmd.match(/(?:-n|-name)\s+"([^"]+)"/)?.[1]
      const type = cmd.split(/\s+/, 2)[1]
      const parent = cmd.match(/(?:-p|-parent)\s+"([^"]+)"/)?.[1]
      if (!name) {
        current = null
        continue
      }
      if (nodes.length >= 50000) throw Error('Too many Maya nodes')
      current = { name, type, parent, vt: [], ed: [], indices: [] }
      nodes.push(current)
      if (type === 'transform' || type === 'joint') {
        const group = new THREE.Group()
        group.name = name
        groups.set(name, group)
        const p = groups.get(parent) ?? groups.get(shortName(parent))
        if (p && p !== group) {
          let depth = 0
          for (let a = p; a; a = a.parent) if (++depth > 256) throw Error('Maya hierarchy too deep')
          p.add(group)
        } else root.add(group)
        current.group = group
      }
    } else if (cmd.startsWith('connectAttr')) {
      const [from, to] = Array.from(cmd.matchAll(/"([^"]+)"/g), (m) => m[1])
      if (!from || !to) continue
      const object = shortName(from.split('.')[0]),
        dest = shortName(to.split('.')[0])
      if (/\.(ss|surfaceShader)$/.test(to)) shaderFor.set(dest, object)
      if (/\.(iog|instObjGroups)/.test(from)) assignments.set(object, dest)
    } else if (cmd.startsWith('select ')) current = null
    else if (current && cmd.startsWith('setAttr')) {
      const attr = cmd.match(/"\.(\w+)(?:\[(\d+)(?::(\d+))?\])?"/)
      if (!attr) continue
      const body = cmd.slice(attr.index + attr[0].length).trim()
      const prop = attr[1]
      if (current.type === 'mesh') {
        if (prop === 'io' || prop === 'intermediateObject')
          current.hidden = /^(yes|true|1|on)$/.test(body)
        if (!['vt', 'ed', 'fc'].includes(prop)) continue
        const offset = checkedIndex(Number(attr[2] ?? 0))
        if (attr[3]) checkedIndex(Number(attr[3]))
        if (prop === 'fc') unpackFaces(current, body)
        else if (body) setArray(current[prop], offset, 3, body)
      } else if (current.group) {
        const vals = triple(body)
        if (vals.length !== 3 || vals.some((x) => !Number.isFinite(x))) continue
        if (prop === 't' || prop === 'translate') current.group.position.fromArray(vals)
        if (prop === 's' || prop === 'scale') current.group.scale.fromArray(vals)
        if (prop === 'r' || prop === 'rotate')
          current.group.rotation.set(...vals.map(THREE.MathUtils.degToRad), 'ZYX')
      } else if (['c', 'color', 'baseColor'].includes(prop)) {
        const vals = triple(body)
        if (vals.length === 3 && vals.every(Number.isFinite))
          shaders.set(current.name, new THREE.Color().fromArray(vals))
      }
    }
  }
  let count = 0
  for (const node of nodes) {
    if (node.type !== 'mesh' || node.hidden || !node.indices.length) continue
    const data = new Float32Array(node.vt)
    if (data.some((v) => !Number.isFinite(v))) throw Error('Invalid position')
    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.BufferAttribute(data, 3))
    geometry.setIndex(node.indices)
    geometry.computeVertexNormals()
    const color = shaders.get(shaderFor.get(assignments.get(node.name))) ?? 0xb3aca0
    const mesh = new THREE.Mesh(
      geometry,
      new THREE.MeshStandardMaterial({ color, roughness: 0.62, side: THREE.DoubleSide }),
    )
    mesh.name = node.name
    const parent = groups.get(node.parent) ?? groups.get(shortName(node.parent)) ?? root
    parent.add(mesh)
    count++
  }
  if (!count) throw Error('No static Maya mesh')
  root.updateMatrixWorld(true)
  return root
}
