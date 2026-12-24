// WHATWG URL 的常用部分：小程序逻辑层没有 URL。
// 支持 http(s)、ws(s)、file 和自定义 scheme；非 ASCII 主机名不做 punycode，直接拒绝。
'use strict'

const { utf8Encode, utf8Decode } = require('./encoding.js')

const PORTS = { 'http:': '80', 'https:': '443', 'ws:': '80', 'wss:': '443', 'ftp:': '21', 'file:': '' }
const special = (protocol) => Object.prototype.hasOwnProperty.call(PORTS, protocol)

/** 按 `keep` 之外的字符做百分号编码；已有的 `%xx` 保留。 */
function escape(text, unsafe) {
  let out = ''
  for (const ch of text) {
    const code = ch.codePointAt(0)
    if (code > 0x20 && code < 0x7f && !unsafe.includes(ch)) out += ch
    else for (const b of utf8Encode(ch)) out += '%' + (b < 16 ? '0' : '') + b.toString(16).toUpperCase()
  }
  return out
}

function unescape(text) {
  if (!text.includes('%')) return text
  const bytes = []
  const raw = utf8Encode(text)
  for (let i = 0; i < raw.length; i++) {
    const hex = raw[i] === 0x25 ? String.fromCharCode(raw[i + 1] || 0, raw[i + 2] || 0) : ''
    if (/^[0-9a-f]{2}$/i.test(hex)) {
      bytes.push(parseInt(hex, 16))
      i += 2
    } else bytes.push(raw[i])
  }
  return utf8Decode(Uint8Array.from(bytes))
}

const formEncode = (text) => escape(String(text), '!"#$%&\'()+,/:;<=>?@[\\]^`{|}~').replace(/%20/g, '+')
const formDecode = (text) => unescape(text.replace(/\+/g, ' '))

class URLSearchParams {
  constructor(init = '') {
    this._list = []
    this._changed = null
    if (typeof init === 'string') this._parse(init)
    else if (init && typeof init[Symbol.iterator] === 'function') for (const [k, v] of init) this._list.push([String(k), String(v)])
    else if (init) for (const k of Object.keys(init)) this._list.push([k, String(init[k])])
  }
  _parse(text) {
    this._list = []
    for (const part of text.replace(/^\?/, '').split('&')) {
      if (!part) continue
      const at = part.indexOf('=')
      this._list.push(at < 0 ? [formDecode(part), ''] : [formDecode(part.slice(0, at)), formDecode(part.slice(at + 1))])
    }
  }
  _update() {
    if (this._changed) this._changed(this.toString())
  }
  get size() {
    return this._list.length
  }
  append(k, v) {
    this._list.push([String(k), String(v)])
    this._update()
  }
  delete(k, v) {
    this._list = this._list.filter((e) => e[0] !== String(k) || (v !== undefined && e[1] !== String(v)))
    this._update()
  }
  get(k) {
    const e = this._list.find((x) => x[0] === String(k))
    return e ? e[1] : null
  }
  getAll(k) {
    return this._list.filter((e) => e[0] === String(k)).map((e) => e[1])
  }
  has(k, v) {
    return this._list.some((e) => e[0] === String(k) && (v === undefined || e[1] === String(v)))
  }
  set(k, v) {
    const at = this._list.findIndex((e) => e[0] === String(k))
    if (at < 0) this._list.push([String(k), String(v)])
    else {
      this._list[at][1] = String(v)
      this._list = this._list.filter((e, i) => i <= at || e[0] !== String(k))
    }
    this._update()
  }
  sort() {
    this._list.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    this._update()
  }
  forEach(f, self) {
    for (const [k, v] of [...this._list]) f.call(self, v, k, this)
  }
  *entries() {
    for (const e of this._list) yield [e[0], e[1]]
  }
  *keys() {
    for (const e of this._list) yield e[0]
  }
  *values() {
    for (const e of this._list) yield e[1]
  }
  [Symbol.iterator]() {
    return this.entries()
  }
  toString() {
    return this._list.map(([k, v]) => `${formEncode(k)}=${formEncode(v)}`).join('&')
  }
}

/** 去掉 `.`，解析 `..`。 */
function normalizePath(path) {
  const out = []
  const parts = path.split('/')
  parts.forEach((part, i) => {
    const plain = part.replace(/%2e/gi, '.')
    const last = i === parts.length - 1
    if (plain === '..') {
      if (out.length > 1) out.pop()
      if (last) out.push('')
    } else if (plain === '.') {
      if (last) out.push('')
    } else out.push(part)
  })
  return out.join('/')
}

const PATH_UNSAFE = '"#<>?^`{}'
const invalid = (input) => Object.assign(new TypeError(`Invalid URL: ${input}`), { code: 'ERR_INVALID_URL', input: String(input) })

