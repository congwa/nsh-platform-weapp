// 视图树：执行引擎的操作（官方 `crates/nsh-platform-web/src/encode.rs`），
// 记下哪些视图变了，再算成 `setData` 的路径。
// 它不调用微信接口；页面怎么分由 `surfaces.js` 决定。
'use strict'

const { Classes, frameCss, easing, px } = require('./style.js')
const { View, Track, describe, moveCss, ROOT_ID } = require('./nodes.js')

const same = (a, b) => {
  if (a === b) return true
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false
  if (Array.isArray(a) !== Array.isArray(b)) return false
  const keys = Object.keys(a)
  return keys.length === Object.keys(b).length && keys.every((key) => same(a[key], b[key]))
}

const plain = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)

class Tree {
  /** @param options `{ images, metrics(font), window: { width, height, dark }, adjustKeyboard, warn }` */
  constructor(options) {
    Object.assign(this, options)
    this.classes = new Classes()
    this.root = new View(ROOT_ID, 'view')
    this.views = new Map([[ROOT_ID, this.root]])
    this.dirty = new Set()
    this.kids = new Set()
    /** 显示中的弹层（modal），按打开顺序。 */
    this.modals = []
    this.stacks = new Set()
    this.changedStacks = new Set()
    this.layout = null
    /** 这一批里要在画完后做的事，由 `index.js` 取走。 */
    this.effects = []
    this.commands = []
    this.drawings = new Set()
    /** 要收到移动、又不拦住滚动的视图。 */
    this.movers = new Set()
    /** 能拖动的视图：拦不拦移动要看外面有哪些滚动区，那些变了就重算。 */
    this.draggers = new Set()
    this.regrouped = false
    this.warned = new Set()
  }

  /** 高 `height` 的行框里，字形顶端离行框顶端多远。 */
  lead(font, height) {
    if (!font) return 0
    const [ascent, descent] = this.metrics(font)
    // 浏览器把一半的差向下取整。
    return Math.floor((height - ascent - descent) / 2)
  }

  view(id) {
    return this.views.get(id)
  }

  background() {
    return this.window.dark ? '#000000' : '#ffffff'
  }

  warnOnce(key, message) {
    if (this.warned.has(key)) return
    this.warned.add(key)
    this.warn(message)
  }

  apply(ops) {
    for (const op of ops) {
      const run = OPS[op[0]]
      if (run) run(this, op)
      else this.warnOnce(op[0], `小程序平台不支持引擎操作 ${op[0]}`)
    }
  }

  touch(view) {
    this.dirty.add(view)
  }

  insert(parent, child, before) {
    if (child.kind === 'modal') {
      child.host = parent
      child.leaving = false
      child.closed = false
      // 同一批里先拿掉又放回来：只是换了位置，不关也不重新打开。
      const kept = this.effects.findIndex(([name, view]) => name === 'dismiss' && view === child)
      if (kept >= 0) {
        this.effects.splice(kept, 1)
        return
      }
      if (!this.modals.includes(child)) this.modals.push(child)
      this.effects.push(['present', child])
      return
    }
    this.detach(child)
    const at = before ? parent.children.indexOf(before) : -1
    if (at < 0) parent.children.push(child)
    else parent.children.splice(at, 0, child)
    child.parent = parent
    this.regrouped = true
    this.kids.add(parent)
    this.touch(child)
    if (parent.kind === 'stack') this.changedStacks.add(parent)
    if (this.layout && this.layout.create && child.kind !== 'screen') {
      const { duration, delay, easing: ease } = this.layout.create
      this.play(child, `animation:nsh-appear ${duration}ms ${easing(ease)} ${delay || 0}ms backwards;`, duration + (delay || 0))
    }
  }

  /** 播一段动作样式，结束后去掉。 */
  play(view, css, ms) {
    view.motion = css
    this.touch(view)
    this.effects.push(['settle', view, css, ms])
  }

  detach(child) {
    const { parent } = child
    if (!parent) return
    const at = parent.children.indexOf(child)
    if (at >= 0) parent.children.splice(at, 1)
    child.parent = null
    if (child.track) child.track = null
    child.sticky = ''
    this.kids.add(parent)
    if (parent.kind === 'stack') this.changedStacks.add(parent)
  }

