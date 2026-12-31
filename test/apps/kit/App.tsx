// 平台自测应用：每个按钮用一项平台能力，结果写在顶上的一行文字里。
import { Canvas, Clipboard, colorScheme, createAnimatedValue, host, Image, type JSX, List, lifecycle, mount, nativeComponent, network, openUrl, Picker, platform, Scroll, signal, Sound, Storage, Text, View, windowSize } from "nsh";
import { AlertDialog, Button, Dialog, Input, NavPage, NavStack, Sheet, Slider } from "nsh/base";
import { Extensions } from "nsh/extensions";
import note from "./assets/note.txt?url";
import star from "./assets/star.svg";
import { nav } from "./nav";

const result = signal("就绪");
const show = (value: unknown) => result.set(typeof value === "string" ? value : JSON.stringify(value));
const attempt = (f: () => unknown) => async () => {
  try {
    const value = await f();
    if (value !== undefined) show(value);
  } catch (error) {
    show(`失败：${(error as Error).message}`);
  }
};

const Meter = nativeComponent<{ value: number }, { change: { value: number } }>("meter", { props: ["value"], events: ["change"] });
type Screen = (props: { depth: number }) => JSX.Element;
let Late: Screen;
const load = () => import("./screens/Late").then((m) => void (Late = m.Late));

const api = () => (host.params as { launch?: { query?: { api?: string } } }).launch?.query?.api ?? "";

const actions: [string, () => unknown][] = [
  ["存", () => Storage.setItem("k", "值 1").then(() => Storage.getItem("k"))],
  ["读", () => Storage.getItem("k").then((v) => `读到 ${v}`)],
  ["复制", () => Clipboard.writeText("复制的字").then((r) => `复制 ${r}`)],
  ["粘贴", () => Clipboard.readText().then((v) => `粘贴 ${v}`)],
  ["电话", () => openUrl("tel:10086")],
  ["网页", () => openUrl("https://example.com/a?b=1")],
  ["不认识的链接", () => openUrl("foo:bar")],
  ["登录", () => host.call("wx.login")],
  ["同步接口", () => host.call("wx.getWindowInfo").then((w) => (w as { windowWidth: number }).windowWidth)],
  ["宿主加法", () => host.call("add", { a: 2, b: 3 })],
  ["宿主失败", () => host.call("fail")],
  ["没有的方法", () => host.call("nothing")],
  ["宿主事件", () => host.post("ping", { n: 7 })],
  ["请求", () => fetch(`${api()}/api/json`, { method: "POST", body: JSON.stringify({ a: 1 }), headers: { "content-type": "application/json" } }).then(async (r) => `${r.status} ${r.headers.get("x-test")} ${JSON.stringify(await r.json())}`)],
  ["请求取消", () => {
    const control = new AbortController();
    setTimeout(() => control.abort(), 50);
    return fetch(`${api()}/api/slow`, { signal: control.signal });
  }],
  ["标准库", () => [new URL("../x?y=1", "https://a.b/c/d").href, btoa("abc"), new TextDecoder().decode(new TextEncoder().encode("中文")), crypto.randomUUID().length].join(" ")],
  ["文字文件", () => fetch(note).then((r) => r.text()).then((v) => v.trim())],
  ["提示", () => AlertDialog.show({ title: "标题", description: "正文", actions: [{ id: "no", label: "取消", role: "cancel" }, { id: "yes", label: "好" }] }).then((r) => `选了 ${r.action}`)],
  ["三个按钮", () => AlertDialog.show({ title: "三选一", actions: [{ id: "a", label: "第一个" }, { id: "b", label: "第二个" }, { id: "c", label: "都不要", role: "cancel" }] }).then((r) => `选了 ${r.action}`)],
  ["声音", async () => {
    const sound = await Sound.load("https://example.com/a.mp3").catch((e) => e as Error);
    return sound instanceof Error ? sound.message : "声音装好了";
  }],
  ["扩展", () => Extensions.install("some.extension").catch((e) => `${Extensions.list().length} 个，${(e as { code: string }).code}`)],
  ["报错", () => {
    throw new Error("按钮里的错误");
  }],
];

function Act(props: { label: string; onPress: () => void }) {
  return (
    <Button onPress={props.onPress} class="rounded-md bg-primary px-3 py-2 active:opacity-60">
      <Text class="text-primary-foreground">{props.label}</Text>
    </Button>
  );
}

