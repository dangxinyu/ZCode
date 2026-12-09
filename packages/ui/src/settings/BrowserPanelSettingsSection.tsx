import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button.js";
import { Input } from "@/components/ui/input.js";
import { useServices } from "@/hooks/useServices.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { logger } from "@/logger.js";
import { setBrowserSurfaceHomepage } from "@/extensionPanels/extensionBrowserSurfaceStore.js";
import { SettingsGroupCard, SettingsRow } from "@/settings/SettingsPageParts.js";
import { usePluginManagementStore } from "@/store/pluginManagementStore.js";

// U3-19 内置化收尾（2026-12-09）：浏览器设置从插件 settings-nav-item 面板转为原生设置分区。
// 数据不动——仍写官方插件 plugin-data（key=homepage，工作区级），与浏览器浮层
// ExtensionBrowserPageOverlay 的读取方共用同一份存储；插件 id 从插件投影解析
// （extension/official 任一启用且 kind:"browser"），缺席时回退官方常量。
// 保存后同步镜像 surface store 的 homepageUrl，运行中的浏览器浮层即刻生效（新开页签）。

const FALLBACK_BROWSER_PLUGIN_ID = "web-browser@zcode-plugins-official";

function resolveBrowserPluginId(
  plugins: ReturnType<typeof usePluginManagementStore.getState>["plugins"],
): string {
  for (const plugin of plugins) {
    if (plugin.source !== "extension" && plugin.source !== "official") continue;
    if (!plugin.enabled || !plugin.ui) continue;
    if (plugin.ui.panels.some((panel) => panel.kind === "browser")) return plugin.id;
  }
  return FALLBACK_BROWSER_PLUGIN_ID;
}

export function BrowserPanelSettingsSection({
  workspacePath,
  workspaceIdentity,
}: {
  workspacePath?: string | null;
  workspaceIdentity?: string;
}) {
  const { intl } = useZCodeIntl();
  const services = useServices();
  const plugins = usePluginManagementStore((state) => state.plugins);
  const pluginId = resolveBrowserPluginId(plugins);
  const [homepage, setHomepage] = useState("");
  const [loadFailed, setLoadFailed] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!pluginId || !workspacePath) return;
    let cancelled = false;
    services.pluginManagementService
      .getPluginPanelData({
        workspacePath,
        ...(workspaceIdentity ? { workspaceIdentity } : {}),
        pluginId,
        key: "homepage",
      })
      .then((result) => {
        if (cancelled) return;
        if (result?.found && typeof result.value === "string") {
          setHomepage(result.value);
        }
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setLoadFailed(true);
        logger.warn("[browser-panel-settings] failed to load homepage", {
          error: error instanceof Error ? error.message : String(error),
        });
      });
    return () => {
      cancelled = true;
    };
  }, [pluginId, services, workspaceIdentity, workspacePath]);

  const handleSave = useCallback(() => {
    if (!pluginId || !workspacePath || saving) return;
    const value = homepage.trim();
    setSaving(true);
    setStatus(null);
    services.pluginManagementService
      .setPluginPanelData({
        workspacePath,
        ...(workspaceIdentity ? { workspaceIdentity } : {}),
        pluginId,
        key: "homepage",
        value,
      })
      .then(() => {
        // 镜像进 surface store：已打开的浏览器浮层新开页签立即用新首页。
        setBrowserSurfaceHomepage(value || null);
        setStatus(
          value
            ? intl.formatMessage({ id: "settings.browserPanel.savedUrl" })
            : intl.formatMessage({ id: "settings.browserPanel.savedBlank" }),
        );
      })
      .catch((error: unknown) => {
        setStatus(
          intl.formatMessage(
            { id: "settings.browserPanel.saveFailed" },
            { message: error instanceof Error ? error.message : String(error) },
          ),
        );
      })
      .finally(() => {
        setSaving(false);
      });
  }, [homepage, intl, pluginId, saving, services, workspaceIdentity, workspacePath]);

  return (
    <section className="space-y-3" data-testid="browser-panel-settings-section">
      <div>
        <div className="text-ui-base font-medium text-foreground">
          {intl.formatMessage({ id: "settings.browserPanel.section" })}
        </div>
        <div className="mt-0.5 text-ui-sm text-foreground-subtle">
          {intl.formatMessage({ id: "settings.browserPanel.sectionDescription" })}
        </div>
      </div>
      <SettingsGroupCard>
        <SettingsRow
          label={intl.formatMessage({ id: "settings.browserPanel.homepage" })}
          description={intl.formatMessage({ id: "settings.browserPanel.homepageHint" })}
          control={
            <Button
              type="button"
              size="sm"
              disabled={saving || !workspacePath || loadFailed}
              onClick={handleSave}
              data-testid="browser-panel-homepage-save"
            >
              {intl.formatMessage({ id: "settings.browserPanel.save" })}
            </Button>
          }
          controlLayout="wide"
          detail={
            <Input
              type="text"
              value={homepage}
              spellCheck={false}
              disabled={!workspacePath || loadFailed}
              placeholder={intl.formatMessage({ id: "settings.browserPanel.homepagePlaceholder" })}
              onChange={(event) => {
                setHomepage(event.target.value);
                setStatus(null);
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  handleSave();
                }
              }}
              data-testid="browser-panel-homepage-input"
              className="w-full"
            />
          }
        />
        {status ? (
          <div
            className="px-4 pb-3 text-ui-sm text-foreground-subtle"
            data-testid="browser-panel-homepage-status"
          >
            {status}
          </div>
        ) : null}
      </SettingsGroupCard>
    </section>
  );
}
