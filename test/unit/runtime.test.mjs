// 运行时里不依赖微信的规则：点击归谁、拖动何时开始、吸附位置、存储。
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { test } from 'node:test'

const require = createRequire(import.meta.url)
const { Touches, pickPress, decide, startsAt } = require('../../runtime/nsh/input/touch.js')
const { snapTarget } = require('../../runtime/nsh/input/scroll.js')
const { Engine } = require('../../runtime/nsh/engine/index.js')
const { ViewPort } = require('../../runtime/nsh/view/index.js')
const { Tree } = require('../../runtime/nsh/view/tree.js')
const { View, describe } = require('../../runtime/nsh/view/nodes.js')
const { createText } = require('../../runtime/nsh/services/text.js')
const { createImages } = require('../../runtime/nsh/services/assets.js')
const { createAudio } = require('../../runtime/nsh/services/audio.js')
const { createTemp } = require('../../runtime/nsh/services/temp.js')
const { createHost } = require('../../runtime/nsh/services/host.js')
const { createStorage } = require('../../runtime/nsh/services/storage.js')

const view = (id, events, props = {}) => ({ id, events: new Set(events), props })

test('点击归最里面能点的视图；它只听长按时，点击归外面的', () => {
  const [inner, outer] = [view(1, ['onLongPress']), view(2, ['onPress', 'onLongPress'])]
  assert.deepEqual(pickPress([view(0, []), outer]), { press: outer, long: outer })
  assert.deepEqual(pickPress([inner, outer]), { press: outer, long: inner })
  assert.deepEqual(pickPress([view(3, ['onPress'], { disabled: true }), outer]).press, outer)
  assert.deepEqual(pickPress([view(0, [])]), { press: null, long: null })
})

test('拖动何时开始：[激活x, 激活y, 放弃x, 放弃y, 方向, 边缘]', () => {
  const none = [null, null, null, null, null, null]
  assert.equal(decide(none, 5, 5), undefined)
  assert.equal(decide(none, 9, 9), true)
  assert.equal(decide([10, null, null, 5, null, null], 2, 8), false)
  assert.equal(decide([null, null, null, null, 'down', null], 0, 12), true)
  assert.equal(decide([null, null, null, null, 'down', null], 0, -12), false)
  assert.equal(decide([null, null, null, null, 'down', null], 14, 2), false)
  assert.equal(startsAt([null, null, null, null, null, 'left'], 10, 300, { width: 375, height: 667 }), true)
  assert.equal(startsAt([null, null, null, null, null, 'left'], 40, 300, { width: 375, height: 667 }), false)
})

test('吸附', () => {
  const scroll = (offset, behavior) => ({ behavior, content: [1000, 100], frame: [0, 0, 300, 100], horizontal: true, offset: [offset, 0] })
  assert.equal(snapTarget(scroll(140, { snapInterval: 100 })), 100)
  assert.equal(snapTarget(scroll(690, { snapInterval: 300 })), 600)
  assert.equal(snapTarget(scroll(200, { snapInterval: 100 })), null)
  assert.equal(snapTarget(scroll(60, { snapOffsets: [0, 50, 400] })), 50)
  assert.equal(snapTarget(scroll(690, { snapOffsets: [0, 900] })), 700)
  assert.equal(snapTarget(scroll(60, { paging: true, snapInterval: 100 })), null)
})

test('存储只看自己前缀的键', () => {
  const data = new Map([['nsh:a:x', '1'], ['other', '2']])
  const storage = createStorage({
    getStorageInfoSync: () => ({ keys: [...data.keys()] }),
    getStorageSync: (k) => data.get(k),
    setStorageSync: (k, v) => data.set(k, v),
    removeStorageSync: (k) => data.delete(k),
  })
  storage.set('nsh:a:y', '3')
  assert.deepEqual(storage.entries('nsh:a:'), { x: '1', y: '3' })
  storage.clear('nsh:a:')
  assert.deepEqual([...data.keys()], ['other'])
})

