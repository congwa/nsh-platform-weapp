// 输入框、图片、视频和原生组件的事件。
'use strict'

const { FOCUSED } = require('../view/nodes.js')

class Controls {
  constructor({ engine, view, touches }) {
    this.engine = engine
    this.port = view
    this.touches = touches
  }

  view(id) {
    return this.port.view(id)
  }

  tell(view, name, payload = null) {
    if (view.events.has(name)) this.engine.event(view.id, name, payload)
  }

  // 输入框 --------------------------------------------------------------

  input(id, { value, cursor, keyCode }) {
    const view = this.view(id)
    if (!view || !view.field) return
    const { field } = view
    if (view.events.has('onKeyPress')) {
      const key = keyCode === 8 || value.length < field.typed.length ? 'Backspace' : value.length === field.typed.length + 1 ? value.charAt(Math.max(0, (cursor || value.length) - 1)) : null
      if (key) this.engine.event(id, 'onKeyPress', { key: key === '\n' ? 'Enter' : key })
    }
    if (value === field.typed) return
    field.typed = value
    field.edits++
    this.engine.event(id, 'onChangeText', { text: value, count: field.edits })
    if (typeof cursor === 'number') this.select(view, cursor, cursor)
  }

  select(view, start, end) {
    const { field } = view
    if (field.caret && field.caret[0] === start && field.caret[1] === end) return
    field.caret = [start, end]
    this.tell(view, 'onSelectionChange', { start, end })
  }

  focused(id) {
    const view = this.view(id)
    if (!view || !view.field) return
    const { field } = view
    field.focus = true
    this.touches.setState(view, FOCUSED, true)
    this.engine.event(id, 'onFocus')
    if (field.config.selectTextOnFocus && field.typed) {
      field.selection = [0, field.typed.length]
      this.select(view, 0, field.typed.length)
    }
    this.port.touch(view)
  }

  blurred(id) {
    const view = this.view(id)
    if (!view || !view.field) return
    view.field.focus = false
    view.field.selection = null
    this.touches.setState(view, FOCUSED, false)
    this.engine.event(id, 'onBlur')
    this.port.touch(view)
  }

  submitted(id, { value }) {
    const view = this.view(id)
    if (!view || !view.field) return
    if (value !== undefined && value !== view.field.typed) this.input(id, { value })
    this.engine.event(id, 'onSubmitEditing', { text: view.field.typed, count: view.field.edits })
  }

  // 图片 ----------------------------------------------------------------

  imageLoaded(id, { width, height }) {
    const view = this.view(id)
    if (!view || !view.image) return
    const im = view.image
    im.loaded = true
    im.natural = [Number(width) || 0, Number(height) || 0]
    setTimeout(() => {
      if (view.image !== im) return
      im.settled = true
      this.port.touch(view)
    }, im.fade || 0)
    this.port.touch(view)
    this.tell(view, 'onLoad', { width: im.natural[0], height: im.natural[1] })
    this.tell(view, 'onLoadEnd')
  }

  imageFailed(id, detail) {
    const view = this.view(id)
    if (!view || !view.image) return
    this.tell(view, 'onError', { message: `failed to load ${view.image.uri.slice(0, 200)}: ${(detail && detail.errMsg) || ''}` })
    this.tell(view, 'onLoadEnd')
  }

  // 视频 ----------------------------------------------------------------

  video(id, type, detail) {
    const view = this.view(id)
    if (!view || !view.video) return
    const buffer = (on) => {
      if (!!view.buffering === on) return
      view.buffering = on
      this.tell(view, 'onBuffer', { isBuffering: on })
    }
    switch (type) {
      case 'loadedmetadata':
        this.tell(view, 'onLoad', { duration: detail.duration || 0, width: detail.width || 0, height: detail.height || 0 })
        return
      case 'timeupdate': {
        buffer(false)
        view.playing = { currentTime: detail.currentTime, duration: detail.duration || 0 }
        const now = Date.now()
        if (now - (view.progressAt || 0) < view.video.progressInterval) return
        view.progressAt = now
        this.tell(view, 'onProgress', view.playing)
        return
      }
      case 'pause':
        if (view.playing) this.tell(view, 'onProgress', view.playing)
        return
      case 'waiting':
        buffer(true)
        return
      case 'ended':
        this.tell(view, 'onEnd')
        return
      case 'error':
        this.tell(view, 'onError', { message: (detail && detail.errMsg) || 'media error' })
    }
  }

  // 原生组件 -------------------------------------------------------------

  native(id, { name, data }) {
    const view = this.view(id)
    if (view && view.native) this.engine.event(id, 'onNativeEvent', { name: String(name), data: data === undefined ? null : data })
  }

  /** 原生组件报告自己的大小，引擎重新布局。 */
  resized(id, { width, height }) {
    this.engine.call((w) => w.nsh_component_size(id, width, height))
  }
}

module.exports = { Controls }
