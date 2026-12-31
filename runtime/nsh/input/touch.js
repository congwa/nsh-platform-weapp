// 触摸 → 引擎事件（官方 `nsh.js` 的 `pointerDown` / `pointerMove` / `pointerUp`）。
// 组件把原始事件和最里面的视图编号交过来，按哪个视图、算不算点击在这里定。
// 点击用微信的 `tap`：滚动和拖动由微信判断，不会误报。
'use strict'

const { ROOT_ID, PRESSED, panAxes } = require('../view/nodes.js')

const TAPS = ['onPress', 'onPressIn', 'onPressOut']
const PRESSES = [...TAPS, 'onLongPress']
const SLOP = 10
const PAN_SLOP = 6
/** 方向不合的拖动，走出这么远之前还可以拐过来。 */
const PAN_TURN = 24
const VELOCITY_MS = 100
const DOUBLE_MS = 300

/** 谁接这次按下：最里面能点的视图；它只听长按时，点击归外面能点的。 */
function pickPress(chain) {
  let long = null
  for (const view of chain) {
    if (view.props.disabled || !PRESSES.some((n) => view.events.has(n))) continue
    const taps = TAPS.some((n) => view.events.has(n))
    if (!long) {
      if (taps) return { press: view, long: view.events.has('onLongPress') ? view : null }
      long = view
    } else if (taps) return { press: view, long }
  }
  return { press: null, long }
}

/** `panActivation` 是否已满足：true 开始，false 放弃，undefined 还不确定。 */
function decide(activation, dx, dy) {
  const [ax, ay, fx, fy, direction, edge] = activation
  const past = (limit, d) => limit != null && Math.abs(d) > limit
  if (past(fx, dx) || past(fy, dy)) return false
  const way = edge != null ? { left: 'right', right: 'left', top: 'down', bottom: 'up' }[edge] : direction
  if (way) {
    const horizontal = way === 'left' || way === 'right'
    const along = (way === 'right' || way === 'down' ? 1 : -1) * (horizontal ? dx : dy)
    const across = Math.abs(horizontal ? dy : dx)
    const limit = (horizontal ? ax : ay) == null ? 10 : horizontal ? ax : ay
    if (along > limit && along >= across) return true
    const acrossFails = (horizontal ? fy : fx) == null && across > limit && across > along
    return -along > limit || acrossFails ? false : undefined
  }
  const active = ax == null && ay == null ? Math.hypot(dx, dy) > 10 : past(ax, dx) || past(ay, dy)
  return active ? true : undefined
}

function startsAt(activation, x, y, { width, height }) {
  switch (activation && activation[5]) {
    case 'left':
      return x <= 20
    case 'right':
      return x >= width - 20
    case 'top':
      return y <= 20
    case 'bottom':
      return y >= height - 20
    default:
      return true
  }
}

class Touches {
  constructor({ engine, view, window, now }) {
    Object.assign(this, { engine, view, window, now })
    this.points = new Map()
    this.pair = null
    this.lastTap = null
    /** 冒泡会让外层组件再报一次同一个事件。 */
    this.seen = { start: '', move: '', end: '', tap: '', longpress: '' }
  }

  again(kind, e) {
    const touch = (e.changedTouches && e.changedTouches[0]) || e.detail || {}
    const key = `${e.timeStamp}/${touch.identifier}/${touch.clientX === undefined ? touch.x : touch.clientX}/${touch.clientY === undefined ? touch.y : touch.clientY}`
    if (this.seen[kind] === key) return true
    this.seen[kind] = key
    return false
  }

  chainOf(id) {
    const { tree } = this.view
    const start = tree.view(id)
    if (!start) return []
    const chain = tree.chain(start)
    if (chain[chain.length - 1].id !== ROOT_ID && !chain.some((v) => v.kind === 'modal')) chain.push(tree.root)
    return chain
  }

  setState(view, state, on) {
    const next = on ? view.states | state : view.states & ~state
    if (next === view.states) return
    view.states = next
    if (view.tracked & state) this.engine.call((w) => w.nsh_states(view.id, next))
  }

  payload(view, point) {
    const [left, top] = this.view.tree.origin(view.kind === 'link' ? view.parent : view)
    return {
      position: { x: point.x - left, y: point.y - top },
      pagePosition: { x: point.x, y: point.y },
      modifiers: { control: false, alt: false, shift: false, platform: false },
      clicks: point.clicks || 1,
    }
  }

