import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import {
  copyFileSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statfsSync,
  writeFileSync,
} from 'node:fs'
import { cpus, release, totalmem } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium } from 'playwright-core'

const repo = realpathSync(join(import.meta.dirname, '..'))
const build = join(repo, '.build')
const count = 10_000
const project = 'PerfModels'
const motifs = ['石桥', '灯塔', '花盆', '机甲', '木门', '战车', '水壶', '雕像', '飞船', '长椅']
const queries = [
  ['石桥', 1000],
  ['part-0276', 1],
  ['边界79', 79],
  ['空集甲', 0],
  ['网格', count],
  ['part-893', 10],
  ['灯塔 part-12', 100],
  ['Part-9999', 1],
  ['.obj', count],
  ['空集乙', 0],
  ['战车', 1000],
  ['part-424', 10],
  ['part-011', 10],
  ['空集丙', 0],
  ['边界80', 80],
  ['PART-', count],
  ['水壶 part-6567', 1],
  ['木门', 1000],
  ['PART-72', 100],
  ['网格 obj', count],
  ['机甲', 1000],
  ['part-0000', 1],
  ['空集丁', 0],
  ['长椅 part-987', 10],
  ['飞船', 1000],
  ['空集戊', 0],
  ['part-312', 10],
  ['边界81', 81],
  ['_part-', count],
  ['part-7481', 1],
]

function modelName(n) {
  const mark = [79, 80, 81].find((limit, i) => Math.floor(n / 100) === 29 + i * 10 && n % 100 < limit)
  return (
    '网格_' +
    motifs[Math.floor(n / 1000)] +
    '_part-' +
    String(n).padStart(4, '0') +
    (mark ? '_边界' + mark : '')
  )
}

function percentile(samples, p) {
  return samples.toSorted((a, b) => a - b)[Math.ceil(p * samples.length) - 1]
}

function guardDir(dir) {
  assert(lstatSync(dir).isDirectory() && realpathSync.native(dir) === dir, 'Unsafe directory: ' + dir)
}

function guardScratch(dir) {
  assert.equal(dirname(dir), build)
  assert.match(basename(dir), /^perf-[a-f0-9]{32}$/)
  guardDir(build)
  guardDir(dir)
}

function selfTest() {
  assert.equal(percentile([2, 1, 3], 0.95), 3)
  assert.equal(
    percentile(
      Array.from({ length: 30 }, (_, i) => 30 - i),
      0.95,
    ),
    29,
  )
  assert.equal(queries.length, 30)
  assert.equal(new Set(queries.map(([term]) => term.toLowerCase())).size, queries.length)
  const names = Array.from({ length: count }, (_, i) => modelName(i))
  const cases = queries.map(([query, hits]) => {
    const matches = names.filter((name) =>
      query
        .toLowerCase()
        .split(' ')
        .every((word) => (name + '.obj').toLowerCase().includes(word)),
    )
    assert.equal(matches.length, hits, query)
    return hits
  })
  for (const n of [0, 1, 10, 79, 80, 81, 100, 1000, count]) assert(cases.includes(n))
  assert.throws(() => guardScratch(join(build, 'anything')))
  assert.throws(() => guardScratch(join(repo, 'perf-' + '0'.repeat(32))))
}

// Tiny, valid geometry and material payloads. One normal file per entry, no links or DB injection.
function fixtures(folder, materials) {
  mkdirSync(folder)
  const start = performance.now()
  const obj = 'v 0 0 0\nv 1 0 0\nv 0 1 0\nv 0 0 1\nf 1 3 2\nf 1 2 4\nf 2 3 4\nf 1 4 3\n'
  const mtl = 'newmtl white\nKd 1 1 1\n'
  for (let n = 0; n < count + materials; n++) {
    const dir = join(folder, 'set' + String(Math.floor(n / 1000)).padStart(2, '0'))
    if (n % 1000 === 0) mkdirSync(dir)
    const model = n < count
    const name = model ? modelName(n) + '.obj' : 'material-' + n + '.mtl'
    writeFileSync(join(dir, name), model ? obj : mtl, { flag: 'wx' })
  }
  return {
    models: count,
    materials,
    payloadBytes: count * obj.length + materials * mtl.length,
    generationMs: performance.now() - start,
  }
}

