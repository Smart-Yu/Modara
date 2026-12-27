import { tr, phrase } from '../i18n'
import { api } from '../native/bridge'

export class MissingGeometry extends Error {
  constructor(readonly file: string) {
    super(file)
    this.name = 'MissingGeometry'
  }
  get description() {
    return phrase('geometry', { name: this.file || tr('外部文件') })
  }
}

export type TextureIssue = string | { key: '无法读取贴图信息' | '外部文件' }
export function issueText(issue: TextureIssue) {
  return typeof issue === 'string' ? issue : tr(issue.key)
}

type Entry = { uri?: string; byteLength?: number }
type Document = { buffers?: Entry[]; images?: Entry[] }
export type ModelResources = {
  paths: Map<string, string>
  prepare?: (doc: Document) => Promise<void>
}

const limit = 192 * 1024 * 1024
const blank = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=='

function fileLabel(uri: string) {
  const name = uri.split(/[?#]/)[0].replaceAll('\\', '/').split('/').pop() || ''
  try {
    return decodeURIComponent(name).slice(0, 120)
  } catch {
    return name.slice(0, 120)
  }
}

// Run once inside GLTFLoader, after it has decoded the JSON chunk. Embedded
// models incur no extra IPC. Only positions in the indexed file cross the bridge.
async function resolveGltf(
  doc: Document,
  id: number,
  paths: Map<string, string>,
  missing: TextureIssue[],
  signal?: AbortSignal,
) {
  let bytes = 0
  for (const image of [false, true]) {
    const entries = (image ? doc.images : doc.buffers) ?? []
    for (const [index, part] of entries.entries()) {
      const uri = part.uri
      if (!uri || /^data:/i.test(uri) || paths.has(uri)) continue
      signal?.throwIfAborted()
      const needed = image ? 0 : Number(part.byteLength)
      const valid = index < 128 && bytes < limit && needed >= 0 && bytes + needed <= limit
      const data = valid ? await api.gltfPart(id, image, index).catch(() => null) : null
      signal?.throwIfAborted()
      if (!data || data.byteLength + bytes > limit || (!image && data.byteLength !== needed)) {
        const name = fileLabel(uri)
        if (!image) throw new MissingGeometry(name)
        missing.push(name || { key: '外部文件' })
        paths.set(uri, blank)
        continue
      }
      bytes += data.byteLength
      paths.set(uri, URL.createObjectURL(new Blob([data])))
    }
  }
}

// The webview only receives verified image bytes from the indexed model. Never use FBX URLs directly.
export async function withTextures<T>(
  id: number | undefined,
  format: string,
  consume: (resources: ModelResources, missing: TextureIssue[]) => Promise<T>,
  signal?: AbortSignal,
) {
  const paths = new Map<string, string>(),
    missing: TextureIssue[] = []
  try {
    if (format === 'fbx' && id) {
      const info = await api.gameInfo(id).catch(() => null)
      if (!info) missing.push({ key: '无法读取贴图信息' })
      let bytes = 0
      for (const [i, tex] of (info?.textures ?? []).entries()) {
        if (tex.embedded) continue
        if (tex.missing || bytes >= 96 * 1024 * 1024) {
          missing.push(tex.name)
          continue
        }
        const buffer = await api.texture(id, i).catch(() => null)
        if (!buffer) {
          missing.push(tex.name)
          continue
        }
        const key = tex.name.toLowerCase()
        if (!paths.has(key)) {
          bytes += buffer.byteLength
          paths.set(key, URL.createObjectURL(new Blob([buffer])))
        }
      }
    }
    const resources: ModelResources = { paths }
    if (id && (format === 'glb' || format === 'gltf')) {
      resources.prepare = (doc) => resolveGltf(doc, id, paths, missing, signal)
    }
    return await consume(resources, missing)
  } finally {
    for (const url of paths.values()) if (url.startsWith('blob:')) URL.revokeObjectURL(url)
  }
}
