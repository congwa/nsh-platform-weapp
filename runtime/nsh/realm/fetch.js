// Blob、File、Headers、Request、Response、fetch、WebSocket，底层是 wx.request 和 wx.connectSocket。
// Response 的 body 不是流：`body` 恒为 null，用 text() / json() / arrayBuffer() / blob()。
'use strict'

const { utf8Encode, utf8Decode, bytesOf } = require('./encoding.js')

function joinBytes(parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of parts) {
    out.set(p, at)
    at += p.length
  }
  return out
}

const bufferOf = (bytes) => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)

class Blob {
  constructor(parts = [], options = {}) {
    this._bytes = joinBytes([...parts].map((p) => (p instanceof Blob ? p._bytes : typeof p === 'object' && p ? bytesOf(p) : utf8Encode(p))))
    this.type = String(options.type || '').toLowerCase()
  }
  get size() {
    return this._bytes.length
  }
  async arrayBuffer() {
    return bufferOf(this._bytes)
  }
  async bytes() {
    return this._bytes.slice()
  }
  async text() {
    return utf8Decode(this._bytes)
  }
  slice(start = 0, end = this.size, type = '') {
    return new Blob([this._bytes.slice(start, end)], { type })
  }
}

class File extends Blob {
  constructor(parts, name, options = {}) {
    super(parts, options)
    this.name = String(name)
    this.lastModified = options.lastModified === undefined ? Date.now() : options.lastModified
  }
}