function checkIndex(work, materials) {
  const home = join(work, 'Forma-data')
  guardDir(home)
  const file = join(home, 'forma.sqlite')
  assert(lstatSync(file).isFile() && realpathSync.native(file) === file)
  const db = new DatabaseSync(file, { readOnly: true })
  try {
    const totals = db
      .prepare(
        "SELECT COUNT(*) AS files, SUM(format='obj') AS models, SUM(format='mtl') AS materials, SUM(missing) AS missing FROM models",
      )
      .get()
    assert.deepEqual({ ...totals }, { files: count + materials, models: count, materials, missing: 0 })
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM folder_models').get().n, totals.files)
    assert.equal(db.prepare('SELECT path FROM folders WHERE offline=0').get().path, join(work, project))
    const edges = [modelName(0), modelName(count - 1)]
    if (materials) edges.push('material-10000', 'material-99999')
    for (const name of edges)
      assert(db.prepare('SELECT id FROM models WHERE name=?').get(name), 'Missing ' + name)
    return { ...totals, edges }
  } finally {
    db.close()
  }
}

// Start in the WebView capture phase. Driver scheduling and CDP replies never enter the query clock.
async function measure(page, mode, action, query = '', hits = count) {
  await page.evaluate(
    ({ mode, query, hits, project }) => {
      const { document, requestAnimationFrame } = globalThis
      let finish
      globalThis.perfSample = new Promise((resolve) => {
        finish = resolve
      })
      const event = { import: 'submit', search: 'input', refresh: 'keydown' }[mode]
      const words = query.toLowerCase().split(' ')
      function begin(e) {
        if (mode === 'search' && (!e.target.matches('.lookup input') || e.target.value !== query)) return
        if (mode === 'refresh' && e.key !== 'F5') return
        document.removeEventListener(event, begin, true)
        const start = e.timeStamp
        const dispatchMs = performance.now() - start
        function ready() {
          const text = (s) => document.querySelector(s)?.textContent
          if (text('h1') !== project || !text('footer .total')?.startsWith(hits + ' 项资产'))
            return false
          if (mode === 'refresh' && text('.toast') !== '索引已更新') return false
          if (mode === 'search' && text('.result-count') !== String(hits)) return false
          const names = Array.from(
            document.querySelectorAll('.gallery article .name'),
            (el) => el.textContent,
          )
          if (!hits) return !names.length && text('.empty h2') === '没有找到匹配的模型'
          if (names.length !== Math.min(80, hits) || new Set(names).size !== names.length) return false
          return names.every((name) =>
            words.every((word) => (name + '.obj').toLowerCase().includes(word)),
          )
        }
        function frame() {
          if (!ready()) return requestAnimationFrame(frame)
          const domMs = performance.now() - start
          requestAnimationFrame(() => {
            const ms = performance.now() - start
            if (!ready()) return requestAnimationFrame(frame)
            finish({
              query,
              hits,
              dispatchMs,
              domMs,
              ms,
              start,
              trusted: e.isTrusted,
              first: document.querySelector('.gallery .name')?.textContent ?? null,
              mounted: document.querySelectorAll('.gallery article').length,
            })
          })
        }
        requestAnimationFrame(frame)
      }
      document.addEventListener(event, begin, true)
    },
    { mode, query, hits, project },
  )
  await action()
  let timer
  const sample = await Promise.race([
    page.evaluate(() => globalThis.perfSample),
    new Promise((_, reject) => {
      timer = setTimeout(
        () => reject(Error('No valid result: ' + mode + ' ' + query)),
        mode === 'search' ? 15_000 : 240_000,
      )
    }),
  ]).finally(() => clearTimeout(timer))
  if (mode === 'search') assert.equal(sample.trusted, true)
  assert(sample.ms > 0 && sample.domMs >= 0 && sample.dispatchMs >= 0)
  return sample
}

