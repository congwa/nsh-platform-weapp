// 调用官方 CLI 打出 web 站点，再从里面取 wasm、桥接、应用代码和素材。

import { spawn } from 'node:child_process'
import { constants, existsSync } from 'node:fs'
import { cp, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

export function runNsh(args, options = {}) {
  const nsh = process.env.NSH || 'nsh'
  return new Promise((resolve, reject) => {
    const child = spawn(nsh, args, { stdio: options.quiet ? ['ignore', 'pipe', 'pipe'] : 'inherit', cwd: options.cwd })
    let output = ''
    if (options.quiet) for (const stream of [child.stdout, child.stderr]) stream.on('data', (data) => (output += data))
    child.on('error', (error) => reject(error.code === 'ENOENT' ? new Error(`没有找到 nsh 命令（${nsh}）：先安装 nsh，或用环境变量 NSH 指出它的位置`) : error))
    child.on('exit', (code) => (code === 0 ? resolve(output) : reject(Object.assign(new Error(`nsh ${args[0]} 失败（退出码 ${code}）\n${output}`), { code }))))
  })
}

/** 桥接和引擎的约定连补丁版本都可能变（0.11.1 就是），对不上时应用要到运行才报错，所以打包前先看版本。 */
const SUPPORTED = [0, 12, 0]

/** @param output `nsh --version` 的输出。太旧时报错；比验证过的新时返回提醒。 */
export function checkVersion(output) {
  const m = /\bnsh ((\d+)\.(\d+)\.(\d+)\S*)/.exec(output)
  if (!m) return null
  const version = m[1]
  const [major, minor, patch] = m.slice(2).map(Number)
  const newer = major - SUPPORTED[0] || minor - SUPPORTED[1] || patch - SUPPORTED[2]
  if (newer < 0) throw new Error(`需要 nsh ${SUPPORTED.join('.')}，现在是 ${version}：升级 nsh，或改用对应的 nsh-platform-weapp ${major}.${minor}`)
  return newer > 0 ? `没有在 nsh ${version} 上验证过，这个版本对应 nsh ${SUPPORTED.join('.')}：应用可能打不开` : null
}

async function build(entry, out, flags) {
  await runNsh(['package', entry, '--target', 'web', '--out', out, ...flags], { quiet: true })
  for (const name of await readdir(out)) {
    const index = path.join(out, name, 'index.html')
    if (!existsSync(index)) continue
    const m = /<script[^>]*id="nsh-app"[^>]*>([\s\S]*?)<\/script>/.exec(await readFile(index, 'utf8'))
    if (!m) throw new Error('nsh 的 web 输出里没有 #nsh-app：这个版本的 nsh 不兼容')
    return { dir: path.join(out, name), manifest: JSON.parse(m[1]) }
  }
  throw new Error('nsh package --target web 没有输出站点')
}

/** 只由懒加载代码用到的模块名，要从入口静态引用，引擎才会放进主模块。 */
function keepEntry(manifest, entry) {
  const lines = []
  const kept = []
  Object.entries(manifest.nativeExports || {}).forEach(([specifier, names], m) => {
    if (specifier.startsWith('nsh:')) return
    names.forEach((name, i) => {
      const local = `k${m}_${i}`
      lines.push(name === 'default' ? `import ${local} from ${JSON.stringify(specifier)};` : `import { ${JSON.stringify(name)} as ${local} } from ${JSON.stringify(specifier)};`)
      kept.push(local)
    })
  })
  return `// 由 nsh-platform-weapp 生成\n// @ts-nocheck\n${lines.join('\n')}\n(globalThis as any).__nsh_keep = [${kept.join(', ')}];\nimport ${JSON.stringify(`./${entry}`)};\n`
}

/**
 * 应用目录的替身。应用自己的文件要复制（nsh 按真实路径检查素材在不在应用目录里，APFS 上是写时复制）；
 * 应用会引用 `../别的目录`，往上几级的兄弟目录和 node_modules 用链接。
 */
async function mirror(root, base, out) {
  const chain = [root]
  while (chain.length < 5 && !existsSync(path.join(chain[0], '.git')) && path.dirname(chain[0]) !== chain[0]) chain.unshift(path.dirname(chain[0]))
  let at = base
  for (const [i, dir] of chain.entries()) {
    const inner = chain[i + 1] && path.basename(chain[i + 1])
    for (const name of await readdir(dir).catch(() => [])) {
      if (name === inner || name === '.nsh' || name === '.git') continue
      const [from, to] = [path.join(dir, name), path.join(at, name)]
      if (inner || name === 'node_modules' || name === 'target') await symlink(from, to)
      // 输出可能就在应用目录里，不用带上。
      else if (from !== out) await cp(from, to, { recursive: true, mode: constants.COPYFILE_FICLONE, filter: (file) => file !== out })
    }
    if (!inner) return at
    at = path.join(at, inner)
    await mkdir(at)
  }
  return at
}

/**
 * @param app `readApp` 的结果
 * @param out 工程输出到哪里
 * @returns `{ dir, manifest, dropped }`；`dropped` 是没有放进来的可选功能
 */
export async function buildSite(app, flags, work, out, log = () => {}) {
  const warning = checkVersion(await runNsh(['--version'], { quiet: true }))
  if (warning) log(`警告：${warning}`)
  let site = await build(app.entry, path.join(work, 'site'), flags)
  if (site.manifest.rust && site.manifest.glue) throw new Error('这个 Rust 应用依赖 wasm-bindgen 的浏览器接口，小程序里没有')
  if (Object.keys(site.manifest.sides || {}).length) {
    // 懒加载会把引擎拆成多个 wasm，靠导出的 Global 链接，iOS 上装不起来。
    // 在应用旁边的临时目录里加一个静态引用全部模块的入口，得到不拆的引擎。
    const base = await mkdtemp(path.join(os.tmpdir(), 'nsh-weapp-'))
    try {
      const shadow = await mirror(app.root, base, out)
      const entry = path.join(shadow, 'nsh-weapp-entry.tsx')
      await writeFile(entry, keepEntry(site.manifest, path.relative(app.root, app.entry).split(path.sep).join('/')))
      site = await build(entry, path.join(work, 'whole'), flags)
    } finally {
      await rm(base, { recursive: true, force: true })
    }
  }
  const left = Object.keys(site.manifest.sides || {}).filter((name) => /^nsh_(part|std|ui_set)_/.test(name))
  if (left.length) throw new Error(`引擎仍然拆成了多个模块：${left.join('、')}`)
  return { ...site, dropped: Object.keys(site.manifest.sides || {}).filter((name) => name.startsWith('nsh_feature_')) }
}