test('手指下的视图被回收、收不到 touchend：下次按下时当作取消', () => {
  const root = { ...view(1, []), id: 1, kind: 'view', tracked: 1, states: 0, listens: () => false }
  const row = { ...view(2, ['onPress', 'onPressOut']), kind: 'view', tracked: 1, states: 0, listens: () => false }
  const list = { ...view(3, []), kind: 'scroll', locked: true, tracked: 0, listens: () => false }
  const events = []
  const engine = { call() {}, send() {}, event: (id, name) => events.push([id, name]) }
  const port = { touch() {}, view: () => null, tree: { view: () => row, chain: () => [row, root], origin: () => [0, 0], root } }
  const touches = new Touches({ engine, view: port, window: { width: 375, height: 667 }, now: () => 0 })
  const at = (identifier, timeStamp, others = []) => {
    const touch = { identifier, clientX: 10, clientY: 10 }
    return { timeStamp, changedTouches: [touch], touches: [touch, ...others] }
  }
  touches.start(2, at(0, 1))
  touches.points.get(0).locked.push(list)
  // 编号重复使用。
  touches.start(2, at(0, 2))
  assert.equal(touches.points.size, 1)
  assert.equal(list.locked, false)
  assert.deepEqual(events, [[2, 'onPressOut']])
  // 编号不同，旧的已经不在屏幕上。
  touches.start(2, at(5, 3))
  assert.deepEqual([...touches.points.keys()], [5])
  // 真的有两根手指时都留着。
  touches.start(2, at(6, 4, [{ identifier: 5, clientX: 0, clientY: 0 }]))
  assert.deepEqual([...touches.points.keys()], [5, 6])
})

test('还在装载时停下：不再启动', async () => {
  let ready
  const engine = new Engine({ stubs: [], gates: [], baseUrl: '' }, { instantiate: () => new Promise((done) => (ready = done)), randomReady: async () => {} })
  const loading = engine.load()
  engine.stop()
  assert.equal(engine.stopped, true)
  ready({ instance: { exports: { memory: new WebAssembly.Memory({ initial: 1 }), nsh_alloc: () => 0, nsh_dealloc() {}, nsh_set_base_url() {} } } })
  await loading
  engine.call(() => assert.fail('停下之后不能再进引擎'))
})

test('setData 没有回调时，等一会儿继续画', { timeout: 5000 }, async () => {
  const tree = { apply() {}, commands: [], effects: [], movers: new Set(), take: () => new Map([[{ setData() {} }, {}]]) }
  const port = Object.create(ViewPort.prototype)
  Object.assign(port, { tree, surfaces: { update() {}, reconcile() {}, pages: [] }, draw() {}, stats: { setData: 0 }, pending: 0, idle: [], instances: new Map() })
  port.flush()
  assert.equal(port.pending, 1)
  await new Promise((done) => port.whenIdle(done))
  assert.equal(port.pending, 0)
})

test('同一批里拿掉又放回的弹层：保持打开', () => {
  const tree = new Tree({ images: {}, metrics: () => [0, 0], window: {}, warn() {}, components: [] })
  tree.apply([['c', 2, 'view'], ['c', 3, 'modal'], ['i', 1, 2, null], ['i', 1, 3, null]])
  assert.deepEqual(tree.effects.splice(0).map(([name]) => name), ['present'])
  tree.apply([['r', 3], ['i', 2, 3, null]])
  assert.deepEqual(tree.effects, [])
  assert.equal(tree.modals.length, 1)
})

function fakeFiles() {
  const files = new Map()
  const fs = { rmdirSync() { throw new Error('没有') }, mkdirSync() {}, writeFileSync: (p, d) => files.set(p, d), readFileSync: (p) => files.get(p), unlinkSync: (p) => files.delete(p) }
  return { files, wx: { env: { USER_DATA_PATH: 'wxfile://usr' }, getFileSystemManager: () => fs } }
}

test('大图片写成文件，释放时删掉；小的直接带在数据里', () => {
  const { files, wx } = fakeFiles()
  const images = createImages({ show: () => '' }, createTemp(wx))
  images.put('data:image/jpeg;nsh-key=a', new Uint8Array(200000))
  images.put('data:image/png;nsh-key=b', new Uint8Array(10))
  assert.equal(images.source('data:image/jpeg;nsh-key=a'), 'wxfile://usr/nsh-tmp/1.jpg')
  assert.match(images.embed('data:image/jpeg;nsh-key=a'), /^data:image\/jpeg;base64,/)
  assert.match(images.source('data:image/png;nsh-key=b'), /^data:image\/png;base64,/)
  images.release('data:image/jpeg;nsh-key=a')
  assert.equal(files.size, 0)
})

