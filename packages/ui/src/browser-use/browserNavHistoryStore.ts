import { create } from "zustand";

// 区块 3 · U3-19：插件浏览器承载区的浏览历史（宿主持有，右键菜单呈现）。
// 只在插件浏览器表面记录（browserContextMenu 传入方）；内置浏览器 / agent tab 不入史。
// 持久化进 localStorage：跨重启可用；容量封顶，连续同 URL（刷新 / 锚点跳转）合并。

export interface BrowserNavHistoryEntry {
  url: string;
  title: string;
  ts: number;
}

const MAX_ENTRIES = 200;
const STORAGE_KEY = "zcode.browser-nav-history.v1";

function loadPersisted(): BrowserNavHistoryEntry[] {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as BrowserNavHistoryEntry[];
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((entry) => entry && typeof entry.url === "string" && typeof entry.ts === "number")
      .slice(0, MAX_ENTRIES);
  } catch {
    return [];
  }
}

function persist(entries: BrowserNavHistoryEntry[]): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(entries.slice(0, MAX_ENTRIES)));
  } catch {
    // 配额 / 隐私模式失败静默：历史是尽力而为的附属功能
  }
}

interface BrowserNavHistoryState {
  entries: BrowserNavHistoryEntry[];
  /** URL 或标题变化即调用：新 URL 记新条目，栈顶同 URL 只刷新标题。 */
  record: (url: string, title: string) => void;
  /** 历史抽屉逐条删除（url + ts 定位唯一条目）。 */
  removeEntry: (url: string, ts: number) => void;
  clear: () => void;
}

export const useBrowserNavHistoryStore = create<BrowserNavHistoryState>((set, get) => ({
  entries: loadPersisted(),
  record: (url, title) => {
    if (!/^https?:/i.test(url)) return;
    const { entries } = get();
    if (entries[0]?.url === url) {
      if (title && entries[0].title !== title) {
        const next = [{ ...entries[0], title }, ...entries.slice(1)];
        set({ entries: next });
        persist(next);
      }
      return;
    }
    const next = [{ url, title, ts: Date.now() }, ...entries].slice(0, MAX_ENTRIES);
    set({ entries: next });
    persist(next);
  },
  removeEntry: (url, ts) => {
    const next = get().entries.filter((entry) => entry.url !== url || entry.ts !== ts);
    set({ entries: next });
    persist(next);
  },
  clear: () => {
    set({ entries: [] });
    persist([]);
  },
}));
