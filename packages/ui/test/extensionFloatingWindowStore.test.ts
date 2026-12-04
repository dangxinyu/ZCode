import assert from "node:assert/strict";
import test from "node:test";
import {
  clampOrigin,
  FLOATING_WINDOW_MIN_HEIGHT,
  FLOATING_WINDOW_MIN_WIDTH,
  isCompleteFloatingRect,
  resolveFloatingWindowRect,
} from "../src/extensionPanels/extensionFloatingWindowStore.js";

const bounds = { width: 1000, height: 800 };
const start = { x: 100, y: 100, width: 320, height: 240 };

test("floating 槽位：拖动被夹在容器内，拖不丢", () => {
  const moved = resolveFloatingWindowRect(start, "move", 5000, 5000, bounds, 240);
  assert.deepEqual([moved.x, moved.y], [680, 560]);
  const negative = resolveFloatingWindowRect(start, "move", -5000, -5000, bounds, 240);
  assert.deepEqual([negative.x, negative.y], [0, 0]);
  // 尺寸与折叠标记不因拖动改变。
  assert.equal(moved.width, 320);
  assert.equal(moved.collapsed, undefined);
});

test("floating 槽位：拉伸套最小尺寸，且不超出容器右 / 下边界", () => {
  const shrunk = resolveFloatingWindowRect(start, "resize-se", -5000, -5000, bounds, 240);
  assert.deepEqual(
    [shrunk.width, shrunk.height],
    [FLOATING_WINDOW_MIN_WIDTH, FLOATING_WINDOW_MIN_HEIGHT],
  );
  const grown = resolveFloatingWindowRect(start, "resize-e", 5000, 0, bounds, 240);
  assert.equal(grown.width, 900);
  assert.equal(grown.height, 240);
  const grownDown = resolveFloatingWindowRect(start, "resize-s", 0, 5000, bounds, 240);
  assert.equal(grownDown.height, 700);
  assert.equal(grownDown.width, 320);
});

test("floating 槽位：折叠态拖动按标题栏高度夹取", () => {
  const collapsed = { ...start, collapsed: true };
  const moved = resolveFloatingWindowRect(collapsed, "move", 0, 5000, bounds, 28);
  assert.equal(moved.y, 772);
  assert.equal(moved.collapsed, true);
});

test("floating 槽位：容器比窗口小时贴 0，记忆值不丢", () => {
  const tiny = { width: 150, height: 100 };
  const moved = resolveFloatingWindowRect(start, "move", 5000, 5000, tiny, 240);
  assert.deepEqual([moved.x, moved.y], [0, 0]);
  assert.equal(clampOrigin(40, 400, 150), 0);
});

test("floating 槽位：持久化值形态守卫", () => {
  assert.equal(isCompleteFloatingRect(start), true);
  assert.equal(isCompleteFloatingRect({ x: 1, y: 1, width: Number.NaN, height: 10 }), false);
  assert.equal(isCompleteFloatingRect(null), false);
  assert.equal(isCompleteFloatingRect({ x: 1 }), false);
});
