// 官方 tasks 例子的完整流程：test/apps/tasks 是它的副本。
import assert from 'node:assert/strict'
import path from 'node:path'
import { after, before, test } from 'node:test'
import { chrome, open } from '../harness/run.mjs'

const APP = path.join(import.meta.dirname, '../apps/tasks')
let p
before(async () => (p = await open(APP)), { timeout: 60000 })
after(() => p && p.close())
const opts = { skip: chrome ? false : '没有 Chrome' }

test('首屏：引擎排好版，两条任务', opts, async () => {
  await p.waitText('Read the coding guides')
  await p.waitText('Write the first page')
  assert.equal(await p.evaluate(`pages.at(-1).element.querySelector('input').placeholder`), 'New task')
})

test('输入后添加，输入框清空', opts, async () => {
  await p.tap([100, 62]) // 点在边距上也聚焦
  await p.until(`document.activeElement.tagName === 'INPUT'`)
  await p.type('Buy milk')
  await p.tap('Add')
  await p.waitText('Buy milk')
  await p.until(`pages.at(-1).element.querySelector('input').value === ''`)
})

test('打开详情是一个新的原生页面', opts, async () => {
  await p.tap('Buy milk')
  await p.until('pages.length === 2')
  await p.waitText('Remove')
})

test('开关切换后，状态写回列表', opts, async () => {
  await p.tap('Done')
  await p.until(`app().view.tree.views.size && [...pages.at(-1).element.querySelectorAll('view')].some((e) => /translateX\\(20px\\)/.test(e.getAttribute('style')))`)
})

test('确认删除后返回，列表里没有它', opts, async () => {
  await p.tap('Remove')
  await p.until(`pages.at(-1).page.data.dlg`)
  await p.tap(await p.evaluate(`(() => { const b = [...document.querySelectorAll('.nsh-destructive')].at(-1).getBoundingClientRect(); return [b.x + b.width / 2, b.y + b.height / 2] })()`))
  await p.until('pages.length === 1')
  await p.until(`!pages[0].element.innerText.includes('Buy milk')`)
})

test('系统返回：微信先关页面，应用的栈跟上，还能再打开', opts, async () => {
  for (let i = 0; i < 2; i++) {
    await p.tap('Write the first page')
    await p.until('pages.length === 2')
    await p.waitText('Remove')
    await p.evaluate('back()')
    await p.until('pages.length === 1')
    await p.until(`app().view.surfaces.wanted.length === 1`)
  }
})

test('应用自己的返回按钮关掉页面', opts, async () => {
  await p.tap('Write the first page')
  await p.waitText('Back')
  await p.tap('Back')
  await p.until('pages.length === 1')
})

test('没有任何报错', opts, async () => assert.deepEqual(await p.errors(), []))
