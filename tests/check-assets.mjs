import assert from 'node:assert/strict'
import { readFile, rename } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

export async function checkAssets({ page, folder, mode, nav, homeProject, cards, snap, until }) {
  const at = (q) => page.locator(q)
  const button = (name) => page.getByRole('button', { name, exact: true })
  const count = async (n) => until(async () => (await cards.count()) === n)
  const key = (s) => page.keyboard.press(s)
  const detail = at('.fd-dialog'),
    editor = at('.group-editor')
  const files = detail.locator('.asset-file')
  const member = (s) => files.filter({ hasText: s }).first()
  const shape = async (n) =>
    until(
      async () =>
        await detail
          .locator('.fd-geometry')
          .innerText({ timeout: 2000 })
          .then((t) => t.includes(n))
          .catch(() => false),
    )
  const waitIdle = async () => {
    await page.locator('.toast').waitFor({ state: 'hidden' })
    await sleep(350)
  }
  const resize = async (width, height) => {
    await page.setViewportSize({ width, height })
    await sleep(370)
  }
  await resize(1390, 895)
  if (mode === 'assets-restart') {
    await detail.waitFor()
    assert.equal(await files.count(), 6)
    await shape('9,044')
    await key('Escape')
    await detail.waitFor({ state: 'hidden' })
    console.log('PASS showcase opens the sample asset directly')
  } else {
    await homeProject('验收项目').waitFor()
    await nav('雾林远征')
  }
  await count(10)
  if (mode === 'assets') {
    const knight = cards.filter({ hasText: '赤焰骑士' })
    await knight.locator('.picture').dblclick()
    await detail.waitFor()
    assert.equal(await files.count(), 6)
    await shape('9,044')
    await until(
      () =>
        files.locator('img').evaluateAll((xs) => xs.length === 6 && xs.every((x) => x.naturalWidth > 0)),
      25000,
    )
    await waitIdle()
    await snap('asset')
    await button('管理文件').click()
    await editor.waitFor()
    await sleep(400)
    await snap('manage')
    await key('Escape')
    await editor.waitFor({ state: 'hidden' })
    await detail.locator('.asset-dock-head button').nth(1).click()
    await until(async () => (await files.count()) === 2)
    await detail.locator('.asset-dock-head button').first().click()
    await until(async () => (await files.count()) === 6)
    await member('高模').click()
    await shape('55,804')
    await snap('high')
    await member('低模').click()
    await shape('2,556')
    await detail.getByRole('button', { name: '线框模式' }).click()
    await sleep(350)
    await snap('low-wire')
    await member('BaseColor').click()
    await detail.locator('.fv-picture').waitFor()
    await until(() => detail.locator('.fv-picture').evaluate((i) => i.naturalWidth === 512))
    await snap('asset-texture')
    await member('源工程').click()
    await detail.locator('canvas').waitFor()
    await shape('9,044')
    await resize(900, 610)
    await snap('small-asset')
    await button('管理文件').click()
    await editor.waitFor()
    await snap('small-editor')
    await key('Escape')
    await editor.waitFor({ state: 'hidden' })
    await detail.waitFor()
    const treeSearch = detail.getByLabel('筛选项目资产')
    await treeSearch.fill('T_Knight_ORM')
    assert.equal(await detail.locator('.branch-asset').count(), 1)
    await key('Escape')
    await detail.locator('.branch-asset').filter({ hasText: '星辉法师' }).click()
    assert.equal(await files.count(), 1)
    await key('Escape')
    await detail.waitFor({ state: 'hidden' })
    await resize(1390, 895)
    console.log('PASS six linked files, different geometry, wireframe, texture and compact layout')
  }
  await nav('验收项目')
  const savedName = '白塔守卫'
  const search = at('main .lookup input')
  if (mode === 'assets') {
    await count(4)
    await at('.md-loose').getByText('2 个辅助文件未关联').waitFor()
    await cards.first().locator('.picture').click()
    await cards
      .nth(3)
      .locator('.picture')
      .click({ modifiers: ['Shift'] })
    await key('Control+g')
    await editor.waitFor()
    assert.equal(await editor.locator('.group-entry').count(), 4)
    await editor.getByRole('button', { name: '仅显示未关联的辅助文件' }).click()
    assert.equal(await editor.locator('.group-choice').count(), 2)
    await editor.getByText('全选可用文件', { exact: true }).click()
    assert.equal(await editor.locator('.group-entry').count(), 6)
    const focus = await editor.evaluate((element) => {
      const active = element.ownerDocument.activeElement
      return { inside: element.contains(active), tag: active?.tagName, name: active?.className }
    })
    assert.equal(focus.inside, true, JSON.stringify(focus))
    await key('Escape')
    await editor.waitFor({ state: 'hidden' })
    await count(4)
    await button('文件归组').click()
    await editor.waitFor()
    await editor.getByText('全选可用文件', { exact: true }).click()
    await editor.getByLabel('资产名称', { exact: true }).fill(savedName)
    assert.equal(await editor.locator('.group-entry').count(), 6)
    await waitIdle()
    await snap('group')
    await editor.getByRole('button', { name: '创建资产' }).click()
    await detail.waitFor()
    await shape('9,044')
    assert.equal(await files.count(), 6)
    await key('Escape')
    await count(1)
    for (const q of ['SK_Hero.glb', 'Knight_High', 'T_Knight_ORM.png']) {
      await search.fill(q)
      await count(1)
      assert((await cards.innerText()).includes(savedName))
    }
    await search.fill('')
    await waitIdle()
    await snap('grouped')
    await cards.first().locator('.picture').dblclick()
    await button('管理文件').click()
    await editor.locator('.group-entry').filter({ hasText: 'Knight_Low.glb' }).getByRole('radio').check()
    await editor.getByRole('button', { name: '保存更改' }).click()
    await editor.waitFor({ state: 'hidden' })
    await shape('2,556')
    assert.equal(await detail.getByLabel('负责人', { exact: true }).count(), 0)
    await member('高模').click()
    await shape('55,804')
    await button('管理文件').click()
    await editor.getByRole('button', { name: '取消关联 Knight_High.glb' }).click()
    await editor.getByRole('button', { name: '保存更改' }).click()
    await editor.waitFor({ state: 'hidden' })
    await shape('2,556')
    assert.equal(await files.count(), 5)
    assert.equal(await detail.getByLabel('负责人', { exact: true }).count(), 0)
    await button('管理文件').click()
    await editor.locator('.group-choice').filter({ hasText: 'Knight_High.glb' }).click()
    await editor.getByRole('button', { name: '保存更改' }).click()
    await editor.waitFor({ state: 'hidden' })
    await shape('2,556')
    assert.equal(await files.count(), 6)
    console.log(
      'PASS detach focused high poly, return to primary, reattach without requiring team fields',
    )
    const map = join(folder, 'T_Knight_ORM.png')
    await member('T_Knight_ORM').click()
    await detail.locator('.fv-picture').waitFor()
    await rename(map, map + '.hold')
    try {
      await detail.locator('.fd-fallback').waitFor()
      assert.equal(await files.count(), 6)
      assert.equal(await detail.getByRole('button', { name: '定位文件' }).isDisabled(), true)
    } finally {
      await rename(map + '.hold', map)
    }
    await detail.locator('.fv-picture').waitFor()
    await detail.locator('.fd-warning').waitFor({ state: 'hidden' })
    console.log('PASS missing and restored linked texture, real folder watcher')
    console.log('PASS range, cancel, create, reverse lookup by files, edit preview')
  } else {
    await count(1)
    assert((await cards.innerText()).includes(savedName))
    await cards.first().locator('.picture').dblclick()
    await shape('2,556')
    assert.equal(await files.count(), 6)
    assert.equal(await detail.getByLabel('负责人', { exact: true }).count(), 0)
    await button('管理文件').click()
    await editor.getByRole('button', { name: '解除归组' }).click()
    await editor.getByRole('button', { name: '确认解除' }).click()
    await editor.waitFor({ state: 'hidden' })
    await detail.waitFor({ state: 'hidden' })
    await count(4)
    for (const name of [
      'SK_Hero.glb',
      'Knight_Source.obj',
      'Knight_Low.glb',
      'Knight_High.glb',
      'T_Knight_BaseColor.png',
      'T_Knight_ORM.png',
    ]) {
      const original = name === 'SK_Hero.glb' ? 'assets/game/knight.glb' : join('assets/knight', name)
      assert.deepEqual(await readFile(join(folder, name)), await readFile(original))
    }
    console.log('PASS real restart, asset persisted, split, all six files byte-identical')
  }
}
