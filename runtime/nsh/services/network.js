// 引擎自己发的请求（图片、Rust 应用的 fetch、资源下载）和 WebSocket。
// 域名要在微信公众平台的「服务器域名」里登记。
'use strict'

const { httpRequest, joinBytes } = require('../realm/fetch.js')

const MAX_MESSAGE = 8 * 1024 * 1024

function createNetwork(wx, engineOf) {
  const requests = new Map()
  const report = (id, request, f) => {
    if (requests.get(id) !== request) return
    if (request.paused || request.held.length) request.held.push(f)
    else f(engineOf())
  }
  const run = (id, request, options, body) => {
    const engine = engineOf()
    const finish = () => requests.delete(id)
    if (options.url.startsWith('asset:/')) {
      const data = engine.ports.assets.read(options.url.slice(7).replace(/^\/+/, ''))
      Promise.resolve().then(() => {
        report(id, request, (e) => {
          if (!data) e.send([`没有文件 ${options.url}`], (w, p, l) => w.nsh_fetch_failed(id, p, l))
          else {
            e.send([options.url, '', '[]'], (w, up, ul, tp, tl, hp, hl) => w.nsh_fetch_head(id, 200, up, ul, tp, tl, hp, hl, 0))
            e.send([data], (w, p, l) => w.nsh_fetch_data(id, p, l))
            e.call((w) => w.nsh_fetch_end(id))
          }
          finish()
        })
      })
      return
    }
    request.cancel = httpRequest(wx, { ...options, body }, {
      stream: true,
      head: (status, headers) =>
        report(id, request, (e) =>
          e.send([options.url, '', JSON.stringify(headers)], (w, up, ul, tp, tl, hp, hl) => w.nsh_fetch_head(id, status, up, ul, tp, tl, hp, hl, 0)),
        ),
      data: (bytes) => report(id, request, (e) => e.send([bytes], (w, p, l) => w.nsh_fetch_data(id, p, l))),
      end: () =>
        report(id, request, (e) => {
          e.call((w) => w.nsh_fetch_end(id))
          finish()
        }),
      fail: (message) =>
        report(id, request, (e) => {
          e.send([`${options.method} ${options.url} 失败：${message}`], (w, p, l) => w.nsh_fetch_failed(id, p, l))
          finish()
        }),
    })
  }
  return {
    start(id, options) {
      const request = { paused: false, held: [], cancel: null, chunks: options.streamed ? [] : null, options }
      requests.set(id, request)
      if (options.streamed) engineOf().call((w) => w.nsh_fetch_body_wanted(id))
      else run(id, request, options, options.body)
    },
    send(id, chunk) {
      const request = requests.get(id)
      if (!request || !request.chunks) return
      request.chunks.push(chunk)
      engineOf().call((w) => w.nsh_fetch_body_wanted(id))
    },
    finish(id) {
      const request = requests.get(id)
      if (!request || !request.chunks) return
      const body = joinBytes(request.chunks)
      request.chunks = null
      run(id, request, request.options, body)
    },
    pause(id, paused) {
      const request = requests.get(id)
      if (!request) return
      request.paused = paused
      if (paused) return
      setTimeout(() => {
        while (!request.paused && request.held.length && requests.get(id) === request) request.held.shift()(engineOf())
      }, 0)
    },
    cancel(id) {
      const request = requests.get(id)
      requests.delete(id)
      if (request && request.cancel) request.cancel()
    },
    stop() {
      for (const id of [...requests.keys()]) this.cancel(id)
    },
  }
}

function createSockets(WebSocket, engineOf) {
  const sockets = new Map()
  const cancel = (id) => {
    const item = sockets.get(id)
    if (!item) return
    sockets.delete(id)
    item.socket.onopen = item.socket.onmessage = item.socket.onerror = item.socket.onclose = null
    item.socket.close()
  }
  return {
    start(id, { url, protocols }) {
      const socket = new WebSocket(url, protocols)
      socket.binaryType = 'arraybuffer'
      const item = { socket, paused: false, held: [] }
      sockets.set(id, item)
      item.report = (kind, value, code = 0, clean = false) => {
        if (sockets.get(id) !== item) return
        const size = typeof value === 'string' ? value.length : value.byteLength
        if (size > MAX_MESSAGE) {
          engineOf().send(['WebSocket message exceeds the 8 MiB limit'], (w, p, l) => {
            w.nsh_websocket_event(id, 3, p, l, 0, 0)
            return w.nsh_websocket_event(id, 4, p, l, 1009, 0)
          })
          cancel(id)
          return
        }
        engineOf().send([value], (w, p, l) => w.nsh_websocket_event(id, kind, p, l, code, clean ? 1 : 0))
      }
      const deliver = (...event) => {
        if (item.paused || item.held.length) item.held.push(event)
        else item.report(...event)
      }
      socket.onopen = () => deliver(0, socket.protocol)
      socket.onmessage = ({ data }) => deliver(typeof data === 'string' ? 1 : 2, typeof data === 'string' ? data : new Uint8Array(data))
      socket.onerror = (event) => deliver(3, event.message || 'WebSocket failed')
      socket.onclose = (event) => deliver(4, event.reason, event.code, event.wasClean)
    },
    send(id, data) {
      const item = sockets.get(id)
      if (!item) throw new Error('WebSocket is closed')
      item.socket.send(data)
    },
    close(id, code, reason) {
      const item = sockets.get(id)
      if (item) item.socket.close(code || 1000, reason)
    },
    buffered(id) {
      const item = sockets.get(id)
      return item ? item.socket.bufferedAmount : 0
    },
    pause(id, paused) {
      const item = sockets.get(id)
      if (!item) return
      item.paused = paused
      if (paused) return
      setTimeout(() => {
        while (!item.paused && item.held.length && sockets.get(id) === item) item.report(...item.held.shift())
      }, 0)
    },
    cancel,
    stop() {
      for (const id of [...sockets.keys()]) cancel(id)
    },
  }
}

module.exports = { createNetwork, createSockets }
