# 代码扩展插件 · 区块 1：声明段（tools / ui）、扩展插件独立通道与市场订阅下线

> 所属链路：ZCode 插件从纯声明式清单升级为可安装、带代码的「功能扩展插件」。
> 四个区块严格串行：1 清单与加载（本 spec）→ 2 进程内工具 → 3 UI 沙箱与消息桥 → 4 分发与生命周期。
> 每个区块先出 spec 经用户过目，再实现并验证通过后才进下一区块。
> 术语按仓库根 `CONTEXT.md`；术语增删见「术语」一节，实现时同步改 CONTEXT.md。
>
> **修订记录**
> - 第 1 版（2026-12-02）：新增 `tools` / `ui` 声明段；官方插件登记文件保留、四个字段挪进清单。
> - 第 2 版（2026-12-02）：按用户决定「官方插件全部拿掉、完全扭转官方对插件的定义」重写。
> - 第 3 版（2026-12-02）：用户看过第 2 版后改口「这些东西其实还有点用，保留吧」。
>   最终格局：**官方插件机制整体保留**（第 2 版移除清单作废）；**插件市场订阅渠道下线**
>   （商店、市场源、CDN 目录、安装/更新，存量已装插件冻结保留）；**设置中的「插件」改为「官方插件」**；
>   **我们自己的扩展插件完全独立成一条线**（独立发现通道、独立设置分区、不进市场）。
> - 第 4 版（2026-12-02）：确认项全部收敛（结论见文末「已确认的决定」）。关键变化：
>   个人市场残留配置从「只读兼容」改为**彻底忽略**（存量个人市场插件不再发现）；`plugin-sync`
>   保留并定向改造为扩展插件的远程同步（区块 4 定义）；「deepseek harness」不再跟踪。
> - 第 5 版（2026-12-02，实现后同步）：按用户实测决策调整**工作区侧边栏「插件」入口落点为直达
>   设置「扩展插件」分区**（而非「官方插件」）；同步移除清单中的实现细节（`PluginAvatar` 改名复用、
>   `WorkspacePluginPreview` 随商店视图删除、`settingsNavigation` 补齐 `extensions` 守卫）并清理
>   第 4 版遗留的重复行与旧表述。
> - 第 6 版（2026-12-03，当前）：新增 **G 节「安装（本地目录导入）」**。用户决定：打包后的应用
>   不能要求用户手拷目录，扩展插件要有安装机制；`plugins/install` 协议词以**扩展插件本地导入**
>   的新语义回归（与已下线的市场安装无关；市场 / zip / 远程安装仍归区块 4）。原「场景 16」对
>   `plugins/install` 的 Method not found 断言相应收窄（其余已删命令维持）。
> - 第 7 版（2026-12-07，实现后同步）：`ui.panels[].location` 新增合法值
>   **`session-context-menu`**（会话右键菜单槽位，槽位契约见区块 3 UI spec 修订记录第 25 条）；
>   面板条目新增 **`menuEmptyLabel` / `menuEmptyLabelI18n`**（菜单文档缺失时的兜底条目文案），
>   仅 `session-context-menu` 可声明——其他槽位声明即拒载该条目（同 layout / appearance 的
>   fail-closed 门控），校验落 `plugins/manifest-extensions.ts` 的 `parsePanelDeclaration`，
>   诊断码沿用 `plugin_ui_panel_declaration_invalid`。`plugins/list` 投影
>   （`zcodePluginUiPanelSchema`，strict）同步透传两字段。
> - 第 8 版（2026-12-08，实现后同步）：面板条目新增 **`kind`**（面板类型词表
>   `EXTENSION_PANEL_KINDS = general（缺省）/ browser`）：`browser` = 浏览器面板——插件面板
>   只出 chrome，网页像素由宿主网页承载区渲染（宿主承接 / 插件主导，槽位契约见区块 3 UI
>   spec 第 6 版 / U3-19）。仅 `sidebar-item` / `header-action` 可声明，其他槽位声明即拒载
>   该条目（fail-closed 同 layout / appearance / menuEmptyLabel），校验落
>   `parsePanelDeclaration`，诊断码沿用 `plugin_ui_panel_declaration_invalid`；
>   `zcodePluginUiPanelSchema` 同步透传 `kind`；配套 UI 权限词表第 6 项 `browser-control`。

## 背景与问题

