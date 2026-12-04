import { useCallback, useState } from "react";
import type { IPluginManagementService } from "@zcode/services";
import { toast } from "@/components/ui/toast.js";
import { useSelectDirectory } from "@/hooks/usePlatform.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { usePluginManagementStore } from "@/store/pluginManagementStore.js";

// 「扩展插件」分区的两个目录动作（spec plugin-manifest-extensions.md G 节、
// bootstrap/specs/plugin-lifecycle.md L6）：
//   安装 = 选含清单的目录 → plugins/install（缺省停用）；
//   升级 = 选含同名清单的新版本目录 → plugins/upgrade（原子替换，启停态与数据保留）。
// 桌面有系统选目录框；无该能力的端（Web / 远程）由调用方打开服务端目录浏览器选 agent
// 宿主机目录，再直接调 install(path) / upgrade(pluginId, path)。两个 hook 不含 JSX。

interface ExtensionPluginDirectoryActionBase {
  pluginManagementService: IPluginManagementService;
  refresh: () => Promise<void>;
}

export function useExtensionPluginInstall(input: ExtensionPluginDirectoryActionBase): {
  install: (sourcePath: string) => Promise<void>;
  pickAndInstall: (openDirectoryBrowser: () => void) => Promise<void>;
  installing: boolean;
} {
  const { intl } = useZCodeIntl();
  const selectDirectory = useSelectDirectory();
  const installPlugin = usePluginManagementStore((state) => state.installPlugin);
  const [installing, setInstalling] = useState(false);

  const install = useCallback(
    async (sourcePath: string) => {
      setInstalling(true);
      try {
        const result = await installPlugin(sourcePath, input.pluginManagementService);
        if (!result) {
          toast(
            usePluginManagementStore.getState().error ??
              intl.formatMessage({ id: "settings.extensions.install.failed" }),
            { variant: "warning" },
          );
          return;
        }
        if (!result.plugin) {
          toast(
            result.diagnostics.find((diagnostic) => diagnostic.severity === "error")?.message ??
              intl.formatMessage({ id: "settings.extensions.install.failed" }),
            { variant: "warning" },
          );
          return;
        }
        toast(
          intl.formatMessage(
            { id: "settings.extensions.install.success" },
            { plugin: result.plugin.name },
          ),
        );
        await input.refresh();
      } finally {
        setInstalling(false);
      }
    },
    [input.pluginManagementService, input.refresh, installPlugin, intl],
  );

  const pickAndInstall = useCallback(
    async (openDirectoryBrowser: () => void) => {
      const dir = await selectDirectory();
      if (dir) {
        void install(dir);
        return;
      }
      openDirectoryBrowser();
    },
    [install, selectDirectory],
  );

  return { install, pickAndInstall, installing };
}

export function useExtensionPluginUpgrade(
  input: ExtensionPluginDirectoryActionBase & {
    onPickDirectory: (pluginId: string) => void;
  },
): {
  upgrade: (pluginId: string, sourcePath: string) => Promise<void>;
  pickAndUpgrade: (pluginId: string) => Promise<void>;
} {
  const { intl } = useZCodeIntl();
  const selectDirectory = useSelectDirectory();
  const upgradePlugin = usePluginManagementStore((state) => state.upgradePlugin);

  const upgrade = useCallback(
    async (pluginId: string, sourcePath: string) => {
      const result = await upgradePlugin(pluginId, sourcePath, input.pluginManagementService);
      const failedMessage = intl.formatMessage(
        { id: "settings.extensions.upgrade.failed" },
        { plugin: pluginId },
      );
      if (!result) {
        toast(usePluginManagementStore.getState().error ?? failedMessage, { variant: "warning" });
        return;
      }
      // 被拒（清单非法 / name 不符 / 未安装）时 plugin 缺席；诊断文案用升级失败的兜底。
      if (!result.plugin) {
        toast(
          result.diagnostics.find((diagnostic) => diagnostic.severity === "error")?.message ??
            failedMessage,
          { variant: "warning" },
        );
        return;
      }
      toast(
        intl.formatMessage(
          { id: "settings.extensions.upgrade.success" },
          { plugin: result.plugin.name, version: result.plugin.version ?? "?" },
        ),
      );
      await input.refresh();
    },
    [input.pluginManagementService, input.refresh, intl, upgradePlugin],
  );

  const pickAndUpgrade = useCallback(
    async (pluginId: string) => {
      const dir = await selectDirectory();
      if (dir) {
        void upgrade(pluginId, dir);
        return;
      }
      input.onPickDirectory(pluginId);
    },
    [input.onPickDirectory, selectDirectory, upgrade],
  );

  return { upgrade, pickAndUpgrade };
}
