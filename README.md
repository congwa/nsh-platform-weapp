# nsh-platform-weapp

[Native Shell](https://github.com/longbridge/nsh)（nsh）的微信小程序平台：现有的 TSX 应用不改界面代码，用 `nsh package --target weapp` 生成小程序工程。

`nsh/base` 的组件不用重写。界面由官方的引擎（wasm）计算和排版，本项目负责把结果显示成小程序的页面，把触摸和微信的能力交回引擎。

## 使用

需要 Node 22 以上、nsh 0.12.0（其他版本见[版本](#版本)），基础库 2.21.1 以上，以及[微信开发者工具](https://developers.weixin.qq.com/miniprogram/dev/devtools/download.html)。

```sh
curl -fsSL https://nsh.dev/install.sh | NSH_VERSION=v0.12.0 sh   # 不指定版本时装的是最新版
npm i -g nsh-platform-weapp@0.12

cd my-app
nsh package --target weapp --out dist   # 生成小程序工程，用微信开发者工具打开 dist
nsh run --target weapp                  # 生成并打开开发者工具
nsh dev --target weapp                  # 同上，源码变化时重新生成
nsh test --target weapp                 # 用 nsh 的无界面引擎运行应用的测试
```

开发者工具要在“设置 → 安全”里打开服务端口。命令行工具不在默认位置时，用 `WECHAT_DEVTOOLS_CLI` 指定。

## 版本

版本号的前两位和对应的官方 nsh 相同，第三位由本项目自己递增，不一定等于官方的第三位。每个版本对照的官方提交写在 [Release](https://github.com/congwa/nsh-platform-weapp/releases) 里。

| 本项目 | 能用的官方版本 |
| --- | --- |
| 0.12.0 | nsh 0.12.0（[`7b4d3a7`](https://github.com/longbridge/nsh/tree/v0.12.0)） |
| 0.11.0、0.11.1 | nsh 0.11.0（[`02c8f4f`](https://github.com/longbridge/nsh/tree/v0.11.0)） |

官方桥接和引擎之间的约定会随版本变化。打包时会检查 nsh 的版本：比 0.12.0 旧的报错，更新的（包括 0.12.1 这样的补丁版本）给出警告。本项目的 0.11.1 对应 nsh 0.11.0，不是 nsh 0.11.1；用 nsh 0.11.1 的请升级到 0.12.0。

## 配置

应用根目录的 `weapp.json`，全部可省略：

| 字段 | 默认 | 说明 |
| --- | --- | --- |
| `appid` | 游客号 | 命令行 `--appid` 优先 |
| `navigation` | `"default"` | `"custom"` 时应用自己画导航栏，安全区由 `safeArea()` 给出，胶囊按钮位置在 `host.params.capsule` |
| `keyboard` | `"adjust"` | 微信把页面上推；`"resize"` 时键盘高度交给 `keyboardFrame()` |
| `package` | `"auto"` | 主包放不下时引擎进分包；`"main"`、`"split"` 强制 |
| `webView` | `false` | 用 `<web-view>` 页面打开 https 链接，域名要登记为业务域名 |
| `darkMode` | `true` | 跟随系统的深色模式 |
| `followFontSize` | `true` | 跟随微信的字体大小 |
| `baseUrl` | `https://app.invalid/` | 应用里相对网址的基准 |
| `data` | `"auto"` | 引擎数据（`syntaxes`、`math`、`emoji`），默认按用到的组件放入 |
| `components` | `{}` | 小程序组件，见下 |
| `host` | — | `host.call` 调用的模块，见下 |
| `app`、`project` | `{}` | 合并进 `app.json`、`project.config.json` |

### 调用微信

`nsh/host` 是应用和微信之间的通道。用到的名字要写进 `nsh.json` 的 `capabilities.host`：

```tsx
import { host } from "nsh";

const { code } = await host.call("wx.login");              // 任何 wx. 接口
host.post("share", { title: "看看这个", path: "/item/1" }); // 转发卡片
host.on("show", (options) => {});                          // 微信事件
host.params.launch;                                        // 启动参数
```

没有回调的接口（名字以 `Sync` 结尾、`report` 开头的等）直接返回结果，要传多个参数时给数组：`host.call("wx.setStorageSync", ["key", 1])`。

```jsonc
// nsh.json
{ "capabilities": { "host": ["wx.login", "share", "add"] } }
```

`weapp.json` 的 `host` 指向一个模块，它导出的函数按名字调用：

```js
// weapp/host.js
exports.add = ({ a, b }, { wx, send }) => a + b
```

### 使用小程序组件

地图、直播等只有微信有的组件，写成普通的小程序自定义组件放在 `weapp/` 目录里，用 `nativeComponent` 显示：

```jsonc
// weapp.json
{ "components": { "meter": "weapp/meter/index" } }
```

```tsx
const Meter = nativeComponent<{ value: number }, { change: { value: number } }>("meter", { props: ["value"], events: ["change"] });
```

组件从 `props` 属性读到自己的属性，从 `command` 属性读到命令 `{ name, args }`；用 `triggerEvent('event', { name, data })` 发事件，用 `triggerEvent('size', { width, height })` 报告自己的大小。完整例子在 [`test/apps/kit`](test/apps/kit)。

## 工作方式

```text
打包（src/）
  App.tsx ──nsh package --target web──▶ 引擎 wasm + 引导脚本 + 应用代码 + 资源
          ──本项目──▶ 小程序工程
运行（runtime/nsh/）
  应用代码 ⇄ 引擎 wasm ──挂载操作──▶ 视图树 ──按路径的 setData──▶ 页面
     ▲                  ◀──事件──── 触摸、滚动、输入 ◀──────────── 页面
     └── host / fetch / Storage ⇄ wx
```

| 目录 | 职责 |
| --- | --- |
| `src/` | 命令行；运行 nsh、裁剪 wasm 导出表、分包、写工程 |
| `runtime/nsh/engine/` | 加载 wasm，按官方引导脚本的约定连接应用代码和引擎 |
| `runtime/nsh/realm/` | 逻辑层没有的标准对象：`URL`、`fetch`、`TextDecoder`、`Blob` 等 |
| `runtime/nsh/view/` | 挂载操作 → 视图树 → `setData`；样式、画布、图片；页面栈和浮层 |
| `runtime/nsh/input/` | 触摸 → 点击和手势；滚动；输入框 |
| `runtime/nsh/services/` | 存储、网络、剪贴板、选图、音频、环境、`host` |
| `runtime/pages/`、`runtime/components/` | 小程序的页面和递归组件，只显示数据和转发事件 |

`engine`、`view`、`input`、`services` 互不引用全局状态，由 `runtime/nsh/app.js` 组装。`wx` 从外面传入，测试里换成假的。

几处做法：

- **wasm**：用 nsh 生成的原版，只删去 Global 和 Table 的导出，iOS 的 `WXWebAssembly` 不支持。应用用到的 `nsh/base` 组件在打包时合进一个 wasm。
- **页面**：铺满窗口的 `NavStack` 每压入一屏打开一个原生页面，返回手势由微信处理。微信最多 10 层，超过 9 层的屏画在最上面的页面里。
- **文字**：用离屏画布测量，引擎折行，每行单独定位。
- **点击**：用微信的 `tap`，和滚动不冲突。

## 包体积

nsh 0.12.0，brotli 压缩后（微信限制单个包 2 MB、总计 30 MB）：

| 应用 | 引擎 | 主包 |
| --- | --- | --- |
| [`test/apps/tasks`](test/apps/tasks)（官方例子） | 1.19 MB | 1.57 MB |
| [`test/apps/kit`](test/apps/kit)（引擎强制进分包） | 1.30 MB | 0.39 MB |
| 官方 gallery（几乎用到全部组件） | 3.55 MB | 超过限制，不能上传 |

引擎超过 2 MB 时 `package` 报错。体积随用到的组件增长，富文本编辑器、代码高亮和终端占得最多。

## 不支持

| 能力 | 原因 |
| --- | --- |
| `Shader`、`ShaderEffect`、`gpuView` | 要用 WebGL 绘制，本项目没有实现 |
| 数学公式排版 | 在单独的 side module 里，要导出 Global |
| 写在界面里的 `WebView` | `<web-view>` 只能铺满页面，显示为空白 |
| 系统通知、角标、图片写入剪贴板、屏幕取色 | 微信没有接口 |
| 从右到左的语言里，横向 `List` 从右边开始 | 没有实现，总是从左边开始 |
| 安装、卸载扩展（`nsh/extensions`） | 小程序不能加载外来的代码；随应用打包的扩展能用 |
| `Scroll` 的捏合缩放 | 小程序的 `scroll-view` 不支持 |

用到时开发者工具的控制台给出一次警告。

## 测试

```sh
npm test            # 静态检查和单元测试
npm run test:app    # 打包 test/apps，在无界面的 Chrome 里操作（需要 nsh 和 Chrome）
```

`test:app` 用微信开源的组件框架 [glass-easel](https://github.com/wechat-miniprogram/glass-easel) 运行生成的工程，`wx` 是假的。

已在这个环境里核对：官方 0.12.0 gallery 的 75 个页面，打开后的画面同官方网页版逐张比较。除不支持的 `WebView`、少一个屏幕取色按钮的 `ColorPicker`（1.2%），以及画面一直在变的 `Plot` 和 `Animations`（1.5% 以内）外，不同的像素都在 0.8% 以内。

**没有在微信开发者工具和真机上运行过。** 下面几项只能在那里确认：

- 启动时间和内存，iOS 上 wasm 的编译；
- 分包里的 `.wasm.br` 能否用 `WXWebAssembly.instantiate` 加载；
- 旧系统上的 `WeakRef`、字体加载和离屏画布测字；
- 长列表快速滚动时 `setData` 的速度，输入法组字。

## 许可

[Apache-2.0](LICENSE)。参考的项目见 [NOTICE](NOTICE)。
