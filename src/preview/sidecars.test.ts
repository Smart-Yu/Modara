import { afterEach, describe, expect, it, vi } from 'vitest'
import { api } from '../native/bridge'
import { withTextures } from './sidecars'
import { parseModel, disposeTree, inspectModel } from './renderer'

vi.mock('../native/bridge', () => ({ api: { gltfPart: vi.fn() } }))

const vertices = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]).buffer
const document = {
  asset: { version: '2.0' },
  scene: 0,
  scenes: [{ nodes: [0] }],
  nodes: [{ mesh: 0 }],
  meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
  accessors: [
    { bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 0] },
  ],
  bufferViews: [{ buffer: 0, byteLength: 36 }],
  buffers: [{ uri: './网格/part%201.bin?v=1', byteLength: 36 }],
}
const data = new TextEncoder().encode(JSON.stringify(document)).buffer

afterEach(() => {
  vi.resetAllMocks()
  vi.unstubAllGlobals()
})
describe('local glTF preview', () => {
  it('loads a split triangle through Three and releases temporary URLs on return', async () => {
    vi.stubGlobal('ProgressEvent', class extends Event {})
    vi.mocked(api.gltfPart).mockResolvedValueOnce(vertices)
    const url = await withTextures(14, 'gltf', async (resources) => {
      const model = await parseModel(data, 'gltf', resources)
      expect(inspectModel(model).stats.triangles).toBe(1)
      disposeTree(model)
      return resources.paths.get(document.buffers[0].uri)!
    })
    expect(api.gltfPart).toHaveBeenCalledExactlyOnceWith(14, false, 0)
    expect(url).toMatch(/^blob:/)
    await expect(fetch(url)).rejects.toThrow()
  })
  it('resolves indexed image positions independently and reports unavailable images', async () => {
    vi.mocked(api.gltfPart)
      .mockResolvedValueOnce(vertices)
      .mockResolvedValueOnce(vertices)
      .mockRejectedValueOnce(new Error())
    await withTextures(15, 'glb', async (resources, issues) => {
      const images = [
        { bufferView: 0 },
        { uri: 'data:image/png;base64,AA==' },
        { uri: 'a/t.png' },
        { uri: 'b/t.png' },
        { uri: 'a/t.png' },
        { uri: 'missing.png' },
      ]
      await resources.prepare?.({ images })
      expect(resources.paths.get('a/t.png')).toMatch(/^blob:/)
      expect(resources.paths.get('a/t.png')).not.toBe(resources.paths.get('b/t.png'))
      expect(issues).toEqual(['missing.png'])
      expect(vi.mocked(api.gltfPart).mock.calls).toEqual([
        [15, true, 2],
        [15, true, 3],
        [15, true, 5],
      ])
    })
  })
  it('never fetches an untrusted URL and explains which geometry file is missing', async () => {
    vi.mocked(api.gltfPart).mockRejectedValue(new Error())
    const remote = vi.fn()
    vi.stubGlobal('fetch', remote)
    await expect(
      withTextures(1, 'gltf', async (resources) =>
        resources.prepare?.({ buffers: [{ uri: 'https://example.invalid/bad.bin', byteLength: 36 }] }),
      ),
    ).rejects.toThrow('bad.bin')
    expect(remote).not.toHaveBeenCalled()
  })
  it('can reopen a frozen copy without reading current files', async () => {
    vi.stubGlobal('ProgressEvent', class extends Event {})
    const url = URL.createObjectURL(new Blob([vertices]))
    try {
      const model = await parseModel(data, 'gltf', { paths: new Map([['网格/part 1.bin', url]]) })
      expect(inspectModel(model).stats.triangles).toBe(1)
      disposeTree(model)
      expect(api.gltfPart).not.toHaveBeenCalled()
    } finally {
      URL.revokeObjectURL(url)
    }
  })
})
