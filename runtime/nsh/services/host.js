// `nsh/host`：应用调用微信能力和收到微信事件的通道。
//   host.call('wx.login')                 任何 `wx.` 接口，回调式的变成 Promise
//   host.call('wx.setStorageSync', [键, 值])  同步接口有多个参数时给数组
//   host.call('名字', 参数)               weapp.json 的 `host` 模块里导出的函数
//   host.post('share', { title, path })   定下转发卡片
//   host.on('show' | 'hide' | …, 回调)
'use strict'

const { promisify } = require('./commands.js')

/** 没有回调的接口：直接取返回值。 */
const SYNC = /Sync$|^report|^(canIUse|getWindowInfo|getDeviceInfo|getAppBaseInfo|getSystemSetting|getAppAuthorizeSetting|getMenuButtonBoundingClientRect)$/

function createHost({ wx, module, send, setTitle }) {
  let share = null
  let url = '/'
  return {
    async call(name, args) {
      if (name.startsWith('wx.')) {
        const api = name.slice(3)
        if (typeof wx[api] !== 'function') throw new Error(`这个基础库没有 ${name}`)
        if (SYNC.test(api)) return wx[api](...(Array.isArray(args) ? args : args === null || args === undefined ? [] : [args]))
        return promisify(wx, api, args || {})
      }
      if (module && Object.prototype.hasOwnProperty.call(module, name)) return module[name](args, { wx, send })
      throw new Error(`没有宿主方法 ${name}：以 "wx." 开头调用微信接口，或在 weapp.json 的 host 模块里导出它`)
    },
    async post(name, args) {
      if (name === 'share') share = args
      else if (name === 'title') setTitle(args)
      else await this.call(name, args)
    },
    /** 应用的地址，转发时带上，打开后从这里进。 */
    setUrl(next) {
      url = next || '/'
    },
    shareCard(from) {
      const card = share || {}
      const target = card.path === undefined ? url : card.path
      return {
        title: card.title,
        imageUrl: card.imageUrl,
        path: `/pages/index/index?url=${encodeURIComponent(target)}`,
        from,
      }
    },
    event: (name, payload) => send(name, payload),
  }
}

module.exports = { createHost }