  /** 从界面上拿掉；有离场动画时留一个影子。 */
  remove(child) {
    if (child.kind === 'modal') {
      this.effects.push(['dismiss', child])
      return
    }
    const { parent } = child
    const leave = this.layout && this.layout.delete
    if (parent && leave && child.kind !== 'screen' && child.frame[2] > 0) {
      const { duration, delay, easing: ease } = leave
      this.haunt(parent, child, `animation:nsh-vanish ${duration}ms ${easing(ease)} ${delay || 0}ms forwards;pointer-events:none;`, duration + (delay || 0))
    }
    this.detach(child)
  }

  haunt(parent, view, css, ms) {
    const ghost = { ...view.data, i: `g${view.id}-${(this.ghostId = (this.ghostId || 0) + 1)}`, z: view.data.z + css }
    parent.ghosts.push(ghost)
    this.kids.add(parent)
    this.effects.push(['exorcise', parent, ghost, ms])
  }

  forget(view) {
    this.remove(view)
    for (const link of view.links || []) this.views.delete(link)
    if (view.picture) this.images.discard(view.picture)
    this.views.delete(view.id)
    this.stacks.delete(view)
    this.dirty.delete(view)
    this.drawings.delete(view)
    this.movers.delete(view)
    this.draggers.delete(view)
  }

  /** 视图是否挂在根或弹层下面。 */
  attached(view) {
    for (let v = view; v; v = v.parent) if (v === this.root || this.modals.includes(v)) return true
    return false
  }

  /** 视图在窗口里的左上角（滚动已计入）。 */
  origin(view) {
    let x = 0
    let y = 0
    for (let v = view; v && v !== this.root; v = v.parent) {
      if (v.kind === 'modal' || v.page) break
      x += v.frame[0]
      y += v.frame[1]
      if (v.parent && v.parent.kind === 'scroll' && v.parent.offset && !v.track) {
        x -= v.parent.offset[0]
        y -= v.parent.offset[1]
      }
    }
    return [x, y]
  }

  chain(view) {
    const out = []
    for (let v = view; v; v = v.parent) out.push(v)
    return out
  }

  /** 吸顶单元格的轨道位置（官方 `placeTrack`）。 */
  placeTracks(list) {
    const h = !!list.horizontal
    const axis = h ? 0 : 1
    for (const cell of list.cells || []) {
      const { track, range } = cell
      if (!track) continue
      const f = cell.frame
      const at = f[axis]
      const size = f[2 + axis]
      const travel = range[1] - range[0]
      const content = list.content ? list.content[axis] : 0
      const viewport = list.frame[2 + axis]
      const box = (start, length) => (h ? frameCss(start, f[1], length, 0) : frameCss(f[0], start, 0, length))
      const fixed = `position:sticky;width:${px(f[2])};height:${px(f[3])};`
      let place
      let sticky
      if (range[2]) {
        // 一直钉着的：上面留出回弹的余地，下面不能超出内容，否则滚动区会变长。
        place = h ? frameCss(-4096, 0, content + 4096, 0) : frameCss(0, -4096, 0, content + 4096)
        sticky = `${fixed}left:${px(f[0])};top:${px(f[1])};`
      } else if (travel < 0) {
        place = box(at + travel, size - travel)
        sticky = `${fixed}margin-${h ? 'left' : 'top'}:${px(-travel)};${h ? 'right' : 'bottom'}:${px(range[0] - at - size + viewport)};`
      } else {
        place = box(at, size + Math.max(0, Math.min(travel, content - at - size)))
        sticky = `${fixed}${h ? 'left' : 'top'}:${px(at - range[0] + (cell.stickyOffset || 0))};`
      }
      track.next = `${place}z-index:${range[2] ? 6 : 5};`
      if (cell.sticky !== sticky) {
        cell.sticky = sticky
        this.touch(cell)
      }
      this.touch(track)
    }
  }

  childrenOf(view) {
    const list = view.kind === 'stack' && view.inline ? view.inline : view.children.filter((c) => c.kind !== 'accessory' && !c.overlay)
    const out = []
    // 页头画在屏幕内容之上。
    for (const child of list) if (child.kind !== 'header') out.push(child.track ? child.track.data : child.data)
    for (const child of list) if (child.kind === 'header') out.push(child.data)
    return out.concat(view.ghosts)
  }

