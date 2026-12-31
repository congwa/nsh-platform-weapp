// 静态检查：运行时能被旧系统解析，不用微信逻辑层没有的全局名字。
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import * as esbuild from 'esbuild'

const ROOT = path.join(import.meta.dirname, '..')
const files = (dir) => readdirSync(path.join(ROOT, dir), { recursive: true }).map((f) => path.join(dir, f))
const problems = []

// 逻辑层没有、或者各基础库不一致的名字：只能从 realm 取。
const ABSENT = ['window', 'document', 'navigator', 'localStorage', 'fetch', 'XMLHttpRequest', 'WebAssembly', 'structuredClone', 'queueMicrotask', 'requestAnimationFrame', 'process', 'Buffer', 'eval']
for (const file of files('runtime').filter((f) => f.endsWith('.js'))) {
  const code = readFileSync(path.join(ROOT, file), 'utf8')
  try {
    // 用 define 找出没有声明就使用的名字。
    const define = Object.fromEntries(ABSENT.map((name) => [name, `__absent_${name}`]))
    const out = esbuild.transformSync(code, { target: 'es2018', loader: 'js', define, legalComments: 'none' })
    // 运行时原样放进小程序，不转换：比 es2018 新的语法旧系统解析不了。
    // 两种目标的输出不同，就是有要转换的语法。
    const plain = (target) => esbuild.transformSync(code, { target, loader: 'js', legalComments: 'none' }).code
    if (plain('es2018') !== plain('esnext')) problems.push(`${file}：用了 es2018 以后的语法`)
    for (const [, name] of out.code.matchAll(/__absent_(\w+)/g)) if (!new RegExp(`typeof ${name}\\b`).test(code)) problems.push(`${file}：用了逻辑层没有的 ${name}`)
    for (const warning of out.warnings) problems.push(`${file}:${warning.location.line} ${warning.text}`)
  } catch (error) {
    problems.push(`${file}：${error.message}`)
  }
}
for (const file of [...files('runtime'), 'package.json', 'nsh.json'].filter((f) => f.endsWith('.json'))) {
  try {
    JSON.parse(readFileSync(path.join(ROOT, file), 'utf8'))
  } catch (error) {
    problems.push(`${file}：${error.message}`)
  }
}

if (problems.length) {
  console.error(problems.join('\n'))
  process.exit(1)
}
console.log('✓ 静态检查通过')
