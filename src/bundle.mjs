// 应用代码和官方桥接打成小程序能 `require` 的模块。
//
// 小程序不能改全局对象，也没有 `eval` 和动态 `import()`：
// 两段代码各包成一个函数，全局名字由参数 `realm` 提供；
// `nsh package --target web` 拆出的 chunk 全部放进来，用到时才执行。

import { readFile } from 'node:fs/promises'
import path from 'node:path'
import * as esbuild from 'esbuild'

/** 从 `realm` 取的全局名字（`runtime/nsh/realm/index.js`）。 */
export const REALM_NAMES = [
  'console', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'requestAnimationFrame', 'cancelAnimationFrame', 'queueMicrotask', 'performance',
  'TextEncoder', 'TextDecoder', 'atob', 'btoa', 'URL', 'URLSearchParams', 'WeakRef', 'FinalizationRegistry', 'structuredClone',
  'DOMException', 'Event', 'EventTarget', 'AbortController', 'AbortSignal', 'Blob', 'File', 'Headers', 'Request', 'Response', 'fetch', 'WebSocket', 'crypto',
  'document', 'navigator', 'location', 'localStorage', 'window', 'self', 'process', 'Buffer', 'globalThis',
]

/**
 * 逻辑层能运行的语法：async 函数保留（引擎靠它识别异步 computed）。
 * 引擎不认识的正则写成字面量，整个文件都解析不了，改成运行时再构造：
 * iOS 16.4 以前没有后行断言；部分安卓没有 `\p{…}`（见 `unicode.mjs`），它只出现在带 `u`、`v` 的正则里
 * （esbuild 自己的 `regexp-unicode-property-escapes` 漏掉方括号里的）。
 */
const TARGET = { target: 'es2018', supported: { bigint: true, 'regexp-lookbehind-assertions': false, 'regexp-sticky-and-unicode-flags': false, 'regexp-set-notation': false } }

const wrap = (args, code, result) =>
  `// 由 nsh-platform-weapp 生成\nmodule.exports = function (${args}) {\nvar module = { exports: {} }, exports = module.exports;\nvar { ${REALM_NAMES.join(', ')} } = realm;\n${code}\nreturn ${result};\n};\n`

/** 官方 `bootstrap.js`：执行后把 `createDom` 等工厂交给 `__nsh_browser_bootstrap`。 */
export async function bundleBootstrap(file) {
  const { code } = await esbuild.transform(await readFile(file, 'utf8'), { ...TARGET, minify: true, legalComments: 'none' })
  return wrap('realm', `var scope;\nrealm.__nsh_browser_bootstrap = function (value) { scope = value; };\n${code}`, 'scope')
}

/** 模块门面：`facades/*.js` 只是从宿主取名字，换成读我们的模块表。 */
const facades = {
  name: 'nsh-facades',
  setup(build) {
    build.onLoad({ filter: /[\\/]facades[\\/][^\\/]+\.js$/ }, async ({ path: file }) => {
      const source = await readFile(file, 'utf8')
      const names = [...source.matchAll(/host\.get\(("(?:[^"\\]|\\.)*")\)\[("(?:[^"\\]|\\.)*")\]/g)]
      // `nsh/extensions` 不从宿主取，是普通的模块。
      if (!names.length && /^\s*import\b/.test(source)) return { contents: source, loader: 'js' }
      if (!names.length) throw new Error(`不认识的模块门面：${file}`)
      const lines = new Map(names.map(([, specifier, name]) => [name, `Object.defineProperty(exports, ${name}, { enumerable: true, get: function () { return __nsh_module(${specifier})[${name}]; } });`]))
      return { contents: `Object.defineProperty(exports, "__esModule", { value: true });\n${[...lines.values()].join('\n')}`, loader: 'js' }
    })
  },
}

/** @param site `nsh package --target web` 的输出目录；`manifest` 是页面里的 `#nsh-app` */
export async function bundleApp(site, manifest, { baseUrl, sourcemap }) {
  const chunks = Object.entries(manifest.chunks || {})
  const table = chunks.map(([id, file]) => `${JSON.stringify(id)}: () => import(${JSON.stringify('./' + file)})`).join(',\n')
  const entry = `var chunks = {\n${table}\n};
globalThis.__nsh_import = (id) => {
  const load = chunks[id.replace(/^\\.\\//, '')];
  return load ? load() : Promise.reject(new Error('没有代码块 ' + id));
};
export const ready = import(${JSON.stringify('./' + manifest.code)});`
  const result = await esbuild.build({
    ...TARGET,
    stdin: { contents: entry, resolveDir: site, sourcefile: 'nsh-app.js' },
    bundle: true,
    write: false,
    format: 'cjs',
    minify: true,
    sourcemap: sourcemap ? 'inline' : false,
    legalComments: 'none',
    define: { __nsh_import: 'globalThis.__nsh_import', 'import.meta.url': JSON.stringify(new URL('app.js', baseUrl).href) },
    plugins: [facades],
    logLevel: 'silent',
  }).catch((error) => {
    const text = (error.errors || []).map((e) => `${e.text}${e.location ? `（${path.basename(e.location.file)}:${e.location.line}）` : ''}`).join('\n') || error.message
    throw new Error(`应用代码不能转成小程序模块：\n${text}`)
  })
  return wrap('realm, __nsh_module', result.outputFiles[0].text, 'module.exports.ready')
}

/** 应用自己写的 CommonJS / ES 模块（`weapp.json` 的 `host`）。 */
export async function bundleHost(file) {
  const result = await esbuild.build({ ...TARGET, entryPoints: [file], bundle: true, write: false, format: 'cjs', legalComments: 'none', logLevel: 'silent' })
  return result.outputFiles[0].text
}
