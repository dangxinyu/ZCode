import type { DetailedHTMLProps, HTMLAttributes } from "react";

declare module "react" {
  interface WebViewHTMLAttributes<T> extends HTMLAttributes<T> {
    nodeintegrationinsubframes?: string;
  }
}

type ElectronWebviewSimpleEventName =
  | "did-attach"
  | "dom-ready"
  | "did-start-loading"
  | "did-stop-loading";

type ElectronWebviewNavigationEventName =
  | "did-navigate"
  | "did-navigate-in-page"
  | "will-navigate"
  | "will-frame-navigate";
type ElectronWebviewRenderProcessGoneReason =
  | "clean-exit"
  | "abnormal-exit"
  | "killed"
  | "crashed"
  | "oom"
  | "launch-failed"
  | "integrity-failure"
  | "memory-eviction";

declare global {
  interface ElectronWebviewNavigationEvent extends Event {
    url: string;
    isMainFrame?: boolean;
  }

  interface ElectronWebviewDidFailLoadEvent extends Event {
    errorCode: number;
    errorDescription: string;
    validatedURL: string;
    isMainFrame: boolean;
  }

  interface ElectronWebviewTitleEvent extends Event {
    title: string;
    explicitSet: boolean;
  }

  interface ElectronWebviewFaviconEvent extends Event {
    favicons: string[];
  }

  interface ElectronWebviewIpcMessageEvent extends Event {
    channel: string;
    args: unknown[];
  }

  interface ElectronWebviewRenderProcessGoneEvent extends Event {
    details: {
      reason: ElectronWebviewRenderProcessGoneReason;
      exitCode: number;
    };
  }

  /**
   * Electron 41 的 WebviewTag d.ts 没收录 context-menu（运行时有，见 webview-tag 文档）：
   * 宿主靠它接管 guest 右键（U3-19 承载区右键菜单）。params 只声明已用到的字段。
   */
  interface ElectronWebviewContextMenuParams {
    x: number;
    y: number;
    linkURL?: string;
    selectionText?: string;
    /** 点击目标是链接 / 图片 / 可编辑区域时的上下文（宿主菜单按此出标准项）。 */
    srcURL?: string;
    mediaType?: "none" | "image" | "audio" | "video" | "canvas" | "file" | "plugin";
    isEditable?: boolean;
    editFlags?: {
      canUndo?: boolean;
      canRedo?: boolean;
      canCut?: boolean;
      canCopy?: boolean;
      canPaste?: boolean;
      canDelete?: boolean;
      canSelectAll?: boolean;
    };
  }
  interface ElectronWebviewContextMenuEvent extends Event {
    params: ElectronWebviewContextMenuParams;
  }

  interface ElectronWebviewTag extends HTMLElement {
    src: string;
    getURL(): string;
    getTitle(): string;
    loadURL(url: string): Promise<void>;
    executeJavaScript(code: string, userGesture?: boolean): Promise<unknown>;
    // guest webContents id：dom-ready 后有效，renderer 上报给 main 用于 CDP attach（<webview>+CDP-on-guest）。
    getWebContentsId(): number;
    canGoBack(): boolean;
    canGoForward(): boolean;
    goBack(): void;
    goForward(): void;
    reload(): void;
    /** 忽略缓存的强制刷新（大刷新）；普通刷新走 reload()。 */
    reloadIgnoringCache(): void;
    stop(): void;
    // 右键菜单标准编辑项的动作面（guest webContents 编辑命令；运行时有，d.ts 收录于 WebviewTag）。
    cut(): void;
    copy(): void;
    paste(): void;
    selectAll(): void;
    openDevTools(): void;
    closeDevTools(): void;
    isDevToolsOpened(): boolean;
    setZoomFactor(factor: number): void;
    addEventListener(
      type: ElectronWebviewSimpleEventName,
      listener: (event: Event) => void,
      options?: boolean | AddEventListenerOptions,
    ): void;
    addEventListener(
      type: "context-menu",
      listener: (event: ElectronWebviewContextMenuEvent) => void,
      options?: boolean | AddEventListenerOptions,
    ): void;
    addEventListener(
      type: "did-fail-load",
      listener: (event: ElectronWebviewDidFailLoadEvent) => void,
      options?: boolean | AddEventListenerOptions,
    ): void;
    addEventListener(
      type: ElectronWebviewNavigationEventName,
      listener: (event: ElectronWebviewNavigationEvent) => void,
      options?: boolean | AddEventListenerOptions,
    ): void;
    addEventListener(
      type: "page-title-updated",
      listener: (event: ElectronWebviewTitleEvent) => void,
      options?: boolean | AddEventListenerOptions,
    ): void;
    addEventListener(
      type: "page-favicon-updated",
      listener: (event: ElectronWebviewFaviconEvent) => void,
      options?: boolean | AddEventListenerOptions,
    ): void;
    addEventListener(
      type: "ipc-message",
      listener: (event: ElectronWebviewIpcMessageEvent) => void,
      options?: boolean | AddEventListenerOptions,
    ): void;
    addEventListener(
      type: "render-process-gone",
      listener: (event: ElectronWebviewRenderProcessGoneEvent) => void,
      options?: boolean | AddEventListenerOptions,
    ): void;
    removeEventListener(
      type: ElectronWebviewSimpleEventName,
      listener: (event: Event) => void,
      options?: boolean | EventListenerOptions,
    ): void;
    removeEventListener(
      type: "context-menu",
      listener: (event: ElectronWebviewContextMenuEvent) => void,
      options?: boolean | EventListenerOptions,
    ): void;
    removeEventListener(
      type: "did-fail-load",
      listener: (event: ElectronWebviewDidFailLoadEvent) => void,
      options?: boolean | EventListenerOptions,
    ): void;
    removeEventListener(
      type: ElectronWebviewNavigationEventName,
      listener: (event: ElectronWebviewNavigationEvent) => void,
      options?: boolean | EventListenerOptions,
    ): void;
    removeEventListener(
      type: "page-title-updated",
      listener: (event: ElectronWebviewTitleEvent) => void,
      options?: boolean | EventListenerOptions,
    ): void;
    removeEventListener(
      type: "page-favicon-updated",
      listener: (event: ElectronWebviewFaviconEvent) => void,
      options?: boolean | EventListenerOptions,
    ): void;
    removeEventListener(
      type: "ipc-message",
      listener: (event: ElectronWebviewIpcMessageEvent) => void,
      options?: boolean | EventListenerOptions,
    ): void;
    removeEventListener(
      type: "render-process-gone",
      listener: (event: ElectronWebviewRenderProcessGoneEvent) => void,
      options?: boolean | EventListenerOptions,
    ): void;
  }

  // React 对 <webview> 的 ref 依赖 HTMLWebViewElement，
  // 之前我们只声明了自定义的 ElectronWebviewTag，导致 ref 回调参数和 JSX intrinsic element 的宿主类型对不上。
  // 这里把 DOM 侧的 HTMLWebViewElement 补齐到同一接口层级，让事件和 ref 都能按 Electron webview 解析。
  interface HTMLWebViewElement extends ElectronWebviewTag {}

  namespace JSX {
    interface IntrinsicElements {
      webview: DetailedHTMLProps<HTMLAttributes<HTMLWebViewElement>, HTMLWebViewElement> & {
        partition?: string;
        src?: string;
      };
    }
  }
}

export {};
