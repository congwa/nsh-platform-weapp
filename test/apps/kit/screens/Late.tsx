// 单独的代码块。Tabs 只有这里用到：引擎仍要是一个完整的模块。
import { signal, Text, View } from "nsh";
import { Button, Tab, Tabs } from "nsh/base";
import { nav } from "../nav";

export function Late(props: { depth: number }) {
  const tab = signal("a");
  return (
    <View class="flex-1 gap-3 bg-background p-3">
      <Text class="text-foreground">{`懒加载的屏 ${props.depth}`}</Text>
      <Tabs class="flex-row gap-3">
        <Tab selected={tab() === "a"} onPress={() => tab.set("a")}><Text class="text-foreground">甲</Text></Tab>
        <Tab selected={tab() === "b"} onPress={() => tab.set("b")}><Text class="text-foreground">乙</Text></Tab>
      </Tabs>
      <Text class="text-foreground">{`选中 ${tab()}`}</Text>
      <Button onPress={() => nav.push({ name: "late", depth: props.depth + 1 })} class="p-2"><Text class="text-foreground">再进一层</Text></Button>
      <Button onPress={() => nav.popToRoot()} class="p-2"><Text class="text-foreground">回首页</Text></Button>
    </View>
  );
}
