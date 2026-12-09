import { create } from "zustand";

// 区块 3 · U3-19 一期：内置用户脚本引擎（宿主持有）。
// 用户脚本 = 带 ==UserScript== 头的 JS（@name / @match），guest 导航后按 @match 匹配注入。
// GM_* 简版：GM_getValue / GM_setValue / GM_deleteValue / GM_addStyle / GM_log——
// 值由宿主持有（gmValues），注入时整包带进页面；GM_setValue 先写页面内队列，
// 宿主轮询 executeJavaScript 回收持久化（无 preload 的最轻双向通道）。
// GM_xmlhttpRequest / @require 等（跨域请求、外部依赖）属二期。
// 持久化进 localStorage；安全模型与油猴一致：脚本是用户自己安装并明示启用的代码。

export interface BrowserUserscriptEntry {
  id: string;
  enabled: boolean;
  /** 完整脚本源码（含 ==UserScript== 头）；name / matches 从头解析派生。 */
  code: string;
  gmValues: Record<string, unknown>;
  updatedAt: number;
}

export interface ParsedUserscriptHeader {
  name: string;
  matches: string[];
  includes: string[];
}

const MAX_SCRIPTS = 50;
const MAX_CODE_CHARS = 1_000_000;
const STORAGE_KEY = "zcode.browser-userscripts.v1";

function loadPersisted(): BrowserUserscriptEntry[] {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as BrowserUserscriptEntry[];
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((entry) => entry && typeof entry.id === "string" && typeof entry.code === "string")
      .slice(0, MAX_SCRIPTS);
  } catch {
    return [];
  }
}

function persist(entries: BrowserUserscriptEntry[]): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(entries.slice(0, MAX_SCRIPTS)));
  } catch {
    // 配额失败静默：与浏览历史同策略
  }
}

/** 解析 ==UserScript== 头：@name（缺省回退「未命名脚本」）、@match 与 @include（后者常为正则/通配）。 */
export function parseUserscriptHeader(code: string): ParsedUserscriptHeader {
  let name = "未命名脚本";
  const matches: string[] = [];
  const includes: string[] = [];
  const headerMatch = code.match(/==\s*UserScript\s*==([\s\S]*?)==\s*\/UserScript\s*==/);
  if (headerMatch) {
    for (const line of (headerMatch[1] ?? "").split("\n")) {
      const meta = line.match(/^\s*\/\/\s*@(\S+)\s+(.+?)\s*$/);
      if (!meta) continue;
      const key = meta[1] ?? "";
      const value = meta[2] ?? "";
      if (key === "name" && !name.includes(" ")) name = value;
      if (key === "match") matches.push(value);
      if (key === "include") includes.push(value);
    }
  }
  return { name, matches, includes };
}

/**
 * Chrome match pattern（<scheme>://<host>/<path>）→ RegExp。
 * scheme `*` = http/https；host `*` 任意、`*.foo` 含裸域；path `*` 通配。
 */
