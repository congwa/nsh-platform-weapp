// 读写 wasm 内存。内存增长后旧视图失效，所以每次现取 `memory.buffer`。
'use strict'

const { utf8Encode, utf8Decode } = require('../realm/encoding.js')

class Memory {
  constructor(exports) {
    this.exports = exports
  }
  bytes(ptr, length) {
    return new Uint8Array(this.exports.memory.buffer, ptr >>> 0, length)
  }
  text(ptr, length) {
    return length ? utf8Decode(this.bytes(ptr, length)) : ''
  }
  /** 把字符串或字节放进 wasm，以 `(ptr, len, ptr, len, …)` 调用 `f`，之后释放。 */
  with(values, f) {
    const parts = []
    try {
      for (const value of values) {
        const data = typeof value === 'string' ? utf8Encode(value) : value
        const ptr = this.exports.nsh_alloc(data.length)
        parts.push(ptr, data.length)
        this.bytes(ptr, data.length).set(data)
      }
      return f(...parts)
    } finally {
      for (let i = 0; i < parts.length; i += 2) this.exports.nsh_dealloc(parts[i], parts[i + 1])
    }
  }
  /** 写到引擎给的缓冲区，返回需要的长度；放不下时不写。 */
  fill(ptr, capacity, data) {
    if (data.length <= capacity) this.bytes(ptr, capacity).set(data)
    return data.length
  }
}

module.exports = { Memory }