function Home() {
  const sheet = signal(false);
  const dialog = signal(false);
  const meter = signal(1);
  const level = signal(20);
  const slide = createAnimatedValue(0);
  const slid = signal(0);
  const pull = createAnimatedValue(0);
  const pulled = signal(0);
  return (
    <NavPage title="首页">
      <View class="flex-1 bg-background">
        <Text class="p-3 text-foreground">{`结果 ${result()}`}</Text>
        <Text class="px-3 text-muted-foreground">{`环境 ${platform.os} ${colorScheme()} ${lifecycle()} ${network().kind} ${windowSize().width}`}</Text>
        <Scroll class="flex-1">
          <View class="flex-row flex-wrap gap-2 p-3">
            <Each of={actions}>{(item) => <Act label={item()[0]} onPress={attempt(item()[1])} />}</Each>
            <Act label="抽屉" onPress={() => sheet.set(true)} />
            <Act label="对话框" onPress={() => dialog.set(true)} />
            <Act label="长列表" onPress={() => nav.push({ name: "list" })} />
            <Act label="表单" onPress={() => nav.push({ name: "form" })} />
            <Act label="懒加载" onPress={() => load().then(() => nav.push({ name: "late", depth: 1 }))} />
          </View>
          <View class="gap-3 p-3">
            <Meter value={meter()} onChange={(e) => meter.set(e.value)} />
            <Image src={star} style={{ width: 40, height: 40, tintColor: "#ff0000" }} />
            <Canvas class="h-10 w-20" draw={(cx, { width, height }) => {
              cx.fillStyle = "#00aa00";
              cx.fillRect(0, 0, width / 2, height);
            }} />
            <Slider value={level()} onChange={({ value }) => level.set(Number(value))} class="h-8" trackClass="h-2 rounded-full bg-muted" rangeClass="h-2 rounded-full bg-primary" thumbClass="size-5 rounded-full bg-primary" />
            <Text class="text-foreground">{`滑块 ${Math.round(level())}`}</Text>
            <View pan={{ x: slide }} onPanEnd={(e) => slid.set(Math.round(e.value?.x ?? 0))} class="h-16 justify-center bg-muted">
              <Text class="text-foreground">横着拖</Text>
            </View>
            <Text class="text-foreground">{`拖了 ${slid()}`}</Text>
            <View pan={{ y: pull }} onPanEnd={(e) => pulled.set(Math.round(e.value?.y ?? 0))} class="h-16 justify-center bg-muted">
              <Text class="text-foreground">竖着拖</Text>
            </View>
            <Text class="text-foreground">{`拉了 ${pulled()}`}</Text>
            <View class="h-96" />
          </View>
        </Scroll>
        <Sheet open={sheet()} onOpenChange={({ open }) => sheet.set(open)} class="bg-background p-4" backdropClass="bg-black/50">
          <Text class="text-foreground">抽屉里的字</Text>
          <Act label="关上抽屉" onPress={() => sheet.set(false)} />
        </Sheet>
        <Dialog open={dialog()} onOpenChange={({ open }) => dialog.set(open)} animation="fade" closeOnBackdropPress class="m-auto" backdropClass="bg-black/50">
          <View class="rounded-lg bg-background p-6">
            <Text class="text-foreground">对话框里的字</Text>
          </View>
        </Dialog>
      </View>
    </NavPage>
  );
}

function Rows() {
  const refreshing = signal(false);
  const rounds = signal(0);
  const at = signal(0);
  return (
    <NavPage title="长列表">
      <View class="flex-1 bg-background">
        <Text class="p-3 text-foreground">{`刷新 ${rounds()} 次，位置 ${at()}`}</Text>
        <List
          each={Array.from({ length: 1000 }, (_, i) => i)}
          keyExtractor={(i) => String(i)}
          estimatedItemSize={44}
          class="flex-1"
          onScroll={(e) => at.set(Math.round(e.offset.y))}
          refreshing={refreshing()}
          onRefresh={() => {
            refreshing.set(true);
            setTimeout(() => {
              rounds.set(rounds() + 1);
              refreshing.set(false);
            }, 200);
          }}
        >
          {(i) => <View class="h-11 justify-center border-b border-border px-3"><Text class="text-foreground">{`第 ${i()} 行`}</Text></View>}
        </List>
      </View>
    </NavPage>
  );
}

function Form() {
  const name = signal("");
  const story = signal("");
  const log = signal("");
  return (
    <NavPage title="表单">
      <View class="flex-1 gap-3 bg-background p-3">
        <Input value={name()} onChange={({ value }) => name.set(value.toUpperCase())} onSubmit={() => log.set(`提交 ${name()}`)} onFocus={() => log.set("聚焦")} onBlur={() => log.set(log() + " 失焦")} placeholder="名字" class="rounded border border-input p-2 text-foreground" />
        <Input value={story()} onChange={({ value }) => story.set(value)} multiline maxLength={10} placeholder="多行" class="h-24 rounded border border-input p-2 text-foreground" />
        <Text class="text-foreground">{`${log()}｜${name()}｜${story().length}`}</Text>
        <Act label="清空" onPress={() => name.set("")} />
      </View>
    </NavPage>
  );
}

host.on("pong", (payload) => show(`宿主说 ${(payload as { n: number }).n}`));

function App() {
  return (
    <View class="flex-1 bg-background">
      <NavStack state={nav} class="flex-1">
        {(route) => {
          switch (route.name) {
            case "home":
              return <Home />;
            case "list":
              return <Rows />;
            case "form":
              return <Form />;
            case "late":
              return <NavPage title="懒加载"><Late depth={route.depth} /></NavPage>;
          }
        }}
      </NavStack>
      <Text class="absolute bottom-0 right-0 bg-muted p-1 text-xs text-foreground">最上面的角标</Text>
    </View>
  );
}

mount(App);
