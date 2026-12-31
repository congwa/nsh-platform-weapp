// 逻辑层没有的标准对象：自己的实现和 Node 的逐项对照。
import assert from 'node:assert/strict'
import { createCipheriv, randomBytes } from 'node:crypto'
import { createRequire } from 'node:module'
import { test } from 'node:test'

const require = createRequire(import.meta.url)
const { createRealm } = require('../../runtime/nsh/realm/index.js')
const { chacha20, createCrypto } = require('../../runtime/nsh/realm/random.js')
const wx = { getRandomValues: (o) => (o.success({ randomValues: randomBytes(o.length).buffer }), o.complete && o.complete()) }
const { realm: r, ready } = createRealm({ wx, readAsset: () => null, forcePolyfills: true })

test('UTF-8', () => {
  for (const s of ['', 'abc', '中文😀é', '\ud800x']) {
    const bytes = new TextEncoder().encode(s)
    assert.deepEqual([...new r.TextEncoder().encode(s)], [...bytes])
    assert.equal(new r.TextDecoder().decode(bytes), new TextDecoder().decode(bytes))
  }
})

test('base64', () => {
  for (const n of [0, 1, 2, 3, 50]) {
    const bytes = randomBytes(n)
    assert.equal(r.btoa(bytes.toString('latin1')), bytes.toString('base64'))
    assert.equal(r.atob(bytes.toString('base64')), bytes.toString('latin1'))
  }
})

test('URL', () => {
  for (const [url, base] of [
    ['http://a.com'], ['http://A.com:80/x/../y?q=1 2#h k'], ['../z?a', 'http://a.com/b/c/d'], ['//h/p', 'https://a.com'], ['?x=1', 'https://a.com/p?y'],
    ['#q', 'https://a.com/p?y'], ['myapp:foo/bar'], ['myapp://host/p?q'], ['http://u:p@h.com:8080/中文?键=值'], ['file:///a/b'], ['/x', 'http://a.com/b?c#d'],
    ['http://a.com/./b/%2e%2e/c/'], ['mailto:a@b.c'],
  ]) {
    assert.equal(new r.URL(url, base).href, new URL(url, base).href)
    assert.equal(new r.URL(url, base).origin, new URL(url, base).origin)
  }
  for (const url of ['', 'abc', 'http://', 'http://a b']) assert.throws(() => new r.URL(url), TypeError)
  const query = 'a=1&b=2+3&c=%E4%B8%AD&a=4&d'
  assert.equal(new r.URLSearchParams(query).toString(), new URLSearchParams(query).toString())
})

test('事件、取消、克隆、随机数', async () => {
  const control = new r.AbortController()
  let heard = 0
  control.signal.addEventListener('abort', () => heard++)
  control.abort()
  control.abort()
  assert.equal(heard, 1)
  assert.equal(control.signal.reason.name, 'AbortError')
  const date = new Date(5)
  assert.deepEqual(r.structuredClone({ a: [1, { date }] }), { a: [1, { date }] })
  await ready()
  assert.ok(new Set(r.crypto.getRandomValues(new Uint32Array(8))).size > 4)
})

test('随机数：ChaCha20 和 Node 的一致；同步取多少都行；取不到种子时报错', async () => {
  const key = randomBytes(32)
  const words = Uint32Array.from({ length: 8 }, (_, i) => key.readUInt32LE(i * 4))
  assert.deepEqual(Buffer.from(chacha20(words, 20)), createCipheriv('chacha20', key, Buffer.alloc(16)).update(Buffer.alloc(20 * 64)))

  const random = createCrypto(wx)
  assert.throws(() => random.fill(new Uint8Array(1)), /还没有准备好/)
  await random.ready()
  const big = new Uint8Array(300000)
  random.fill(big)
  assert.equal(new Set(big).size, 256)
  const ids = new Set()
  for (let i = 0; i < 10000; i++) ids.add(Buffer.from(random.crypto.getRandomValues(new Uint8Array(16))).toString('hex'))
  assert.equal(ids.size, 10000)
  assert.throws(() => random.crypto.getRandomValues(new Uint8Array(65537)), { name: 'QuotaExceededError' })

  await assert.rejects(createCrypto({}).ready(), /取不到随机数/)
  await assert.rejects(createCrypto({ getRandomValues: (o) => o.fail({ errMsg: 'getRandomValues:fail' }) }).ready(), /取不到随机数.*getRandomValues:fail/)
})
