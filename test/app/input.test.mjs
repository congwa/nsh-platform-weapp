// 输入框：受控的值、提交、字数、键盘。
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { center, openKit, skip } from './kit.mjs'

let p
before(async () => {
  p = await openKit({ dark: true })
  await p.waitText('环境 web dark active wifi 375')
  await p.tap('表单')
  await p.until(`!!pages.at(-1).element.querySelector('textarea')`)
}, { timeout: 60000 })
after(() => p && p.close())
const field = (tag) => `pages.at(-1).element.querySelector('${tag}')`

test('应用改写的值显示在输入框里', skip, async () => {
  await p.tap(await p.evaluate(center(field('input'))))
  await p.until(`document.activeElement === ${field('input')}`)
  await p.type('abc')
  await p.until(`${field('input')}.value === 'ABC'`)
  await p.waitText('聚焦｜ABC｜0')
})

test('回车提交，失去焦点', skip, async () => {
  await p.press('Enter', 13)
  await p.waitText('提交 ABC 失焦｜ABC｜0')
})

test('多行：字数上限', skip, async () => {
  await p.tap(await p.evaluate(center(field('textarea'))))
  await p.until(`document.activeElement === ${field('textarea')}`)
  await p.type('0123456789abc')
  await p.until(`${field('textarea')}.value === '0123456789'`)
  await p.until(`/｜10/.test(pages.at(-1).element.innerText)`)
})

test('应用清空输入框', skip, async () => {
  await p.tap('清空')
  await p.until(`${field('input')}.value === ''`)
  assert.deepEqual(await p.errors(), [])
})
