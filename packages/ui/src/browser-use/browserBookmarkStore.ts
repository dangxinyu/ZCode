import { create } from "zustand";
import type { PluginBrowserBookmarkNode } from "@zcode/shared";

// 区块 3 · U3-19：插件浏览器书签（宿主持有，默认支持）。Chrome 语义树模型：
// root = 书签栏平铺层（url 叶子 + folder 子树）；星标收藏落根层尾部，导入的
// Chrome「其他书签」落同名文件夹。localStorage 持久化、尽力而为（配额/隐私
// 模式失败静默）。URL 唯一身份在树内不强制——文件夹里允许同 URL（Chrome 同款），
// 根层 addUrl 按 URL 去重只刷新标题。v1 扁平结构迁移：一次性并入根层后删旧 key。

export type { PluginBrowserBookmarkNode as BrowserBookmarkNode };

const MAX_NODES = 2000;
const STORAGE_KEY = "zcode.browser-bookmarks.v2";
const LEGACY_STORAGE_KEY = "zcode.browser-bookmarks.v1";
const BAR_VISIBLE_KEY = "zcode.browser-bookmarks-bar.v1";

interface LegacyBookmarkEntry {
  url: string;
  title: string;
  ts: number;
}

function newId(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `bm-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function isValidNode(node: unknown): node is PluginBrowserBookmarkNode {
  if (!node || typeof node !== "object") return false;
  const candidate = node as PluginBrowserBookmarkNode;
  if (typeof candidate.id !== "string" || typeof candidate.title !== "string") return false;
  if (
    candidate.iconUrl !== undefined &&
    candidate.iconUrl !== null &&
    typeof candidate.iconUrl !== "string"
  ) {
    return false;
  }
  if (candidate.kind === "url") return typeof candidate.url === "string";
  if (candidate.kind === "folder") return Array.isArray(candidate.children);
  return false;
}

function countNodes(nodes: PluginBrowserBookmarkNode[]): number {
  return nodes.reduce(
    (total, node) =>
      total + 1 + (node.kind === "folder" ? countNodes(node.children ?? []) : 0),
    0,
  );
}

/** 不可变递归更新：matcher 命中的节点被 replace 返回值替换（返回 null = 删除）。 */
function mapTree(
  nodes: PluginBrowserBookmarkNode[],
  matcher: (node: PluginBrowserBookmarkNode) => boolean,
  replace: (node: PluginBrowserBookmarkNode) => PluginBrowserBookmarkNode | null,
): PluginBrowserBookmarkNode[] {
  const next: PluginBrowserBookmarkNode[] = [];
  for (const node of nodes) {
    if (matcher(node)) {
      const replacement = replace(node);
      if (replacement) next.push(replacement);
      continue;
    }
    if (node.kind === "folder") {
      next.push({ ...node, children: mapTree(node.children ?? [], matcher, replace) });
    } else {
      next.push(node);
    }
  }
  return next;
}

function findNode(
  nodes: PluginBrowserBookmarkNode[],
  id: string,
): PluginBrowserBookmarkNode | null {
  for (const node of nodes) {
    if (node.id === id) return node;
    if (node.kind === "folder") {
      const found = findNode(node.children ?? [], id);
      if (found) return found;
    }
  }
  return null;
}

function loadPersisted(): PluginBrowserBookmarkNode[] {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as PluginBrowserBookmarkNode[];
      if (Array.isArray(parsed) && parsed.every(isValidNode)) return parsed.slice(0, MAX_NODES);
    }
  } catch {
    // 损坏按无数据处理，继续走迁移。
  }
  // v1 扁平迁移：老数据 {url,title,ts}[] → 根层 url 节点；成功后清掉旧 key。
  try {
    const legacyRaw = window.localStorage.getItem(LEGACY_STORAGE_KEY);
    if (!legacyRaw) return [];
    const legacy = JSON.parse(legacyRaw) as LegacyBookmarkEntry[];
    if (!Array.isArray(legacy)) return [];
    const migrated = legacy
      .filter((entry) => entry && typeof entry.url === "string" && /^https?:/i.test(entry.url))
      .map((entry) => ({
        id: newId(),
        kind: "url" as const,
        title: typeof entry.title === "string" ? entry.title : "",
        url: entry.url,
        ts: typeof entry.ts === "number" ? entry.ts : Date.now(),
      }));
    try {
      window.localStorage.removeItem(LEGACY_STORAGE_KEY);
    } catch {
      // 清理失败无害：v2 已写，旧 key 下次读到也只是重复迁移同一份等价数据。
    }
    return migrated.slice(0, MAX_NODES);
  } catch {
    return [];
  }
}

function loadBarVisible(): boolean {
  try {
    return window.localStorage.getItem(BAR_VISIBLE_KEY) !== "0";
  } catch {
    return true;
  }
}

function persist(nodes: PluginBrowserBookmarkNode[]): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(nodes.slice(0, MAX_NODES)));
  } catch {
    // 配额 / 隐私模式失败静默：书签是尽力而为的附属功能
  }
}

interface BrowserBookmarkState {
  /** 书签栏根层（url + folder 平铺）。 */
  nodes: PluginBrowserBookmarkNode[];
  /** 书签栏显隐（chrome 行开关记忆；默认显示）。 */
  barVisible: boolean;
  /** 收藏当前页：根层按 URL 去重（已存在只刷新标题/icon 并返回已有节点）。 */
  addUrl: (url: string, title: string, iconUrl?: string | null) => void;
  addFolder: (title: string) => void;
  /**
   * 拖拽排序（Chrome 语义）：before/after 要求被拖节点与 target 同层（同层内重排）；
   * into 把节点追加进 target 文件夹尾部。非法移动静默忽略。
   */
  moveNode: (
    id: string,
    targetId: string,
    position: "before" | "after" | "into",
  ) => void;
  /** 导入树并入根层（chrome 同步 = bar 平铺 + other 落文件夹）。返回并入条数。 */
  importTree: (nodes: PluginBrowserBookmarkNode[]) => number;
  removeNode: (id: string) => void;
  renameNode: (id: string, title: string) => void;
  /** 判定当前 URL 是否已收藏（只看根层 url 叶子，星标语义）。 */
  hasUrl: (url: string) => boolean;
  toggleBarVisible: () => void;
}

export const useBrowserBookmarkStore = create<BrowserBookmarkState>((set, get) => ({
  nodes: loadPersisted(),
  barVisible: loadBarVisible(),
  addUrl: (url, title, iconUrl) => {
    if (!/^https?:/i.test(url)) return;
    const { nodes } = get();
    const existing = nodes.find((node) => node.kind === "url" && node.url === url);
    if (existing) {
      if ((title && existing.title !== title) || (iconUrl && existing.iconUrl !== iconUrl)) {
        set({
          nodes: mapTree(
            nodes,
            (node) => node.id === existing.id,
            (node) => ({ ...node, ...(title ? { title } : {}), ...(iconUrl ? { iconUrl } : {}) }),
          ),
        });
        persist(get().nodes);
      }
      return;
    }
    if (countNodes(nodes) >= MAX_NODES) return;
    const next = [
      ...nodes,
      {
        id: newId(),
        kind: "url" as const,
        title,
        url,
        ...(iconUrl ? { iconUrl } : {}),
        ts: Date.now(),
      },
    ];
    set({ nodes: next });
    persist(next);
  },
  moveNode: (id, targetId, position) => {
    if (id === targetId) return;
    const { nodes } = get();
    const dragged = findNode(nodes, id);
    const target = findNode(nodes, targetId);
    if (!dragged || !target) return;
    // into：拖进文件夹尾部（target 必须是文件夹；不能拖进自身/自己的子树，防环）。
    if (position === "into") {
      if (target.kind !== "folder" || findNode(dragged.kind === "folder" ? dragged.children ?? [] : [], targetId)) {
        return;
      }
      const detached = mapTree(nodes, (node) => node.id === id, () => null);
      set({
        nodes: mapTree(
          detached,
          (node) => node.id === targetId,
          (node) => ({
            ...node,
            children: [...(node.children ?? []), dragged],
          }),
        ),
      });
      persist(get().nodes);
      return;
    }
    // before/after：同层重排。找到包含两者的层；跨层拖拽静默忽略（一期不做层级搬运）。
    const detachAndInsert = (layer: PluginBrowserBookmarkNode[]): PluginBrowserBookmarkNode[] | null => {
      const draggedIndex = layer.findIndex((node) => node.id === id);
      const targetIndex = layer.findIndex((node) => node.id === targetId);
      if (draggedIndex < 0 || targetIndex < 0) {
        // 该层不含两者之一 → 尝试往子层递归
        for (const node of layer) {
          if (node.kind !== "folder") continue;
          const nextChildren = detachAndInsert(node.children ?? []);
          if (nextChildren) {
            return layer.map((entry) =>
              entry.id === node.id ? { ...entry, children: nextChildren } : entry,
            );
          }
        }
        return null;
      }
      const withoutDragged = layer.filter((node) => node.id !== id);
      const insertIndex = withoutDragged.findIndex((node) => node.id === targetId);
      if (insertIndex < 0) return null;
      const offset = position === "before" ? 0 : 1;
      const nextLayer = [...withoutDragged];
      nextLayer.splice(insertIndex + offset, 0, dragged);
      return nextLayer;
    };
    const next = detachAndInsert(nodes);
    if (!next) return;
    set({ nodes: next });
    persist(next);
  },
  addFolder: (title) => {
    const { nodes } = get();
    if (countNodes(nodes) >= MAX_NODES) return;
    const next = [
      ...nodes,
      { id: newId(), kind: "folder" as const, title: title.trim() || "新建文件夹", ts: Date.now(), children: [] },
    ];
    set({ nodes: next });
    persist(next);
  },
  importTree: (imported) => {
    const valid = imported.filter(isValidNode);
    if (valid.length === 0) return 0;
    const { nodes } = get();
    const budget = MAX_NODES - countNodes(nodes);
    if (budget <= 0) return 0;
    const accepted = valid.slice(0, budget);
    const next = [...nodes, ...accepted];
    set({ nodes: next });
    persist(next);
    return countNodes(accepted);
  },
  removeNode: (id) => {
    set({ nodes: mapTree(get().nodes, (node) => node.id === id, () => null) });
    persist(get().nodes);
  },
  renameNode: (id, title) => {
    const trimmed = title.trim();
    if (!trimmed) return;
    set({
      nodes: mapTree(
        get().nodes,
        (node) => node.id === id,
        (node) => ({ ...node, title: trimmed }),
      ),
    });
    persist(get().nodes);
  },
  hasUrl: (url) => get().nodes.some((node) => node.kind === "url" && node.url === url),
  toggleBarVisible: () => {
    const next = !get().barVisible;
    set({ barVisible: next });
    try {
      window.localStorage.setItem(BAR_VISIBLE_KEY, next ? "1" : "0");
    } catch {
      // 显隐记忆失败无害，会话内仍生效。
    }
  },
}));

export { findNode };
