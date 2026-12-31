// 组合根：把引擎、视图、输入和微信服务接在一起。页面和组件只跟这里打交道。
'use strict'

const { createRealm } = require('./realm/index.js')
const { Engine, ROOT_ID } = require('./engine/index.js')
const { startTsx } = require('./engine/tsx.js')
const { ViewPort } = require('./view/index.js')
const { Touches } = require('./input/touch.js')
const { Scrolls } = require('./input/scroll.js')
const { Controls } = require('./input/controls.js')
const { createText } = require('./services/text.js')
const { createAssets, createImages, createFonts } = require('./services/assets.js')
const { createStorage } = require('./services/storage.js')
const { createNetwork, createSockets } = require('./services/network.js')
const { createFiles } = require('./services/files.js')
const { createCommands } = require('./services/commands.js')
const { createAudio } = require('./services/audio.js')
const { createTemp } = require('./services/temp.js')
const { createHost } = require('./services/host.js')
const { Environment } = require('./services/environment.js')

/** 页面参数是编码过的；外面来的链接可能写错。 */
const decoded = (text) => {
  try {
    return decodeURIComponent(text || '')
  } catch (error) {
    return text
  }
}

class Application {
  /** @param parts `{ wx, config, load, instantiate, host, loadData, forcePolyfills }` */
  constructor(parts) {
    const { wx, config, load } = parts
    this.wx = wx
    this.config = config
    this.load = load
    const engineOf = () => this.engine
    const log = (level, message) => console[level === 'log' ? 'log' : level](`[nsh] ${message}`)
    const makeCanvas = (width, height) => {
      if (typeof wx.createOffscreenCanvas !== 'function') return null
      return wx.createOffscreenCanvas({ type: '2d', width: Math.max(1, Math.round(width)), height: Math.max(1, Math.round(height)) })
    }
    const assets = createAssets(wx, config, parts.loadData)
    const { realm, ready, random } = createRealm({ wx, readAsset: assets.read, forcePolyfills: parts.forcePolyfills })
    this.realm = realm
    const probe = makeCanvas(1, 1)
    const text = createText(probe && probe.getContext('2d'))
    const temp = createTemp(wx)
    const images = createImages(assets, temp)
    const event = (id, name, payload) => this.engine.event(id, name, payload)
    this.environment = new Environment(wx, config, (what) => this.changed(what))
    this.view = new ViewPort({
      wx, images, metrics: text.metrics, log, makeCanvas, event,
      window: this.environment.window,
      insets: () => this.environment.insets(),
      adjustKeyboard: config.keyboard !== 'resize',
      components: config.components,
      rootSize: (id, w, h, [top, right, bottom, left]) => this.engine.call((x) => x.nsh_root_size(id, w, h, top, right, bottom, left)),
      scrolled: (view) => this.scrolls.report(view),
      command: (id, name, args) => this.commands.run(id, name, args),
      appearance: () => {},
      video: (view) => this.playVideo(view),
    })
    this.services = {
      network: createNetwork(wx, engineOf),
      sockets: createSockets(realm.WebSocket, engineOf),
      files: createFiles(wx, engineOf),
      audio: createAudio({ wx, engineOf, assets, temp }),
    }
    this.engine = new Engine(config, {
      instantiate: parts.instantiate,
      view: this.view,
      text, images, assets, log,
      data: assets.data,
      fonts: createFonts(wx, text, log),
      storage: createStorage(wx),
      network: this.services.network,
      sockets: this.services.sockets,
      files: this.services.files,
      random,
      randomReady: ready,
      now: realm.performance.now,
      timeZone: () => this.environment.timeZone(),
      report: (error, fatal) => this.report(error, fatal),
    })
    this.host = createHost({
      wx,
      module: parts.host,
      send: (name, payload) => this.engine.eventJson(ROOT_ID, 'onHost', JSON.stringify({ type: 'event', event: name, payload: payload === undefined ? null : payload })),
      setTitle: (title) => this.view.setTitle(title),
    })
    this.scrolls = new Scrolls({ engine: this.engine, view: this.view })
    this.commands = createCommands({ wx, config, engine: this.engine, port: this.view, images, host: this.host, scrolls: this.scrolls, audio: this.services.audio, makeCanvas, blockPans: (view) => this.touches.blockPans(view), log })
    this.touches = new Touches({ engine: this.engine, view: this.view, window: this.environment.window, now: realm.performance.now })
    this.controls = new Controls({ engine: this.engine, view: this.view, touches: this.touches })
  }