// Posters are generated serially. Track the images actually in view, independently of query timing.
async function posters(page, start) {
  return page.evaluate(
    (start) =>
      new Promise((resolve) => {
        const { document, requestAnimationFrame } = globalThis
        const deadline = performance.now() + 30_000
        let firstMs = null
        function tick() {
          const bounds = document.querySelector('.catalog-body .scroll').getBoundingClientRect()
          const visible = [...document.querySelectorAll('.gallery .poster')].filter((card) => {
            const r = card.getBoundingClientRect()
            return r.top < bounds.bottom && r.bottom > bounds.top && r.width > 0
          })
          const loaded = visible.filter((el) => el.querySelector('img')?.naturalWidth > 0).length
          const ms = performance.now() - start
          if (loaded && firstMs === null) firstMs = ms
          const done = loaded > 0 && loaded === visible.length
          if (done || performance.now() >= deadline)
            resolve({ visible: visible.length, loaded, firstMs, allMs: done ? ms : null })
          else requestAnimationFrame(tick)
        }
        tick()
      }),
    start,
  )
}

async function connect(profile, child) {
  // Chromium chooses an unused loopback port and publishes a private browser id in this new profile.
  for (let i = 0; i < 300; i++) {
    assert(child.pid && child.exitCode === null, 'Client exited during startup')
    let lines
    try {
      lines = readFileSync(join(profile, 'EBWebView', 'DevToolsActivePort'), 'utf8')
        .trim()
        .split(/\r?\n/)
    } catch (e) {
      if (e.code !== 'ENOENT') throw e
    }
    if (lines?.length === 2) {
      assert.match(lines[0], /^\d{1,5}$/)
      assert.match(lines[1], /^\/devtools\/browser\/[a-f0-9-]+$/)
      return chromium.connectOverCDP('ws://127.0.0.1:' + lines[0] + lines[1], { timeout: 15_000 })
    }
    await delay(100)
  }
  throw Error('No DevToolsActivePort in the dedicated WebView2 profile')
}

