import type { BrowserBackendDescriptor } from "@zcode/shared";

/** 内置浏览器（iab）后端的发现描述；id/代次由持有该连接的 bridge 给定。 */
export function createIabBrowserBackendDescriptor(
  browserId: string,
  browserGeneration: number,
): BrowserBackendDescriptor {
  return {
    id: browserId,
    generation: browserGeneration,
    type: "iab",
    name: "Don’t-think In-app Browser",
    capabilities: {
      // capability collection 只列 optional capability；tabs/cua/screenshot/dialog 是 core API，
      // 不能伪装成 capability。viewport 是 Playwright-like Tab 核心 API；browser capability
      // 当前只保留 visibility，pageAssets/cdp 未实现不暴露。
      browser: [
        {
          id: "visibility",
          description:
            "Use to show or hide the browser to the user, and to determine the browser's current visibility. Keep browser work in the background unless the user asks to see it or live viewing is useful. When the browser should be visible, call set(true).",
        },
      ],
      tab: [],
    },
    apiSupportOverrides: {
      "BrowserUser.claimTab": true,
      "Tabs.finalize": true,
      "Tab.markDeliverable": true,
      "Tab.markHandoff": true,
      "BrowserRecordingAPI.start": true,
      "BrowserRecordingAPI.status": true,
      "BrowserRecordingAPI.cancel": true,
    },
    metadata: {
      provider: "zcode-desktop-iab",
    },
  };
}
