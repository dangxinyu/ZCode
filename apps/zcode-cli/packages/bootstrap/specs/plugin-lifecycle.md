# 代码扩展插件 · 区块 4：分发与生命周期

> 承接：区块 1 `adapters/specs/plugin-manifest-extensions.md`（第 6 版）、区块 2
> `core/specs/plugin-in-process-tools.md`、区块 3 `packages/ui/specs/plugin-ui-sandbox.md`。
> 本 spec 落在 bootstrap：启停 / 安装 / 卸载协议处理点与「协议层 → 会话运行时」的热应用接线
> 都在 bootstrap，adapters / core / ui 只按本文扩既有单点。
>
> 修订记录：第 1 版（2026-12-04）：初版。

## 背景与问题

前三个区块把扩展插件做成了「可安装、带工具、带面板」，但生命周期只走通了一条冷路径：
工具 Port 冻结在 App 构建期，启停 / 卸载要等下一次 App 构建；同目录换内容后 Node 的 ESM
URL 缓存让旧模块永驻；模块 import 无超时（区块 2 实证：死循环插件能冻住整个 CLI 进程的
App 构建）；卸载后 `plugins/data/<id>` 残留；`plugin-sync` 只剩启停态镜像。本文回答八个问题
（任务范围 ①–⑧）并给出可推翻的默认决策。

## 产品规则

### A. 热应用（①）

L1. **必须热的三类**。关键架构事实：插件管理（`plugins/*` 写操作）跑在**独立的管理进程**
    （`pluginProcessManager`，固定 cwd 的控制面进程），会话注册表在各**会话进程**里——
    管理进程自己无法触达任何会话。因此热应用分两段：
    - **段一（协议处理点，管理进程）**：`setEnabled` / `install` / `upgrade` / `uninstall` 落盘。
    - **段二（services 扇出）**：`zcodeAgentService` 在上述调用成功且目标是扩展插件后，把新
      协议请求 `plugins/reconcile` 发给**本机全部活跃会话 client**（扩展插件是 user 级，与工作区
      无关；远程连接有各自的 agent service 实例，由那一侧的同一入口扇出）。best-effort：失败只
      记日志，下一次 App 构建走同一 loader 收敛。
    - **段三（会话进程）**：`reconcilePlugins` 重跑发现与 `loadExtensionToolRuntime`，对它持有的
      全部会话调用 `AgentRuntime.reconcileExtensionTools(port)`。注册层仍是区块 2 的
      `reconcileExtensionTools`（唯一写入口不变），core 只多一个受控的实例方法。
    - **面板 / 浮层 / 槽位组件**：UI 侧 `pluginManagementStore` 在操作成功后重拉 `plugins/list`，
      `useExtensionPanels` 投影即时消失（区块 3 U3-7 已落地，本区块只核对热路径：启用后重拉、
      升级后 entry / permissions 变化触发容器重建）。
    - **设置分区**：同一 store 的 `plugins` 投影，无第二份状态。
    热应用的诊断（加载失败等）不回传协议 result（结果形状不变），走 logger `warn`，并随下一次
    `plugins/list` 的 `diagnostics` 透出（list 走冷加载管线，本身会产出同一批诊断）。
L2. **维持冷应用的四类与理由**：skills / commands / hooks / MCP server。它们的注册发生在
    App 构建期的不同子系统（上下文构建、hook runner、MCP 进程树），没有一个等价于
    `reconcile` 的幂等重建入口；对 MCP 做热重启等于在用户正在使用的会话里杀子进程。这是
    现状语义（区块 2 E2-8 已声明一致），本区块不扩大热面。
L3. **热应用的时序边界**：reconcile 发生在两轮之间最安全，但不强制——注册表条目是值对象，
    进行中的工具调用持有旧 handler 闭包，注销不影响其完成。**必须同时失效会话级工具面缓存**
    （`AgentRuntime.invalidateToolCache()`）：`getTools` 把 `registry.toContracts()` 缓存在
    `cachedTools`，只改注册表不失效缓存，模型请求里的工具面会停在旧集合——这是本轮冒烟实证
    抓到的缺陷（热停用后模型仍看得到 `ext__` 工具），修复与 MCP 重连、内嵌搜索分支改注册表后的
    既有做法一致。子代理运行时维持「不注入扩展工具」（区块 2 决策 6，不变）。
