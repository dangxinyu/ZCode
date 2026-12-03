/* oxlint-disable eslint(max-lines) -- 推荐 Prompt 同时收口 latest-wins、可信解析与 Composer 收尾，拆分会打散这条状态机。 */
import { useIsOfficeMode } from "@/hooks/useInterfaceMode.js";
import { useSettings } from "@/hooks/useSettingService.js";
import { useOnboardingRecordService } from "@/hooks/useOnboardingRecordService.js";
import {
  advanceRecommendedPromptPane,
  getRecommendedPromptsForPane,
  getRecommendedPromptsRevision,
  registerRecommendedPromptPane,
  subscribeRecommendedPrompts,
  unregisterRecommendedPromptPane,
} from "@/v4/featureSuggestedPromptRotation.js";
import { useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { cn } from "@/components/lib/utils.js";
import { toast } from "@/components/ui/toast.js";
import { usePlatform } from "@/hooks/usePlatform.js";
import { useWorkspaceServicesResolution } from "@/hooks/useWorkspaceServices.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { logger } from "@/logger.js";
import type { AutomationsNavigationTab } from "@/lib/taskNavigationHistory.js";
import { reportPromptTemplateClick } from "@/lib/promptTemplateTelemetry.js";
import { invalidateDeferredDraftSessionForSkillChange } from "@/lib/zcodeDraftSkillInvalidation.js";
import { useZCodeSessionStore } from "@/store/zcodeSessionStore.js";
import {
  ConversationDraftSuggestedPrompts,
  type DraftSuggestedPromptItem,
} from "@/v4/ConversationDraftSuggestedPrompts.js";
import { buildDraftSuggestedPluginMention } from "@/v4/draftSuggestedPromptPrefill.js";
import { resolveDraftSuggestedPromptText } from "@/v4/draftSuggestedPromptItems.js";
import {
  DRAFT_SUGGESTED_PROMPT_NAVIGATE_AUTOMATIONS,
  DRAFT_SUGGESTED_PROMPT_NAVIGATE_AUTOMATIONS_OFFPEAK,
} from "@/v4/draftSuggestedPromptItems.js";
import { useDraftSuggestedPromptItems } from "@/v4/useDraftSuggestedPromptItems.js";
import { getComposerDraftRevision } from "@/v4/composer/composerDraftRevision.js";
import { useComposerTextInsertApplied } from "@/v4/useComposerTextInsertApplied.js";
import type { ZCodePluginsResolveSuggestedReferenceResult } from "@zcode/shared";

type Props = ConversationDraftSuggestedPromptsContainerProps & {
  className?: string;
  workspacePath: string;
  workspaceIdentity?: string;
  remoteSessionId?: string;
  isDesktop?: boolean;
  proactive?: boolean;
  onOpenAutomations?: (automationTab?: AutomationsNavigationTab) => void;
};

import type { ConversationDraftSuggestedPromptsContainerProps } from "@/v4/draftSuggestedPromptFlowTypes.js";

export function ConversationDraftSuggestedPromptsContainer({
  className,
  proactive = false,
  workspacePath,
  workspaceIdentity,
  remoteSessionId,
  onOpenAutomations,
  isDesktop = false,
}: Props) {
  const { intl, locale } = useZCodeIntl();
  const platform = usePlatform();
  const isOfficeMode = useIsOfficeMode();
  const { update } = useSettings();
  const onboardingRecordService = useOnboardingRecordService();
  const recommendationPaneId = useId();
  const recommendationMode = isOfficeMode ? "office" : "coding";
  const recommendationRevision = useSyncExternalStore(
    subscribeRecommendedPrompts,
    getRecommendedPromptsRevision,
  );
  useEffect(() => {
    if (!proactive) return;
    registerRecommendedPromptPane(recommendationPaneId, recommendationMode);
    return () => unregisterRecommendedPromptPane(recommendationPaneId);
  }, [proactive, recommendationMode, recommendationPaneId]);
  const recommendedItems = useMemo(
    () => getRecommendedPromptsForPane(recommendationPaneId, recommendationMode),
    [recommendationMode, recommendationPaneId, recommendationRevision],
  );
  const [closing, setClosing] = useState(false);
  const closeRecommendations = async () => {
    setClosing(true);
    try {
      // 关闭按钮与引导、设置页共用持久化设置，避免另一份本地开关重新显示推荐。
      await update({ proactiveSuggestionsEnabled: false });
      // 手动修改反向回写 record，换号同步时不会把已关闭的推荐复活；失败不阻塞关闭流程。
      await onboardingRecordService
        ?.updateRecordPreferences({ proactiveSuggestionsEnabled: false })
        .catch((cause: unknown) => {
          logger.warn("[v4-suggested-prompts] 回写引导记录失败", { error: String(cause) });
        });
    } catch (error) {
      logger.warn("[v4-suggested-prompts] 关闭推荐失败", { error: String(error) });
      toast(intl.formatMessage({ id: "chat.officeSuggestions.closeError" }));
    } finally {
      setClosing(false);
    }
  };
  const resolution = useWorkspaceServicesResolution(
    workspacePath,
    remoteSessionId,
    workspaceIdentity,
  );
  // Plugin RPC 是异步的；草稿只允许最后一次点击收尾。
  const requestVersionRef = useRef(0);
  const [mutating, setMutating] = useState(false);
  const workspaceKey = workspaceIdentity?.trim() || workspacePath;
  const allItems = useDraftSuggestedPromptItems({
    clientScenesService: resolution.services.clientScenesService,
    rpcReady: resolution.rpcReady,
    workspaceKey,
  });
  const items = useMemo(
    () =>
      (proactive ? recommendedItems : allItems).filter(
        (item) =>
          !item.actions?.some(
            (action) =>
              action === DRAFT_SUGGESTED_PROMPT_NAVIGATE_AUTOMATIONS ||
              action === DRAFT_SUGGESTED_PROMPT_NAVIGATE_AUTOMATIONS_OFFPEAK,
          ) || Boolean(onOpenAutomations),
      ),
    [allItems, onOpenAutomations, proactive, recommendedItems],
  );
  const waitForComposerTextInsertApplied = useComposerTextInsertApplied(
    workspacePath,
    workspaceIdentity,
  );

  const targetParams = useCallback(
    () => ({
      workspacePath,
      ...(workspaceIdentity ? { workspaceIdentity } : {}),
      ...(resolution.remoteSessionId ? { remoteSessionId: resolution.remoteSessionId } : {}),
    }),
    [resolution.remoteSessionId, workspaceIdentity, workspacePath],
  );

  useEffect(() => {
    // workspace/attachment 切换后丢弃旧点击的迟到结果。
    requestVersionRef.current += 1;
  }, [resolution.remoteSessionId, workspaceKey]);

  const prependResolvedPlugin = useCallback(
    (plugin: { stableId: string; label: string }, requestVersion: number, icon?: string) => {
      if (requestVersion !== requestVersionRef.current) return null;
      // 推荐流程的状态与展示图标都由目标 Host 的同一次可信解析返回；当前不存在
      // workspace 级 Plugin，再读取 referenceCatalog 会重复校验并引入额外 RPC。
      const mention = buildDraftSuggestedPluginMention(plugin, icon);
      return useZCodeSessionStore
        .getState()
        .requestComposerTextInsert(
          workspacePath,
          mention.markdown,
          workspaceIdentity,
          mention,
          "prepend-if-missing",
        );
    },
    [workspaceIdentity, workspacePath],
  );

  const replacePlainPrompt = useCallback(
    (prompt: string, requestVersion: number, expectedRevision?: number) => {
      if (
        requestVersion !== requestVersionRef.current ||
        (expectedRevision !== undefined &&
          getComposerDraftRevision(workspacePath, workspaceIdentity) !== expectedRevision)
      ) {
        return null;
      }
      return useZCodeSessionStore
        .getState()
        .requestComposerTextInsert(workspacePath, prompt, workspaceIdentity);
    },
    [workspaceIdentity, workspacePath],
  );

  const replaceWithResolvedPluginAndPrompt = useCallback(
    (
      plugin: { stableId: string; label: string },
      prompt: string,
      requestVersion: number,
      expectedRevision: number,
      icon?: string,
    ) => {
      if (
        requestVersion !== requestVersionRef.current ||
        getComposerDraftRevision(workspacePath, workspaceIdentity) !== expectedRevision
      ) {
        return null;
      }
      if (prompt.includes("](plugin://")) {
        // 正文已有插件引用时交给 Composer 解析全部内联提及。目标插件已在正文中就保留
        // 原位置，否则只补一次前置引用；单个 mention 的旧路径会让其余引用退化为裸文本。
        const hasTarget = prompt.includes(`(plugin://${plugin.stableId})`);
        const text = hasTarget
          ? prompt
          : `${buildDraftSuggestedPluginMention(plugin, icon).markdown} ${prompt}`;
        return useZCodeSessionStore
          .getState()
          .requestComposerTextInsert(workspacePath, text, workspaceIdentity);
      }
      const mention = buildDraftSuggestedPluginMention(plugin, icon);
      const text = prompt.trim() ? `${mention.markdown} ${prompt.trim()}` : mention.markdown;
      return useZCodeSessionStore
        .getState()
        .requestComposerTextInsert(workspacePath, text, workspaceIdentity, mention);
    },
    [workspaceIdentity, workspacePath],
  );

  const invalidateDraftSkills = useCallback(
    (requestVersion: number) =>
      invalidateDeferredDraftSessionForSkillChange({
        zcodeSessionService: resolution.services.zcodeSessionService,
        workspacePath,
        workspaceIdentity,
        reason: "suggested-prompt-plugin-change",
      }).then(() => requestVersion === requestVersionRef.current),
    [resolution.services.zcodeSessionService, workspaceIdentity, workspacePath],
  );

  const handleSelect = useCallback(
    async (item: DraftSuggestedPromptItem) => {
      const requestVersion = requestVersionRef.current + 1;
      requestVersionRef.current = requestVersion;
      const templateName = resolveDraftSuggestedPromptText(item.label, locale);
      const prompt = resolveDraftSuggestedPromptText(item.prompt, locale);
      if (isDesktop) {
        // 埋点是旁路观测，必须早于导航或异步插件解析，且不能阻塞既有交互。
        void reportPromptTemplateClick(platform, {
          templateId: item.id,
          templateName,
          templatePrompt: prompt,
        });
      }
      if (
        onOpenAutomations &&
        item.actions?.includes(DRAFT_SUGGESTED_PROMPT_NAVIGATE_AUTOMATIONS_OFFPEAK)
      ) {
        onOpenAutomations("idle");
        return;
      }
      if (
        onOpenAutomations &&
        item.actions?.includes(DRAFT_SUGGESTED_PROMPT_NAVIGATE_AUTOMATIONS)
      ) {
        onOpenAutomations();
        return;
      }
      const plugin = item.plugin
        ? {
            stableId: item.plugin.stableId,
            label: resolveDraftSuggestedPromptText(item.plugin.label, locale),
          }
        : undefined;

      // 无 Plugin 的推荐项没有远端校验，继续立即替换普通草稿；Plugin-backed 推荐项必须等
      // 可信解析后一次性决定写入纯 prompt 还是 Plugin + prompt，避免 Composer 两阶段更新。
      if (!plugin || !resolution.rpcReady) {
        replacePlainPrompt(prompt, requestVersion);
        return;
      }
      const draftRevision = getComposerDraftRevision(workspacePath, workspaceIdentity);
      let resolved: ZCodePluginsResolveSuggestedReferenceResult;
      try {
        resolved =
          await resolution.services.pluginManagementService.resolveSuggestedPluginReference({
            ...targetParams(),
            clientMode: "desktop-continuous" as const,
            deliveryKind: "desktop-continuous" as const,
            stableId: plugin.stableId,
          });
      } catch (error) {
        if (requestVersion !== requestVersionRef.current) return;
        logger.warn("[v4-suggested-prompts] 推荐插件可信解析失败", {
          error: error instanceof Error ? error.message : String(error),
          pluginId: plugin.stableId,
          workspaceKey,
        });
        replacePlainPrompt(prompt, requestVersion, draftRevision);
        return;
      }
      if (requestVersion !== requestVersionRef.current) return;
      if (resolved.status === "ready") {
        replaceWithResolvedPluginAndPrompt(plugin, prompt, requestVersion, draftRevision, resolved.icon);
        return;
      }
      if (resolved.status !== "disabled") {
        // 市场下线后 missing 不会出现；conflict / unavailable 回退纯 prompt。
        replacePlainPrompt(prompt, requestVersion, draftRevision);
        return;
      }
      // disabled：市场订阅已下线，没有「先安装再启用」；直接启用本地 seed 官方插件。
      setMutating(true);
      try {
        await resolution.services.pluginManagementService.setPluginEnabled({
          ...targetParams(),
          pluginId: plugin.stableId,
          enabled: true,
        });
        if (requestVersion !== requestVersionRef.current) return;
        if (!(await invalidateDraftSkills(requestVersion))) return;
        const composerRequestId = prependResolvedPlugin(plugin, requestVersion, resolved.icon);
        if (composerRequestId === null) return;
        const applied = await waitForComposerTextInsertApplied(
          composerRequestId,
          AbortSignal.timeout(30_000),
        );
        if (requestVersion !== requestVersionRef.current) return;
        if (applied) {
          toast(
            intl.formatMessage(
              { id: "chat.draft.suggestedPrompt.plugin.enabled" },
              { plugin: plugin.label },
            ),
          );
        } else {
          toast(
            intl.formatMessage(
              { id: "chat.draft.suggestedPrompt.plugin.enableFailed" },
              { plugin: plugin.label },
            ),
            { variant: "warning" },
          );
        }
      } catch (error) {
        if (requestVersion !== requestVersionRef.current) return;
        logger.warn("[v4-suggested-prompts] 推荐插件启用失败", {
          error: error instanceof Error ? error.message : String(error),
          pluginId: plugin.stableId,
          workspaceKey,
        });
        toast(
          intl.formatMessage(
            { id: "chat.draft.suggestedPrompt.plugin.enableFailed" },
            { plugin: plugin.label },
          ),
          { variant: "warning" },
        );
        replacePlainPrompt(prompt, requestVersion, draftRevision);
      } finally {
        setMutating(false);
      }
    },
    [
      invalidateDraftSkills,
      isDesktop,
      intl,
      locale,
      onOpenAutomations,
      platform,
      prependResolvedPlugin,
      replacePlainPrompt,
      replaceWithResolvedPluginAndPrompt,
      resolution.rpcReady,
      resolution.services.pluginManagementService,
      targetParams,
      waitForComposerTextInsertApplied,
      workspaceIdentity,
      workspaceKey,
      workspacePath,
    ],
  );

  return (
    <div data-v4-draft-suggested-prompts-slot="true" className={cn(!proactive && "h-8", className)}>
      <ConversationDraftSuggestedPrompts
        // 绝对定位让推荐区脱离 Composer 的正常结构，调试和间距语义都不直观。
        // 旧场景推荐保留固定槽位；主动推荐列表必须由内容撑高，否则多行会溢出并覆盖下方内容。
        items={items}
        layout={proactive ? "list" : "chips"}
        onSelect={handleSelect}
        onRefresh={proactive ? () => advanceRecommendedPromptPane(recommendationPaneId) : undefined}
        onClose={proactive ? closeRecommendations : undefined}
        disabled={mutating || closing}
      />
    </div>
  );
}
