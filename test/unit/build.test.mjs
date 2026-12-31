// 打包工具：命令行、配置、wasm 导出表、分包。
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { ignored, parse } from '../../src/cli.mjs'
import { readApp } from '../../src/config.mjs'
import { openCommand } from '../../src/devtools.mjs'
import { PACK_LIMIT, commit, placePacks, readRecord } from '../../src/project.mjs'
import { checkVersion } from '../../src/site.mjs'
import { propertiesIn, runsOf } from '../../src/unicode.mjs'
import { stripExports } from '../../src/wasm.mjs'

const { regexp } = createRequire(import.meta.url)('../../runtime/nsh/realm/regexp.js')

test('命令行', () => {
  const own = parse(['package', 'app', '--out=x', '--appid', 'wx1', '--offline'])
  assert.deepEqual([own.command, own.app, own.out, own.appid, own.flags], ['package', 'app', 'x', 'wx1', ['--offline']])
  assert.deepEqual(parse(['test', 'app', '--watch', 'x']).rest, ['--watch', 'x'])
  assert.throws(() => parse(['package', '--nope']), /没有选项 --nope/)
  assert.throws(() => parse(['package', '--out']), /需要一个值/)
})

test('监听源码：输出放在应用目录里也不会反复生成', () => {
  assert.deepEqual(['App.tsx', 'dist/app.json', 'distant.ts', '.nsh/x', 'node_modules/a/b.js'].map((f) => ignored(f, 'dist')), [false, true, false, true, true])
  assert.equal(ignored('App.tsx', '../out'), false)
})

test('配置：默认值、从子目录找到应用、写错的字段', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'nsh-weapp-config-'))
  try {
    assert.throws(() => readApp(path.join(dir, 'none')), /没有/)
    await writeFile(path.join(dir, 'nsh.json'), '{"name":"甲","id":"a.b"}')
    await writeFile(path.join(dir, 'App.tsx'), '')
    const app = readApp(path.join(dir, 'App.tsx'))
    assert.deepEqual([app.root, app.name, app.id, app.weapp.package, app.weapp.navigation], [dir, '甲', 'a.b', 'auto', 'default'])
    const weapp = (value) => writeFile(path.join(dir, 'weapp.json'), JSON.stringify(value))
    await weapp({ navigtion: 'custom' })
    assert.throws(() => readApp(dir), /不认识的字段 navigtion/)
    await weapp({ keyboard: 'push' })
    assert.throws(() => readApp(dir), /keyboard 只能是/)
    for (const components of [{ map: 1 }, { "a'b": 'weapp/a' }]) {
      await weapp({ components })
      assert.throws(() => readApp(dir), /components/)
    }
  } finally {
    await rm(dir, { recursive: true })
  }
})

test('wasm：去掉 Global 和 Table 的导出，函数和内存照常工作', async () => {
  // (module (memory (export "m") 1) (table (export "t") 1 funcref) (global (export "g") i32 (i32.const 7)) (func (export "f") (result i32) i32.const 42))
  const wasm = Buffer.from('0061736d010000000105016000017f030201000404017000010503010001060601' + '7f0041070b071104016d0200017401000167030001660000' + '0a06010400412a0b', 'hex')
  assert.deepEqual(WebAssembly.Module.exports(new WebAssembly.Module(wasm)).map((e) => e.kind), ['memory', 'table', 'global', 'function'])
  const { wasm: out, removed } = stripExports(wasm)
  assert.deepEqual(removed, ['t', 'g'])
  const { instance } = await WebAssembly.instantiate(out)
  assert.deepEqual(Object.keys(instance.exports), ['m', 'f'])
  assert.equal(instance.exports.f(), 42)
  assert.equal(stripExports(out).removed.length, 0)
})

test('分包：放得下就只有主包，否则先移数据，再移引擎', () => {
  const at = (base, engine, data) => placePacks('auto', { base: base * PACK_LIMIT, engine: engine * PACK_LIMIT, data: data * PACK_LIMIT })
  assert.deepEqual(at(0.1, 0.6, 0.2), { engine: false, data: false })
  assert.deepEqual(at(0.1, 0.8, 0.2), { engine: false, data: true })
  assert.deepEqual(at(0.2, 0.9, 0), { engine: true, data: false })
  assert.deepEqual(at(0.2, 0.9, 0.9), { engine: true, data: true })
  assert.deepEqual(placePacks('main', { base: 9, engine: 9, data: 9 }, 1), { engine: false, data: false })
  assert.deepEqual(placePacks('split', { base: 1, engine: 1, data: 0 }), { engine: true, data: false })
})

