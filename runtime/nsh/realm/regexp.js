// 部分安卓微信的引擎不认识正则里的 `\p{…}`：一加载就报错，整个小程序打不开。
// 打包时把这些字面量改成 `new RegExp(…)`，构造函数换成这里的：引擎认识就用它自己的，
// 不认识就把 `\p{…}` 展开成码位范围。码位表由 `src/unicode.mjs` 按用到的属性生成。
'use strict'

/** `names` 是用到的属性；`runs` 把全部码位分段，每段是 `长度.属于哪些属性`（位，36 进制）。 */
function regexp(names, runs, Native = /(?:)/.constructor) {
  try {
    for (const name of names) new Native(`\\p{${name}}`, 'u')
    return Native
  } catch (_) {
    // 往下用码位表。
  }
  const bodies = new Map()
  /** 字符类里的写法。`outside` 取不属于它的。 */
  const bodyOf = (name, outside) => {
    const key = (outside ? '^' : '') + name
    if (bodies.has(key)) return bodies.get(key)
    const bit = 2 ** names.indexOf(name)
    let body = ''
    let at = 0
    let from = -1
    const close = () => {
      if (from >= 0) body += `\\u{${from.toString(16)}}-\\u{${(at - 1).toString(16)}}`
      from = -1
    }
    for (const run of runs.split(',')) {
      const [length, mask] = run.split('.')
      if (Math.floor(parseInt(mask || '0', 36) / bit) % 2 === (outside ? 0 : 1)) from = from < 0 ? at : from
      else close()
      at += parseInt(length, 36)
    }
    close()
    bodies.set(key, body)
    return body
  }
  const translate = (source) => {
    let depth = 0
    return source.replace(/\\([pP])\{([^}]*)\}|\\[^]|[[\]]/g, (all, kind, name) => {
      if (all === '[') depth++
      else if (all === ']') depth--
      if (!kind || !names.includes(name)) return all
      return depth > 0 ? bodyOf(name, kind === 'P') : `[${kind === 'P' ? '^' : ''}${bodyOf(name, false)}]`
    })
  }
  /** 展开后的正则很长：没有 `lastIndex` 状态的只构造一次。 */
  const made = new Map()
  const build = (source, flags) => {
    const key = `${flags}/${source}`
    if (made.has(key)) return made.get(key)
    const re = new Native(translate(source), flags)
    if (!/[gy]/.test(flags)) made.set(key, re)
    return re
  }
  const create = (args, target) => {
    const [pattern, given] = args
    const flags = String(given !== undefined ? given : pattern instanceof Native ? pattern.flags : '')
    const source = pattern instanceof Native ? pattern.source : String(pattern)
    return pattern !== undefined && /[uv]/.test(flags) && /\\[pP]\{/.test(source) ? build(source, flags) : Reflect.construct(Native, args, target)
  }
  const RegExp = new Proxy(Native, {
    construct: (_, args, target) => create(args, target === RegExp ? Native : target),
    apply: (_, __, args) => (args[0] instanceof Native && args[1] === undefined ? args[0] : create(args, Native)),
    get: (target, name) => target[name],
  })
  return RegExp
}

module.exports = { regexp }
