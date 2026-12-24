// 图片的摆放：`object-fit` / `object-position` 换成 `<image>` 的 mode 或算好的位置。
'use strict'

const { px } = require('./style.js')

const MODES = { cover: 'aspectFill', contain: 'aspectFit', fill: 'scaleToFill', none: 'center', 'scale-down': 'aspectFit' }

function fraction(value, axis) {
  const names = axis ? { top: 0, center: 0.5, bottom: 1 } : { left: 0, center: 0.5, right: 1 }
  if (value in names) return { part: names[value], offset: 0 }
  const n = parseFloat(value)
  if (Number.isNaN(n)) return { part: 0.5, offset: 0 }
  return value.endsWith('%') ? { part: n / 100, offset: 0 } : { part: 0, offset: n }
}

/** `[left, top]` 的两段写法；单写 `top` 这类时补上居中。 */
function positions(value) {
  const words = (value || 'center').trim().split(/\s+/)
  if (words.length === 1) words.push('center')
  if (/^(top|bottom)$/.test(words[0]) || /^(left|right)$/.test(words[1])) words.reverse()
  return [fraction(words[0], 0), fraction(words[1], 1)]
}

/**
 * @param fit cover | contain | fill | none | scale-down
 * @param natural 图片自身尺寸 `[宽, 高]`，加载前为 null
 * @returns `{ mode, css }`
 */
function placeImage(fit, position, natural, width, height) {
  const centered = !position || /^(center|50%)(\s+(center|50%))?$/.test(position)
  const exact = natural && natural[0] > 0 && natural[1] > 0 && fit !== 'fill' && (!centered || fit === 'scale-down' || fit === 'none')
  if (!exact) return { mode: MODES[fit] || 'aspectFill', css: '' }
  const [nw, nh] = natural
  let scale = 1
  if (fit === 'cover') scale = Math.max(width / nw, height / nh)
  else if (fit === 'contain') scale = Math.min(width / nw, height / nh)
  else if (fit === 'scale-down') scale = Math.min(1, width / nw, height / nh)
  const w = nw * scale
  const h = nh * scale
  const [x, y] = positions(position)
  return {
    mode: 'scaleToFill',
    css: `left:${px((width - w) * x.part + x.offset)};top:${px((height - h) * y.part + y.offset)};width:${px(w)};height:${px(h)};`,
  }
}

/** 染色图片：`tint` 透过图片形状显示。 */
function tintCss(url, tint, fit, position) {
  const size = fit === 'fill' ? '100% 100%' : fit === 'scale-down' ? 'contain' : fit === 'none' ? 'auto' : fit || 'cover'
  const mask = `url("${url}") ${position || 'center'} / ${size} no-repeat`
  return `background-color:${tint};-webkit-mask:${mask};mask:${mask};`
}

module.exports = { placeImage, tintCss, positions }