当前 `plugin.json` 只能声明 skills / commands / hooks / mcpServers / agents，加载器解析出的组件只有
四类，插件无法声明「我带来一段代码」或「我带来一块界面」。

同时当前体系里，插件只能从市场（官方市场或用户自加的个人市场）安装。用户对产品格局的决定是：

```
┌─ 官方插件（保留，冻结）──────────────────────────────┐
│  随应用播种、默认启用、可卸载可恢复、按 ID 硬编码接入能力   │
│  （browser-use / computer-use / 文档四件套 / 创建器 …）  │
│  管理：设置「官方插件」分区（原「插件」分区改名收窄）        │
└──────────────────────────────────────────────────┘
┌─ 插件市场（下线）──────────────────────────────────┐
│  商店页、市场源管理、CDN 目录订阅、plugins/install /  │
│  update、推荐插件流程 —— 全部移除                     │
│  存量：已安装的市场插件继续加载，不再提供安装与更新       │
└──────────────────────────────────────────────────┘
┌─ 扩展插件（新建，完全独立）──────────────────────────┐
│  我们的代码扩展插件：tools / ui 声明段 + 进程内工具 +   │
│  UI 沙箱面板。不走市场，靠独立目录发现；独立设置分区      │
└──────────────────────────────────────────────────┘
```

本区块（区块 1）做四件事：声明段；扩展插件独立发现通道；市场订阅下线；设置页改名收窄。

## 产品规则

### A. 声明段（三版一致，适用所有插件）

P1. `plugin.json` 新增可选顶层字段 `tools`（动作类扩展）与 `ui`（界面类扩展），互相独立。
P2. **区块 1 阶段只有「声明」语义**：读取、校验、枚举，设置页能列出；不产生任何运行时效果。
    运行时接入分别是区块 2（tools）和区块 3（ui）。
P3. 声明段是**权威清单**：名称与描述只来自清单；`entry` 只是路径，区块 1 不打开它。
P4. **段内隔离**：段非法只丢该段并 `warning`，插件其余组件照常加载（与 `config-file-loading.md`
    同一原则）。`name` 非法仍整清单被拒（现有行为）。
P5. **条目隔离**：条目非法只丢该条目并 `warning`，同段其余条目保留。
P6. **入口路径必须在插件根目录内**：相对路径，经 `resolveInside` 解析后落在根内；越界整段丢弃。
P7. **插件内名称唯一**：工具名、面板 id 各自唯一，重复保留首个并 `warning`。跨插件冲突沿用现有
    命名空间机制（`plugin:` 前缀、`conflictingPluginIds` fail-closed），区块 2 / 3 的 spec 再细化。
P8. 清单兼容 `.zcode-plugin/`、`.claude-plugin/`、`.codex-plugin/` 三种目录约定（现有 `findManifest`）。
P9. **官方插件的清单里出现声明段时同样解析与校验**（规则一致），但运行时不接入——官方插件的能力
    接入继续走现有硬编码（`plugin-runtime-features.ts` 等），不迁移到声明段。
    （2026-12-09 通路启用：随包内置的 UI 面板插件 **web-browser**（U3-19，源码
    `apps/zcode-cli/packages/web-browser-plugin/`）成为第一个例外——其 `ui.panels` 声明按
    extension 同权接入运行时（面板挂载投影、overlay/dock/dialog 盯守、bootstrap
    `resolvePanelRuntimePlugin` 已按 `source ∈ {extension, official}` 放宽；扩展插件 settings
    分区仍不收录官方插件，官方面板继续在官方分区启停）。官方清单由本仓库自维护 + 官方缓存
    由 seed 原子落盘，信任面等同 extension；其余官方插件维持「只展示不接入」。）

### B. 组件枚举与投影（三版一致）

P10. `PluginComponentKind` 新增 `tool` 与 `ui`，只从清单枚举，无目录扫描约定。
P11. 枚举与启用态无关；`plugins/describe` 与安装后枚举走同一函数。
P12. 详情展示顺序：`ui` 在 `mcp` 前、`tool` 在 `mcp` 后；UI 侧所有以 kind 为键的 `Record` 映射补齐
     新 kind，TypeScript exhaustive，不允许运行时兜底。

### C. 官方插件机制保留（第 2 版移除清单作废）

