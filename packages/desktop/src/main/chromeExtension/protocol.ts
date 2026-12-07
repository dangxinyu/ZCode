// Chrome 扩展连接器：桥协议常量与消息校验（spec：packages/desktop/specs/chrome-extension-connector.md）。
// 端口与上游 ZCode 正式版（47821~47824）错开，两套应用可同机共存；协议版本与扩展端保持一致。
// desktop 包无 zod 依赖，这里用手写校验（消息面小、字段固定，够用且零依赖）。

/** 每个 Don't-think 实例（release/dev）按序占用一个端口；扩展端 BRIDGE_PORTS 顺序必须一致。 */
export const CHROME_EXTENSION_BRIDGE_PORTS = [47831, 47832, 47833, 47834] as const;

export const CHROME_EXTENSION_BRIDGE_PROTOCOL_VERSION = 1;
export const CHROME_EXTENSION_BRIDGE_PATH = "/dont-think-browser-bridge/v1";
export const CHROME_EXTENSION_BRIDGE_APP_ID = "dont-think";
export const CHROME_EXTENSION_BRIDGE_MAX_PAYLOAD_BYTES = 64 * 1024 * 1024;
/** 单条桥请求超时；与上游一致 30s，页面命令另有 executor 级预算。 */
export const CHROME_EXTENSION_REQUEST_TIMEOUT_MS = 30_000;
/** 连接心跳：15s 间隔 ping，两次无 pong 判死。 */
export const CHROME_EXTENSION_HEARTBEAT_INTERVAL_MS = 15_000;
/**
 * 默认只认本 fork 扩展（manifest 内置公钥 ⇒ ID 稳定）。需要放开测试扩展时用环境变量追加，
 * 逗号分隔；不提供"默认全放行"，信任裁决必须显式。
 * ID 推导：SHA-256(SPKI DER) 前 16 字节、每字节高低 nibble 各映射到 a-p（32 字符）。
 */
export const CHROME_EXTENSION_DEFAULT_ALLOWED_IDS = ["clbocfmkoajlhpjioadfnjempbgomcpg"] as const;

export function resolveAllowedExtensionIds(env?: NodeJS.ProcessEnv): string[] {
  const extra = (env?.ZCODE_CHROME_EXTENSION_ALLOWED_IDS ?? "")
    .split(",")
    .map((id) => id.trim())
    .filter((id) => id.length > 0);
  return [...new Set([...CHROME_EXTENSION_DEFAULT_ALLOWED_IDS, ...extra])];
}

// ---------------------------------------------------------------------------
// 扩展 → 桌面端消息
// ---------------------------------------------------------------------------

