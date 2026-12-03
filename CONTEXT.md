# ZCode 插件体系

插件设置页（官方插件 / 扩展插件）与插件运行时的领域词汇表。本文件统一定义插件相关术语，供页面、服务和文档使用。

## Language

### 插件来源

**Official Plugin（官方插件）**:
随应用包一起分发、启动时播种进本地官方目录（`cache/zcode-plugins-official/`，bundled seed）的插件。能力接入按 ID 硬编码进宿主（`plugin-runtime-features.ts` 等）；内容随应用版本走，应用升级 = 官方插件升级。管理入口：设置「官方插件」分区。
_Avoid_: bundled plugin（口语可用，文档统一"官方"）、内置市场

**Extension Plugin（扩展插件）**:
经扩展目录发现的、可携带 `tools` / `ui` 声明段的功能扩展插件。不进市场、不播种、不参与 suppressedBuiltins / restorableBuiltins；id 固定为 `<name>@extension`，缺省停用，「目录放置即安装」。独立于官方插件与历史市场安装。
_Avoid_: 第三方插件、自定义插件

**Legacy Installed Plugin（存量已装插件）**:
市场订阅下线前从市场安装、仍在 `installed_plugins.json` 里保留官方市场记录的插件。官方市场记录继续被发现与展示（可在官方插件分区启停 / 卸载）；个人市场记录被彻底忽略（磁盘 cache 原样保留，不再发现）。
_Avoid_: 孤立插件、孤儿插件

**Plugin Manifest（插件清单）**:
插件包内 `plugin.json` 的功能性定义（commands/agents/skills/hooks/mcpServers/userConfig/tools/ui…）。描述"插件是什么、做什么"，是名称与描述的权威清单。
_Avoid_: marketplace.json（那是目录，不是清单）

### 扩展声明

**Extension Declaration（扩展声明）**:
清单 `tools` / `ui` 两段的统称。`tools` 声明进程内动作扩展（区块 2 接运行时），`ui` 声明界面面板（区块 3 接运行时）；区块内只有声明语义（读取、校验、枚举），不产生运行时效果。
_Avoid_: 扩展代码、运行时插件

**Extension Tool（扩展工具）**:
扩展插件经 `tools` 声明段提供的进程内模型工具：`node-esm` 入口在 CLI 进程内 `import()` 加载，模型可见名 `ext__<插件名>__<工具名>`，逐调用必经权限确认（`needsApproval` 恒 true）。只有 `source === "extension"` 且启用的插件接运行时；官方 / 存量插件的声明段只展示不执行。`permissions` 词表（fs-read / fs-write / net / process / env-read）是声明性风险标注，不是沙箱。
_Avoid_: 插件工具（与 MCP 插件工具混淆）、沙箱工具（进程内无沙箱）

**Plugin Component（插件组件）**:
从清单枚举出的能力条目，分组顺序 agent / command / skill / hook / ui / mcp / tool。枚举与启用态无关；`tool` / `ui` 只来自扩展声明段。
_Avoid_: 把商店 listing 元数据称作组件

### 展示元数据

**Store Listing（listing 元数据）**:
目录条目携带的展示性元数据：显示名、icon、分类、开发者、链接。仅用于展示（名称 / 图标 join），不影响插件功能与安装行为；来源只剩官方 bundled seed 目录。
_Avoid_: 插件元数据（含糊，可能指 manifest）

### 生命周期

**Plugin Lifecycle（插件生命周期）**:
发现（目录放置 / seed 播种）→ 启停 → 使用 → 卸载（扩展删目录；官方写抑制标记；存量删安装记录）。安装与更新订阅已随市场下线，不存在"安装成功"阶段。
_Avoid_: 安装、检查更新、升级

**Restorable Builtin（可恢复官方插件）**:
被用户卸载并进入持久化抑制状态（`suppressedBuiltins`）的官方插件。应用重启不得自动重新播种；它出现在「官方插件」分区的恢复列表，通过"恢复"入口执行干净恢复。
_Avoid_: 未安装插件、临时禁用的官方插件