P13. 以下全部**保留现状，本 spec 不动**：`official-plugin-definitions.ts`、`bundled-plugins.ts`（seed）、
     `official-plugin-seed-lock.ts`、`official-plugin-cache-fs.ts`、`official-plugin-runtime.ts`、
     `suppressedBuiltins` 卸载恢复、`restorableBuiltins`、`DEFAULT_ENABLED_OFFICIAL_PLUGIN_IDS`（含
     `packages/shared` 镜像与镜像单测）、`plugin-runtime-features.ts`、`built-in-node-repl.ts`、
     `mcp-config.ts` 的官方 CUA 信任推导、CUA / 浏览器设置页与输入框入口、权限弹窗专属文案、
     会话 CUA 分组、桌面打包脚本、远程部署携带 `browser-use-plugin`、`hostMcpServerNames` 投影。
P14. 官方插件依旧不订阅：内容随应用版本走（seed），应用升级 = 官方插件升级。这一点与现状一致。
P15. **新增约束：扩展插件不得硬编码进宿主。** 宿主代码不得出现按扩展插件 id 开关特性、改界面、
     改权限的分支；扩展插件对宿主的需求一律走声明段（区块 2 / 3）。这是「完全独立」的边界：
     官方可以硬编码（历史产物，保留），扩展不行。

### D. 市场订阅下线

P16. **商店功能整体移除**：商店页及其列表 / 详情 / 卡片 / 来源管理对话框、进入商店页自动刷新官方
     CDN 目录、市场添加 / 刷新 / 更新的 UI 与协议命令（`plugins/marketplace/*`、`plugins/install`、
     `plugins/update`、`plugins/cancelOperation`）、推荐插件流程（`ConversationDraftSuggestedPluginFlow`、
     `plugin-reference-catalog.ts` 的官方目录推荐与 `sourceTrust` 校验）。
P17. **个人市场来源一并下线，且彻底忽略**：不能再添加 git / GitHub / URL / 本地目录市场（「只把
     插件市场拿掉」不区分官方与个人）。用户配置里残留的 `extraKnownMarketplaces` 条目**彻底忽略**
     （按未知字段处理，不报错、不生效）：由这些市场安装的存量插件**不再被发现和加载**，磁盘上的
     cache 目录原样保留（已确认项 2）。后果：用户此前从个人市场装的第三方插件会失效——这是用户
     明确接受的决定。
P18. `plugins/uninstall` 与「卸载内置后恢复」（`plugins/restoreBuiltin`）**保留**：用户仍能删掉不要的
     存量插件、恢复官方插件。`plugins/describe` 协议保留（区块 1 后它服务于扩展插件与存量详情），
     其商店调用点删除。
P19. **存量冻结只针对官方**：cache 来源的发现扫描收窄为只覆盖官方市场目录
     （`cache/zcode-plugins-official/`，支撑官方插件的恢复与展示）；个人市场 cache 目录不再扫描
     （P17）。`plugins/update` 已删，任何插件都不再有更新订阅。

### E. 设置页改名与收窄

P20. 设置导航与分区标题「插件」改为「官方插件」（`PluginsSection`，文案键与导航同步改）。
     职能收窄为：官方插件的启停、配置、卸载 / 恢复；**加上**存量已装插件的同列展示与启停（确认项 1）。
     不再有任何「安装」「去商店」入口（`PluginInstallEmptyState`、`pluginStoreTryPrompt`、
     `PluginAddMenu` 的添加市场分支、`pluginCreatorPrefill` 的商店预填）。
P21. 「我们的扩展插件」在设置里有**独立分区**，与「官方插件」并列；工作区侧边栏「插件」入口直达该分区
     （`settingsNavigation` 注册 `"extensions"` 分区及运行时守卫）。区块 1 的最小形态：发现列表
     （名称、版本、声明的组件）、启停开关、卸载（删除目录）。面板（`ui` 声明）的设置页挂载在区块 3。

### F. 扩展插件独立通道

P22. **发现约定**：扫描 `<pluginStorageRoot>/extensions/<name>/` 目录，每个子目录一个插件
     （含清单）。不进市场、不播种、不进商店、不参与 `suppressedBuiltins` / `restorableBuiltins`。
P23. **身份**：marketplace 取常量 `extension`，插件 id = `<name>@extension`，沿用现有 id 机制
     （`enabledPlugins`、`dataPath`、`plugin:` 命名空间、`PluginReferenceCatalog`）。
