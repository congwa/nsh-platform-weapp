// 应用代码和官方桥接看到的全局对象。小程序里不能改全局，打包时把两段代码包成函数，
// 全局名字从这里取（`src/bundle.mjs` 的 REALM_NAMES）。平台自带的优先，没有才用这里的实现。
'use strict'

const encoding = require('./encoding.js')
const { URL, URLSearchParams } = require('./url.js')
const events = require('./events.js')
const net = require('./fetch.js')
const { createCrypto } = require('./random.js')

/** 没有弱引用的系统（iOS 14.4 及以下）：引用保持为强引用，不回收，应用能跑，占用内存更多。 */
class StrongRef {
  constructor(value) {
    this._value = value
  }
  deref() {
    return this._value
  }
}
class NoFinalization {
  register() {}
  unregister() {}
}

function clone(value, seen = new Map()) {
  if (typeof value === 'function' || typeof value === 'symbol') throw new events.DOMException('value could not be cloned', 'DataCloneError')
  if (value === null || typeof value !== 'object') return value
  if (seen.has(value)) return seen.get(value)
  const keep = (copy) => (seen.set(value, copy), copy)
  if (value instanceof Date) return keep(new Date(value.getTime()))
  if (value instanceof RegExp) return keep(new RegExp(value.source, value.flags))
  if (value instanceof ArrayBuffer) return keep(value.slice(0))
  if (ArrayBuffer.isView(value)) return keep(new value.constructor(net.bufferOf(new Uint8Array(value.buffer, value.byteOffset, value.byteLength))))
  if (value instanceof Map) {
    const copy = keep(new Map())
    for (const [k, v] of value) copy.set(clone(k, seen), clone(v, seen))
    return copy
  }
  if (value instanceof Set) {
    const copy = keep(new Set())
    for (const v of value) copy.add(clone(v, seen))
    return copy
  }
  if (value instanceof Error) return keep(Object.assign(new value.constructor(value.message), { stack: value.stack }))
  const copy = keep(Array.isArray(value) ? new Array(value.length) : {})
  for (const key of Object.keys(value)) copy[key] = clone(value[key], seen)
  return copy
}

/** @param options `{ wx, readAsset, forcePolyfills }`；`forcePolyfills` 供测试使用。 */
function createRealm({ wx, readAsset, forcePolyfills = false }) {
  const pick = (native, ours) => (native !== undefined && !forcePolyfills ? native : ours)
  const started = Date.now()
  const now = () => Date.now() - started
  const random = createCrypto(wx)
  const realm = {
    console,
    setTimeout: (f, ms, ...args) => setTimeout(f, ms, ...args),
    clearTimeout: (id) => clearTimeout(id),
    setInterval: (f, ms, ...args) => setInterval(f, ms, ...args),
    clearInterval: (id) => clearInterval(id),
    requestAnimationFrame: (f) => setTimeout(() => f(now()), 16),
    cancelAnimationFrame: (id) => clearTimeout(id),
    queueMicrotask: (f) => {
      Promise.resolve().then(f).catch((error) => setTimeout(() => { throw error }, 0))
    },
    performance: { now, timeOrigin: started },
    TextEncoder: pick(typeof TextEncoder === 'undefined' ? undefined : TextEncoder, encoding.TextEncoder),
    TextDecoder: pick(typeof TextDecoder === 'undefined' ? undefined : TextDecoder, encoding.TextDecoder),
    atob: encoding.atob,
    btoa: encoding.btoa,
    URL,
    URLSearchParams,
    WeakRef: pick(typeof WeakRef === 'undefined' ? undefined : WeakRef, StrongRef),
    FinalizationRegistry: pick(typeof FinalizationRegistry === 'undefined' ? undefined : FinalizationRegistry, NoFinalization),
    structuredClone: (value) => clone(value),
    DOMException: events.DOMException,
    Event: events.Event,
    EventTarget: events.EventTarget,
    AbortController: events.AbortController,
    AbortSignal: events.AbortSignal,
    Blob: net.Blob,
    File: net.File,
    Headers: net.Headers,
    Request: net.Request,
    Response: net.Response,
    fetch: net.createFetch(wx, readAsset),
    WebSocket: net.createWebSocket(wx, events),
    crypto: random.crypto,
    // 应用用它判断浏览器环境的名字：都没有。
    document: undefined,
    navigator: undefined,
    location: undefined,
    localStorage: undefined,
    // 应用模块启动前由引擎填上（`engine/tsx.js`）。
    process: undefined,
    Buffer: undefined,
    __nsh_import: undefined,
  }
  realm.globalThis = realm.window = realm.self = realm
  return { realm, ready: () => random.ready(), random: random.fill, weak: realm.WeakRef !== StrongRef }
}

module.exports = { createRealm }
