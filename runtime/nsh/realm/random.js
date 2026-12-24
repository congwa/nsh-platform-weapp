// crypto.getRandomValues 是同步接口，微信的 wx.getRandomValues 是异步接口。
// 启动时取一池随机字节，用掉一半就补；池空时报错，不退回 Math.random。
'use strict'

const POOL = 65536

function createCrypto(wx) {
  let pool = []
  let size = 0
  let filling = null
  const fill = () => {
    if (filling || typeof wx.getRandomValues !== 'function') return filling || Promise.resolve()
    filling = new Promise((resolve) => {
      wx.getRandomValues({
        length: POOL,
        success(res) {
          const bytes = new Uint8Array(res.randomValues)
          pool.push(bytes)
          size += bytes.length
        },
        complete() {
          filling = null
          resolve()
        },
      })
    })
    return filling
  }
  const take = (out) => {
    if (size < out.length) {
      fill()
      throw Object.assign(new Error('crypto: 随机字节暂时用完，稍后再试'), { name: 'QuotaExceededError' })
    }
    let at = 0
    while (at < out.length) {
      const head = pool[0]
      const part = head.subarray(0, out.length - at)
      out.set(part, at)
      at += part.length
      if (part.length === head.length) pool.shift()
      else pool[0] = head.subarray(part.length)
    }
    size -= out.length
    if (size < POOL / 2) fill()
  }
  return {
    ready: fill,
    crypto: {
      getRandomValues(target) {
        take(new Uint8Array(target.buffer, target.byteOffset, target.byteLength))
        return target
      },
    },
  }
}

module.exports = { createCrypto }