test('host.call：同步接口直接给返回值，多个参数用数组', async () => {
  const calls = []
  const host = createHost({ wx: { setStorageSync: (...a) => void calls.push(a), reportEvent: (...a) => void calls.push(a), getWindowInfo: (...a) => a.length } })
  await host.call('wx.setStorageSync', ['k', 1])
  await host.call('wx.reportEvent', ['id', { a: 1 }])
  assert.equal(await host.call('wx.getWindowInfo', null), 0)
  assert.deepEqual(calls, [['k', 1], ['id', { a: 1 }]])
})

test('画布：每个视图用自己的画布和图片，重画时接着用；太大的写成文件', () => {
  const { files, wx } = fakeFiles()
  const images = createImages({ show: (uri) => uri }, createTemp(wx))
  const tree = new Tree({ images, metrics: () => [0, 0], window: { pixelRatio: 2 }, warn: assert.fail, components: [] })
  const made = []
  let size = 10
  const makeCanvas = (width, height) => {
    const canvas = { width, height, loads: [], getContext: () => new Proxy({}, { get: (t, k) => t[k] || (() => {}), set: () => true }), toDataURL: () => `data:image/png;base64,${'AAAA'.repeat(size)}` }
    canvas.createImage = () => (canvas.loads.push({}), canvas.loads.at(-1))
    made.push(canvas)
    return canvas
  }
  const port = Object.assign(Object.create(ViewPort.prototype), { tree, options: { images, makeCanvas, window: tree.window }, flushSoon() {} })
  const drawing = [['drawImage', 'asset:/a.png', null, 0, 0]]
  for (const id of [2, 3]) tree.apply([['c', id, 'canvas'], ['i', 1, id, null], ['f', id, 0, 0, 50, 40], ['cv', id, drawing]])
  port.draw()
  assert.deepEqual(made.map((c) => [c.width, c.height, c.loads.length]), [[100, 80, 1], [100, 80, 1]])
  made[0].loads[0].onload()
  assert.deepEqual([...tree.drawings].map((v) => v.id), [2])
  size = 200000
  tree.apply([['f', 2, 0, 0, 60, 40]])
  port.draw()
  port.tree.drawings.add(tree.view(2))
  port.draw()
  assert.deepEqual([made.length, made[0].width, made[0].loads.length], [2, 120, 1])
  assert.equal(tree.view(2).picture, 'wxfile://usr/nsh-tmp/2.png')
  assert.deepEqual([...files.keys()], ['wxfile://usr/nsh-tmp/2.png'])
  tree.apply([['d', 2]])
  assert.equal(files.size, 0)
})

test('删掉文字时，它的链接也删掉', () => {
  const tree = new Tree({ images: {}, metrics: () => [0, 0], window: {}, warn() {}, components: [] })
  tree.apply([['c', 2, 'text'], ['i', 1, 2, null], ['t', 2, 0, 0, 10, 10, [], [], false, null, '#000', null, [[9, ['onPress']]]]])
  assert.ok(tree.view(9))
  tree.apply([['d', 2]])
  assert.equal(tree.views.size, 1)
})

test('声音的临时文件：卸载和装不上时删掉', () => {
  const { files, wx } = fakeFiles()
  const contexts = []
  wx.createInnerAudioContext = () => {
    const context = { destroy() {}, onCanplay() {}, onError: (f) => (context.fail = f) }
    contexts.push(context)
    return context
  }
  const events = []
  const audio = createAudio({ wx, engineOf: () => ({ event: (...a) => events.push(a[2].event) }), assets: {}, temp: createTemp(wx) })
  const wav = Buffer.from('RIFF0000WAVE').toString('base64')
  audio.commands.audioLoad(1, wav, '', 0)
  audio.commands.audioLoad(2, wav, '', 0)
  assert.deepEqual([...files.keys()].map((p) => p.split('/').pop()), ['1.wav', '2.wav'])
  audio.commands.audioUnload(1)
  contexts[1].fail({ errMsg: '坏的' })
  assert.equal(files.size, 0)
  assert.deepEqual(events, ['failed'])
})

