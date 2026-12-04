import { Fragment, useCallback, useEffect, useMemo, useState } from "react";
import { FolderPlus, Loader2, MoreHorizontal, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button.js";
import { toast } from "@/components/ui/toast.js";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu.js";
import { Switch } from "@/components/ui/switch.js";
import { DirectoryBrowser } from "@/DirectoryBrowser.js";
import { useWorkspaceServicesResolution } from "@/hooks/useWorkspaceServices.js";
import { useSelectDirectory } from "@/hooks/usePlatform.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { SettingsResourceHeaderActions } from "@/settings/SettingsResourceHeaderActions.js";
import { PluginComponentGroups } from "@/settings/PluginComponentGroups.js";
import { PluginWarningList } from "@/settings/InstalledPluginManagement.js";
import { buildInstalledPluginDisplayGroups } from "@/settings/pluginManagedResourceGroups.js";
import { PluginUninstallConfirmDialog } from "@/settings/PluginUninstallConfirmDialog.js";
import { usePluginUninstall } from "@/settings/usePluginUninstall.js";
import { usePluginManagementStore } from "@/store/pluginManagementStore.js";
import { ExtensionPanelContainer } from "@/extensionPanels/ExtensionPanelContainer.js";
import { ExtensionPluginPartsSettings } from "@/settings/ExtensionPluginPartsSettings.js";
import {
  resolveExtensionPanelTitle,
  toExtensionUiPermissions,
} from "@/hooks/useExtensionPanels.js";
import { requestOpenExtensionPanelSidePane } from "@/extensionPanels/extensionPanelRequests.js";
import { ExternalLink } from "lucide-react";

/**
 * 「扩展插件」设置分区（spec plugin-manifest-extensions.md P21 / P22）。
 * 列出经 `<pluginStorageRoot>/extensions/<dir>/` 发现的插件（缺省停用），支持启停与
 * 卸载（删除目录）。区块 1 只有声明语义：面板（`ui` 声明）的设置页挂载在区块 3，
 * 这里只展示声明的组件清单。
 */
export function ExtensionsSection({
  workspacePath,
  workspaceIdentity,
}: {
  workspacePath?: string | null;
  workspaceIdentity?: string;
}) {
  const { intl, locale } = useZCodeIntl();
  const targetServiceResolution = useWorkspaceServicesResolution(
    workspacePath ?? undefined,
    undefined,
    workspaceIdentity,
  );
  const { pluginManagementService } = targetServiceResolution.services;
  const plugins = usePluginManagementStore((state) => state.plugins);
  const pluginDiagnostics = usePluginManagementStore((state) => state.diagnostics);
  const loading = usePluginManagementStore((state) => state.loading);
  const initializedFor = usePluginManagementStore((state) => state.workspacePath);
  const initializedIdentity = usePluginManagementStore((state) => state.workspaceIdentity);
  const currentConfigScope = usePluginManagementStore((state) => state.configScope);
  const initialize = usePluginManagementStore((state) => state.initialize);
  const setEnabled = usePluginManagementStore((state) => state.setEnabled);
  const installPlugin = usePluginManagementStore((state) => state.installPlugin);
  const togglingPluginId = usePluginManagementStore((state) => state.togglingPluginId);
  const operationId = usePluginManagementStore((state) => state.operationId);
  const selectDirectory = useSelectDirectory();
  const [selectedPluginId, setSelectedPluginId] = useState<string | null>(null);
  // 无系统选目录能力的端（Web 等）打开服务端目录浏览器选 agent 宿主机目录（P31）。
  const [browserOpen, setBrowserOpen] = useState(false);
  const [installing, setInstalling] = useState(false);

  const extensionPlugins = useMemo(
    () => plugins.filter((plugin) => plugin.source === "extension"),
    [plugins],
  );
  const selectedPlugin = extensionPlugins.find((plugin) => plugin.id === selectedPluginId) ?? null;
  const targetKey = workspaceIdentity?.trim() || workspacePath || "";
  const storeKey = initializedIdentity?.trim() || initializedFor || "";

  const refresh = useCallback(async () => {
    if (!workspacePath || !targetServiceResolution.rpcReady) return;
    await initialize({
      workspacePath,
      workspaceIdentity,
      configScope: "user",
      pluginService: pluginManagementService,
    });
  }, [
    initialize,
    pluginManagementService,
    targetServiceResolution.rpcReady,
    workspaceIdentity,
    workspacePath,
  ]);

  useEffect(() => {
    if (!workspacePath || !targetServiceResolution.rpcReady) return;
    // 与官方插件分区共用同一 store；按统一身份 key 与 user scope 对齐，避免跨工作区或
    // 从 workspace scope 切回时拿到过期投影。
    if (storeKey !== targetKey || currentConfigScope !== "user") {
      void refresh();
    }
  }, [
    currentConfigScope,
    refresh,
    storeKey,
    targetKey,
    targetServiceResolution.rpcReady,
    workspacePath,
  ]);

  const handleSetEnabled = useCallback(
    async (pluginId: string, enabled: boolean) => {
      const succeeded = await setEnabled(pluginId, enabled, pluginManagementService, "user");
      if (!succeeded) {
        toast(
          usePluginManagementStore.getState().error ??
            intl.formatMessage({ id: "settings.extensions.toggle.failed" }, { plugin: pluginId }),
          { variant: "warning" },
        );
        return;
      }
      toast(
        intl.formatMessage(
          {
            id: enabled
              ? "settings.extensions.toggle.enabled"
              : "settings.extensions.toggle.disabled",
          },
          {
            plugin: plugins.find((candidate) => candidate.id === pluginId)?.name ?? pluginId,
          },
        ),
      );
    },
    [intl, pluginManagementService, plugins, setEnabled],
  );

  const uninstall = usePluginUninstall({
    pluginService: pluginManagementService,
    installedPlugins: [],
    plugins: extensionPlugins,
    operationId,
    onAfterUninstall: refresh,
  });

  const handleInstall = useCallback(
    async (sourcePath: string) => {
      setInstalling(true);
      try {
        const result = await installPlugin(sourcePath, pluginManagementService);
        if (!result) {
          toast(
            usePluginManagementStore.getState().error ??
              intl.formatMessage({ id: "settings.extensions.install.failed" }),
            { variant: "warning" },
          );
          return;
        }
        if (!result.plugin) {
          const reason =
            result.diagnostics.find((diagnostic) => diagnostic.severity === "error")?.message ??
            intl.formatMessage({ id: "settings.extensions.install.failed" });
          toast(reason, { variant: "warning" });
          return;
        }
        toast(
          intl.formatMessage(
            { id: "settings.extensions.install.success" },
            { plugin: result.plugin.name },
          ),
        );
        await refresh();
      } finally {
        setInstalling(false);
      }
    },
    [installPlugin, intl, pluginManagementService, refresh],
  );

  // 桌面有系统选目录框直接选；返回 null = 当前端无该能力，打开服务端目录浏览器——
  // 浏览的正是 agent 宿主机上的目录（本地 Web 与远程同一语义，P31）。
  const handleInstallClick = useCallback(async () => {
    const dir = await selectDirectory();
    if (dir) {
      void handleInstall(dir);
      return;
    }
    setBrowserOpen(true);
  }, [handleInstall, selectDirectory]);

  return (
    <section className="space-y-4" aria-labelledby="extensions-title">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-ui-sm text-foreground-subtle">
          {intl.formatMessage({ id: "settings.extensions.description" })}
        </p>
        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            data-testid="extensions-install-button"
            disabled={installing || operationId !== null}
            onClick={() => void handleInstallClick()}
          >
            {installing ? (
              <Loader2 className="size-4 animate-spin" aria-hidden="true" />
            ) : (
              <FolderPlus className="size-4" aria-hidden="true" />
            )}
            {intl.formatMessage({ id: "settings.extensions.install" })}
          </Button>
          <SettingsResourceHeaderActions onRefresh={() => void refresh()} />
        </div>
      </div>
      {!workspacePath ? null : !targetServiceResolution.rpcReady ? (
        <p className="rounded-xl border border-dashed border-border px-4 py-8 text-center text-ui-base text-foreground-subtle">
          {intl.formatMessage({ id: "common.connecting" })}
        </p>
      ) : loading && extensionPlugins.length === 0 ? (
        <p className="rounded-xl border border-dashed border-border px-4 py-8 text-center text-ui-base text-foreground-subtle">
          {intl.formatMessage({ id: "common.loading" })}
        </p>
      ) : extensionPlugins.length === 0 ? (
        <p className="rounded-xl border border-dashed border-border px-4 py-8 text-center text-ui-base text-foreground-subtle">
          {intl.formatMessage({ id: "settings.extensions.empty" })}
        </p>
      ) : (
        <div className="overflow-hidden rounded-xl bg-surface">
          {extensionPlugins.map((plugin, index) => (
            <Fragment key={plugin.id}>
              {index > 0 ? <div className="h-px bg-border/50" aria-hidden="true" /> : null}
              <div
                className="flex min-w-0 items-center gap-3 px-4 py-3"
                data-testid="extensions-plugin-row"
                data-plugin-id={plugin.id}
              >
                <button
                  type="button"
                  className="flex min-w-0 flex-1 items-center gap-3 text-left outline-none focus-visible:ring-2 focus-visible:ring-input-border-focused"
                  onClick={() =>
                    setSelectedPluginId(plugin.id === selectedPluginId ? null : plugin.id)
                  }
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <span className="min-w-0 truncate text-ui-base font-medium text-foreground">
                        {plugin.name}
                      </span>
                      {plugin.version ? (
                        <span className="rounded-md bg-background px-1.5 py-0.5 text-ui-xs font-medium text-foreground-subtle">
                          v{plugin.version}
                        </span>
                      ) : null}
                    </div>
                    {plugin.description ? (
                      <div className="mt-0.5 line-clamp-1 text-ui-sm text-foreground-subtle">
                        {plugin.description}
                      </div>
                    ) : null}
                  </div>
                </button>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      aria-label={intl.formatMessage({ id: "common.more" })}
                      className="text-foreground-subtle"
                    >
                      <MoreHorizontal className="size-4" aria-hidden="true" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem
                      variant="destructive"
                      disabled={operationId !== null}
                      onSelect={() => uninstall.requestUninstall(plugin.id)}
                    >
                      <Trash2 className="size-4" aria-hidden="true" />
                      {intl.formatMessage({
                        id: "settings.extensions.uninstall",
                      })}
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
                <div className="flex shrink-0 items-center gap-2">
                  {togglingPluginId === plugin.id ? (
                    <Loader2
                      className="size-4 animate-spin text-foreground-subtle"
                      aria-label={intl.formatMessage({ id: "common.loading" })}
                    />
                  ) : null}
                  <Switch
                    data-testid="extensions-enabled-switch"
                    data-plugin-id={plugin.id}
                    checked={plugin.enabled}
                    disabled={togglingPluginId === plugin.id}
                    aria-busy={togglingPluginId === plugin.id}
                    onCheckedChange={(enabled) => {
                      void handleSetEnabled(plugin.id, enabled);
                    }}
                  />
                </div>
              </div>
              {selectedPlugin?.id === plugin.id ? (
                <div className="space-y-3 border-t border-border/50 bg-background px-4 py-3">
                  {(() => {
                    const warnings = pluginDiagnostics.filter(
                      (diagnostic) =>
                        diagnostic.pluginId === plugin.id && diagnostic.severity === "warning",
                    );
                    return warnings.length > 0 ? <PluginWarningList warnings={warnings} /> : null;
                  })()}
                  {/* 区块 3：界面部件（全局基线）——该插件全部界面面板的全局开关，见 ExtensionPluginPartsSettings。 */}
                  {plugin.enabled ? (
                    <ExtensionPluginPartsSettings
                      pluginId={plugin.id}
                      parts={plugin.ui?.panels ?? []}
                    />
                  ) : null}
                  {/* 区块 3：settings-section 槽位——详情展开挂载、收起卸载（U3-6）；
                      仅启用且 extension 来源的插件投影面板（useExtensionPanels 同一资格裁决）。 */}
                  {plugin.enabled
                    ? (plugin.ui?.panels ?? [])
                        .filter((panel) => panel.location === "settings-section")
                        .map((panel) => (
                          <div
                            key={panel.id}
                            className="overflow-hidden rounded-xl border border-border"
                            data-testid="extensions-panel-card"
                          >
                            <div className="bg-surface px-4 py-2 text-ui-caption font-medium text-foreground-subtle">
                              {resolveExtensionPanelTitle(panel, locale)}
                            </div>
                            <div className="h-64">
                              <ExtensionPanelContainer
                                pluginId={plugin.id}
                                pluginName={plugin.name}
                                panelId={panel.id}
                                title={resolveExtensionPanelTitle(panel, locale)}
                                entry={panel.entry}
                                permissions={toExtensionUiPermissions(panel.permissions ?? [])}
                                rootPath={plugin.rootPath}
                                workspacePath={workspacePath ?? ""}
                                workspaceIdentity={workspaceIdentity}
                                pluginService={pluginManagementService}
                              />
                            </div>
                          </div>
                        ))
                    : null}
                  {/* 区块 3：side-pane 面板的打开入口（经进程内事件进 useAppPanels，U3-6）。 */}
                  {plugin.enabled
                    ? (plugin.ui?.panels ?? [])
                        .filter((panel) => panel.location === "side-pane")
                        .map((panel) => (
                          <Button
                            key={panel.id}
                            type="button"
                            variant="outline"
                            size="sm"
                            data-testid="extensions-panel-open-side-pane"
                            onClick={() =>
                              requestOpenExtensionPanelSidePane({
                                pluginId: plugin.id,
                                pluginName: plugin.name,
                                panelId: panel.id,
                                title: resolveExtensionPanelTitle(panel, locale),
                                entry: panel.entry,
                                permissions: toExtensionUiPermissions(panel.permissions ?? []),
                                rootPath: plugin.rootPath,
                              })
                            }
                          >
                            <ExternalLink className="size-4" aria-hidden="true" />
                            {intl.formatMessage(
                              { id: "extensionPanels.openSidePane" },
                              {
                                panel: resolveExtensionPanelTitle(panel, locale),
                              },
                            )}
                          </Button>
                        ))
                    : null}
                  <PluginComponentGroups groups={buildInstalledPluginDisplayGroups(plugin)} />
                </div>
              ) : null}
            </Fragment>
          ))}
        </div>
      )}
      <PluginUninstallConfirmDialog
        open={uninstall.pendingPlugin !== null}
        pluginName={uninstall.pendingPlugin?.name ?? ""}
        pending={uninstall.uninstalling}
        onCancel={uninstall.cancelUninstall}
        onConfirm={() => void uninstall.confirmUninstall()}
      />
      {browserOpen ? (
        <DirectoryBrowser
          services={targetServiceResolution.services}
          onCancel={() => setBrowserOpen(false)}
          onSelect={(path) => {
            setBrowserOpen(false);
            void handleInstall(path);
          }}
        />
      ) : null}
    </section>
  );
}
