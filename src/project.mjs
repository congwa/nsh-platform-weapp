// 生成微信开发者工具能打开的工程。

import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { brotliCompress, constants } from 'node:zlib'
import { bundleApp, bundleBootstrap, bundleHost } from './bundle.mjs'
import { propertiesIn, regexpModule } from './unicode.mjs'
import { buildSite } from './site.mjs'
import { inspect, stripExports } from './wasm.mjs'
import { nativeWxml, nodeWxml } from './wxml.mjs'

const RUNTIME = fileURLToPath(new URL('../runtime', import.meta.url))
const RECORD = '.nsh-weapp.json'
const MB = 1024 * 1024
/** 微信的限制：单个包 2 MB，全部 30 MB。 */
export const PACK_LIMIT = 2 * MB
const TOTAL_LIMIT = 30 * MB
const TOURIST = 'touristappid'

/** 微信上传时会打包的素材类型；其余的压成 `.br`，运行时用 `readCompressedFile` 读。 */
const PACKED = /\.(png|jpe?g|gif|svg|json|cer|mp3|aac|m4a|mp4|wav|ogg|silk|wasm|br|cert)$/i
/** 用到这些组件才需要代码高亮的语法数据。 */
const HIGHLIGHTS = /Code|Markdown|Editor|Highlight|Diff/

const json = (value) => JSON.stringify(value, null, 2) + '\n'
const compress = promisify(brotliCompress)
const brotli = (bytes, quality) =>
  compress(bytes, { params: { [constants.BROTLI_PARAM_QUALITY]: quality, [constants.BROTLI_PARAM_LGWIN]: 24, [constants.BROTLI_PARAM_SIZE_HINT]: bytes.length } })

async function walk(dir, prefix = '') {
  const out = []
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue
    const name = prefix + entry.name
    if (entry.isDirectory()) out.push(...(await walk(path.join(dir, entry.name), name + '/')))
    else out.push(name)
  }
  return out
}

const merge = (base, extra) => {
  const out = { ...base }
  for (const [key, value] of Object.entries(extra)) {
    const both = value && typeof value === 'object' && !Array.isArray(value) && out[key] && typeof out[key] === 'object' && !Array.isArray(out[key])
    out[key] = both ? merge(out[key], value) : value
  }
  return out
}

/** 定分包时还没写出来的配置和工程文件，往大里估：配置里主要是素材表和模块表。 */
export const reserve = (assets, facts, nativeExports) => Buffer.byteLength(JSON.stringify([assets, facts, nativeExports])) + 16 * 1024

/** 引擎和数据放主包还是分包。 */
export function placePacks(mode, sizes, limit = PACK_LIMIT) {
  if (mode === 'main') return { engine: false, data: false }
  if (mode === 'split') return { engine: true, data: sizes.data > 0 }
  if (sizes.base + sizes.engine + sizes.data <= limit) return { engine: false, data: false }
  if (sizes.data && sizes.base + sizes.engine <= limit) return { engine: false, data: true }
  return { engine: true, data: sizes.data > 0 && sizes.base + sizes.data > limit }
}

function loadScript({ host, packs }) {
  const waits = packs.engine ? `require.async('../packs/engine/index.js')` : 'Promise.resolve()'
  return `// 由 nsh-platform-weapp 生成：引擎、桥接和应用代码从哪里来。
module.exports = () => ${waits}.then(() => ({
  config: require('./config.js'),
  load: {
    bootstrap: (realm) => require('./bootstrap.js')(realm),
    app: (realm, modules) => require('./bundle.js')(realm, modules),
  },
  host: ${host ? `require('./host.js')` : 'null'},
  loadData: ${packs.data ? `() => require.async('../packs/data/index.js')` : 'null'},
}))
`
}

