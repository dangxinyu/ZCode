// 底部状态行知识库胶囊的用量数据面（spec: packages/ui/specs/session-bottom-dock.md
// 「知识库状态胶囊」）。查询 [当前会话, ...子会话] 的 usage 行并聚合；知识库是本地 host
// 全局库，经 useOptionalBaseWorkspaceServices 取 app 级 base services（与 useFeatureKnowledge
// 同范式，远端会话同样可查）。刷新：挂载/ids 变化即查 + 5s 轮询（usage 写入不发广播，
// 轮询是主刷新路径）+ changed 订阅顺带刷新（best-effort）。
import { useEffect, useMemo, useState } from "react";
import type { FeatureKbUsage } from "@zcode/services";
import { useOptionalBaseWorkspaceServices } from "@/hooks/useWorkspaceServices.js";
import { logger } from "@/logger.js";
import {
  buildKnowledgeCapsuleSummary,
  type KnowledgeCapsuleSummary,
} from "@/v4/conversationStatusCapsuleModel.js";

const USAGE_POLL_INTERVAL_MS = 5000;
const EMPTY_ROWS: FeatureKbUsage[] = [];

export interface UseFeatureKnowledgeUsageResult extends KnowledgeCapsuleSummary {
  /** host 知识库服务在场（旧 host / 测试 double 不提供时 false，胶囊不渲染）。 */
  available: boolean;
}

export function useFeatureKnowledgeUsage(
  sessionIds: readonly string[],
  options?: { enabled?: boolean },
): UseFeatureKnowledgeUsageResult {
  const services = useOptionalBaseWorkspaceServices();
  const service = services?.featureKnowledgeService;
  const enabled = options?.enabled !== false;
  const [rows, setRows] = useState<FeatureKbUsage[]>(EMPTY_ROWS);
  const [refreshTick, setRefreshTick] = useState(0);
  // 调用方每次渲染可能传入新数组引用；用排序去重后的 key 作为查询身份，避免重复请求。
  const idsKey = useMemo(
    () => [...new Set(sessionIds.map((id) => id.trim()).filter(Boolean))].sort().join("|"),
    [sessionIds],
  );

  useEffect(() => {
    if (!service || !enabled || !idsKey) {
      setRows(EMPTY_ROWS);
      return;
    }
    const ids = idsKey.split("|");
    let cancelled = false;
    const load = async () => {
      try {
        const usage = await service.listUsage(ids);
        if (!cancelled) setRows(usage);
      } catch (error) {
        if (!cancelled) {
          logger.warn("[feature-knowledge] 查询知识库调用记录失败", { error });
        }
      }
    };
    void load();
    const timer = setInterval(() => void load(), USAGE_POLL_INTERVAL_MS);
    // 提案/提交等知识库变更广播顺带刷新 usage（usage 本身不发广播，轮询兜底）。
    const subscription = service.onDynamicFeatureKnowledgeChanged()(() => {
      setRefreshTick((value) => value + 1);
    });
    return () => {
      cancelled = true;
      clearInterval(timer);
      subscription.dispose();
    };
  }, [service, enabled, idsKey, refreshTick]);

  return useMemo(
    () => ({ available: Boolean(service), ...buildKnowledgeCapsuleSummary(rows) }),
    [service, rows],
  );
}
