// 包内文件、内存图片、字体和引擎数据。
// 微信只打包白名单里的文件类型，其余的由打包命令压成 `.br`（`config.assets` 的 `br`）。
'use strict'

const { base64Encode, base64Decode, utf8Decode, utf8Encode } = require('../realm/encoding.js')

const TYPES = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml', bmp: 'image/bmp', ico: 'image/x-icon', avif: 'image/avif' }
/** 类型 → 扩展名：`<image>` 按扩展名认本地文件。 */
const EXTENSIONS = { 'image/jpeg': '.jpg', 'image/svg+xml': '.svg', 'image/x-icon': '.ico', ...Object.fromEntries(['png', 'gif', 'webp', 'bmp', 'avif'].map((x) => [`image/${x}`, `.${x}`])) }
const typeOf = (path) => TYPES[(/\.([a-z0-9]+)$/i.exec(path) || ['', ''])[1].toLowerCase()] || 'application/octet-stream'
const dataUrl = (type, bytes) => `data:${type};base64,${base64Encode(bytes)}`

/** 高倍图：`logo.png` 可能只有 `logo@2x.png`。 */
const VARIANT = /^(.*?)(\.[^./]+)$/

/** @param loadPack 下载放引擎数据的分包，没有分包时不给 */
function createAssets(wx, config, loadPack) {
  const fs = wx.getFileSystemManager()
  const cache = new Map()
  const entryOf = (path) => {
    const own = config.assets[path]
    if (own) return own
    const m = VARIANT.exec(path)
    for (const scale of ['@2x', '@3x', '@1x']) if (m && config.assets[m[1] + scale + m[2]]) return config.assets[m[1] + scale + m[2]]
    return null
  }
  const nameOf = (uri) => uri.replace(/^(asset:)?\/*/, '')
  const readEntry = (entry) =>
    new Uint8Array(entry.br ? fs.readCompressedFileSync({ filePath: entry.path, compressionAlgorithm: 'br' }) : fs.readFileSync(entry.path))
  const read = (uri) => {
    const path = nameOf(uri)
    const entry = entryOf(path)
    if (!entry) return null
    try {
      return readEntry(entry)
    } catch (error) {
      console.error('[nsh] 读不到包内文件', path, error)
      return null
    }
  }
  return {
    /** `asset:/…` 或相对 `assets/` 的路径；没有时返回 null。 */
    read,
    /** 引擎要的地址；`asset:/` 由平台自己读，原样返回。 */
    url: (uri) => uri,
    /** 视图层能显示的地址。 */
    show(uri) {
      if (!uri || !uri.startsWith('asset:/')) return uri
      const path = nameOf(uri)
      const entry = entryOf(path)
      if (!entry) return ''
      if (!entry.br) return entry.path
      if (!cache.has(path)) cache.set(path, dataUrl(typeOf(path), readEntry(entry)))
      return cache.get(path)
    },
    text(uri) {
      const bytes = read(uri)
      return bytes && utf8Decode(bytes)
    },
    data: {
      load(name) {
        const path = config.data[name]
        if (!path) return Promise.reject(new Error('打包时没有放进来（weapp.json 的 data）'))
        // 数据单独成分包时先下载分包。
        return Promise.resolve(loadPack && loadPack()).then(
          () =>
            new Promise((resolve, reject) => {
              fs.readCompressedFile({ filePath: path, compressionAlgorithm: 'br', success: (res) => resolve(new Uint8Array(res.data)), fail: reject })
            }),
        )
      },
    },
  }
}

/** 更大的图片写成文件再显示：微信一次 `setData` 最多 1 MB。 */
const INLINE_LIMIT = 64 * 1024
/** 画布每帧都可能重画，写文件比较慢：只有接近上限的才写。 */
const SNAPSHOT_LIMIT = 512 * 1024

