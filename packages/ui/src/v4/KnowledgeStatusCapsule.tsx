// 知识库状态胶囊（spec: packages/ui/specs/session-bottom-dock.md「知识库状态胶囊」）。
// 与 todo / activity 同款 StatusCapsule 范式：共享展开身份 context，popover 展示用量明细。
// 数据由 ConversationStatusPanel 经 useFeatureKnowledgeUsage 取得，本组件只渲染。
// 不提供 CapsulePanelExpandRow：完整分区面板没有知识库分区，展开入口会指向不含该内容的
// 面板（点了没反应的入口比没有入口更糟），按 spec 省略。
import { BookOpenIcon } from "lucide-react";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { StatusCapsule } from "@/v4/StatusCapsule.js";
import type {
  KnowledgeCapsuleSummary,
  KnowledgeUsageRowInput,
} from "@/v4/conversationStatusCapsuleModel.js";

const TOOL_LABEL_IDS: Record<KnowledgeUsageRowInput["tool"], string> = {
  search: "chat.capsule.knowledge.tool.search",
  read: "chat.capsule.knowledge.tool.read",
  propose: "chat.capsule.knowledge.tool.propose",
  recall: "chat.capsule.knowledge.tool.recall",
};
const TOOL_ORDER = ["search", "read", "propose", "recall"] as const;

// 最近使用时间：带日期防止跨天用量被误读成今天；跟随系统区域设置（先例 toLocaleTimeString）。
function formatUsageTime(timestamp: number): string {
  return new Date(timestamp).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function KnowledgeStatusCapsule({ usage }: { usage: KnowledgeCapsuleSummary }) {
  const { intl } = useZCodeIntl();
  if (usage.total <= 0) return null;
  return (
    <StatusCapsule
      id="knowledge"
      icon={<BookOpenIcon className="size-4" />}
      label={intl.formatMessage({ id: "chat.capsule.knowledge.label" })}
      secondary={usage.secondaryCount}
      dataAttributes={{
        "data-kb-usage-total": usage.total,
        "data-kb-feature-count": usage.features.length,
      }}
    >
      <div className="min-w-0">
        <p className="flex h-8 items-center px-2 text-ui-base text-[var(--color-foreground-subtle)]">
          {intl.formatMessage({ id: "chat.capsule.knowledge.detail" })}
        </p>
        <ul className="space-y-0">
          {TOOL_ORDER.filter((tool) => usage.byTool[tool] > 0).map((tool) => (
            <li
              key={tool}
              data-kb-usage-tool={tool}
              className="flex h-8 min-w-0 items-center gap-2 rounded-lg px-2 text-ui-base text-[var(--color-foreground)]"
            >
              <span className="min-w-0 flex-1 truncate">
                {intl.formatMessage({ id: TOOL_LABEL_IDS[tool] })}
              </span>
              <span className="shrink-0 tabular-nums text-[var(--color-foreground-subtle)]">
                {usage.byTool[tool]}
              </span>
            </li>
          ))}
        </ul>
        <div className="border-t border-[var(--color-border)] pt-2">
          {usage.features.length === 0 ? (
            <p className="px-2 py-2 text-ui-base text-[var(--color-foreground-subtlest)]">
              {intl.formatMessage({ id: "chat.capsule.knowledge.noFeatures" })}
            </p>
          ) : (
            <ul className="space-y-0">
              {usage.features.map((feature) => (
                <li
                  key={feature.featureId ?? `name:${feature.featureName}`}
                  data-kb-usage-feature={feature.featureId ?? feature.featureName}
                  className="flex min-h-8 min-w-0 items-center gap-2 rounded-lg px-2 py-1.5 text-ui-base text-[var(--color-foreground)]"
                >
                  <span className="min-w-0 flex-1 truncate" title={feature.featureName}>
                    {feature.featureName}
                  </span>
                  <span className="shrink-0 tabular-nums text-[var(--color-foreground-subtle)]">
                    {intl.formatMessage(
                      { id: "chat.capsule.knowledge.featureCount" },
                      { count: String(feature.count) },
                    )}
                  </span>
                  <span className="shrink-0 tabular-nums text-ui-sm text-[var(--color-foreground-subtlest)]">
                    {formatUsageTime(feature.lastUsedAt)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </StatusCapsule>
  );
}