  start(id, e) {
    if (this.again('start', e)) return
    this.engine.call((w) => w.nsh_input_modality && w.nsh_input_modality(1))
    const chain = this.chainOf(id)
    this.dropLost(e)
    for (const touch of e.changedTouches) this.down(chain, touch)
  }

  /**
   * 手指按着的节点被移走时（虚拟列表滚动会回收行），微信不再送来它的 `touchend`。
   * 下一次按下时，把已经不在屏幕上的手指当作取消。
   */
  dropLost(e) {
    const starting = new Set(e.changedTouches.map((t) => t.identifier))
    const live = new Set((e.touches || []).map((t) => t.identifier))
    for (const point of [...this.points.values()]) {
      if (starting.has(point.id) || (e.touches && !live.has(point.id))) this.lift(point, true)
    }
  }

  down(chain, touch) {
    const x = touch.clientX
    const y = touch.clientY
    const t = this.now()
    const admits = (v) => startsAt(v.props.panActivation, x, y, this.window)
    const gate = chain.find((v) => v.props.panActivation && (v.events.has('onTouch') || panAxes(v)) && admits(v)) || null
    const inside = (host) => (host ? chain.slice(0, chain.indexOf(host)).filter((v) => v.kind === 'scroll') : [])
    const field = chain[0] && chain[0].kind === 'input'
    const last = this.lastTap
    const { press, long } = pickPress(field ? [chain[0]] : chain)
    const again = last && press && last.id === press.id && t - last.t < DOUBLE_MS && Math.hypot(x - last.x, y - last.y) < 24
    const point = {
      id: touch.identifier, x, y, startX: x, startY: y, t,
      pressure: touch.force === undefined ? 1 : touch.force,
      press, long,
      clicks: again ? last.clicks + 1 : 1,
      // 开始了的拖动，和可能开始的（从里到外）。
      pan: null,
      pans: chain.filter((v) => panAxes(v) && admits(v)).map((v) => ({ view: v, scrolls: inside(v) })),
      // 按下时各滚动区在哪里：动了就是微信已经在滚。
      scrolls: chain.filter((v) => v.kind === 'scroll').map((v) => ({ view: v, from: v.offset || [0, 0] })),
      gate, gateScrolls: inside(gate), gateState: 0,
      pinch: chain.find((v) => v.gestures && (v.gestures.pinch || v.gestures.rotation)) || null,
      touchPath: chain.filter((v) => v.events.has('onTouch')).map((v) => v.id),
      states: chain.filter((v) => v.tracked & PRESSED && !v.props.disabled),
      samples: [[t, x, y]],
      mode: null,
      pressed: false,
      locked: [],
    }
    this.points.set(point.id, point)
    if (point.touchPath.length) this.report(0, point.id)
    if (this.points.size === 2 && this.beginPair()) return
    for (const v of point.states) this.setState(v, PRESSED, true)
    if (press || long) {
      point.pressed = true
      if (press && press.events.has('onPressIn')) this.engine.event(press.id, 'onPressIn', this.payload(press, point))
    }
    if (long) {
      point.longTimer = setTimeout(() => {
        if (!point.pressed) return
        point.longFired = true
        this.engine.event(long.id, 'onLongPress', this.payload(long, point))
      }, long.props.longPressDelay == null ? 500 : long.props.longPressDelay)
    }
  }

  /** 按下结束：状态复原，发 `onPressOut`。点击另由 `tap` 发。 */
  release(point) {
    for (const v of point.states) this.setState(v, PRESSED, false)
    point.states = []
    if (!point.pressed) return
    point.pressed = false
    clearTimeout(point.longTimer)
    if (point.press && point.press.events.has('onPressOut')) this.engine.event(point.press.id, 'onPressOut', this.payload(point.press, point))
  }

  move(id, e) {
    if (this.again('move', e)) return
    for (const touch of e.changedTouches) {
      const point = this.points.get(touch.identifier)
      if (point) this.moved(point, touch)
    }
  }

