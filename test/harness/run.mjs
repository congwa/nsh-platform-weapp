// 打包一个应用，放进无界面的 Chrome 运行，用触摸和键盘驱动。

import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import http from 'node:http'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { brotliDecompressSync } from 'node:zlib'
import * as esbuild from 'esbuild'
import { readApp } from '../../src/config.mjs'
import { writeProject } from '../../src/project.mjs'

const { TmplGroup } = createRequire(import.meta.url)('glass-easel-template-compiler')
const HERE = path.dirname(fileURLToPath(import.meta.url))
export const sleep = (ms) => new Promise((done) => setTimeout(done, ms))

const CHROMES = [
  process.env.CHROME,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser',
]
export const chrome = CHROMES.find((x) => x && existsSync(x)) || null

async function walk(dir, prefix = '') {
  const out = []
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) out.push(...(await walk(path.join(dir, entry.name), `${prefix}${entry.name}/`)))
    else out.push(prefix + entry.name)
  }
  return out
}

/** 像部分安卓微信那样，不认识正则里的 `\p{…}`。 */
const OLD_REGEXP = 'RegExp.prototype.constructor = class extends RegExp { constructor(source, flags) { if (String(source).includes("\\\\p{") && /u/.test(flags)) throw new SyntaxError("Invalid property name"); super(source, flags) } };'

let page = null
const pageScript = () =>
  (page ||= esbuild.build({ entryPoints: [path.join(HERE, 'page.js')], bundle: true, write: false, format: 'iife', logLevel: 'error' }).then((r) => r.outputFiles[0].text))