export interface ChromeExtensionHello {
  protocolVersion: number;
  extensionVersion: string;
  instanceId: string;
  browserName?: string;
  browserVersion?: string;
  platform?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/** hello 字段约束：instanceId 8~128、extensionVersion 1~64、browserName/Version ≤64、platform ≤32。 */
export function parseHello(value: unknown): ChromeExtensionHello | undefined {
  if (!isRecord(value) || value.type !== "hello") return undefined;
  const { protocolVersion, extensionVersion, instanceId } = value;
  if (
    typeof protocolVersion !== "number" ||
    !Number.isInteger(protocolVersion) ||
    typeof extensionVersion !== "string" ||
    extensionVersion.length < 1 ||
    extensionVersion.length > 64 ||
    typeof instanceId !== "string" ||
    instanceId.length < 8 ||
    instanceId.length > 128
  ) {
    return undefined;
  }
  const optionalString = (limit: number) => (raw: unknown) =>
    typeof raw === "string" && raw.length > 0 && raw.length <= limit ? raw : undefined;
  const browserName = optionalString(64)(value.browserName);
  const browserVersion = optionalString(64)(value.browserVersion);
  const platform = optionalString(32)(value.platform);
  return {
    protocolVersion,
    extensionVersion,
    instanceId,
    ...(browserName ? { browserName } : {}),
    ...(browserVersion ? { browserVersion } : {}),
    ...(platform ? { platform } : {}),
  };
}

export function isCompatibleHello(hello: ChromeExtensionHello): boolean {
  return hello.protocolVersion === CHROME_EXTENSION_BRIDGE_PROTOCOL_VERSION;
}

export interface ChromeExtensionTabInfo {
  tabId: number;
  windowId: number;
  url: string;
  title: string;
  active: boolean;
  groupId?: number;
  groupTitle?: string;
  status?: "loading" | "complete" | "unloaded";
  lastAccessed?: number;
  width?: number;
  height?: number;
}

const TAB_INFO_STATUSES = new Set(["loading", "complete", "unloaded"]);

/** tabs.create/get/activate/reveal 的返回结构校验（镜像扩展端 tabInfo）。 */
export function parseTabInfo(value: unknown): ChromeExtensionTabInfo | undefined {
  if (!isRecord(value)) return undefined;
  const tabId = value.tabId;
  const windowId = value.windowId;
  const url = value.url;
  const title = value.title;
  const active = value.active;
  if (
    typeof tabId !== "number" ||
    !Number.isInteger(tabId) ||
    tabId < 0 ||
    typeof windowId !== "number" ||
    !Number.isInteger(windowId) ||
    typeof url !== "string" ||
    typeof title !== "string" ||
    typeof active !== "boolean"
  ) {
    return undefined;
  }
  const status = value.status;
  const info: ChromeExtensionTabInfo = { tabId, windowId, url, title, active };
  if (typeof value.groupId === "number" && Number.isInteger(value.groupId)) {
    info.groupId = value.groupId;
  }
  if (typeof value.groupTitle === "string") info.groupTitle = value.groupTitle;
  if (typeof status === "string" && TAB_INFO_STATUSES.has(status)) {
    info.status = status as ChromeExtensionTabInfo["status"];
  }
  if (typeof value.lastAccessed === "number") info.lastAccessed = value.lastAccessed;
  if (typeof value.width === "number" && Number.isInteger(value.width)) info.width = value.width;
  if (typeof value.height === "number" && Number.isInteger(value.height)) {
    info.height = value.height;
  }
  return info;
}

// ---------------------------------------------------------------------------
// 桥方法返回值校验（扩展端 dispatch 的每个 case 对应一项）
// ---------------------------------------------------------------------------

/** 桥请求错误码（扩展端 ERROR_CODES 的镜像）。 */
export type ChromeExtensionBridgeErrorCode =
  | "tab_not_found"
  | "attach_failed"
  | "not_attached"
  | "restricted_url"
  | "bad_request";

/**
 * 桥请求错误码。扩展端 ERROR_CODES 的镜像 + 连接层自产码（timeout / disconnected /
 * invalid_result）：后两类由桌面连接层判定，用于把命令失败映射到 browser 错误契约。
 */
export type ChromeExtensionRequestErrorCode =
  | ChromeExtensionBridgeErrorCode
  | "timeout"
  | "disconnected"
  | "invalid_result";

export class ChromeExtensionRequestError extends Error {
  readonly code: ChromeExtensionRequestErrorCode | undefined;
  /** dispatched=false 表示请求可能未到达扩展（连接层失败），副作用归属可判定；true 则不可判定。 */
  readonly dispatched: boolean;