  async start(page, query = {}) {
    const { environment, engine, config, wx } = this
    this.view.surfaces.attach(page, ROOT_ID)
    try {
      await engine.load()
      if (engine.stopped) return
      environment.read()
      const { width, height, dark, pixelRatio } = environment.window
      const start = {
        width, height, dark, pixelRatio,
        environment: environment.toJSON(),
        params: { platform: 'weapp', navigation: config.navigation, capsule: environment.capsule(), statusBarHeight: environment.info.statusBarHeight || 0, launch: wx.getLaunchOptionsSync ? wx.getLaunchOptionsSync() : null },
      }
      const url = decoded(query.url)
      if (url && engine.exports.nsh_set_page_url) {
        const address = config.baseUrl.replace(/\/$/, '') + (url.startsWith('/') ? url : `/${url}`)
        engine.memory.with([address], (p, l) => engine.exports.nsh_set_page_url(p, l))
        this.host.setUrl(url)
      }
      if (config.rust) engine.startRust(start)
      else await startTsx(engine, this.realm, this.load, start)
      environment.listen()
      this.lifecycle()
    } catch (error) {
      if (!engine.stopped || engine.panicked !== null) this.report(error, true)
      throw error
    }
  }

  lifecycle() {
    const { wx } = this
    const listen = (name, event) => {
      if (typeof wx[`on${name}`] !== 'function') return
      const listener = (payload) => this.host.event(event, payload)
      wx[`on${name}`](listener)
      this.environment.listeners.push([`off${name}`, listener])
    }
    listen('AppShow', 'show')
    listen('AppHide', 'hide')
  }

  changed(what) {
    if (this.engine.stopped || !this.engine.memory) return
    const { window } = this.environment
    if (what === 'size') this.engine.call((w) => w.nsh_resize(window.width, window.height))
    if (what === 'theme') this.engine.call((w) => w.nsh_set_dark(window.dark ? 1 : 0))
    this.engine.setEnvironment(this.environment.toJSON())
    if (what !== 'rest') this.view.resized()
  }

  playVideo(view) {
    if (!view.video.src) return
    this.view.videoContext(view.id, (context) => {
      if (context.playbackRate) context.playbackRate(view.video.rate || 1)
      if (view.video.paused) context.pause()
      else context.play()
    })
  }

  /** 致命错误和开发版的错误显示在页面上，其余只进日志。 */
  report(error, fatal) {
    const text = String((error && (error.stack || error.message)) || error)
    console.error('[nsh]', text)
    this.lastError = text
    const { top } = this.view.surfaces
    if (top && (fatal || this.config.development)) top.page.setData({ err: this.config.development ? text : '应用出错了，请重新打开' })
  }

  /** 压入的屏打开了自己的页面。应用已经退回时返回 false。 */
  attachScreen(page, id) {
    return this.view.surfaces.attach(page, id)
  }

  /** 开发版的错误提示被点掉。引擎已经停了的留着。 */
  hideError(page) {
    if (!this.engine.stopped) page.setData({ err: '' })
  }

  detach(page) {
    const entry = this.view.surfaces.pages.find((p) => p.page === page)
    if (entry && entry.id === ROOT_ID) this.stop()
    else this.view.surfaces.detach(page)
  }

  stop() {
    this.environment.stop()
    try {
      this.engine.stop()
    } finally {
      this.view.stop()
      for (const service of Object.values(this.services)) service.stop()
    }
  }
}

module.exports = { Application }