L4. **两条链路语义相同且无需分流**：插件投影走 `plugins/list` 请求/响应（不在会话流上），
    注册表是 server 侧状态。`desktop-continuous` 与 `web-remote-replayable` 的差别只在会话
    事件流的投递方式，reconcile 不发会话事件、不进 snapshot；重连 / 回放后客户端不持有工具
    面副本，因此两条链路在启停 / 升级 / 同步后看到的工具面一致。会话被回收后冷恢复会重建
    App，走冷路径，结果与热路径同一 loader，无分叉。
L5. **owner/lease 不变**：扇出只走 `activeClientsByWorkspaceKey` 里既有的活跃 client（它们
    已由 owner/lease 路由归属），不新拉进程、不改路由；`plugins/reconcile` 不带 session 目标、
    不产生 run，stale run 防护不感知插件变更。

### B. 目录升级（②）

L6. **升级 = 原子替换同目录内容**：新增协议方法 `plugins/upgrade`（params：`workspace` +
    `pluginId` + `sourcePath`）。源目录走与安装同一校验管线，清单 `name` 必须等于目标插件名；
    通过后复制到 `extensions/.<name>.upgrade-<uuid>.tmp`，再把旧目录改名为
    `extensions/.<name>.old-<uuid>`、新目录改名为 `extensions/<name>`，最后删除旧目录；
    任一步失败回滚到旧目录。`enabledPlugins` 与 `dataPath` 都不动（升级不是卸载重装）。
L7. **解决 ESM URL 缓存 = cache-busting**：loader 对 entry 文件取 sha-256，`import()` 的 URL
    追加 `?v=<hash>`。entry 内容变 ⇒ 新 URL ⇒ 新模块实例；内容不变 ⇒ 同 URL ⇒ 复用。
    冷构建与热应用同一逻辑，不需要「升级模式」。**已知边界**：entry 相对 import 的同插件
    依赖文件不参与 hash，仍命中旧缓存——工具模块应把会变的代码收敛进 entry，或接受
    「依赖变更需重启」。选型理由见决策表 2（子进程方案代价）。
L8. **直接在文件系统里替换目录内容（不经协议）**：发现层每次 `plugins/list` 重跑，清单变化
    立即反映到面板与设置；工具模块在**下一次热应用事件或 App 构建**时按新 hash 加载。不做
    文件监听（watcher 的生命周期归属 CLI 多进程模型不清，v1 不引入）。

### C. 加载防护（③）

L9. **import 超时 5s**：`loadExtensionToolRuntime` 对每个插件的 `import()` 加
    `Promise.race` 超时，超时记 `plugin_tools_runtime_timeout`（warning，新诊断码）并丢弃该
    插件，其余插件与 App 构建继续。到点后模块若仍 resolve，结果丢弃（不注册）。
L10. **如实标注残余风险**：超时只能放弃「迟迟不 resolve 的加载」（顶层 await 挂起、TLA
    等待网络）。模块顶层**同步死循环**会占住事件循环，计时器本身无法触发——进程内形态下
    无法防护，唯一解是把工具放进 worker / 子进程（见决策表 3 的代价评估，v1 不做）。

### D. 残留清理（④）

L11. **卸载即删数据**：`plugins/uninstall` 对扩展插件删除 `plugins/data/<id>`，与官方插件
    卸载一致（同一语义：卸载 = 清除该插件的一切）。协议既有 `keepData` 语义不动（协议
    参数里没有暴露 keepData，UI 卸载一律删）。理由：没有安装记录，「残留数据」不可能被任何
    路径再次读到，只会变成磁盘垃圾；面板数据 `ui-panel.json` 属于同一目录，一并删除。
L12. **孤儿数据启动清理**：协议 server 启动时删除 `plugins/data/<name>@extension` 中
    `extensions/<name>` 已不存在的目录。只碰 `@extension` 命名空间（`@inline` 数据属于
    `plugins.dirs` 配置的插件，可能被重新配置回来，不动）。
