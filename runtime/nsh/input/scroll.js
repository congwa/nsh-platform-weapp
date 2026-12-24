// 滚动区：把 `<scroll-view>` 的事件报给引擎，并处理吸附和下拉刷新。
'use strict'

/** 小程序没有滚动结束事件：这么久没有新的滚动就算停了。 */
const REST_MS = 120
/** 动画滚动还没有第一个滚动事件时等这么久。 */
const GLIDE_MS = 400
const REFRESH_HOLD_MS = 400

/** 停下后该吸到哪：`snapOffsets` 或 `snapInterval`；不需要时返回 null。 */
function snapTarget(view) {
  const b = view.behavior
  if (!b || b.paging || !view.content) return null
  const axis = view.horizontal ? 0 : 1
  const at = view.offset[axis]
  const max = Math.max(0, view.content[axis] - view.frame[2 + axis])
  let target = null
  if (b.snapOffsets && b.snapOffsets.length) {
    for (const offset of b.snapOffsets) if (target === null || Math.abs(offset - at) < Math.abs(target - at)) target = offset
  } else if (b.snapInterval > 0) target = Math.round(at / b.snapInterval) * b.snapInterval
  if (target === null) return null
  target = Math.min(Math.max(0, target), max)
  return Math.abs(target - at) < 1 ? null : target
}

class Scrolls {
  constructor({ engine, view }) {
    this.engine = engine
    this.port = view
  }

  tell(view, name) {
    if (name === 'onScrollEnd') this.engine.call((w) => w.nsh_scroll_ended(view.id))
    if (view.events.has(name)) this.engine.event(view.id, name, { x: view.offset[0], y: view.offset[1] })
  }

  report(view) {
    const [x, y] = view.offset || [0, 0]
    this.engine.call((w) => w.nsh_scroll(view.id, x, y, view.applied || 0))
  }

  scrolled(id, { scrollLeft, scrollTop }) {
    const view = this.port.view(id)
    if (!view || view.kind !== 'scroll') return
    const old = view.offset || [0, 0]
    const { want } = view
    view.seen = [scrollLeft, scrollTop]
    // 应用刚要求滚到别处，这是更早的位置：不能盖掉目标，否则后面按目标累加的滚动会少一段。
    if (want && !view.dragging && (Math.abs(want.at[0] - scrollLeft) >= 1 || Math.abs(want.at[1] - scrollTop) >= 1)) return
    view.want = null
    view.offset = view.seen
    view.aim = null
    if (view.released && !view.momentum && !view.dragging) {
      view.momentum = true
      this.tell(view, 'onMomentumStart')
    }
    if (view.behavior && view.behavior.fade) this.port.touch(view)
    this.report(view)
    if (old[0] !== scrollLeft || old[1] !== scrollTop) this.rest(view)
  }

  /**
   * 应用要求的滚动。虚拟列表滚动途中会算出新的高度、反复改目标：
   * 动画进行时先记下，停下后再走剩下的。
   */
  to(view, x, y, animated) {
    if (animated && view.gliding) {
      view.glideNext = [x, y]
      return
    }
    view.glideNext = null
    view.gliding = !!animated
    this.port.scrollTo(view, x, y, animated)
    if (animated) this.rest(view, GLIDE_MS)
  }

  rest(view, ms = REST_MS) {
    clearTimeout(view.restTimer)
    view.restTimer = setTimeout(() => {
      if (view.dragging || this.port.view(view.id) !== view) return
      view.gliding = false
      if (view.glideNext) {
        const [x, y] = view.glideNext
        view.glideNext = null
        if (Math.abs(x - view.offset[0]) >= 1 || Math.abs(y - view.offset[1]) >= 1) {
          this.to(view, x, y, true)
          return
        }
      }
      const target = snapTarget(view)
      if (target !== null && !view.snapped) {
        view.snapped = true
        const [x, y] = view.offset
        this.port.scrollTo(view, view.horizontal ? target : x, view.horizontal ? y : target, true)
        this.rest(view)
        return
      }
      view.snapped = false
      view.released = false
      if (view.momentum) {
        view.momentum = false
        this.tell(view, 'onMomentumEnd')
      }
      this.tell(view, 'onScrollEnd')
    }, ms)
  }

  dragStart(id) {
    const view = this.port.view(id)
    if (!view) return
    view.dragging = true
    view.gliding = false
    view.glideNext = null
    view.want = null
    view.snapped = false
    view.momentum = false
    view.offset = view.offset || [0, 0]
    this.tell(view, 'onScrollDragStart')
  }

  dragEnd(id) {
    const view = this.port.view(id)
    if (!view || !view.dragging) return
    view.dragging = false
    view.released = true
    this.tell(view, 'onScrollDragEnd')
    this.rest(view)
  }

  pull(id, distance) {
    this.engine.call((w) => w.nsh_pull(id, distance))
  }

  refresh(id) {
    const view = this.port.view(id)
    if (!view) return
    // 先让组件停在刷新状态；应用没有把 `refreshing` 设为 true 时收回。
    view.pulling = true
    this.port.touch(view)
    this.engine.event(id, 'onRefresh')
    setTimeout(() => {
      if (!view.pulling) return
      view.pulling = false
      this.port.touch(view)
    }, REFRESH_HOLD_MS)
  }
}

module.exports = { Scrolls, snapTarget }
