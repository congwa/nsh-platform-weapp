// 微信开发者工具的命令行。

import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'

const PLACES = {
  darwin: ['/Applications/wechatwebdevtools.app/Contents/MacOS/cli'],
  win32: ['C:\\Program Files (x86)\\Tencent\\微信web开发者工具\\cli.bat', 'C:\\Program Files\\Tencent\\微信web开发者工具\\cli.bat'],
  linux: [],
}

export const findDevtools = () => process.env.WECHAT_DEVTOOLS_CLI || (PLACES[process.platform] || []).find(existsSync) || null

/** Windows 上是 .bat，要经过 shell，路径里的空格自己加引号。 */
export function openCommand(cli, dir, platform = process.platform) {
  const windows = platform === 'win32'
  const quoted = (text) => (windows ? `"${text}"` : text)
  return [quoted(cli), ['open', '--project', quoted(dir)], { stdio: 'inherit', shell: windows }]
}

/** 打开工程。返回 false 表示没有安装。 */
export function openProject(dir) {
  const cli = findDevtools()
  if (!cli) return Promise.resolve(false)
  return new Promise((resolve, reject) => {
    const child = spawn(...openCommand(cli, dir))
    child.on('error', reject)
    child.on('exit', (code) => (code === 0 ? resolve(true) : reject(new Error(`微信开发者工具没有打开工程（退出码 ${code}）：在它的 设置 → 安全 里打开服务端口`))))
  })
}
