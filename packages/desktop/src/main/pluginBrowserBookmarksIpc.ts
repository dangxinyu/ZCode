import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { ipcMain } from "electron";
import {
  PlatformChannels,
  type PluginBrowserBookmarkNode,
  type PluginBrowserChromeBookmarksResult,
} from "@zcode/shared";
import { discoverChromeProfile } from "./chromeProfileDiscovery.js";

// U3-19 书签栏「同步本机 Chrome 收藏」：只读 Chrome 自己的 Bookmarks JSON
// （书签栏 + 其他书签），不碰 Cookie / LocalStorage / 凭据——无解密、无提权。
// 树结构封顶防超大书签库拖垮 renderer：节点数与深度双限制，超限截断。

const MAX_NODES = 2000;
const MAX_DEPTH = 8;

interface ChromeBookmarksFileNode {
  type?: string;
  name?: string;
  url?: string;
  children?: ChromeBookmarksFileNode[];
}

interface ChromeBookmarksFile {
  roots?: {
    bookmark_bar?: ChromeBookmarksFileNode;
    other?: ChromeBookmarksFileNode;
    synced?: ChromeBookmarksFileNode;
  };
}

function convertNodes(
  source: ChromeBookmarksFileNode[] | undefined,
  depth: number,
  counter: { used: number },
): PluginBrowserBookmarkNode[] {
  if (!source || depth >= MAX_DEPTH) return [];
  const nodes: PluginBrowserBookmarkNode[] = [];
  for (const child of source) {
    if (counter.used >= MAX_NODES) break;
    const title = (child.name ?? "").trim();
    if (child.type === "url" && typeof child.url === "string" && /^https?:/i.test(child.url)) {
      counter.used += 1;
      nodes.push({ id: `chrome-${counter.used}-${Date.now()}`, kind: "url", title, url: child.url, ts: Date.now() });
      continue;
    }
    if (child.type === "folder") {
      counter.used += 1;
      nodes.push({
        id: `chrome-${counter.used}-${Date.now()}`,
        kind: "folder",
        title: title || "文件夹",
        ts: Date.now(),
        children: convertNodes(child.children, depth + 1, counter),
      });
    }
  }
  return nodes;
}

export function registerPluginBrowserBookmarksIpcHandlers(logger: {
  info: (...args: unknown[]) => void;
  warn: (...args: unknown[]) => void;
}) {
  ipcMain.handle(
    PlatformChannels.PluginBrowserChromeBookmarks,
    async (): Promise<PluginBrowserChromeBookmarksResult> => {
      try {
        const discovery = await discoverChromeProfile({});
        if (!discovery.success) {
          return { ok: false, error: "chrome_profile_not_found" };
        }
        let raw: ChromeBookmarksFile;
        try {
          raw = JSON.parse(
            await readFile(join(discovery.source.profilePath, "Bookmarks"), "utf8"),
          ) as ChromeBookmarksFile;
        } catch {
          return { ok: false, error: "bookmarks_unreadable" };
        }
        const counter = { used: 0 };
        const bar = convertNodes(raw.roots?.bookmark_bar?.children, 0, counter);
        const other = [
          ...convertNodes(raw.roots?.other?.children, 0, counter),
          ...convertNodes(raw.roots?.synced?.children, 0, counter),
        ];
        logger.info(
          `[browser-use] chrome bookmarks read profile=${discovery.source.profileDirectory} bar=${bar.length} other=${other.length}`,
        );
        return { ok: true, bar, other };
      } catch (error) {
        logger.warn("[browser-use] chrome bookmarks import failed", {
          error: error instanceof Error ? error.message : String(error),
        });
        return { ok: false, error: "bookmarks_unreadable" };
      }
    },
  );
}
