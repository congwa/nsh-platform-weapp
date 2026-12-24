// 引擎需要的环境：窗口、安全区、主题、语言、网络、前后台、键盘。
'use strict'

const NETWORKS = { wifi: 'wifi', '2g': 'cellular', '3g': 'cellular', '4g': 'cellular', '5g': 'cellular', none: 'none' }
const TAGS = { zh_CN: 'zh-CN', zh_TW: 'zh-TW', zh_HK: 'zh-HK', en: 'en-US' }
const RTL = /^(ar|fa|he|iw|ur|ps|sd|ug|yi)\b/

class Environment {
  /** @param changed 环境变了：`changed(what)`，what 是 size | theme | rest | pause */
  constructor(wx, config, changed) {
    this.wx = wx
    this.config = config
    this.changed = changed
    this.lifecycle = 'active'
    this.networkKind = 'unknown'
    this.keyboard = 0
    this.window = { width: 0, height: 0, pixelRatio: 1, dark: false, reduceMotion: false }
    this.listeners = []
    this.read()
  }

  read() {
    const { wx } = this
    const old = () => (this.system = this.system || wx.getSystemInfoSync())
    const win = wx.getWindowInfo ? wx.getWindowInfo() : old()
    const base = wx.getAppBaseInfo ? wx.getAppBaseInfo() : old()
    const device = wx.getDeviceInfo ? wx.getDeviceInfo() : old()
    Object.assign(this.window, {
      width: win.windowWidth,
      height: win.windowHeight,
      pixelRatio: win.pixelRatio || 1,
      dark: base.theme === 'dark',
    })
    this.info = win
    this.language = TAGS[base.language] || String(base.language || 'zh-CN').replace('_', '-')
    this.fontScale = this.config.followFontSize && base.fontSizeSetting ? Math.round((base.fontSizeSetting / 16) * 100) / 100 : 1
    this.device = device
    const shortest = Math.min(win.windowWidth, win.windowHeight)
    this.idiom = device.platform === 'windows' || device.platform === 'mac' ? 'desktop' : shortest >= 600 ? 'tablet' : 'phone'
  }

  /** `[上, 右, 下, 左]`，相对页面区域。系统导航栏在时，页面区域从它下面开始。 */
  insets() {
    const { info } = this
    const safe = info.safeArea
    if (!safe) return [0, 0, 0, 0]
    const custom = this.config.navigation === 'custom'
    const screenHeight = info.screenHeight || info.windowHeight
    const bottom = Math.max(0, screenHeight - safe.bottom)
    return [custom ? Math.max(0, safe.top) : 0, Math.max(0, (info.screenWidth || info.windowWidth) - safe.right), bottom, Math.max(0, safe.left)]
  }

  /** 右上角胶囊按钮的位置；自己画导航栏时要让开它。 */
  capsule() {
    try {
      const r = this.wx.getMenuButtonBoundingClientRect()
      return { left: r.left, top: r.top, width: r.width, height: r.height }
    } catch (error) {
      return null
    }
  }

  timeZone() {
    try {
      const zone = Intl.DateTimeFormat().resolvedOptions().timeZone
      if (zone) return zone
    } catch (error) {
      // 逻辑层没有 Intl：用固定偏移的时区名。
    }
    const hours = -new Date().getTimezoneOffset() / 60
    if (hours === 8) return 'Asia/Shanghai'
    if (hours === 0 || !Number.isInteger(hours)) return 'UTC'
    return `Etc/GMT${hours > 0 ? '-' : '+'}${Math.abs(hours)}`
  }

  toJSON() {
    const locale = this.language
    return {
      idiom: this.idiom,
      locale,
      languages: [locale],
      regional: { locale },
      rtl: RTL.test(locale),
      reduceMotion: this.window.reduceMotion,
      accentColor: null,
      fontScale: this.fontScale,
      uiScale: 1,
      pixelRatio: this.window.pixelRatio,
      safeArea: this.insets(),
      keyboard: this.keyboard,
      appleKeyboard: this.device.platform === 'ios' || this.device.platform === 'mac',
      host: true,
      lifecycle: this.lifecycle,
      network: { kind: this.networkKind, expensive: this.networkKind === 'cellular', constrained: false },
      timeZone: this.timeZone(),
      screenColor: false,
      clipboardWriteResult: true,
      notifications: false,
      mediaSession: false,
      audio: true,
      shaders: false,
    }
  }

  listen() {
    const { wx } = this
    const on = (name, listener) => {
      if (typeof wx[`on${name}`] !== 'function') return
      wx[`on${name}`](listener)
      this.listeners.push([`off${name}`, listener])
    }
    on('WindowResize', () => {
      this.read()
      this.changed('size')
    })
    on('ThemeChange', ({ theme }) => {
      this.window.dark = theme === 'dark'
      this.changed('theme')
    })
    on('NetworkStatusChange', ({ networkType, isConnected }) => {
      this.networkKind = isConnected === false ? 'none' : NETWORKS[networkType] || 'unknown'
      this.changed('rest')
    })
    if (this.config.keyboard === 'resize') {
      on('KeyboardHeightChange', ({ height }) => {
        this.keyboard = height
        this.changed('rest')
      })
    }
    on('AppShow', () => {
      this.lifecycle = 'active'
      this.changed('rest')
    })
    on('AppHide', () => {
      this.lifecycle = 'background'
      this.changed('rest')
    })
    if (wx.getNetworkType) {
      wx.getNetworkType({
        success: ({ networkType }) => {
          this.networkKind = NETWORKS[networkType] || 'unknown'
          this.changed('rest')
        },
      })
    }
  }

  stop() {
    for (const [name, listener] of this.listeners.splice(0)) if (typeof this.wx[name] === 'function') this.wx[name](listener)
  }
}

module.exports = { Environment }
