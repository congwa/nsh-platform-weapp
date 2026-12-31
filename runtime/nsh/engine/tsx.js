// TSX 应用的宿主：把官方 `bootstrap.js` 的桥接接到引擎上，按官方 `browser/runtime.js`
// 的顺序搭好 `nsh`、`nsh/base` 等模块，再执行应用代码。组件仍由 wasm 里的官方实现提供。
'use strict'

/** 官方桥接里 `nsh:rt` 之外、应用能导入的浏览器专有模块。 */
function webModule() {
  return { Head: () => null }
}

/**
 * @param load `{ bootstrap(realm) → scope, app(realm, modules) → Promise }`，打包时生成
 * @param start `{ width, height, dark, pixelRatio, environment, params }`
 */
async function startTsx(engine, realm, load, start) {
  const { config, ports, memory } = engine
  const scope = load.bootstrap(realm)
  const raw = engine.exports
  const values = new scope.Values()
  const trace = () => raw.nsh_browser_trace()
  const wasm = {}
  for (const name of Object.keys(raw)) {
    const value = raw[name]
    wasm[name] =
      typeof value === 'function' && name !== 'nsh_browser_trace'
        ? (...args) => values.boundary(() => value(...args), trace, name !== 'nsh_browser_read' && name !== 'nsh_browser_write')
        : value
  }
  engine.wasm = wasm
  memory.exports = wasm

  let running = true
  const active = () => running
  const call = (op, args) => {
    if (!running) throw new Error('the app was disposed')
    return values.boundary(() => values.with(args, (ids) => values.result(wasm.nsh_browser_call(op, ...ids))), trace)
  }
  const wake = () => {
    if (running) engine.requestPump()
  }
  const report = (error) => ports.report(error, false)

  values.trace = trace
  values.attachReactive(wasm, trace)
  values.report = report
  engine.browserValue = values.imports(() => wasm.memory).value
  wasm.nsh_browser_initialize()

  const reactive = scope.createReactive(call, active, values)
  const dom = scope.createDom(call, values, reactive, active, wake)
  dom.setBase(config.baseUrl)
  const hot = scope.createHot(reactive, report, { takeHotUpdates: () => call(411, []), hotUpdate: () => call(412, []) })
  dom.setHot(hot)
  const env = scope.createEnvironment(reactive, call, dom, wake)
  dom.setPlatform(env.api.platform)
  const gestures = scope.createGestures(call, values, reactive, dom, active, wake)
  dom.setTouches(gestures)
  dom.rt.setup = env.setup
  const i18n = scope.createI18n(reactive, call, env, wake)
  dom.rt.i18n = i18n.setup
  dom.rt.font = (uri, family) => {
    const name = call(404, [uri, family])
    wake()
    return name
  }

  let lists
  let components
  let modules
  let animation
  let host
  const handlers = {
    hostEvent: (...args) => host && host.event(...args),
    hostReply: (...args) => host && host.reply(...args),
    bindList: (...args) => lists && lists.bind(...args),
    event: (...args) => dom.event(...args),
    reply: (...args) => modules && modules.reply(...args),
    component: (...args) => components.component(...args),
    children: (...args) => components.children(...args),
    typed: (...args) => components.typed(...args),
    render: (...args) => components.render(...args),
    unrender: (...args) => components.unrender(...args),
    environment: (next) => env.update(next),
    inputModality: (next) => env.setInputModality(next),
    appearance: (next) => env.setAppearance(next),
    tokens: () => env.changedTokens(),
    animationsFinished: (ids) => animation && animation.finished(ids),
    registry: () => modules && modules.refresh(),
  }
  call(400, [
    (name, args) => {
      if (!running) return
      if (!handlers[name]) throw new Error(`nsh: 桥接事件没有实现：${name}`)
      handlers[name](...args)
    },
  ])
  call(401, [config.id, config.capabilities || ''])

  engine.disposeApp = () => {
    if (!running) return
    const failures = []
    const steps = [() => dom.dispose(), () => modules && modules.dispose(), () => host && host.dispose(), () => animation && animation.dispose(), () => wasm.nsh_stop(), () => wasm.nsh_browser_dispose()]
    for (const step of steps) {
      try {
        step()
      } catch (error) {
        failures.push(error)
      }
    }
    running = false
    values.dispose()
    failures.forEach(report)
  }

  engine.call((w) => {
    memory.with([JSON.stringify(start.environment)], (p, l) => w.nsh_environment(p, l))
    if (start.params && w.nsh_set_host_params) memory.with([JSON.stringify(start.params)], (p, l) => w.nsh_set_host_params(p, l))
    const delay = w.nsh_browser_start(start.width, start.height, start.dark ? 1 : 0, start.pixelRatio)
    if (delay === -2) throw new Error('nsh: 引擎启动失败')
    return delay
  })
  if (engine.stopped) throw new Error(engine.panicked || 'nsh: 引擎启动失败')

  lists = scope.createLists(call, values, reactive, dom, active, wake)
  dom.rt.list = lists.render
  components = scope.createComponents(call, values, reactive, dom, wake)
  modules = scope.createModules(call, values, active, wake, components.make)
  for (const specifier of Object.keys(config.nativeExports || {})) {
    if (!modules.exports.has(specifier)) modules.exports.set(specifier, Object.create(null))
  }
  dom.setMeasure((node, what) => modules.measure(node, what))
  animation = scope.createAnimation(call, active, wake, env, (done) => ports.view.whenIdle(done))

  const nsh = modules.exports.get('nsh') || {}
  const canvas = scope.createCanvas(call, reactive, dom, active, wake, (op, receiver, args) => modules.request(op, receiver, args))
  const resource = scope.createResource(call, reactive, active, wake)
  // `computed(async () => …)` 得到一个 resource；打包目标保留 async 函数，所以能这样识别。
  const isAsync = (fn) => typeof fn === 'function' && fn[Symbol.toStringTag] === 'AsyncFunction'
  Object.assign(nsh, animation.api, canvas, { PanResponder: gestures.PanResponder }, reactive, env.api, {
    computed: (fn, options) => (isAsync(fn) ? resource.tracked(fn, options) : reactive.computed(fn, options)),
    List: lists.render,
    mount: dom.mount,
    resource,
    keymap: scope.createKeymap(call, reactive, dom, env.api.platform, wake, hot),
  })
  host = scope.createHost(call, reactive, dom, env, active, nsh.host)
  nsh.host = host.host
  scope.configureAPIs(nsh, modules, dom, active, env, {
    setWindowTitle(title) {
      if (!running) return
      wake()
      ports.view.setTitle(title)
    },
  })
  const base = modules.exports.get('nsh/base')
  if (base) Object.assign(base, scope.createNavigation(reactive, dom, env, animation.api))

  const namespaces = new Map([...modules.exports, ...scope.createStandard(call, active)])
  const mobile = namespaces.get('nsh/mobile') || {}
  mobile.isAvailable = false
  mobile.BackHandler = scope.createBackHandler(mobile.BackHandler, reactive, dom, hot)
  namespaces.set('nsh/mobile', mobile)
  namespaces.set('nsh/android', Object.assign({}, mobile))
  namespaces.set('nsh/ios', Object.assign({}, mobile))
  namespaces.set('nsh', nsh)
  namespaces.set('nsh/web', webModule())
  namespaces.set('nsh:rt', dom.rt)
  namespaces.set('nsh:hot', { hot: hot.hot })
  for (const specifier of Object.keys(env.modules)) namespaces.set(specifier, env.modules[specifier])
  namespaces.set('nsh/i18n', i18n.api)
  namespaces.set('nsh/host', { host: nsh.host })
  namespaces.set('nsh/native', { nativeComponent: nsh.nativeComponent, nativeModule: nsh.nativeModule })
  namespaces.set('nsh/keymap', { keymap: nsh.keymap })
  namespaces.set('nsh/animated', animation.api)
  namespaces.set('nsh/gesture', { PanResponder: gestures.PanResponder })

  const processModule = namespaces.get('process')
  if (processModule) realm.process = processModule.default
  const bufferModule = namespaces.get('buffer')
  if (bufferModule) realm.Buffer = bufferModule.Buffer
  const cryptoModule = namespaces.get('crypto')
  if (cryptoModule) {
    for (const name of ['createHash', 'createHmac', 'randomBytes', 'randomInt', 'randomFill', 'randomFillSync', 'randomUUID']) {
      if (cryptoModule[name]) realm.crypto[name] = cryptoModule[name]
    }
  }

  await load.app(realm, (specifier) => {
    const namespace = namespaces.get(specifier)
    if (!namespace) throw new Error(`nsh: 小程序平台没有模块 ${specifier}`)
    return namespace
  })
  if (!running || engine.stopped) throw new Error(engine.panicked || 'nsh: 应用已停止')
  engine.markStarted()
  return { modules: namespaces }
}

module.exports = { startTsx }
