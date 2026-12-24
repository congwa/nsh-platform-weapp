// `fs/promises` 的后端：`wx.env.USER_DATA_PATH` 下每个应用一个目录，上限 200 MB。
'use strict'

const { utf8Encode, bytesOf } = require('../realm/encoding.js')
const { bufferOf } = require('../realm/fetch.js')

const fault = (code, message = code) => Object.assign(new Error(message), { code })

/** 微信的错误文本 → errno 名。 */
function codeOf(error) {
  if (error.code && typeof error.code === 'string') return error.code
  const text = String(error.errMsg || error.message || error)
  if (/no such file|not found|not exist/i.test(text)) return 'ENOENT'
  if (/already exists/i.test(text)) return 'EEXIST'
  if (/not empty/i.test(text)) return 'ENOTEMPTY'
  if (/permission denied|not permitted/i.test(text)) return 'EACCES'
  if (/maximum size|storage limit|exceeded/i.test(text)) return 'ENOSPC'
  if (/illegal operation on a directory/i.test(text)) return 'EISDIR'
  if (/not a directory/i.test(text)) return 'ENOTDIR'
  return 'EIO'
}

function createFiles(wx, engineOf) {
  const running = new Set()
  const fs = wx.getFileSystemManager()
  const execute = (request, bytes) => {
    const root = `${wx.env.USER_DATA_PATH}/nsh-files/${encodeURIComponent(request.namespace || 'app')}`
    const real = (path) => {
      const parts = path.split('/').filter(Boolean)
      if (parts.some((p) => p === '.' || p === '..' || p.includes('\\'))) throw fault('EACCES')
      return [root, ...parts].join('/')
    }
    const exists = (path) => {
      try {
        fs.accessSync(path)
        return true
      } catch (error) {
        return false
      }
    }
    if (!exists(root)) fs.mkdirSync(root, true)
    const path = real(request.path)
    const isDir = (p) => fs.statSync(p).isDirectory()
    const need = () => {
      if (!exists(path)) throw fault('ENOENT')
    }
    switch (request.op) {
      case 'exists':
        return { kind: 'exists', value: exists(path) }
      case 'mkdir':
        if (path === root || exists(path)) {
          if (request.recursive && isDir(path)) return {}
          throw fault('EEXIST')
        }
        fs.mkdirSync(path, !!request.recursive)
        return {}
      case 'write':
        if (path === root || (exists(path) && isDir(path))) throw fault('EISDIR')
        fs.writeFileSync(path, bufferOf(bytes))
        return {}
      case 'read': {
        need()
        if (isDir(path)) throw fault('EISDIR')
        if (fs.statSync(path).size > request.maxBytes) throw fault('EFBIG', 'File exceeds the configured read limit')
        return { kind: 'bytes', bytes: bytesOf(fs.readFileSync(path)) }
      }
      case 'entries': {
        need()
        if (!isDir(path)) throw fault('ENOTDIR')
        const names = fs.readdirSync(path)
        if (names.length > request.maxEntries || names.reduce((n, x) => n + utf8Encode(x).length, 0) > request.maxNameBytes) {
          throw fault('EFBIG', 'Directory exceeds the configured listing limit')
        }
        return { kind: 'entries', entries: names.map((name) => ({ name, directory: isDir(`${path}/${name}`) })) }
      }
      case 'stat': {
        need()
        const stat = fs.statSync(path)
        const directory = stat.isDirectory()
        return { kind: 'metadata', file: !directory, directory, size: directory ? 0 : stat.size, mtime: (stat.lastModifiedTime || 0) * 1000 }
      }
      case 'readlink':
        throw fault('EINVAL')
      case 'unlink':
        need()
        if (isDir(path)) throw fault('EISDIR')
        fs.unlinkSync(path)
        return {}
      case 'rmdir':
        need()
        if (path === root) throw fault('EBUSY')
        if (!isDir(path)) throw fault('ENOTDIR')
        if (fs.readdirSync(path).length) throw fault('ENOTEMPTY')
        fs.rmdirSync(path, false)
        return {}
      case 'rename': {
        need()
        const to = real(request.to)
        if (path === root || to === root) throw fault('EBUSY')
        if (path === to) return {}
        if (exists(to)) {
          if (isDir(to) && !isDir(path)) throw fault('EISDIR')
          if (!isDir(to) && isDir(path)) throw fault('ENOTDIR')
          if (isDir(to)) {
            if (fs.readdirSync(to).length) throw fault('ENOTEMPTY')
            fs.rmdirSync(to, false)
          } else fs.unlinkSync(to)
        }
        fs.renameSync(path, to)
        return {}
      }
      default:
        throw fault('ENOTSUP')
    }
  }
  return {
    start(id, request, bytes) {
      running.add(id)
      setTimeout(() => {
        if (!running.delete(id)) return
        let reply
        let data = new Uint8Array(0)
        try {
          reply = execute(request, bytes)
          if (reply.bytes) data = reply.bytes
          delete reply.bytes
        } catch (error) {
          reply = { error: String(error.message || error.errMsg || error), code: codeOf(error), syscall: request.op, path: request.path }
        }
        engineOf().send([JSON.stringify(reply), data], (w, p, l, bp, bl) => w.nsh_filesystem_reply(id, p, l, bp, bl))
      }, 0)
    },
    cancel: (id) => running.delete(id),
    stop: () => running.clear(),
  }
}

module.exports = { createFiles }