P24. **启用态**：`enabledPlugins[<id>] ?? false`——扩展插件缺省停用，没有任何「默认开」路径。
P25. **来源枚举**：`PluginSource` 扩为 `"official" | "inline" | "cache" | "extension"`。
     作用域规则沿用现状（official → system，其余 → user），扩展插件为 user 级。
P26. **复用加载管线**：扩展插件候选走同一 `discoverPluginsSync`：同一 `readManifest`、同一声明段
     校验（A 组规则）、同一组件枚举（B 组规则）、同一诊断体系。唯一区别是候选来源是目录扫描，
     不经市场解析。
P27. **与官方 / 存量插件同名**：id 不同不会按重复 id 丢弃；名称级冲突（skills / commands / MCP
     server 名）沿用现有 `conflictingPluginIds` fail-closed 机制，不新增规则。

### G. 安装（本地目录导入，第 6 版新增）

P28. **安装 = 校验后复制**：用户给出一个含清单的插件目录绝对路径（`sourcePath`），宿主用与发现
     同一管线（P26）校验该目录，通过后把整个目录（含 `node_modules` 等依赖，工具模块可能自带）
     递归复制到 `<pluginStorageRoot>/extensions/<清单 name>/`。「目录即安装」的发现约定不变：
     安装只是把目录送进发现通道的受控入口，不引入任何注册表或安装记录文件。
P29. **fail-closed，绝不覆盖**：清单缺失或非法（name 取不到，含 name 不匹配
     `PLUGIN_NAME_PATTERN`，因此路径穿越天然被拒）→ 拒绝安装并在 result `diagnostics` 里
     返回 error 级诊断（`plugin` 缺席）；sourcePath 不存在 / 不是目录、目标
     `<extensions>/<name>` 已存在（重复安装先卸载再装）、复制过程 IO 失败 → 以协议错误拒绝
     （消息透出原因，复制失败时删除半成品目录）。
P30. **安装后缺省停用**（P24 一致）：安装不改 `enabledPlugins`，用户在设置分区显式启用后才接入
     运行时（区块 2 的加载条件 `enabled` 不变）。
P31. **协议与 UI**：协议方法 `plugins/install`（params：`workspace` + `sourcePath`，result：
     `plugin` + `diagnostics`）；设置「扩展插件」分区提供安装入口——桌面经
     `IPlatformService.selectDirectory()` 选目录，Web / 远程等无系统选目录能力的端打开
     服务端目录浏览器（`DirectoryBrowser`）选择 agent 宿主机上的目录（本地 Web 与远程同一
     语义）。安装 / 卸载等存储变更与 `withPluginStorageLock` 同一互斥域。zip / 市场 / 远程
     安装仍归区块 4。

## 移除清单（仅市场订阅渠道；官方插件相关一律不动）

路径相对仓库根。「保留但收窄」指文件留下、删掉市场分支。

**界面（`packages/ui/src/`）**

| 文件 / 入口 | 处理 |
| --- | --- |
| `settings/PluginStorePage.tsx`、`PluginStoreListView.tsx`、`PluginStoreDetailView.tsx`、`PluginStoreCard.tsx`、`PluginStoreSourcesDialog.tsx`、`settings/officialMarketplaceAutoRefresh.ts` | 商店页整组删除；`PluginStoreAvatar.tsx` 改名为 `PluginAvatar.tsx` 供设置各分区复用，`SegmentPill` 抽到 `components/ui/SegmentPill.tsx`；设置导航里的商店入口（`SettingsPage.tsx` 的 `plugin-store` 起点与面包屑 `showMarketplaceBreadcrumb`）删除 |
| `settings/pluginStoreListing.ts` | 删除（条目宇宙、分类聚合、排序都是商店概念）；`restorable` 判定移入官方插件页需要的最小逻辑 |
| `settings/PluginInstallEmptyState.tsx`、`pluginStoreTryPrompt.ts`、`PluginAddMenu.tsx` 的添加市场分支、`pluginCreatorPrefill.ts` | 删除或收窄为无安装入口的空态 |
| `v4/ConversationDraftSuggestedPluginFlow.tsx`、`v4/ConversationDraftSuggestedPromptsContainer.tsx` 的插件推荐分支 | 删除；`featureSuggestedPrompts.ts` 里 `plugin://` 链接指向**本地 seed 官方插件**的条目保留（链接可解析）；指向仅 CDN 上架、无 seed 的插件（如 `lark-cli`）的条目删除或去掉链接只留文案 |
| `RemotePluginSyncDialog.tsx`、`packages/services/src/plugin-sync/` | **保留并定向改造**（已确认项 3）：目标形态是同步扩展插件（启停状态与内容）到远程 / 手机端，具体在区块 4 的 spec 定义；区块 1 仅解除它与市场安装状态的耦合（不同步已下线的市场字段），UI 不删 |
| `store/pluginManagementStore*.ts` | 删除市场动作（add / update marketplace、install、update、cancelOperation），保留启停 / 卸载 / 恢复 / 配置 |
| `WorkspacePluginPreview.tsx`、`mentions/providers/pluginsMentionProvider.ts` | `WorkspacePluginPreview.tsx` 随 `plugin-store` 主视图一并删除；`pluginsMentionProvider.ts` 收窄，不再按商店排序，条目直接来自冻结 catalog（官方 + 存量已装 + 扩展） |
| `lib/pluginStoreNavigation.ts`（`requestPluginStoreOpen`） | 删除；工作区侧边栏「插件」入口（`WorkspaceSidebar` → `App.tsx` `handleOpenExtensionsSettings`）改为直达设置页的「扩展插件」分区（`setPendingSettingsSectionIntent("extensions")`） |
| 文案键 | `settings.plugins.marketplace.*`（商店、市场源管理）、安装 / 更新相关键删除；「插件」导航与标题键改为「官方插件」；新增「扩展插件」分区键（中英文） |

