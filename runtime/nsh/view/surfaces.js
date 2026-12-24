// 界面怎么分到小程序页面：
// - 首页显示应用的根视图；
// - 铺满窗口的 `NavStack` 每压入一屏，打开一个原生页面，返回手势和返回键由微信处理；
// - 弹层，以及画在这种栈上面的视图（提示、浮层），画在最上面的页面；
// - 超出页面栈上限的屏也画在最上面的页面，盖住它；
// - 其余的栈（弹层里的、只占一部分的）在原处切换。
'use strict'

const { ROOT_ID } = require('./nodes.js')

/** 微信页面栈最多 10 层，留一层给 `web-view` 等平台页面。 */
const MAX_PAGES = 9
const MOTION_MS = 300
const RETRY_MS = 1000

class Surfaces {
  /** @param ports `{ wx, event(id, name, payload), rootSize(id, w, h, insets), flush(), insets(), warn }` */
  constructor(tree, ports) {
    this.tree = tree
    this.ports = ports
    /** 打开着的页面，从下到上：`{ page, id }`，首页的 id 是根视图。 */
    this.pages = []
    this.busy = false
    this.expected = 0
    this.popping = null
    this.overlays = []
    /** 画在铺满窗口的栈上面的视图，按绘制顺序。 */
    this.lifted = []
    /** 超出页面栈上限的屏。 */
    this.deep = []
    this.ghosts = []
  }

  get top() {
    return this.pages[this.pages.length - 1] || null
  }

  covers(stack) {
    if (!(stack.frame[2] > 0 && stack.frame[3] > 0)) return false
    const { width, height } = this.tree.window
    let x = 0
    let y = 0
    for (let v = stack; v; v = v.parent) {
      if (v.kind === 'modal') return false
      if (v === this.tree.root || v.kind === 'screen') break
      x += v.frame[0]
      y += v.frame[1]
    }
    return Math.abs(x) < 1 && Math.abs(y) < 1 && Math.abs(stack.frame[2] - width) < 1 && Math.abs(stack.frame[3] - height) < 1
  }

  /** 该有的页面：根视图，和每个铺满窗口的栈里压入的屏。同时定下各个栈在原处显示哪些屏。 */
  routes() {
    const out = [ROOT_ID]
    const covering = []
    const deep = []
    const visit = (view) => {
      if (view.kind === 'stack') {
        const screens = view.children.filter((s) => s.kind === 'screen' && !s.popped)
        if (this.covers(view)) {
          const room = Math.max(0, MAX_PAGES - out.length)
          const paged = screens.slice(1, 1 + room)
          const rest = screens.slice(1 + room)
          if (rest.length) this.tree.warnOnce('pages', `页面栈已到 ${MAX_PAGES} 层，更深的屏在当前页面里切换`)
          this.showInline(view, screens.slice(0, 1))
          if (screens[0]) visit(screens[0])
          for (const screen of paged) {
            this.setPage(screen, true)
            out.push(screen.id)
            visit(screen)
          }
          for (const screen of rest) {
            this.setPage(screen, false)
            deep.push(screen)
            visit(screen)
          }
          covering.push([view, out.length])
        } else {
          this.showInline(view, screens)
          if (screens.length) visit(screens[screens.length - 1])
        }
        return
      }
      for (const child of view.children) visit(child)
    }
    visit(this.tree.root)
    for (const modal of this.tree.modals) visit(modal)
    // 只有最上面那一页所属的栈，它上面的视图才跟着走；别的栈已经被盖住。
    this.showDeep(deep)
    this.lift(deep.slice(-2), covering.filter(([, end]) => end === out.length).map(([stack]) => stack))
    return out
  }

  showDeep(screens) {
    const old = this.deep
    this.deep = screens
    const before = old[old.length - 1]
    const top = screens[screens.length - 1]
    if (before === top) return
    if (top && !old.includes(top)) this.move(top, false, 'nsh-enter')
    else if (before && !screens.includes(before) && !before.page) {
      this.haunt(before, this.fades(before) ? 'nsh-vanish' : 'nsh-leave')
      this.move(before, true, null)
    }
  }