async function withClient(work, restart, report, run) {
  const profile = join(work, restart ? 'webview-restart' : 'webview')
  const start = performance.now()
  const child = spawn(
    join(work, 'Modara.exe'),
    restart ? ['--portable'] : ['--portable', join(work, project)],
    {
      cwd: work,
      windowsHide: true,
      stdio: 'ignore',
      env: {
        ...process.env,
        TEMP: work,
        TMP: work,
        MODARA_TEST_PROFILE: profile,
        WEBVIEW2_USER_DATA_FOLDER: profile,
        WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:
          '--remote-debugging-address=127.0.0.1 --remote-debugging-port=0 --disable-backgrounding-occluded-windows --disable-renderer-backgrounding --disable-background-timer-throttling',
      },
    },
  )
  let browser
  const exit = once(child, 'exit')
  try {
    browser = await connect(profile, child)
    report.webview = browser.version()
    let page
    for (let i = 0; i < 200 && !page; i++) {
      page = browser
        .contexts()
        .flatMap((c) => c.pages())
        .find((p) => /^https?:\/\/tauri\.localhost\//.test(p.url()))
      if (!page) await delay(100)
    }
    assert(page, 'No local client page')
    page.on('pageerror', (e) => report.errors.push(e.message))
    page.setDefaultTimeout(60_000)
    const home = page.getByRole('button', { name: '打开项目 ' + project, exact: true })
    const confirm = page.getByRole('button', { name: '确认导入', exact: true })
    await (restart ? home : confirm).waitFor()
    report[restart ? 'indexedStartupMs' : 'emptyStartupMs'] = performance.now() - start
    await page.setViewportSize({ width: 1390, height: 895 })
    // The app starts a background scan 950ms after opening the catalog.
    await delay(1500)
    if (restart) await home.click()
    else await page.getByRole('radio', { name: '通用三维' }).check()
    try {
      await run(page, confirm)
    } catch (e) {
      console.error(
        (
          await page
            .locator('main')
            .innerText({ timeout: 2500 })
            .catch(() => '')
        ).slice(-360),
      )
      throw e
    }
  } finally {
    await browser?.close().catch(() => {})
    const stoppedByHarness = child.exitCode === null && child.kill()
    const [code, signal] = await exit
    ;(report.processes ??= []).push({ restart, stoppedByHarness, code, signal })
    assert(stoppedByHarness, 'Test client exited before harness shutdown')
  }
}

async function benchmark(exe, scenario) {
  mkdirSync(build, { recursive: true })
  guardDir(build)
  const scratch = join(build, 'perf-' + randomUUID().replaceAll('-', ''))
  mkdirSync(scratch)
  guardScratch(scratch)
  const work = join(scratch, 'run')
  mkdirSync(work)
  guardDir(work)
  const output = join(scratch, 'report.json')
  const report = {
    scenario,
    date: new Date().toISOString(),
    windows: release(),
    arch: process.arch,
    node: process.version,
    cpu: cpus()[0].model,
    threads: cpus().length,
    ramGiB: totalmem() / 2 ** 30,
    errors: [],
    samples: [],
  }
  const save = () => writeFileSync(output, JSON.stringify(report, null, 2) + '\n')
  console.log('Report:', output)
  try {
    const info = statfsSync(work)
    assert(info.bavail * info.bsize > 2 * 2 ** 30, 'Less than 2 GiB of free space')
    const binary = join(work, 'Modara.exe')
    copyFileSync(exe, binary)
    const image = readFileSync(binary)
    assert(image.includes('MODARA_TEST_PROFILE'), 'Rebuild Modara for hidden checks')
    report.sha256 = createHash('sha256').update(image).digest('hex')
    const materials = scenario === 'stress' ? 90_000 : 0
    report.fixture = fixtures(join(work, project), materials)
    console.log('Generated:', report.fixture)
    save()
    await withClient(work, false, report, async (page, confirm) => {
      report.import = await measure(page, 'import', () => confirm.click())
      report.posters = await posters(page, report.import.start)
      report.index = checkIndex(work, materials)
      console.log('Import (ms):', report.import.ms, 'Posters:', report.posters)
      save()
      if (materials) {
        await page.locator('button[title^="刷新索引"]:enabled').waitFor()
        report.refresh = await measure(page, 'refresh', () => page.keyboard.press('F5'))
        report.refreshedIndex = checkIndex(work, materials)
        console.log('Refresh (ms):', report.refresh.ms)
      }
    })
    if (!materials) {
      await withClient(work, true, report, async (page) => {
        await page
          .locator('footer .total')
          .filter({ hasText: count + ' 项资产' })
          .waitFor()
        await page.locator('button[title^="刷新索引"]:enabled').waitFor()
        assert.deepEqual(checkIndex(work, 0), report.index)
        const search = page.locator('main .lookup input')
        for (const [query, hits] of queries) {
          const sample = await measure(page, 'search', () => search.fill(query), query, hits)
          report.samples.push(sample)
          console.log(query, hits, sample.ms)
          save()
          await delay(250)
        }
        const values = report.samples.map((s) => s.ms)
        const p95 = percentile(values, 0.95)
        report.summary = {
          n: values.length,
          p50: percentile(values, 0.5),
          p95,
          max: Math.max(...values),
          targetMs: 300,
          pass: p95 <= 300,
        }
        console.log('Search (ms):', report.summary)
      })
    }
    assert.deepEqual(report.errors, [])
    report.complete = true
    return report
  } catch (e) {
    report.failure = String(e)
    throw e
  } finally {
    save()
    guardScratch(scratch)
    guardDir(work)
    assert.equal(work, join(scratch, 'run'))
    rmSync(work, { recursive: true, maxRetries: 8, retryDelay: 250 })
    console.log('Removed generated files:', work)
  }
}

selfTest()
const [, , mode, exe] = process.argv
if (mode === '--self-test') console.log('PASS query fixtures, nearest-rank P95 and scratch restrictions')
else {
  assert.equal(process.platform, 'win32')
  assert(['search', 'stress', 'all'].includes(mode))
  assert(/\.exe$/i.test(exe) && lstatSync(exe).isFile())
  for (const scenario of mode === 'all' ? ['search', 'stress'] : [mode]) {
    const result = await benchmark(exe, scenario)
    if (result.summary && !result.summary.pass) process.exitCode = 1
  }
}
