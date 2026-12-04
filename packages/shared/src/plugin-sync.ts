export type PluginSyncImportStatus = "synced" | "skipped" | "failed";
export type PluginSyncComponentType = "skills" | "commands" | "hooks" | "mcp" | "tools" | "ui";

/** 区块 4：同步对象为扩展插件；pluginId = `<name>@extension`，directoryName = extensions/ 下的目录名。 */
export interface PluginSyncCandidate {
  id: string;
  name: string;
  pluginId: string;
  directoryName: string;
  description?: string;
  version?: string;
  path: string;
  sizeBytes: number;
  /** 本机启停态（扩展插件缺省停用）。 */
  enabled: boolean;
  componentTypes: PluginSyncComponentType[];
}

export interface PluginSyncCandidateListResult {
  candidates: PluginSyncCandidate[];
  maxArchiveBytes: number;
}

export interface PluginSyncRemoteStatus {
  pluginId: string;
  directoryName: string;
  exists: boolean;
  path?: string;
  reason?: "targetExists";
}

export interface PluginSyncRemoteStatusResult {
  statuses: PluginSyncRemoteStatus[];
}

export interface PluginSyncArchiveExportResult {
  archive: Uint8Array;
  archiveBytes: number;
  plugins: Array<{
    id: string;
    name: string;
    pluginId: string;
    directoryName: string;
    enabled?: boolean;
  }>;
}

export interface PluginSyncImportResultItem {
  name: string;
  pluginId: string;
  directoryName: string;
  status: PluginSyncImportStatus;
  path?: string;
  error?: string;
}

export interface PluginSyncImportResult {
  results: PluginSyncImportResultItem[];
}
