// 部分安卓微信不认识正则里的 `\p{…}`，官方桥接一启动就用到它。
import assert from 'node:assert/strict'
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { after, before, test } from 'node:test'
import { readApp } from '../../src/config.mjs'
import { writeProject } from '../../src/project.mjs'
import { chrome, open } from '../harness/run.mjs'

const app = path.join(import.meta.dirname, '../apps/tasks')
let project = ''
before(async () => {
  project = await mkdtemp(path.join(os.tmpdir(), 'weapp-regexp-'))
  await writeProject(readApp(app), { out: project })
}, { timeout: 60000 })
after(() => rm(project, { recursive: true, force: true }))

test('包里没有写成字面量的 `\\p{…}`', async () => {
  const files = (await readdir(project, { recursive: true })).filter((f) => f.endsWith('.js'))
  assert.ok(files.includes(path.join('nsh', 'regexp.js')))
  for (const file of files) {
    // 字符串里的反斜杠是成对的，字面量里是单个。注释里的不算。
    const code = (await readFile(path.join(project, file), 'utf8')).replace(/^\s*\/\/.*$/gm, '')
    assert.equal(/(?:^|[^\\])(?:\\\\)*\\[pP]\{.{0,40}/.exec(code)?.[0], undefined, file)
  }
})

test('引擎不认识 `\\p{…}`：打得开', { skip: chrome ? false : '没有 Chrome' }, async () => {
  const p = await open(app, { project, oldRegExp: true })
  try {
    await p.until(`pages.length && pages.at(-1).element.innerText.length > 10`)
    assert.equal(await p.evaluate(`(() => { try { new (/x/.constructor)('\\\\p{L}', 'u') } catch (e) { return e.message } })()`), 'Invalid property name')
    assert.deepEqual(await p.evaluate('window.errors || []'), [])
  } finally {
    await p.close()
  }
})
