// 引擎里一棵视图子树的前几层（`index.wxml` 由 src/wxml.mjs 生成）。
// 更新由 `nsh/view` 直接发到这里的 `n`；事件带着视图编号交给应用。
const { current } = require('../../nsh/runtime.js')

const idOf = (target) => target && target.dataset && target.dataset.i

/** 按下的是哪个视图：事件的目标，没有编号时是绑定的节点。 */
const targetOf = (e) => {
  const id = idOf(e.target)
  return id === undefined ? idOf(e.currentTarget) : id
}

/** 组件自己的事件（滚动、输入）只看绑定的节点。 */
const own = (use) =>
  function (e) {
    const app = current()
    if (app) use(app, idOf(e.currentTarget), e.detail || {}, e)
  }
const touch = (use) =>
  function (e) {
    const app = current()
    if (app) use(app.touches, targetOf(e), e)
  }

Component({
  options: { virtualHost: true, addGlobalClass: true, pureDataPattern: /^_/ },
  properties: { n: { type: Object, value: { i: 0, k: 'v', z: '', c: [] } } },
  observers: {
    'n.i'(id) {
      this.adopt(id)
    },
  },
  lifetimes: {
    attached() {
      this.ready_ = true
      this.adopt(this.data.n && this.data.n.i)
    },
    detached() {
      this.ready_ = false
      const app = current()
      if (app && this.id_ !== undefined) app.view.unregister(this.id_, this)
    },
  },
  methods: {
    adopt(id) {
      const app = current()
      if (!app || !this.ready_ || id === this.id_) return
      if (this.id_ !== undefined) app.view.unregister(this.id_, this)
      this.id_ = id
      if (id) app.view.register(id, this)
    },
    onTap: touch((touches, id, e) => touches.tap(id, e)),
    onTouchStart: touch((touches, id, e) => touches.start(id, e)),
    onTouchMove: touch((touches, id, e) => touches.move(id, e)),
    onTouchEnd: touch((touches, id, e) => touches.end(id, e, false)),
    onTouchCancel: touch((touches, id, e) => touches.end(id, e, true)),
    onScroll: own((app, id, detail) => app.scrolls.scrolled(id, detail)),
    onDragStart: own((app, id) => app.scrolls.dragStart(id)),
    onDragEnd: own((app, id) => app.scrolls.dragEnd(id)),
    onPull: own((app, id, detail) => app.scrolls.pull(id, detail.dy || 0)),
    onRefresh: own((app, id) => app.scrolls.refresh(id)),
    onInput: own((app, id, detail) => app.controls.input(id, detail)),
    onFocus: own((app, id) => app.controls.focused(id)),
    onBlur: own((app, id) => app.controls.blurred(id)),
    onConfirm: own((app, id, detail) => app.controls.submitted(id, detail)),
    onImageLoad: own((app, id, detail) => app.controls.imageLoaded(id, detail)),
    onImageError: own((app, id, detail) => app.controls.imageFailed(id, detail)),
    onVideo: own((app, id, detail, e) => app.controls.video(id, e.type, detail)),
    onNative: own((app, id, detail) => app.controls.native(id, detail)),
    onNativeSize: own((app, id, detail) => app.controls.resized(id, detail)),
  },
})