**协议（`packages/shared/src/zcode-protocol/index.ts`）**

| 项 | 处理 |
| --- | --- |
| `plugins/marketplace/add`、`remove`、`update`、`plugins/update`、`plugins/cancelOperation` | 命令与 schema 删除 |
| `plugins/install` | 市场安装语义删除；第 6 版起以**扩展插件本地导入**新语义回归（G 节） |
| `plugins/overview`、`plugins/validate`、`pluginsDescribe` | 保留（官方插件页与扩展插件页、存量详情仍用）；overview 里的市场列表字段收窄 |
| `plugins/restoreBuiltin`、`setEnabled`、`uninstall`、`configure`、`resetConfig`、`list`、`referenceCatalog*`、`resolveSuggestedReference` | 保留 |

**业务服务（`packages/services/src/`）**

| 文件 | 处理 |
| --- | --- |
| `plugins/pluginManagement.ts`、`pluginManagementService.ts`、`plugins.ts` | 删除市场安装 / 更新 / 目录刷新实现；保留启停 / 卸载 / 恢复 / 校验；`installedPluginRoots.ts` 增加扩展目录 |
| `plugin-sync/` | 保留（同 UI 表：目标形态为扩展插件同步，区块 4 定义；区块 1 只收窄字段） |
| `commands/`、`skills/`、`subagents/` 三个服务里的市场候选扫描 | 收窄为「官方缓存 + 扩展目录」；`DEFAULT_ENABLED_OFFICIAL_PLUGIN_IDS` 回退保留 |

**Agent 运行时（`apps/zcode-cli/packages/`）**

| 文件 | 处理 |
| --- | --- |
| `adapters/src/plugins/marketplace.ts` | 大幅收窄：删除市场解析 / clone / zip / 目录刷新；保留清单读取、组件解析、`inline` / `cache` 候选兼容（存量）、扩展目录扫描新增 |
| `adapters/src/plugins/official-marketplace.ts` | `writeCdnOfficialMarketplacePartitionSync` 与 CDN 刷新删除；bundled seed 分片保留（官方插件恢复入口的 catalog 仍由它支撑） |
| `adapters/src/plugins/zip-source.ts`、`github-archive-source.ts` | 随市场安装删除（扩展插件 v1 不做 zip 导入，已确认项 7） |
| `bootstrap/src/plugins.ts`、`zcode-protocol/plugins.ts` | 删除 install / update / marketplace 命令处理；保留其余 |
| `contracts/src/plugins/index.ts` | 删除市场安装相关请求类型；`PluginMarketplaceConfig`、`extraKnownMarketplaces` 保留类型定义并标注为 P17 彻底忽略（配置层 strip、不报错不生效） |
| `mcp-official-auth.ts`、官方 MCP 鉴权、内置模型供应商 | 不动（上一版确认项 9 的结论维持） |

**文档**

