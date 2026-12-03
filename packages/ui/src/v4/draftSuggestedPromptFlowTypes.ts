import type { ZCodePluginsResolveSuggestedReferenceResult } from "@zcode/shared";

/**
 * 推荐 Prompt 的插件流程类型（区块 1 收窄形态）。
 * 市场订阅下线后「missing → 安装」分支不复存在：流程只剩 ready（直接引用）与
 * disabled（启用本地 seed 官方插件）。类型保留给区块 4 的生命周期扩展。
 */

export interface DraftSuggestedPluginFlow {
  anchorItemId: string;
  plugin: { stableId: string; label: string };
  result?: ZCodePluginsResolveSuggestedReferenceResult;
}

export interface ConversationDraftSuggestedPromptsContainerProps {
  className?: string;
  workspacePath: string;
  workspaceIdentity?: string;
  remoteSessionId?: string;
  isDesktop?: boolean;
}
