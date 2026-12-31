// 引擎里的一个视图，和它在视图层的数据（`data`，`setData` 发送的就是它）。
//
// data 的字段（短名减少传输）：
//   i 编号  k 种类 v|s|m|f|d|x  z 样式  c 子节点
//   q 扩大的点击区  b 边框层样式  bo 边框在子节点之上  g 拖动 0|1|2
//   r 文字行 [{ s 样式, x 文字, g 链接分段 [{ x, i }] }]  u 可选中  w 画布图片
//   s 滚动  m 图片  f 输入框  d 视频  n 原生组件
'use strict'

const { property, px, frameCss, easing } = require('./style.js')
const { placeImage, tintCss } = require('./image.js')

const KINDS = { scroll: 's', image: 'm', input: 'f', video: 'd', native: 'x' }
const ROOT_ID = 1
const PRESSED = 1
const FOCUSED = 4

class View {
  constructor(id, kind) {
    this.id = id
    this.kind = kind
    this.data = { i: id, k: KINDS[kind] || 'v', z: '', c: [] }
    this.parent = null
    this.children = []
    /** 数据上的上级：平时是 `parent`，吸顶的单元格在它的轨道里。 */
    this.track = null
    this.frame = [0, 0, 0, 0]
    this.styled = {}
    this.animated = {}
    this.events = new Set()
    this.props = {}
    this.tracked = 0
    this.states = 0
    this.gestures = null
    this.text = null
    this.ghosts = []
    this.motion = ''
  }
  get holder() {
    return this.track || this.parent
  }
  listens(...names) {
    return names.some((name) => this.events.has(name))
  }
}

/** 吸顶单元格的活动范围：在滚动内容里占一段，单元格在里面 `position: sticky`。 */
class Track {
  constructor(cell, list) {
    this.id = `t${cell.id}`
    this.cell = cell
    this.list = list
    this.parent = cell.parent
    this.data = { i: this.id, k: 'v', z: '', c: [cell.data] }
  }
  get holder() {
    return this.parent
  }
}

const place = ([x, y, w, h]) => frameCss(x, y, w, h)

