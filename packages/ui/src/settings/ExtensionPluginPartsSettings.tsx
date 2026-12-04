import { useMemo } from "react";
import { isExtensionPanelMountPointId, type ExtensionPanelMountPointId } from "@zcode/shared";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { usePluginManagementStore } from "@/store/pluginManagementStore.js";
import { ExtensionPanelPartRow } from "@/extensionPanels/ExtensionPanelPartRow.js";
import {
  resolveVisibleExtensionSessionPanels,
  setExtensionPanelEnabled,
  useExtensionPanelSessionStore,
  type ExtensionSwitchPanel,
} from "@/extensionPanels/extensionPanelSessionStore.js";
import { extensionPanelPageKey } from "@/extensionPanels/extensionPanelPageStore.js";
import { resolveExtensionPanelTitle } from "@/hooks/useExtensionPanels.js";

// 区块 3：设置 → 扩展插件 → 插件详情 →「界面部件」（全局基线，用户拍板）。
// 列出该插件的**全部**界面面板（任何槽位）及全局开关；会话区三槽位可在顶部 Dock 按会话
// 单独调整（会话层优先）。独占互斥只对侧边轨生效，裁决需要看到同侧其他插件的轨面板。

interface PartDescriptor {
  id: string;
  title: string;
  titleI18n?: Record<string, string>;
  icon?: string;
  location: string;
}

export function ExtensionPluginPartsSettings({
  pluginId,
  parts,
}: {
  pluginId: string;
  parts: readonly PartDescriptor[];
}) {
  const { intl, locale } = useZCodeIntl();
  const plugins = usePluginManagementStore((state) => state.plugins);
  const globalHidden = useExtensionPanelSessionStore((state) => state.global);
  const switchPanels = useMemo<ExtensionSwitchPanel[]>(
    () =>
      plugins.flatMap((plugin) =>
        plugin.source === "extension" && plugin.enabled && plugin.ui
          ? plugin.ui.panels
              .filter((panel) => isExtensionPanelMountPointId(panel.location))
              .map((panel) => ({
                pluginId: plugin.id,
                panelId: panel.id,
                // filter 已用类型守卫保证是注册表内槽位（回调间收窄会丢失，显式断言）。
                location: panel.location as ExtensionPanelMountPointId,
                layout: panel.layout ?? "stack",
              }))
          : [],
      ),
    [plugins],
  );
  const visibleParts = useMemo(
    () => resolveVisibleExtensionSessionPanels(switchPanels, globalHidden),
    [globalHidden, switchPanels],
  );
  if (parts.length === 0) return null;

  return (
    <section className="space-y-1" data-testid="extensions-ui-parts" data-plugin-id={pluginId}>
      <div className="text-ui-caption font-medium text-foreground-subtle">
        {intl.formatMessage({ id: "extensionPanels.partsSection" })}
      </div>
      <ul className="flex flex-col gap-0.5">
        {parts.map((part) => {
          const key = extensionPanelPageKey(pluginId, part.id);
          return (
            <ExtensionPanelPartRow
              key={key}
              testId="extensions-ui-part"
              panelId={part.id}
              icon={part.icon}
              title={resolveExtensionPanelTitle(part, locale)}
              location={part.location as ExtensionPanelMountPointId}
              visible={visibleParts.has(key)}
              onCheckedChange={(checked) =>
                // 被顶掉的独占部件在这里显示为关：开 = 置为开启并顶掉同侧其他。
                setExtensionPanelEnabled(
                  "",
                  "global",
                  { pluginId, panelId: part.id },
                  switchPanels,
                  checked,
                )
              }
            />
          );
        })}
      </ul>
      <p className="text-ui-caption text-foreground-subtlest">
        {intl.formatMessage({ id: "extensionPanels.partsSectionHint" })}
      </p>
    </section>
  );
}