  constructor(
    message: string,
    code: ChromeExtensionRequestErrorCode | undefined,
    dispatched: boolean,
  ) {
    super(message);
    this.name = "ChromeExtensionRequestError";
    this.code = code;
    this.dispatched = dispatched;
  }
}

type ResultChecker = (result: unknown) => unknown;

/** tabs.list 返回裸数组（扩展端直接 return 数组）。 */
const checkTabInfoArray: ResultChecker = (result) => {
  if (!Array.isArray(result)) throw new Error("tabs.list returned a non-array result");
  return result.map((entry) => {
    const info = parseTabInfo(entry);
    if (!info) throw new Error("tabs.list returned an invalid tab entry");
    return info;
  });
};

const checkTabInfo: ResultChecker = (result) => {
  const info = parseTabInfo(result);
  if (!info) throw new Error("bridge method returned an invalid tab");
  return info;
};

/** tabs.close/release、debugger.attach/detach/send 的返回不承载结构化数据。 */
const checkAny: ResultChecker = (result) => result;

/**
 * 每个桥方法的结果校验表（新增桥方法必须登记，防止扩展版本漂移把坏数据放进 backend）。
 */
const BRIDGE_METHOD_RESULT_CHECKS: Record<string, ResultChecker> = {
  "tabs.create": checkTabInfo,
  "tabs.get": checkTabInfo,
  "tabs.list": checkTabInfoArray,
  "tabs.activate": checkTabInfo,
  "tabs.reveal": checkTabInfo,
  "tabs.close": checkAny,
  "tabs.release": checkAny,
  "debugger.attach": checkAny,
  "debugger.detach": checkAny,
  "debugger.send": checkAny,
};

export function isKnownBridgeMethod(method: string): boolean {
  return method in BRIDGE_METHOD_RESULT_CHECKS;
}

export function checkBridgeMethodResult(method: string, result: unknown): unknown {
  const check = BRIDGE_METHOD_RESULT_CHECKS[method];
  if (!check) throw new Error(`Unknown bridge method result: ${method}`);
  return check(result);
}

// ---------------------------------------------------------------------------
// 扩展事件
// ---------------------------------------------------------------------------

export interface ChromeExtensionDebuggerEventParams {
  tabId: number;
  sessionId?: string;
  method: string;
  params?: unknown;
}

export interface ChromeExtensionTabRemovedParams {
  tabId: number;
}

export interface ChromeExtensionTabUpdatedParams {
  info: ChromeExtensionTabInfo;
}

export interface ChromeExtensionDebuggerDetachedParams {
  tabId: number;
  reason?: string;
}

/** 桌面端只消费这四种事件（与扩展端 service worker 的 send 对齐）。 */
export type ChromeExtensionBridgeEvent =
  | { event: "debugger.event"; params: ChromeExtensionDebuggerEventParams }
  | { event: "debugger.detached"; params: ChromeExtensionDebuggerDetachedParams }
  | { event: "tabs.removed"; params: ChromeExtensionTabRemovedParams }
  | { event: "tabs.updated"; params: ChromeExtensionTabUpdatedParams };

/** 解析扩展推来的事件帧；未知事件返回 undefined（容忍新版本扩展多发事件）。 */
export function parseBridgeEvent(event: string, params: unknown): ChromeExtensionBridgeEvent | undefined {
  if (!isRecord(params)) return undefined;
  switch (event) {
    case "debugger.event": {
      const tabId = params.tabId;
      const method = params.method;
      if (typeof tabId !== "number" || !Number.isInteger(tabId) || typeof method !== "string") {
        return undefined;
      }
      const sessionId = params.sessionId;
      return {
        event,
        params: {
          tabId,
          method,
          ...(typeof sessionId === "string" ? { sessionId } : {}),
          ...(params.params === undefined ? {} : { params: params.params }),
        },
      };
    }
    case "debugger.detached":
    case "tabs.removed": {
      const tabId = params.tabId;
      if (typeof tabId !== "number" || !Number.isInteger(tabId)) return undefined;
      if (event === "tabs.removed") return { event, params: { tabId } };
      const reason = params.reason;
      return { event, params: { tabId, ...(typeof reason === "string" ? { reason } : {}) } };
    }
    case "tabs.updated": {
      const info = parseTabInfo(params.info);
      return info ? { event, params: { info } } : undefined;
    }
    default:
      return undefined;
  }
}
