// crypto.getRandomValues 是同步接口，微信的 wx.getRandomValues 是异步接口。
// 启动时取 32 字节作种子，之后由 ChaCha20 同步生成（每次生成先换掉密钥，用过的不能倒推）。
// 取不到种子时报错，不退回 Math.random。
'use strict'

const SEED = 32
/** 一次生成 16 块；头 32 字节是下一次的密钥，不给出去。 */
const BLOCKS = 16
/** 标准规定一次最多要这么多。 */
const QUOTA = 65536

const rotate = (v, n) => (v << n) | (v >>> (32 - n))

/** ChaCha20（RFC 8439），nonce 为 0。`key` 是 8 个小端的 32 位数。 */
function chacha20(key, blocks) {
  const input = new Uint32Array(16)
  input.set([0x61707865, 0x3320646e, 0x79622d32, 0x6b206574])
  input.set(key, 4)
  const out = new Uint8Array(blocks * 64)
  const view = new DataView(out.buffer)
  const x = new Uint32Array(16)
  const quarter = (a, b, c, d) => {
    x[a] += x[b]
    x[d] = rotate(x[d] ^ x[a], 16)
    x[c] += x[d]
    x[b] = rotate(x[b] ^ x[c], 12)
    x[a] += x[b]
    x[d] = rotate(x[d] ^ x[a], 8)
    x[c] += x[d]
    x[b] = rotate(x[b] ^ x[c], 7)
  }
  for (let block = 0; block < blocks; block++) {
    input[12] = block
    x.set(input)
    for (let round = 0; round < 10; round++) {
      quarter(0, 4, 8, 12)
      quarter(1, 5, 9, 13)
      quarter(2, 6, 10, 14)
      quarter(3, 7, 11, 15)
      quarter(0, 5, 10, 15)
      quarter(1, 6, 11, 12)
      quarter(2, 7, 8, 13)
      quarter(3, 4, 9, 14)
    }
    for (let i = 0; i < 16; i++) view.setUint32(block * 64 + i * 4, x[i] + input[i], true)
  }
  return out
}

const wordsOf = (bytes) => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, SEED)
  return Uint32Array.from({ length: SEED / 4 }, (_, i) => view.getUint32(i * 4, true))
}

function createCrypto(wx) {
  let key = null
  let pool = new Uint8Array(0)
  let seeding = null
  const ready = () => {
    if (seeding) return seeding
    seeding = new Promise((resolve, reject) => {
      const fail = (error) => {
        seeding = null
        reject(new Error(`取不到随机数，应用不能启动：${(error && error.errMsg) || '这个基础库没有 wx.getRandomValues'}`))
      }
      if (typeof wx.getRandomValues !== 'function') {
        fail()
        return
      }
      wx.getRandomValues({
        length: SEED,
        success({ randomValues }) {
          if (!randomValues || randomValues.byteLength < SEED) {
            fail({ errMsg: 'wx.getRandomValues 给的字节不够' })
            return
          }
          key = wordsOf(new Uint8Array(randomValues))
          resolve()
        },
        fail,
      })
    })
    return seeding
  }
  /** 填满 `out`，长度不限。 */
  const fill = (out) => {
    if (!key) throw new Error('crypto: 随机数还没有准备好')
    for (let at = 0; at < out.length; ) {
      if (!pool.length) {
        const next = chacha20(key, BLOCKS)
        key = wordsOf(next)
        next.fill(0, 0, SEED)
        pool = next.subarray(SEED)
      }
      const part = pool.subarray(0, out.length - at)
      out.set(part, at)
      at += part.length
      pool = pool.subarray(part.length)
      part.fill(0)
    }
  }
  return {
    ready,
    fill,
    crypto: {
      getRandomValues(target) {
        if (target.byteLength > QUOTA) throw Object.assign(new Error(`crypto: 一次最多取 ${QUOTA} 字节`), { name: 'QuotaExceededError' })
        fill(new Uint8Array(target.buffer, target.byteOffset, target.byteLength))
        return target
      },
    },
  }
}

module.exports = { createCrypto, chacha20 }
