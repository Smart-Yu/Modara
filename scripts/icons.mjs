// Run npm run icons with Chrome installed or set CHROME_PATH.
/* global Image, document */
import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { chromium } from 'playwright-core'

const file = (name) => new URL('../src-tauri/icons/' + name, import.meta.url)
const sizes = [16, 24, 32, 48, 64, 128, 256, 512, 1024]
const svg = await readFile(file('forma.svg'), 'utf8')
const browser = await chromium.launch({
  ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' }),
  headless: true,
})
let frames
try {
  const page = await browser.newPage()
  frames = await page.evaluate(
    async ({ svg, sizes }) => {
      const image = new Image()
      image.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg)
      await image.decode()
      const create = (n) => {
        const canvas = document.createElement('canvas')
        canvas.width = canvas.height = n
        const ctx = canvas.getContext('2d', { alpha: true })
        ctx.imageSmoothingEnabled = true
        ctx.imageSmoothingQuality = 'high'
        return ctx
      }
      const master = create(2048)
      master.drawImage(image, 0, 0, 2048, 2048)
      const data = {}
      for (const size of sizes) {
        const ctx = create(size)
        ctx.drawImage(master.canvas, 0, 0, size, size)
        const pixel = (x, y) => ctx.getImageData(x, y, 1, 1).data
        if (pixel(0, 0)[3] !== 0 || pixel(size / 2, size / 2)[3] !== 255)
          throw new Error('Unexpected alpha at ' + size)
        data[size] = ctx.canvas.toDataURL('image/png').split(',')[1]
      }
      return data
    },
    { svg, sizes },
  )
} finally {
  await browser.close()
}

const png = {}
for (const size of sizes) {
  const bytes = (png[size] = Buffer.from(frames[size], 'base64'))
  assert.equal(bytes.readUInt32BE(16), size)
  assert.equal(bytes.readUInt32BE(20), size)
  assert.equal(bytes[24], 8)
  assert.equal(bytes[25], 6, 'RGBA PNG required')
  await writeFile(file(size === 1024 ? 'forma.png' : 'forma-' + size + '.png'), bytes)
}

const windows = sizes.filter((n) => n <= 256)
const directory = Buffer.alloc(6 + 16 * windows.length)
directory.writeUInt16LE(1, 2)
directory.writeUInt16LE(windows.length, 4)
let offset = directory.length
windows.forEach((n, i) => {
  const entry = 6 + i * 16
  directory[entry] = directory[entry + 1] = n === 256 ? 0 : n
  directory.writeUInt16LE(1, entry + 4)
  directory.writeUInt16LE(32, entry + 6)
  directory.writeUInt32LE(png[n].length, entry + 8)
  directory.writeUInt32LE(offset, entry + 12)
  offset += png[n].length
})
const ico = Buffer.concat([directory, ...windows.map((n) => png[n])])
assert.equal(offset, ico.length)
await writeFile(file('forma.ico'), ico)

const chunk = (type, data) => {
  const header = Buffer.alloc(8)
  header.write(type, 0, 'ascii')
  header.writeUInt32BE(data.length + 8, 4)
  return Buffer.concat([header, data])
}
const mac = {
  icp4: 16,
  icp5: 32,
  icp6: 64,
  ic07: 128,
  ic08: 256,
  ic09: 512,
  ic10: 1024,
  ic11: 32,
  ic12: 64,
  ic13: 256,
  ic14: 512,
}
const icons = Object.entries(mac).map(([tag, n]) => chunk(tag, png[n]))
await writeFile(file('forma.icns'), chunk('icns', Buffer.concat(icons)))
console.log('Generated RGBA PNG sizes', sizes.join(', '), 'and Windows ICO / macOS ICNS')
