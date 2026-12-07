import { useEffect, useState } from "react";
import type {
  ExtensionUiPermission,
  IPlatformService,
  PluginPanelSessionMenuItem,
} from "@zcode/shared";
import {
  EXTENSION_SESSION_MENU_MAX_DEPTH,
  EXTENSION_SESSION_MENU_MAX_ITEMS_TOTAL,
  extensionSessionMenuDataKey,
  pluginPanelSessionMenuDocSchema,
} from "@zcode/shared";
import type { IPluginManagementService } from "@zcode/services";
import { usePlatform } from "@/hooks/usePlatform.js";
import { useBaseWorkspaceServices } from "@/hooks/useWorkspaceServices.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { logger } from "@/logger.js";
import {
  useExtensionPanels,
  type ExtensionPanelProjection,
} from "@/hooks/useExtensionPanels.js";
import { useExtensionPanelDialogStore } from "@/extensionPanels/extensionPanelDialogStore.js";
import { ExtensionPanelGlyph } from "@/extensionPanels/extensionPanelIcons.js";

// ============================================================
// 区块 3：会话右键菜单槽位（session-context-menu，spec 第 25 条）。
// 菜单条目不挂沙箱 iframe：宿主按「启用插件 × location」投影出条目，子菜单内容
// 从插件自己的 plugin-data 读取（key 约定见 extensionSessionMenuDataKey），坏数据
// 按「无条目」降级并保留「打开面板」兜底条目——绝不阻塞原生菜单。
// TaskActionMenuContent 同时服务右键菜单（ContextMenu）与头部「更多」（DropdownMenu），
// 两组件通过 Item / Separator / Sub* 注入，本组件不感知具体菜单实现。
// ============================================================

const log = logger;

interface ExtensionSessionMenuPartProps {
  children?: React.ReactNode;
  onSelect?: () => void;
  disabled?: boolean;
  title?: string;
}

type SessionMenuPart = React.ComponentType<ExtensionSessionMenuPartProps>;
type SessionMenuSub = React.ComponentType<{
  children?: React.ReactNode;
  className?: string;
}>;

function flattenAndValidateMenuItems(
  value: unknown,
  pluginId: string,
  source: string,
): PluginPanelSessionMenuItem[] {
  const parsed = pluginPanelSessionMenuDocSchema.safeParse(value);
  if (!parsed.success) {
    if (value !== undefined) {
      log.warn("[extension-panel] invalid session menu document ignored", { pluginId, source });
    }
    return [];
  }
  // 层级 / 总量上限在此收口：schema 只约束单层数量，深树在这里按上限截断；
  // 单个非法条目（无 url / 协议越界）只丢弃自身，不影响兄弟条目。
  const items: PluginPanelSessionMenuItem[] = [];
  let total = 0;
  const walk = (nodes: PluginPanelSessionMenuItem[], depth: number): boolean => {
    for (const node of nodes) {
      if (total >= EXTENSION_SESSION_MENU_MAX_ITEMS_TOTAL || depth > EXTENSION_SESSION_MENU_MAX_DEPTH) {
        return false;
      }
      if (node.children && node.children.length > 0) {
        total += 1;
        items.push(node);
        if (!walk(node.children, depth + 1)) return false;
        continue;
      }
      if (!node.url) continue;
      let urlAllowed = false;
      try {
        const parsedUrl = new URL(node.url);
        // 与面板 open-external 同一条协议边界：仅 http/https，其余一律丢弃。
        urlAllowed = parsedUrl.protocol === "http:" || parsedUrl.protocol === "https:";
      } catch {
        urlAllowed = false;
      }
      if (!urlAllowed) continue;
      total += 1;
      items.push(node);
    }
    return true;
  };
  const complete = walk(parsed.data.items, 1);
  if (!complete) {
    log.warn("[extension-panel] session menu document truncated by limits", {
      pluginId,
      source,
      depthLimit: EXTENSION_SESSION_MENU_MAX_DEPTH,
      totalLimit: EXTENSION_SESSION_MENU_MAX_ITEMS_TOTAL,
    });
  }
  return items;
}

/**
 * 读取一个插件面板的菜单条目：会话条目（`${panelId}:${taskId}`）在前、全局条目
 * （`${panelId}`）在后。读取失败（远端工作区、插件 dataPath 异常等）按无条目降级。
 */
async function readSessionMenuItems(
  pluginService: IPluginManagementService,
  panel: ExtensionPanelProjection,
  workspacePath: string,
  workspaceIdentity: string | undefined,
  taskId: string,
): Promise<PluginPanelSessionMenuItem[]> {
  const readDoc = async (key: string, source: string) => {
    try {
      const result = await pluginService.getPluginPanelData({
        workspacePath,
        ...(workspaceIdentity ? { workspaceIdentity } : {}),
        pluginId: panel.pluginId,
        key,
      });
      return result.found ? flattenAndValidateMenuItems(result.value, panel.pluginId, source) : [];
    } catch (error) {
      log.warn("[extension-panel] failed to read session menu document", {
        pluginId: panel.pluginId,
        key,
        message: error instanceof Error ? error.message : String(error),
      });
      return [];
    }
  };
  const [sessionItems, globalItems] = await Promise.all([
    readDoc(extensionSessionMenuDataKey(panel.panelId, taskId), "session"),
    readDoc(panel.panelId, "global"),
  ]);
  return [...globalItems, ...sessionItems];
}

