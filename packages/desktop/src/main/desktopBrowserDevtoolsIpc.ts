import { BrowserWindow, WebContentsView, ipcMain, webContents } from "electron";
import { PlatformChannels } from "@zcode/shared";

// ============================================================
// 停靠式 DevTools（U3-19）。
// webview guest 的 DevTools 只支持独立窗口（Electron #5094，dock bottom/right
// 对 webview 无效；devtools:// iframe 又被 Chromium 拒绝加载特权 scheme），
// 官方出路是 webContents.setDevToolsWebContents：自建 WebContentsView（自带容器
// webContents）承载 DevTools 前端，停靠到发送方窗口。
// 边界由 renderer 随布局同步（getBoundingClientRect 与 contentView 坐标系同为
// 窗口内容区 DIP）；docked=false 只撤视图，容器与前端保留，重开零延迟。
// ============================================================

interface DockedDevtoolsEntry {
  view: WebContentsView;
  devWebContents: Electron.WebContents;
}

const dockedEntries = new Map<number, DockedDevtoolsEntry>();

function detachView(win: BrowserWindow, view: WebContentsView): void {
  try {
    win.contentView.removeChildView(view);
  } catch {
    // 窗口可能已析构
  }
}

function dropEntry(win: BrowserWindow, guestId: number, entry: DockedDevtoolsEntry): void {
  dockedEntries.delete(guestId);
  detachView(win, entry.view);
  // d.ts 未暴露 WebContents.destroy；close 对已随 guest 回收的容器是无害 no-op。
  try {
    entry.devWebContents.close();
  } catch {
    // 已析构
  }
}

export function registerBrowserDevtoolsDockIpc(): void {
  ipcMain.handle(PlatformChannels.BrowserDevtoolsDock, (event, payload) => {
    if (!payload || typeof payload !== "object") return;
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win || win.isDestroyed()) return;
    const guestId = payload.webContentsId;
    if (!Number.isSafeInteger(guestId) || guestId <= 0) return;
    const guest = webContents.fromId(guestId);
    if (!guest || guest.isDestroyed() || guest.getType() !== "webview") return;

    if (payload.docked !== true) {
      const entry = dockedEntries.get(guestId);
      if (entry) detachView(win, entry.view);
      return;
    }

    const bounds = payload.bounds;
    if (
      !bounds ||
      ![bounds.x, bounds.y, bounds.width, bounds.height].every((n) => Number.isFinite(n)) ||
      bounds.width <= 0 ||
      bounds.height <= 0
    ) {
      // 尺寸异常（页面隐藏 / 布局未就绪）先撤下，等 renderer 同步到有效边界再挂回。
      const entry = dockedEntries.get(guestId);
      if (entry) detachView(win, entry.view);
      return;
    }

    let entry = dockedEntries.get(guestId);
    if (!entry) {
      // 容器 view 先挂上窗口（拿到合成器），再接 DevTools 前端。
      const view = new WebContentsView();
      const devWebContents = view.webContents;
      entry = { view, devWebContents };
      dockedEntries.set(guestId, entry);
      win.contentView.addChildView(view);
      guest.setDevToolsWebContents(devWebContents);
      guest.openDevTools();
      // guest 销毁（面板卸载 / 插件停用）→ 容器与前端一并回收。
      guest.once("destroyed", () => {
        const current = dockedEntries.get(guestId);
        if (current) dropEntry(win, guestId, current);
      });
      devWebContents.once("destroyed", () => {
        const current = dockedEntries.get(guestId);
        if (current) {
          dockedEntries.delete(guestId);
          detachView(win, current.view);
        }
      });
    } else {
      // 重开（页面隐藏后再显 / 边界变化）：确保视图在 contentView 顶层并贴好边界。
      win.contentView.addChildView(entry.view);
    }
    entry.view.setBounds({
      x: Math.round(bounds.x),
      y: Math.round(bounds.y),
      width: Math.round(bounds.width),
      height: Math.round(bounds.height),
    });
  });
}
