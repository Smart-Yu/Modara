import { stat, mkdir, writeFile, copyFile, rename, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import assert from 'node:assert/strict'
export async function checkModes({ page, mode, snap, waitForTitle, homeProject, nav, until, folder }) {
  await page.setViewportSize({ width: 1310, height: 838 })
  await waitForTitle('项目首页')
  const button = (name) => page.getByRole('button', { name, exact: true }).last()
  const choose = (name) => page.getByRole('radio', { name, exact: true }).check()
  const current = async (name) =>
    await page
      .locator('.mode-shortcut')
      .getByText(name, { exact: true })
      .or(page.locator('.mode-shortcut').filter({ hasText: name }))
      .first()
      .waitFor()
  const create = async (name, mode) => {
    await page.locator('main').getByRole('button', { name: '新建项目', exact: true }).first().click()
    const field = page.getByLabel('项目名称', { exact: true })
    assert.equal(await field.inputValue(), '')
    assert.equal(await field.getAttribute('placeholder'), null)
    assert.equal(await button('创建项目').isDisabled(), true)
    const radios = page.getByRole('radio')
    assert.equal(await radios.count(), 4)
    assert.equal(await page.getByRole('radio', { checked: true }).count(), 0)
    await choose(mode)
    assert.equal(await field.inputValue(), '')
    assert.equal(await button('创建项目').isDisabled(), true)
    if (mode === '建筑可视化') await snap('blank-project')
    await field.fill(name)
    if (mode === 'architecture' || mode === '建筑可视化') await snap('workflow')
    await button('创建项目').click()
    await waitForTitle(name)
    await current(mode)
  }
  const node = (name) => page.locator('.tree-node').filter({ hasText: name }).first()
  const createChild = async (name, shot = false) => {
    const field = page.getByLabel('文件夹名称', { exact: true })
    const submit = button('创建文件夹')
    await field.fill('../越界')
    assert.equal(await submit.isDisabled(), true)
    await field.fill(name)
    if (shot) await snap('create-folder')
    await submit.click()
    await field.waitFor({ state: 'hidden' })
    await node(name).waitFor()
    assert.equal(await node(name).getAttribute('aria-pressed'), 'true')
  }
  if (mode === 'empty') {
    await page.getByText('新建项目', { exact: true }).first().waitFor()
    assert.equal(await page.getByRole('button', { name: /^打开项目 / }).count(), 0)
    await snap('empty')
    // Exercise the preview cleanup only in this run's private portable library.
    const thumbs = join(folder, '..', 'Forma-data', 'Thumbnails')
    const stale = join(thumbs, '951341-2-3.cover')
    const userFile = join(thumbs, '备忘.txt')
    await copyFile('assets/game/knight.webp', stale)
    await writeFile(userFile, '原样保留')
    await page.setViewportSize({ width: 900, height: 610 })
    await page.locator('.bottom-info').click()
    const usage = page.locator('.library-space')
    await usage.getByText('清理过期预览', { exact: true }).waitFor()
    assert.match(await usage.innerText(), /便携模式/)
    assert.equal(await usage.locator('.ls-path').textContent(), join(folder, '..', 'Forma-data'))
    assert.equal(await usage.locator('dl > div').count(), 5)
    await button('清理过期预览').click()
    await snap('space-confirm')
    const fit = await usage.evaluate((panel) => {
      const dialog = panel.closest('[role=dialog]')
      return dialog.scrollWidth <= dialog.clientWidth && dialog.scrollHeight <= dialog.clientHeight
    })
    assert.ok(fit, 'Storage confirmation must fit the minimum window')
    await button('取消').click()
    assert.ok((await stat(stale)).size > 0)
    await button('清理过期预览').click()
    await button('确认清理').click()
    await usage.getByText(/已清理 1 个过期预览/).waitFor()
    await assert.rejects(stat(stale), { code: 'ENOENT' })
    assert.equal(await readFile(userFile, 'utf8'), '原样保留')
    await button('完成').click()
    await page.setViewportSize({ width: 1310, height: 838 })
    console.log('PASS storage path, five categories, cancel, confirm, loose file kept')
    await create('滨河书馆', '建筑可视化')
    await button('新建文件夹').click()
    await createChild('室内空间')
    await node('室内空间').click({ button: 'right' })
    await page.getByRole('menuitem', { name: '新建文件夹', exact: true }).click()
    await createChild('阅读区')
    await page.keyboard.press('Control+Shift+n')
    await createChild('桌椅与灯具')
    assert.ok(
      (
        await stat(
          join(folder, '..', 'Forma-data', 'Projects', 'P1', '室内空间', '阅读区', '桌椅与灯具'),
        )
      ).isDirectory(),
    )
    await snap('nested-folders')
    await nav('项目首页')
    await create('虚拟演员', '人物与角色')
    await page.locator('.mode-shortcut').click()
    await choose('游戏美术')
    await button('保存').click()
    await current('游戏美术')
  } else if (mode === 'empty-restart') {
    await homeProject('滨河书馆').click()
    await current('建筑可视化')
    await button('展开 室内空间').click()
    await button('展开 阅读区').click()
    await node('桌椅与灯具').waitFor()
    console.log('PASS nested empty folders survive restart')
    await nav('项目首页')
    await homeProject('虚拟演员').click()
    await current('游戏美术')
  } else {
    assert.equal(await button('确认导入').isDisabled(), true)
    await choose('通用三维')
    await button('确认导入').click()
    await waitForTitle('验收项目')
    await current('通用三维')
    await node('验收项目').click({ button: 'right' })
    // Background scans must not close an open context menu.
    await mkdir(join(folder, '外部新建'))
    await node('外部新建').waitFor()
    await page.getByRole('menuitem', { name: '新建文件夹', exact: true }).click()
    await createChild('模型源文件')
    assert.ok((await stat(join(folder, '模型源文件'))).isDirectory())
    await button('新建文件夹').click()
    await createChild('待确认', true)
    assert.ok((await stat(join(folder, '模型源文件', '待确认'))).isDirectory())
    await mkdir(join(folder, '模型源文件', '空白目录'))
    await node('空白目录').waitFor()
    await page.locator('.folder-tree .side-item').filter({ hasText: '项目内全部' }).click()
    console.log('PASS physical empty folder, nested creation and watcher')
    const open = async () => {
      await page.locator('.gallery article .picture').first().dblclick()
      await page.locator('.fd-dialog').waitFor()
    }
    const category = page.locator('.fd-dialog .asset-category select')
    const setKind = async (kind) => {
      await category.selectOption(kind)
      await until(async () => (await category.inputValue()) === kind)
    }
    const changeMode = async (next) => {
      await page.keyboard.press('Escape')
      await page.locator('.fd-dialog').waitFor({ state: 'hidden' })
      await page.locator('.mode-shortcut').click()
      await choose(next)
      await button('保存').click()
      await current(next)
      await open()
    }
    await open()
    await setKind('组件')
    await setKind('auto')
    await setKind('场景')
    await changeMode('游戏美术')
    assert.equal(await category.inputValue(), 'auto')
    await setKind('道具')
    await changeMode('通用三维')
    assert.equal(await category.inputValue(), '场景')
    await changeMode('游戏美术')
    assert.equal(await category.inputValue(), '道具')
    await changeMode('建筑可视化')
    await setKind('家具')
    await page.keyboard.press('Escape')
    const furniture = page.locator('.tabs button').filter({ hasText: '家具' }).first()
    await furniture.waitFor()
    assert.match(await furniture.innerText(), /家具\s*1/)
    await snap('architecture')
    await checkSidecars({ page, folder, button, until })
  }
  console.log('PASS user-selected workflow', mode)
}

// A connected project is the real path for the watcher, file-backed preview and saved searches.
async function checkSidecars({ page, folder, button, until }) {
  const search = page.locator('main .lookup input')
  const cards = page.locator('.gallery article')
  const chip = page.locator('.md-chip').filter({ hasText: '构件查找' })
  await search.fill('分体')
  await until(async () => (await cards.count()) === 0)
  await button('保存筛选').click()
  await page.getByLabel('筛选名称').fill('构件查找')
  await page.locator('.md-save-dialog').getByRole('button', { name: '保存', exact: true }).click()
  await chip.waitFor()
  const count = async (n) =>
    until(
      async () => (await cards.count()) === n && (await chip.locator('small').innerText()) === String(n),
    )
  await count(0)
  const data = new Float32Array([-1, -1, 0, 1, -1, 0, 0, 1, 0, 0, 0, 1, 0, 0.5, 1])
  const doc = {
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0, TEXCOORD_0: 1 }, material: 0 }] }],
    buffers: [{ uri: './结构/part%201.bin?rev=2', byteLength: data.byteLength }],
    bufferViews: [
      { buffer: 0, byteLength: 36 },
      { buffer: 0, byteOffset: 36, byteLength: 24 },
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [-1, -1, 0], max: [1, 1, 0] },
      { bufferView: 1, componentType: 5126, count: 3, type: 'VEC2' },
    ],
    images: [{ uri: '结构/颜色%20A.png' }],
    textures: [{ source: 0 }],
    materials: [{ doubleSided: true, pbrMetallicRoughness: { baseColorTexture: { index: 0 } } }],
  }
  const parts = join(folder, '结构')
  await mkdir(parts)
  await writeFile(join(parts, 'part 1.bin'), new Uint8Array(data.buffer))
  await copyFile('src-tauri/icons/forma-16.png', join(parts, '颜色 A.png'))
  await writeFile(join(folder, '分体构件.gltf'), JSON.stringify(doc))
  await count(1)
  const open = async (name) => {
    await cards.filter({ hasText: name }).locator('.picture').dblclick()
    await page.locator('.fd-dialog').waitFor()
  }
  await open('分体构件')
  await page.locator('.fd-preview canvas').waitFor()
  await page
    .locator('.fd-properties')
    .getByText(/已加载 1 张颜色贴图/)
    .waitFor()
  assert.match(await page.locator('.fd-geometry').innerText(), /三角面数\s*1/)
  await page.keyboard.press('Escape')
  await page.locator('.fd-dialog').waitFor({ state: 'hidden' })
  const original = join(folder, '未补全.gltf')
  await writeFile(
    original,
    JSON.stringify({ ...doc, buffers: [{ uri: 'missing%20part.bin', byteLength: data.byteLength }] }),
  )
  await search.fill('未补全')
  await cards.filter({ hasText: '未补全' }).waitFor()
  await chip.locator('button').first().click()
  await count(1)
  await rename(original, join(folder, '分体缺失.gltf'))
  await count(2)
  await open('分体缺失')
  const previewError = page.locator('.fd-preview [role=status]').filter({ hasText: 'missing part.bin' })
  await previewError.waitFor()
  await page.locator('.fd-dialog .language-picker select').selectOption('en')
  await page
    .locator('.fd-dialog')
    .getByRole('button', { name: 'Version history', exact: true })
    .waitFor()
  assert.match(await previewError.innerText(), /load geometry.*missing part.bin/)
  await page.locator('.fd-dialog .language-picker select').selectOption('zh-CN')
  await page.locator('.fd-dialog').getByRole('button', { name: '版本记录', exact: true }).waitFor()
  assert.match(await previewError.innerText(), /无法加载几何文件.*missing part.bin/)
  await page.keyboard.press('Escape')
  await page.locator('.fd-dialog').waitFor({ state: 'hidden' })
  console.log(
    'PASS split glTF geometry and texture, actionable missing BIN name, saved results track additions and renames',
  )
}
