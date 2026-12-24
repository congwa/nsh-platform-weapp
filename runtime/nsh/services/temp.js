// 临时文件：太大、不适合用 `setData` 传的图片，和只能按路径播放的声音。
// 放在用户目录的 `nsh-tmp` 里，应用启动时清掉上次留下的。
'use strict'

const { bytesOf } = require('../realm/encoding.js')
const { bufferOf } = require('../realm/fetch.js')

function createTemp(wx) {
  const fs = wx.getFileSystemManager()
  const dir = `${wx.env.USER_DATA_PATH}/nsh-tmp`
  let ready = false
  let serial = 0
  const prepare = () => {
    if (ready) return
    try {
      fs.rmdirSync(dir, true)
    } catch (error) {
      // 第一次运行，没有这个目录。
    }
    fs.mkdirSync(dir, true)
    ready = true
  }
  return {
    /** 写一个新文件，返回路径。`extension` 带点。 */
    write(bytes, extension) {
      prepare()
      const path = `${dir}/${++serial}${extension}`
      fs.writeFileSync(path, bufferOf(bytes))
      return path
    },
    read: (path) => bytesOf(fs.readFileSync(path)),
    remove(path) {
      try {
        fs.unlinkSync(path)
      } catch (error) {
        // 已经没有了。
      }
    },
  }
}

module.exports = { createTemp }
