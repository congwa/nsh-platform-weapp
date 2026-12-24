// 画布：把引擎记录的绘图指令在 2D 画布上重放。
// 改自 nsh-platform-miniprogram 的 runtime/nsh/canvas.js（Apache-2.0，见 NOTICE）；
// 加上了动画值、图片和字体写法转换。
'use strict'

const { canvasFont } = require('../services/text.js')

/** 指令里用到的图片地址。 */
function usedImages(ops) {
  const out = new Set()
  for (const op of ops) if (op[0] === 'drawImage') out.add(op[1])
  return out
}

function roundRect(cx, x, y, w, h, radii) {
  if (cx.roundRect) {
    cx.roundRect(x, y, w, h, radii)
    return
  }
  const r = radii && radii.length ? radii : [0]
  const [tl, tr = tl, br = tl, bl = tr] = r.map((v) => Math.min(Math.abs(v), Math.abs(w) / 2, Math.abs(h) / 2))
  cx.moveTo(x + tl, y)
  cx.arcTo(x + w, y, x + w, y + h, tr)
  cx.arcTo(x + w, y + h, x, y + h, br)
  cx.arcTo(x, y + h, x, y, bl)
  cx.arcTo(x, y, x + w, y, tl)
  cx.closePath()
}

/** @param options `{ width, height, ratio, slots, images }`；`slots` 是动画值。 */
function drawCanvas(canvas, ops, { width, height, ratio, slots, images }) {
  const value = (v) => (Array.isArray(v) && v[0] === '$' ? slots[v[1]] : v)
  const num = (v) => {
    const n = value(v)
    return typeof n === 'number' ? n : Number(n) || 0
  }
  const cx = canvas.getContext('2d')
  const paint = (p) => {
    if (Array.isArray(p) && p[0] === '$') return value(p) || 'transparent'
    if (!p || typeof p !== 'object' || !p.g) return p
    const a = p.args.map(num)
    let gradient
    if (p.g === 'linear') gradient = cx.createLinearGradient(a[0], a[1], a[2], a[3])
    else if (p.g === 'radial') gradient = cx.createRadialGradient(a[0], a[1], a[2], a[3], a[4], a[5])
    else if (cx.createConicGradient) gradient = cx.createConicGradient(a[0], a[1], a[2])
    else return p.stops.length ? p.stops[0][1] : 'transparent'
    for (const [offset, color] of p.stops) gradient.addColorStop(Math.min(1, Math.max(0, num(offset))), value(color))
    return gradient
  }
  const pathOp = (name, args) => {
    if (name === 'roundRect') roundRect(cx, ...args.slice(0, 4).map(num), args[4] ? args[4].map(num) : [0])
    else if (typeof cx[name] === 'function') cx[name](...args.map((a) => (typeof a === 'boolean' ? a : num(a))))
  }
  // 指令自带的路径替换当前路径：离屏画布不一定有 Path2D。
  const path = (list) => {
    cx.beginPath()
    for (const [name, ...args] of list) pathOp(name, args)
  }
  cx.setTransform(ratio, 0, 0, ratio, 0, 0)
  cx.clearRect(0, 0, width, height)
  cx.save()
  for (const [name, ...args] of ops) {
    try {
      if (name[0] === '=') {
        const prop = name.slice(1)
        if (prop.endsWith('Style')) cx[prop] = paint(args[0])
        else if (prop === 'font') cx.font = canvasFont(args[0])
        else cx[prop] = typeof args[0] === 'number' || Array.isArray(args[0]) ? num(args[0]) : args[0]
      } else if (name === 'fill' || name === 'clip') {
        if (args[0]) path(args[0])
        if (args[1]) cx[name](args[1])
        else cx[name]()
      } else if (name === 'stroke') {
        if (args[0]) path(args[0])
        cx.stroke()
      } else if (name === 'shadowOffset') {
        cx.shadowOffsetX = num(args[0])
        cx.shadowOffsetY = num(args[1])
      } else if (name === 'setTransform') {
        const [a, b, c, d, e, f] = args.map(num)
        cx.setTransform(a * ratio, b * ratio, c * ratio, d * ratio, e * ratio, f * ratio)
      } else if (name === 'fillText' || name === 'strokeText') cx[name](args[0], ...args.slice(1).filter((a) => a != null).map(num))
      else if (name === 'setLineDash') cx.setLineDash(args[0].map(num))
      else if (name === 'drawImage') {
        const image = images.get(args[0])
        if (!image) continue
        // 没有给来源区域时用整张图；没有给目标大小时按文件名里的倍率（`@3x`）算。
        const [sx, sy, sw, sh] = args[1] || [0, 0, image.width, image.height]
        const density = Number((/@(\d+(?:\.\d+)?)x\.[^./]+$/.exec(args[0]) || [0, 1])[1])
        const size = (v, natural) => (v === undefined || v === null ? natural / density : num(v))
        cx.drawImage(image, sx, sy, sw, sh, num(args[2]), num(args[3]), size(args[4], sw), size(args[5], sh))
      } else pathOp(name, args)
    } catch (error) {
      console.warn('[nsh] canvas', name, error)
    }
  }
  cx.restore()
}

module.exports = { drawCanvas, usedImages, roundRect }
