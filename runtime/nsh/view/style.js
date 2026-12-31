// 引擎的 CSS 类 → 行内样式。小程序运行时不能新增样式规则，类的内容直接写进节点。
'use strict'

/** WXSS 环境里不可用或含义不同的写法。 */
function adapt(css) {
  return css
    // 引擎写给官方播放器看的注释（弹簧的参数）。
    .replace(/\/\*[^]*?\*\//g, '')
    .replace(/overflow(-[xy])?:\s*clip/g, 'overflow$1:hidden')
    // 透明度动画：官方用注册过的自定义属性相乘，这里的关键帧直接给透明度。
    .replace(/opacity:calc\(\s*([\d.]+)\s*\*\s*var\(--nsh-ko\)\s*\)/g, 'opacity:$1')
    .replace(/animation-composition:[^;]*;?/g, '')
    .replace(/corner-shape:[^;]*;?/g, '')
}

class Classes {
  constructor() {
    this.rules = new Map()
  }
  define(name, css) {
    this.rules.set(name, adapt(css))
  }
  release(names) {
    for (const name of names) this.rules.delete(name)
  }
  get(name) {
    return (name && this.rules.get(name)) || ''
  }
}

/** 样式里某个属性的值，取最后一个。 */
function property(css, name) {
  let value = ''
  for (const part of css.split(';')) {
    const at = part.indexOf(':')
    if (at > 0 && part.slice(0, at).trim() === name) value = part.slice(at + 1).trim()
  }
  return value
}

const px = (n) => `${Math.round(n * 1000) / 1000}px`
const frameCss = (x, y, w, h) => `left:${px(x)};top:${px(y)};width:${px(w)};height:${px(h)};`
/** `linear(…)` 缓动在旧系统上无效，整条过渡会丢，换成 ease-out。 */
const easing = (value) => (!value || /^linear\(/.test(value) ? 'ease-out' : value)

module.exports = { Classes, property, px, frameCss, easing, adapt }
