// 文字测量：离屏 2D 画布。没有离屏画布（基础库低于 2.16.1）时按字符估算。
'use strict'

const CACHE = 6000
const WIDE = /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6]|[\ud800-\udbff][\udc00-\udfff]/

const sizeOf = (font) => {
  const m = /(\d*\.?\d+)px/.exec(font)
  return m ? Number(m[1]) : 16
}

/** 画布的 `font` 不接受行高和数字形式：`500 14px/20px a, b` → `500 14px a, b`。 */
const canvasFont = (font) => font.replace(/(px)\s*\/\s*\S+/, '$1')

function estimate(font, text) {
  const size = sizeOf(font)
  let width = 0
  for (const ch of text) width += WIDE.test(ch) ? size : /[ilI.,:;'|!]/.test(ch) ? size * 0.28 : /[mwMW@%]/.test(ch) ? size * 0.85 : size * 0.54
  return width
}

function createText(context) {
  const cache = new Map()
  const metricsCache = new Map()
  let current = null
  const measure = (font, text) => {
    if (!context) return null
    if (current !== font) {
      context.font = canvasFont(font)
      current = font
    }
    return context.measureText(text)
  }
  const width = (font, text, numeric = '') => {
    if (!text) return 0
    // 等宽数字：画布不能设字体特性，数字都按 0 的宽度算。
    const shown = numeric.includes('tabular-nums') ? text.replace(/\d/g, '0') : text
    const key = `${font}\n${shown}`
    let value = cache.get(key)
    if (value === undefined) {
      const measured = measure(font, shown)
      value = measured ? measured.width : estimate(font, shown)
      if (cache.size >= CACHE) cache.clear()
      cache.set(key, value)
    }
    return value
  }
  return {
    width,
    /** `[上高, 下深, x 高]`。 */
    metrics(font) {
      let value = metricsCache.get(font)
      if (!value) {
        const size = sizeOf(font)
        const hg = measure(font, 'Hg')
        const x = measure(font, 'x')
        const number = (v, fallback) => (typeof v === 'number' && v > 0 ? v : fallback)
        value = [
          number(hg && hg.fontBoundingBoxAscent, size * 0.93),
          number(hg && hg.fontBoundingBoxDescent, size * 0.24),
          number(x && x.actualBoundingBoxAscent, size * 0.5),
        ]
        metricsCache.set(font, value)
      }
      return value
    },
    /** 每段字符（UTF-16 起止）在整行里的左右边界。 */
    clusters(font, numeric, spacing, wordSpacing, text, ranges, rtl) {
      const at = (end) => {
        const head = text.slice(0, end)
        // 两端对齐的行，每个空格另加一段。
        const spaces = wordSpacing ? head.split(/[ \u00a0]/).length - 1 : 0
        return width(font, head, numeric) + spacing * end + wordSpacing * spaces
      }
      const total = rtl ? at(text.length) : 0
      const out = new Float32Array(ranges.length)
      for (let i = 0; i < ranges.length; i += 2) {
        const left = at(ranges[i])
        const right = at(ranges[i + 1])
        out[i] = rtl ? total - right : left
        out[i + 1] = rtl ? total - left : right
      }
      return out
    },
    /** 新字体装好后，旧的测量作废。 */
    reset() {
      cache.clear()
      metricsCache.clear()
      current = null
    },
  }
}

module.exports = { createText, estimate, canvasFont }
