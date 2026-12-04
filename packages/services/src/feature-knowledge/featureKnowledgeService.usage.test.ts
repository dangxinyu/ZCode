// usage feature 维度服务层单测（spec: feature-knowledge.md usage / migration 0006）。
// 验证 read/propose 记录目标功能点 id/name、search 不记 feature、listUsage 出参带 feature 维度。
import assert from "node:assert/strict";
import { test } from "node:test";
import { FeatureKnowledgeRepo } from "./featureKnowledgeRepo.js";
import { createFeatureKnowledgeService } from "./featureKnowledgeService.js";

const SESSION_ID = "s-usage";
const DOC = `## 需求背景
背景。

## 业务规则
规则。
`;

// usage 写入是 best-effort 异步（void repo.recordUsage）；写链 FIFO，
// 追加一条其他会话的写入并 await，即可确定性地排空本会话的全部 usage 写入。
async function flushUsageWrites(repo: FeatureKnowledgeRepo): Promise<void> {
  await repo.recordUsage({ sessionId: "__flush__", tool: "search" });
}

test("service usage：read/propose 带 featureId/featureName，search 不带，listUsage 出参含 feature 维度", async () => {
  const repo = new FeatureKnowledgeRepo(":memory:");
  try {
    const service = createFeatureKnowledgeService({ repo });
    // 新建提案：featureId 为空，featureName 取提案目标名。
    const created = await service.propose({
      proposedName: "经营流水",
      docMd: DOC,
      source: { sessionId: SESSION_ID },
    });
    const feature = await service.commitProposal(created.id);
    // 读取：记录目标功能点 id/name。
    const detail = await service.readFeature(feature.id, { sessionId: SESSION_ID });
    assert.ok(detail);
    // 检索：只记 tool=search，不记 feature。
    await service.searchFeatures("经营流水", { sessionId: SESSION_ID });
    // 合并提案：featureId + 当前 name。
    await service.propose({
      featureId: feature.id,
      docMd: DOC,
      source: { sessionId: SESSION_ID },
    });
    await flushUsageWrites(repo);

    const rows = await service.listUsage([SESSION_ID]);
    assert.equal(rows.length, 4);
    const search = rows.find((row) => row.tool === "search")!;
    assert.equal(search.featureId, null);
    assert.equal(search.featureName, null);
    const read = rows.find((row) => row.tool === "read")!;
    assert.equal(read.featureId, feature.id);
    assert.equal(read.featureName, "经营流水");
    const proposes = rows.filter((row) => row.tool === "propose");
    assert.equal(proposes.length, 2);
    const createPropose = proposes.find((row) => row.featureId === null)!;
    assert.equal(createPropose.featureName, "经营流水");
    const mergePropose = proposes.find((row) => row.featureId === feature.id)!;
    assert.equal(mergePropose.featureName, "经营流水");
  } finally {
    repo.close();
  }
});

test("service usage：无 sessionId 不记录（UI 搜索框 / MCP 直读形态）", async () => {
  const repo = new FeatureKnowledgeRepo(":memory:");
  try {
    const service = createFeatureKnowledgeService({ repo });
    await service.searchFeatures("任意词");
    const created = await service.propose({ proposedName: "无来源功能", docMd: DOC });
    const feature = await service.commitProposal(created.id);
    await service.readFeature(feature.id);
    await flushUsageWrites(repo);
    assert.deepEqual(await service.listUsage([SESSION_ID]), []);
  } finally {
    repo.close();
  }
});