  moved(point, touch) {
    const t = this.now()
    point.x = touch.clientX
    point.y = touch.clientY
    point.pressure = touch.force === undefined ? 1 : touch.force
    point.samples.push([t, point.x, point.y])
    while (point.samples.length > 2 && t - point.samples[0][0] > VELOCITY_MS * 2) point.samples.shift()
    const dx = point.x - point.startX
    const dy = point.y - point.startY
    let activated
    if (point.gate && point.gateState === 0) {
      const decision = decide(point.gate.props.panActivation, dx, dy)
      if (decision === false || (decision && this.scrollTakes(point.gateScrolls, dx, dy))) point.gateState = 2
      else if (decision) {
        point.gateState = 1
        activated = point.gate.id
        this.release(point)
        this.lock(point, point.gate)
      }
    }
    if (point.touchPath.length) this.report(1, point.id, activated)
    if (this.pair) {
      this.movePair()
      return
    }
    if (Math.hypot(dx, dy) > SLOP) {
      point.moved = true
      this.release(point)
    }
    // 手指还没走开时的滚动是上一次的惯性，不算。
    if (Math.hypot(dx, dy) <= PAN_SLOP) for (const s of point.scrolls) s.from = s.view.offset || s.from
    if (!point.mode && Math.hypot(dx, dy) > PAN_SLOP && this.pickPan(point, dx, dy)) {
      point.mode = 'pan'
      this.release(point)
      this.lock(point, point.pan)
      this.pan(point, 0, 0, 0, [0, 0])
    }
    if (point.mode === 'pan') this.pan(point, 1, dx, dy, this.velocity(point))
  }

  /**
   * 从里到外，第一个接这个方向的拖动（官方 `pickPan`）。选中时记在 `point.pan`。
   * 浏览器开始滚动后会取消手势，微信不会：归了滚动区的手势，这里不再给拖动。
   */
  pickPan(point, dx, dy) {
    if (point.scrolls.some(({ view, from }) => view.offset && Math.hypot(view.offset[0] - from[0], view.offset[1] - from[1]) >= 1)) point.pans = []
    let left = false
    for (const { view, scrolls } of point.pans) {
      const axes = panAxes(view)
      if (!axes) continue
      const activation = view.props.panActivation
      if (activation) {
        const decision = decide(activation, dx, dy)
        if (decision === undefined) return false
        if (!decision) continue
      }
      const along = activation || (axes.x && axes.y) || (Math.abs(dx) > Math.abs(dy) ? axes.x : axes.y)
      if (this.scrollTakes(scrolls, dx, dy)) {
        point.pans = []
        return false
      }
      if (along) {
        point.pan = view
        return true
      }
      left = true
    }
    if (!left || Math.hypot(dx, dy) > PAN_TURN) point.pans = []
    return false
  }

  /** `view` 的 `PanResponder` 拿到了手势：外面的拖动不再开始，已经开始的取消。 */
  blockPans(view) {
    if (!view) return
    const around = new Set(this.view.tree.chain(view).slice(1))
    for (const point of this.points.values()) {
      point.pans = point.pans.filter((p) => !around.has(p.view))
      if (!point.pan || !around.has(point.pan)) continue
      if (point.mode === 'pan') {
        this.pan(point, 3, point.x - point.startX, point.y - point.startY, [0, 0])
        point.mode = 'blocked'
      }
      point.pan = null
    }
  }

  pan(point, phase, dx, dy, [vx, vy]) {
    this.engine.call((w) => w.nsh_pan(point.pan.id, phase, dx, dy, vx, vy, point.startX, point.startY))
  }

  /** 手势开始后，外面的滚动区停下，手指抬起再放开。 */
  lock(point, host) {
    for (const v of this.view.tree.chain(host)) {
      if (v.kind !== 'scroll' || v.locked) continue
      v.locked = true
      point.locked.push(v)
      this.view.touch(v)
    }
  }

  unlock(point) {
    for (const v of point.locked.splice(0)) {
      v.locked = false
      this.view.touch(v)
    }
  }

  /** 手势里面的滚动区还能往这个方向滚，就让它滚。 */
  scrollTakes(scrolls, dx, dy) {
    return scrolls.some((v) => {
      if ((v.behavior && v.behavior.enabled === false) || !v.content) return false
      const axis = v.horizontal ? 0 : 1
      const [d, other] = v.horizontal ? [dx, dy] : [dy, dx]
      if (Math.abs(d) <= Math.abs(other)) return false
      const at = (v.offset || [0, 0])[axis]
      return d < 0 ? at < v.content[axis] - v.frame[2 + axis] - 0.5 : at > 0.5
    })
  }

  velocity(point) {
    const { samples } = point
    const last = samples[samples.length - 1]
    let first = last
    for (let i = samples.length - 2; i >= 0 && last[0] - samples[i][0] <= VELOCITY_MS; i--) first = samples[i]
    const dt = last[0] - first[0]
    return dt < 1 ? [0, 0] : [((last[1] - first[1]) / dt) * 1000, ((last[2] - first[2]) / dt) * 1000]
  }

  end(id, e, cancelled) {
    if (this.again('end', e)) return
    for (const touch of e.changedTouches) {
      const point = this.points.get(touch.identifier)
      if (!point) continue
      if (!cancelled) {
        point.x = touch.clientX
        point.y = touch.clientY
      }
      this.lift(point, cancelled)
    }
  }

