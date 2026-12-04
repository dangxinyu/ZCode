import { useEffect } from "react";
import { useWorkspaceServicesResolution } from "@/hooks/useWorkspaceServices.js";
import { usePluginManagementStore } from "@/store/pluginManagementStore.js";

/**
 * 区块 3：图标入口槽位（sidebar-item / header-action）的数据水合。
 * pluginManagementStore 原本只在设置分区初始化；图标入口常驻工作区，必须在不进
 * 设置的情况下也有投影数据。与 ExtensionsSection 同一 store、同一身份 key 与
 * user scope 守卫（无第二状态、无第二条加载路径）。
 */
export function useExtensionPanelHydration(params: {
  workspacePath?: string | null;
  workspaceIdentity?: string;
}): void {
  const { workspacePath, workspaceIdentity } = params;
  const targetServiceResolution = useWorkspaceServicesResolution(
    workspacePath ?? undefined,
    undefined,
    workspaceIdentity,
  );
  const { pluginManagementService } = targetServiceResolution.services;
  const initializedFor = usePluginManagementStore((state) => state.workspacePath);
  const initializedIdentity = usePluginManagementStore((state) => state.workspaceIdentity);
  const currentConfigScope = usePluginManagementStore((state) => state.configScope);
  const initialize = usePluginManagementStore((state) => state.initialize);
  const targetKey = workspaceIdentity?.trim() || workspacePath || "";
  const storeKey = initializedIdentity?.trim() || initializedFor || "";

  useEffect(() => {
    if (!workspacePath || !targetServiceResolution.rpcReady) return;
    if (storeKey !== targetKey || currentConfigScope !== "user") {
      void initialize({
        workspacePath,
        workspaceIdentity,
        configScope: "user",
        pluginService: pluginManagementService,
      });
    }
  }, [
    currentConfigScope,
    initialize,
    pluginManagementService,
    storeKey,
    targetKey,
    targetServiceResolution.rpcReady,
    workspaceIdentity,
    workspacePath,
  ]);
}
