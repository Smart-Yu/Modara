import { tr, subscribe } from '../i18n'
import { animationController, playableClips } from './motion'
import * as THREE from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js'

export const models = new Set(['glb', 'gltf', 'obj', 'stl', 'ply', 'fbx', 'ma', '3ds'])
export const images = new Set(['jpg', 'jpeg', 'png', 'webp', 'gif', 'avif', 'bmp', 'svg'])
const front = new THREE.Vector3(4, 2.6, 8).normalize()

export async function parseModel(data, format, resources = { paths: new Map() }) {
  const sidecars = resources.paths
  const manager = new THREE.LoadingManager()
  // Imported paths never resolve against the app or a remote host.
  manager.setURLModifier((path) => {
    if (/^(blob:|data:)/i.test(path)) return path
    // Only the exact object URLs resolved by Modara are eligible for local dependencies.
    if (format === 'gltf' || format === 'glb') {
      if (sidecars.has(path)) return sidecars.get(path)
      const key = decodeURIComponent(path.split(/[?#]/)[0])
        .replaceAll('\\', '/')
        .replace(/^([.][/])+/, '')
      if (!key.split('/').includes('..') && sidecars.has(key)) return sidecars.get(key)
    }
    throw new Error('External resource')
  })

  if (format === 'glb' || format === 'gltf') {
    const [{ GLTFLoader }, { MeshoptDecoder }] = await Promise.all([
      import('three/addons/loaders/GLTFLoader.js'),
      import('three/addons/libs/meshopt_decoder.module.js'),
    ])
    const loader = new GLTFLoader(manager).setMeshoptDecoder(MeshoptDecoder)
    if (resources.prepare) {
      loader.register((parser) => ({
        name: 'ModaraLocalFiles',
        beforeRoot: () => resources.prepare(parser.json),
      }))
    }
    const gltf = await loader.parseAsync(data, '')
    const scene = gltf.scene ?? gltf.scenes[0]
    scene.animations = gltf.animations
    return scene
  }
  if (format === 'ma') {
    const { parseMaya } = await import('./formats/maya')
    return parseMaya(new TextDecoder().decode(data))
  }
  if (format === '3ds') {
    const { TDSLoader } = await import('three/addons/loaders/TDSLoader.js')
    manager.setURLModifier(
      () => 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==',
    )
    const scene = new TDSLoader(manager).parse(data, '')
    scene.rotateX(-Math.PI / 2)
    return scene
  }
  if (format === 'fbx') {
    const { FBXLoader } = await import('three/addons/loaders/FBXLoader.js')
    // FBXLoader returns the geometry before its embedded textures finish decoding.
    const embedded = new Set()
    let pending
    manager.setURLModifier((path) => {
      if (path?.startsWith('blob:')) embedded.add(path)
      if (/^(blob:|data:)/i.test(path)) return path
      const key = path?.replaceAll('\\', '/').split('/').at(-1)?.toLowerCase()
      if (sidecars.has(key)) return sidecars.get(key)
      // Missing sidecar textures should not prevent viewing the geometry.
      return 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=='
    })
    manager.onStart = () => {
      pending = new Promise((resolve) => {
        manager.onLoad = resolve
      })
    }
    try {
      const model = new FBXLoader(manager).parse(data, '')
      await pending
      return model
    } finally {
      embedded.forEach((path) => URL.revokeObjectURL(path))
    }
  }
  if (format === 'obj') {
    const { OBJLoader } = await import('three/addons/loaders/OBJLoader.js')
    return new OBJLoader(manager).parse(new TextDecoder().decode(data))
  }

  const Loader =
    format === 'stl'
      ? (await import('three/addons/loaders/STLLoader.js')).STLLoader
      : (await import('three/addons/loaders/PLYLoader.js')).PLYLoader
  const geometry = new Loader(manager).parse(data)
  const vertexColors = !!geometry.attributes.color
  const color = vertexColors ? 0xffffff : 0xb3aca0
  if (format === 'ply' && !geometry.index) {
    return new THREE.Points(geometry, new THREE.PointsMaterial({ color, vertexColors, size: 0.009 }))
  }
  if (!geometry.attributes.normal) geometry.computeVertexNormals()
  return new THREE.Mesh(
    geometry,
    new THREE.MeshStandardMaterial({
      color,
      vertexColors,
      roughness: 0.58,
      side: THREE.DoubleSide,
    }),
  )
}

export function disposeTree(root) {
  const resources = new Set()
  root?.traverse((node) => {
    if (node.geometry) resources.add(node.geometry)
    if (node.skeleton) resources.add(node.skeleton)
    if (node.shadow) resources.add(node.shadow)
    for (const material of [node.material].flat()) {
      if (!material || resources.has(material)) continue
      resources.add(material)
      for (const value of Object.values(material)) {
        if (value?.isTexture) resources.add(value)
      }
    }
  })
  for (const resource of resources) {
    if (resource.isTexture) resource.image?.close?.()
    resource.dispose()
  }
}

function addStudio(scene, renderer, size) {
  const room = new RoomEnvironment()
  const pmrem = new THREE.PMREMGenerator(renderer)
  const environment = pmrem.fromScene(room, 0.04)
  room.dispose()
  pmrem.dispose()
  scene.environment = environment.texture
  scene.environmentIntensity = 0.54

  const light = new THREE.DirectionalLight(0xfff6ed, 1.95)
  light.position.set(-2.5, 7, 3.5)
  light.castShadow = true
  Object.assign(light.shadow.camera, { left: -4, right: 4, top: 4, bottom: -4, near: 1, far: 16 })
  light.shadow.camera.updateProjectionMatrix()
  light.shadow.mapSize.set(512, 512)
  light.shadow.radius = 7
  light.shadow.blurSamples = 12
  const rim = new THREE.DirectionalLight(0xe8f0ff, 1.15)
  rim.position.set(3, 4, -4)
  scene.add(light, rim, new THREE.HemisphereLight(0xfffefa, 0xe9dfd2, 0.44))
  renderer.shadowMap.enabled = true
  renderer.shadowMap.type = THREE.VSMShadowMap
  renderer.shadowMap.autoUpdate = false
  renderer.shadowMap.needsUpdate = true

  const floor = new THREE.Mesh(
    new THREE.PlaneGeometry(5, 5),
    new THREE.ShadowMaterial({ opacity: 0.17, color: 0x3e342d, depthWrite: false }),
  )
  floor.rotation.x = -Math.PI / 2
  floor.position.y = -size.y / 2 - 0.003
  floor.receiveShadow = true
  scene.add(floor)
  return environment
}

export function inspectModel(model) {
  model.updateMatrixWorld(true)
  const bounds = new THREE.Box3().setFromObject(model, true)
  const size = bounds.getSize(new THREE.Vector3())
  const scale = 2 / Math.max(size.x, size.y, size.z)
  if (!Number.isFinite(scale) || scale <= 0) throw new Error('Invalid model size')
  const scene = new THREE.Scene()
  const pivot = new THREE.Group()
  pivot.add(model)
  pivot.scale.setScalar(scale)
  pivot.position.copy(bounds.getCenter(new THREE.Vector3())).multiplyScalar(-scale)
  size.multiplyScalar(scale)
  scene.add(pivot)

  const stats = {
    triangles: 0,
    vertices: 0,
    meshes: 0,
    bones: 0,
    materials: 0,
    clips: playableClips(model).length,
    maps: 0,
  }
  const materials = new Set(),
    maps = new Set()
  const surfaces = new Map()
  model.traverse((node) => {
    if (node.isBone) stats.bones++
    const count = node.geometry?.attributes.position?.count
    if (!count) return
    const copies = node.isInstancedMesh ? node.count : 1
    stats.vertices += count * copies
    if (!node.isMesh) return
    stats.triangles += Math.floor((node.geometry.index?.count ?? count) / 3) * copies
    stats.meshes += copies
    for (const material of [node.material].flat()) {
      materials.add(material)
      if (material?.map?.image?.width > 1) maps.add(material.map)
    }
    surfaces.set(node, node.material)
    node.castShadow = true
  })
  stats.materials = materials.size
  stats.maps = maps.size
  if (!stats.vertices) throw new Error('Empty model')
  const camera = new THREE.PerspectiveCamera(32, 1, 0.01, 100)
  return { scene, size, camera, surfaces, stats }
}

// Fit all eight corners in the initial view. The interactive view reserves space for its toolbar.
function fitDistance(camera, size, w, h, inset = 0) {
  camera.setViewOffset(w, h, 0, inset / 2, w, h)
  const tan = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2))
  const tanX = tan * (w / h) * 0.84
  const tanY = tan * (1 - inset / h) * 0.84
  const view = new THREE.Matrix4().lookAt(front, new THREE.Vector3(), camera.up).invert()
  let distance = 0
  for (let i = 0; i < 8; i++) {
    const p = new THREE.Vector3(i & 1 ? 0.5 : -0.5, i & 2 ? 0.5 : -0.5, i & 4 ? 0.5 : -0.5)
    p.multiply(size).applyMatrix4(view)
    distance = Math.max(distance, p.z + Math.max(Math.abs(p.x) / tanX, Math.abs(p.y) / tanY))
  }
  return distance
}

function releaseRenderer(renderer) {
  renderer.dispose()
  renderer.forceContextLoss()
  renderer.domElement.remove()
}

export async function fetchModel(url, format, signal, resources = { paths: new Map() }) {
  const response = await fetch(url, { signal })
  if (!response.ok) throw new Error('Model not found')
  return parseModel(await response.arrayBuffer(), format, resources)
}

function drawModelPoster(context, model, w, h) {
  let scene, renderer, environment
  try {
    const prepared = inspectModel(model)
    scene = prepared.scene
    const { size, camera } = prepared
    renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true })
    renderer.toneMapping = THREE.NeutralToneMapping
    renderer.setSize(w, h, false)
    environment = addStudio(scene, renderer, size)
    camera.position.copy(front).multiplyScalar(fitDistance(camera, size, w, h))
    camera.lookAt(0, 0, 0)
    renderer.render(scene, camera)
    // Copy before yielding to the event loop so concurrent imports never retain multiple contexts.
    context.drawImage(renderer.domElement, 0, 0)
  } finally {
    disposeTree(scene ?? model)
    environment?.dispose()
    if (renderer) releaseRenderer(renderer)
  }
}

