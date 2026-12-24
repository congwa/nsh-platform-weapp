// 视图端口：收引擎的一批操作，更新树，把变化用 `setData` 发出去。
'use strict'

const { Tree, scrollView } = require('./tree.js')
const { ROOT_ID } = require('./nodes.js')
const { Surfaces } = require('./surfaces.js')
const { drawCanvas, usedImages } = require('./canvas.js')

/** `setData` 的回调最多等这么久：正在关闭的页面可能不再回调。 */
const CALLBACK_MS = 2000

class ViewPort {
  /**
   * @param options `{ wx, images, metrics(font), window, insets(), adjustKeyboard, components, makeCanvas(w, h), log,
   *   event(id, name, payload), rootSize, scrolled(view), command(id, name, args), appearance(scheme) }`
   */
  constructor(options) {
    this.options = options
    const warn = (message) => options.log('warn', message)
    this.tree = new Tree({
      images: options.images,
      metrics: options.metrics,
      window: options.window,
      adjustKeyboard: options.adjustKeyboard,
      components: options.components,
      warn,
    })
    /** 组件实例，按它根节点的视图编号。 */
    this.instances = new Map()
    this.surfaces = new Surfaces(this.tree, {
      wx: options.wx,
      event: options.event,
      rootSize: options.rootSize,
      insets: options.insets,
      flush: () => this.flushSoon(),
      topChanged: () => {
        this.showTitle()
        if (this.dialog) this.showDialog(this.dialog)
      },
      warn,
    })
    this.pending = 0
    this.idle = []
    this.timer = null
    this.title = null
    this.stopped = false
    this.stats = { batches: 0, setData: 0 }
  }

  submit(batch) {
    this.stats.batches++
    this.tree.apply(batch)
    // 布局动画只管这一批。
    this.tree.layout = null
    this.flushSoon()
    const commands = this.tree.commands.splice(0)
    if (commands.length) {
      Promise.resolve().then(() => {
        for (const [id, name, args] of commands) this.options.command(id, name, args)
      })
    }
  }

  /** 同一轮里的多批合成一次更新。 */
  flushSoon() {
    if (this.timer !== null || this.stopped) return
    this.timer = Promise.resolve().then(() => {
      this.timer = null
      if (!this.stopped) this.flush()
    })
  }

  flush() {
    const { tree, surfaces } = this
    const effects = tree.effects.splice(0)
    for (const [name, ...args] of effects) if (BEFORE[name]) BEFORE[name](this, ...args)
    this.draw()
    surfaces.update()
    const updates = tree.take((view) => surfaces.locate(view, this.instances))
    if (surfaces.overlaysChanged && surfaces.top) {
      const page = surfaces.top.page
      const own = updates.get(page) || {}
      for (const key of Object.keys(own)) if (key.startsWith('o[')) delete own[key]
      own.o = surfaces.overlays
      updates.set(page, own)
      surfaces.overlaysChanged = false
    }
    const moves = tree.movers.size > 0
    for (const entry of surfaces.pages) {
      if (!!entry.moves === moves) continue
      entry.moves = moves
      updates.set(entry.page, { ...updates.get(entry.page), m: moves })
    }
    const after = () => {
      for (const [name, ...args] of [...effects, ...tree.effects.splice(0)]) if (AFTER[name]) AFTER[name](this, ...args)
    }
    if (updates.size) {
      this.pending += updates.size
      this.stats.setData += updates.size
      let left = updates.size
      const waiting = new Set()
      const timer = setTimeout(() => {
        for (const done of [...waiting]) done()
      }, CALLBACK_MS)
      for (const [target, data] of updates) {
        const done = () => {
          if (!waiting.delete(done)) return
          this.pending--
          if (--left === 0) {
            clearTimeout(timer)
            after()
          }
          this.settle()
        }
        waiting.add(done)
        target.setData(data, done)
      }
    } else after()
    surfaces.reconcile()
  }

  whenIdle(done) {
    if (this.pending > 0) this.idle.push(done)
    else Promise.resolve().then(done)
  }

  settle() {
    if (this.pending === 0) for (const done of this.idle.splice(0)) done()
  }

  view(id) {
    return this.tree.view(id)
  }

  register(id, component) {
    this.instances.set(id, component)
  }

  unregister(id, component) {
    if (this.instances.get(id) === component) this.instances.delete(id)
  }

  scrollTo(view, x, y, animated) {
    scrollView(this.tree, view, x, y, animated)
    this.flushSoon()
  }

  /**
   * 内容和滚动位置在同一次更新里变化时，scroll-view 可能按旧的内容高度截断位置。
   * 过一会儿没有到，就再设一次。
   */
  settleScroll(view) {
    const { want } = view
    if (!want) return
    setTimeout(() => {
      if (view.want !== want || view.dragging || this.view(view.id) !== view) return
      if (want.retry >= 2) {
        // 到不了（比如内容变短了）：以实际位置为准。
        view.want = null
        view.aim = null
        if (view.seen) view.offset = view.seen
        this.options.scrolled(view)
        return
      }
      const [x, y] = want.at
      scrollView(this.tree, view, x, y, false, want.retry + 1)
      this.flushSoon()
    }, 50)
  }

  touch(view) {
    this.tree.touch(view)
    this.flushSoon()
  }

