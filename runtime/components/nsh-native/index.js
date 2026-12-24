// 应用用 `nativeComponent(名字)` 放进来的小程序组件（weapp.json 的 `components`）。
// 组件收到 `props` 和 `command`，用 `triggerEvent('event', { name, data })` 发事件，
// 用 `triggerEvent('size', { width, height })` 报告自己的大小。
Component({
  options: { virtualHost: true },
  properties: { name: String, props: Object, command: Object },
  methods: {
    onEvent(e) {
      this.triggerEvent('native', e.detail)
    },
    onSize(e) {
      this.triggerEvent('size', e.detail)
    },
  },
})