  /** 已经离开的视图在最上面的页面里播完离开的动画。 */
  haunt(view, name) {
    const ghost = { ...view.data, i: `g${view.id}`, z: `${view.data.z}animation:${name} ${MOTION_MS}ms ease-out forwards;pointer-events:none;` }
    this.ghosts = [...this.ghosts, ghost]
    setTimeout(() => {
      this.ghosts = this.ghosts.filter((g) => g !== ghost)
      this.ports.flush()
    }, MOTION_MS)
  }

  /**
   * 定下画在最上面页面里的视图：`deep` 是超出上限的屏；
   * 栈后面的兄弟（一直到根）画在栈的上面，也要跟过来。
   */
  lift(deep, stacks) {
    const next = [...deep]
    for (const stack of stacks) {
      for (let v = stack; v.parent; v = v.parent) {
        const siblings = v.parent.children
        for (let i = siblings.indexOf(v) + 1; i < siblings.length; i++) {
          const view = siblings[i]
          if (view.kind !== 'header' && view.kind !== 'accessory' && v.parent.kind !== 'stack' && !next.includes(view)) next.push(view)
        }
        if (v.parent.page) break
      }
    }
    const change = (view, on) => {
      view.overlay = on
      if (view.parent) this.tree.kids.add(view.parent)
    }
    for (const view of this.lifted) if (!next.includes(view)) change(view, false)
    for (const view of next) if (!view.overlay) change(view, true)
    this.lifted = next
  }

  setPage(screen, on) {
    if (!!screen.page === on) return
    screen.page = on
    this.tree.touch(screen)
  }

  /** 原处切换的栈只画最上面两屏。 */
  showInline(stack, screens) {
    for (const screen of screens) this.setPage(screen, false)
    const shown = screens.slice(-2)
    const old = stack.inline || []
    const top = shown[shown.length - 1]
    const before = old[old.length - 1]
    if (old.length === shown.length && old.every((v, i) => v === shown[i])) return
    stack.inline = shown
    this.tree.kids.add(stack)
    if (!before || !top || before === top) return
    if (!old.includes(top) && screens.includes(before)) {
      this.move(top, false, 'nsh-enter')
    } else if (!screens.includes(before) && !before.page) {
      this.tree.haunt(stack, before, `animation:${this.fades(before) ? 'nsh-vanish' : 'nsh-leave'} ${MOTION_MS}ms ease-out forwards;pointer-events:none;`, MOTION_MS)
      this.move(before, true, null)
    }
  }

  fades(screen) {
    return this.tree.window.reduceMotion || (screen.screen && screen.screen.animation === 'fade')
  }

  move(screen, closing, name) {
    const none = screen.screen && screen.screen.animation === 'none'
    if (name && !none) this.tree.play(screen, `animation:${this.fades(screen) ? 'nsh-appear' : name} ${MOTION_MS}ms ease-out;`, MOTION_MS)
    this.transition(screen, closing, none ? 0 : MOTION_MS)
  }

  transition(screen, closing, ms) {
    const tell = (name) => screen.events.has(name) && this.ports.event(screen.id, name, { closing })
    tell('onTransitionStart')
    setTimeout(() => {
      tell('onTransitionEnd')
      if (closing && screen.popped) this.ports.event(screen.id, 'onDismiss')
    }, ms)
  }

  /** 每批操作之后：定下浮层、弹层和栈，再让微信的页面跟上。 */
  update() {
    const { tree } = this
    for (const stack of tree.changedStacks) {
      if (!tree.view(stack.id)) continue
      for (const screen of stack.children) this.reportScreen(stack, screen)
    }
    tree.changedStacks.clear()
    this.wanted = this.routes()
    const overlays = [...this.lifted, ...tree.modals].map((v) => v.data).concat(this.ghosts)
    this.overlaysChanged = overlays.length !== this.overlays.length || overlays.some((d, i) => d !== this.overlays[i])
    this.overlays = overlays
  }

