// 引擎的命令（`["cmd", 视图, 名字, …]`）：对话框、剪贴板、选图、滚动、焦点等。
'use strict'

const { ROOT_ID } = require('../view/nodes.js')
const { base64Decode, bytesOf } = require('../realm/encoding.js')
const { typeOf } = require('./assets.js')
const { drawCanvas, usedImages } = require('../view/canvas.js')

const promisify = (wx, name, options = {}) =>
  new Promise((resolve, reject) => {
    if (typeof wx[name] !== 'function') {
      reject(new Error(`这个基础库没有 wx.${name}`))
      return
    }
    wx[name]({ ...options, success: resolve, fail: (error) => reject(Object.assign(new Error((error && error.errMsg) || `${name}:fail`), error)) })
  })

const RENDER = { FAILED: 0, OK: 1, TOO_LARGE: 2 }

function createCommands({ wx, config, engine, port, images, host, scrolls, audio, makeCanvas, blockPans, log }) {
  const root = (name, payload) => engine.event(ROOT_ID, name, payload)
  const view = (id) => port.view(id)
  const fs = () => wx.getFileSystemManager()
  /** 用自己的对话框时，正显示的那个：`{ id, close(index) }`。 */
  let dialog = null
  const dialogs = []

  const field = (id, change) => {
    const target = view(id)
    if (!target || !target.field) return
    change(target.field, target)
    port.touch(target)
  }

  /** 系统能表示的用系统的，其余（三个以上按钮、带多种样式、要输入）画在页面上。 */
  const showDialog = ([id, title, message, buttons, styles = [], cancelable = true, sheet = false, input = null, placeholder = null, selectAll = false, required = false]) => {
    const labels = buttons.map(String)
    const style = (i) => (styles && styles[i]) || 'default'
    const cancel = labels.findIndex((_, i) => style(i) === 'cancel')
    const answer = (index, value) => {
      const payload = { id, index }
      if (input !== null) payload.value = value === undefined ? '' : value
      root('onDialog', payload)
    }
    if (sheet && input === null && labels.filter((_, i) => i !== cancel).length <= 6 && !(title && message)) {
      const items = labels.map((label, i) => ({ label, i })).filter((x) => x.i !== cancel)
      if (items.length) {
        const danger = items.length === 1 && style(items[0].i) === 'destructive'
        promisify(wx, 'showActionSheet', { alertText: title || message || undefined, itemList: items.map((x) => x.label), itemColor: danger ? '#e5484d' : '#000000' }).then(
          ({ tapIndex }) => answer(items[tapIndex].i),
          () => answer(cancel),
        )
        return
      }
    }
    const short = labels.every((label) => [...label].length <= 4)
    if (!sheet && input === null && labels.length <= 2 && short && (labels.length < 2 || cancel >= 0)) {
      const confirm = labels.findIndex((_, i) => i !== cancel)
      const options = {
        title: title || '',
        content: message || '',
        showCancel: cancel >= 0 && confirm >= 0,
        confirmText: labels[confirm >= 0 ? confirm : cancel] || '确定',
        confirmColor: style(confirm) === 'destructive' ? '#e5484d' : '#576b95',
      }
      if (options.showCancel) options.cancelText = labels[cancel]
      promisify(wx, 'showModal', options).then(
        (res) => answer(res.confirm ? (confirm >= 0 ? confirm : cancel) : cancel),
        () => answer(cancel),
      )
      return
    }
    dialogs.push({
      id,
      data: {
        id, title: title || '', message: message || '', sheet: !!sheet, dark: port.tree.window.dark,
        buttons: labels.map((label, i) => ({ label, style: style(i), i })).filter((b) => !(sheet && b.i === cancel)),
        cancel: sheet && cancel >= 0 ? labels[cancel] : '',
        cancelIndex: cancel,
        input, placeholder: placeholder || '', selectAll: !!selectAll, required: !!required,
      },
      close(index, value) {
        dialogs.splice(dialogs.indexOf(this), 1)
        next()
        if (index !== undefined) answer(index, value)
      },
      /** 点遮罩：应用允许时关闭，不算按了哪个按钮（官方也这样）。 */
      dismiss() {
        if (cancelable) this.close(-1)
        return !!cancelable
      },
    })
    next()
  }

  const next = () => {
    dialog = dialogs[0] || null
    port.showDialog(dialog && dialog.data)
  }

  const setClipboard = (text) =>
    promisify(wx, 'setClipboardData', { data: String(text) }).then(
      () => root('onClipboardWrite', { written: true }),
      () => root('onClipboardWrite', { written: false }),
    )

  /** 文件字节交给引擎：内存由引擎释放。 */
  const give = (file) => {
    const { bytes } = file
    const ptr = engine.wasm.nsh_alloc(bytes.length)
    engine.memory.bytes(ptr, bytes.length).set(bytes)
    return [ptr, bytes.length]
  }
  const picked = (request, files) => {
    engine.call((w) => {
      for (const f of files) {
        engine.memory.with([f.name, f.type], (np, nl, tp, tl) =>
          f.bytes
            ? w.nsh_picked_file(np, nl, tp, tl, ...give(f), f.width || 0, f.height || 0, f.time)
            : w.nsh_picked_too_large(np, nl, tp, tl, f.size, f.time),
        )
      }
      return w.nsh_picked(request)
    })
  }
  const read = (path) => promisify(fs(), 'readFile', { filePath: path }).then((res) => bytesOf(res.data))
  const nameOf = (path) => path.split('/').pop()

  const pickImages = async (request, limit, maxDimension, quality, current) => {
    let files = []
    try {
      const res = await promisify(wx, 'chooseMedia', { count: Math.min(20, Math.max(1, limit)), mediaType: ['image'], sizeType: current ? ['original'] : ['original', 'compressed'] })
      files = await Promise.all(
        res.tempFiles.map(async ({ tempFilePath }) => {
          let path = tempFilePath
          let info = await promisify(wx, 'getImageInfo', { src: path })
          const longest = Math.max(info.width, info.height)
          if (!current && maxDimension > 0 && longest > maxDimension) {
            const scale = maxDimension / longest
            const small = await promisify(wx, 'compressImage', {
              src: path,
              quality: Math.round((quality || 0.8) * 100),
              compressedWidth: Math.round(info.width * scale),
              compressedHeight: Math.round(info.height * scale),
            })
            path = small.tempFilePath
            info = await promisify(wx, 'getImageInfo', { src: path })
          }
          const type = info.type && info.type !== 'unknown' ? `image/${info.type}` : typeOf(path)
          return { name: nameOf(path), type, bytes: await read(path), width: info.width, height: info.height, time: Date.now() }
        }),
      )
    } catch (error) {
      if (!/cancel/.test(String(error.message))) log('warn', `选图失败：${error.message}`)
    }
    picked(request, files)
  }

  const pickFiles = async (request, limit, accept, maxBytes) => {
    let files = []
    try {
      const extension = String(accept || '').split(',').map((x) => x.trim()).filter((x) => x.startsWith('.')).map((x) => x.slice(1))
      const res = await promisify(wx, 'chooseMessageFile', { count: Math.min(100, Math.max(1, limit)), type: extension.length ? 'file' : 'all', extension: extension.length ? extension : undefined })
      files = await Promise.all(
        res.tempFiles.map(async (f) => ({
          name: f.name,
          type: typeOf(f.name),
          size: f.size,
          bytes: f.size > maxBytes ? null : await read(f.path),
          time: (f.time || 0) * 1000,
        })),
      )
    } catch (error) {
      if (!/cancel/.test(String(error.message))) log('warn', `选文件失败：${error.message}`)
    }
    picked(request, files)
  }

  const openUrl = async (url) => {
    const phone = /^tel:(.+)$/i.exec(url)
    if (phone) return promisify(wx, 'makePhoneCall', { phoneNumber: decodeURIComponent(phone[1]) })
    if (/^weapp:\/\//i.test(url)) {
      // `weapp://<appid>/<路径>`：打开别的小程序。
      const m = /^weapp:\/\/([^/?]+)\/?(.*)$/i.exec(url)
      return promisify(wx, 'navigateToMiniProgram', { appId: m[1], path: m[2] })
    }
    if (/^https:/i.test(url) && config.webView) return promisify(wx, 'navigateTo', { url: `/pages/web/index?url=${encodeURIComponent(url)}` })
    throw new Error('微信不允许小程序打开任意网页：在 weapp.json 里设 webView 并登记业务域名')
  }

  const renderCanvas = async (request, ops, width, height, scale, type) => {
    let status = RENDER.OK
    let data
    try {
      const canvas = makeCanvas(width, height)
      if (!canvas) throw new Error('这个基础库没有离屏画布')
      const loaded = new Map()
      await Promise.all([...usedImages(ops)].map((uri) => new Promise((done) => {
        const image = canvas.createImage()
        image.onload = () => {
          loaded.set(uri, image)
          done()
        }
        image.onerror = done
        image.src = images.source(uri)
      })))
      drawCanvas(canvas, ops, { width: width / scale, height: height / scale, ratio: scale, slots: [], images: loaded })
      const url = canvas.toDataURL(type || 'image/png')
      data = base64Decode(url.slice(url.indexOf(',') + 1))
    } catch (error) {
      status = RENDER.FAILED
      data = String(error.message || error)
    }
    engine.send([data], (w, p, l) => w.nsh_canvas_image(request, status, p, l))
  }

  const hostCall = async (id, name, args) => {
    let reply
    try {
      const value = await host.call(name, args)
      reply = JSON.stringify({ type: 'reply', id, ok: true, value: value === undefined ? null : value })
    } catch (error) {
      reply = JSON.stringify({ type: 'reply', id, ok: false, error: String((error && (error.message || error.errMsg)) || error) })
    }
    engine.eventJson(ROOT_ID, 'onHost', reply)
  }

  const later = (what) => () => port.tree.warnOnce(what, `小程序平台不支持${what}`)
  const notify = later('系统通知')

  const run = {
    focus: (id) => field(id, (f) => (f.focus = true)),
    blur: (id) => {
      field(id, (f) => (f.focus = false))
      if (wx.hideKeyboard) wx.hideKeyboard({ fail() {} })
    },
    clearSelection: (id) => field(id, (f) => (f.selection = null)),
    selectAll: (id) => field(id, (f) => Object.assign(f, { selection: [0, f.typed.length], focus: true })),
    /** 按坐标放光标：微信不给出字的位置，只聚焦，光标由系统放。 */
    setSelectionAt() {},
    setSelection: (id, start, end) => field(id, (f) => (f.selection = [start, end])),
    insertText: (id, text) => {
      const target = view(id)
      if (!target || !target.field) return
      const [from, to] = target.field.caret || [target.field.typed.length, target.field.typed.length]
      const value = target.field.typed.slice(0, from) + text + target.field.typed.slice(to)
      target.field.typed = target.field.shown = value
      target.field.edits++
      target.field.caret = [from + text.length, from + text.length]
      port.touch(target)
      engine.event(id, 'onChangeText', { text: value, count: target.field.edits })
    },
    commitComposition() {},
    scrollTo: (id, x, y, animated) => {
      const target = view(id)
      if (target && target.kind === 'scroll') scrolls.to(target, x, y, animated)
    },
    scrollToEnd: (id, animated) => {
      const target = view(id)
      if (!target || !target.content) return
      scrolls.to(target, target.horizontal ? target.content[0] : 0, target.horizontal ? 0 : target.content[1], animated)
    },
    setResponder: (id, blocks) => {
      port.responder(view(id), !!blocks)
      if (blocks) blockPans(view(id))
    },
    clearResponder: () => port.responder(null, false),
    dialog: (id, ...args) => showDialog(args),
    closeDialog: (id, dialogId) => {
      const open = dialogs.find((d) => d.id === dialogId)
      if (open) open.close()
    },
    openUrl: (id, request, url) =>
      openUrl(url).then(
        () => root('onOpenUrl', { id: request, opened: true }),
        (error) => {
          log('warn', `openUrl ${url}：${error.message}`)
          root('onOpenUrl', { id: request, opened: false })
        },
      ),
    setClipboard: (id, text) => setClipboard(text),
    setClipboardItem: (id, text) => setClipboard(text),
    readClipboard: (id, request, hasOnly) =>
      promisify(wx, 'getClipboardData').then(
        ({ data }) => root('onClipboard', hasOnly || !data ? { id: request, has: !!data } : { id: request, has: true, text: data }),
        () => root('onClipboard', { id: request, has: false }),
      ),
    readClipboardImage: (id, request) => root('onClipboard', { id: request, has: false }),
    readClipboardFiles: (id, request) => root('onClipboard', { id: request, has: false, files: '' }),
    setClipboardImage: () => {
      port.tree.warnOnce('clipboardImage', '小程序不能把图片写进剪贴板')
      root('onClipboardWrite', { written: false })
    },
    pickScreenColor: (id, request) => root('onScreenColor', { id: request, color: null }),
    renderCanvas: (id, ...args) => renderCanvas(...args),
    pickImages: (id, ...args) => pickImages(...args),
    pickFiles: (id, ...args) => pickFiles(...args),
    hostCall: (id, request, name, args) => hostCall(request, name, args),
    hostPost: (id, name, args) => void Promise.resolve(host.post(name, args)).catch((error) => log('warn', `host.post ${name}：${error.message}`)),
    native: (id, name, args) => port.nativeCommand(id, name, args),
    imageInfo: (id, request, uri) =>
      promisify(wx, 'getImageInfo', { src: images.source(uri) }).then(
        ({ width, height }) => root('onImageInfo', { id: request, width, height }),
        () => root('onImageInfo', { id: request, error: `failed to load ${uri}` }),
      ),
    back: () => port.surfaces.backCommand(),
    setAppUrl: (id, url) => host.setUrl(url),
    pushAppUrl: (id, url) => host.setUrl(url),
    setTitle: (id, title) => port.setTitle(title),
    exitApp: () => {
      if (wx.exitMiniProgram) wx.exitMiniProgram({ fail() {} })
    },
    quit: () => run.exitApp(),
    quitOnRequest() {},
    announce() {},
    a11yFocus() {},
    seek: (id, seconds) => port.videoContext(id, (context) => context.seek(seconds)),
    zoomTo() {},
    setBadge: later('应用角标'),
    notificationPermission: (id, request) => {
      notify()
      root('onNotification', { id: request, permission: 'denied' })
    },
    showNotification: (id, request) => {
      notify()
      root('onNotification', { id: request, shown: false })
    },
    closeNotification() {},
    closeAllNotifications() {},
    mediaSessionMetadata() {},
    mediaSessionPlaybackState() {},
    mediaSessionActions() {},
  }
  for (const name of Object.keys(audio.commands)) run[name] = (id, ...args) => audio.commands[name](...args)
  for (const name of ['reload', 'postMessage', 'injectJavaScript', 'goBack', 'goForward']) {
    run[name] = () => {}
  }
  return {
    run(id, name, args) {
      if (run[name]) run[name](id, ...args)
      else port.tree.warnOnce(`cmd:${name}`, `小程序平台不支持引擎命令 ${name}`)
    },
    /** 页面上的对话框被点了。`index` 为 null 时是点了遮罩。返回有没有关掉。 */
    answerDialog(index, value) {
      if (!dialog) return false
      if (index === null) return dialog.dismiss()
      dialog.close(index, value)
      return true
    },
  }
}

module.exports = { createCommands, promisify }
