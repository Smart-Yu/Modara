import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFile, readFile, writeFile, mkdir, readdir, rename } from 'node:fs/promises'
import { join, dirname, resolve, basename, relative } from 'node:path'
import assert from 'node:assert/strict'

const digest = async (file) =>
  createHash('sha256')
    .update(await readFile(file))
    .digest('hex')
const parse = async (file) => JSON.parse(await readFile(file, 'utf8'))
function verifyLocal(root, path) {
  assert.ok(
    path &&
      relative(root, path) &&
      !relative(root, path).startsWith('..') &&
      resolve(path)
        .toLowerCase()
        .startsWith(resolve(root).toLowerCase() + '\\'),
    path,
  )
  return path
}
async function checkReceiver(base, first, second) {
  const project = join(base, '测试 Godot')
  await mkdir(project)
  await writeFile(join(project, 'project.godot'), 'config_version=5\n')
  const sync = (path, dry) =>
    JSON.parse(
      execFileSync(
        'python',
        [
          '-I',
          join(path, 'import_project.py'),
          '--project',
          project,
          '--sync',
          ...(dry ? ['--dry-run'] : []),
        ],
        { encoding: 'utf8' },
      ),
    )
  const a = sync(first, true)
  assert.equal(a.dryRun, true)
  assert.deepEqual(await readdir(project), ['project.godot'])
  const installed = sync(first, false)
  assert.equal(installed.status, a.status)
  assert.equal(sync(first, false).status, 'unchanged')
  assert.equal(sync(second, true).status, 'update')
  const updated = sync(second, false)
  assert.equal(updated.status, 'update')
  assert.equal(updated.entry, installed.entry)
  assert.equal(sync(second, false).status, 'unchanged')
  assert.throws(
    () => sync(first, false),
    (e) => e.status === 2 && JSON.parse(String(e.stdout)).status === 'conflict',
  )
  console.log(
    'PASS actual receiver dry-run, install, idempotent, update at stable path and prevent downgrade',
  )
}
export async function checkLifecycle({ page, mode, snap, until, folder, nav, cards, waitForTitle }) {
  const base = dirname(folder)
  assert.match(basename(base), /^verify-[0-9a-f]{32}$/)
  const dbRoot = join(base, 'Forma-data')
  const spec = await parse('assets/studio.json')
  const asset = spec.assets[0]
  const map = asset.files.find((f) => f.role === 'texture')
  const tex = verifyLocal(dbRoot, join(dbRoot, '示例项目', spec.name, map.path))
  const destA = '室内演示',
    destB = '展示样片'
  const oldHash = await digest(join('assets', map.source))
  const nextImage = 'assets/knight/T_Knight_ORM.png'
  const newHash = await digest(nextImage)
  assert.notEqual(oldHash, newHash)
  const size = (width = 1410, height = 897) => page.setViewportSize({ width, height })
  const at = (s) => page.locator(s)
  const button = (where, name) => where.getByRole('button', { name, exact: true })
  const dialog = at('.fd-dialog')
  const history = at('.history-layer')
  const library = at('.library-layer')
  const live = () => button(dialog, '版本记录').click()
  const closeHistory = async () => {
    await button(history, '关闭版本记录').click()
    await history.waitFor({ state: 'hidden' })
  }
  const closeDetail = async () => {
    await button(dialog, '关闭').click()
    await dialog.waitFor({ state: 'hidden' })
  }
  const closeLibrary = async () => {
    await button(library, '关闭资产库').click()
    await library.waitFor({ state: 'hidden' })
  }
  const goto = async (name) => {
    await nav(name)
    await waitForTitle(name)
  }
  const create = async (name, workflow) => {
    await goto('项目首页')
    await button(page, '新建项目').first().click()
    const p = at('.project-dialog')
    await p.getByRole('radio', { name: workflow }).check()
    await p.getByLabel('项目名称', { exact: true }).fill(name)
    await button(p, '创建项目').click()
    await waitForTitle(name)
  }
  const entry = (where, number) => where.locator('.md-entry').filter({ hasText: number })
  const viewChip = at('.md-chip').filter({ hasText: '贴图检索' })
  const openStudio = async () => {
    await goto(spec.name)
    await viewChip.locator('button').first().click()
    await until(async () => (await cards.count()) === 1)
    await cards.first().locator('.picture').dblclick()
    await dialog.waitFor()
  }
  const version = async (tag, note) => {
    await history.getByRole('textbox', { name: '版本说明' }).fill(note)
    await button(history, '保存版本').click()
    await entry(history, tag).waitFor()
    await history.locator('.md-description').filter({ hasText: note }).waitFor()
    await button(history, '加入资产库').click()
    await button(history, '移出资产库').waitFor()
    assert.doesNotMatch(await history.innerText(), /审批|审核|负责人|工单|预算|修订号/)
  }
  const publish = async (number, expected) => {
    const d = at('.delivery')
    await button(history, '交付此版本').click()
    await button(d, 'Godot').click()
    await d.locator('.delivery-review li').first().waitFor()
    await button(d, '生成交付包').click()
    await button(d, '完成').waitFor()
    const path = verifyLocal(
      join(dbRoot, 'Deliveries'),
      await d.locator('.delivery-done code').innerText(),
    )
    const info = await parse(join(path, 'manifest.json'))
    assert.equal(info.versionNumber, number)
    assert.equal(info.target, 'godot')
    assert.match(info.libraryId, /^[0-9a-f]{32}$/)
    assert.ok(info.versionId > 0)
    assert.ok(!('stage' in info || 'owner' in info || 'revision' in info))
    const map = info.files.find((f) => f.path.endsWith('.png'))
    assert.equal(map.sha256, expected)
    assert.equal(await digest(verifyLocal(path, join(path, map.path))), expected)
    await button(d, '完成').click()
    await d.waitFor({ state: 'hidden' })
    return path
  }
  const inspectCopy = async (name, hash) => {
    await dialog.locator('.asset-header span').filter({ hasText: name }).waitFor()
    const path = verifyLocal(
      join(dbRoot, 'Reused'),
      await dialog.getByLabel('完整路径', { exact: true }).inputValue(),
    )
    await dialog
      .locator('.asset-file')
      .filter({ hasText: basename(map.path) })
      .click()
    const linked = verifyLocal(
      join(dbRoot, 'Reused'),
      await dialog.getByLabel('完整路径', { exact: true }).inputValue(),
    )
    assert.notEqual(linked, path)
    assert.equal(await digest(linked), hash)
    await closeDetail()
    return linked
  }
  const copy = async (name) => {
    await library.getByLabel('目标项目').selectOption({ label: name })
    await button(library, '创建独立副本').click()
    return await inspectCopy(name, oldHash)
  }
  const openLibrary = async () => {
    await nav('资产库')
    await library.locator('.md-entry').first().waitFor()
  }
  const noOverflow = async () => {
    const bad = await page
      .locator(
        '.md-sheet :is(.md-bar,.md-center,.md-tools,.md-playbar,.md-actions,.md-info,.md-metrics,.md-time)',
      )
      .evaluateAll((nodes) =>
        nodes
          .filter((el) => el.scrollWidth > el.clientWidth + 2)
          .map((n) => [n.className, n.clientWidth, n.scrollWidth]),
      )
    assert.deepEqual(bad, [])
  }
  await size()
  await waitForTitle('项目首页')
  if (mode === 'lifecycle-restart') {
    await openStudio()
    await live()
    assert.match(await history.locator('.md-description').innerText(), /只更新外部贴图/)
    await entry(history, 'V01').click()
    assert.match(await history.locator('.md-description').innerText(), /首版保留/)
    await history.locator('.md-log-switch').click()
    await until(async () => (await history.locator('.md-event').count()) === 2)
    await snap('history-log')
    await closeHistory()
    await closeDetail()
    await openLibrary()
    assert.equal(await library.locator('.md-entry').count(), 2)
    for (const [name, tag] of [
      [destA, 'V02'],
      [destB, 'V01'],
    ]) {
      assert.match(
        await library.locator('.md-event').filter({ hasText: name }).innerText(),
        new RegExp(tag),
      )
    }
    await closeLibrary()
    await button(page, '编辑筛选 贴图检索').click()
    await button(at('.md-save-dialog'), '移除筛选').click()
    await viewChip.waitFor({ state: 'hidden' })
    assert.equal(await cards.count(), 1)
    console.log('PASS real restart: saved query, notes, two delivery records and pinned projects')
    return
  }

  await create(destA, '建筑可视化')
  await create(destB, '通用三维')
  await goto(spec.name)
  const search = at('main .lookup input')
  await search.fill(basename(map.path))
  await until(async () => (await cards.count()) === 1)
  await button(page, '保存筛选').click()
  await page.getByLabel('筛选名称').fill('贴图检索')
  await button(at('.md-save-dialog'), '保存').click()
  await viewChip.waitFor()
  await search.fill('')
  await until(async () => (await cards.count()) === spec.assets.length)
  await viewChip.locator('button').first().click()
  await until(async () => (await cards.count()) === 1)
  await snap('saved-search')
  await cards.first().locator('.picture').dblclick()
  await dialog
    .locator('.asset-file')
    .filter({ hasText: basename(map.path) })
    .click()
  await button(dialog, '查看使用位置').click()
  await dialog.locator('.texture-uses-list button').filter({ hasText: asset.name }).waitFor()
  assert.equal(await dialog.locator('.texture-uses-list button').count(), 1)
  await snap('texture-references')
  await live()
  await history.locator('canvas').first().waitFor()
  await version('V01', '首版保留 · 统一导出')
  await button(history, '版本对比').click()
  await until(async () => (await history.locator('.md-angle').count()) === 2)
  await until(
    async () => (await history.locator('.md-metrics').filter({ hasText: '9,044' }).count()) === 2,
  )
  const angles = history.locator('.md-angle')
  const first = await angles.first().innerText()
  const rect = await history.locator('canvas').first().boundingBox()
  const x = rect.x + rect.width / 2,
    y = rect.y + rect.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + 63, y + 11, { steps: 12 })
  await page.mouse.up()
  await until(
    async () =>
      (await angles.first().innerText()) !== first &&
      (await angles.first().innerText()) === (await angles.last().innerText()),
  )
  await button(history, '播放动作').click()
  await until(async () => Number(await history.getByLabel('动作进度').inputValue()) > 0.08)
  await button(history, '暂停动作').click()
  await button(history, '显示线框').click()
  await noOverflow()
  await snap('compare-wire')
  await size(900, 610)
  await until(async () => (await history.boundingBox()).width < 900)
  await noOverflow()
  await snap('compare-small')
  await size()
  await button(history, '结束对比').click()
  await button(history, '查看资产库').click()
  await library.locator('canvas').waitFor()
  await library.getByLabel('搜索资产库').fill('不存在的资产')
  await library.getByText('没有匹配的资产').waitFor()
  await library.getByLabel('搜索资产库').fill('首版保留')
  await size(900, 610)
  await library.locator('.md-time .md-entry').waitFor()
  await noOverflow()
  await size()
  const copyA = await copy(destA)
  await openLibrary()
  const copyB = await copy(destB)
  assert.notEqual(copyA, copyB)
  console.log('PASS save, library reuse twice, query and actual camera + motion synchronization')
  await goto('项目首页')
  assert.equal(await digest(tex), oldHash)
  await copyFile(nextImage, tex)
  await at('.md-alert-row').filter({ hasText: asset.name }).waitFor()
  await snap('changed-home')
  await button(page, '查看变化').click()
  await history
    .locator('.md-changes')
    .filter({ hasText: basename(map.path) })
    .waitFor()
  assert.equal(await history.locator('.md-changes > div').count(), 1)
  await button(history, '恢复为副本').click()
  const restore = history.locator('.md-under .md-path')
  await restore.waitFor()
  const restored = verifyLocal(join(dbRoot, 'Restored'), await restore.getAttribute('title'))
  const restoredMap = (await readdir(restored, { recursive: true })).find(
    (p) => basename(p) === basename(map.path),
  )
  assert.equal(await digest(join(restored, restoredMap)), oldHash)
  assert.equal(await digest(tex), newHash)
  const package1 = await publish(1, oldHash)
  await button(history, '保存新版本').click()
  await version('V02', '只更新外部贴图')
  const package2 = await publish(2, newHash)
  await button(history, '版本对比').click()
  await history.getByLabel('选择对照版本').selectOption({ label: 'V01' })
  await until(async () => (await history.locator('.md-angle').count()) === 2)
  assert.equal(await history.locator('.md-compare-diff .md-changes > div').count(), 1)
  assert.match(await history.locator('.md-compare-diff').innerText(), /内容变化/)
  await noOverflow()
  await snap('versions')
  for (const pane of await history.locator('.md-caption select').all()) {
    const option = pane.locator('option').filter({ hasText: basename(map.path) })
    await pane.selectOption(await option.getAttribute('value'))
  }
  await until(
    async () =>
      (await angles.count()) === 2 && (await angles.allTextContents()).every((v) => v.includes('×')),
  )
  await snap('texture-diff')
  console.log(
    'PASS texture-only change detected, old copy restored, frozen delivery and image comparison',
  )
  await button(history, '查看资产库').click()
  const target = (name) => library.locator('.md-event').filter({ hasText: name })
  await target(destA).waitFor()
  await library.locator('canvas').first().waitFor()
  await noOverflow()
  await snap('library')
  await target(destA).getByRole('button').click()
  const copyA2 = await inspectCopy(destA, newHash)
  assert.notEqual(copyA2, copyA)
  assert.equal(await digest(copyA), oldHash)
  assert.equal(await digest(copyB), oldHash)
  await copyFile(nextImage, copyB)
  await openLibrary()
  await target(destB).getByRole('button').click()
  await library.getByRole('alert').filter({ hasText: '本地改动' }).waitFor()
  assert.equal(await digest(copyB), newHash)
  await snap('library-conflict')
  await closeLibrary()
  await openStudio()
  await live()
  await entry(history, 'V01').click()
  const held = tex + '.moved'
  await rename(tex, held)
  try {
    await button(history, '恢复为副本').click()
    await restore.waitFor()
    const other = verifyLocal(join(dbRoot, 'Restored'), await restore.getAttribute('title'))
    assert.notEqual(other, restored)
    assert.equal(await digest(join(other, restoredMap)), oldHash)
  } finally {
    await rename(held, tex)
  }
  await closeHistory()
  await closeDetail()
  await at('.bottom-info').click()
  await at('.library-space .ls-track').waitFor()
  await at('.toast').waitFor({ state: 'hidden' })
  await snap('library-space')
  // Keep the public documentation capture below the machine-specific path.
  const bar = await at('.library-space .ls-track').boundingBox()
  const cleanup = await at('.library-space .ls-clean').boundingBox()
  assert.ok(bar && cleanup && cleanup.y > bar.y)
  await page.screenshot({
    path: join(base, 'storage-breakdown.png'),
    clip: {
      x: bar.x - 8,
      y: bar.y - 6,
      width: bar.width + 16,
      height: cleanup.y + cleanup.height - bar.y + 12,
    },
  })
  await button(at('.project-dialog'), '完成').click()
  await checkReceiver(base, package1, package2)
  console.log(
    'PASS upgrade one project only, block locally edited second project, restore while original missing',
  )
}
