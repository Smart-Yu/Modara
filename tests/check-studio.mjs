import assert from 'node:assert/strict'
import { setTimeout as sleep } from 'node:timers/promises'
export async function checkStudio({ page, mode, snap, until }) {
  const at = (q) => page.locator(q)
  const button = (name) => page.getByRole('button', { name, exact: true })
  const choose = async (suffix) => {
    await at('.asset-file').filter({ hasText: suffix }).first().click()
  }
  const shape = async () => {
    await at('.fd-geometry').getByText('9,044', { exact: true }).waitFor()
    await sleep(350)
  }
  await page.setViewportSize({ width: 1390, height: 895 })
  await at('.fd-dialog').waitFor()
  assert.equal(await at('.asset-file').count(), 6)
  await shape()
  const motion = page.getByLabel('动作片段', { exact: true })
  const seek = page.getByLabel('动作进度', { exact: true })
  await motion.waitFor()
  assert.equal(await motion.locator('option').count(), 2)
  const captions = await motion.locator('option').allTextContents()
  console.log('CLIPS', captions, await at('.fd-properties').innerText())
  assert.match(await at('.fd-properties').innerText(), /16 根/)
  assert.match(await at('.fd-properties').innerText(), /已加载 1 张颜色贴图/)
  const project = (name) => at('.sidenav .side-item').getByText(name, { exact: true }).first().click()
  if (mode === 'studio-restart') {
    if (process.env.MODARA_TEST_BLENDER) {
      await choose('.blend')
      await button('刷新预览').waitFor()
      await shape()
      console.log('PASS cached Blender preview')
    }
    await page.keyboard.press('Escape')
    await at('.fd-dialog').waitFor({ state: 'hidden' })
    await project('验收项目')
    await at('.gallery article')
      .filter({ hasText: 'Tower' })
      .filter({ hasNotText: 'preview' })
      .first()
      .locator('.picture')
      .dblclick()
    await at('.studio-empty')
      .getByText(/Maya 2025/)
      .waitFor()
    await at('.studio-empty img').waitFor()
    await button('查看相邻导出件 · GLB').click()
    await at('.fd-geometry').waitFor()
    await page.keyboard.press('Escape')
    await at('.gallery article').filter({ hasText: 'Detail' }).first().locator('.picture').dblclick()
    await at('.studio-empty').getByText('3ds Max', { exact: true }).waitFor()
    console.log('PASS Maya and Max fallback, neighboring 3D preview in scratch project')
    console.log('PASS FBX restart')
    return
  }
  if (process.env.MODARA_TEST_BLENDER) {
    await choose('.blend')
    await button('生成三维预览').click()
    await button('刷新预览').waitFor({ timeout: 50000 })
    await shape()
    assert.equal(await motion.locator('option').count(), 2)
    await at('.asset-file').filter({ hasText: '.blend' }).locator('img').waitFor()
    await page.mouse.move(15, 15)
    await snap('blender')
    await choose('.fbx')
    await shape()
    await motion.waitFor()
    console.log('PASS Blender conversion with two clips')
  }
  await motion.selectOption('1')
  await motion.selectOption('0')
  await until(async () => Number(await seek.inputValue()) > 0.1)
  await button('暂停动作').click()
  await page.getByLabel('播放速度').selectOption('0.5')
  await button('循环播放').click()
  await seek.press('End')
  assert.ok(Number(await seek.inputValue()) > 2)
  await seek.press('Home')
  assert.equal(Number(await seek.inputValue()), 0)
  await seek.evaluate((el) => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set.call(el, 1.4)
    el.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await sleep(1700)
  await seek.blur()
  await page.mouse.move(15, 15)
  await snap('studio')
  await page.setViewportSize({ width: 900, height: 610 })
  await sleep(350)
  const controls = await at('.fv-player').evaluate((el) => {
    const rect = el.getBoundingClientRect()
    return { width: rect.width, scrollWidth: el.scrollWidth, bottom: rect.bottom, left: rect.left }
  })
  assert.ok(
    controls.width + 1 >= controls.scrollWidth && controls.left > 0 && controls.bottom < 610,
    JSON.stringify(controls),
  )
  await snap('compact')
  await page.setViewportSize({ width: 1390, height: 895 })
  await sleep(350)
  await button('显示骨骼').click()
  await sleep(400)
  await page.mouse.move(15, 15)
  await sleep(260)
  await snap('skeleton')
  await choose('.ma')
  await shape()
  assert.equal(await motion.count(), 0)
  await snap('maya')
  await choose('.3ds')
  await shape()
  await snap('3ds')
  await choose('.glb')
  await sleep(80)
  await shape()
  assert.equal(await motion.locator('option').count(), 2)
  await snap('gltf')
  for (const [target, label] of [
    ['unity', 'Unity'],
    ['unreal', 'Unreal Engine'],
    ['godot', 'Godot'],
    ['custom', '自研引擎'],
  ]) {
    await button('交付').click()
    await button(label).click()
    await at('.delivery-review li').first().waitFor()
    assert.equal(await at('.delivery-review li').count(), 2)
    await sleep(250)
    if (target === 'godot') await snap('delivery')
    await button('生成交付包').click()
    await button('打开交付包').waitFor()
    const path = await at('.delivery-done code').textContent()
    assert.ok(path.includes('_' + target + '_'))
    if (target === 'unity') await snap('receipt')
    await button('完成').click()
    console.log('PASS packaged', target)
  }
  await page.keyboard.press('Escape')
  await at('.fd-dialog').waitFor({ state: 'hidden' })
  for (const [name, count, mode] of [
    ['赤焰骑士 · 动作测试', 4, 'character'],
    ['雾林远征', 10, 'game'],
    ['松间小屋', 5, 'architecture'],
    ['桌面物件', 7, 'general'],
  ]) {
    await project(name)
    await until(async () => (await at('.gallery article').count()) === count)
    await until(
      async () =>
        await at('.gallery article img').evaluateAll(
          (imgs) => imgs.length >= 4 && imgs.every((o) => o.naturalWidth > 0),
        ),
    )
    await sleep(350)
    await page.mouse.move(1000, 30)
    await snap(mode)
  }
  await project('项目首页')
  await page.getByRole('heading', { level: 1, name: '项目首页' }).waitFor()
  await at('.game-home').waitFor()
  await page.mouse.move(1000, 30)
  await sleep(800)
  assert.equal(await at('.sidenav .projects .side-item').count(), 4)
  await snap('home')
  console.log('PASS FBX external textures, bones, playback, pause, speed, scrub, MA, 3DS, GLB')
}