export function matchUrlPattern(pattern: string, url: string): boolean {
  const match = pattern.match(/^(\*|https?|file):\/\/(\*|(?:\*\.)?[^/*]+)(\/.*)$/);
  if (!match) return false;
  const scheme = match[1] ?? "";
  const host = match[2] ?? "";
  const path = match[3] ?? "/";
  let schemeRegex: string;
  if (scheme === "*") schemeRegex = "https?";
  else schemeRegex = scheme;
  let hostRegex: string;
  if (host === "*") hostRegex = "[^/]+";
  else if (host.startsWith("*.")) hostRegex = "([^.]+\\.)?" + host.slice(2).replace(/[.+?^${}()|[\]\\]/g, "\\$&");
  else hostRegex = host.replace(/[.+?^${}()|[\]\\]/g, "\\$&");
  const pathRegex = path.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*");
  try {
    return new RegExp(`^${schemeRegex}://${hostRegex}${pathRegex}$`).test(url);
  } catch {
    return false;
  }
}

/**
 * @include / 非标准 @match 取值测试：`/.../flags` 形态按正则，其余按 glob（`*` 通配）。
 * 现网脚本（ccweb-helper 等）大量使用正则 include，match-pattern 解析器不认它们。
 */
function testIncludeValue(value: string, url: string): boolean {
  if (value.length > 2 && value.startsWith("/") && value.includes("/", 1)) {
    const lastSlash = value.lastIndexOf("/");
    try {
      return new RegExp(value.slice(1, lastSlash), value.slice(lastSlash + 1) || undefined).test(url);
    } catch {
      return false;
    }
  }
  const regex = value.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*");
  try {
    return new RegExp(`^${regex}$`).test(url);
  } catch {
    return false;
  }
}

/** 脚本是否作用于该 URL：@match（match pattern 或正则）或 @include 任一命中。 */
export function userscriptMatchesUrl(header: ParsedUserscriptHeader, url: string): boolean {
  for (const pattern of header.matches) {
    if (matchUrlPattern(pattern, url)) return true;
    // 作者误用：把正则写进 @match（ccweb-helper 实况），按 include 同规则兜底。
    if (testIncludeValue(pattern, url)) return true;
  }
  for (const include of header.includes) {
    if (testIncludeValue(include, url)) return true;
  }
  return false;
}

/**
 * 注入体：GM shim + 用户代码包进闭包执行（页面主世界）。
 * GM_setValue 等写操作先进页面内队列，宿主轮询 __zcGmDrain 回收持久化。
 */
export function buildUserscriptInjection(
  scriptId: string,
  code: string,
  gmValues: Record<string, unknown>,
): string {
  return `(function () {
  try {
    var __zcGm = { id: ${JSON.stringify(scriptId)}, values: ${JSON.stringify(gmValues ?? {})} };
    function __zcGmQueuePush(entry) { (window.__zcGmQueue = window.__zcGmQueue || []).push(entry); }
    var GM_info = { scriptId: __zcGm.id };
    var GM_getValue = function (key, defaultValue) {
      var value = __zcGm.values[key];
      return value === undefined ? defaultValue : value;
    };
    var GM_setValue = function (key, value) {
      __zcGm.values[key] = value;
      __zcGmQueuePush({ scriptId: __zcGm.id, key: key, value: value });
    };
    var GM_deleteValue = function (key) {
      delete __zcGm.values[key];
      __zcGmQueuePush({ scriptId: __zcGm.id, key: key, value: null, deleted: true });
    };
    var GM_listValues = function () { return Object.keys(__zcGm.values); };
    var GM_addStyle = function (css) {
      var style = document.createElement("style");
      style.textContent = css;
      (document.head || document.documentElement).appendChild(style);
    };
    var GM_log = function () {
      console.log.apply(console, ["[userscript]"].concat([].slice.call(arguments)));
    };
    var unsafeWindow = window;
    ${code}
  } catch (error) {
    console.error("[userscript] 执行失败", error);
  }
})();`;
}

interface BrowserUserscriptState {
  entries: BrowserUserscriptEntry[];
  add: (code: string) => string;
  update: (id: string, patch: { code?: string; enabled?: boolean }) => void;
  remove: (id: string) => void;
  /** GM 写回回收：单条覆盖 / 删除。 */
  applyGmWrite: (scriptId: string, key: string, value: unknown, deleted?: boolean) => void;
}

export const useBrowserUserscriptStore = create<BrowserUserscriptState>((set, get) => ({
  entries: loadPersisted(),
  add: (code) => {
    const id = `us-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    // 新增默认停用（用户要求）：列表里手动开启后才参与匹配注入。
    const entry: BrowserUserscriptEntry = {
      id,
      enabled: false,
      code: code.slice(0, MAX_CODE_CHARS),
      gmValues: {},
      updatedAt: Date.now(),
    };
    set({ entries: [entry, ...get().entries].slice(0, MAX_SCRIPTS) });
    persist(get().entries);
    return id;
  },
  update: (id, patch) => {
    const next = get().entries.map((entry) =>
      entry.id === id
        ? {
            ...entry,
            ...(patch.code !== undefined ? { code: patch.code.slice(0, MAX_CODE_CHARS) } : {}),
            ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
            updatedAt: Date.now(),
          }
        : entry,
    );
    set({ entries: next });
    persist(next);
  },
  remove: (id) => {
    const next = get().entries.filter((entry) => entry.id !== id);
    set({ entries: next });
    persist(next);
  },
  applyGmWrite: (scriptId, key, value, deleted) => {
    const next = get().entries.map((entry) => {
      if (entry.id !== scriptId) return entry;
      const gmValues = { ...entry.gmValues };
      if (deleted) delete gmValues[key];
      else gmValues[key] = value;
      return { ...entry, gmValues };
    });
    set({ entries: next });
    persist(next);
  },
}));
