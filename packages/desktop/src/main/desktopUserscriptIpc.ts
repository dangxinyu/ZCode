import { ipcMain } from "electron";
import { PlatformChannels } from "@zcode/shared";

// 用户脚本「从 URL 导入」正文代取（U3-19 一期）。
// 渲染器 fetch 受宿主页 CSP / 目标站 CORS 限制（OSS 跨域实测被拦），由 main 代取：
// 仅 http/https、8MB 正文上限、30s 超时。脚本正文是用户显式导入的代码，与油猴安装同模型。

const MAX_TEXT_CHARS = 8_000_000;

export function registerUserscriptFetchUrlIpc(): void {
  ipcMain.handle(PlatformChannels.UserscriptFetchUrl, async (_event, payload) => {
    const url = payload?.url;
    if (typeof url !== "string" || !/^https?:\/\//i.test(url)) {
      return { ok: false, error: "仅支持 http/https URL" };
    }
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 30_000);
    try {
      const response = await fetch(url, { signal: controller.signal, redirect: "follow" });
      const text = await response.text();
      if (text.length > MAX_TEXT_CHARS) {
        return { ok: false, status: response.status, error: "脚本正文超过 8MB 上限" };
      }
      if (!response.ok) {
        return { ok: false, status: response.status, error: `HTTP ${response.status}` };
      }
      return { ok: true, status: response.status, text };
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      };
    } finally {
      clearTimeout(timeout);
    }
  });
}
