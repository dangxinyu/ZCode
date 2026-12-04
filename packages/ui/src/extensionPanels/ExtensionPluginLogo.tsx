import { useEffect, useState } from "react";
import type { IPluginManagementService } from "@zcode/services";
import { cn } from "@/components/lib/utils.js";
import { ExtensionPanelGlyph } from "@/extensionPanels/extensionPanelIcons.js";
import { logger } from "@/logger.js";

// 区块 3：插件 logo（清单 ui.logo，插件根内的图片相对路径）。Dock 图标位优先显示它，
// 没有声明 / 加载失败 / 还没取到时回退宿主内置图标（清单 ui.panels[].icon 的词表图标）。
// 图片走与面板资源同一条通道（plugins/panelAsset/get → Blob URL）：不直连网络、同一套
// 路径与体积约束。按「工作区::插件::路径」在模块级缓存，多个挂载点共享一次取图。

const log = logger;

const cache = new Map<string, Promise<string | null>>();

function loadLogo(
  cacheKey: string,
  pluginId: string,
  logo: string,
  workspacePath: string,
  workspaceIdentity: string | undefined,
  pluginService: IPluginManagementService,
): Promise<string | null> {
  const cached = cache.get(cacheKey);
  if (cached) return cached;
  const task = (async () => {
    try {
      const asset = await pluginService.getPluginPanelAsset({
        workspacePath,
        ...(workspaceIdentity ? { workspaceIdentity } : {}),
        pluginId,
        path: logo,
      });
      const bytes = Uint8Array.from(atob(asset.contentBase64), (character) =>
        character.charCodeAt(0),
      );
      return URL.createObjectURL(new Blob([bytes], { type: asset.mime }));
    } catch (error) {
      log.warn("[extension-panel] failed to load plugin logo", {
        pluginId,
        message: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  })();
  cache.set(cacheKey, task);
  return task;
}

export function ExtensionPluginLogo({
  pluginId,
  logo,
  icon,
  workspacePath,
  workspaceIdentity,
  pluginService,
  className,
}: {
  pluginId: string;
  logo?: string;
  /** 回退用的宿主内置图标 id。 */
  icon?: string;
  workspacePath: string;
  workspaceIdentity?: string;
  pluginService: IPluginManagementService;
  className?: string;
}) {
  const cacheKey = `${workspaceIdentity?.trim() || workspacePath}::${pluginId}::${logo ?? ""}`;
  const [url, setUrl] = useState<string | null>(null);

  useEffect(() => {
    if (!logo) {
      setUrl(null);
      return;
    }
    let cancelled = false;
    void loadLogo(cacheKey, pluginId, logo, workspacePath, workspaceIdentity, pluginService).then(
      (result) => {
        if (!cancelled) setUrl(result);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [cacheKey, logo, pluginId, pluginService, workspaceIdentity, workspacePath]);

  if (!url) return <ExtensionPanelGlyph icon={icon} className={className} />;
  return (
    <img
      src={url}
      alt=""
      draggable={false}
      data-testid="extension-plugin-logo"
      className={cn("shrink-0 object-contain", className)}
    />
  );
}