  /**
   * 取走变化，算成更新。`locate(view)` 给出某个视图最近的更新目标：
   * `{ target, path }`，没有显示时返回 null。
   * @returns `Map<target, { 路径: 值 }>`
   */
  take(locate) {
    const updates = new Map()
    const whole = new Set()
    const put = (at, key, value) => {
      if (!updates.has(at.target)) updates.set(at.target, {})
      updates.get(at.target)[at.path + key] = value
    }
    const changes = []
    if (this.regrouped) for (const view of this.draggers) this.dirty.add(view)
    this.regrouped = false
    for (const view of this.dirty) {
      if (view instanceof Track) {
        if (view.next !== view.data.z) {
          view.data.z = view.next
          changes.push([view, ['z']])
        }
        continue
      }
      const next = describe(view, this)
      const keys = []
      for (const key of Object.keys(next)) {
        const old = view.data[key]
        if (same(old, next[key])) continue
        if (plain(old) && plain(next[key]) && key !== 'n') {
          for (const sub of Object.keys(next[key])) if (!same(old[sub], next[key][sub])) keys.push(`${key}.${sub}`)
        } else keys.push(key)
        view.data[key] = next[key]
      }
      if (keys.length) changes.push([view, keys])
    }
    this.dirty.clear()
    const covered = (view) => {
      for (let v = view; v; v = v.holder) {
        if (whole.has(v)) return true
        // 单独成页的屏、弹层和浮层不在上级的数据里。
        if (v.page || v.kind === 'modal' || v.overlay) return false
      }
      return false
    }
    // 先算子节点变化，父在前：父整个发送时，下面的不再单独发。
    const parents = [...this.kids].map((view) => {
      const next = this.childrenOf(view)
      const old = view.data.c
      view.data.c = next
      return { view, old, next }
    })
    this.kids.clear()
    const depth = (view) => {
      let n = 0
      for (let v = view.holder; v; v = v.holder) n++
      return n
    }
    for (const { view, old, next } of parents.sort((a, b) => depth(a.view) - depth(b.view))) {
      if (covered(view)) continue
      if (old.length === next.length && old.every((d, i) => d === next[i])) continue
      const at = locate(view)
      if (!at) continue
      const keep = old.length > 0 && next.length > old.length && old.every((d, i) => d === next[i])
      for (const child of view.children) {
        const data = child.track ? child.track.data : child.data
        if (next.includes(data) && !(keep && old.includes(data))) whole.add(child.track || child)
      }
      if (keep) for (let i = old.length; i < next.length; i++) put(at, `.c[${i}]`, next[i])
      else put(at, '.c', next)
    }
    for (const [view, keys] of changes) {
      if (covered(view)) continue
      const at = locate(view)
      if (!at) continue
      for (const key of keys) {
        const [a, b] = key.split('.')
        put(at, `.${key}`, b ? view.data[a][b] : view.data[a])
      }
    }
    return updates
  }
}

const withView = (run) => (tree, op) => {
  const view = tree.view(op[1])
  if (!view) return
  run(tree, view, op)
  tree.touch(view)
}

