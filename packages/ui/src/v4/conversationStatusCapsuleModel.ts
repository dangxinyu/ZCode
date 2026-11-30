/**
 * 底部状态行胶囊的文案 / 计数推导（纯函数，spec: packages/ui/specs/session-bottom-dock.md
 * 「状态胶囊移植」）。语义与官方 ConversationStatusPanel 的 todo / activity 胶囊一致：
 * - todo：任一项 inProgress ⇒ running；全部完成 ⇒ completed；否则 pending；计数 已完成/总数。
 * - agent（官方 activity 的子智能体子集）：运行数优先；无运行时才展示已结束计数。
 * 输入计数由调用方从既有面板模型 / 门禁取得，本模块不持有会话状态。
 */

export interface ConversationStatusCapsulePlanInput {
  completedCount: number;
  totalCount: number;
  hasInProgress: boolean;
}

export interface ConversationStatusCapsuleTodoSummary {
  status: "running" | "completed" | "pending";
  labelId: string;
  completedCount: number;
  totalCount: number;
}

export interface ConversationStatusCapsuleAgentSummary {
  state: "running" | "completed";
  labelId: string;
  count: number;
  runningCount: number;
}

export interface ConversationStatusCapsuleSummaries {
  todo: ConversationStatusCapsuleTodoSummary | null;
  agent: ConversationStatusCapsuleAgentSummary | null;
}

const TODO_LABEL_IDS = {
  running: "chat.capsule.todo.running",
  completed: "chat.capsule.todo.completed",
  pending: "chat.capsule.todo.pending",
} as const;

const AGENT_RUNNING_LABEL_ID = "chat.capsule.activity.running";
const AGENT_COMPLETED_LABEL_ID = "chat.capsule.activity.completed";

export function buildConversationStatusCapsuleSummaries(input: {
  plan: ConversationStatusCapsulePlanInput | null;
  runningSubagentCount: number;
  /** 已结束子智能体数；调用方须先经过与面板一致的目录门禁（canRenderEndedAgents）。 */
  endedSubagentCount: number;
}): ConversationStatusCapsuleSummaries {
  const { plan, runningSubagentCount, endedSubagentCount } = input;
  let todo: ConversationStatusCapsuleTodoSummary | null = null;
  if (plan && plan.totalCount > 0) {
    const status = plan.hasInProgress
      ? "running"
      : plan.completedCount === plan.totalCount
        ? "completed"
        : "pending";
    todo = {
      status,
      labelId: TODO_LABEL_IDS[status],
      completedCount: plan.completedCount,
      totalCount: plan.totalCount,
    };
  }
  let agent: ConversationStatusCapsuleAgentSummary | null = null;
  if (runningSubagentCount > 0) {
    agent = {
      state: "running",
      labelId: AGENT_RUNNING_LABEL_ID,
      count: runningSubagentCount,
      runningCount: runningSubagentCount,
    };
  } else if (endedSubagentCount > 0) {
    agent = {
      state: "completed",
      labelId: AGENT_COMPLETED_LABEL_ID,
      count: endedSubagentCount,
      runningCount: 0,
    };
  }
  return { todo, agent };
}

// ---- 知识库胶囊（spec: session-bottom-dock.md「知识库状态胶囊」）----

/** usage 行的最小结构（与 @zcode/services FeatureKbUsage 结构兼容，模型层不引服务实现）。 */
export interface KnowledgeUsageRowInput {
  tool: "search" | "read" | "propose" | "recall";
  createdAt: number;
  featureId?: string | null;
  featureName?: string | null;
}

export interface KnowledgeCapsuleFeatureUsage {
  featureId: string | null;
  featureName: string;
  count: number;
  lastUsedAt: number;
}

export interface KnowledgeCapsuleSummary {
  total: number;
  byTool: Record<KnowledgeUsageRowInput["tool"], number>;
  /** 用过的功能点（去重分组），按最近使用倒序；无 feature 信息的行不进列表。 */
  features: KnowledgeCapsuleFeatureUsage[];
  lastUsedAt: number | null;
  /** 胶囊 secondary：去重功能点数；无任何 feature 信息（旧记录 / 仅 search）时退回 total。 */
  secondaryCount: number;
}

const EMPTY_KNOWLEDGE_BY_TOOL: Record<KnowledgeUsageRowInput["tool"], number> = {
  search: 0,
  read: 0,
  propose: 0,
  recall: 0,
};

export function buildKnowledgeCapsuleSummary(
  rows: readonly KnowledgeUsageRowInput[],
): KnowledgeCapsuleSummary {
  const byTool = { ...EMPTY_KNOWLEDGE_BY_TOOL };
  let lastUsedAt: number | null = null;
  // 分组身份：featureId 优先；无 id（新建提案）按名称。两者皆无的行只计总数。
  const featureGroups = new Map<string, KnowledgeCapsuleFeatureUsage>();
  for (const row of rows) {
    byTool[row.tool] += 1;
    if (lastUsedAt === null || row.createdAt > lastUsedAt) lastUsedAt = row.createdAt;
    const featureId = row.featureId?.trim() || null;
    const featureName = row.featureName?.trim() || null;
    if (!featureId && !featureName) continue;
    const key = featureId ? `id:${featureId}` : `name:${featureName}`;
    const existing = featureGroups.get(key);
    if (existing) {
      existing.count += 1;
      if (row.createdAt > existing.lastUsedAt) existing.lastUsedAt = row.createdAt;
      // 名称取最新一条带名记录（功能点可能改名）；行序不保证，按时间裁决。
      if (featureName && row.createdAt >= existing.lastUsedAt) existing.featureName = featureName;
    } else {
      featureGroups.set(key, {
        featureId,
        featureName: featureName ?? featureId!,
        count: 1,
        lastUsedAt: row.createdAt,
      });
    }
  }
  const features = [...featureGroups.values()].sort((a, b) => b.lastUsedAt - a.lastUsedAt);
  return {
    total: rows.length,
    byTool,
    features,
    lastUsedAt,
    secondaryCount: features.length > 0 ? features.length : rows.length,
  };
}
