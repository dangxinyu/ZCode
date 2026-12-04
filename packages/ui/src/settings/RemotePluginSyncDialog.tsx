import { useCallback, useEffect, useState } from "react";
import type {
  PluginSyncCandidate,
  PluginSyncRemoteStatus,
  ZCodeInstalledPluginSummary,
} from "@zcode/shared";
import type { IPluginSyncService, IZCodeAgentService } from "@zcode/services";
import type { RemoteTarget } from "@zcode/shared";
import { formatRemoteSkillSyncTarget } from "@/settings/RemoteSkillSyncDialog.js";
import { Button } from "@/components/ui/button.js";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog.js";
import { PluginAvatar } from "@/settings/PluginAvatar.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";

/**
 * 远程插件同步对话框（区块 4 形态，spec bootstrap/specs/plugin-lifecycle.md L16–L18）。
 *
 * 同步对象与顺序：
 *   1. 扩展插件**内容**：本机 `extensions/` → 归档 → 远端 `extensions/`（远端已存在的跳过）；
 *   2. **启停态**：本地全部已安装插件的启用态镜像到远端（经远端 plugins/setEnabled，
 *      远端的工具热应用在同一入口生效）。
 * 市场源镜像管线随市场下线删除。
 */

type RemotePluginSyncAgentService = Pick<
  IZCodeAgentService,
  "getPluginsOverview" | "setPluginEnabled"
>;

interface RemotePluginSyncDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  localPluginSyncService?: IPluginSyncService | null;
  remotePluginSyncService?: IPluginSyncService | null;
  localZCodeAgentService?: RemotePluginSyncAgentService | null;
  remoteZCodeAgentService?: RemotePluginSyncAgentService | null;
  remoteTarget: RemoteTarget;
  localWorkspacePath?: string;
  workspacePath: string;
  workspaceIdentity?: string;
  onSynced: () => Promise<void> | void;
}

