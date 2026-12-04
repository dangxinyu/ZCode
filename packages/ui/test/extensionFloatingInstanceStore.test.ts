import assert from "node:assert/strict";
import test from "node:test";
import {
  clampFloatingInstance,
  closePluginFloatingInstance,
  extensionFloatingOwnerKey,
  selectFloatingPanelsForView,
  extensionFloatingPanelKey,
  extensionFloatingScopeKey,
  focusPluginFloatingInstance,
  getFocusedFloatingInstance,
  listFloatingInstances,
  movePluginFloatingInstance,
  openPluginFloatingInstance,
  registerFloatingBarePanel,
  resizePluginFloatingInstance,
  unregisterFloatingBarePanel,
} from "../src/extensionPanels/extensionFloatingInstanceStore.js";
import { PLUGIN_PANEL_FLOATING_MAX_SIZE, PLUGIN_PANEL_FLOATING_MIN_SIZE } from "@zcode/shared";

// zustand persist 在 node 下没有 localStorage：写入静默失败，内存态照常工作，单测只验证内存态。

// 每个用例用独立工作区：仓库是模块级单例，用例之间不共享状态。
let scopeSeq = 0;
const nextScope = () => extensionFloatingScopeKey(`/ws/${(scopeSeq += 1)}`, undefined);
const scopeOf = (name: string) => extensionFloatingScopeKey(`/ws/${name}`, undefined);
const keyOf = (scope: string) => extensionFloatingPanelKey(scope, "sticky-notes", "note");
const open = (scope: string, params: Partial<{ id: string; width: number; height: number }> = {}) =>
  openPluginFloatingInstance(scope, "sticky-notes", {
    panelId: "note",
    width: params.width ?? 200,
    height: params.height ?? 160,
    ...(params.id ? { id: params.id } : {}),
  });

test("bare 悬浮实例：部件未挂载时 open / close / move 一律失败（fail-closed）", () => {
  const scope = nextScope();
  const key = keyOf(scope);
  assert.throws(() => open(scope), /not mounted/);
  registerFloatingBarePanel(key);
  const { id } = open(scope);
  unregisterFloatingBarePanel(key);
  assert.throws(() => closePluginFloatingInstance(scope, "sticky-notes", id), /not mounted/);
  assert.throws(() => movePluginFloatingInstance(scope, "sticky-notes", id, 1, 1), /not mounted/);
});

test("bare 悬浮实例：新建落在左上角并阶梯错开；指定 id 幂等", () => {
  const scope = nextScope();
  const key = keyOf(scope);
  registerFloatingBarePanel(key);
  const first = open(scope);
  const second = open(scope);
  const third = open(scope);
  assert.deepEqual(
    listFloatingInstances(key).map((instance) => [instance.id, instance.x, instance.y]),
    [
      [first.id, 16, 16],
      [second.id, 40, 40],
      [third.id, 64, 64],
    ],
  );
  assert.equal(open(scope, { id: "pinned" }).id, "pinned");
  assert.equal(open(scope, { id: "pinned" }).id, "pinned");
  assert.equal(listFloatingInstances(key).filter((instance) => instance.id === "pinned").length, 1);
  // 另一个插件的部件即使 id 相同也不串：按插件 + 部件分键。
  const otherKey = extensionFloatingPanelKey(scope, "other-plugin", "note");
  registerFloatingBarePanel(otherKey);
  openPluginFloatingInstance(scope, "other-plugin", {
    panelId: "note",
    width: 10,
    height: 10,
    id: "pinned",
  });
  assert.equal(listFloatingInstances(otherKey).length, 1);
  unregisterFloatingBarePanel(otherKey);
});

test("bare 悬浮实例：close / move 按实例 id 在本插件已挂载部件里反查", () => {
  const scope = nextScope();
  const key = keyOf(scope);
  registerFloatingBarePanel(key);
  const { id } = open(scope);
  closePluginFloatingInstance(scope, "sticky-notes", id);
  assert.equal(
    listFloatingInstances(key).some((instance) => instance.id === id),
    false,
  );
  assert.throws(() => closePluginFloatingInstance(scope, "sticky-notes", "missing"), /not found/);

  const moved = open(scope);
  // 相对位移，立即生效（拖动跟手）；两次位移累加。
  movePluginFloatingInstance(scope, "sticky-notes", moved.id, 300, 200);
  movePluginFloatingInstance(scope, "sticky-notes", moved.id, -50, 10);
  const target = listFloatingInstances(key).find((instance) => instance.id === moved.id);
  assert.deepEqual([target?.x, target?.y], [16 + 250, 16 + 210]);
  // 非本插件实例不可操作。
  assert.throws(() => movePluginFloatingInstance(scope, "other-plugin", moved.id, 1, 1));
  unregisterFloatingBarePanel(key);
});

test("bare 悬浮实例：按增量调大小，夹在 48px ~ 2400px", () => {
  const scope = nextScope();
  const key = keyOf(scope);
  registerFloatingBarePanel(key);
  const { id } = open(scope, { width: 200, height: 160 });
  resizePluginFloatingInstance(scope, "sticky-notes", id, 60, -40);
  let target = listFloatingInstances(key).find((instance) => instance.id === id);
  assert.deepEqual([target?.width, target?.height], [260, 120]);
  resizePluginFloatingInstance(scope, "sticky-notes", id, -99999, 99999);
  target = listFloatingInstances(key).find((instance) => instance.id === id);
  assert.deepEqual(
    [target?.width, target?.height],
    [PLUGIN_PANEL_FLOATING_MIN_SIZE, PLUGIN_PANEL_FLOATING_MAX_SIZE],
  );
  unregisterFloatingBarePanel(key);
});