- `CONTEXT.md`：删除商店相关术语（见「术语」）；新增扩展插件术语。
- `AGENTS.md` / `ARCHITECTURE.md` / `.agents/`：无插件商店引用（已核实）；ARCHITECTURE.md 的「插件商店」行改为「官方插件管理 + 扩展插件」。

## 新增 / 修改清单

| 项 | 位置 |
| --- | --- |
| 声明段类型 `PluginToolsDeclaration` / `PluginUiDeclaration` 等 | `contracts/src/plugins/index.ts` |
| 声明段校验（新建） | `adapters/src/plugins/manifest-extensions.ts` |
| 组件枚举 `collectToolComponents` / `collectUiComponents` | `adapters/src/plugins/plugin-components.ts` |
| 扩展目录候选扫描 | `adapters/src/plugins/index.ts` `resolveCandidates` 新增 `extension` 分支 + `installedPluginRoots.ts` |
| `PluginSource` 加 `"extension"`、协议 kind 加 `tool` / `ui` | `contracts` + `shared/zcode-protocol` |
| 设置「扩展插件」分区（列表 / 启停 / 卸载）与侧边栏直达 | `ui/src/settings/ExtensionsSection.tsx`（新建）+ `SettingsPage.tsx` 挂载 + `lib/settingsNavigation.ts`（`extensions` 类型与 `isSettingsSectionId` 守卫）+ `WorkspaceSidebar.tsx` / `App.tsx`（`onOpenExtensionsSettings` 直达 `extensions`） |
| 设置「插件」→「官方插件」改名收窄 | `PluginsSection.tsx` + 导航 + i18n |
| 声明段组件在新旧两个分区详情里的展示 | `PluginComponentGroups.tsx`、`pluginManagedResourceGroups.ts`、`InstalledPluginManagement.tsx` |

## 接口

### 清单类型（`@zcode/contracts`，三版一致）

```ts
export type PluginExtensionRuntime = "node-esm"; // 区块 2 可扩

export interface PluginToolDeclaration {
  name: string;              // /^[a-z][a-z0-9_]{0,63}$/，插件内唯一
  description: string;       // 必填，非空
  timeoutMs?: number;        // 正整数；缺省值由区块 2 定
  permissions?: string[];    // kebab-case；词表由区块 2 的 spec 定义
}

export interface PluginToolsDeclaration {
  runtime: PluginExtensionRuntime;
  entry: string;             // 插件根内相对路径
  tools: PluginToolDeclaration[]; // 至少 1 项
}

export interface PluginUiPanelDeclaration {
  id: string;                // /^[a-z][a-z0-9-]{0,63}$/，插件内唯一
  title: string;             // 必填，非空
  titleI18n?: Record<string, string>;
  entry: string;             // 插件根内相对路径，区块 3 约定为 HTML 文档
  location: "side-pane" | "settings-section"; // 区块 3 可扩
  kind?: "general" | "browser"; // 词表 EXTENSION_PANEL_KINDS；browser 仅 sidebar-item / header-action 可声明（第 8 版）
  permissions?: string[];    // 词表由区块 3 的 spec 定义
}

export interface PluginUiDeclaration {
  panels: PluginUiPanelDeclaration[]; // 至少 1 项
}

// PluginManifest 新增：tools?: PluginToolsDeclaration; ui?: PluginUiDeclaration;
// PluginSource 扩为 "official" | "inline" | "cache" | "extension";
```

取舍同前版：`tools` 一个入口 + 声明列表；`permissions` 只约束格式；`runtime` / `location` 是
向前兼容点。

### 校验入口（`@zcode/adapters`，新建 `plugins/manifest-extensions.ts`）

```ts
export function parsePluginExtensionDeclarations(input: {
  manifest: Record<string, unknown>;
  rootPath: string;
}): { tools?: PluginToolsDeclaration; ui?: PluginUiDeclaration; diagnostics: PluginDiagnostic[] };
```

Zod 段级 schema（adapters 已依赖 zod；不引用 shared 的 zod 实例，见 `config-file-loading.md` 双实例
约束），条目级校验手工做以实现 P5。`readManifest` 调用并写回；`marketplace.ts` 收窄后的安装校验
路径（`plugins/validate`）同样调用。

### 诊断码（`PluginDiagnosticCode` 新增）