/** 触摸测试用的视图链（从里到外）和引擎。 */
function gestureKit(chain) {
  chain.forEach((v, i) => (v.parent = chain[i + 1] || null))
  const calls = []
  const wasm = new Proxy({}, { get: (_, name) => (...args) => calls.push([name, ...args]) })
  const engine = { call: (f) => void f(wasm), send() {}, event: (id, name) => calls.push([name, id]) }
  const tree = new Tree({ window: { width: 375, height: 667 }, warn() {} })
  for (const v of chain) tree.views.set(v.id, v)
  const touches = new Touches({ engine, view: { touch() {}, view: (id) => tree.view(id), tree }, window: { width: 375, height: 667 }, now: () => 0 })
  let stamp = 0
  const event = (x, y) => ({ timeStamp: ++stamp, changedTouches: [{ identifier: 0, clientX: x, clientY: y }], touches: [{ identifier: 0, clientX: x, clientY: y }] })
  const pans = () => calls.filter(([name]) => name === 'nsh_pan').map(([, id, phase]) => [id, phase])
  return { touches, calls, pans, start: (x, y) => touches.start(chain[0].id, event(x, y)), move: (x, y) => touches.move(chain[0].id, event(x, y)), end: (x, y) => touches.end(chain[0].id, event(x, y)), tap: (x, y) => touches.tap(chain[0].id, { ...event(x, y), detail: { x, y } }) }
}
const panning = (id, pan, props = {}) => Object.assign(new View(id, 'view'), { gestures: { pan, pinch: false, rotation: false }, props })

test('只拖一个方向的视图：另一个方向归外面，外面的滚动不拦', () => {
  const [row, page] = [panning(2, 1), panning(3, 2)]
  const across = gestureKit([row, page])
  across.start(100, 100)
  across.move(120, 102)
  assert.deepEqual(across.pans(), [[2, 0], [2, 1]])
  const down = gestureKit([panning(2, 1), panning(3, 2)])
  down.start(100, 100)
  down.move(102, 120)
  assert.deepEqual(down.pans(), [[3, 0], [3, 1]])
  // 方向不合时可以拐过来；走远了就不再接。
  const turn = gestureKit([panning(2, 1)])
  turn.start(100, 100)
  turn.move(100, 110)
  turn.move(115, 110)
  assert.deepEqual(turn.pans(), [[2, 0], [2, 1]])
  const far = gestureKit([panning(2, 1)])
  far.start(100, 100)
  far.move(100, 130)
  far.move(180, 130)
  assert.deepEqual(far.pans(), [])

  const tree = new Tree({ window: { width: 375, height: 667 }, warn() {} })
  const caught = (pan, ...around) => {
    const v = panning(9, pan)
    around.reduce((inner, horizontal, i) => (inner.parent = Object.assign(new View(20 + i, 'scroll'), { horizontal })), v)
    return !!describe(v, tree).g
  }
  // 横拖：外面没有滚动区、在竖向的里面都让；在横向的里面不让。
  assert.deepEqual([caught(1), caught(1, false), caught(1, true), caught(1, false, true)], [false, false, true, true])
  // 竖拖：只在横向滚动区里才让。
  assert.deepEqual([caught(2), caught(2, true), caught(2, false), caught(2, true, false)], [true, false, true, true])
  assert.equal(caught(3, false), true)
})

test('拖动的视图后来才放进滚动区、滚动区换了方向：重新算拦不拦', () => {
  const tree = new Tree({ window: { width: 375, height: 667 }, warn() {} })
  const run = (...ops) => (tree.apply(ops), tree.take(() => null), !!tree.view(12).data.g)
  assert.equal(run(['c', 12, 'view'], ['c', 11, 'view'], ['g', 12, 1, false, false], ['i', 11, 12, null], ['i', 1, 11, null]), false)
  assert.equal(run(['c', 10, 'scroll'], ['sc', 10, true, true, false, false], ['i', 1, 10, null], ['i', 10, 11, null]), true)
  assert.equal(run(['sc', 10, false, true, false, false]), false)
  tree.apply([['d', 12]])
  assert.equal(tree.draggers.size, 0)
})

