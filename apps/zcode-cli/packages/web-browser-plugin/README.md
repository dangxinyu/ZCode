# web-browser

ZCode **随包内置插件**：**浏览器面板**（`kind: "browser"`，spec U3-19）。源码随 monorepo 发布（`apps/zcode-cli/packages/web-browser-plugin/`），启动时由官方插件 seed 落入 `cache/zcode-plugins-official/web-browser/<version>/`（原 `/Users/dangxinyu/zcode-plugins` 扩展插件副本已迁出删除，2026-12-09）。

分工是「宿主承接、插件主导」：

- **插件（本目录）** 只提供 chrome——地址栏、前进/后退/刷新按钮，渲染在宿主给的 56px chrome 区（沙箱 iframe）。
- **宿主** 提供网页承载区（renderer `<webview>`，面板 iframe 因 CSP `frame-src 'none'` 永远嵌不了外部网页）。
- 两者经消息桥协作：
  - 面板 → 宿主：`host/browser-navigate {url}`、`host/browser-back/forward/reload/stop`（需清单声明 `browser-control` 权限）；
  - 宿主 → 面板：`browser-state-changed` 事件整帧推送 `{url, title, isLoading, canGoBack, canGoForward}`。

浏览器设置（首页）在宿主设置页原生分区「设置 → 浏览器」（`BrowserPanelSettingsSection`），数据仍存本插件的 plugin-data（key=homepage，工作区级）；清单不再声明 settings-nav-item 面板。

## 开发与发布

改 `ui/browser.html` 后无需安装步骤：dev 桌面端在下次启动时按 seed 哈希自动替换官方缓存（版本提升建议同步 `package.json`、`.zcode-plugin/plugin.json` 与 `bootstrap` 里 `OFFICIAL_PLUGIN_DEFINITIONS` 的 version 三处）。桌面打包由 `packages/desktop/scripts/prepare-agent-node-bundle.mjs` 暂存本目录。面板挂载资格见 manifest spec P9 的官方通路（2026-12-09 启用）。
