// 应用的页面。第一个启动应用；之后每压入一屏再打开一个，带着屏的编号（`?screen=`）。
const runtime = require('../../nsh/runtime.js')
const parts = require('../../nsh/load.js')

Page({
  data: { n: null, o: [], m: false, dlg: null, err: '' },

  onLoad(query) {
    if (query.screen) {
      const app = runtime.current()
      if (!app || !app.attachScreen(this, Number(query.screen))) wx.navigateBack({ fail: () => wx.reLaunch({ url: '/pages/index/index' }) })
      return
    }
    this.first = true
    runtime.start(this, query, parts).catch((error) => {
      console.error('[nsh] 应用没有启动', error)
      if (!this.data.err) this.setData({ err: String((error && error.message) || error) })
    })
  },

  onUnload() {
    this.closed = true
    if (this.first) runtime.stop(this)
    else if (runtime.current()) runtime.current().detach(this)
  },

  onShareAppMessage(e) {
    const app = runtime.current()
    return app ? app.host.shareCard(e.from) : {}
  },

  onTouchMove(e) {
    const app = runtime.current()
    if (app) app.touches.move(null, e)
  },

  // 平台自己画的对话框（`services/commands.js`）。没有输入过时用原来的内容。
  onDialogText(e) {
    this.typed = e.detail.value
  },
  onDialogButton(e) {
    const { dlg } = this.data
    const index = e.currentTarget.dataset.index
    const text = this.typed === undefined ? dlg.input || '' : this.typed
    const button = dlg.buttons.find((b) => b.i === index)
    if (dlg.required && !text && button && button.style !== 'cancel') return
    this.typed = undefined
    runtime.current().commands.answerDialog(index, text)
  },
  onDialogMask() {
    if (runtime.current().commands.answerDialog(null)) this.typed = undefined
  },
  onError() {
    const app = runtime.current()
    if (app) app.hideError(this)
  },
  onKeep() {},
})