function appJson(app, packs) {
  const { weapp, name } = app
  const roots = ['engine', 'data'].filter((x) => packs[x])
  const window = weapp.darkMode
    ? { navigationBarBackgroundColor: '@navBackground', navigationBarTextStyle: '@navText', backgroundColor: '@background', backgroundTextStyle: '@backgroundText' }
    : { navigationBarBackgroundColor: '#ffffff', navigationBarTextStyle: 'black', backgroundColor: '#ffffff' }
  const base = {
    pages: ['pages/index/index', ...(weapp.webView ? ['pages/web/index'] : [])],
    window: { navigationBarTitleText: name, ...window, ...(weapp.navigation === 'custom' ? { navigationStyle: 'custom' } : {}), pageOrientation: 'auto' },
    ...(weapp.darkMode ? { darkmode: true, themeLocation: 'theme.json' } : {}),
    ...(roots.length
      ? {
          subPackages: roots.map((x) => ({ root: `packs/${x}/`, name: `nsh-${x}`, pages: ['blank'] })),
          preloadRule: { 'pages/index/index': { network: 'all', packages: roots.map((x) => `nsh-${x}`) } },
        }
      : {}),
    style: 'v2',
    sitemapLocation: 'sitemap.json',
  }
  return merge(base, weapp.app)
}

const THEME = {
  light: { navBackground: '#ffffff', navText: 'black', background: '#ffffff', backgroundText: 'dark' },
  dark: { navBackground: '#111111', navText: 'white', background: '#111111', backgroundText: 'light' },
}

/** 应用登记的小程序组件：都放在应用的 `weapp/` 目录里，整个目录原样放进工程。 */
async function nativeFiles(app, add) {
  const names = Object.keys(app.weapp.components)
  const usingComponents = {}
  for (const [i, name] of names.entries()) {
    const at = path.posix.normalize(app.weapp.components[name])
    if (!at.startsWith('weapp/')) throw new Error(`weapp.json 的 components.${name} 要在应用的 weapp/ 目录里`)
    for (const type of ['js', 'json', 'wxml']) if (!existsSync(path.join(app.root, `${at}.${type}`))) throw new Error(`没有组件文件 ${at}.${type}`)
    usingComponents[`c${i}`] = `/${at}`
  }
  if (names.length) for (const file of await walk(path.join(app.root, 'weapp'))) add(`weapp/${file}`, await readFile(path.join(app.root, 'weapp', file)))
  add('components/nsh-native/index.json', json({ component: true, usingComponents }))
  add('components/nsh-native/index.wxml', nativeWxml(names))
  return names
}

/**
 * 写出工程。
 * @param options `{ out, appid, development, flags, log }`
 */
