import type { PluginBrowserBookmarkNode } from "@zcode/shared";

// U3-19 书签导入：解析 Chrome「导出书签」的 Netscape bookmark 文件（<DT><H3>…<DL> 树）。
// 行级栈解析，容错错配标签；只收 http/https；节点数封顶防超大文件拖垮渲染。

const MAX_IMPORT_NODES = 2000;

function decodeEntities(value: string): string {
  return value
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&");
}

function matchFolderOpen(line: string): string | null {
  const title = line.match(/<h3[^>]*>([^<]*)<\/h3>/i)?.[1];
  return title !== undefined ? decodeEntities(title).trim() : null;
}

function matchUrlEntry(line: string): { url: string; title: string } | null {
  const match = /<a\s[^>]*href="(https?:\/\/[^"]*)"[^>]*>([\s\S]*?)<\/a>/i.exec(line);
  if (!match?.[1] || match[2] === undefined) return null;
  const title = decodeEntities(match[2].replace(/<[^>]*>/g, "")).trim();
  return { url: decodeEntities(match[1]), title };
}

function isFolderClose(line: string): boolean {
  return /<\/dl>/i.test(line);
}

/**
 * 解析 Netscape 书签 HTML；返回根层节点（顶层文件夹保持原结构）。
 * 解析不出任何节点返回空数组（调用方提示「未识别到书签」）。
 */
export function parseNetscapeBookmarksHtml(html: string): PluginBrowserBookmarkNode[] {
  const counter = { used: 0 };
  type Frame = { kind: "folder"; node: PluginBrowserBookmarkNode };
  const stack: Frame[] = [];
  const root: PluginBrowserBookmarkNode[] = [];
  const push = (node: PluginBrowserBookmarkNode): boolean => {
    if (counter.used >= MAX_IMPORT_NODES) return false;
    counter.used += 1;
    const parent = stack[stack.length - 1];
    if (parent) parent.node.children?.push(node);
    else root.push(node);
    return true;
  };

  for (const rawLine of html.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (isFolderClose(line)) {
      stack.pop();
      continue;
    }
    const entry = matchUrlEntry(line);
    if (entry) {
      push({
        id: `import-${counter.used}-${Date.now()}`,
        kind: "url",
        title: entry.title,
        url: entry.url,
        ts: Date.now(),
      });
      continue;
    }
    const folderTitle = matchFolderOpen(line);
    if (folderTitle !== null) {
      const node: PluginBrowserBookmarkNode = {
        id: `import-folder-${counter.used + 1}-${Date.now()}`,
        kind: "folder",
        title: folderTitle || "导入文件夹",
        ts: Date.now(),
        children: [],
      };
      if (push(node)) stack.push({ kind: "folder", node });
    }
  }
  return root;
}
