// 正则里的 Unicode 属性（`\p{L}`）：给不认识它们的引擎准备码位表。见 `runtime/nsh/realm/regexp.js`。

const LAST = 0x110000

/** 代码里提到的属性：字面量、`new RegExp` 的字符串都算。 */
export function propertiesIn(code) {
  const names = new Set()
  for (const [, name] of code.matchAll(/\\[pP]\{([\w=]+)\}/g)) {
    try {
      new RegExp(`\\p{${name}}`, 'u')
      names.add(name)
    } catch {
      // 不是属性：别的语言的例子、写错的。
    }
  }
  return [...names].sort()
}

/** 每个码位属于哪些属性，相同的连成一段。 */
export function runsOf(names) {
  const masks = new Float64Array(LAST)
  names.forEach((name, i) => {
    const re = new RegExp(`\\p{${name}}`, 'u')
    for (let c = 0; c < LAST; c++) if (re.test(String.fromCodePoint(c))) masks[c] += 2 ** i
  })
  const out = []
  for (let from = 0, c = 1; c <= LAST; c++) {
    if (c < LAST && masks[c] === masks[from]) continue
    out.push((c - from).toString(36) + (masks[from] ? `.${masks[from].toString(36)}` : ''))
    from = c
  }
  return out.join(',')
}

/** `nsh/regexp.js`：换掉 `RegExp` 的模块。 */
export const regexpModule = (names) => `module.exports = require('./realm/regexp.js').regexp(${JSON.stringify(names)}, ${JSON.stringify(runsOf(names))})\n`