export async function writeProject(app, { out, appid, development = false, flags = [], log = () => {} }) {
  const previous = await readRecord(out)
  const work = await mkdtemp(path.join(os.tmpdir(), 'nsh-weapp-build-'))
  try {
    const site = await buildSite(app, flags, work, path.resolve(out), log)
    const { manifest } = site
    const { weapp } = app
    const files = new Map()
    const add = (name, content) => files.set(name, Buffer.isBuffer(content) ? content : Buffer.from(content))

    // 引擎 ----------------------------------------------------------------
    const { wasm, removed } = stripExports(await readFile(path.join(site.dir, manifest.wasm)))
    const facts = inspect(wasm)
    if (facts.wide.length) throw new Error(`引擎有 i64 的导入函数，iOS 上不能用：${facts.wide.join('、')}`)
    const quality = development ? 5 : 11
    const base = Object.entries(manifest.data || {})
    const used = Object.values(manifest.nativeExports || {}).flat()
    const wanted = (name) => {
      if (weapp.data !== 'auto') return weapp.data.includes(name)
      if (name === 'syntaxes') return used.some((x) => HIGHLIGHTS.test(x)) || !!manifest.rust
      if (name === 'math') return !site.dropped.includes('nsh_feature_math') && used.some((x) => HIGHLIGHTS.test(x))
      return true
    }
    const [engine, ...data] = await Promise.all([
      cached(wasm, quality),
      ...base.filter(([name]) => wanted(name)).map(async ([name, file]) => [name, await cached(await readFile(path.join(site.dir, file)), quality)]),
    ])
    if (engine.length > PACK_LIMIT) {
      const text = `引擎压缩后 ${size(engine.length)}，超过微信单包 2 MB 的上限：少用几个组件（富文本编辑器最大）`
      // 模拟器不受限制，开发时能继续用。
      if (!development) throw new Error(text)
      log(`警告：${text}。只能在模拟器里运行`)
    }

    // 应用代码 --------------------------------------------------------------
    const [bootstrap, bundle, host] = await Promise.all([
      findBootstrap(site.dir).then(bundleBootstrap),
      manifest.rust ? 'module.exports = null\n' : bundleApp(site.dir, manifest, { baseUrl: weapp.baseUrl, sourcemap: development }),
      weapp.host ? bundleHost(path.resolve(app.root, weapp.host)) : null,
    ])
    const properties = propertiesIn([bootstrap, bundle, host].join('\n'))
    if (properties.length) add('nsh/regexp.js', regexpModule(properties))
    const script = (name, code) => add(name, (properties.length && /\bRegExp\b/.test(code) ? `var RegExp = require('./regexp.js')\n` : '') + code)
    script('nsh/bootstrap.js', bootstrap)
    script('nsh/bundle.js', bundle)
    if (host) script('nsh/host.js', host)

    // 素材 ------------------------------------------------------------------
    const assets = {}
    await Promise.all(
      Object.entries(manifest.assets || {}).map(async ([name, file]) => {
        const bytes = await readFile(path.join(site.dir, file))
        // 文件名换成内容的摘要：微信对路径里的中文和特殊字符支持不一致。
        const plain = PACKED.test(name)
        const at = `assets/${createHash('sha256').update(name).update(bytes).digest('hex').slice(0, 16)}${path.extname(name).toLowerCase()}${plain ? '' : '.br'}`
        add(at, plain ? bytes : await brotli(bytes, quality))
        assets[name] = plain ? { path: `/${at}` } : { path: `/${at}`, br: true }
      }),
    )

    // 运行时 ----------------------------------------------------------------
    for (const file of await walk(RUNTIME)) {
      if (file === 'package.json' || (!weapp.webView && file.startsWith('pages/web/'))) continue
      add(file, await readFile(path.join(RUNTIME, file)))
    }
    add('components/nsh-node/index.wxml', nodeWxml())
    const components = await nativeFiles(app, add)

    // 分包 ------------------------------------------------------------------
    const total = (list) => [...list].reduce((sum, [, bytes]) => sum + bytes.length, 0)
    const rest = reserve(assets, facts, manifest.nativeExports)
    const packs = placePacks(weapp.package, { base: total(files) + rest, engine: engine.length, data: total(data) })
    const place = (kind) => (packs[kind] ? `packs/${kind}` : 'nsh')
    add(`${place('engine')}/engine.wasm.br`, engine)
    const dataPaths = {}
    for (const [name, bytes] of data) {
      add(`${place('data')}/${name}.br`, bytes)
      dataPaths[name] = `/${place('data')}/${name}.br`
    }
    for (const kind of ['engine', 'data']) {
      if (!packs[kind]) continue
      add(`packs/${kind}/index.js`, '// 由 nsh-platform-weapp 生成：只用来触发分包下载。\nmodule.exports = true\n')
      add(`packs/${kind}/blank.js`, 'Page({})\n')
      add(`packs/${kind}/blank.wxml`, '<view />\n')
      add(`packs/${kind}/blank.json`, '{}\n')
    }
    const config = {
      id: app.id,
      name: app.name,
      version: app.version,
      wasm: `/${place('engine')}/engine.wasm.br`,
      rust: !!manifest.rust,
      gates: facts.gates,
      stubs: facts.imports.filter(([, , kind]) => kind === 'function').map(([module, name]) => [module, name]),
      nativeExports: manifest.nativeExports || {},
      capabilities: manifest.capabilities || null,
      assets,
      data: dataPaths,
      components,
      baseUrl: weapp.baseUrl,
      navigation: weapp.navigation,
      keyboard: weapp.keyboard,
      webView: weapp.webView,
      followFontSize: weapp.followFontSize,
      development,
    }
    add('nsh/config.js', `// 由 nsh-platform-weapp 生成\nmodule.exports = ${JSON.stringify(config, null, development ? 2 : 0)}\n`)
    add('nsh/load.js', loadScript({ host, packs }))

    // 工程文件 ---------------------------------------------------------------
    const manifestJson = appJson(app, packs)
    add('app.json', json(manifestJson))
    if (weapp.darkMode) add('theme.json', json(THEME))
    add('sitemap.json', json({ rules: [{ action: 'allow', page: '*' }] }))
    const kept = await readFile(path.join(out, 'project.config.json'), 'utf8').then((text) => JSON.parse(text).appid, () => null)
    const id = appid || weapp.appid || (kept !== TOURIST && kept) || TOURIST
    add(
      'project.config.json',
      json(
        merge(
          {
            description: `${app.name}（${app.id}），由 nsh-platform-weapp 生成`,
            appid: id,
            projectname: app.name,
            compileType: 'miniprogram',
            libVersion: 'latest',
            // 代码已经是能直接运行的语法；再转一遍会把 async 函数改掉。
            setting: { es6: false, enhance: false, postcss: false, minified: false, minifyWXML: true, urlCheck: !development, ignoreUploadUnusedFiles: false },
            packOptions: { ignore: [{ type: 'file', value: RECORD }], include: [] },
          },
          weapp.project,
        ),
      ),
    )

    await commit(out, files, previous)
    const sum = (test) => total([...files].filter(([name]) => test(name)))
    const report = { engine: engine.length, app: files.get('nsh/bundle.js').length, main: sum((n) => !n.startsWith('packs/')), packs: {}, total: total(files), appid: id, dropped: site.dropped, removed }
    for (const kind of ['engine', 'data']) if (packs[kind]) report.packs[kind] = sum((n) => n.startsWith(`packs/${kind}/`))
    log(`引擎 ${size(report.engine)}（brotli），应用代码 ${size(report.app)}，主包 ${size(report.main)}${Object.entries(report.packs).map(([k, v]) => `，分包 ${k} ${size(v)}`).join('')}`)
    if (report.main > PACK_LIMIT) log(`警告：主包超过 2 MB，不能上传。把大的素材放到网络上`)
    if (report.packs.data > PACK_LIMIT) log('警告：数据分包超过 2 MB，不能上传')
    if (report.total > TOTAL_LIMIT) log('警告：总大小超过 30 MB，不能上传')
    if (site.dropped.includes('nsh_feature_math')) log('注意：公式排版在单独的 wasm 里，小程序不能加载，公式不显示')
    return report
  } finally {
    await rm(work, { recursive: true, force: true })
  }
}

