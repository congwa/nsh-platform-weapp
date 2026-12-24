// 应用的 `nsh.json` 和 `weapp.json`。

import { existsSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'

/** `weapp.json` 的字段、默认值和检查。 */
const FIELDS = {
  appid: ['', (v) => typeof v === 'string' || '要是字符串'],
  /** default：微信的导航栏；custom：应用自己画，安全区和胶囊位置由环境给出。 */
  navigation: ['default', (v) => ['default', 'custom'].includes(v) || '只能是 default 或 custom'],
  /** adjust：微信把页面上推；resize：键盘高度交给应用（`keyboardFrame()`）。 */
  keyboard: ['adjust', (v) => ['adjust', 'resize'].includes(v) || '只能是 adjust 或 resize'],
  /** auto：主包放不下时引擎放进分包；main / split 强制。 */
  package: ['auto', (v) => ['auto', 'main', 'split'].includes(v) || '只能是 auto、main 或 split'],
  /** 用 `<web-view>` 页面打开 https 链接，域名要登记成业务域名。 */
  webView: [false, (v) => typeof v === 'boolean' || '要是 true 或 false'],
  darkMode: [true, (v) => typeof v === 'boolean' || '要是 true 或 false'],
  /** 跟随微信的字体大小设置。 */
  followFontSize: [true, (v) => typeof v === 'boolean' || '要是 true 或 false'],
  baseUrl: ['https://app.invalid/', (v) => URL.canParse(v) || '要是完整的网址'],
  /** 引擎数据：auto 按用到的组件，或列出 syntaxes、math、emoji。 */
  data: ['auto', (v) => v === 'auto' || (Array.isArray(v) && v.every((x) => ['syntaxes', 'math', 'emoji'].includes(x))) || '要是 "auto" 或 syntaxes、math、emoji 的列表'],
  /** 原生组件：`{ 名字: "./weapp/map/index" }`，不带扩展名。 */
  components: [{}, (v) => (v && typeof v === 'object' && !Array.isArray(v) && Object.entries(v).every(([name, x]) => /^[\w.:/-]+$/.test(name) && typeof x === 'string')) || '要是 { 名字: 路径 }，名字只用字母、数字和 _ . : / -'],
  /** `host.call(名字)` 调用的模块。 */
  host: [null, (v) => typeof v === 'string' || '要是模块路径'],
  /** 合并进 app.json 和 project.config.json。 */
  app: [{}, (v) => (v && typeof v === 'object') || '要是对象'],
  project: [{}, (v) => (v && typeof v === 'object') || '要是对象'],
}

const readJson = (file) => {
  try {
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch (error) {
    throw new Error(`${file} 不是正确的 JSON：${error.message}`)
  }
}

/** @param target 入口文件或应用目录 */
export function readApp(target) {
  const given = path.resolve(target)
  if (!existsSync(given)) throw new Error(`没有 ${given}`)
  let root = statSync(given).isDirectory() ? given : path.dirname(given)
  while (!existsSync(path.join(root, 'nsh.json'))) {
    const up = path.dirname(root)
    if (up === root) throw new Error(`${given} 和它的上级目录里都没有 nsh.json`)
    root = up
  }
  const nsh = readJson(path.join(root, 'nsh.json'))
  const file = path.join(root, 'weapp.json')
  const own = existsSync(file) ? readJson(file) : {}
  const weapp = {}
  for (const [name, [fallback]] of Object.entries(FIELDS)) weapp[name] = fallback
  for (const [name, value] of Object.entries(own)) {
    if (!(name in FIELDS)) throw new Error(`weapp.json 里不认识的字段 ${name}（有 ${Object.keys(FIELDS).join('、')}）`)
    const verdict = FIELDS[name][1](value)
    if (verdict !== true) throw new Error(`weapp.json 的 ${name} ${verdict}`)
    weapp[name] = value
  }
  const entry = statSync(given).isDirectory() ? path.resolve(given, given === root && nsh.entry ? nsh.entry : 'App.tsx') : given
  return { root, entry, name: nsh.name || path.basename(root), id: nsh.id || path.basename(root), version: nsh.version || '0.0.0', weapp }
}
