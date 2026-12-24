// 自测应用的公用步骤。
import path from 'node:path'
import { chrome, open } from '../harness/run.mjs'

export const skip = { skip: chrome ? false : '没有 Chrome' }
export const openKit = (options) => open(path.join(import.meta.dirname, '../apps/kit'), options)
const tight = (s) => s.replace(/\s/g, '')
/** 页面上的文字，去掉空白：引擎折行后一段文字分成几块。 */
export const TEXT = `pages.at(-1).element.innerText.replace(/\\s/g, '')`
/** 等结果行变成这段文字；正则则匹配结果行的开头。 */
export const result = (p, text) =>
  p.until(text instanceof RegExp ? `new RegExp('结果' + ${JSON.stringify(text.source)}).test(${TEXT})` : `${TEXT}.startsWith(${JSON.stringify(tight(`结果${text}环境`))})`, `结果 ${text}`)
/** 点一个按钮，等结果。 */
export const act = async (p, label, text) => {
  await p.tap(label)
  await result(p, text)
}
/** 指定文字的元素中心。 */
export const center = (selector) => `(() => { const b = ${selector}.getBoundingClientRect(); return [b.x + b.width / 2, b.y + b.height / 2] })()`
