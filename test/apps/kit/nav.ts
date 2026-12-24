import { createNavStack } from "nsh/base";

export type Route = { name: "home" } | { name: "list" } | { name: "form" } | { name: "late"; depth: number };
export const nav = createNavStack<Route>([{ name: "home" }]);
