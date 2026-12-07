# Chrome 扩展连接器（Chrome Extension Connector）

把用户日常 Chrome（真实 Profile：登录态 / 书签 / 设置 / 油猴脚本原样保留）接入 browser-use，
作为 `agent.browsers` 的 `extension` 后端。移植自上游打包版的同名机制，端口与身份已 fork 化。

## 产品规则

- 桌面端 main 进程启动本地桥：HTTP 探测 + WebSocket，仅绑定 `127.0.0.1:47831~47834`
  （与上游 ZCode 正式版的 47821~47824 错开，两个应用可共存）。
- Chrome 装有「Don't-think 浏览器连接器」MV3 扩展（源码维护在 zcode-plugins 插件工作区
  `/Users/dangxinyu/zcode-plugins/chrome-extension/`，打包与 dev 解析链均指向该处，仓内
  `packages/desktop/chrome-extension/` 保留作兜底；manifest 内置公钥 ⇒ 扩展 ID 稳定为
  `clbocfmkoajlhpjioadfnjempbgomcpg`）。扩展作为 WebSocket 客户端
  主动连接上述端口；桌面端是服务端，不外连。
- 信任边界：握手校验 `Origin` 白名单（默认仅本 fork 扩展 ID，可经
  `ZCODE_CHROME_EXTENSION_ALLOWED_IDS` 追加）+ 协议版本 + hello 字段约束。
  不开放任何调试端口；被控标签页由 Chrome 展示调试提示栏，用户点「取消」即停止
  （`debugger.detached reason=canceled_by_user` → 该 tab 标记 userCancelled，命令报
  backend_unavailable 提示先询问用户）。
- 一个扩展实例（一个 Chrome Profile）= 一个后端：`browserId = extension:<instanceId>`，
  每次重连 generation +1；多实例并存，全部出现在 discovery。
- 会话归属：`sessionKey = workspaceKey\0remoteSessionId\0sessionId`；同一 Chrome tab
  同一时刻只归一个会话控制（attach 冲突报错）；`closeSession` 只关闭 agent 自己开的
  tab（claim 来的归还用户）。
- 扩展后端能力边界：不提供 visibility / recording / 页面资源下载
  （descriptor `apiSupportOverrides` 显式关闭，与 browser-use 客户端默认策略一致）；
  视口控制走 `Emulation.setDeviceMetricsOverride`；点击走 `Input.dispatchMouseEvent`
  （真实受信事件）；页面注入走 `Runtime.evaluate`。
- 导航白名单与 IAB 一致（`isAllowedBrowserUrl`：http/https/about:blank）。

## 架构与所有者

```
agent ──interaction/browserList|browserExecute──▶ host
host browserControlMainBridge                    （iab descriptor 本地合成；
   ├─ list(): +BrowserListRequest 往返 ───────▶  main 合并 extension descriptors）
   └─ execute(): BrowserExecuteRequest ──────▶ main runBrowserCommandOnView
main: browserId 前缀 extension: → ChromeExtensionBrowserBackend
   ├─ ChromeExtensionBridgeServer（ws 服务端，Origin 白名单）
   ├─ ChromeExtensionConnection（request/event/heartbeat）
   ├─ ChromeExtensionTabView（ControlledView 实现：webContents 门面=Runtime.evaluate，
   │   cdp.send=桥 debugger.send；Page 事件=导航等待/URL 缓存/JS 弹窗）
   └─ 页面命令复用 browserCommandExecutor.executeBrowserCommandOnView（executor 零改动）
```

状态所有者：连接与 tab 归属在 backend（main）；扩展端无业务状态（MV3 SW 可随时被杀，
桌面端是唯一事实源）。宿主（host）不感知 Chrome 细节，只透传 descriptor/命令。

## 验收场景

1. 扩展未连接：discovery 只有 iab；`agent.browsers.get("extension")` 报 backend_unavailable。
2. 扩展连接：discovery 出现 `extension:*`；`tabs.new()` 在 Chrome 开「Don't-think」分组
   专属窗口的新 tab；goto/snapshot/click/screenshot 与 IAB 行为一致。
3. 断开重连：会话与 tab 归属保留（generation 提升，旧 browser 对象失效需重新 list）。
4. 用户点调试栏「取消」：当前命令报 backend_unavailable（userCancelled 文案），后续命令
   重新 attach 可恢复。
5. Chrome 侧关闭 tab：`tabs.list` 自动清理对应受控条目。

## 已知边界（v1）

- 录制（recording）不可用；文件选择/下载不可用（同上游策略）。
- `chrome://`、Web Store 页不可控制（Chrome 平台限制，扩展端早拒）。
- 设置页 UI / IPC（连接状态卡、打开扩展目录）后置；先以「手动加载已解压扩展 +
  日志/状态接口」交付。
