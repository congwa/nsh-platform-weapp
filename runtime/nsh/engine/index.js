// 引擎：官方 wasm 的装载、调用顺序和计时。它不认识微信组件，也不认识页面；
// 显示、网络、存储等都从 `ports` 进来。
'use strict'

const { Memory } = require('./memory.js')
const { hostFunctions } = require('./imports.js')

const ROOT_ID = 1
const FRAME_MS = 16

const isTrap = (error) => {
  const name = error && (error.name || (error.constructor && error.constructor.name))
  return name === 'RuntimeError' || /RuntimeError|unreachable|out of bounds memory/i.test(String((error && error.message) || ''))
}

class Engine {
  /**
   * @param config 打包时生成的 `nsh/config.js`
   * @param ports `{ instantiate, view, text, images, fonts, storage, network, sockets, files, data, assets, random(bytes), randomReady(), now, log, report }`
   */
  constructor(config, ports) {
    this.config = config
    this.ports = ports
    this.memory = null
    /** 应用能调用的导出；TSX 应用启动后换成带边界检查的版本。 */
    this.wasm = null
    this.depth = 0
    this.queue = []
    this.stopped = false
    this.panicked = null
    this.pumpTimer = null
    this.soonTimer = null
    this.frameTimer = null
    this.started = false
    this.hostEvents = []
    this.browserValue = null
  }

  async load() {
    const imports = hostFunctions(this)
    // 官方模块会导入一些应用用不到的函数，按打包时列出的名字补上。
    for (const [module, name] of this.config.stubs) {
      if (!imports[module]) imports[module] = {}
      if (!imports[module][name]) {
        imports[module][name] = () => {
          throw new Error(`nsh.wasm 调用了小程序平台没有提供的 ${module}.${name}`)
        }
      }
    }
    // 引擎一初始化就可能要随机数，微信只能异步取：等种子到了再往下。
    const [{ instance }] = await Promise.all([this.ports.instantiate(this.config.wasm, imports), this.ports.randomReady()])
    this.exports = this.wasm = instance.exports
    this.memory = new Memory(this.exports)
    for (const gate of this.config.gates) this.exports[gate]()
    if (this.exports.nsh_app_init) this.exports.nsh_app_init()
    this.memory.with([this.config.baseUrl], (p, l) => this.exports.nsh_set_base_url(p, l))
  }

  /** 进入 wasm。一次只能有一个调用：调用中再来的排队，返回值是到下次 pump 的毫秒数。 */
  call(f) {
    if (this.stopped) return
    if (this.depth > 0) {
      this.queue.push(f)
      return
    }
    this.depth = 1
    let delay
    try {
      delay = f(this.wasm)
    } catch (error) {
      if (this.panicked !== null || isTrap(error)) {
        this.fail(error)
        return
      }
      throw error
    } finally {
      this.depth = 0
    }
    if (typeof delay === 'number') this.schedule(delay)
    while (this.queue.length && !this.stopped && this.depth === 0) this.call(this.queue.shift())
  }

  /** `call`，并把字符串和字节放进 wasm 内存。 */
  send(values, f) {
    this.call((w) => this.memory.with(values, (...args) => f(w, ...args)))
  }

  event(id, name, payload = null) {
    this.eventJson(id, name, JSON.stringify(payload))
  }

  eventJson(id, name, json) {
    // 应用的 `host.on` 在模块执行时才注册，之前到的事件先存着。
    if (name === 'onHost' && !this.started) {
      this.hostEvents.push(json)
      return
    }
    this.send([name, json], (w, np, nl, p, l) => w.nsh_event(id, np, nl, p, l))
  }

  schedule(delay) {
    clearTimeout(this.pumpTimer)
    if (delay >= 0) this.pumpTimer = setTimeout(() => this.call((w) => w.nsh_pump()), delay)
  }

  requestPump() {
    if (this.soonTimer !== null || this.stopped) return
    this.soonTimer = setTimeout(() => {
      this.soonTimer = null
      this.call((w) => w.nsh_pump())
    }, 0)
  }

  /** 下一帧。上一帧的 `setData` 还没画完时等它，避免积压。 */
  requestFrame() {
    if (this.frameTimer !== null || this.stopped) return
    this.frameTimer = setTimeout(() => {
      this.ports.view.whenIdle(() => {
        this.frameTimer = null
        this.call((w) => w.nsh_frame(this.ports.now(), 1))
      })
    }, FRAME_MS)
  }

  /** 应用模块执行完：放行等着的宿主事件。 */
  markStarted() {
    this.started = true
    for (const json of this.hostEvents.splice(0)) this.eventJson(ROOT_ID, 'onHost', json)
    this.requestPump()
  }

  setEnvironment(environment) {
    this.send([JSON.stringify(environment)], (w, p, l) => w.nsh_environment(p, l))
  }

  /** 启动 Rust 应用（`nsh.json` 的 `rust`）。 */
  startRust({ width, height, dark, pixelRatio, environment, params }) {
    this.call((w) => {
      this.memory.with([JSON.stringify(environment)], (p, l) => w.nsh_environment(p, l))
      if (params && w.nsh_set_host_params) this.memory.with([JSON.stringify(params)], (p, l) => w.nsh_set_host_params(p, l))
      return w.nsh_start_rust(width, height, dark ? 1 : 0, pixelRatio)
    })
    this.markStarted()
  }

  fail(error) {
    if (this.stopped) return
    this.halt()
    this.ports.report(this.panicked === null ? error : new Error(this.panicked), true)
  }

  halt() {
    this.stopped = true
    this.queue.length = 0
    clearTimeout(this.pumpTimer)
    clearTimeout(this.soonTimer)
    clearTimeout(this.frameTimer)
  }

  /** 还在装载时也能停：`load` 完成后不再继续启动。 */
  stop() {
    if (this.stopped) return
    try {
      if (!this.memory) return
      if (this.disposeApp) this.disposeApp()
      else this.call((w) => w.nsh_stop())
    } finally {
      this.halt()
    }
  }
}

module.exports = { Engine, ROOT_ID }
