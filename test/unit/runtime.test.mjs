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
  const engine = new Engine({ stubs: [], gates: [], baseUrl: '' }, { instantiate: () => new Promise((done) => (ready = done)) })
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
