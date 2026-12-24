// 官方 wasm 只改导出表：iOS 的 WXWebAssembly 不支持导出 Global，
// 引擎主模块里的 Global 和 Table 导出只给拆出去的 side module 用，这里都不要。
// 其余字节不动。

function leb(bytes, at) {
  let value = 0
  let shift = 0
  for (;;) {
    const b = bytes[at++]
    value += (b & 0x7f) * 2 ** shift
    if (!(b & 0x80)) return [value, at]
    shift += 7
  }
}

function encode(value) {
  const out = []
  do {
    const b = value & 0x7f
    value >>>= 7
    out.push(value ? b | 0x80 : b)
  } while (value)
  return out
}

function sections(wasm) {
  if (wasm.readUInt32LE(0) !== 0x6d736100) throw new Error('不是 wasm 文件')
  const out = []
  for (let at = 8; at < wasm.length; ) {
    const id = wasm[at]
    const [size, body] = leb(wasm, at + 1)
    out.push({ id, start: at, body, end: body + size })
    at = body + size
  }
  return out
}

const KEEP = new Set([0, 2]) // 函数、内存

export function stripExports(wasm) {
  const section = sections(wasm).find((s) => s.id === 7)
  if (!section) throw new Error('wasm 没有导出')
  let [count, at] = leb(wasm, section.body)
  const kept = []
  const removed = []
  for (let i = 0; i < count; i++) {
    const start = at
    const [length, name] = leb(wasm, at)
    const kind = wasm[name + length]
    const [, end] = leb(wasm, name + length + 1)
    at = end
    if (KEEP.has(kind)) kept.push(wasm.subarray(start, end))
    else removed.push(wasm.subarray(name, name + length).toString())
  }
  if (!removed.length) return { wasm, removed }
  const body = Buffer.concat([Buffer.from(encode(kept.length)), ...kept])
  return {
    wasm: Buffer.concat([wasm.subarray(0, section.start), Buffer.from([7, ...encode(body.length)]), body, wasm.subarray(section.end)]),
    removed,
  }
}

/** 参数或返回值里有 i64 的导入函数：旧系统的 JS 引擎传不了。 */
function wideImports(wasm) {
  const all = sections(wasm)
  const types = []
  const typeSection = all.find((s) => s.id === 1)
  let [count, at] = leb(wasm, typeSection.body)
  for (let i = 0; i < count; i++) {
    if (wasm[at++] !== 0x60) return []
    let wide = false
    for (let part = 0; part < 2; part++) {
      let n
      ;[n, at] = leb(wasm, at)
      for (let k = 0; k < n; k++) if (wasm[at++] === 0x7e) wide = true
    }
    types.push(wide)
  }
  const out = []
  ;[count, at] = leb(wasm, all.find((s) => s.id === 2).body)
  for (let i = 0; i < count; i++) {
    const names = []
    for (let k = 0; k < 2; k++) {
      const [length, start] = leb(wasm, at)
      names.push(wasm.subarray(start, start + length).toString())
      at = start + length
    }
    if (wasm[at++] !== 0) return out
    let type
    ;[type, at] = leb(wasm, at)
    if (types[type]) out.push(names.join('.'))
  }
  return out
}

export function inspect(wasm) {
  const module = new WebAssembly.Module(wasm)
  return {
    gates: WebAssembly.Module.exports(module).map((e) => e.name).filter((name) => /^nsh_(part|std|feature|ui_set)_/.test(name)),
    imports: WebAssembly.Module.imports(module).map((i) => [i.module, i.name, i.kind]),
    wide: wideImports(wasm),
  }
}
