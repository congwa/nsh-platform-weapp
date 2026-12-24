// `Storage` 的后端：微信的同步存储。单个键上限 1 MB，总量 10 MB。
'use strict'

function createStorage(wx) {
  let keys = null
  const all = () => keys || (keys = new Set(wx.getStorageInfoSync().keys))
  return {
    entries(prefix) {
      const out = {}
      for (const key of all()) {
        if (!key.startsWith(prefix)) continue
        const value = wx.getStorageSync(key)
        if (typeof value === 'string') out[key.slice(prefix.length)] = value
      }
      return out
    },
    set(key, value) {
      wx.setStorageSync(key, value)
      all().add(key)
    },
    remove(key) {
      wx.removeStorageSync(key)
      all().delete(key)
    },
    clear(prefix) {
      for (const key of [...all()]) {
        if (!key.startsWith(prefix)) continue
        wx.removeStorageSync(key)
        all().delete(key)
      }
    },
  }
}

module.exports = { createStorage }
