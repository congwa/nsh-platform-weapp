// `Sound` 和 `AudioPlayer`：微信的 InnerAudioContext。
'use strict'

const { ROOT_ID } = require('../view/nodes.js')
const { base64Decode } = require('../realm/encoding.js')

/** 微信同时存在的音频实例有上限，短音效最多同时放这么多个。 */
const MAX_VOICES = 10

const extensionOf = (src) => (/\.[a-z0-9]+$/i.exec(src) || ['.mp3'])[0]
/** 引擎给的声音只有内容：按开头的字节认格式。 */
function soundExtension(bytes) {
  const head = String.fromCharCode(...bytes.subarray(0, 12))
  if (head.startsWith('RIFF')) return '.wav'
  if (head.startsWith('OggS')) return '.ogg'
  if (head.slice(4, 8) === 'ftyp') return '.m4a'
  return bytes[0] === 0xff && (bytes[1] & 0xf6) === 0xf0 ? '.aac' : '.mp3'
}

function createAudio({ wx, engineOf, assets, temp }) {
  const sounds = new Map()
  const players = new Map()
  let voices = []
  const emit = (id, event, fields) => engineOf().event(ROOT_ID, 'onAudio', { id, event, ...fields })
  const make = (src, { volume = 1, rate = 1, loop = false } = {}) => {
    const context = wx.createInnerAudioContext()
    context.src = src
    context.volume = Math.min(1, Math.max(0, volume))
    context.playbackRate = Math.min(2, Math.max(0.5, rate))
    context.loop = !!loop
    return context
  }
  /** 播放地址：包内文件是路径；压成 `.br` 的先写成临时文件。 */
  const sourceOf = (src) => {
    if (!src.startsWith('asset:/')) return { src }
    const shown = assets.show(src)
    if (!shown.startsWith('data:')) return { src: shown }
    const file = temp.write(base64Decode(shown.slice(shown.indexOf(',') + 1)), extensionOf(src))
    return { src: file, file }
  }
  const endVoice = (voice) => {
    voices = voices.filter((v) => v !== voice)
    voice.context.destroy()
  }
  const load = (id, open, maxDuration) => {
    commands.audioUnload(id)
    let sound
    try {
      const { src, file, bytes } = open()
      sound = { src, file, ready: false }
      sounds.set(id, sound)
      const probe = make(src)
      const finish = (event, fields) => {
        probe.destroy()
        if (sounds.get(id) !== sound) return
        if (event === 'failed') commands.audioUnload(id)
        else sound.ready = true
        emit(id, event, fields)
      }
      let done = false
      probe.onCanplay(() => {
        if (done) return
        done = true
        // 时长在 canplay 之后才有值。
        setTimeout(() => {
          const duration = Number.isFinite(probe.duration) ? probe.duration : 0
          finish('loaded', { duration: maxDuration ? Math.min(duration, maxDuration) : duration, bytes, truncated: !!maxDuration && duration > maxDuration })
        }, 50)
      })
      probe.onError((error) => {
        if (done) return
        done = true
        finish('failed', { error: 'decode', message: (error && error.errMsg) || 'undecodable audio' })
      })
    } catch (error) {
      sounds.delete(id)
      emit(id, 'failed', { error: 'decode', message: String(error.message || error.errMsg || error) })
    }
  }

  const progress = (player) => emit(player.id, 'progress', { position: player.context.currentTime || 0, duration: durationOf(player) })
  const durationOf = ({ context }) => (Number.isFinite(context.duration) && context.duration > 0 ? context.duration : undefined)
  const quiet = (player) => {
    clearInterval(player.timer)
    player.timer = null
  }
  const open = (player) => {
    if (player.context) return player.context
    const context = (player.context = make((player.source || (player.source = sourceOf(player.src))).src, player.settings))
    const live = (f) => (arg) => players.get(player.id) === player && f(arg)
    const buffer = (on) => {
      if (!!player.buffering === on) return
      player.buffering = on
      emit(player.id, 'buffer', { buffering: on })
    }
    context.onCanplay(live(() => {
      buffer(false)
      if (player.loaded) return
      player.loaded = true
      setTimeout(live(() => emit(player.id, 'load', { duration: durationOf(player) })), 50)
    }))
    context.onPlay(live(() => {
      buffer(false)
      quiet(player)
      player.timer = setInterval(live(() => progress(player)), 250)
      emit(player.id, 'playing')
    }))
    context.onWaiting(live(() => buffer(true)))
    context.onPause(live(() => {
      quiet(player)
      progress(player)
      emit(player.id, 'paused')
    }))
    context.onEnded(live(() => {
      if (context.loop) return
      quiet(player)
      player.ended = true
      progress(player)
      emit(player.id, 'ended')
    }))
    context.onError(live((error) => {
      quiet(player)
      player.failed = true
      emit(player.id, 'failed', { error: /^https?:/i.test(player.src) ? 'network' : 'decode', message: (error && error.errMsg) || 'media error' })
    }))
    return context
  }
  const withPlayer = (f) => (id, ...args) => {
    const player = players.get(id)
    if (player) f(player, ...args)
  }

  const commands = {
    audioLoad: (id, base64, _type, maxDuration) =>
      load(id, () => {
        const bytes = base64Decode(base64)
        const file = temp.write(bytes, soundExtension(bytes))
        return { src: file, file, bytes: bytes.length }
      }, maxDuration),
    audioLoadUrl: (id, url, maxBytes, maxDuration) => load(id, () => ({ ...sourceOf(url), bytes: 0 }), maxDuration),
    audioPlay(id, volume, rate) {
      const sound = sounds.get(id)
      if (!sound || !sound.ready) return
      while (voices.length >= MAX_VOICES) endVoice(voices[0])
      const voice = { id, context: make(sound.src, { volume, rate }) }
      voices.push(voice)
      voice.context.onEnded(() => endVoice(voice))
      voice.context.onError(() => endVoice(voice))
      voice.context.play()
    },
    audioStop: (id) => voices.filter((v) => v.id === id).forEach(endVoice),
    audioUnload(id) {
      commands.audioStop(id)
      const sound = sounds.get(id)
      if (sound && sound.file) temp.remove(sound.file)
      sounds.delete(id)
    },
    playerOpen(id, src, volume, rate, loop) {
      commands.playerClose(id)
      players.set(id, { id, src, settings: { volume, rate, loop }, context: null, timer: null })
    },
    playerPreload: withPlayer((player) => open(player)),
    playerResume: withPlayer((player) => {
      if (player.failed) {
        player.context.destroy()
        player.context = null
        player.failed = player.loaded = false
      }
      const context = open(player)
      if (player.ended) {
        player.ended = false
        context.seek(0)
      }
      context.play()
    }),
    playerPause: withPlayer((player) => {
      if (!player.context || player.context.paused) emit(player.id, 'paused')
      else player.context.pause()
    }),
    playerSeek: withPlayer((player, position) => {
      open(player).seek(position)
      player.ended = false
      emit(player.id, 'progress', { position, duration: durationOf(player) })
    }),
    playerSet: withPlayer((player, volume, rate, loop) => {
      player.settings = { volume, rate, loop }
      if (!player.context) return
      player.context.volume = Math.min(1, Math.max(0, volume))
      player.context.playbackRate = Math.min(2, Math.max(0.5, rate))
      player.context.loop = !!loop
    }),
    playerClose: withPlayer((player) => {
      players.delete(player.id)
      quiet(player)
      if (player.context) player.context.destroy()
      if (player.source && player.source.file) temp.remove(player.source.file)
    }),
  }
  return {
    commands,
    stop() {
      for (const id of [...players.keys()]) commands.playerClose(id)
      for (const voice of [...voices]) endVoice(voice)
      for (const id of [...sounds.keys()]) commands.audioUnload(id)
    },
  }
}

module.exports = { createAudio }