  setTitle(title) {
    this.title = title
    this.showTitle()
  }

  showTitle() {
    if (this.title == null || !this.surfaces || !this.surfaces.top) return
    this.options.wx.setNavigationBarTitle({ title: String(this.title), fail() {} })
  }

  /** 平台自己画的对话框，在最上面的页面。 */
  showDialog(data) {
    this.dialog = data
    if (this.surfaces.top) this.surfaces.top.page.setData({ dlg: data })
  }

  /** `PanResponder` 拿到手势时，外面的滚动区停下。 */
  responder(view, blocks) {
    for (const v of this.held || []) {
      v.locked = false
      this.touch(v)
    }
    this.held = blocks && view ? this.tree.chain(view).filter((v) => v.kind === 'scroll') : []
    for (const v of this.held) {
      v.locked = true
      this.touch(v)
    }
  }

  nativeCommand(id, name, args) {
    const view = this.view(id)
    if (!view || !view.native) return
    this.commandId = (this.commandId || 0) + 1
    view.native.command = { id: this.commandId, name, args }
    this.touch(view)
  }

  /** 视频的控制对象；还没有画出来时不做。 */
  videoContext(id, use) {
    const view = this.view(id)
    const at = view && this.surfaces.locate(view, this.instances)
    if (at) use(this.options.wx.createVideoContext(`v${id}`, at.target))
  }

  resized() {
    this.surfaces.resized()
    this.flushSoon()
  }

  /** 画布在逻辑层离屏画好，作为图片显示：它跟着视图滚动和层叠。 */
  draw() {
    const { tree, options } = this
    for (const view of tree.drawings) {
      tree.drawings.delete(view)
      const [, , w, h] = view.frame
      if (!view.drawing || !(w > 0 && h > 0)) continue
      const { pixelRatio } = options.window
      const canvas = this.canvasOf(view, w * pixelRatio, h * pixelRatio)
      if (!canvas) {
        tree.warnOnce('canvas', '基础库没有离屏画布（需要 2.16.1）：<Canvas> 显示为空')
        continue
      }
      const images = new Map()
      const used = usedImages(view.drawing)
      for (const uri of [...view.pictures.keys()]) if (!used.has(uri)) view.pictures.delete(uri)
      for (const uri of used) {
        const picture = this.picture(view, uri)
        if (picture) images.set(uri, picture)
      }
      drawCanvas(canvas, view.drawing, { width: w, height: h, ratio: pixelRatio, slots: view.slots || [], images })
      view.picture = options.images.snapshot(canvas.toDataURL('image/png'), view.picture)
      tree.touch(view)
    }
  }

  /** 每个视图一块画布，重画时接着用：图片对象只能画在创建它的画布上。 */
  canvasOf(view, width, height) {
    if (!view.canvas) {
      view.canvas = this.options.makeCanvas(width, height)
      view.pictures = new Map()
      return view.canvas
    }
    const [w, h] = [width, height].map((n) => Math.max(1, Math.round(n)))
    if (view.canvas.width !== w) view.canvas.width = w
    if (view.canvas.height !== h) view.canvas.height = h
    return view.canvas
  }

  /** 画布里用的图片；还没有装好时返回 null，装好后重画。 */
  picture(view, uri) {
    const known = view.pictures.get(uri)
    if (known) return known.ready ? known.image : null
    if (typeof view.canvas.createImage !== 'function') return null
    const entry = { image: view.canvas.createImage(), ready: false }
    view.pictures.set(uri, entry)
    entry.image.onload = () => {
      entry.ready = true
      if (this.tree.view(view.id) !== view) return
      this.tree.drawings.add(view)
      this.flushSoon()
    }
    // 留着记录，免得每次重画都再试；换了地址会重新装。
    entry.image.onerror = () => {}
    entry.image.src = this.options.images.source(uri)
    return null
  }

  stop() {
    this.stopped = true
    this.instances.clear()
    this.idle.length = 0
  }
}

/** 发送之前。 */
const BEFORE = {
  present: (port, modal) => port.surfaces.present(modal),
  dismiss: (port, modal) => port.surfaces.dismiss(modal),
}

/** 画完之后。 */
const AFTER = {
  settle(port, view, css, ms) {
    setTimeout(() => {
      if (view.motion !== css) return
      view.motion = ''
      port.touch(view)
    }, ms + 30)
  },
  exorcise(port, parent, ghost, ms) {
    setTimeout(() => {
      parent.ghosts = parent.ghosts.filter((g) => g !== ghost)
      port.tree.kids.add(parent)
      port.flushSoon()
    }, ms)
  },
  value(port, view, text) {
    if (!view.field || view.field.typed !== text) return
    view.field.shown = text
    port.touch(view)
  },
  scrolled(port, view, animated) {
    view.applied = (view.applied || 0) + 1
    // 动画滚动途中会有滚动事件；直接到位的由这里报告。
    if (animated) return
    port.options.scrolled(view)
    port.settleScroll(view)
  },
  event: (port, id, name, payload) => port.options.event(id, name, payload),
  appearance: (port, scheme) => port.options.appearance(scheme),
  video: (port, view) => port.options.video(view),
}

module.exports = { ViewPort, ROOT_ID }