export function RemotePluginSyncDialog(props: RemotePluginSyncDialogProps) {
  const { intl } = useZCodeIntl();
  const {
    localPluginSyncService,
    localZCodeAgentService,
    onOpenChange,
    onSynced,
    open,
    remotePluginSyncService,
    remoteTarget,
    remoteZCodeAgentService,
  } = props;
  const [plugins, setPlugins] = useState<ZCodeInstalledPluginSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [done, setDone] = useState(0);
  const [extensionCandidates, setExtensionCandidates] = useState<PluginSyncCandidate[]>([]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    setDone(0);
    void (async () => {
      try {
        const overview = await localZCodeAgentService?.getPluginsOverview({
          workspacePath: props.workspacePath,
          ...(props.workspaceIdentity ? { workspaceIdentity: props.workspaceIdentity } : {}),
        });
        if (!cancelled) setPlugins(overview?.installedPlugins ?? []);
        // 区块 4：扩展插件内容候选来自本机 extensions/ 目录（plugin-sync 服务）。
        const candidates = localPluginSyncService
          ? (await localPluginSyncService.listLocalUserPluginCandidates()).candidates
          : [];
        if (!cancelled) setExtensionCandidates(candidates);
      } catch (cause) {
        if (!cancelled) {
          setError(cause instanceof Error ? cause.message : String(cause));
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [
    localPluginSyncService,
    localZCodeAgentService,
    open,
    props.workspaceIdentity,
    props.workspacePath,
  ]);

  const syncEnabledStates = useCallback(async () => {
    if (!remoteZCodeAgentService) return;
    setRunning(true);
    setError(null);
    try {
      const remoteOverview = await remoteZCodeAgentService.getPluginsOverview({
        workspacePath: props.workspacePath,
        ...(props.workspaceIdentity ? { workspaceIdentity: props.workspaceIdentity } : {}),
        configScope: "user",
      });
      const remoteEnabledById = new Map(
        (remoteOverview?.installedPlugins ?? []).map((plugin) => [plugin.id, plugin.enabled]),
      );
      let completed = 0;
      // 区块 4 L16：扩展插件内容同步——远端没有的才搬，已存在的跳过（升级走远端自己的 upgrade）。
      const extensionPlugins = extensionCandidates.filter((candidate) =>
        plugins.some((plugin) => plugin.id === candidate.pluginId),
      );
      if (localPluginSyncService && remotePluginSyncService && extensionPlugins.length > 0) {
        const remote = await remotePluginSyncService.listRemoteUserPluginStatuses({
          plugins: extensionPlugins.map((candidate) => ({
            pluginId: candidate.pluginId,
            directoryName: candidate.directoryName,
          })),
        });
        const missing = new Set(
          remote.statuses
            .filter((status: PluginSyncRemoteStatus) => !status.exists)
            .map((status) => status.pluginId),
        );
        const toSync = extensionPlugins.filter((candidate) => missing.has(candidate.pluginId));
        if (toSync.length > 0) {
          const exported = await localPluginSyncService.exportPluginsArchive({
            pluginIds: toSync.map((candidate) => candidate.id),
          });
          await remotePluginSyncService.importPluginsArchive({ archive: exported.archive });
        }
      }
      for (const plugin of plugins) {
        // 只镜像本地显式状态；远端已有同名状态且一致时跳过，避免无意义写入。
        if (remoteEnabledById.get(plugin.id) === plugin.enabled) {
          completed += 1;
          continue;
        }
        await remoteZCodeAgentService.setPluginEnabled({
          workspacePath: props.workspacePath,
          ...(props.workspaceIdentity ? { workspaceIdentity: props.workspaceIdentity } : {}),
          pluginId: plugin.id,
          enabled: plugin.enabled,
        });
        completed += 1;
        setDone(completed);
      }
      await onSynced();
      intl.formatMessage({ id: "settings.plugins.remoteSync.done" });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setRunning(false);
    }
  }, [
    extensionCandidates,
    intl,
    localPluginSyncService,
    onSynced,
    plugins,
    props.workspaceIdentity,
    props.workspacePath,
    remotePluginSyncService,
    remoteZCodeAgentService,
  ]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-xl" data-testid="plugin-remote-sync-dialog">
        <DialogHeader>
          <DialogTitle>
            {intl.formatMessage({ id: "settings.plugins.remoteSync.title" })}
          </DialogTitle>
        </DialogHeader>
        <p className="text-ui-sm text-foreground-subtle">
          {intl.formatMessage(
            { id: "settings.plugins.remoteSync.context" },
            { target: formatRemoteSkillSyncTarget(remoteTarget, props.workspacePath) },
          )}
        </p>
        {error ? (
          <p className="rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-ui-sm text-foreground">
            {error}
          </p>
        ) : null}
        <div className="max-h-72 space-y-1 overflow-y-auto rounded-xl bg-surface p-2">
          {loading ? (
            <p className="px-2 py-3 text-ui-sm text-foreground-subtle">
              {intl.formatMessage({ id: "common.loading" })}
            </p>
          ) : plugins.length === 0 ? (
            <p className="px-2 py-3 text-ui-sm text-foreground-subtle">
              {intl.formatMessage({ id: "settings.plugins.remoteSync.empty" })}
            </p>
          ) : (
            plugins.map((plugin) => (
              <div
                key={plugin.id}
                className="flex min-w-0 items-center gap-2 rounded-md px-2 py-1.5"
                data-testid="plugin-remote-sync-row"
                data-plugin-id={plugin.id}
              >
                <PluginAvatar
                  item={{
                    id: plugin.id,
                    name: plugin.name,
                    ...(plugin.listing?.icon ? { icon: plugin.listing.icon } : {}),
                  }}
                  className="size-7 bg-background"
                />
                <span className="min-w-0 flex-1 truncate text-ui-sm text-foreground">
                  {plugin.name}
                </span>
                <span className="text-ui-xs text-foreground-subtle">
                  {plugin.enabled
                    ? intl.formatMessage({ id: "settings.plugins.remoteSync.enabled" })
                    : intl.formatMessage({ id: "settings.plugins.remoteSync.disabled" })}
                </span>
              </div>
            ))
          )}
        </div>
        <div className="flex items-center justify-end gap-2">
          {running ? (
            <span className="text-ui-xs text-foreground-subtle">
              {intl.formatMessage(
                { id: "settings.plugins.remoteSync.progress" },
                { count: String(done), total: String(plugins.length) },
              )}
            </span>
          ) : null}
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            {intl.formatMessage({ id: "common.cancel" })}
          </Button>
          <Button
            type="button"
            disabled={running || loading || plugins.length === 0 || !remoteZCodeAgentService}
            onClick={() => void syncEnabledStates()}
          >
            {intl.formatMessage({ id: "settings.plugins.remoteSync.action" })}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
