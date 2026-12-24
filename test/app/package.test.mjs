// 从命令行打包：工程完整、放得进微信的限制、不动别人的目录。
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { after, before, test } from 'node:test'
import { promisify } from 'node:util'
import { brotliDecompressSync } from 'node:zlib'

import { reserve } from '../../src/project.mjs'

const BIN = path.join(import.meta.dirname, '../../bin/nsh-platform-weapp.mjs')
const app = (name) => path.join(import.meta.dirname, '../apps', name)
const run = (...args) => promisify(execFile)(process.execPath, [BIN, ...args])
let work
before(async () => (work = await mkdtemp(path.join(os.tmpdir(), 'nsh-weapp-package-'))))
after(() => rm(work, { recursive: true, force: true }))

const LIMIT = 2 * 1024 * 1024
async function sizes(dir) {
  const out = { main: 0 }
  const { subPackages = [] } = JSON.parse(await readFile(path.join(dir, 'app.json'), 'utf8'))
  for (const entry of await readdir(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue
    const file = path.join(entry.parentPath, entry.name)
    const name = path.relative(dir, file)
    const pack = subPackages.find((p) => name.startsWith(p.root))
    out[pack ? pack.root : 'main'] = (out[pack ? pack.root : 'main'] || 0) + (await stat(file)).size
  }
  return out
}

test('tasks：主包放得下引擎', { timeout: 60000 }, async () => {
  const out = path.join(work, 'tasks')
  await run('package', app('tasks'), '--out', out, '--appid', 'wx0123456789abcdef')
  const size = await sizes(out)
  assert.deepEqual(Object.keys(size), ['main'])
  assert.ok(size.main < LIMIT, `主包 ${size.main}`)
  assert.equal(JSON.parse(await readFile(path.join(out, 'project.config.json'), 'utf8')).appid, 'wx0123456789abcdef')
  const manifest = JSON.parse(await readFile(path.join(out, 'app.json'), 'utf8'))
  for (const page of manifest.pages) for (const ext of ['js', 'json', 'wxml', 'wxss']) assert.ok(existsSync(path.join(out, `${page}.${ext}`)), `${page}.${ext}`)
  // 定分包时的估计不能小于实际，否则主包会超过限制。
  const config = createRequire(import.meta.url)(path.join(out, 'nsh/config.js'))
  const rest = await Promise.all(['nsh/config.js', 'nsh/load.js', 'app.json', 'theme.json', 'sitemap.json', 'project.config.json', '.nsh-weapp.json'].map(async (f) => (await stat(path.join(out, f))).size))
  assert.ok(rest.reduce((a, b) => a + b) <= reserve(config.assets, { gates: config.gates, imports: config.stubs }, config.nativeExports), `实际 ${rest}`)
  const wasm = new WebAssembly.Module(brotliDecompressSync(await readFile(path.join(out, 'nsh/engine.wasm.br'))))
  assert.deepEqual([...new Set(WebAssembly.Module.exports(wasm).map((e) => e.kind))].sort(), ['function', 'memory'])
})

test('kit：引擎进分包，每个包都不超过 2 MB；再次打包会更新', { timeout: 60000 }, async () => {
  const out = path.join(work, 'kit')
  await run('package', app('kit'), '--out', out)
  const size = await sizes(out)
  assert.ok(size['packs/engine/'] > 1e6)
  for (const [name, bytes] of Object.entries(size)) assert.ok(bytes < LIMIT, `${name} ${bytes}`)
  await writeFile(path.join(out, 'project.private.config.json'), '{}')
  await run('package', app('kit'), '--out', out)
  assert.ok(existsSync(path.join(out, 'project.private.config.json')), '开发者工具写的文件保留')
})

test('输出目录里有别的文件时拒绝', async () => {
  const out = path.join(work, 'mine')
  await mkdir(out)
  await writeFile(path.join(out, 'note.txt'), '我的')
  await assert.rejects(run('package', app('tasks'), '--out', out), (error) => error.code !== 0 && /错误/.test(error.stderr))
  assert.deepEqual(await readdir(out), ['note.txt'])
})
