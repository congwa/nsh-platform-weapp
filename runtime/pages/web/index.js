// `openUrl` 打开的网页（weapp.json 的 webView）。域名要登记成业务域名。
Page({
  data: { url: '' },
  onLoad(query) {
    let { url = '' } = query
    try {
      url = decodeURIComponent(url)
    } catch (error) {
      // 没有编码过的地址照原样用。
    }
    this.setData({ url })
  },
})