  lift(point, cancelled) {
    point.samples.push([this.now(), point.x, point.y])
    point.pressure = 0
    if (point.touchPath.length) this.report(cancelled ? 3 : 2, point.id)
    this.points.delete(point.id)
    this.release(point)
    this.unlock(point)
    if (this.pair) this.endPair()
    else if (point.mode === 'pan') this.pan(point, cancelled ? 3 : 2, point.x - point.startX, point.y - point.startY, cancelled ? [0, 0] : this.velocity(point))
    this.last = { ...point, cancelled }
  }

  tap(id, e) {
    if (this.again('tap', e)) return
    const last = this.last
    this.last = null
    // 长按、拖动之后的 tap 不算点击。
    if (last && (last.longFired || last.mode || last.cancelled)) return
    const chain = this.chainOf(id)
    // 原生输入框只占内容区，点在边距上也要聚焦。
    const { field } = chain[0] || {}
    if (field && !field.focus && field.config.editable !== false && !chain[0].props.disabled) {
      field.focus = true
      this.view.touch(chain[0])
    }
    const press = last && last.press ? last.press : pickPress(chain[0] && chain[0].kind === 'input' ? [chain[0]] : chain).press
    if (!press || !press.events.has('onPress') || press.props.disabled) return
    const x = e.detail && typeof e.detail.x === 'number' ? e.detail.x : last ? last.x : 0
    const y = e.detail && typeof e.detail.y === 'number' ? e.detail.y : last ? last.y : 0
    // 触摸给的是窗口坐标；没有触摸记录时才用 detail。
    const point = last ? { x: last.x, y: last.y, clicks: last.clicks } : { x, y, clicks: 1 }
    this.lastTap = { id: press.id, x: point.x, y: point.y, t: this.now(), clicks: point.clicks }
    this.engine.event(press.id, 'onPress', this.payload(press, point))
  }

  report(phase, changed, activated) {
    const points = []
    for (const p of this.points.values()) {
      if (!p.touchPath.length) continue
      const target = p.touchPath[0]
      const view = this.view.view(target)
      const [left, top] = view ? this.view.tree.origin(view) : [0, 0]
      points.push({
        id: p.id, target, path: p.touchPath,
        pageX: p.x, pageY: p.y, x: p.x - left, y: p.y - top,
        changed: p.id === changed,
        pointerType: 'touch', pressure: p.pressure, tiltX: 0, tiltY: 0, eraser: false, barrel: false, coalesced: [],
      })
    }
    if (!points.length) return
    const modifiers = { control: false, alt: false, shift: false, platform: false }
    this.engine.send([JSON.stringify({ phase, time: this.now(), points, activated, modifiers })], (w, p, l) => w.nsh_touch(p, l))
  }

  // 双指 ----------------------------------------------------------------

  beginPair() {
    const [a, b] = [...this.points.values()]
    const view = a.pinch || b.pinch
    if (!view) return false
    for (const p of [a, b]) this.release(p)
    this.pair = { view, distance: Math.hypot(a.x - b.x, a.y - b.y), angle: Math.atan2(b.y - a.y, b.x - a.x), scale: 1, rotation: 0 }
    this.transform(0)
    this.lock(a, view)
    return true
  }

  movePair() {
    const [a, b] = [...this.points.values()]
    if (!a || !b) return
    const { pair } = this
    pair.scale = Math.hypot(a.x - b.x, a.y - b.y) / Math.max(1, pair.distance)
    // 单位是度；跨过 ±180° 时接着转。
    const turn = Math.atan2(b.y - a.y, b.x - a.x) - pair.angle - (pair.rotation * Math.PI) / 180
    pair.rotation += (Math.atan2(Math.sin(turn), Math.cos(turn)) * 180) / Math.PI
    this.transform(1)
  }

  endPair() {
    this.transform(2)
    this.pair = null
    for (const p of this.points.values()) Object.assign(p, { press: null, long: null, pan: null, pans: [], pinch: null, gate: null })
  }

  transform(phase) {
    const { view, scale, rotation } = this.pair
    const { pinch, rotation: turns } = view.gestures || {}
    if (pinch) this.engine.call((w) => w.nsh_transform_gesture(view.id, 0, phase, scale))
    if (turns) this.engine.call((w) => w.nsh_transform_gesture(view.id, 1, phase, rotation))
  }
}

module.exports = { Touches, pickPress, decide, startsAt }