async function htmlOf(project, options) {
  const names = await walk(project)
  const files = {}
  await Promise.all(names.filter((n) => /\.(js|json|wxml|wxss)$/.test(n) && !n.startsWith('assets/')).map(async (n) => (files[n] = await readFile(path.join(project, n), 'utf8'))))
  const group = new TmplGroup()
  for (const [name, text] of Object.entries(files)) if (name.endsWith('.wxml')) group.addTmpl(name.slice(0, -5), text)
  group.addTmpl('harness/slot', '<slot/>')
  group.addTmpl('harness/empty', '')
  const safe = (text) => text.replace(/<\//g, '<\\/')
  return `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>
input,textarea{all:unset}
html,body{margin:0;height:100%;overflow:hidden;font:16px -apple-system,"PingFang SC",sans-serif}
.harness-page{position:fixed;inset:0;display:block;background:${options.dark ? '#111' : '#fff'}}
view,scroll-view,image,video{display:block}</style><body><script>${options.oldRegExp ? OLD_REGEXP : ''}window.HARNESS={files:${safe(JSON.stringify(files))},templates:(${safe(group.getTmplGenObjectGroups())}),options:${safe(JSON.stringify(options))}}</script><script>${safe(await pageScript())}</script>`
}

/**
 * @param app 应用目录
 * @param options `{ width, height, dark, language, storage, query, project, oldRegExp }`
 */
export async function open(app, options = {}) {
  const work = await mkdtemp(path.join(os.tmpdir(), 'nsh-weapp-test-'))
  const closers = [() => rm(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })]
  const close = async () => {
    for (const f of closers.splice(0).reverse()) await f()
  }
  try {
    const project = options.project || path.join(work, 'project')
    if (!options.project) await writeProject(readApp(app), { out: project, development: true })
    const server = http.createServer(async (req, res) => {
      const url = new URL(req.url, 'http://x')
      if (url.pathname === '/') return res.setHeader('content-type', 'text/html').end(html)
      if (url.pathname.startsWith('/api/')) return options.api ? options.api(req, res, url) : res.writeHead(404).end()
      const file = path.join(project, decodeURIComponent(url.pathname.replace(/^\/file/, '')))
      const bytes = file.startsWith(project) && (await readFile(file).catch(() => null))
      if (!bytes) return res.writeHead(404).end()
      if (file.endsWith('.svg')) res.setHeader('content-type', 'image/svg+xml')
      res.end(url.searchParams.has('br') ? brotliDecompressSync(bytes) : bytes)
    })
    await new Promise((done) => server.listen(0, '127.0.0.1', done))
    closers.push(() => new Promise((done) => (server.closeAllConnections(), server.close(done))))
    const origin = `http://127.0.0.1:${server.address().port}`
    const html = await htmlOf(project, { ...options, query: options.api ? `?api=${encodeURIComponent(origin)}` : options.query })

    const child = spawn(chrome, ['--headless=new', '--remote-debugging-port=0', '--no-first-run', '--disable-gpu', '--hide-scrollbars', `--user-data-dir=${path.join(work, 'chrome')}`, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] })
    closers.push(() => new Promise((done) => (child.on('exit', done), child.kill())))
    const debug = await new Promise((done, fail) => {
      let text = ''
      child.on('exit', () => fail(new Error(`Chrome 没有启动：${text}`)))
      child.stderr.on('data', (d) => {
        const m = (text += d).match(/ws:\/\/\S+/)
        if (m) done(m[0])
      })
    })
    const target = (await (await fetch(`http://${new URL(debug).host}/json`)).json()).find((x) => x.type === 'page')
    const socket = new WebSocket(target.webSocketDebuggerUrl)
    await new Promise((done) => (socket.onopen = done))
    let id = 0
    const waiting = new Map()
    socket.onmessage = ({ data }) => {
      const message = JSON.parse(data)
      if (waiting.has(message.id)) waiting.get(message.id)(message)
      waiting.delete(message.id)
    }
    const send = (method, params = {}) =>
      new Promise((done, fail) => {
        const timer = setTimeout(() => fail(new Error(`${method} 超时：${String(params.expression || '').slice(0, 200)}`)), 10000)
        waiting.set(++id, (m) => (clearTimeout(timer), m.error ? fail(new Error(`${method}: ${m.error.message}`)) : done(m.result)))
        socket.send(JSON.stringify({ id, method, params }))
      })
    await send('Page.enable')
    await send('Runtime.enable')
    await send('Emulation.setDeviceMetricsOverride', { width: options.width || 375, height: options.height || 667, deviceScaleFactor: 2, mobile: true })
    await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
    await send('Page.navigate', { url: origin })

    const evaluate = async (expression) => {
      const { result, exceptionDetails } = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
      if (exceptionDetails) throw new Error((exceptionDetails.exception && exceptionDetails.exception.description) || exceptionDetails.text)
      return result.value
    }
    const until = async (expression, what = expression, ms = 8000) => {
      const end = Date.now() + ms
      for (;;) {
        const value = await evaluate(expression).catch((error) => (Date.now() > end ? Promise.reject(error) : null))
        if (value) return value
        if (Date.now() > end) throw new Error(`等不到：${what}\n错误：${JSON.stringify(await evaluate('window.errors || []'))}\n文字：${await text()}`)
        await sleep(30)
      }
    }
    /** 最上面的页面里看得到的文字。 */
    const text = () => evaluate(`(pages.at(-1)?.element.innerText || '').replace(/\\n+/g, ' | ')`)
    const TEXTS = `[...pages.at(-1).element.querySelectorAll('text')]`
    const find = (label, last) => `(() => { const all = ${TEXTS}.filter((e) => e.textContent === ${JSON.stringify(label)} && e.getBoundingClientRect().width > 0); const e = all.at(${last ? -1 : 0}); if (!e) return null; const b = e.getBoundingClientRect(); return [b.x + b.width / 2, b.y + b.height / 2] })()`
    const touch = (type, points) => send('Input.dispatchTouchEvent', { type, touchPoints: points.map(([x, y], i) => ({ x, y, id: i })) })
    const at = (where, last) => (Array.isArray(where) ? where : until(find(where, last), `文字“${where}”`))
    const tap = async (where, { hold = 30, last = false } = {}) => {
      const point = await at(where, last)
      await touch('touchStart', [point])
      await sleep(hold)
      await touch('touchEnd', [])
      await sleep(60)
    }
    const drag = async (from, to, { steps = 8, ms = 160 } = {}) => {
      const a = await at(from)
      await touch('touchStart', [a])
      for (let i = 1; i <= steps; i++) {
        await sleep(ms / steps)
        await touch('touchMove', [[a[0] + ((to[0] - a[0]) * i) / steps, a[1] + ((to[1] - a[1]) * i) / steps]])
      }
      await touch('touchEnd', [])
      await sleep(60)
    }
    const type = async (value) => {
      for (const char of value) await send('Input.dispatchKeyEvent', { type: 'char', text: char })
      await sleep(80)
    }
    const press = async (key, code) => {
      await send('Input.dispatchKeyEvent', { type: 'keyDown', key, code: key, windowsVirtualKeyCode: code, text: key === 'Enter' ? '\r' : undefined })
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key, code: key, windowsVirtualKeyCode: code })
      await sleep(80)
    }
    const shot = async (file) => {
      const { data } = await send('Page.captureScreenshot', { format: 'png' })
      await mkdir(path.dirname(file), { recursive: true })
      await writeFile(file, Buffer.from(data, 'base64'))
    }
    return { origin, send, evaluate, until, text, tap, drag, type, press, touch, shot, close, waitText: (label) => until(find(label), `文字“${label}”`), errors: () => evaluate('window.errors'), calls: () => evaluate('window.calls') }
  } catch (error) {
    await close()
    throw error
  }
}