| code | severity | 触发 |
| --- | --- | --- |
| `plugin_tools_declaration_invalid` | warning | `tools` 段结构非法，或 `entry` 越界 / 非相对路径 |
| `plugin_ui_declaration_invalid` | warning | `ui` 段结构非法，或面板 `entry` 越界 |
| `plugin_tool_declaration_invalid` | warning | 单个工具条目非法 |
| `plugin_ui_panel_declaration_invalid` | warning | 单个面板条目非法 |

### 协议兼容性

kind enum 加值要求 UI 版本 ≥ CLI 版本；市场命令删除要求 CLI 版本 ≥ UI 版本（旧 UI 调已删命令会报
未知命令）。两端一起部署；Web / 命令行版按 ARCHITECTURE.md 重建 CLI 与 server bundle。

## 验收场景

声明段（前版 1–11 保留，适用任意来源插件）：

1. 清单声明 2 个合法工具 → `plugins/list` 的 `components` 含 `{ kind: "tool", items: [2 项] }`，无诊断。
2. 清单声明 1 个合法面板 → `components` 含 `{ kind: "ui", items: [{ name: <id>, description: <title> }] }`。
3. 插件停用 → 详情仍显示声明组件。
4. `tools` 段结构非法 / `entry` 越界 / 未知 `runtime` → 整段丢弃 + 对应 warning；其余组件照常。
5. 条目非法（坏名称、重名、空描述）→ 只丢该条目 + warning。
6. 清单不含两段 → 无新诊断。
7. 官方插件（`browser-use`）清单里手工加入合法 `tools` 段 → 枚举出现 tool 分组、无运行时效果、
   官方现有能力接入不受影响（P9）；移除该段后完全复原。

扩展插件通道：

8. 在 `<pluginStorageRoot>/extensions/demo/` 放入含清单与声明段的插件 → 官方插件分区之外的新
   「扩展插件」分区列出它，显示版本与声明组件；缺省停用（P24）。
9. 启用后 → 其 skills / commands / MCP server 照现有机制出现并可停回；id 形如 `demo@extension`，
   `dataPath` 正常创建。
10. 卸载（删除目录）→ 从列表消失；`dataPath` 残留由区块 4 决定是否清理。
11. 扩展插件与官方插件声明同名 skill → 现有 `conflictingPluginIds` fail-closed 生效，会话引用该名
    字被禁选并有诊断。
12. 目录里放了非插件目录（无清单）→ 跳过 + `plugin_manifest_not_found` warning（沿用现有诊断），
    其余扩展插件不受影响。

市场订阅下线：

13. 设置里不再有商店入口；工作区侧边栏「插件」按钮样式与兄弟导航项一致且点击直达「扩展插件」分区；
    设置导航与标题分别显示「官方插件」与「扩展插件」；「官方插件」页无安装 / 更新按钮，官方插件
    启停、配置、卸载、恢复全部照旧可用。
14. 用户配置残留 `extraKnownMarketplaces` → 字段被忽略、不报错；个人市场 cache 里的存量插件
    **不再被发现**（P17），磁盘目录原样保留；其余插件配置（`enabledPlugins`、`dirs`、`options`）照常。
15. 个人市场 cache 目录里的插件文件存在，但该市场已不在配置中 → 不出现在任何列表，其 skills /
    commands / MCP server 不再注入；官方市场 cache 目录（`cache/zcode-plugins-official/`）不受影响，
    官方插件恢复与展示照常（P19）。
16. 调用已删协议命令（`plugins/install`）→ 返回未知命令错误，不崩溃。
17. 全新环境（无 extensions 目录、无 cache）→ 官方插件照常播种与默认启用，浏览器操作可用；
    设置「官方插件」正常，「扩展插件」分区显示空态。

回归：

18. `pnpm typecheck`、`pnpm lint`、`pnpm architecture:check --changed` 通过；`pnpm knip` 无残留
    只被已删代码引用的导出。
19. 桌面开发态 `pnpm dev:desktop` 全链路（启动、会话创建 / 恢复、`desktop-continuous` 与
    `web-remote-replayable`）正常，日志无市场相关报错。
20. 官方插件镜像单测（`packages/shared` 默认启用名单 ↔ bootstrap）继续通过（P13）。

## 给区块 2 / 3 / 4 预留的落点