function createImages(assets, temp) {
  /** 引擎给的内存图片：键是 `data:<类型>;nsh-key=…`。 */
  const inline = new Map()
  const colored = new Map()
  /** 包内图片的 data URL，给样式用。 */
  const embedded = new Map()
  const svgText = (uri) => {
    const own = inline.get(uri)
    if (own) return own.svg
    if (uri.startsWith('asset:/') && /\.svg$/i.test(uri)) return assets.text(uri)
    return null
  }
  /** 画布写成的文件。 */
  const snapshots = new Set()
  return {
    /** 画布的内容 → 能显示的地址；`old` 是它上一次的地址。 */
    snapshot(url, old) {
      let next = url
      if (url.length > SNAPSHOT_LIMIT) {
        try {
          next = temp.write(base64Decode(url.slice(url.indexOf(',') + 1)), '.png')
          snapshots.add(next)
        } catch (error) {
          // 存储满了：仍用 data URL。
        }
      }
      if (old) this.discard(old)
      return next
    },
    discard(url) {
      if (snapshots.delete(url)) temp.remove(url)
    },
    put(uri, bytes) {
      const type = uri.startsWith('data:') ? uri.slice(5, uri.indexOf(';')) : ''
      const svg = type === 'image/svg+xml' ? utf8Decode(bytes) : null
      this.release(uri)
      let url = null
      let file = null
      if (bytes.length > INLINE_LIMIT) {
        try {
          url = file = temp.write(bytes, EXTENSIONS[type] || '.png')
        } catch (error) {
          // 存储满了：仍用 data URL。
        }
      }
      inline.set(uri, { url: url || dataUrl(type || 'application/octet-stream', bytes), type, file, svg })
    },
    release(uri) {
      const own = inline.get(uri)
      if (own && own.file) temp.remove(own.file)
      inline.delete(uri)
      for (const key of [...colored.keys()]) if (key.startsWith(uri + '\n')) colored.delete(key)
    },
    /** 图片地址；`color` 写进 SVG 的 `currentColor`（图片里的 SVG 看不到外面的颜色）。 */
    source(uri, color) {
      if (!uri) return ''
      if (color) {
        const key = `${uri}\n${color}`
        if (!colored.has(key)) {
          const svg = svgText(uri)
          if (svg) {
            colored.set(key, dataUrl('image/svg+xml', utf8Encode(svg.replace(/currentColor/gi, color))))
          }
        }
        if (colored.has(key)) return colored.get(key)
      }
      const own = inline.get(uri)
      return own ? own.url : assets.show(uri)
    },
    /** 样式里能用的地址：包内文件换成 data URL。 */
    embed(uri, color) {
      const shown = this.source(uri, color)
      const own = inline.get(uri)
      if (own && own.file && shown === own.file) return own.data || (own.data = dataUrl(own.type, temp.read(own.file)))
      if (!uri || !uri.startsWith('asset:/') || shown.startsWith('data:')) return shown
      if (!embedded.has(uri)) {
        const bytes = assets.read(uri)
        embedded.set(uri, bytes ? dataUrl(typeOf(uri), bytes) : '')
      }
      return embedded.get(uri)
    },
  }
}

function createFonts(wx, text, log) {
  let pending = 0
  let changed = null
  const done = () => {
    pending--
    if (pending > 0 || !changed) return
    text.reset()
    const notify = changed
    changed = null
    notify()
  }
  return {
    register(family, bytes, weight, maxWeight, italic, loaded) {
      if (typeof wx.loadFontFace !== 'function') return
      pending++
      changed = loaded
      const magic = String.fromCharCode(...bytes.subarray(0, 4))
      const type = magic === 'wOFF' ? 'woff' : magic === 'wOF2' ? 'woff2' : magic === 'OTTO' ? 'otf' : 'ttf'
      wx.loadFontFace({
        global: true,
        family,
        source: `url("data:font/${type};base64,${base64Encode(bytes)}")`,
        scopes: ['webview', 'native'],
        desc: { weight: maxWeight > weight ? `${weight} ${maxWeight}` : String(weight), style: italic ? 'italic' : 'normal' },
        fail: (error) => log('warn', `字体 ${family} 没有装上：${error && error.errMsg}`),
        complete: done,
      })
    },
  }
}

module.exports = { createAssets, createImages, createFonts, dataUrl, typeOf }