test("bare 悬浮实例：拖左上角时右下角不动；到最小尺寸后不再平移", () => {
  const scope = nextScope();
  const key = keyOf(scope);
  registerFloatingBarePanel(key);
  const { id } = open(scope, { width: 200, height: 160 });
  const at = () => listFloatingInstances(key).find((instance) => instance.id === id);
  // 拖右下角、向左上各收 50 → 左上角不动、尺寸变小。
  resizePluginFloatingInstance(scope, "sticky-notes", id, -50, -50, "se");
  assert.deepEqual([at()?.x, at()?.y, at()?.width, at()?.height], [16, 16, 150, 110]);
  // 拖左上角（nw）、向左上拉 → 左上角移动，右下角不动。
  resizePluginFloatingInstance(scope, "sticky-notes", id, 60, 40, "nw");
  assert.deepEqual([at()?.x, at()?.y, at()?.width, at()?.height], [16 - 60, 16 - 40, 210, 150]);
  assert.deepEqual([at()!.x + at()!.width, at()!.y + at()!.height], [16 + 150, 16 + 110]);
  // 继续向右下收，收到最小尺寸后位置不再跟着走。
  resizePluginFloatingInstance(scope, "sticky-notes", id, -9999, -9999, "nw");
  assert.deepEqual(
    [at()?.x, at()?.width],
    [16 + 150 - PLUGIN_PANEL_FLOATING_MIN_SIZE, PLUGIN_PANEL_FLOATING_MIN_SIZE],
  );
  unregisterFloatingBarePanel(key);
});

test("bare 悬浮实例：置顶只记「最近置顶」，不调列表顺序（iframe 重新插入会重载）", () => {
  const scope = nextScope();
  const key = keyOf(scope);
  registerFloatingBarePanel(key);
  const a = open(scope).id;
  const b = open(scope).id;
  const c = open(scope).id;
  focusPluginFloatingInstance(scope, "sticky-notes", a);
  assert.deepEqual(
    listFloatingInstances(key).map((instance) => instance.id),
    [a, b, c],
  );
  assert.equal(getFocusedFloatingInstance(key), a);
  // 不存在的实例：报错，置顶记录不变。
  assert.throws(
    () => focusPluginFloatingInstance(scope, "sticky-notes", "does-not-exist"),
    /not found/,
  );
  assert.equal(getFocusedFloatingInstance(key), a);
  assert.throws(() => focusPluginFloatingInstance(scope, "other-plugin", a));
  unregisterFloatingBarePanel(key);
});

test("悬浮实例归属：新建任务页按工作区（全局），会话内按工作区 + 会话，两边互不相干", () => {
  const scope = extensionFloatingScopeKey("/ws", undefined);
  assert.equal(extensionFloatingOwnerKey(scope, null), scope);
  assert.equal(extensionFloatingOwnerKey(scope, "  "), scope);
  const sessionA = extensionFloatingOwnerKey(scope, "sess-a");
  const sessionB = extensionFloatingOwnerKey(scope, "sess-b");
  assert.notEqual(sessionA, scope);
  assert.notEqual(sessionA, sessionB);

  const openAt = (owner: string) =>
    openPluginFloatingInstance(owner, "sticky-notes", { panelId: "note", width: 100, height: 100 });
  for (const owner of [scope, sessionA, sessionB]) {
    registerFloatingBarePanel(extensionFloatingPanelKey(owner, "sticky-notes", "note"));
  }
  const global = openAt(scope).id;
  const a = openAt(sessionA).id;
  // 会话 A 里关不掉全局的那张，反过来也一样。
  assert.throws(() => closePluginFloatingInstance(sessionA, "sticky-notes", global), /not found/);
  assert.throws(() => closePluginFloatingInstance(scope, "sticky-notes", a), /not found/);
  closePluginFloatingInstance(sessionA, "sticky-notes", a);
  assert.equal(
    listFloatingInstances(extensionFloatingPanelKey(sessionA, "sticky-notes", "note")).length,
    0,
  );
  for (const owner of [scope, sessionA, sessionB]) {
    unregisterFloatingBarePanel(extensionFloatingPanelKey(owner, "sticky-notes", "note"));
  }
});

test("悬浮部件按视图过滤：新建任务页不挂 session-only，会话内不挂 draft-only，always 两边都挂", () => {
  const panels = [
    { id: "draft", scope: "draft" },
    { id: "session", scope: "session" },
    { id: "always", scope: "always" },
  ];
  assert.deepEqual(
    selectFloatingPanelsForView(panels, null).map((p) => p.id),
    ["draft", "always"],
  );
  assert.deepEqual(
    selectFloatingPanelsForView(panels, "sess-a").map((p) => p.id),
    ["session", "always"],
  );
});

test("bare 悬浮实例：渲染夹取至少留 48px 可抓", () => {
  assert.equal(clampFloatingInstance(-500, 200, 1000), -152);
  assert.equal(clampFloatingInstance(5000, 200, 1000), 952);
  assert.equal(clampFloatingInstance(9999, 200, 0), 9999);
});