L13. **市场存量文件不自动删除**：`known_marketplaces.json`、`marketplaces/`、
    `installed_plugins.json` 的非官方记录、`cache/` 非官方目录——这些是区块 1 已确认项 2
    「磁盘上的 cache 目录原样保留」的既定决定，自动删除等于推翻用户确认。处置方式：
    adapters 提供 `pruneLegacyMarketplaceLeftovers(storageRoot, { dryRun })` 纯函数（列出将删
    路径 / 执行删除），**不接任何启动路径**；本机清理由用户按最终回复里的命令自行决定。
    官方市场目录 `marketplaces/zcode-plugins-official` 与 `cache/zcode-plugins-official`
    仍在支撑官方插件恢复，永远不进清理集合。
    附（2026-12-09）：随包内置 UI 面板插件 **web-browser**（U3-19）按官方 seed 单元随包发布——
    源码 `apps/zcode-cli/packages/web-browser-plugin/`，`OFFICIAL_PLUGIN_DEFINITIONS`
    defaultEnabled 注册，桌面打包暂存 `packages/web-browser-plugin`；其 UI 面板挂载走
    manifest spec P9 的 2026-12-09 官方通路。原 `extensions/web-browser` 安装副本已随迁移
    移除（备份 `/tmp/zc-web-browser-plugin-backup`），其 `web-browser@extension` plugin-data
    按 L12 孤儿清理于下次协议 server 启动自动删除。

### E. zip 导入与 workspace 级目录（⑤）——裁剪

L14. **v1 不做 zip 导入**：目录导入 + plugin-sync 归档已是完整安装通路；zip 需要找回区块 1
    删掉的 `zip-source.ts`（解压路径穿越、大小上限、符号链接三套防护），收益只是少一步
    解压。L15. **v1 不做 workspace 级扩展目录**：工具模块是进程内代码，workspace 级目录意味着
    「打开一个仓库就执行仓库里的代码」，信任边界从「用户显式安装」退到「clone 即信任」，
    需要先有信任确认 UI；面板挂载投影也要从 user 级扩成两级合并。两项都记录延后。

### F. plugin-sync（⑥）

L16. **同步对象 = 扩展插件（内容 + 启停态）**：`listLocalUserPluginCandidates` 扫描本机
    `extensions/` 目录（不再读 `plugins.dirs`），id 取清单 `name@extension`，启停态取
    `enabledPlugins[id] ?? false`；`listRemoteUserPluginStatuses` 与 `importPluginsArchive` 的
    目标根改为远端 `extensions/`，已存在即 skipped，不再写远端 `plugins.dirs`。
    启停态经远端 agent 的 `plugins/setEnabled` 写入（L1 的热应用在同一入口生效），导入服务
    不直接改配置。L17. **市场源归档方法删除**：`exportMarketplaceSourceArchive` /
    `importMarketplaceSourceArchive` 与 shared 对应类型移除（UI 无调用点）。
    L18. 对话框保留官方 / 存量插件的启停态镜像（现状），扩展插件多一步内容导入。

### G. 面板懒挂载（⑧）

L19. **常驻 iframe 的只有会话左右轨**（composer-strip 是点击才弹的 popover，sidebar-item /
    header-action 是按钮，settings-section 展开才挂）。轨在 <1280px 时被 CSS `display:none`
    隐藏但容器照常挂载——窄桌面与手机 Web 上每个 rail 面板白占一个 iframe。修复：轨内的
    面板容器在轨首次被布局为可见（IntersectionObserver 命中）后才挂载；宽屏首屏即命中，
    行为不变。宽屏下 iframe 数仍随插件数线性增长，但那是用户声明了常驻轨面板的预期成本，
    按插件数计量（每面板一个 iframe，不按会话数叠加：轨随会话视图存在）。

## 状态所有者

| 状态 | 所有者 | 本区块变化 |
| --- | --- | --- |
| 启停 / 安装 / 升级 / 卸载后的配置与目录 | 用户 config + `extensions/` 目录（既有） | 新增 `plugins/upgrade`；卸载多删 dataPath |
| 会话注册表里的扩展工具条目 | `ToolRegistryImpl`，写入口 `reconcileExtensionTools` | 新增受控触发：`AgentRuntime.reconcileExtensionTools`；跨进程由 services 扇出 `plugins/reconcile` |
| 面板挂载投影 | `pluginManagementStore.plugins` | 无（热路径已通） |
| 扩展插件远程同步的候选与落盘 | `pluginSyncService`（services） | 数据源从 `plugins.dirs` 改为 `extensions/` |

## 事件顺序