/** 视图的基本样式；种类各自的部分在下面。 */
function styleOf(view, tree) {
  const { styled, animated, frame, kind } = view
  const [, , w, h] = frame
  const own = tree.classes.get(styled.css)
  let z = view.sticky || (kind === 'modal' ? place([0, 0, tree.window.width, tree.window.height]) : place(view.page ? [0, 0, w, h] : frame))
  z += own
  if (kind === 'image' || kind === 'stack' || kind === 'video' || kind === 'native') z += 'overflow:hidden;'
  if (kind === 'screen' && view.screen && view.screen.background && !/^rgb\(|^#[0-9a-f]{6}$/i.test(property(own, 'background-color'))) {
    z += `background-color:${tree.background()};`
  }
  if (!(w > 0 && h > 0) && kind !== 'modal') z += 'box-shadow:none;outline:none;'
  if (view.text && view.text.color) z += `color:${view.text.color};`
  if (styled.transform && !animated.transform) z += `transform:${styled.transform};`
  for (const name of Object.keys(animated)) {
    const value = animated[name]
    if (value !== '' && name !== 'border-color' && name !== 'color') z += `${name}:${value};`
  }
  const events = view.props.pointerEvents
  if (events === 'none' || events === 'box-none') z += 'pointer-events:none;'
  else if (view.parent && view.parent.props.pointerEvents === 'box-none') z += 'pointer-events:auto;'
  if (kind === 'scroll') z += fadeCss(view)
  return z + view.motion
}

/** 滚动区两端的渐隐，只在那一端还有内容时出现。 */
function fadeCss(view) {
  const { behavior, horizontal, content, frame } = view
  if (!behavior || !behavior.fade || !content) return ''
  const axis = horizontal ? 0 : 1
  const length = frame[2 + axis]
  const at = (view.offset || [0, 0])[axis]
  const start = at > 1 ? behavior.fade[0] : 0
  const end = at < content[axis] - length - 1 ? behavior.fade[1] : 0
  if (!(start > 0) && !(end > 0)) return ''
  const mask = `linear-gradient(${horizontal ? 'to right' : 'to bottom'},transparent,#000 ${px(start)},#000 ${px(length - end)},transparent)`
  return `-webkit-mask-image:${mask};mask-image:${mask};`
}

function borderOf(view, tree) {
  const { styled, animated, frame } = view
  if (!styled.border || !(frame[2] > 0 && frame[3] > 0)) return ''
  return tree.classes.get(styled.border) + (animated['border-color'] ? `border-color:${animated['border-color']};` : '')
}

/** 裁剪内容的视图，边框画在子节点之上；不裁剪的在之下。 */
function clips(view, tree) {
  if (view.kind === 'scroll' || view.kind === 'image' || view.kind === 'stack') return true
  const overflow = property(tree.classes.get(view.styled.css), 'overflow')
  return !!overflow && overflow !== 'visible'
}

function runsOf(view, tree) {
  const { x, y, runs, styles, backgrounds, links } = view.text
  const out = []
  for (const [bx, by, w, h, radius, color] of backgrounds || []) {
    out.push({ s: `${frameCss(x + bx, y + by, w, h)}border-radius:${px(radius)};background:${color};`, x: '' })
  }
  const tint = view.animated.color ? `color:${view.animated.color};` : ''
  for (const [rx, ry, text, style, , parts, , height, rtl, spread, join] of runs) {
    const css = tree.classes.get(styles[style])
    // 给的是字形的顶端；行高和字体自己的高度不同时，行框要往上（下）让出一半的差。
    const lead = height ? tree.lead(property(css, 'font'), height) : 0
    let s = `left:${px(x + rx)};top:${px(y + ry - lead)};${css}`
    if (height) s += `line-height:${px(height)};`
    if (rtl) s += 'direction:rtl;unicode-bidi:bidi-override;'
    if (spread) s += `word-spacing:${px(spread)};`
    const run = { s: s + tint, x: joined(text, join) }
    if (parts && parts.length && links) {
      run.g = linkParts(text, parts, links)
      run.g[0].x = joined(run.g[0].x, join & 1)
      run.g[run.g.length - 1].x = joined(run.g[run.g.length - 1].x, join & 2)
    }
    out.push(run)
  }
  return out
}

/** 阿拉伯文等在样式交界处仍要连写：1 前面、2 后面补一个零宽连接符。 */
const joined = (text, join) => (join & 1 ? '\u200d' : '') + text + (join & 2 ? '\u200d' : '')

function linkParts(text, parts, links) {
  const out = []
  let at = 0
  for (const [from, to, index] of parts) {
    if (from > at) out.push({ x: text.slice(at, from), i: 0 })
    out.push({ x: text.slice(from, to), i: links[index][0] })
    at = to
  }
  if (at < text.length) out.push({ x: text.slice(at), i: 0 })
  return out
}

function scrollOf(view) {
  const b = view.behavior || {}
  const content = view.content || [view.frame[2], view.frame[3]]
  const at = view.scrollTo
  const enabled = b.enabled !== false && !view.locked
  return {
    x: !!view.horizontal && enabled,
    y: !view.horizontal && enabled,
    w: `width:${px(content[0])};height:${px(content[1])};`,
    l: at ? at[0] : 0,
    t: at ? at[1] : 0,
    a: at ? at[2] : false,
    p: !!b.paging,
    b: b.bounces !== false,
    h: !!view.indicator,
    r: view.listens('onRefresh') && !view.horizontal,
    f: !!view.refreshing || !!view.pulling,
    k: !!view.sticks,
  }
}

function imageOf(view, tree) {
  const im = view.image
  const src = tree.images.source(im.uri, im.color)
  const extra = (im.blur > 0 ? `filter:blur(${im.blur}px);` : '') + (im.pixelated ? 'image-rendering:pixelated;' : '')
  const [, , w, h] = view.frame
  const { mode, css } = placeImage(im.mode, im.position, im.natural, w, h)
  const out = { u: src, m: mode, z: css + extra, t: '', p: '' }
  if (im.fade > 0) out.z += im.loaded ? `transition:opacity ${im.fade}ms linear;` : 'opacity:0;'
  if (view.styled.tint && src) {
    // 蒙版的地址不能是包内路径，换成 data URL。
    out.t = tintCss(tree.images.embed(im.uri, im.color), view.styled.tint, im.mode, im.position)
    out.z += 'opacity:0;'
  }
  if (im.placeholder && !(im.loaded && im.settled)) {
    out.p = tree.images.source(im.placeholder)
    out.pm = placeImage(im.mode, im.position, null, w, h).mode
  }
  return out
}

const KEYBOARDS = { 'number-pad': 'number', numeric: 'digit', 'decimal-pad': 'digit', 'phone-pad': 'number' }
const RETURN_KEYS = { done: 'done', go: 'go', next: 'next', search: 'search', send: 'send' }

function fieldOf(view, tree) {
  const { config } = view.field
  const css = tree.classes.get(view.field.css)
  const [x, y, w, h] = view.content || [0, 0, view.frame[2], view.frame[3]]
  const placeholder = property(css, '--ph')
  const submits = !config.multiline || config.submit !== 'newline'
  return {
    ml: !!config.multiline,
    y: KEYBOARDS[config.keyboard] || 'text',
    pw: !!config.secure,
    ph: config.placeholder || '',
    phs: placeholder ? `color:${placeholder};` : '',
    mx: config.maxLength == null ? -1 : config.maxLength,
    ro: config.editable === false,
    z: frameCss(x, y, w, h) + css.replace(/--ph:[^;]*;?/, ''),
    cf: submits ? RETURN_KEYS[config.returnKey] || (config.multiline ? 'return' : 'done') : 'return',
    kh: config.submit === 'submit',
    cc: property(css, 'caret-color') || '',
    ap: tree.adjustKeyboard,
    v: view.field.shown,
    fo: !!view.field.focus,
    ss: view.field.selection ? view.field.selection[0] : -1,
    se: view.field.selection ? view.field.selection[1] : -1,
  }
}

function videoOf(view, tree) {
  const v = view.video
  return {
    u: tree.images.source(v.src),
    p: v.poster ? tree.images.source(v.poster) : '',
    m: !!v.muted,
    l: !!v.repeat,
    a: !v.paused,
    c: !!v.controls,
    o: { cover: 'cover', fill: 'fill' }[v.fit] || 'contain',
  }
}

/** 视图拖动哪些方向：引擎给的 `pan` 是位标志（1 横，2 竖）；不拖动时返回 null。 */
function panAxes(view) {
  const bound = view.gestures && view.gestures.pan
  if (bound) return { x: !!(bound & 1), y: !!(bound & 2) }
  return view.listens('onPanStart', 'onPanEnd') ? { x: true, y: true } : null
}

/**
 * 只拖一个方向的视图，能不能把另一个方向让给外面的滚动区（拖动开始后再由 `Touches.lock` 锁住）。
 * 外面有同方向的滚动区时不能让：等到锁住，它已经跟着滚了。
 * 竖着拖的，外面没有横向滚动区时也不让，免得 iOS 带出整页回弹。
 */
function yields(view, axes) {
  if (axes.x && axes.y) return false
  const around = []
  for (let v = view.parent; v; v = v.parent) if (v.kind === 'scroll') around.push(!!v.horizontal)
  return axes.x ? !around.includes(true) : around.includes(true) && !around.includes(false)
}

/** 触摸移动要不要送到逻辑层：0 不要，1 要，2 要并拦下滚动。 */
function gestureOf(view) {
  const g = view.gestures
  const axes = panAxes(view)
  if (view.props.panActivation) return 1
  if (g && (g.pinch || g.rotation)) return 2
  if (axes) return yields(view, axes) ? 1 : 2
  return view.listens('onTouch') ? 1 : 0
}

/** 过渡：布局动画里位置和大小的变化。 */
const moveCss = ({ duration, delay, easing: ease }) =>
  `transition:left ${duration}ms ${easing(ease)} ${delay || 0}ms,top ${duration}ms ${easing(ease)} ${delay || 0}ms,width ${duration}ms ${easing(ease)} ${delay || 0}ms,height ${duration}ms ${easing(ease)} ${delay || 0}ms;`

/** 按视图现在的状态算出 data（不含子节点）。 */
function describe(view, tree) {
  const out = { z: styleOf(view, tree) }
  const border = borderOf(view, tree)
  if (border || view.data.b) {
    out.b = border
    out.bo = clips(view, tree)
  }
  const slop = view.props.hitSlop
  if ((slop && slop.some((v) => v > 0)) || view.data.q) {
    out.q = slop && slop.some((v) => v > 0) ? `top:${-slop[0]}px;right:${-slop[1]}px;bottom:${-slop[2]}px;left:${-slop[3]}px;` : ''
  }
  const g = gestureOf(view)
  // 1：移动由页面收集，滚动照常；2：在这里接住，外面不滚。
  if (g === 1) tree.movers.add(view)
  else tree.movers.delete(view)
  if (g === 2 || view.data.g) out.g = g === 2
  if (panAxes(view)) tree.draggers.add(view)
  else tree.draggers.delete(view)
  if (view.text) {
    out.r = runsOf(view, tree)
    out.u = !!view.text.selectable
  }
  if (view.picture !== undefined) out.w = view.picture
  if (view.kind === 'scroll') out.s = scrollOf(view)
  if (view.image) out.m = imageOf(view, tree)
  if (view.field) out.f = fieldOf(view, tree)
  if (view.video) out.d = videoOf(view, tree)
  if (view.native) out.n = { t: view.native.name, p: view.native.props, c: view.native.command || null }
  return out
}

module.exports = { View, Track, describe, clips, moveCss, panAxes, ROOT_ID, PRESSED, FOCUSED }