class Headers {
  constructor(init) {
    this._map = new Map()
    if (init instanceof Headers || Array.isArray(init) || (init && typeof init[Symbol.iterator] === 'function')) for (const [k, v] of init) this.append(k, v)
    else if (init) for (const k of Object.keys(init)) this.append(k, init[k])
  }
  static _name(name) {
    const key = String(name).toLowerCase()
    if (!/^[!#$%&'*+\-.^_`|~0-9a-z]+$/.test(key)) throw new TypeError(`Invalid header name: ${name}`)
    return key
  }
  append(name, value) {
    const key = Headers._name(name)
    const old = this._map.get(key)
    this._map.set(key, old === undefined ? String(value).trim() : `${old}, ${String(value).trim()}`)
  }
  delete(name) {
    this._map.delete(Headers._name(name))
  }
  get(name) {
    const value = this._map.get(Headers._name(name))
    return value === undefined ? null : value
  }
  has(name) {
    return this._map.has(Headers._name(name))
  }
  set(name, value) {
    this._map.set(Headers._name(name), String(value).trim())
  }
  forEach(f, self) {
    for (const [k, v] of this) f.call(self, v, k, this)
  }
  entries() {
    return [...this._map.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1))[Symbol.iterator]()
  }
  keys() {
    return [...this._map.keys()].sort()[Symbol.iterator]()
  }
  values() {
    return [...this.entries()].map((e) => e[1])[Symbol.iterator]()
  }
  [Symbol.iterator]() {
    return this.entries()
  }
}

/** 请求体的字节和默认的 content-type。 */
function bodyOf(body) {
  if (body === undefined || body === null) return [null, null]
  if (typeof body === 'string') return [utf8Encode(body), 'text/plain;charset=UTF-8']
  if (body instanceof Blob) return [body._bytes, body.type || null]
  if (body instanceof ArrayBuffer || ArrayBuffer.isView(body)) return [bytesOf(body).slice(), null]
  if (body && typeof body.getAll === 'function' && typeof body.toString === 'function') return [utf8Encode(body.toString()), 'application/x-www-form-urlencoded;charset=UTF-8']
  if (typeof body.getReader === 'function') throw new TypeError('小程序的 fetch 不支持流式请求体')
  return [utf8Encode(String(body)), 'text/plain;charset=UTF-8']
}

class Body {
  _init(bytes) {
    this._bytes = bytes
    this.bodyUsed = false
  }
  get body() {
    return null
  }
  async _take() {
    if (this.bodyUsed) throw new TypeError('Body has already been read')
    this.bodyUsed = true
    return this._bytes || new Uint8Array(0)
  }
  async arrayBuffer() {
    return bufferOf(await this._take())
  }
  async bytes() {
    return (await this._take()).slice()
  }
  async blob() {
    return new Blob([await this._take()], { type: this.headers.get('content-type') || '' })
  }
  async text() {
    return utf8Decode(await this._take())
  }
  async json() {
    return JSON.parse(await this.text())
  }
}

class Request extends Body {
  constructor(input, init = {}) {
    super()
    const from = input instanceof Request ? input : null
    this.url = from ? from.url : String(input)
    this.method = String(init.method || (from && from.method) || 'GET').toUpperCase()
    this.headers = new Headers(init.headers || (from && from.headers))
    this.signal = init.signal || (from && from.signal) || null
    this.redirect = init.redirect || (from && from.redirect) || 'follow'
    this.cache = init.cache || (from && from.cache) || 'default'
    const [bytes, type] = init.body !== undefined ? bodyOf(init.body) : [from ? from._bytes : null, null]
    if (bytes && (this.method === 'GET' || this.method === 'HEAD')) throw new TypeError('Request with GET/HEAD method cannot have body')
    if (type && !this.headers.has('content-type')) this.headers.set('content-type', type)
    this._init(bytes)
  }
  clone() {
    return new Request(this)
  }
}

class Response extends Body {
  constructor(body = null, init = {}) {
    super()
    const [bytes, type] = bodyOf(body)
    this.status = init.status === undefined ? 200 : init.status
    this.statusText = init.statusText || ''
    this.headers = new Headers(init.headers)
    if (type && !this.headers.has('content-type')) this.headers.set('content-type', type)
    this.url = ''
    this.redirected = false
    this.type = 'default'
    this._init(bytes)
  }
  get ok() {
    return this.status >= 200 && this.status < 300
  }
  clone() {
    const copy = new Response(null, this)
    copy.url = this.url
    copy._init(this._bytes)
    return copy
  }
  static json(data, init = {}) {
    const response = new Response(JSON.stringify(data), init)
    if (!new Headers(init.headers).has('content-type')) response.headers.set('content-type', 'application/json')
    return response
  }
  static error() {
    const response = new Response(null, { status: 0 })
    response.type = 'error'
    return response
  }
}

/** 收到的响应头：微信给对象，同名的可能是数组。 */
function headerList(header) {
  const out = []
  for (const name of Object.keys(header || {})) for (const value of [].concat(header[name])) out.push([name, String(value)])
  return out
}

/**
 * 发一个请求。`on.head(status, headers)`、`on.data(bytes)`、`on.end()`、`on.fail(message)`；
 * 返回取消函数。基础库支持 `enableChunked` 时数据分块到达。
 */
function httpRequest(wx, { method, url, headers, body, follow = true }, on) {
  const header = {}
  for (const [k, v] of headers) header[k] = v
  if (!Object.keys(header).some((k) => k.toLowerCase() === 'content-type') && body) header['content-type'] = 'application/octet-stream'
  let headSent = false
  let received = 0
  let done = false
  const head = (status, h) => {
    if (headSent) return
    headSent = true
    on.head(status, headerList(h))
  }
  const early = []
  let known = null
  const task = wx.request({
    url,
    method,
    header,
    data: body ? bufferOf(body) : undefined,
    dataType: '其他',
    responseType: 'arraybuffer',
    enableChunked: !!on.stream,
    redirect: follow ? 'follow' : 'manual',
    success(res) {
      if (done) return
      done = true
      head(res.statusCode, res.header)
      for (const bytes of early.splice(0)) on.data(bytes)
      if (received === 0 && res.data) {
        const bytes = typeof res.data === 'string' ? utf8Encode(res.data) : bytesOf(res.data)
        if (bytes.length) on.data(bytes)
      }
      on.end()
    },
    fail(error) {
      if (done) return
      done = true
      on.fail((error && error.errMsg) || 'request:fail')
    },
  })
  if (on.stream && task && task.onChunkReceived) {
    // 状态码随 onHeadersReceived 到；它没有给状态码时，数据留到 success 再交付。
    if (task.onHeadersReceived) {
      task.onHeadersReceived((res) => {
        if (done || !res.statusCode) return
        known = res.statusCode
        head(known, res.header)
        for (const bytes of early.splice(0)) on.data(bytes)
      })
    }
    task.onChunkReceived((res) => {
      if (done) return
      const bytes = new Uint8Array(res.data)
      received += bytes.length
      if (headSent) on.data(bytes)
      else early.push(bytes)
    })
  }
  return () => {
    if (done) return
    done = true
    if (task && task.abort) task.abort()
  }
}

/** 应用代码的 `fetch`。`readAsset(path)` 读 `asset:/` 文件的字节，没有时返回 null。 */
function createFetch(wx, readAsset) {
  return function fetch(input, init) {
    return new Promise((resolve, reject) => {
      const request = new Request(input, init)
      const { signal, url } = request
      if (signal && signal.aborted) return reject(signal.reason)
      const answer = (bytes, status, headers) => {
        const response = new Response(null, { status, headers })
        response.url = url
        response.type = 'basic'
        response._init(bytes)
        resolve(response)
      }
      if (url.startsWith('asset:/')) {
        const bytes = readAsset(url.slice(7).replace(/^\/+/, ''))
        if (!bytes) return reject(new TypeError(`Network request failed: 没有文件 ${url}`))
        return answer(bytes, 200, [])
      }
      if (url.startsWith('data:')) {
        const { base64Decode } = require('./encoding.js')
        const comma = url.indexOf(',')
        const meta = url.slice(5, comma)
        const text = decodeURIComponent(url.slice(comma + 1))
        return answer(/;base64$/i.test(meta) ? base64Decode(text) : utf8Encode(text), 200, [['content-type', meta.replace(/;base64$/i, '') || 'text/plain']])
      }
      if (!/^https?:/i.test(url)) return reject(new TypeError(`Network request failed: 小程序的 fetch 需要完整的 http(s) 地址，收到 ${url}`))
      const parts = []
      let status = 0
      let headers = []
      const cancel = httpRequest(
        wx,
        { method: request.method, url, headers: [...request.headers], body: request._bytes, follow: request.redirect === 'follow' },
        {
          head(s, h) {
            status = s
            headers = h
          },
          data: (bytes) => parts.push(bytes),
          end: () => answer(joinBytes(parts), status, headers),
          fail: (message) => reject(new TypeError(`Network request failed: ${message}`)),
        },
      )
      if (signal) {
        signal.addEventListener('abort', () => {
          cancel()
          reject(signal.reason)
        }, { once: true })
      }
    })
  }
}

function createWebSocket(wx, { EventTarget, Event }) {
  class WebSocket extends EventTarget {
    constructor(url, protocols = []) {
      super()
      this.url = String(url)
      if (!/^wss?:/i.test(this.url)) throw new SyntaxError(`WebSocket: 地址要以 ws:// 或 wss:// 开头：${url}`)
      this.protocol = ''
      this.extensions = ''
      this.binaryType = 'blob'
      this.bufferedAmount = 0
      this.readyState = 0
      this.onopen = this.onmessage = this.onerror = this.onclose = null
      const emit = (type, fields) => this.dispatchEvent(Object.assign(new Event(type), fields))
      const closed = (code, reason, wasClean) => {
        if (this.readyState === 3) return
        this.readyState = 3
        emit('close', { code, reason, wasClean })
      }
      const list = [].concat(protocols)
      const task = (this._task = wx.connectSocket({
        url: this.url,
        protocols: list.length ? list : undefined,
        fail: (error) => {
          emit('error', { message: error && error.errMsg })
          closed(1006, '', false)
        },
      }))
      if (!task) return
      task.onOpen((res) => {
        if (this.readyState !== 0) return
        this.readyState = 1
        const header = (res && res.header) || {}
        const key = Object.keys(header).find((k) => k.toLowerCase() === 'sec-websocket-protocol')
        this.protocol = key ? header[key] : ''
        emit('open')
      })
      task.onMessage(({ data }) => {
        if (this.readyState !== 1) return
        emit('message', { data: typeof data === 'string' || this.binaryType === 'arraybuffer' ? data : new Blob([data]) })
      })
      task.onError((error) => emit('error', { message: error && error.errMsg }))
      task.onClose((res) => closed((res && res.code) || 1005, (res && res.reason) || '', !!res && res.code === 1000))
    }
    send(data) {
      if (this.readyState === 0) throw new DOMStateError('WebSocket 还没有连上')
      if (this.readyState !== 1) return
      const payload = typeof data === 'string' ? data : data instanceof Blob ? bufferOf(data._bytes) : bufferOf(bytesOf(data))
      const size = typeof payload === 'string' ? payload.length : payload.byteLength
      this.bufferedAmount += size
      this._task.send({ data: payload, complete: () => (this.bufferedAmount -= size) })
    }
    close(code = 1000, reason = '') {
      if (this.readyState >= 2) return
      this.readyState = 2
      if (this._task) this._task.close({ code, reason })
    }
  }
  class DOMStateError extends Error {}
  WebSocket.CONNECTING = 0
  WebSocket.OPEN = 1
  WebSocket.CLOSING = 2
  WebSocket.CLOSED = 3
  return WebSocket
}

module.exports = { Blob, File, Headers, Request, Response, createFetch, createWebSocket, httpRequest, joinBytes, bufferOf }
