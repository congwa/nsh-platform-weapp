// 平台能力：存储、剪贴板、链接、宿主、网络、对话框、声音、原生组件。
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { sleep } from '../harness/run.mjs'
import { act, center, openKit, result, skip } from './kit.mjs'

let p
const api = (req, res, url) => {
  if (url.pathname === '/api/slow') return void setTimeout(() => res.end('late'), 3000)
  let body = ''
  req.on('data', (d) => (body += d))
  req.on('end', () => res.writeHead(201, { 'x-test': 'yes', 'content-type': 'application/json' }).end(JSON.stringify({ method: req.method, got: JSON.parse(body) })))
}
before(async () => (p = await openKit({ api })), { timeout: 60000 })
after(() => p && p.close())
const last = async (name) => (await p.calls()).filter((c) => c[0] === name).at(-1)

test('环境：平台、主题、网络、窗口', skip, () => p.waitText('环境 web light active wifi 375'))

test('存储写进微信存储', skip, async () => {
  await act(p, '存', '值 1')
  assert.deepEqual(await p.evaluate(`[...stored].filter(([k]) => k.endsWith('k')).map(([, v]) => v)`), ['值 1'])
  await act(p, '读', '读到 值 1')
})

test('剪贴板', skip, async () => {
  await act(p, '复制', '复制 written')
  await act(p, '粘贴', '粘贴 复制的字')
})

test('打开链接：电话、网页、不认识的', skip, async () => {
  await act(p, '电话', '{"opened":true}')
  assert.deepEqual(await last('call'), ['call', '10086'])
  await p.tap('网页')
  await p.until('pages.length === 2')
  assert.match((await last('navigateTo'))[1], /^\/pages\/web\/index\?url=https%3A%2F%2Fexample\.com%2Fa%3Fb%3D1$/)
  await p.evaluate('back()')
  await act(p, '不认识的链接', '{"opened":false}')
})

test('宿主：微信接口、应用自己的方法、事件、错误', skip, async () => {
  await act(p, '登录', '{"code":"code-1"}')
  await act(p, '同步接口', '375')
  await act(p, '宿主加法', '5')
  await act(p, '宿主失败', '失败：宿主拒绝')
  await act(p, '没有的方法', /失败：没有宿主方法nothing/)
  await act(p, '宿主事件', '宿主说 7')
})

test('网络请求和取消', skip, async () => {
  await act(p, '请求', '201 yes {"method":"POST","got":{"a":1}}')
  await act(p, '请求取消', /失败：.*[aA]bort/)
})

test('标准库和包内文件', skip, async () => {
  await act(p, '标准库', 'https://a.b/x?y=1 YWJj 中文 36')
  await act(p, '文字文件', '包里的文字文件')
})

test('两个按钮的提示用微信的对话框，三个按钮的自己画', skip, async () => {
  await p.tap('提示')
  await p.until('window.answerModal')
  assert.deepEqual(await last('modal'), ['modal', '标题', '正文', '好', '取消'])
  await p.evaluate('void answerModal(true)')
  await result(p, '选了 yes')
  await p.tap('三个按钮')
  await p.until('pages.at(-1).page.data.dlg')
  await p.tap([10, 20]) // 点遮罩：警告框不关
  assert.equal(await p.evaluate('!!pages.at(-1).page.data.dlg'), true)
  const at = await p.evaluate(`(() => { const e = [...pages.at(-1).element.querySelectorAll('view')].filter((e) => e.textContent === '第二个').at(-1); const b = e.getBoundingClientRect(); return [b.x + b.width / 2, b.y + b.height / 2] })()`)
  await p.tap(at)
  await result(p, '选了 b')
  assert.equal(await p.evaluate('!!pages.at(-1).page.data.dlg'), false)
})

test('短音频', skip, () => act(p, '声音', '声音装好了'))

test('原生组件：属性、事件', skip, async () => {
  await p.tap('计数 1')
  await p.waitText('计数 2')
})

test('滑块拖动', skip, async () => {
  const [x, y] = await p.until(`(() => { const t = [...pages.at(-1).element.querySelectorAll('text')].find((e) => /^滑块/.test(e.textContent)).getBoundingClientRect(); return [82, t.y - 38] })()`)
  await p.drag([x, y], [x + 150, y])
  const value = Number(await p.evaluate(`pages.at(-1).element.innerText.match(/滑块 (\\d+)/)[1]`))
  assert.ok(value > 50 && value < 75, `滑块 ${value}`)
})

test('横着拖的一行：竖着划时外面照常滚动，横着拖时外面不动', skip, async () => {
  const row = `[...pages.at(-1).element.querySelectorAll('text')].find((e) => e.textContent === '横着拖')`
  const scroller = `(() => { let e = ${row}; while (e && e.scrollHeight <= e.clientHeight + 1 || getComputedStyle(e).overflowY === 'hidden') e = e.parentElement; return e })()`
  await p.evaluate(`${row}.scrollIntoView({ block: 'center' })`)
  await sleep(300)
  const top = () => p.evaluate(`${scroller}.scrollTop`)
  const y = () => p.evaluate(`(() => { const b = ${row}.getBoundingClientRect(); return b.y + b.height / 2 })()`)
  const before = await top()
  await p.drag([60, await y()], [180, (await y()) + 6])
  await p.waitText('拖了 120')
  assert.equal(await top(), before)
  await p.drag([60, await y()], [62, (await y()) - 80])
  await p.until(`${scroller}.scrollTop > ${before + 40}`)
  assert.match(await p.text(), /拖了 120/)
  await p.evaluate(`${scroller}.scrollTo(0, 0)`)
  await sleep(300)
})

test('竖着拖的手柄放在竖向滚动区里：只动手柄，外面不跟着滚', skip, async () => {
  const handle = `[...pages.at(-1).element.querySelectorAll('text')].find((e) => e.textContent === '竖着拖')`
  const tops = () => p.evaluate(`(() => { const out = []; for (let e = ${handle}; e && e.nodeType === 1; e = e.parentElement) out.push(e.scrollTop); return out.join() })()`)
  await p.evaluate(`${handle}.scrollIntoView({ block: 'center' })`)
  await sleep(300)
  const before = await tops()
  assert.match(before, /[1-9]/)
  const [x, y] = await p.evaluate(center(handle))
  // 一步就走出很远：不拦的话，锁住滚动区之前它已经滚了。
  await p.drag([x, y], [x + 4, y - 90], { steps: 2 })
  await p.waitText('拉了 -90')
  assert.equal(await tops(), before)
  await p.evaluate(`{ for (let e = ${handle}; e && e.nodeType === 1; e = e.parentElement) e.scrollTop = 0 }`)
  await sleep(300)
})

test('扩展：能导入，安装时报平台不支持', skip, () => act(p, '扩展', '0 个，ERR_FEATURE_UNAVAILABLE_ON_PLATFORM'))

test('开发版的错误提示能点掉；引擎停了的留着', skip, async () => {
  const shown = () => p.evaluate('pages.at(-1).page.data.err')
  await p.evaluate(`{ const { error } = console; console.error = () => {}; app().report(new Error('试一下'), false); console.error = error }`)
  assert.match(await shown(), /试一下/)
  await p.tap([180, 300])
  assert.equal(await shown(), '')
  await act(p, '宿主加法', '5')
})

test('处理函数里的错误写进日志，应用继续运行', skip, async () => {
  await act(p, '报错', '失败：按钮里的错误')
  await act(p, '宿主加法', '5')
  assert.deepEqual(await p.errors(), [])
})