```
热停用（两条链路同一 server 侧顺序）
  UI ── plugins/setEnabled(id,false) ──▶ services(agent) ──▶ 管理进程: 写 config ──▶ result
  services: 目标为扩展插件 → 对本机全部活跃会话 client 发 plugins/reconcile（best-effort）
  每个会话进程: 重跑发现 → loadExtensionToolRuntime → 新 Port（无该插件）
             → for record of sessions: app.runtime.reconcileExtensionTools(port)
  UI: store 重拉 plugins/list → 面板投影消失（iframe 销毁）；设置分区刷新
  desktop-continuous：会话事件流不受影响（reconcile 不发会话事件）
  web-remote-replayable：同上；重连 / 回放不涉及注册表

升级
  UI: plugins/upgrade(id, sourcePath)
  管理进程: 校验源 → 原子替换目录（L6）→ 重跑发现 → result
  services: 扇出 plugins/reconcile → 各会话进程: loader（entry sha-256 → ?v=）→ reconcile
  UI: 重拉 list → entry/permissions 变化的面板容器重建；旧模块实例随旧 URL 自然失去引用

远程同步
  本机: listLocalUserPluginCandidates → exportPluginsArchive(ids)
  远端: importPluginsArchive → extensions/<name>/（已存在 skipped）
  远端 agent service: plugins/setEnabled(id, enabled) → 远端管理进程写 config → 远端扇出 reconcile
```

## 验收场景

1. 启用带工具的扩展插件后，对**已存在的会话**发送下一轮请求，模型工具面含 `ext__` 工具；
   停用后同一会话工具面不含，其它扩展插件工具保留。（实测脚本 `/tmp/zc-verify/smoke4.mjs`：
   同一 app-server 进程同一会话，安装→启用 v1→升级 v2 热生效→热停用工具面为空→热启用→
   卸载+reconcile 工具面为空、dataPath 删除；挂起 entry 下 reconcile 5.0s 返回、进程存活、
   新会话 5.0s 内创建成功。）
2. 同目录替换 entry 内容后调用 `plugins/upgrade`，已存在会话里调用工具返回新实现的输出。
3. entry 顶层 `await new Promise(() => {})`：5s 内产生 `plugin_tools_runtime_timeout`，
   App 构建完成，其它插件工具可用。
4. 卸载扩展插件：`plugins/data/<id>@extension` 不存在；`extensions/` 无该目录。
5. `data/ghost@extension` 存在而 `extensions/ghost` 不存在：server 启动后被删除。
6. plugin-sync：候选来自 `extensions/`；导入远端后远端 `extensions/<name>/` 出现，远端
   `plugins.dirs` 不变。
7. 回归：区块 1–3 全部测试全绿；`pnpm typecheck` / 逐包 tsc / lint / architecture / knip 如实。

## 可推翻的默认决策

| # | 决策 | 理由 | 改动代价 |
| --- | --- | --- | --- |
| 1 | 工具热应用 = services 扇出到本机全部活跃会话进程；skills/commands/hooks/MCP 维持冷 | 只有工具注册表有幂等重建入口；管理进程与会话进程分离 | services 一处 + 协议处理点一处 |
| 2 | 升级缓存方案 = entry sha-256 cache-busting，不用子进程 | 子进程要重做工具调用序列化、signal 传递、相对 import 解析与调试链路，是新的运行时形态；cache-bust 只改 loader 一行，依赖文件缓存是可写进文档的边界 | loader 一处 |
| 3 | 同步死循环不做防护（仅放弃式超时 5s） | 事件循环被占住时进程内无解；worker 形态需重做 invoke 契约 | 未来 loader 换 worker |
| 4 | 卸载即删 dataPath，不询问 | 无安装记录，残留不可达；与官方插件卸载一致 | 卸载分支一处 |
| 5 | 市场存量文件不自动删，只提供 prune 函数 | 区块 1 确认项 2 用户已拍板保留 | 接启动路径一处 |
| 6 | zip 导入与 workspace 级目录裁剪 | L14 / L15 | — |
| 7 | 远程同步的启停态经远端 `plugins/setEnabled` 写入 | 复用唯一配置写入口 + 热应用 | 对话框一处 |
| 8 | rail 懒挂载只对「轨不可见」生效，宽屏首屏仍立即挂 | 可见面板延迟挂载会闪；本机已装插件没有 rail 面板，内存差值未实测 | 一个 hook |