test('手势归了滚动区以后，外面的拖动不再抢', () => {
  const scroll = (offset, horizontal = false) => Object.assign(new View(2, 'scroll'), { content: [1000, 1000], frame: [0, 0, 100, 300], offset, horizontal, behavior: {} })
  // 里面的列表滚到顶之后，接着往下拖。
  const inner = scroll([0, 8])
  const sheet = gestureKit([inner, panning(3, 3)])
  sheet.start(50, 50)
  sheet.move(50, 60)
  inner.offset = [0, 0]
  sheet.move(50, 70)
  sheet.move(50, 120)
  assert.deepEqual(sheet.pans(), [])
  // 列表本来就在顶上：归外面。
  const top = gestureKit([scroll([0, 0]), panning(3, 3)])
  top.start(50, 50)
  top.move(50, 60)
  assert.deepEqual(top.pans(), [[3, 0], [3, 1]])
  // 页面已经在竖着滚，再拐成横的。
  const page = scroll([0, 100])
  const row = gestureKit([panning(3, 1), page])
  row.start(50, 50)
  row.move(50, 42)
  page.offset = [0, 108]
  row.move(70, 42)
  assert.deepEqual(row.pans(), [])
})

test('里面的 PanResponder 拿到手势：外面的拖动取消，也不算点击', () => {
  const [inner, outer] = [Object.assign(new View(2, 'view'), { events: new Set(['onTouch', 'onPress']) }), panning(3, 3)]
  const late = gestureKit([inner, outer])
  late.start(100, 100)
  late.move(120, 100)
  late.touches.blockPans(inner)
  late.move(140, 100)
  late.end(140, 100)
  late.tap(140, 100)
  assert.deepEqual(late.pans(), [[3, 0], [3, 1], [3, 3]])
  assert.equal(late.calls.some(([name]) => name === 'onPress'), false)
  const early = gestureKit([Object.assign(new View(2, 'view'), { events: new Set(['onTouch']) }), panning(3, 3)])
  early.start(100, 100)
  early.touches.blockPans(early.touches.points.get(0) && early.touches.view.view(2))
  early.move(140, 100)
  assert.deepEqual(early.pans(), [])
})

test('文字：两端对齐的空格、连写的零宽连接符', () => {
  const tree = new Tree({ window: { width: 375, height: 667 }, warn() {} })
  tree.apply([
    ['c', 5, 'view'],
    ['t', 5, 0, 0, 0, 0, [[0, 0, 'a b', null, 0, null, null, null, false, 4], [0, 20, 'xyz', null, 0, [[0, 3, 0]], null, null, true, null, 3], [0, 40, 'c', null, 0]], [], true, null, null, null, [[6, []]]],
  ])
  const [spread, linked, plain] = describe(tree.view(5), tree).r
  assert.match(spread.s, /word-spacing:4px/)
  assert.equal(spread.x, 'a b')
  assert.equal(linked.x, '\u200dxyz\u200d')
  assert.deepEqual(linked.g.map((g) => g.x), ['\u200dxyz\u200d'])
  assert.equal(plain.x, 'c')
  assert.doesNotMatch(plain.s, /word-spacing/)

  const text = createText({ measureText: (s) => ({ width: s.length * 10 }) })
  assert.deepEqual([...text.clusters('10px a', '', 0, 5, 'a b c', [0, 1, 2, 3, 4, 5], false)], [0, 10, 25, 35, 50, 60])
  assert.deepEqual([...text.clusters('10px a', '', 0, 0, 'a b', [2, 3], false)], [20, 30])
})

test('引擎要的随机数：先备好再初始化；取不到时报失败', async () => {
  const order = []
  const memory = new WebAssembly.Memory({ initial: 1 })
  let imports
  const engine = new Engine({ stubs: [], gates: [], baseUrl: '' }, {
    instantiate: async (_, given) => {
      imports = given
      return { instance: { exports: { memory, nsh_app_init: () => order.push('init'), nsh_alloc: () => 0, nsh_dealloc() {}, nsh_set_base_url() {} } } }
    },
    randomReady: async () => {
      await new Promise((done) => setTimeout(done, 5))
      order.push('random')
    },
    random: (bytes) => {
      if (bytes.length > 4) throw new Error('用完了')
      bytes.fill(7)
    },
  })
  await engine.load()
  assert.deepEqual(order, ['random', 'init'])
  assert.equal(imports.env.__nsh_random_fill(16, 4), 0)
  assert.deepEqual([...new Uint8Array(memory.buffer, 15, 6)], [0, 7, 7, 7, 7, 0])
  assert.equal(imports.env.__nsh_random_fill(16, 5), -1)
})
