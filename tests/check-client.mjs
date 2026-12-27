import { chromium } from 'playwright-core'
import http from 'node:http'
import { setTimeout as sleep } from 'node:timers/promises'
import { copyFile, rename, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import assert from 'node:assert/strict'

const [, , port, folder, mode = 'first'] = process.argv
const endpoint = 'http://127.0.0.1:' + port
const out = join(folder, '..')
async function version() {
  return new Promise((resolve, reject) => {
    const req = http.get(endpoint + '/json/version', (r) => {
      let data = ''
      r.on('data', (s) => (data += s))
      r.on('end', () => {
        try {
          resolve(JSON.parse(data))
        } catch {
          reject(Error('Starting'))
        }
      })
    })
    req.on('error', reject)
    req.setTimeout(2000, () => req.destroy())
  })
}
let info
for (let i = 0; i < 80 && !info; i++) {
  try {
    info = await version()
  } catch {
    await sleep(300)
  }
}
if (!info) throw Error('WebView2 did not start')
const client = await chromium.connectOverCDP(info.webSocketDebuggerUrl)
try {
  let page
  for (let n = 0; n < 100 && !page; n++) {
    page = client
      .contexts()
      .flatMap((x) => x.pages())
      .find((p) => p.url().includes('tauri.localhost'))
    if (!page) await sleep(150)
  }
  if (!page) throw Error('No local WebView')
  console.log('CLIENT', page.url(), await page.title())
  page.setDefaultTimeout(13000)
  page.on('pageerror', (e) => console.error('Page error:', e.message))
  page.on('console', (m) => {
    if (m.type() === 'error') console.error(m.text())
  })
  const snap = async (name) => page.screenshot({ path: join(out, name + '.png'), timeout: 6500 })
  const get = (t) => page.getByText(t, { exact: true }).first()
  const cards = page.locator('.gallery article')
  const a = (t) => cards.filter({ hasText: t }).first()
  const waitForTitle = (name) => page.getByRole('heading', { level: 1, name, exact: true }).waitFor()
  const nav = (name) => page.locator('.sidenav .side-item').getByText(name, { exact: true }).click()
  const homeCards = page.getByRole('button', { name: /^打开项目 / })
  const homeProject = (name) => page.getByRole('button', { name: '打开项目 ' + name, exact: true })
  const find = async (t) => get(t).click()
  const until = async (fn, t = 14000) => {
    for (let n = 0; n < t; n += 250) {
      if (await fn()) return
      await sleep(250)
    }
    throw Error('Condition timeout: ' + String(fn).slice(0, 100))
  }
  async function checkWorkspace() {
    const search = page.locator('main .lookup input, main input[type=search]')
    const selected = page.locator('.gallery article.selected')
    const knight = a('赤焰骑士').locator('.picture')
    const single = page.locator('.inspector[data-panel=single]')
    const multi = page.locator('.inspector[data-panel=multiple]')

    assert.equal(await homeCards.count(), 1)
    await page.setViewportSize({ width: 900, height: 610 })
    await sleep(220)
    await snap('compact-home')
    await page.locator('.game-feature .feature-asset').click()
    await page.locator('.fd-dialog canvas').waitFor()
    assert.equal(await page.locator('.fd-dialog .asset-file').count(), 6)
    await page.keyboard.press('Escape')
    await page.locator('.fd-dialog').waitFor({ state: 'hidden' })
    await page.setViewportSize({ width: 1390, height: 895 })
    await search.fill('不存在的示例项目')
    await until(async () => (await homeCards.count()) === 0)
    await search.fill('雾林远征')
    await until(async () => (await homeCards.count()) === 1)
    await homeProject('雾林远征').click()
    await waitForTitle('雾林远征')
    await until(async () => (await cards.count()) === 10)
    const category = (title) => page.locator('.tabs button[title="' + title + '"]')
    for (const [name, count] of [
      ['角色', 4],
      ['场景', 3],
      ['道具', 3],
    ]) {
      assert.equal(await category(name).locator('small').innerText(), String(count))
    }
    await snap('workspace')
    await category('角色').click()
    await until(async () => (await cards.count()) === 4)
    await until(() =>
      cards
        .locator('.poster img')
        .evaluateAll((images) => images.length === 4 && images.every((image) => image.naturalWidth > 0)),
    )
    const toggle = page.locator('.texture-toggle')
    const textures = page.locator('.texture-card')
    const dialog = page.locator('.texture-dialog')
    await toggle.click()
    await until(async () => (await textures.count()) === 10)
    assert.equal(await textures.filter({ hasText: '内嵌贴图' }).count(), 8)
    assert.equal(await textures.filter({ hasText: '手动关联' }).count(), 2)
    await snap('workspace-textures')
    await textures.first().click()
    await dialog.waitFor()
    await snap('texture-preview')
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'hidden' })
    await toggle.click()
    await until(async () => (await cards.count()) === 4)
    await category('全部').click()
    await until(async () => (await cards.count()) === 10)
    await toggle.click()
    await until(async () => (await textures.count()) === 22)
    assert.equal(await textures.filter({ hasText: '内嵌贴图' }).count(), 20)
    await toggle.click()
    await until(async () => (await cards.count()) === 10)
    console.log(
      'PASS project categories, 8 embedded character textures, 2 external files, 22 total textures, preview and return to models',
    )

    await knight.click()
    await single.waitFor()
    assert.equal(await selected.count(), 1)
    assert.equal(await page.locator('.fd-dialog').count(), 0)
    await snap('workspace-selection')
    await cards
      .filter({ hasNotText: '赤焰骑士' })
      .first()
      .locator('.picture')
      .click({ modifiers: ['Control'] })
    await multi.waitFor()
    assert.equal(await selected.count(), 2)
    await snap('workspace-multiple')
    await page.getByTitle('列表视图').click()
    assert.equal(await selected.count(), 2)
    await page.getByTitle('网格视图').click()
    await page.keyboard.press('Escape')
    await multi.waitFor({ state: 'hidden' })
    assert.equal(await selected.count(), 0)

    await knight.click()
    await single.waitFor()
    await page.keyboard.press('Space')
    await page.getByRole('dialog', { name: '模型详情 · 赤焰骑士' }).waitFor()
    await page.locator('.fd-dialog canvas').waitFor()
    await page.keyboard.press('Escape')
    await page.locator('.fd-dialog').waitFor({ state: 'hidden' })
    await nav('项目首页')
    await waitForTitle('项目首页')
    assert.equal(await search.inputValue(), '雾林远征')
    assert.equal(await homeCards.count(), 1)
    await search.fill('')
    await until(async () => (await homeCards.count()) === 1)
    console.log(
      'PASS project home, selection, multi-select, view switch, Space preview and retained search',
    )
  }
  try {
    if (mode.startsWith('language')) {
      const { checkLanguage } = await import('./check-language.mjs')
      await checkLanguage({ page, mode, snap, until, waitForTitle, nav, cards })
    } else if (mode === 'entry-default' || mode === 'entry-demo') {
      const demo = mode === 'entry-demo'
      await page.setViewportSize({ width: 1390, height: 895 })
      if (demo) {
        await page.locator('.fd-dialog canvas').waitFor()
        await page.getByLabel('动作片段', { exact: true }).waitFor()
        assert.equal(await page.locator('.fd-dialog .asset-file').count(), 6)
        await page.keyboard.press('Escape')
        await page.locator('.fd-dialog').waitFor({ state: 'hidden' })
        await nav('项目首页')
      }
      await waitForTitle('项目首页')
      if (demo) {
        await until(async () => (await homeCards.count()) === 1)
        await page.getByText('其他示例项目 · 3', { exact: true }).click()
      }
      await until(async () => (await homeCards.count()) === (demo ? 4 : 0))
      if (demo) {
        await page.locator('.toast').waitFor({ state: 'hidden' })
        const index = JSON.parse(await readFile(join(out, 'Examples', 'studio.json'), 'utf8'))
        const lead = index.assets.find((asset) => asset.files.length > 1)
        assert.ok(lead.cover)
        const center = page.locator('.game-feature .feature-models img').nth(1)
        await until(() => center.evaluate((img) => img.naturalWidth > 0))
        const size = await center.evaluate(async (img) => {
          const response = await fetch(img.currentSrc)
          return (await response.arrayBuffer()).byteLength
        })
        assert.equal(size, (await readFile(join(out, 'Examples', lead.cover))).length)
        await sleep(450)
        await snap('start')
      }
      await page.locator('.bottom-info').click()
      const area = page.locator('.library-space')
      await area.locator('.ls-track').waitFor()
      const root = demo
        ? join(out, 'Forma-data')
        : join(out, 'TestLocalAppData', 'studio.forma.desktop', 'Library')
      assert.equal(await area.locator('.ls-path').textContent(), root)
      assert.ok((await area.innerText()).includes(demo ? '便携模式' : '本机模式'))
      console.log('PASS', mode, 'project count, storage mode and isolated location')
    } else if (mode === 'instance-start') {
      await waitForTitle('项目首页')
      await page.getByRole('button', { name: '新建项目', exact: true }).first().click()
      await page.getByLabel('项目名称', { exact: true }).fill('保留编辑内容')
    } else if (mode === 'instance-import') {
      const field = page.getByLabel('项目名称', { exact: true })
      assert.equal(await field.inputValue(), '保留编辑内容')
      await page.getByRole('button', { name: '取消', exact: true }).click()
      await page.locator('.launch-files').filter({ hasText: '单实例启动' }).waitFor()
      await snap('incoming')
      await page.getByRole('radio', { name: '通用三维' }).check()
      await page.getByRole('button', { name: '确认导入' }).click()
      await waitForTitle('单实例启动')
      await cards.first().waitFor()
      assert.equal(await cards.count(), 1)
      console.log('PASS secondary launch queues Chinese folder while original draft is untouched')
      await nav('项目首页')
      await waitForTitle('项目首页')
      await page.locator('.frame > aside .language-picker select').selectOption('en')
      await waitForTitle('Projects')
    } else if (mode === 'instance-file') {
      await page.locator('.launch-files').filter({ hasText: '模型 A.glb' }).waitFor()
      const target = page.locator('#dest')
      assert.equal(await target.inputValue(), '0')
      assert.match(await target.locator('option:checked').innerText(), /Imported files/)
      await page.getByRole('radio', { name: 'General 3D' }).check()
      await page.getByRole('button', { name: 'Import', exact: true }).click()
      await waitForTitle('Imported files')
      await cards.first().waitFor()
      assert.equal(await cards.count(), 1)
      await page.locator('.frame > aside .language-picker select').selectOption('zh-CN')
      await until(async () => (await page.locator('html').getAttribute('lang')) === 'zh-CN')
      await waitForTitle('Imported files')
      await nav('项目首页')
      await homeProject('Imported files').waitFor()
      await homeProject('单实例启动').waitFor()
      assert.equal(await homeCards.count(), 2)
      console.log('PASS English loose import uses a distinct project, preserved on language switch')
    } else if (mode.startsWith('lifecycle')) {
      const { checkLifecycle } = await import('./check-lifecycle.mjs')
      await checkLifecycle({ page, mode, snap, until, folder, nav, cards, waitForTitle })
    } else if (mode.startsWith('studio')) {
      const { checkStudio } = await import('./check-studio.mjs')
      await checkStudio({ page, mode, snap, until, folder })
    } else if (mode.startsWith('empty')) {
      const { checkModes } = await import('./check-modes.mjs')
      await checkModes({ page, mode, snap, waitForTitle, homeProject, nav, until, folder })
    } else if (mode.startsWith('assets')) {
      const { checkAssets } = await import('./check-assets.mjs')
      await checkAssets({ page, folder, mode, nav, homeProject, cards, snap, until })
    } else {
      await page.setViewportSize({ width: 1390, height: 895 })
      await waitForTitle('项目首页')
      await homeProject(mode === 'gallery' ? '雾林远征' : '验收项目').waitFor()
      await sleep(1000)
      await snap('home')
      if (mode === 'gallery') await checkWorkspace()
      await nav('全部模型')
      await waitForTitle('全部模型')
      await cards.first().waitFor()
      if (mode === 'gallery') assert.equal(await cards.count(), 10)
      const skin = () => page.locator('html').getAttribute('data-skin')
      const skins = page.getByRole('button', { name: '切换皮肤' })
      const chooseSkin = async (id) => {
        await page.locator('[data-skin-option="' + id + '"]').click()
        assert.equal(await skin(), id)
      }
      assert.equal(await skin(), mode === 'restart' ? 'dark' : 'light')
      if (mode === 'restart') console.log('PASS skin restored after restarting WebView2')
      await until(() =>
        page
          .locator('.poster img')
          .first()
          .evaluate((e) => e.naturalWidth > 0),
      )
      await snap('client')
      if (mode === 'gallery') {
        await skins.click()
        await sleep(240)
        await snap('skins')
        await chooseSkin('light')
        await sleep(240)
        await snap('light')
        await skins.click()
        await chooseSkin('dark')
        await sleep(240)
        await snap('dark')
        await skins.click()
        await chooseSkin('graphite')
      }
      await a('赤焰骑士').locator('.name').click()
      await page.locator('.fd-dialog canvas').waitFor()
      await get('三角面数').waitFor()
      await sleep(550)
      await snap('model')
      const wireframe = page.getByRole('button', { name: '线框模式' })
      await wireframe.click()
      assert.equal(await wireframe.getAttribute('aria-pressed'), 'true')
      if (mode === 'gallery') {
        const appearance = page.getByRole('dialog').getByRole('button', { name: '切换皮肤' })
        const canvas = await page.locator('.fd-dialog canvas').elementHandle()
        await appearance.click()
        await page.keyboard.press('ArrowRight')
        await page.keyboard.press('Enter')
        assert.equal(await skin(), 'dark')
        assert.equal(await canvas.evaluate((node) => node.isConnected), true)
        assert.equal(await wireframe.getAttribute('aria-pressed'), 'true')
        await appearance.click()
        await page.keyboard.press('Escape')
        await page.locator('.fd-dialog canvas').waitFor()
        await appearance.click()
        await chooseSkin('graphite')
        console.log('PASS skin switching preserves viewer and wireframe state')
      }
      await page.keyboard.press('ArrowRight')
      await page.getByRole('dialog', { name: '模型详情 · 星辉法师' }).waitFor()
      await page.locator('.fd-dialog canvas').waitFor()
      await get('三角面数').waitFor()
      assert.equal(await wireframe.getAttribute('aria-pressed'), 'false')
      await page.keyboard.press('ArrowLeft')
      await page.getByRole('dialog', { name: '模型详情 · 赤焰骑士' }).waitFor()
      console.log('PASS viewer state resets when switching models')
      await page.keyboard.press('Escape')
      await page.locator('.fd-dialog').waitFor({ state: 'hidden' })
      if (mode === 'gallery') {
        const sortButton = page.locator('.sort')
        await nav('最近浏览')
        assert.equal(await cards.count(), 2)
        await nav('雾林远征')
        assert.equal(await cards.count(), 10)
        await page.locator('.lookup input').fill('赤焰骑士')
        assert.equal(await cards.count(), 1)
        await page.getByTitle('收起侧栏').click()
        await skins.click()
        await chooseSkin('light')
        assert.equal(await page.locator('h1').innerText(), '雾林远征')
        assert.equal(await page.locator('.lookup input').inputValue(), '赤焰骑士')
        assert.equal(await cards.count(), 1)
        await skins.click()
        await chooseSkin('graphite')
        await page.getByTitle('展开侧栏').click()
        await page.getByLabel('清除搜索').click()
        assert.equal(await cards.count(), 10)
        await nav('全部模型')
        await page.locator('.tabs').getByText('角色', { exact: true }).click()
        assert.equal(await cards.count(), 4)
        await sortButton.click()
        await page.keyboard.press('End')
        await page.keyboard.press('ArrowUp')
        await page.keyboard.press('Enter')
        await sortButton.getByText('文件大小').waitFor()
        const labels = await cards.locator('.file-size').allTextContents()
        assert.equal(labels.length, 4)
        const sizes = labels.map((label) => {
          const [amount, unit] = label.trim().split(/\s+/)
          const power = ['B', 'KB', 'MB', 'GB', 'TB'].indexOf(unit)
          assert(power >= 0 && Number(amount) > 0, 'Invalid file size: ' + label)
          return Number(amount) * 1024 ** power
        })
        assert.deepEqual(
          sizes,
          [...sizes].sort((a, b) => b - a),
          'Character assets should be largest first',
        )
        await page.getByTitle('按格式筛选').click()
        await page.getByRole('menuitemradio', { name: 'GLB', exact: true }).click()
        await page.keyboard.press('Control+k')
        await page.locator('.lookup input').fill('不存在的标签')
        await find('清空筛选')
        assert.equal(await cards.count(), 10)
        await page.getByTitle('收起侧栏').click()
        await page.getByTitle('展开侧栏').click()
        await page.getByTitle('列表视图').click()
        assert.equal(await page.locator('.list .path').count(), 10)
        await snap('list')
        await page.getByTitle('网格视图').click()
        const zoom = page.getByLabel('缩略图大小')
        await zoom.press('End')
        assert.equal(await zoom.inputValue(), '345')
        await zoom.press('Home')
        assert.equal(await zoom.inputValue(), '152')
        await page.keyboard.press('Control+n')
        await page.getByRole('textbox', { name: '项目名称' }).waitFor()
        await page.keyboard.press('Escape')
        await page.locator('.project-dialog').waitFor({ state: 'hidden' })
        console.log(
          'PASS category, keyboard sorting, filter reset, sidebar, list, thumbnail sizes, dialog',
        )
        await nav('项目首页')
        await waitForTitle('项目首页')
        await page.locator('main').getByRole('button', { name: '新建项目', exact: true }).first().click()
        const projectName = page.getByRole('textbox', { name: '项目名称' })
        const projectMenu = page.locator('header').getByTitle('项目选项')
        await projectName.fill('临时项目')
        assert.equal(await page.getByRole('button', { name: '创建项目' }).isDisabled(), true)
        await page.getByRole('radio', { name: '通用三维' }).check()
        await find('创建项目')
        await waitForTitle('临时项目')
        await projectMenu.click()
        await find('重命名项目')
        await projectName.fill('改名后的临时项目')
        await find('保存')
        await waitForTitle('改名后的临时项目')
        await projectMenu.click()
        await find('移除项目')
        await find('取消')
        assert.equal(await page.locator('h1').innerText(), '改名后的临时项目')
        await projectMenu.click()
        await find('移除项目')
        await find('确认移除')
        await waitForTitle('项目首页')
        assert.equal(await homeProject('改名后的临时项目').count(), 0)
        assert.equal(await homeCards.count(), 1)
        console.log('PASS create, rename, cancel and remove temporary project')
        await homeProject('雾林远征').click()
        await waitForTitle('雾林远征')
        await page.getByTitle('列表视图').click()
        await page.locator('.gallery.list .art-date').first().waitFor()
        assert.doesNotMatch(await page.locator('body').innerText(), /审批|审核|负责人|修订号|预算/)
        await snap('personal-list')
        console.log('PASS personal project workspace without team fields')
        console.log('PASS standalone sample client')
      } else {
        await nav('验收项目')
        await waitForTitle('验收项目')
        const file = join(folder, '模型 A.glb')
        const fixture = join(folder, 'tracked.stl')
        await until(() => a('模型 A').count())
        await until(() => a('模型 A').locator('img').count())
        if (mode === 'first') {
          await a('模型 A').locator('.heart').click()
          await a('模型 A').locator('.picture').dblclick()
          await page.locator('.fd-dialog canvas').waitFor()
          await page.locator('.fd-name button').click()
          await page.getByLabel('显示名称', { exact: true }).fill('模型 A 定稿')
          await page.keyboard.press('Enter')
          await page.locator('.fd-dialog .fd-add').click()
          await page.getByLabel('新标签', { exact: true }).fill('检查样件')
          await page.keyboard.press('Enter')
          await page.locator('.fd-tag').getByText('检查样件').waitFor()
          await page.keyboard.press('Escape')
          await page.locator('.fd-dialog').waitFor({ state: 'hidden' })
          await writeFile(
            fixture,
            'solid t\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 1 0 0\nvertex 0 1 0\nendloop\nendfacet\nendsolid t\n',
          )
          await until(() => a('tracked').count())
          console.log('PASS file change detected')
          await rename(fixture, fixture + '.moved')
          await until(() => a('tracked').locator('.miss').count())
          await rename(fixture + '.moved', fixture)
          await until(async () => !(await a('tracked').locator('.miss').count()))
          await page.keyboard.press('F5')
          await get('索引已更新').waitFor()
          console.log('PASS file move and restore')
          await copyFile(file, join(folder, '另一份.glb'))
          await writeFile(join(folder, '材质缺失.obj'), 'mtllib example-missing.mtl\n')
          await until(() => a('材质缺失').count())
          await until(() => a('另一份').count())
          await find('项目检查')
          await page.locator('.report').getByText('重复组 1', { exact: false }).waitFor()
          await page.locator('.report').getByText('example-missing.mtl', { exact: false }).waitFor()
          await snap('audit')
          await page.keyboard.press('Escape')
          console.log('PASS duplicate and missing material checks')
        }
        assert.deepEqual(await readFile(file), await readFile('tests/fixtures/rocket.glb'))
        await a('模型 A 定稿').locator('.picture').dblclick()
        await page.locator('.fd-tag').getByText('检查样件').waitFor()
        assert.equal(await page.getByLabel('完整路径', { exact: true }).inputValue(), file)
        await page.keyboard.press('Escape')
        await page.locator('.fd-dialog').waitFor({ state: 'hidden' })
        console.log('PASS display name, tags, original bytes and path', mode)
        assert.equal(await a('模型 A').locator('.heart.liked').count(), 1)
        await nav('我的收藏')
        assert.equal(await a('模型 A').count(), 1)
        await page.locator('.lookup input').fill('模型 A')
        await until(async () => (await cards.count()) === 1)
        await page.getByTitle('列表视图').click()
        assert.equal(await page.locator('.list .path').count(), 1)
        if (mode === 'first') {
          await skins.click()
          await chooseSkin('dark')
          assert.equal(await page.locator('.list .path').count(), 1)
        }
        await snap('native-project')
        console.log('PASS detail, imported model, thumbnails, favorites, search and list', mode)
      }
    }
  } catch (error) {
    console.log(
      'ERROR VIEW',
      (
        await page
          .locator('body')
          .innerText()
          .catch(() => '')
      ).slice(-900),
    )
    await snap('issue').catch(() => null)
    throw error
  }
} finally {
  await client.close()
}