  reportScreen(stack, screen) {
    const [, , w, h] = stack.frame
    if (!(w > 0 && h > 0) || screen.kind !== 'screen') return
    const [top, right, bottom, left] = this.ports.insets()
    this.report(screen, w, h, [screen.screen && screen.screen.header != null ? 0 : top, right, bottom, left])
  }

  report(view, w, h, insets) {
    const key = `${w},${h},${insets}`
    if (view.reported === key) return
    view.reported = key
    this.ports.rootSize(view.id, w, h, insets)
  }

  /** 窗口大小或安全区变了。 */
  resized() {
    for (const stack of this.tree.stacks) this.tree.changedStacks.add(stack)
    for (const modal of this.tree.modals) {
      this.report(modal, this.tree.window.width, this.tree.window.height, this.ports.insets())
      this.tree.touch(modal)
    }
  }

  /** 视图最近的更新目标（`Tree.take` 的 `locate`）。 */
  locate(view, instances) {
    let path = ''
    let v = view
    for (;;) {
      const own = instances.get(v.id)
      if (own) return { target: own, path: 'n' + path }
      if (v.id === ROOT_ID || v.page) {
        const entry = this.pages.find((p) => p.id === v.id)
        return entry ? { target: entry.page, path: 'n' + path } : null
      }
      const at = v.kind === 'modal' || v.overlay ? this.overlays.indexOf(v.data) : -1
      if (at >= 0) return this.top ? { target: this.top.page, path: `o[${at}]${path}` } : null
      const { holder } = v
      if (!holder) return null
      const index = holder.data.c.indexOf(v.data)
      if (index < 0) return null
      path = `.c[${index}]${path}`
      v = holder
    }
  }

  attach(page, id) {
    if (id !== ROOT_ID && !this.wanted.includes(id)) {
      // 打开的途中应用又退回去了。
      return false
    }
    const last = this.top
    this.pages.push({ page, id })
    if (last) last.page.setData({ o: [], dlg: null })
    const view = this.tree.view(id)
    page.setData({ n: view.data, o: this.overlays })
    this.ports.topChanged()
    return true
  }

  /** 页面关掉了。不是应用要求的，就是用户返回。 */
  detach(page) {
    const at = this.pages.findIndex((p) => p.page === page)
    if (at < 0) return
    const [{ id }] = this.pages.splice(at, 1)
    if (this.top) this.top.page.setData({ o: this.overlays })
    this.ports.topChanged()
    if (id === ROOT_ID) return
    if (this.expected > 0) {
      this.expected--
      return
    }
    const screen = this.tree.view(id)
    if (screen && !screen.popped) this.back(screen)
  }

  /** 用户从 `screen` 返回：先问应用。 */
  back(page) {
    const { root } = this.tree
    // 这一页上还盖着超出上限的屏：退掉最上面那个，页面重新打开。
    const screen = this.deep[this.deep.length - 1] || page
    const modal = this.topModal()
    if (modal) {
      this.requestClose(modal)
      this.reconcileSoon()
      return
    }
    if (root.events.has('onBackPress')) {
      // 应用不处理时引擎会发 `back` 命令；否则这一屏还在，页面重新打开。
      this.popping = screen
      this.ports.event(ROOT_ID, 'onBackPress')
      this.reconcileSoon()
      return
    }
    this.pop(screen)
  }

  /** 引擎的 `back` 命令。 */
  backCommand() {
    if (this.popping) {
      const screen = this.popping
      this.popping = null
      this.pop(screen)
      return
    }
    const modal = this.topModal()
    const stacks = [...this.tree.stacks].filter((s) => this.tree.attached(s) && s.frame[2] > 0 && s.frame[3] > 0)
    const poppable = stacks.filter((s) => (!modal || this.tree.chain(s).includes(modal)) && s.children.filter((c) => c.kind === 'screen' && !c.popped).length > 1)
    const deepest = poppable.find((s) => !poppable.some((o) => o !== s && this.tree.chain(o).includes(s)))
    if (deepest) {
      const screens = deepest.children.filter((c) => c.kind === 'screen' && !c.popped)
      this.pop(screens[screens.length - 1])
    } else if (modal) this.requestClose(modal)
  }

