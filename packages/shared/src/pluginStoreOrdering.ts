import { ZCODE_OFFICIAL_PLUGIN_MARKETPLACE_ID } from "./plugin-marketplaces.js";

// 市场订阅已下线：目录分类与策展排序（resolvePluginStoreCategory / sortPluginStoreEntries）
// 已随商店删除；这里只保留官方文档四件套在设置页 Built-in 分组的固定置顶顺序。

const DOCUMENT_PLUGIN_RANKS = new Map(
  ["pdf", "presentations", "spreadsheets", "documents"].map((name, index) => [
    `${name}@${ZCODE_OFFICIAL_PLUGIN_MARKETPLACE_ID}`,
    index,
  ]),
);

function compareRanks(ranks: ReadonlyMap<string, number>, leftId: string, rightId: string): number {
  const left = ranks.get(leftId);
  const right = ranks.get(rightId);
  if (left !== undefined && right !== undefined) return left - right;
  if (left !== undefined) return -1;
  if (right !== undefined) return 1;
  return 0;
}

/** 完整 ID 避免同名插件被误置顶；所有展示入口复用同一默认顺序。 */
export function compareDocumentPluginPriority(leftId: string, rightId: string): number {
  return compareRanks(DOCUMENT_PLUGIN_RANKS, leftId, rightId);
}
