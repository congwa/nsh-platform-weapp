// UTF-8、base64：小程序逻辑层没有 TextEncoder / TextDecoder / atob / btoa。
// utf8 部分参照 nsh-platform-miniprogram（Apache-2.0，见 NOTICE）。
'use strict'

const CHUNK = 0x2000

function utf8Decode(bytes) {
  let out = ''
  let units = []
  const n = bytes.length
  for (let i = 0; i < n; ) {
    const b = bytes[i++]
    let cp
    if (b < 0x80) cp = b
    else {
      const size = b >= 0xf0 && b < 0xf5 ? 3 : b >= 0xe0 ? 2 : b >= 0xc2 ? 1 : 0
      cp = size === 3 ? b & 0x07 : size === 2 ? b & 0x0f : b & 0x1f
      let ok = size > 0 && b < 0xf5
      for (let k = 0; ok && k < size; k++) {
        const next = bytes[i]
        if (next === undefined || (next & 0xc0) !== 0x80) ok = false
        else {
          cp = (cp << 6) | (next & 0x3f)
          i++
        }
      }
      if (!ok || (size === 2 && (cp < 0x800 || (cp >= 0xd800 && cp < 0xe000))) || (size === 3 && (cp < 0x10000 || cp > 0x10ffff))) cp = 0xfffd
    }
    if (cp > 0xffff) {
      cp -= 0x10000
      units.push(0xd800 + (cp >> 10), 0xdc00 + (cp & 0x3ff))
    } else units.push(cp)
    if (units.length >= CHUNK) {
      out += String.fromCharCode.apply(null, units)
      units = []
    }
  }
  return out + String.fromCharCode.apply(null, units)
}

function utf8Encode(text) {
  const s = String(text)
  const out = new Uint8Array(s.length * 3)
  let n = 0
  for (let i = 0; i < s.length; i++) {
    let cp = s.charCodeAt(i)
    if (cp >= 0xd800 && cp < 0xe000) {
      const low = s.charCodeAt(i + 1)
      if (cp < 0xdc00 && low >= 0xdc00 && low < 0xe000) {
        cp = 0x10000 + ((cp - 0xd800) << 10) + (low - 0xdc00)
        i++
      } else cp = 0xfffd
    }
    if (cp < 0x80) out[n++] = cp
    else if (cp < 0x800) {
      out[n++] = 0xc0 | (cp >> 6)
      out[n++] = 0x80 | (cp & 0x3f)
    } else if (cp < 0x10000) {
      out[n++] = 0xe0 | (cp >> 12)
      out[n++] = 0x80 | ((cp >> 6) & 0x3f)
      out[n++] = 0x80 | (cp & 0x3f)
    } else {
      out[n++] = 0xf0 | (cp >> 18)
      out[n++] = 0x80 | ((cp >> 12) & 0x3f)
      out[n++] = 0x80 | ((cp >> 6) & 0x3f)
      out[n++] = 0x80 | (cp & 0x3f)
    }
  }
  return out.slice(0, n)
}

const bytesOf = (input) => {
  if (input === undefined) return new Uint8Array(0)
  if (input instanceof Uint8Array) return input
  if (ArrayBuffer.isView(input)) return new Uint8Array(input.buffer, input.byteOffset, input.byteLength)
  return new Uint8Array(input)
}

class TextEncoder {
  get encoding() {
    return 'utf-8'
  }
  encode(text = '') {
    return utf8Encode(text)
  }
  encodeInto(text, target) {
    let read = 0
    let written = 0
    for (const ch of String(text)) {
      const part = utf8Encode(ch)
      if (written + part.length > target.length) break
      target.set(part, written)
      written += part.length
      read += ch.length
    }
    return { read, written }
  }
}

/** 末尾不完整的字符有几个字节。 */
function pendingBytes(bytes) {
  const n = bytes.length
  for (let back = 1; back <= Math.min(3, n); back++) {
    const b = bytes[n - back]
    if ((b & 0xc0) === 0x80) continue
    const size = b >= 0xf0 ? 4 : b >= 0xe0 ? 3 : b >= 0xc0 ? 2 : 1
    return size > back ? back : 0
  }
  return 0
}

class TextDecoder {
  constructor(label = 'utf-8', options = {}) {
    const name = String(label).trim().toLowerCase()
    if (name !== 'utf-8' && name !== 'utf8' && name !== 'unicode-1-1-utf-8') {
      throw new RangeError(`TextDecoder: 小程序只支持 utf-8，不支持 ${label}`)
    }
    this.fatal = !!options.fatal
    this.ignoreBOM = !!options.ignoreBOM
    this._rest = null
    this._started = false
  }
  get encoding() {
    return 'utf-8'
  }
  decode(input, options = {}) {
    let bytes = bytesOf(input)
    if (this._rest) {
      const joined = new Uint8Array(this._rest.length + bytes.length)
      joined.set(this._rest)
      joined.set(bytes, this._rest.length)
      bytes = joined
      this._rest = null
    }
    if (options.stream) {
      const keep = pendingBytes(bytes)
      if (keep) {
        this._rest = bytes.slice(bytes.length - keep)
        bytes = bytes.subarray(0, bytes.length - keep)
      }
    }
    let text = utf8Decode(bytes)
    if (this.fatal && text.includes('\ufffd') && utf8Encode(text).length !== bytes.length) {
      throw new TypeError('The encoded data was not valid utf-8')
    }
    if (!this._started && !this.ignoreBOM && text.charCodeAt(0) === 0xfeff) text = text.slice(1)
    this._started = !!options.stream && (this._started || bytes.length > 0)
    return text
  }
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
const B64_VALUES = new Map([...B64].map((c, i) => [c, i]))

function base64Encode(bytes) {
  let out = ''
  let part = ''
  for (let i = 0; i < bytes.length; i += 3) {
    const n = (bytes[i] << 16) | ((bytes[i + 1] || 0) << 8) | (bytes[i + 2] || 0)
    part += B64[n >> 18] + B64[(n >> 12) & 63]
    part += i + 1 < bytes.length ? B64[(n >> 6) & 63] : '='
    part += i + 2 < bytes.length ? B64[n & 63] : '='
    if (part.length >= CHUNK) {
      out += part
      part = ''
    }
  }
  return out + part
}

function base64Decode(text) {
  const s = String(text).replace(/[\t\n\f\r ]+/g, '').replace(/={1,2}$/, '')
  if (s.length % 4 === 1) throw new Error('InvalidCharacterError: the string is not correctly encoded')
  const out = new Uint8Array(Math.floor((s.length * 3) / 4))
  let n = 0
  let bits = 0
  let count = 0
  for (const c of s) {
    const v = B64_VALUES.get(c)
    if (v === undefined) throw new Error('InvalidCharacterError: the string is not correctly encoded')
    bits = (bits << 6) | v
    count += 6
    if (count >= 8) {
      count -= 8
      out[n++] = (bits >> count) & 0xff
    }
  }
  return out
}

const btoa = (text) => {
  const s = String(text)
  const bytes = new Uint8Array(s.length)
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i)
    if (c > 255) throw new Error('InvalidCharacterError: the string contains characters outside of the Latin1 range')
    bytes[i] = c
  }
  return base64Encode(bytes)
}

const atob = (text) => {
  const bytes = base64Decode(text)
  let out = ''
  for (let i = 0; i < bytes.length; i += CHUNK) out += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK))
  return out
}

module.exports = { TextEncoder, TextDecoder, utf8Decode, utf8Encode, base64Encode, base64Decode, atob, btoa, bytesOf }