| 区块 | 在本 spec 之上接哪里 |
| --- | --- |
| 2 进程内工具 | `manifest.tools` 已是严格类型且**只有扩展插件接入运行时**（P9 / P15）；信任边界只剩两档：官方（现状可信）与扩展（用户显式放置，缺省停用）；`runtime` 枚举与 `permissions` 词表在此扩 |
| 3 UI 沙箱 | `manifest.ui.panels[]` 自带 `location`；设置分区挂载点已由区块 1 的「扩展插件」分区铺好；`location` 枚举与 `permissions` 词表在此扩 |
| 4 分发与生命周期 | 分发形态收敛为「目录即安装」（区块 1 已定发现约定）；生命周期只剩发现 / 启停 / 卸载 / 目录升级（替换内容）；`dataPath` 清理、`plugins/data` 残留、存量 cache 插件的最终清理都在这里 |

## 术语（实现时同步改 CONTEXT.md）

- 删除：**Plugin Store（插件商店）** 相关全部条目、**Official Marketplace（官方市场）**、
  **CDN Plugin（CDN 插件）**、市场源管理相关词汇。
- 保留：**Builtin Plugin（内置插件）**（改述为「官方插件」）、**Restorable Builtin**、
  **Orphaned Installed Plugin**、**Plugin Manifest**、**Store Listing**（改述为 listing 元数据）、
  **Plugin Lifecycle**（去掉发现 / 安装阶段，改为「发现（目录放置）→ 启停 → 使用 → 卸载」）。
- 新增：**Extension Plugin（扩展插件）**：经扩展目录发现的、可携带 `tools` / `ui` 声明段的功能扩展
  插件；独立于官方插件与历史市场安装。_Avoid_：第三方插件、自定义插件。
- 新增：**Extension Declaration（扩展声明）**：清单 `tools` / `ui` 两段的统称。
  _Avoid_：扩展代码、运行时插件。

## 已确认的决定（2026-12-02，确认项全部收敛）

用户拍板：

1. **存量已装插件在「官方插件」页保持现状展示**，不单列「历史安装」分组（P20 定稿）。
2. **个人市场残留配置彻底忽略**（P17 改定）：存量个人市场插件不再发现，后果已知悉并接受。
3. **`plugin-sync` / `RemotePluginSyncDialog` 保留**，定向改造为扩展插件的远程同步（目标形态在
   区块 4 的 spec 定义；区块 1 只解除与市场安装状态的耦合）。
4. **「扩展插件」分区 UI 采最小完整形态**：列表（名称、版本、声明组件）+ 启停 + 卸载，不再砍。
5. **工作区侧边栏「插件」入口直达「扩展插件」分区**（第 5 版实测拍板）：点击侧边栏「插件」打开设置
   并落到「扩展插件」，不落到「官方插件」。

由实现侧替用户决定（写明理由；如不同意可推翻）：

6. **推荐提示词**：原问题（是否有指向已下线内容的条目）已自查清楚——指向本地 seed 官方插件的
   条目全部保留；`lark-cli` 等仅 CDN 上架、无 seed 的条目删除或去掉链接只留文案（商店下线后
   这些插件不再可获得）。
7. **扩展插件安装体验**：区块 1 只做「目录放置即发现」；「选择文件夹导入 / 导入 zip」按钮与
   workspace 级扩展目录放区块 4（牵涉 zip 来源代码与作用域设计，不该阻塞区块 1）。
8. **信任模型**：区块 1 不做权限确认——「用户把目录放进 extensions/」这个动作本身就是意图声明；
   区块 2 实现进程内工具时若发现需要更强的边界（如启用时展示 `permissions` 并逐插件确认），
   在区块 2 的 spec 里作为增强提出。
9. **官方插件清单里的声明段**：维持 P9（统一解析、不接运行时）。理由：官方清单由我们自己维护，
   不会出现误导性声明；且这是官方插件未来迁到声明段的通路。若将来详情页出现混淆再收窄。
   （2026-12-09 通路部分启用：web-browser 随包内置走该通路挂载 UI 面板，见 P9 附注；
   工具/skill 等其余声明段的运行时接入仍走硬编码，通路对它们保持关闭。）
10. **遗留技术项不再征询，按本 spec 现状执行**：清单段校验用 Zod（adapters 既有依赖，见
   「接口」一节）；工具 `description` / 面板 `title` 必填非空（详情页不伪造描述，区块 2 的模型
   也靠它决定何时调用）；`location` 是面板挂载位置的枚举（`side-pane` / `settings-section`，
   取值待区块 3 按实际挂载点确认）；「deepseek harness」不再跟踪，设计基准即本 spec 的
   VS Code 式扩展模型。