test('生成被打断后，下次仍认得这个目录，用户的文件不动', async () => {
  const work = await mkdtemp(path.join(os.tmpdir(), 'nsh-weapp-commit-'))
  const out = path.join(work, 'out')
  try {
    // b 的位置被一个目录占着，写到一半失败。
    await mkdir(path.join(out, 'b'), { recursive: true })
    const files = new Map([['a', Buffer.from('1')], ['b', Buffer.from('2')]])
    await assert.rejects(commit(out, files, { files: [] }))
    const record = await readRecord(out)
    assert.deepEqual(record.files, ['a', 'b'])
    await rm(path.join(out, 'b'), { recursive: true })
    await writeFile(path.join(out, 'mine'), '我的')
    await commit(out, files, record)
    // 这次没有 b：删掉它，留下用户的。
    await commit(out, new Map([['a', Buffer.from('3')]]), await readRecord(out))
    assert.deepEqual([await readFile(path.join(out, 'a'), 'utf8'), await readFile(path.join(out, 'mine'), 'utf8')], ['3', '我的'])
    await assert.rejects(readFile(path.join(out, 'b')))
    await writeFile(path.join(out, '.nsh-weapp.json'), '{')
    await assert.rejects(readRecord(out), /损坏/)
  } finally {
    await rm(work, { recursive: true, force: true })
  }
})

test('Windows 上打开开发者工具：带空格的路径加引号', () => {
  const [command, args, options] = openCommand('C:\\Program Files (x86)\\cli.bat', 'D:\\my app', 'win32')
  assert.deepEqual([command, args[2], options.shell], ['"C:\\Program Files (x86)\\cli.bat"', '"D:\\my app"', true])
  assert.deepEqual(openCommand('/a b/cli', '/c d', 'darwin').slice(0, 2), ['/a b/cli', ['open', '--project', '/c d']])
})

test('正则：不认识 `\\p{…}` 的引擎用码位表，结果相同', () => {
  const names = propertiesIn('\\p{L} \\P{Nd} \\p{Script=Han} \\p{P} \\p{Nope}')
  assert.deepEqual(names, ['L', 'Nd', 'P', 'Script=Han'])
  class Old extends RegExp {
    constructor(source, flags) {
      if (/\\p\{/i.test(source)) throw new SyntaxError('Invalid property name')
      super(source, flags)
    }
  }
  const Made = regexp(names, runsOf(names), Old)
  assert.equal(regexp(names, ''), RegExp)
  for (const pattern of ['[\\p{L}_]', '\\P{Nd}', '[^\\P{L}a]', '[\\P{L}\\p{Nd}]', '\\p{Script=Han}', '\\\\p|\\p{P}']) {
    const [mine, real] = [new Made(pattern, 'iu'), new RegExp(pattern, 'iu')]
    for (let c = 0; c < 0x20000; c++) if (mine.test(String.fromCodePoint(c)) !== real.test(String.fromCodePoint(c))) assert.fail(`${pattern} U+${c.toString(16)}`)
  }
  // 有 `lastIndex` 的不共用；不带 `u` 的原样交给引擎。
  assert.notEqual(new Made('\\p{L}', 'gu'), new Made('\\p{L}', 'gu'))
  assert.deepEqual([Made(/a/g).flags, new Made(/a/g, 'i').flags, new Made('a|b').source], ['g', 'i', 'a|b'])
})

test('nsh 的版本：太旧时报错，没有验证过的新版本提醒', () => {
  assert.throws(() => checkVersion('nsh 0.11.1 (9b9260c)\n'), /需要 nsh 0\.12\.0，现在是 0\.11\.1/)
  assert.equal(checkVersion('nsh 0.12.0 (7b4d3a7)\n'), null)
  assert.match(checkVersion('nsh 0.12.1 (abc)'), /没有在 nsh 0\.12\.1 上验证过，这个版本对应 nsh 0\.12\.0/)
  assert.match(checkVersion('nsh 0.13.0 (abc)'), /没有在 nsh 0\.13\.0 上验证过/)
  assert.match(checkVersion('nsh 1.0.0'), /没有在 nsh 1\.0\.0/)
  assert.equal(checkVersion('自己编译的'), null)
})
