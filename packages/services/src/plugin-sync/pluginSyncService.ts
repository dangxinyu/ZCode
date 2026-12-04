/* eslint-disable max-lines -- plugin 同步需要集中维护候选扫描、归档安全、远端判重和配置读取，拆分会增加远端同步回归面。 */
import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { cp, lstat, mkdir, readFile, readdir, realpath, rename, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type {
  PluginSyncCandidate,
  PluginSyncComponentType,
  PluginSyncImportResult,
  PluginSyncRemoteStatus,
} from "@zcode/shared";
import type { IPluginSyncService } from "./pluginSync.js";
import {
  createPluginSyncArchive,
  extractPluginSyncArchive,
  PLUGIN_SYNC_METADATA_ARCHIVE_PATH,
  type PluginSyncArchiveMetadata,
} from "./pluginSyncArchive.js";
import { normalizePluginSyncRelativePath, resolvePluginSyncPathWithin } from "./pluginSyncPath.js";
import { checkRemoteSyncDirectoriesWriteAccess } from "../remote-sync/remoteSyncWriteAccess.js";

// 区块 4（spec apps/zcode-cli/packages/bootstrap/specs/plugin-lifecycle.md L16 / L17）：
// plugin-sync 的同步对象改为**扩展插件**——内容（extensions/<name>/ 目录）与启停态。
// 历史的 `plugins.dirs`（inline）与市场源镜像管线随市场下线一并删除；启停态不在导入侧
// 写配置，由对话框经远端 `plugins/setEnabled` 写入（唯一配置写入口 + 热应用）。

const EXTENSION_PLUGIN_MARKETPLACE = "extension";
const DEFAULT_MAX_ARCHIVE_BYTES = 50 * 1024 * 1024;
const PLUGIN_MANIFEST_RELATIVE_PATHS = [
  [".zcode-plugin", "plugin.json"],
  [".claude-plugin", "plugin.json"],
  [".codex-plugin", "plugin.json"],
] as const;

interface PluginManifestInfo {
  name: string;
  pluginId: string;
  description?: string;
  version?: string;
  componentTypes: PluginSyncComponentType[];
}

export function createPluginSyncService(options?: {
  maxArchiveBytes?: number;
}): IPluginSyncService {
  const maxArchiveBytes = options?.maxArchiveBytes ?? DEFAULT_MAX_ARCHIVE_BYTES;
  return {
    async listLocalUserPluginCandidates() {
      return {
        candidates: await collectLocalExtensionPluginCandidates(),
        maxArchiveBytes,
      };
    },
    async listRemoteUserPluginStatuses(params) {
      const targetRoot = getExtensionPluginsRoot();
      return {
        statuses: params.plugins.map((plugin): PluginSyncRemoteStatus => {
          const directoryName = normalizePluginSyncRelativePath(plugin.directoryName);
          const pluginId = normalizePluginId(plugin.pluginId);
          const targetPath = resolvePluginSyncPathWithin(targetRoot, directoryName);
          return existsSync(targetPath)
            ? { pluginId, directoryName, exists: true, path: targetPath, reason: "targetExists" }
            : { pluginId, directoryName, exists: false };
        }),
      };
    },
    async exportPluginsArchive(params) {
      const candidates = await collectLocalExtensionPluginCandidates();
      const candidateById = new Map(candidates.map((candidate) => [candidate.id, candidate]));
      const selected = params.pluginIds.map((id) => {
        const candidate = candidateById.get(id);
        if (!candidate) {
          throw new Error(`plugin sync candidate not found: ${id}`);
        }
        return candidate;
      });
      const selectedBytes = selected.reduce((total, candidate) => total + candidate.sizeBytes, 0);
      if (selectedBytes > maxArchiveBytes) {
        throw new Error(`plugin sync archive exceeds limit: ${selectedBytes}/${maxArchiveBytes}`);
      }
      const archive = await createPluginSyncArchive({
        entries: await Promise.all(
          selected.map(async (candidate) => ({
            sourcePath: await realpathCandidate(candidate.path),
            archivePath: candidate.directoryName,
          })),
        ),
        metadata: {
          plugins: selected.map((candidate) => ({
            name: candidate.name,
            pluginId: candidate.pluginId,
            directoryName: candidate.directoryName,
            enabled: candidate.enabled,
          })),
        },
      });
      if (archive.byteLength > maxArchiveBytes) {
        throw new Error(
          `plugin sync archive exceeds limit: ${archive.byteLength}/${maxArchiveBytes}`,
        );
      }
      return {
        archive,
        archiveBytes: archive.byteLength,
        plugins: selected.map((candidate) => ({
          id: candidate.id,
          name: candidate.name,
          pluginId: candidate.pluginId,
          directoryName: candidate.directoryName,
          enabled: candidate.enabled,
        })),
      };
    },
    async importPluginsArchive(params) {
      if (params.overwrite) {
        throw new Error("plugin sync overwrite is not supported");
      }
      if (params.archive.byteLength > maxArchiveBytes) {
        throw new Error(
          `plugin sync archive exceeds limit: ${params.archive.byteLength}/${maxArchiveBytes}`,
        );
      }
      return await importPluginsArchive(params.archive, maxArchiveBytes);
    },
    async checkRemoteUserPluginWriteAccess() {
      return checkRemoteSyncDirectoriesWriteAccess([
        getExtensionPluginsRoot(),
        dirname(getUserZcodeConfigPath()),
      ]);
    },
  };
}

function resolveUserHomeDir(): string {
  return process.env.HOME?.trim() || process.env.USERPROFILE?.trim() || homedir();
}

function getUserZcodeConfigPath(): string {
  return join(resolveUserHomeDir(), ".zcode", "cli", "config.json");
}

/** 扩展插件的发现目录（与 loader 的 `<pluginStorageRoot>/extensions/` 同一约定）。 */
function getExtensionPluginsRoot(): string {
  return join(resolveUserHomeDir(), ".zcode", "cli", "plugins", "extensions");
}

async function realpathCandidate(path: string): Promise<string> {
  return realpath(path).catch(() => path);
}

async function collectLocalExtensionPluginCandidates(): Promise<PluginSyncCandidate[]> {
  const config = await readUserPluginConfigState();
  const root = getExtensionPluginsRoot();
  const candidates: PluginSyncCandidate[] = [];
  let entries: string[];
  try {
    entries = (await readdir(root, { withFileTypes: true }))
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
      .map((entry) => entry.name);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  for (const directoryName of entries) {
    const pluginRoot = join(root, directoryName);
    const manifest = await readPluginManifestInfo(pluginRoot);
    if (!manifest) continue;
    const pluginId = `${manifest.name}@${EXTENSION_PLUGIN_MARKETPLACE}`;
    const enabled = config.enabledOverrides.get(normalizePluginIdKey(pluginId)) ?? false;
    candidates.push({
      id: createCandidateId(pluginId, pluginRoot),
      name: manifest.name,
      pluginId,
      directoryName,
      ...(manifest.description ? { description: manifest.description } : {}),
      ...(manifest.version ? { version: manifest.version } : {}),
      path: pluginRoot,
      sizeBytes: await computeRecursiveSize(pluginRoot),
      componentTypes: manifest.componentTypes,
      // 扩展插件缺省停用（区块 1 P24）：没有显式开关就是停用。
      enabled,
    });
  }
  return candidates.sort((left, right) => left.name.localeCompare(right.name));
}

interface UserPluginConfigState {
  enabledOverrides: Map<string, boolean>;
}

async function readUserPluginConfigState(): Promise<UserPluginConfigState> {
  const parsed = await readJsonFileOrEmpty(getUserZcodeConfigPath());
  const plugins = isRecord(parsed.plugins) ? parsed.plugins : {};
  const enabledPlugins = isRecord(plugins.enabledPlugins) ? plugins.enabledPlugins : {};
  const enabledOverrides = new Map<string, boolean>();
  for (const [pluginId, enabled] of Object.entries(enabledPlugins)) {
    if (typeof enabled === "boolean") {
      enabledOverrides.set(normalizePluginIdKey(pluginId), enabled);
    }
  }
  return { enabledOverrides };
}

async function importPluginsArchive(
  archive: Uint8Array,
  maxArchiveBytes: number,
): Promise<PluginSyncImportResult> {
  const tempRoot = join(tmpdir(), `zcode-plugin-sync-${randomUUID()}`);
  try {
    await extractPluginSyncArchive(archive, tempRoot, {
      maxExtractedBytes: maxArchiveBytes,
    });
    const metadata = await readArchiveMetadata(tempRoot);
    const targetRoot = getExtensionPluginsRoot();
    const results: PluginSyncImportResult["results"] = [];

    for (const plugin of metadata.plugins) {
      const directoryName = normalizePluginSyncRelativePath(plugin.directoryName);
      const pluginId = normalizePluginId(plugin.pluginId);
      const extractedPath = resolvePluginSyncPathWithin(tempRoot, directoryName);
      const targetPath = resolvePluginSyncPathWithin(targetRoot, directoryName);
      let stagingPath: string | undefined;
      try {
        const manifest = await readPluginManifestInfo(extractedPath);
        if (!manifest) {
          throw new Error(`plugin manifest not found: ${directoryName}`);
        }
        if (`${manifest.name}@${EXTENSION_PLUGIN_MARKETPLACE}` !== pluginId) {
          throw new Error(`plugin manifest id mismatch: ${manifest.name} !== ${pluginId}`);
        }
        if (existsSync(targetPath)) {
          results.push({
            name: manifest.name,
            pluginId,
            directoryName,
            status: "skipped",
            path: targetPath,
          });
          continue;
        }
        await mkdir(dirname(targetPath), { recursive: true });
        stagingPath = resolvePluginSyncPathWithin(
          targetRoot,
          `.importing-${directoryName}-${randomUUID()}`,
        );
        await cp(extractedPath, stagingPath, { recursive: true, errorOnExist: true, force: false });
        if (existsSync(targetPath)) {
          throw new Error(`plugin target already exists: ${targetPath}`);
        }
        await rename(stagingPath, targetPath);
        stagingPath = undefined;
        // 目录落盘即被远端发现通道看到（缺省停用）；启停态由调用方经 plugins/setEnabled 写入。
        results.push({
          name: manifest.name,
          pluginId,
          directoryName,
          status: "synced",
          path: targetPath,
        });
      } catch (error) {
        if (stagingPath) {
          await rm(stagingPath, { recursive: true, force: true });
        }
        results.push({
          name: plugin.name,
          pluginId,
          directoryName,
          status: "failed",
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }

    return { results };
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
}

async function readArchiveMetadata(tempRoot: string): Promise<PluginSyncArchiveMetadata> {
  const raw = await readFile(join(tempRoot, PLUGIN_SYNC_METADATA_ARCHIVE_PATH), "utf-8");
  const parsed = JSON.parse(raw) as unknown;
  if (!isRecord(parsed) || !Array.isArray(parsed.plugins)) {
    throw new Error("invalid plugin sync archive metadata");
  }
  const plugins: PluginSyncArchiveMetadata["plugins"] = [];
  for (const item of parsed.plugins) {
    if (!isRecord(item)) {
      throw new Error("invalid plugin sync archive plugin metadata");
    }
    const name = readRequiredString(item.name, "plugin metadata name");
    const pluginId = normalizePluginId(readRequiredString(item.pluginId, "plugin metadata id"));
    const directoryName = normalizePluginSyncRelativePath(
      readRequiredString(item.directoryName, "plugin metadata directory"),
    );
    plugins.push({
      name,
      pluginId,
      directoryName,
      ...(typeof item.enabled === "boolean" ? { enabled: item.enabled } : {}),
    });
  }
  return { plugins };
}

async function readPluginManifestInfo(pluginRoot: string): Promise<PluginManifestInfo | null> {
  for (const segments of PLUGIN_MANIFEST_RELATIVE_PATHS) {
    const manifestPath = join(pluginRoot, ...segments);
    let raw: string;
    try {
      raw = await readFile(manifestPath, "utf-8");
    } catch {
      continue;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw) as unknown;
    } catch {
      return null;
    }
    if (!isRecord(parsed)) {
      return null;
    }
    const name = typeof parsed.name === "string" ? parsed.name.trim() : "";
    if (!name) {
      return null;
    }
    return {
      name,
      pluginId: `${name}@${EXTENSION_PLUGIN_MARKETPLACE}`,
      ...(typeof parsed.description === "string" && parsed.description.trim()
        ? { description: parsed.description.trim() }
        : {}),
      ...(typeof parsed.version === "string" && parsed.version.trim()
        ? { version: parsed.version.trim() }
        : {}),
      componentTypes: await resolvePluginComponentTypes(pluginRoot, parsed),
    };
  }
  return null;
}

async function resolvePluginComponentTypes(
  pluginRoot: string,
  manifest: Record<string, unknown>,
): Promise<PluginSyncComponentType[]> {
  const componentTypes: PluginSyncComponentType[] = [];
  if ("skills" in manifest || (await pathExists(join(pluginRoot, "skills")))) {
    componentTypes.push("skills");
  }
  if ("commands" in manifest || (await pathExists(join(pluginRoot, "commands")))) {
    componentTypes.push("commands");
  }
  if ("hooks" in manifest || (await pathExists(join(pluginRoot, "hooks", "hooks.json")))) {
    componentTypes.push("hooks");
  }
  if ("mcpServers" in manifest) {
    componentTypes.push("mcp");
  }
  if ("tools" in manifest) {
    componentTypes.push("tools");
  }
  if ("ui" in manifest) {
    componentTypes.push("ui");
  }
  return componentTypes;
}

async function computeRecursiveSize(path: string): Promise<number> {
  const pathStat = await lstat(path);
  if (pathStat.isFile()) {
    return pathStat.size;
  }
  if (!pathStat.isDirectory()) {
    return 0;
  }
  let total = 0;
  for (const entry of await readdir(path)) {
    total += await computeRecursiveSize(join(path, entry));
  }
  return total;
}

function createCandidateId(pluginId: string, pluginRoot: string): string {
  return createShortHash(`${pluginId}:${pluginRoot}`);
}

function createShortHash(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function normalizePluginId(pluginId: string): string {
  const normalized = pluginId.trim();
  if (!normalized || normalized.includes("/") || normalized.includes("\\")) {
    throw new Error(`invalid plugin id: ${pluginId}`);
  }
  return normalized;
}

function normalizePluginIdKey(pluginId: string): string {
  return normalizePluginId(pluginId).toLowerCase();
}

function readRequiredString(value: unknown, label: string): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new Error(`missing ${label}`);
  }
  return value.trim();
}

async function readJsonFileOrEmpty(filePath: string): Promise<Record<string, unknown>> {
  let raw: string;
  try {
    raw = await readFile(filePath, "utf-8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return {};
    }
    throw error;
  }
  const parsed = JSON.parse(raw) as unknown;
  if (!isRecord(parsed)) {
    throw new Error(`invalid json object: ${filePath}`);
  }
  return parsed;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
async function pathExists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch {
    return false;
  }
}
