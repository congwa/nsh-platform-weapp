// wasm 导入的宿主函数（官方 `crates/nsh-platform-web/web/nsh.js` 的 `imports`）。
// 这里只搬运参数，能力都在 `ports` 里。
'use strict'

const { utf8Encode } = require('../realm/encoding.js')
const { URL } = require('../realm/url.js')

const messageOf = (error) => String((error && (error.message || error.errMsg)) || error)

function hostFunctions(engine) {
  const { ports } = engine
  const text = (p, l) => engine.memory.text(p, l)
  const bytes = (p, l) => engine.memory.bytes(p, l)
  const buffer = () => engine.memory.exports.memory.buffer
  /** 同步操作：成功 1，失败 0，说明交给 `reply`。 */
  const attempt = (f, reply) => {
    try {
      const value = f()
      if (typeof value === 'string') engine.memory.with([value], reply)
      return 1
    } catch (error) {
      engine.memory.with([messageOf(error)], reply)
      return 0
    }
  }
  const storage = (f) => attempt(f, (p, l) => engine.wasm.nsh_storage_reply(p, l))
  const socket = (f) =>
    attempt(() => {
      f()
    }, (p, l) => engine.wasm.nsh_websocket_reply(p, l))

  const nsh = {
    now_ms: () => ports.now(),
    date_now_ms: () => Date.now(),
    local_offset: (ms) => -60 * new Date(Number(ms)).getTimezoneOffset(),
    time_zone: (p, cap) => engine.memory.fill(p, cap, utf8Encode(ports.timeZone())),

    submit: (p, l) => ports.view.submit(JSON.parse(text(p, l))),
    request_pump: () => engine.requestPump(),
    request_frame: () => engine.requestFrame(),

    measure_text: (fp, fl, tp, tl) => ports.text.width(text(fp, fl), text(tp, tl)),
    measure_numeric_text: (fp, fl, np, nl, ep, el, tp, tl) => ports.text.width(text(fp, fl), text(tp, tl), text(np, nl)),
    measure_text_batch(stylesPtr, stylesLen, stylePtr, styleCount, textPtr, textLen, itemPtr, itemCount, outPtr) {
      const styles = new Uint32Array(buffer(), stylePtr >>> 0, styleCount * 6)
      const items = new Uint32Array(buffer(), itemPtr >>> 0, itemCount * 3)
      const at = (base, i) => text((base >>> 0) + styles[i], styles[i + 1])
      const fonts = []
      const widths = new Float32Array(itemCount)
      for (let i = 0; i < itemCount; i++) {
        const s = items[i * 3]
        const style = fonts[s] || (fonts[s] = [at(stylesPtr, s * 6), at(stylesPtr, s * 6 + 2)])
        widths[i] = ports.text.width(style[0], text((textPtr >>> 0) + items[i * 3 + 1], items[i * 3 + 2]), style[1])
      }
      new Float32Array(buffer(), outPtr >>> 0, itemCount).set(widths)
    },
    text_cluster_boxes(fp, fl, np, nl, ep, el, spacing, wordSpacing, tp, tl, rangePtr, outPtr, count, rtl) {
      const ranges = Array.from(new Uint32Array(buffer(), rangePtr >>> 0, count * 2))
      const out = ports.text.clusters(text(fp, fl), text(np, nl), spacing, wordSpacing, text(tp, tl), ranges, !!rtl)
      new Float32Array(buffer(), outPtr >>> 0, count * 2).set(out)
    },
    font_ascent: (p, l) => ports.text.metrics(text(p, l))[0],
    font_descent: (p, l) => ports.text.metrics(text(p, l))[1],
    font_x_height: (p, l) => ports.text.metrics(text(p, l))[2],
    register_font: (fp, fl, dp, dl, weight, maxWeight, italic) =>
      ports.fonts.register(text(fp, fl), bytes(dp, dl).slice(), weight, maxWeight, !!italic, () => engine.call((w) => w.nsh_fonts_loaded())),

    image_bytes: (up, ul, dp, dl) => ports.images.put(text(up, ul), bytes(dp, dl).slice()),
    release_image: (p, l) => ports.images.release(text(p, l)),

    log(level, p, l) {
      ports.log(level <= 1 ? 'error' : level === 2 ? 'warn' : 'log', text(p, l))
    },
    report_error: (p, l) => ports.report(new Error(text(p, l)), false),
    report_panic(p, l) {
      engine.panicked = text(p, l)
    },

    read_asset(p, l) {
      const data = ports.assets.read(text(p, l))
      if (!data) return 0
      engine.memory.with([data], (dp, dl) => engine.wasm.nsh_asset_bytes(dp, dl))
      return 1
    },
    asset_url: (up, ul, p, cap) => engine.memory.fill(p, cap, utf8Encode(ports.assets.url(text(up, ul)))),
    parse_url(ip, il, bp, bl, p, cap) {
      let status = 0
      let result
      try {
        result = new URL(text(ip, il), bl ? text(bp, bl) : undefined).href
      } catch (error) {
        status = 1
        result = messageOf(error)
      }
      const encoded = utf8Encode(result)
      const out = new Uint8Array(encoded.length + 1)
      out[0] = status
      out.set(encoded, 1)
      return engine.memory.fill(p, cap, out)
    },
    load_data: (p, l) => loadData(engine, text(p, l)),

    storage_load: (pp, pl) => storage(() => JSON.stringify(ports.storage.entries(text(pp, pl)))),
    storage_set: (pp, pl, kp, kl, vp, vl) => storage(() => ports.storage.set(text(pp, pl) + text(kp, kl), text(vp, vl))),
    storage_remove: (pp, pl, kp, kl) => storage(() => ports.storage.remove(text(pp, pl) + text(kp, kl))),
    storage_clear: (pp, pl) => storage(() => ports.storage.clear(text(pp, pl))),

    fetch_start: (id, mp, ml, up, ul, hp, hl, bp, bl, kind, follow) =>
      ports.network.start(id, {
        method: text(mp, ml),
        url: text(up, ul),
        headers: JSON.parse(text(hp, hl)),
        body: kind === 1 ? bytes(bp, bl).slice() : null,
        streamed: kind === 2,
        follow: follow !== 0,
      }),
    fetch_send: (id, p, l) => ports.network.send(id, bytes(p, l).slice()),
    fetch_finish: (id) => ports.network.finish(id),
    fetch_pause: (id, paused) => ports.network.pause(id, paused !== 0),
    fetch_cancel: (id) => ports.network.cancel(id),

    websocket_start: (id, p, l) => socket(() => ports.sockets.start(id, JSON.parse(text(p, l)))),
    websocket_send: (id, p, l, binary) => socket(() => ports.sockets.send(id, binary ? bytes(p, l).slice() : text(p, l))),
    websocket_close: (id, code, p, l) => socket(() => ports.sockets.close(id, code, text(p, l))),
    websocket_buffered: (id) => ports.sockets.buffered(id),
    websocket_pause: (id, paused) => ports.sockets.pause(id, paused !== 0),
    websocket_cancel: (id) => ports.sockets.cancel(id),

    filesystem_start(id, p, l, bp, bl) {
      ports.files.start(id, JSON.parse(text(p, l)), bytes(bp, bl).slice())
    },
    filesystem_cancel: (id) => ports.files.cancel(id),
  }
  return {
    nsh,
    env: {
      /** Rust 的随机数（getrandom）：成功 0，失败 -1。 */
      __nsh_random_fill(p, l) {
        try {
          ports.random(bytes(p, l))
          return 0
        } catch (error) {
          return -1
        }
      },
    },
    nsh_browser: {
      value: (...args) => {
        if (!engine.browserValue) throw new Error('nsh: 应用还没有启动')
        return engine.browserValue(...args)
      },
    },
  }
}

/** 引擎按需要的数据：语法、公式、表情，或一个要打开的开关。 */
function loadData(engine, name) {
  const gated = /^(part|feature|ui_set):(.+)$/.exec(name)
  // 调用还在 wasm 里，回复放到下一轮。
  Promise.resolve().then(() => {
    const open = (gate) => {
      if (engine.exports[gate]) engine.call((w) => void w[gate]())
    }
    if (gated) {
      const gate = `nsh_${gated[1]}_${gated[2]}`
      if (!engine.exports[gate]) engine.ports.log('warn', `这个包没有 ${name}`)
      open(gate)
      engine.send([gate], (w, p, l) => w.nsh_after_gate(p, l))
      return
    }
    open(`nsh_feature_${name}`)
    const answer = (data) => engine.send([name, data || new Uint8Array(0)], (w, np, nl, dp, dl) => w.nsh_data(np, nl, dp, dl, data ? 1 : 0))
    engine.ports.data.load(name).then(answer, (error) => {
      engine.ports.log('warn', `没有读到 ${name} 数据：${messageOf(error)}`)
      answer(null)
    })
  })
}

module.exports = { hostFunctions, messageOf }