function parseHost(text, protocol, input) {
  const m = /^(?:([^@]*)@)?(\[[0-9a-fA-F:.]+\]|[^:]*)(?::(\d*))?$/.exec(text)
  if (!m) throw invalid(input)
  const [, auth = '', host, port = ''] = m
  if (special(protocol) && protocol !== 'file:' && !host) throw invalid(input)
  const hostname = unescape(host)
  if (/[\s#%/<>?@\\^|]/.test(hostname) || /[^\x21-\x7e]/.test(hostname)) throw invalid(input)
  if (port !== '' && Number(port) > 65535) throw invalid(input)
  const at = auth.indexOf(':')
  const number = port === '' ? '' : String(Number(port))
  return {
    username: escape(at < 0 ? auth : auth.slice(0, at), '/:;=@[\\]^|"#<>?`{}'),
    password: at < 0 ? '' : escape(auth.slice(at + 1), '/:;=@[\\]^|"#<>?`{}'),
    hostname: special(protocol) ? hostname.toLowerCase() : hostname,
    port: number === PORTS[protocol] ? '' : number,
  }
}

function parse(input, base) {
  let text = String(input).trim().replace(/[\t\n\r]/g, '')
  const scheme = /^([a-zA-Z][a-zA-Z\d+.-]*:)/.exec(text)
  let hash = ''
  let search = ''
  let at = text.indexOf('#')
  if (at >= 0) {
    hash = escape(text.slice(at), ' "<>`')
    text = text.slice(0, at)
  }
  at = text.indexOf('?')
  if (at >= 0) {
    search = escape(text.slice(at), ' "\'<>')
    text = text.slice(0, at)
  }
  if (hash === '#') hash = ''
  if (search === '?') search = ''
  if (scheme) {
    const protocol = scheme[1].toLowerCase()
    let rest = text.slice(scheme[1].length)
    if (special(protocol)) {
      rest = rest.replace(/\\/g, '/')
      if (protocol !== 'file:') rest = '//' + rest.replace(/^\/+/, '')
    }
    if (rest.startsWith('//')) {
      const slash = rest.indexOf('/', 2)
      const authority = slash < 0 ? rest.slice(2) : rest.slice(2, slash)
      const path = slash < 0 ? (special(protocol) ? '/' : '') : rest.slice(slash)
      return { protocol, ...parseHost(authority, protocol, input), slashes: true, pathname: normalizePath(escape(path, PATH_UNSAFE)), search, hash }
    }
    const pathname = rest.startsWith('/') ? normalizePath(escape(rest, PATH_UNSAFE)) : escape(rest, '')
    return { protocol, username: '', password: '', hostname: '', port: '', slashes: false, pathname, search, hash }
  }
  if (base === undefined) throw invalid(input)
  const b = base instanceof URL ? base._parts : parse(base)
  if (!b.slashes && !b.pathname.startsWith('/')) {
    if (text || search || !hash) throw invalid(input)
    return { ...b, hash }
  }
  if (special(b.protocol)) text = text.replace(/\\/g, '/')
  if (text.startsWith('//')) return parse(b.protocol + text + search + hash)
  if (!text) return { ...b, search: search || b.search, hash }
  const path = text.startsWith('/') ? text : b.pathname.replace(/[^/]*$/, '') + text
  return { ...b, pathname: normalizePath(escape(path.startsWith('/') ? path : '/' + path, PATH_UNSAFE)), search, hash }
}

class URL {
  constructor(input, base) {
    this._parts = parse(input, base)
    this.searchParams = new URLSearchParams(this._parts.search)
    this.searchParams._changed = (text) => {
      this._parts.search = text ? '?' + text : ''
    }
  }
  static canParse(input, base) {
    try {
      parse(input, base)
      return true
    } catch (error) {
      return false
    }
  }
  static parse(input, base) {
    return URL.canParse(input, base) ? new URL(input, base) : null
  }
  get href() {
    const p = this._parts
    const auth = p.username || p.password ? `${p.username}${p.password ? ':' + p.password : ''}@` : ''
    return `${p.protocol}${p.slashes ? '//' : ''}${auth}${this.host}${p.pathname}${p.search}${p.hash}`
  }
  set href(value) {
    this._parts = parse(value)
    this.searchParams._parse(this._parts.search)
  }
  get origin() {
    const p = this._parts
    return special(p.protocol) && p.protocol !== 'file:' ? `${p.protocol}//${this.host}` : 'null'
  }
  get host() {
    const p = this._parts
    return p.port ? `${p.hostname}:${p.port}` : p.hostname
  }
  set host(value) {
    Object.assign(this._parts, parseHost(String(value), this._parts.protocol, value), { username: this._parts.username, password: this._parts.password })
  }
  get protocol() {
    return this._parts.protocol
  }
  set protocol(value) {
    const next = String(value).replace(/:?$/, ':').toLowerCase()
    if (special(next) === special(this._parts.protocol)) this._parts.protocol = next
  }
  get username() {
    return this._parts.username
  }
  set username(value) {
    this._parts.username = escape(String(value), '/:;=@[\\]^|"#<>?`{}')
  }
  get password() {
    return this._parts.password
  }
  set password(value) {
    this._parts.password = escape(String(value), '/:;=@[\\]^|"#<>?`{}')
  }
  get hostname() {
    return this._parts.hostname
  }
  set hostname(value) {
    this._parts.hostname = String(value)
  }
  get port() {
    return this._parts.port
  }
  set port(value) {
    const port = String(value)
    if (/^\d*$/.test(port)) this._parts.port = port === PORTS[this._parts.protocol] ? '' : port
  }
  get pathname() {
    return this._parts.pathname
  }
  set pathname(value) {
    this._parts.pathname = normalizePath(escape(String(value).replace(/^(?!\/)/, '/'), PATH_UNSAFE))
  }
  get search() {
    return this._parts.search
  }
  set search(value) {
    const text = String(value).replace(/^\?/, '')
    this._parts.search = text ? '?' + escape(text, ' "\'<>#') : ''
    this.searchParams._parse(this._parts.search)
  }
  get hash() {
    return this._parts.hash
  }
  set hash(value) {
    const text = String(value).replace(/^#/, '')
    this._parts.hash = text ? '#' + escape(text, ' "<>`') : ''
  }
  toString() {
    return this.href
  }
  toJSON() {
    return this.href
  }
}

module.exports = { URL, URLSearchParams }
