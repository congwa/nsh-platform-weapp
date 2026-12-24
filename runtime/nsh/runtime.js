// 小程序里唯一的应用实例。页面启动它，组件把事件交给它。
'use strict'

const { Application } = require('./app.js')

let app = null

module.exports = {
  /** @param parts 引擎和应用代码，可能在分包里（`nsh/load.js`）。 */
  async start(page, query, parts) {
    const loaded = await parts()
    if (page.closed) return null
    app = new Application({
      wx,
      ...loaded,
      instantiate: (path, imports) => {
        if (typeof WXWebAssembly === 'undefined') throw new Error('这个版本的微信不支持 WebAssembly（基础库需要 2.13.0）')
        return WXWebAssembly.instantiate(path, imports)
      },
    })
    const own = app
    own.page = page
    await own.start(page, query)
    return own
  },
  current: () => app,
  /** 首页关了。重新打开时新的首页可能已经启动，只停自己的那个。 */
  stop(page) {
    if (!app || (page && app.page !== page)) return
    const old = app
    app = null
    old.stop()
  },
}