export async function makePoster(url, format, resources = { paths: new Map() }) {
  if (!url || (!models.has(format) && !images.has(format))) return null
  try {
    const canvas = document.createElement('canvas')
    const w = (canvas.width = 480)
    const h = (canvas.height = 360)
    const context = canvas.getContext('2d', { alpha: false })
    context.fillStyle = '#f3f2ef'
    context.fillRect(0, 0, w, h)
    if (images.has(format)) {
      const image = new Image()
      image.src = url
      await image.decode()
      const scale = Math.min(w / image.naturalWidth, h / image.naturalHeight)
      const width = image.naturalWidth * scale
      const height = image.naturalHeight * scale
      context.drawImage(image, (w - width) / 2, (h - height) / 2, width, height)
    } else {
      const model = await fetchModel(url, format, undefined, resources)
      drawModelPoster(context, model, w, h)
    }
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/webp', 0.9))
    return blob?.type === 'image/webp' ? blob : null
  } catch {
    return null
  }
}

export function mountModel(host, model, { paired = false, insetTools = true } = {}) {
  const { scene, size, camera, stats, surfaces } = inspectModel(model)
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true })
  let environment
  try {
    environment = addStudio(scene, renderer, size)
  } catch (error) {
    releaseRenderer(renderer)
    throw error
  }
  // A solid depth pass hides far-side edges. A single wireframe material by
  // itself makes dense meshes look like black silhouettes in small viewports.
  const clay = new THREE.MeshStandardMaterial({
    color: 0xb9d3cd,
    roughness: 0.8,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: 1,
    polygonOffsetUnits: 1,
  })
  const wire = new THREE.MeshBasicMaterial({
    wireframe: true,
    color: 0x15483e,
    transparent: true,
    opacity: 0.48,
    depthFunc: THREE.LessDepth,
    toneMapped: false,
  })
  let topology = false
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
  renderer.toneMapping = THREE.NeutralToneMapping
  const labelCanvas = () =>
    renderer.domElement.setAttribute('aria-label', tr('三维模型。拖动旋转，滚轮缩放，右键拖动平移。'))
  labelCanvas()
  const releaseLabel = subscribe(labelCanvas)
  host.appendChild(renderer.domElement)
  const controls = new OrbitControls(camera, renderer.domElement)
  controls.enableDamping = !paired
  controls.dampingFactor = 0.12
  controls.autoRotateSpeed = 1.6
  controls.minDistance = 0.12
  controls.maxDistance = 60
  let frame = 0
  let lastTime = 0
  let distance = 0

  const skeleton = stats.bones ? new THREE.SkeletonHelper(model) : null
  if (skeleton) {
    skeleton.visible = false
    skeleton.renderOrder = 10000
    skeleton.material.depthTest = false
    skeleton.material.depthWrite = false
    skeleton.material.toneMapped = false
    skeleton.material.vertexColors = false
    skeleton.material.color.set(0x00dbda)
    scene.add(skeleton)
  }
  const motion = animationController(model, () => {
    // Seeking and switching clips also move the mesh while playback is paused.
    renderer.shadowMap.needsUpdate = true
    invalidate()
  })
  // OrbitControls emits changes while damping or rotating. A still model needs no frame loop.
  function invalidate() {
    if (!frame) frame = requestAnimationFrame(render)
  }
  function render(time) {
    frame = 0
    const dt = lastTime ? Math.min((time - lastTime) / 1000, 0.15) : 0
    if (motion.playing()) motion.update(dt)
    controls.update(dt)
    lastTime = time
    renderer.render(scene, camera)
    if (topology) {
      // Reuse the skinned geometry and current bone transforms, without
      // drawing the studio background or allocating another copy of the mesh.
      renderer.autoClear = false
      try {
        surfaces.forEach((_, mesh) => {
          mesh.material = wire
        })
        renderer.render(model, camera)
      } finally {
        renderer.autoClear = true
        surfaces.forEach((_, mesh) => {
          mesh.material = clay
        })
      }
    }
  }

  function fit() {
    const w = host.clientWidth
    const h = host.clientHeight
    if (!w || !h) return
    renderer.setSize(w, h, false)
    const inset = insetTools ? Math.min(motion.clips.length ? 104 : 56, h * 0.32) : 0
    const next = fitDistance(camera, size, w, h, inset)
    if (distance) {
      camera.position
        .sub(controls.target)
        .multiplyScalar(next / distance)
        .add(controls.target)
    } else {
      camera.position.copy(front).multiplyScalar(next)
    }
    distance = next
    controls.position0.copy(front).multiplyScalar(distance)
    controls.update()
    invalidate()
  }
  controls.addEventListener('change', invalidate)
  // Normalize against each model's fitted viewing distance so differently scaled
  // exports rotate, pan and zoom in the same frame of reference.
  let matching = false
  function pose() {
    const scale = distance || 1
    return {
      eye: camera.position.clone().sub(controls.target).divideScalar(scale).toArray(),
      target: controls.target.clone().divideScalar(scale).toArray(),
    }
  }
  function matchPose(next) {
    if (!distance) return
    matching = true
    try {
      controls.target.fromArray(next.target).multiplyScalar(distance)
      camera.position.fromArray(next.eye).multiplyScalar(distance).add(controls.target)
      controls.update()
      invalidate()
    } finally {
      matching = false
    }
  }
  // HUD listeners also need the pose received from the paired canvas.
  function onView(listener, includeMirrored = false) {
    const change = () => {
      if (distance && (!matching || includeMirrored)) listener(pose())
    }
    controls.addEventListener('change', change)
    return () => controls.removeEventListener('change', change)
  }
  const observer = new ResizeObserver(fit)
  observer.observe(host)
  fit()
  function setWireframe(enabled) {
    topology = enabled
    surfaces.forEach((material, mesh) => {
      mesh.material = enabled ? clay : material
    })
    invalidate()
  }
  return {
    stats,
    setWireframe,
    motion,
    pose,
    matchPose,
    onView,
    showBones(enabled) {
      if (skeleton) skeleton.visible = enabled
      invalidate()
    },
    rotate(enabled) {
      controls.autoRotate = enabled
      invalidate()
    },
    reset() {
      controls.autoRotate = false
      controls.reset()
      invalidate()
    },
    dispose() {
      releaseLabel()
      motion.dispose()
      observer.disconnect()
      controls.removeEventListener('change', invalidate)
      controls.dispose()
      setWireframe(false)
      cancelAnimationFrame(frame)
      clay.dispose()
      wire.dispose()
      disposeTree(scene)
      environment.dispose()
      releaseRenderer(renderer)
    },
  }
}
