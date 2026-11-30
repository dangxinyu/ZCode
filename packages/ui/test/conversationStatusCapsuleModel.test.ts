// 底部状态行胶囊文案 / 计数推导单测（spec: packages/ui/specs/session-bottom-dock.md
// 「状态胶囊移植」）。验证官方语义：todo 三态与 已完成/总数 计数；子智能体运行优先、
// 无运行才展示已结束计数、皆 0 不渲染。
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildConversationStatusCapsuleSummaries,
  buildKnowledgeCapsuleSummary,
} from "../src/v4/conversationStatusCapsuleModel.js";

const EMPTY_AGENT_COUNTS = { runningSubagentCount: 0, endedSubagentCount: 0 };

test("todo：任一项 inProgress ⇒ 处理中，计数为 已完成/总数", () => {
  const { todo } = buildConversationStatusCapsuleSummaries({
    plan: { completedCount: 2, totalCount: 3, hasInProgress: true },
    ...EMPTY_AGENT_COUNTS,
  });
  assert.equal(todo?.status, "running");
  assert.equal(todo?.labelId, "chat.capsule.todo.running");
  assert.equal(todo?.completedCount, 2);
  assert.equal(todo?.totalCount, 3);
});

test("todo：全部完成 ⇒ 已完成（即使没有 inProgress 标记）", () => {
  const { todo } = buildConversationStatusCapsuleSummaries({
    plan: { completedCount: 3, totalCount: 3, hasInProgress: false },
    ...EMPTY_AGENT_COUNTS,
  });
  assert.equal(todo?.status, "completed");
  assert.equal(todo?.labelId, "chat.capsule.todo.completed");
});

test("todo：无 inProgress 且未全部完成 ⇒ 待处理", () => {
  const { todo } = buildConversationStatusCapsuleSummaries({
    plan: { completedCount: 1, totalCount: 3, hasInProgress: false },
    ...EMPTY_AGENT_COUNTS,
  });
  assert.equal(todo?.status, "pending");
  assert.equal(todo?.labelId, "chat.capsule.todo.pending");
});

test("todo：无计划或空计划不渲染胶囊", () => {
  assert.equal(
    buildConversationStatusCapsuleSummaries({ plan: null, ...EMPTY_AGENT_COUNTS }).todo,
    null,
  );
  assert.equal(
    buildConversationStatusCapsuleSummaries({
      plan: { completedCount: 0, totalCount: 0, hasInProgress: false },
      ...EMPTY_AGENT_COUNTS,
    }).todo,
    null,
  );
});

test("agent：运行中优先于已结束计数", () => {
  const { agent } = buildConversationStatusCapsuleSummaries({
    plan: null,
    runningSubagentCount: 2,
    endedSubagentCount: 5,
  });
  assert.equal(agent?.state, "running");
  assert.equal(agent?.labelId, "chat.capsule.activity.running");
  assert.equal(agent?.count, 2);
  assert.equal(agent?.runningCount, 2);
});

test("agent：无运行且已结束 > 0 ⇒ 已完成计数", () => {
  const { agent } = buildConversationStatusCapsuleSummaries({
    plan: null,
    runningSubagentCount: 0,
    endedSubagentCount: 1,
  });
  assert.equal(agent?.state, "completed");
  assert.equal(agent?.labelId, "chat.capsule.activity.completed");
  assert.equal(agent?.count, 1);
  assert.equal(agent?.runningCount, 0);
});

test("agent：运行与已结束皆 0 不渲染胶囊", () => {
  const { agent } = buildConversationStatusCapsuleSummaries({
    plan: null,
    ...EMPTY_AGENT_COUNTS,
  });
  assert.equal(agent, null);
});

test("todo 与 agent 可同时存在（截图形态：处理中 2/3 + 已完成 1）", () => {
  const summaries = buildConversationStatusCapsuleSummaries({
    plan: { completedCount: 2, totalCount: 3, hasInProgress: true },
    runningSubagentCount: 0,
    endedSubagentCount: 1,
  });
  assert.equal(summaries.todo?.labelId, "chat.capsule.todo.running");
  assert.equal(summaries.agent?.labelId, "chat.capsule.activity.completed");
});

// ---- 知识库胶囊用量聚合（spec: session-bottom-dock.md「知识库状态胶囊」）----

test("knowledge：空用量 total=0、lastUsedAt=null、无功能点", () => {
  const summary = buildKnowledgeCapsuleSummary([]);
  assert.equal(summary.total, 0);
  assert.equal(summary.secondaryCount, 0);
  assert.equal(summary.lastUsedAt, null);
  assert.deepEqual(summary.features, []);
  assert.deepEqual(summary.byTool, { search: 0, read: 0, propose: 0, recall: 0 });
});

test("knowledge：按 tool 计数；feature 按 id 去重分组，次数累加、最近时间取最大", () => {
  const summary = buildKnowledgeCapsuleSummary([
    { tool: "search", createdAt: 100 },
    { tool: "read", createdAt: 200, featureId: "f-1", featureName: "经营流水" },
    { tool: "read", createdAt: 400, featureId: "f-1", featureName: "经营流水" },
    { tool: "propose", createdAt: 300, featureId: "f-2", featureName: "发票确认" },
  ]);
  assert.equal(summary.total, 4);
  assert.deepEqual(summary.byTool, { search: 1, read: 2, propose: 1, recall: 0 });
  assert.equal(summary.lastUsedAt, 400);
  // secondary = 去重功能点数（不是总次数）。
  assert.equal(summary.secondaryCount, 2);
  // 按最近使用倒序：f-1（400）在 f-2（300）前。
  assert.deepEqual(
    summary.features.map((feature) => [feature.featureId, feature.count, feature.lastUsedAt]),
    [
      ["f-1", 2, 400],
      ["f-2", 1, 300],
    ],
  );
});

test("knowledge：无 feature 信息（仅 search / 旧记录）时 secondary 退回 total，功能点列表为空", () => {
  const summary = buildKnowledgeCapsuleSummary([
    { tool: "search", createdAt: 100 },
    { tool: "search", createdAt: 200, featureId: null, featureName: null },
  ]);
  assert.equal(summary.total, 2);
  assert.equal(summary.secondaryCount, 2);
  assert.deepEqual(summary.features, []);
});

test("knowledge：新建提案无 featureId 按名称分组；改名取最新带名记录", () => {
  const summary = buildKnowledgeCapsuleSummary([
    { tool: "propose", createdAt: 100, featureId: null, featureName: "新功能" },
    { tool: "propose", createdAt: 200, featureId: null, featureName: "新功能" },
    { tool: "read", createdAt: 300, featureId: "f-1", featureName: "旧名" },
    { tool: "read", createdAt: 500, featureId: "f-1", featureName: "新名" },
    // 最新一条无名（旧 host 记录）：名称保留最近带名记录，不回退成 id。
    { tool: "read", createdAt: 600, featureId: "f-1", featureName: null },
  ]);
  assert.equal(summary.secondaryCount, 2);
  const byName = summary.features.find((feature) => feature.featureId === null)!;
  assert.equal(byName.featureName, "新功能");
  assert.equal(byName.count, 2);
  const byId = summary.features.find((feature) => feature.featureId === "f-1")!;
  assert.equal(byId.featureName, "新名");
  assert.equal(byId.count, 3);
  assert.equal(byId.lastUsedAt, 600);
});