/** 引擎操作。名字和参数顺序见 encode.rs。 */
const OPS = {
  c(tree, [, id, kind]) {
    const view = new View(id, kind)
    tree.views.set(id, view)
    if (kind === 'stack') tree.stacks.add(view)
    if (kind === 'web') tree.warnOnce('web', '小程序的网页只能占满一页，不能作为视图嵌在界面里：<WebView> 显示为空')
  },
  i(tree, [, parentId, childId, beforeId]) {
    const parent = tree.view(parentId)
    const child = tree.view(childId)
    if (parent && child) tree.insert(parent, child, beforeId == null ? null : tree.view(beforeId))
  },
  r(tree, [, id]) {
    const view = tree.view(id)
    if (view) tree.remove(view)
  },
  d(tree, [, id]) {
    const view = tree.view(id)
    if (view) tree.forget(view)
  },
  css: (tree, [, name, text]) => tree.classes.define(name, text),
  uncss: (tree, [, ...names]) => tree.classes.release(names),
  f: withView((tree, view, [, , x, y, w, h]) => {
    if (view.kind === 'modal') return
    const old = view.frame
    const update = tree.layout && tree.layout.update
    if (update && view.placed && !view.track && view.kind !== 'screen' && (old[0] !== x || old[1] !== y || old[2] !== w || old[3] !== h)) {
      tree.play(view, moveCss(update), update.duration + (update.delay || 0))
    }
    view.placed = true
    view.frame = [x, y, w, h]
    if (view.kind === 'stack') tree.changedStacks.add(view)
    if (view.kind === 'canvas' && (old[2] !== w || old[3] !== h)) tree.drawings.add(view)
    if (view.track) tree.placeTracks(view.track.list)
    if (view.cells) tree.placeTracks(view)
  }),
  s: withView((tree, view, [, , css, border, tint, transform]) => {
    view.styled = { css, border, tint, transform: transform || '' }
  }),
  t: withView((tree, view, [, , x, y, , , runs, styles, selectable, , color, backgrounds, links]) => {
    view.text = { x, y, runs, styles, selectable, color, backgrounds, links }
    for (const old of view.links || []) tree.views.delete(old)
    view.links = null
    if (links && links.length) {
      view.links = links.map(([node]) => node)
      // 链接是文字里的一段：点击时先找它，再找所在的文字。
      for (const [node, events] of links) {
        const link = new View(node, 'link')
        link.events = new Set(events)
        link.parent = view
        tree.views.set(node, link)
      }
    }
  }),
  e: withView((tree, view, [, , names]) => {
    view.events = new Set(names)
  }),
  ts: withView((tree, view, [, , states]) => {
    view.tracked = states
  }),
  vp: withView((tree, view, [, , props]) => {
    if (view.props.pointerEvents !== props.pointerEvents) for (const child of view.children) tree.touch(child)
    view.props = props
  }),
  al() {},
  tord() {},
  fc() {},
  /** 布局动画被打断时，新动画从旧动画此刻的位置接着走：这里用的 CSS 过渡本来就这样。 */
  ff() {},
  /** 有没有东西等着 Esc 关闭，官方用来告诉内嵌网页。 */
  oe() {},
  /** 引擎逐帧写 `a`，合成器动画不需要。 */
  w() {},
  a(tree, [, id, prop, value]) {
    const view = tree.view(id)
    if (!view) return
    if (prop.startsWith('canvas:')) {
      const slot = Number(prop.slice(7))
      const next = Number.isNaN(Number(value)) ? value : Number(value)
      view.slots = view.slots || []
      if (view.slots[slot] === next) return
      view.slots[slot] = next
      tree.drawings.add(view)
      return
    }
    if (prop === 'sticky-offset') {
      if (view.stickyOffset === Number(value)) return
      view.stickyOffset = Number(value)
      if (view.track) tree.placeTracks(view.track.list)
      return
    }
    if (view.animated[prop] === value) return
    view.animated[prop] = value
    tree.touch(view)
  },
  la(tree, [, create, update, del]) {
    tree.layout = tree.window.reduceMotion ? null : { create, update, delete: del }
  },
  dir(tree, [, rtl]) {
    tree.rtl = rtl
  },
  appearance(tree, [, scheme]) {
    tree.effects.push(['appearance', scheme])
  },
  img: withView((tree, view, [, , uri, mode, placeholder, blur, fade, position, color, pixelated]) => {
    const old = view.image
    const next = { uri: uri || '', mode, placeholder, blur, fade, position, color, pixelated, natural: null, loaded: false }
    if (old && old.uri === next.uri) {
      next.natural = old.natural
      next.loaded = old.loaded
      next.settled = old.settled
    } else if (next.uri && view.listens('onLoadStart')) tree.effects.push(['event', view.id, 'onLoadStart', null])
    view.image = next
  }),
  sc: withView((tree, view, [, , horizontal, indicator, mirrored]) => {
    if (mirrored) tree.warnOnce('mirrored', '小程序平台的横向 List 总是从左边开始：从右到左的语言里顺序是反的')
    if (view.horizontal !== horizontal) tree.regrouped = true
    view.horizontal = horizontal
    view.indicator = indicator
  }),
  scs: withView((tree, view, [, , w, h]) => {
    view.content = [w, h]
    if (view.cells) tree.placeTracks(view)
  }),
  sb: withView((tree, view, [, , dx, dy]) => {
    const [x, y] = view.aim || view.offset || [0, 0]
    scrollView(tree, view, x + dx, y + dy, false)
  }),
  sbh: withView((tree, view, [, , behavior]) => {
    view.behavior = behavior
    if (behavior.minZoom !== behavior.maxZoom) tree.warnOnce('zoom', '小程序的滚动区不能捏合缩放：minimumZoomScale / maximumZoomScale 不生效')
  }),
  sticky: withView((tree, list, [, , cells]) => {
    const wanted = new Map(cells.map((c) => [c[0], [c[1], c[2], !!c[3]]]))
    for (const cell of list.cells || []) {
      if (wanted.has(cell.id) && tree.view(cell.id) === cell) continue
      cell.track = null
      cell.sticky = ''
      tree.touch(cell)
      if (cell.parent) tree.kids.add(cell.parent)
    }
    list.cells = []
    for (const [id, range] of wanted) {
      const cell = tree.view(id)
      if (!cell || !cell.parent) continue
      cell.range = range
      cell.stickyOffset = undefined
      if (!cell.track || cell.track.parent !== cell.parent) {
        cell.track = new Track(cell, list)
        tree.kids.add(cell.parent)
      }
      list.cells.push(cell)
    }
    list.sticks = list.cells.length > 0
    tree.placeTracks(list)
  }),
  ref: withView((tree, view, [, , refreshing]) => {
    view.refreshing = refreshing
    view.pulling = false
  }),
  cv(tree, [, id, ops]) {
    const view = tree.view(id)
    if (!view) return
    view.drawing = ops
    tree.drawings.add(view)
  },
  g: withView((tree, view, [, , pan, pinch, rotation]) => {
    view.gestures = { pan, pinch, rotation }
  }),
  in: withView((tree, view, [, , config, css]) => {
    const old = view.field
    view.field = { ...(old || { typed: '', shown: '', edits: 0, focus: false, selection: null }), config, css }
    if (!old && config.autoFocus) view.field.focus = true
  }),
  iv: withView((tree, view, [, , text, count]) => {
    const { field } = view
    if (!field || count < field.edits || text === field.typed) return
    // 视图层的 value 没变时不会重画：先把用户输入的内容发过去，再发应用给的。
    if (text === field.shown) {
      field.shown = field.typed
      tree.effects.push(['value', view, text])
    } else field.shown = text
    field.typed = text
  }),
  ic: withView((tree, view, [, , x, y, w, h]) => {
    view.content = [x, y, w, h]
  }),
  scr: withView((tree, view, [, , height, preventBack, header, animation, background]) => {
    view.screen = { height, preventBack, header, animation, background: background !== false }
    if (view.parent && view.parent.kind === 'stack') tree.changedStacks.add(view.parent)
  }),
  mc: withView((tree, view, [, , animation, closeOnEscape, closing]) => {
    view.modal = { animation: animation || 'slide', closeOnEscape: closeOnEscape !== false, closing: !!closing }
  }),
  video: withView((tree, view, [, , src, poster, paused, muted, volume, rate, repeat, fit, controls, progressInterval]) => {
    const old = view.video
    view.video = { src, poster, paused, muted, volume, rate, repeat, fit, controls, progressInterval: progressInterval > 0 ? progressInterval : 250 }
    if (!old || old.src !== src || old.paused !== paused || old.rate !== rate) tree.effects.push(['video', view])
  }),
  comp: withView((tree, view, [, , name]) => {
    view.native = { name, props: {} }
    if (!tree.components.includes(name)) tree.warnOnce(`comp:${name}`, `weapp.json 的 components 里没有原生组件 ${name}：它的视图是空的`)
  }),
  cprops: withView((tree, view, [, , props]) => {
    if (!view.native) return
    const next = { ...view.native.props }
    for (const [name, value] of props) {
      if (value === undefined) delete next[name]
      else next[name] = value
    }
    view.native = { ...view.native, props: next }
  }),
  web() {},
  sh: (tree) => tree.warnOnce('shader', '小程序平台不支持着色器：<Shader> 和 transitionShader 不生效'),
  shi() {},
  sht() {},
  shn() {},
  gpu: (tree) => tree.warnOnce('gpu', '小程序平台不支持 GPU 画布'),
  cmd: (tree, [, id, name, ...args]) => tree.commands.push([id, name, args]),
}

/** 程序滚动。视图层的 scroll-top 不变就不动，所以到同一处时差一点点。 */
function scrollView(tree, view, x, y, animated, retry = 0) {
  const max = view.content ? [Math.max(0, view.content[0] - view.frame[2]), Math.max(0, view.content[1] - view.frame[3])] : [Infinity, Infinity]
  let nx = Math.min(Math.max(0, x), max[0])
  let ny = Math.min(Math.max(0, y), max[1])
  const last = view.scrollTo
  view.aim = [nx, ny]
  if (last && last[0] === nx && last[1] === ny) {
    if (view.horizontal) nx += nx > 0 ? -0.01 : 0.01
    else ny += ny > 0 ? -0.01 : 0.01
  }
  view.scrollTo = [nx, ny, !!animated]
  view.offset = view.aim
  view.want = animated ? null : { at: view.aim, retry }
  tree.touch(view)
  tree.effects.push(['scrolled', view, animated])
}

module.exports = { Tree, scrollView }