export const size = (bytes) => (bytes >= MB / 10 ? `${(bytes / MB).toFixed(2)} MB` : `${(bytes / 1024).toFixed(1)} KB`)

async function findBootstrap(dir) {
  const name = (await readdir(dir)).find((x) => /^browser\.[0-9a-f]+$/.test(x))
  const file = name && path.join(dir, name, 'bootstrap.js')
  if (!file || !existsSync(file)) throw new Error('nsh 的 web 输出里没有 bootstrap.js：这个版本的 nsh 不兼容')
  return file
}

/** 压缩引擎要十几秒，同样的内容用上次的结果。 */
async function cached(bytes, quality) {
  const dir = path.join(process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache'), 'nsh-platform-weapp')
  const file = path.join(dir, `${createHash('sha256').update(bytes).digest('hex')}.${quality}.br`)
  const known = await readFile(file).catch(() => null)
  if (known) return known
  const result = await brotli(bytes, quality)
  await mkdir(dir, { recursive: true })
  await writeFile(file, result)
  return result
}

export async function readRecord(out) {
  const text = await readFile(path.join(out, RECORD), 'utf8').catch(() => null)
  if (text) {
    try {
      return JSON.parse(text)
    } catch (error) {
      throw new Error(`${path.join(out, RECORD)} 损坏了：删掉 ${out} 再生成`)
    }
  }
  if (existsSync(out) && (await readdir(out)).some((name) => name !== '.DS_Store')) {
    throw new Error(`${out} 不是空目录，也不是以前生成的工程：换一个 --out`)
  }
  return { files: [] }
}

/** 只写变了的文件，删掉上次有、这次没有的；用户自己加的文件不动。 */
export async function commit(out, files, previous) {
  // 先记下要写的文件：中途被打断，下次仍认得这个目录。
  await mkdir(out, { recursive: true })
  await writeFile(path.join(out, RECORD), json({ files: [...new Set([...previous.files, ...files.keys()])].sort() }))
  await Promise.all(previous.files.filter((name) => !files.has(name)).map((name) => rm(path.join(out, name), { force: true })))
  await Promise.all(
    [...files].map(async ([name, bytes]) => {
      const file = path.join(out, name)
      const old = await readFile(file).catch(() => null)
      if (old && old.equals(bytes)) return
      await mkdir(path.dirname(file), { recursive: true })
      await writeFile(file, bytes)
    }),
  )
  await writeFile(path.join(out, RECORD), json({ files: [...files.keys()].sort() }))
}
