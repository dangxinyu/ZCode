import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isOfficialMarketplaceId } from "@zcode/contracts";

/**
 * 区块 4 L13：市场下线后的本机存量文件处置（spec bootstrap/specs/plugin-lifecycle.md）。
 * 这些文件区块 1 已确认「原样保留」，所以本模块**不接任何启动路径**，只是供用户显式调用的
 * 纯函数。清理集合（全部非官方市场）：
 *   - `marketplaces/<id>/`（市场 clone；官方目录仍支撑官方插件恢复，永不清）
 *   - `cache/<id>/`（非官方市场的插件 cache）
 *   - `known_marketplaces.json` 里的非官方条目（文件写回；全空则删文件）
 *   - `installed_plugins.json` 里的非官方记录（同上）
 */

interface LegacyMarketplaceLeftover {
  kind: "directory" | "record";
  path: string;
  marketplaceId: string;
}

interface PruneLegacyMarketplaceLeftoversResult {
  removed: string[];
  failed: Array<{ path: string; error: string }>;
}

export function listLegacyMarketplaceLeftovers(storageRoot: string): LegacyMarketplaceLeftover[] {
  const leftovers: LegacyMarketplaceLeftover[] = [];
  for (const [parent, label] of [
    ["marketplaces", "directory"],
    ["cache", "directory"],
  ] as const) {
    const parentPath = join(storageRoot, parent);
    if (!existsSync(parentPath)) continue;
    for (const entry of readdirSync(parentPath, { withFileTypes: true })) {
      if (!entry.isDirectory() || isOfficialMarketplaceId(entry.name)) continue;
      leftovers.push({ kind: label, path: join(parentPath, entry.name), marketplaceId: entry.name });
    }
  }
  for (const [fileName, listKey] of [
    ["known_marketplaces.json", "marketplaces"],
    ["installed_plugins.json", "plugins"],
  ] as const) {
    const filePath = join(storageRoot, fileName);
    if (!existsSync(filePath)) continue;
    const parsed = readJson(filePath);
    const list = parsed?.[listKey];
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      const marketplaceId = readMarketplaceId(item);
      if (marketplaceId === undefined || isOfficialMarketplaceId(marketplaceId)) continue;
      leftovers.push({ kind: "record", path: filePath, marketplaceId });
    }
  }
  return leftovers;
}

export function pruneLegacyMarketplaceLeftovers(
  storageRoot: string,
  options: { dryRun?: boolean } = {},
): PruneLegacyMarketplaceLeftoversResult {
  const leftovers = listLegacyMarketplaceLeftovers(storageRoot);
  const result: PruneLegacyMarketplaceLeftoversResult = { removed: [], failed: [] };
  if (options.dryRun) {
    result.removed.push(...leftovers.map((leftover) => leftover.path));
    return result;
  }
  const prunedMarketplaceIds = new Set(leftovers.map((leftover) => leftover.marketplaceId));
  const seen = new Set<string>();
  for (const leftover of leftovers) {
    if (leftover.kind === "directory") {
      pruneDirectory(leftover.path, result);
      continue;
    }
    if (seen.has(leftover.path)) continue;
    seen.add(leftover.path);
    pruneRecords(leftover.path, prunedMarketplaceIds, result);
  }
  return result;
}

function pruneDirectory(path: string, result: PruneLegacyMarketplaceLeftoversResult): void {
  try {
    rmSync(path, { force: true, recursive: true });
    result.removed.push(path);
  } catch (error) {
    result.failed.push({ path, error: error instanceof Error ? error.message : String(error) });
  }
}

function pruneRecords(
  filePath: string,
  prunedMarketplaceIds: ReadonlySet<string>,
  result: PruneLegacyMarketplaceLeftoversResult,
): void {
  try {
    const parsed = readJson(filePath) ?? {};
    const listKey = filePath.endsWith("known_marketplaces.json") ? "marketplaces" : "plugins";
    const list = Array.isArray(parsed[listKey]) ? (parsed[listKey] as unknown[]) : [];
    const kept = list.filter((item) => {
      const marketplaceId = readMarketplaceId(item);
      return marketplaceId === undefined || !prunedMarketplaceIds.has(marketplaceId);
    });
    // 注意：非官方市场的 installed 记录里，官方市场 id 的记录必须保留（支撑官方插件恢复）。
    if (kept.length === 0) {
      rmSync(filePath, { force: true });
    } else {
      writeFileSync(filePath, `${JSON.stringify({ ...parsed, [listKey]: kept }, null, 2)}\n`);
    }
    result.removed.push(filePath);
  } catch (error) {
    result.failed.push({ path: filePath, error: error instanceof Error ? error.message : String(error) });
  }
}

function readJson(filePath: string): Record<string, unknown> | undefined {
  try {
    const value = JSON.parse(readFileSync(filePath, "utf8")) as unknown;
    return value !== null && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

function readMarketplaceId(item: unknown): string | undefined {
  if (item === null || typeof item !== "object") return undefined;
  const record = item as Record<string, unknown>;
  // installed 记录用 marketplace（id 是 `<name>@<marketplace>`）；known_marketplaces 条目用 id。
  const candidate = record.marketplace ?? record.id;
  return typeof candidate === "string" ? candidate : undefined;
}
