// 生成 `nsh-node` 组件的 WXML。
//
// 每个视图一个组件实例太贵，而 WXML 的模板不能递归，所以把模板展开若干层，
// 一个组件实例画 LEVELS 层视图，更深的交给下一个实例。
// 拖动的视图自己接住移动（外面不再滚动）；只听不拦的由页面统一收集。
// 点击和触摸只在实例最外面的节点上绑定，靠冒泡收集，真正的目标由 `data-i` 给出。

const LEVELS = 6

const TOUCH = 'bindtap="onTap" bindtouchstart="onTouchStart" bindtouchend="onTouchEnd" bindtouchcancel="onTouchCancel"'
const MOVE = `catchtouchmove="{{n.g?'onTouchMove':''}}"`

function template(level, outer) {
  const name = outer ? 'o' : `n${level}`
  const events = outer ? ` ${TOUCH}` : ''
  const base = `class="v" style="{{n.z}}" data-i="{{n.i}}" ${MOVE}${events}`
  const children =
    level < LEVELS
      ? `<template is="n${level + 1}" wx:for="{{n.c}}" wx:key="i" data="{{n:item}}"/>`
      : '<nsh-node wx:for="{{n.c}}" wx:key="i" n="{{item}}"/>'
  const under = '<view wx:if="{{n.q}}" class="q" style="{{n.q}}" data-i="{{n.i}}"/>'
  const borderUnder = '<view wx:if="{{n.b&&!n.bo}}" class="b" style="{{n.b}}"/>'
  const borderOver = '<view wx:if="{{n.b&&n.bo}}" class="b" style="{{n.b}}"/>'
  const text = `<text wx:for="{{n.r}}" wx:for-item="r" wx:key="index" class="r" style="{{r.s}}" user-select="{{n.u}}" data-i="{{n.i}}"><block wx:if="{{r.g}}"><text wx:for="{{r.g}}" wx:for-item="g" wx:key="index" data-i="{{g.i||n.i}}">{{g.x}}</text></block><block wx:else>{{r.x}}</block></text>`
  const field = `value="{{n.f.v}}" placeholder="{{n.f.ph}}" placeholder-style="{{n.f.phs}}" maxlength="{{n.f.mx}}" disabled="{{n.f.ro}}" focus="{{n.f.fo}}" selection-start="{{n.f.ss}}" selection-end="{{n.f.se}}" confirm-type="{{n.f.cf}}" confirm-hold="{{n.f.kh}}" adjust-position="{{n.f.ap}}" cursor-spacing="16" class="f" style="{{n.f.z}}" data-i="{{n.i}}" bindinput="onInput" bindfocus="onFocus" bindblur="onBlur" bindconfirm="onConfirm"`
  return `<template name="${name}">
<view wx:if="{{n.k==='v'}}" ${base}>${under}<image wx:if="{{n.w}}" class="a" src="{{n.w}}" data-i="{{n.i}}"/>${text}${borderUnder}${children}${borderOver}</view>
<scroll-view wx:elif="{{n.k==='s'}}" ${base} scroll-x="{{n.s.x}}" scroll-y="{{n.s.y}}" scroll-left="{{n.s.l}}" scroll-top="{{n.s.t}}" scroll-with-animation="{{n.s.a}}" enhanced="{{true}}" bounces="{{n.s.b}}" show-scrollbar="{{n.s.h}}" paging-enabled="{{n.s.p}}" using-sticky="{{n.s.k}}" refresher-enabled="{{n.s.r}}" refresher-triggered="{{n.s.f}}" bindscroll="onScroll" binddragstart="onDragStart" binddragend="onDragEnd" bindrefresherpulling="onPull" bindrefresherrefresh="onRefresh"><view class="w" style="{{n.s.w}}" data-i="{{n.i}}">${children}</view>${borderOver}</scroll-view>
<view wx:elif="{{n.k==='m'}}" ${base}><image wx:if="{{n.m.p}}" class="a" src="{{n.m.p}}" mode="{{n.m.pm}}" data-i="{{n.i}}"/><view wx:if="{{n.m.t}}" class="a" style="{{n.m.t}}" data-i="{{n.i}}"/><image wx:if="{{n.m.u}}" class="a" style="{{n.m.z}}" src="{{n.m.u}}" mode="{{n.m.m}}" data-i="{{n.i}}" bindload="onImageLoad" binderror="onImageError"/>${children}${borderOver}</view>
<view wx:elif="{{n.k==='f'}}" ${base}><block wx:if="{{n.f}}"><textarea wx:if="{{n.f.ml}}" ${field} show-confirm-bar="{{false}}" disable-default-padding="{{true}}"/><input wx:else ${field} type="{{n.f.y}}" password="{{n.f.pw}}" cursor-color="{{n.f.cc}}"/></block>${borderUnder}${children}${borderOver}</view>
<view wx:elif="{{n.k==='d'}}" ${base}><video wx:if="{{n.d.u}}" id="v{{n.i}}" class="a" src="{{n.d.u}}" poster="{{n.d.p}}" muted="{{n.d.m}}" loop="{{n.d.l}}" autoplay="{{n.d.a}}" controls="{{n.d.c}}" show-center-play-btn="{{false}}" object-fit="{{n.d.o}}" data-i="{{n.i}}" bindloadedmetadata="onVideo" bindtimeupdate="onVideo" bindpause="onVideo" bindwaiting="onVideo" bindended="onVideo" binderror="onVideo"/>${children}${borderOver}</view>
<view wx:elif="{{n.k==='x'}}" ${base}><nsh-native wx:if="{{n.n}}" name="{{n.n.t}}" props="{{n.n.p}}" command="{{n.n.c}}" data-i="{{n.i}}" bindnative="onNative" bindsize="onNativeSize"/>${children}${borderOver}</view>
</template>`
}

/** `nsh-node/index.wxml` */
export function nodeWxml() {
  const parts = ['<!-- 由 src/wxml.mjs 生成 -->', '<template is="o" data="{{n:n}}"/>', template(1, true)]
  for (let level = 2; level <= LEVELS; level++) parts.push(template(level, false))
  return parts.join('\n') + '\n'
}

/** `nsh-native/index.wxml`：按名字选应用登记的小程序组件。 */
export function nativeWxml(names) {
  const items = names.map((name, i) => `<c${i} wx:${i ? 'elif' : 'if'}="{{name===${JSON.stringify(name).replace(/"/g, "'")}}}" class="native" props="{{props}}" command="{{command}}" bindevent="onEvent" bindsize="onSize"/>`)
  return `<!-- 由 src/wxml.mjs 生成 -->\n${items.join('\n')}\n`
}
