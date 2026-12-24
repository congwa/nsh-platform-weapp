// 页面栈、懒加载、浮层、列表、生命周期。
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { sleep } from '../harness/run.mjs'
import { openKit, skip } from './kit.mjs'

let p
before(async () => (p = await openKit({ query: `?url=${encodeURIComponent('/item?q=100%&a=中')}` })), { timeout: 60000 })
after(() => p && p.close())
const text = () => p.evaluate('pages.at(-1).element.innerText')

test('从转发的地址打开；再转发带着同一个地址', skip, async () => {
  await p.waitText('环境 web light active wifi 375')
  assert.equal(await p.evaluate(`app().host.shareCard('menu').path`), `/pages/index/index?url=${encodeURIComponent('/item?q=100%&a=中')}`)
})

test('抽屉：打开，点遮罩关闭', skip, async () => {
  await p.tap('抽屉')
  await p.waitText('抽屉里的字')
  await sleep(500)
  await p.tap([187, 80])
  await p.until(`!pages.at(-1).element.innerText.includes('抽屉里的字')`)
})

test('对话框：点遮罩关闭', skip, async () => {
  await p.tap('对话框')
  await p.waitText('对话框里的字')
  await sleep(400)
  await p.tap([20, 640])
  await p.until(`!pages.at(-1).element.innerText.includes('对话框里的字')`)
  assert.equal(await p.evaluate('pages.length'), 1)
})

test('长列表：只建看得见的行；滚动、下拉刷新', skip, async () => {
  await p.tap('长列表')
  await p.until('pages.length === 2')
  await p.waitText('第 0 行')
  assert.ok((await p.evaluate(`pages.at(-1).element.innerText.match(/第 \\d+ 行/g).length`)) < 60)
  await p.evaluate(`void pages.at(-1).element.querySelector('scroll-view').scrollTo(0, 20000)`)
  await p.waitText('第 460 行')
  await p.until(`/位置 20000/.test(pages.at(-1).element.innerText)`)
  await p.evaluate(`void pages.at(-1).element.querySelector('scroll-view').scrollTo(0, 0)`)
  await p.waitText('第 0 行')
  const scroll = `(() => { const el = pages.at(-1).element.querySelector('scroll-view'); el.__wxElement.triggerEvent('refresherrefresh', {}, {}) })()`
  await p.evaluate(scroll)
  await p.until(`/刷新 1 次/.test(pages.at(-1).element.innerText)`)
  await p.until(`app().view.view(+pages.at(-1).element.querySelector('scroll-view').dataset.i).data.s.f === false`)
})

test('画在栈上面的角标跟到新页面，返回后还在', skip, async () => {
  assert.match(await text(), /最上面的角标/)
  await p.evaluate('back()')
  await p.until('pages.length === 1')
  assert.match(await text(), /最上面的角标/)
})

test('页面打不开时稍后再试，之后返回照常', skip, async () => {
  await p.evaluate(`{ const open = wx.navigateTo; let left = 1; wx.navigateTo = (o) => { if (left-- > 0) { const e = { errMsg: 'navigateTo:fail' }; setTimeout(() => (o.fail(e), o.complete(e))) } else open(o) } }`)
  await p.tap('表单')
  await sleep(300)
  assert.equal(await p.evaluate('pages.length'), 1)
  await p.until('pages.length === 2')
  await p.evaluate('back()')
  await p.until('pages.length === 1 && app().view.surfaces.wanted.length === 1')
})

test('懒加载的代码块', skip, async () => {
  await p.tap('懒加载')
  await p.waitText('懒加载的屏 1')
  await p.until('pages.length === 2')
  await p.tap('乙')
  await p.waitText('选中 b')
})

test('超过页面栈上限的屏画在最上面的页面，返回时逐屏退', skip, async () => {
  for (let depth = 2; depth <= 11; depth++) {
    await p.tap('再进一层', { last: true })
    await p.waitText(`懒加载的屏 ${depth}`)
    await sleep(360)
  }
  assert.equal(await p.evaluate('pages.length'), 9)
  const top = () => p.evaluate(`document.elementsFromPoint(187, 300).map((e) => e.textContent.match(/懒加载的屏 \\d+/)).find(Boolean)?.[0]`)
  assert.equal(await top(), '懒加载的屏 11')
  await p.evaluate('back()')
  await p.until(`app().view.surfaces.deep.length === 2 && pages.length === 9 && !app().view.surfaces.busy`)
  await sleep(400)
  assert.equal(await top(), '懒加载的屏 10')
  await p.tap('回首页', { last: true })
  await p.until('pages.length === 1')
  assert.match(await text(), /结果/)
})

test('主题、窗口、前后台', skip, async () => {
  await p.evaluate(`fire('ThemeChange', { theme: 'dark' })`)
  await p.waitText('环境 web dark active wifi 375')
  await p.evaluate(`fire('NetworkStatusChange', { isConnected: true, networkType: '4g' })`)
  await p.until(`/环境 web dark active (cellular|4g)/.test(pages.at(-1).element.innerText)`)
  await p.evaluate(`fire('AppHide')`)
  await p.until(`/ background /.test(pages.at(-1).element.innerText)`).catch(async (e) => assert.fail(e))
  await p.evaluate(`fire('AppShow', {})`)
  await p.until(`/ active /.test(pages.at(-1).element.innerText)`)
  assert.deepEqual(await p.errors(), [])
})