  pop(screen) {
    if (screen.events.has('onBackRequest')) this.ports.event(screen.id, 'onBackRequest')
    if (screen.screen && screen.screen.preventBack) {
      this.reconcileSoon()
      return
    }
    screen.popped = true
    const paged = screen.page
    this.ports.flush()
    if (paged) this.transition(screen, true, MOTION_MS)
    else this.reconcileSoon()
  }

  topModal() {
    return this.tree.modals.filter((m) => !m.leaving).pop() || null
  }

  requestClose(modal) {
    this.ports.event(modal.id, 'onRequestClose', { reason: 'cancel' })
    if (modal.modal && modal.modal.closeOnEscape === false) return
    modal.closed = true
    this.ports.event(modal.id, 'onDismiss')
    this.dismiss(modal)
    this.ports.flush()
  }

  present(modal) {
    const { width, height, reduceMotion } = this.tree.window
    this.report(modal, width, height, this.ports.insets())
    const kind = modal.modal ? modal.modal.animation : 'slide'
    const ms = kind === 'none' ? 0 : MOTION_MS
    if (ms) this.tree.play(modal, `animation:${kind === 'fade' || reduceMotion ? 'nsh-appear' : 'nsh-rise'} ${ms}ms ease-out;`, ms)
    modal.showTimer = setTimeout(() => {
      modal.showTimer = null
      this.ports.event(modal.id, 'onShow')
    }, ms + 50)
    this.tree.touch(modal)
  }

  dismiss(modal) {
    if (modal.leaving) return
    modal.leaving = true
    if (modal.showTimer) {
      clearTimeout(modal.showTimer)
      modal.showTimer = null
      this.ports.event(modal.id, 'onShow')
    }
    const kind = modal.modal ? modal.modal.animation : 'slide'
    const ms = kind === 'none' ? 0 : MOTION_MS
    const at = this.tree.modals.indexOf(modal)
    if (at >= 0) this.tree.modals.splice(at, 1)
    if (ms) this.haunt(modal, kind === 'fade' || this.tree.window.reduceMotion ? 'nsh-vanish' : 'nsh-sink')
    if (!modal.closed) setTimeout(() => this.ports.event(modal.id, 'onDismiss'), ms)
  }

  reconcileSoon() {
    setTimeout(() => {
      this.popping = null
      this.ports.flush()
      this.reconcile()
    }, 50)
  }

  /** 让微信的页面栈变成 `wanted`。一次一步，上一步完成再看下一步。 */
  reconcile() {
    if (this.busy || !this.pages.length || !this.wanted || this.popping) return
    const { wx } = this.ports
    const now = this.pages.map((p) => p.id)
    let common = 0
    while (common < now.length && now[common] === this.wanted[common]) common++
    if (common === now.length && common === this.wanted.length) return
    // 首页始终保留。
    common = Math.max(1, common)
    const next = this.wanted[common]
    const url = (id) => `/pages/index/index?screen=${id}`
    let failed = false
    // 打不开时（比如切到了后台）隔一会儿再试。
    const done = () => {
      this.expected = 0
      const next = () => {
        this.busy = false
        this.ports.flush()
        this.reconcile()
      }
      if (failed) setTimeout(next, RETRY_MS)
      else next()
    }
    const fail = (error) => {
      failed = true
      this.ports.warn(`页面没有切换：${error && error.errMsg}`)
    }
    this.busy = true
    if (now.length > common) {
      const count = now.length - common
      this.expected = count
      const options = { fail, complete: () => setTimeout(done, 50) }
      if (next !== undefined && count === 1) wx.redirectTo({ url: url(next), ...options })
      else wx.navigateBack({ delta: count, ...options })
      return
    }
    const screen = this.tree.view(next)
    if (screen) this.transition(screen, false, MOTION_MS)
    wx.navigateTo({
      url: url(next),
      fail,
      complete: () => setTimeout(done, 50),
    })
  }
}

module.exports = { Surfaces, MAX_PAGES, MOTION_MS }