export function ExtensionSessionContextMenuSection({
  workspacePath,
  workspaceIdentity,
  taskId,
  taskTitle,
  Item,
  Separator,
  Sub,
  SubTrigger,
  SubContent,
}: {
  workspacePath: string;
  workspaceIdentity?: string;
  taskId: string;
  /** 原任务标题（可空）：随 invocationContext 下发，管理面板用它展示可读名称。 */
  taskTitle?: string;
  Item: SessionMenuPart;
  Separator: SessionMenuSub;
  Sub: SessionMenuSub;
  SubTrigger: SessionMenuSub;
  SubContent: SessionMenuSub;
}) {
  const { intl, locale } = useZCodeIntl();
  const platform: IPlatformService = usePlatform();
  const panels = useExtensionPanels("session-context-menu");
  const pluginService = useBaseWorkspaceServices().pluginManagementService;
  const [itemsByPanel, setItemsByPanel] = useState<Record<string, PluginPanelSessionMenuItem[]>>(
    () => ({}),
  );

  useEffect(() => {
    if (panels.length === 0) return;
    let cancelled = false;
    void (async () => {
      const entries = await Promise.all(
        panels.map(async (panel) => {
          const items = await readSessionMenuItems(
            pluginService,
            panel,
            workspacePath,
            workspaceIdentity,
            taskId,
          );
          return [panel.panelId, items] as const;
        }),
      );
      if (cancelled) return;
      setItemsByPanel(Object.fromEntries(entries));
    })();
    return () => {
      cancelled = true;
    };
  }, [panels, pluginService, taskId, workspaceIdentity, workspacePath]);

  if (panels.length === 0) return null;

  const openPanelForTask = (panel: ExtensionPanelProjection) => {
    // 用户拍板：菜单里的「新增 / 打开面板」是眼前一个小弹窗，不盖会话区（区别于
    // sidebar-item / header-action 的全页浮层，那两个仍走 pageStore）。
    useExtensionPanelDialogStore.getState().open({
      pluginId: panel.pluginId,
      pluginName: panel.pluginName,
      panelId: panel.panelId,
      title: panel.title,
      entry: panel.entry,
      permissions: panel.permissions as readonly ExtensionUiPermission[],
      rootPath: panel.rootPath,
      ...(panel.icon !== undefined ? { icon: panel.icon } : {}),
      invocationContext: {
        source: "context-menu",
        taskId,
        ...(taskTitle ? { taskTitle } : {}),
      },
    });
  };

  const openExternalUrl = (url: string) => {
    try {
      const parsedUrl = new URL(url);
      if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") return;
      platform.openExternal(parsedUrl.toString());
    } catch {
      // 非法 URL 在文档解析阶段已丢弃，这里只是兜底。
    }
  };

  const resolveEmptyLabel = (panel: ExtensionPanelProjection) =>
    panel.menuEmptyLabelI18n?.[locale] ??
    panel.menuEmptyLabel ??
    intl.formatMessage({ id: "extensionPanels.contextMenuOpenPanel" });

  const renderEntry = (entry: PluginPanelSessionMenuItem, depth: number): React.ReactNode => {
    if (entry.children && entry.children.length > 0) {
      if (depth >= EXTENSION_SESSION_MENU_MAX_DEPTH) return null;
      return (
        <Sub key={entry.id}>
          <SubTrigger>{entry.label}</SubTrigger>
          <SubContent>
            {entry.children.map((child) => renderEntry(child, depth + 1))}
          </SubContent>
        </Sub>
      );
    }
    if (!entry.url) return null;
    const url = entry.url;
    return (
      <Item key={entry.id} onSelect={() => openExternalUrl(url)} title={url}>
        {entry.label}
      </Item>
    );
  };

  return (
    <>
      {panels.map((panel) => {
        const items = itemsByPanel[panel.panelId];
        return (
          <Sub key={`${panel.pluginId}::${panel.panelId}`}>
            <SubTrigger>
              <ExtensionPanelGlyph icon={panel.icon} className="size-4" />
              <span className="min-w-0 flex-1 truncate">{panel.title}</span>
            </SubTrigger>
            <SubContent className="w-52">
              {items === undefined ? (
                <Item disabled>
                  {intl.formatMessage({ id: "extensionPanels.contextMenuLoading" })}
                </Item>
              ) : (
                <>
                  {items.length > 0
                    ? items.map((entry) => renderEntry(entry, 1))
                    : null}
                  {items.length > 0 ? <Separator /> : null}
                </>
              )}
              <Item onSelect={() => openPanelForTask(panel)}>{resolveEmptyLabel(panel)}</Item>
            </SubContent>
          </Sub>
        );
      })}
    </>
  );
}
