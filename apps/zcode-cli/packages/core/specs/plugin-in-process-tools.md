# 代码扩展插件 · 区块 2：进程内工具（`tools` 声明段接入会话运行时）

> 所属链路：区块 1（清单声明段 / 扩展插件独立通道，spec `apps/zcode-cli/packages/adapters/specs/plugin-manifest-extensions.md`）
> → **区块 2（本 spec）**：扩展插件的 `tools` 声明段接入运行时，成为会话里真实可调用的模型工具
> → 区块 3：`ui` 声明段接 UI 沙箱与消息桥 → 区块 4：分发与生命周期。
> 术语按仓库根 `CONTEXT.md`（本区块新增「Extension Tool」条目）。
>
> **修订记录**
> - 第 1 版（2026-12-03，当前）：初版。定义 runtime 加载方式、permissions 词表、命名与冲突裁决、
>   超时与取消、启停事件顺序、信任边界与异常边界。

## 背景与问题

区块 1 之后，`manifest.tools` 已是严格类型（`PluginToolsDeclaration`），组件枚举能在详情里展示，
但没有任何运行时效果。本区块回答六个问题：

1. `runtime: "node-esm"` 的 entry 以什么机制加载、生命周期是什么；
2. `permissions` 词表是什么，词表外声明怎么处理；
3. 工具注册的唯一所有者与启用 / 停用 / 卸载的事件顺序；
4. `timeoutMs` 缺省值、上限与取消传播；
5. 启用时是否需要单独的权限确认（区块 1 决策 8 留的增强点）；
6. 信任边界如何落地（只有扩展插件接运行时）。

## 产品规则

### A. 信任边界与加载方式

E2-1. **只有扩展插件接入运行时**：`source === "extension"` 且 `enabled` 的插件，其 `manifest.tools`
    才会被加载执行。官方 / inline / cache 来源的声明段继续**只展示不执行**（区块 1 P9 / P15 的落地）。
    边界在 loader（adapters）单点裁决；core 注册层对 `pluginId` 不以 `@extension` 结尾的描述符
    防御性拒载（纵深防御，不构成第二裁决点）。
E2-2. **`runtime: "node-esm"` = CLI 进程内 ESM 模块**：entry 经 `import(pathToFileURL(<root>/<entry>))`
    加载，工具与宿主同进程执行。入口文件必须是 Node 可直接 `import()` 的 ESM——`.mjs`，或带
    `{"type":"module"}` 的包目录下的 `.js`。Node 按 URL 缓存模块：同进程内重复构建 App 不会重读
    已改动的文件（目录升级语义留给区块 4）。
E2-3. **加载时机 = App（会话运行时）构建时一次性加载**：bootstrap 在 `resolveStartupPlugins` 之后
    `await` 加载全部合格插件的工具模块，构造成 `ExtensionToolPort` 注入会话运行时 deps；模块加载
    失败（文件缺失 / 语法错误 / import 抛错）只丢该插件 + warning 诊断，不影响其它插件与 App 启动。
    **会话内不热加载**：启停 / 卸载的注册表效应在下一次 App 构建生效（与 skills / commands / MCP
    插件组件的既有语义一致，见 E2-8）。
E2-4. **模块导出契约**：模块默认导出无关，必须具名导出 `tools`：

    ```js
    export const tools = {
      greet: {
        async execute(input, context) {
          // input: 模型传来的任意 JSON；context: { signal, workingDirectory, workspaceRoot }
          return { message: `hello ${String(input?.name ?? "world")}` };
        },
      },
    };
    ```

    manifest 是权威清单（区块 1 P3）：模块里存在但清单未声明的条目**忽略 + warning**；清单声明但
    模块缺失（无该键、非对象、`execute` 不可调用）的条目**丢弃 + warning**，其余条目照常（条目隔离）。
E2-5. **权限是声明性风险标注，不是沙箱**：进程内模块拥有 Node 全部能力，宿主**不拦截**任何
    系统调用；`permissions` 只驱动注册表元数据（readOnly / riskLevel / sideEffectScope）与权限确认
    文案。逐调用的硬门是「`needsApproval` 恒 true」走标准权限确认流程（E2-7），不是权限词表本身。
    把这条写进 spec 是为了防止后来者误把词表当成安全边界。

### B. permissions 词表与元数据映射

E2-6. **词表（五项，kebab-case）**：

| 权限 | 含义 | readOnly | riskLevel | sideEffectScope |
| --- | --- | --- | --- | --- |
| `fs-read` | 读取文件系统 | 是（纯读组） | low | workspace |
| `env-read` | 读取环境变量 | 是（纯读组） | low | system |
| `fs-write` | 写 / 删文件系统 | 否 | medium | workspace |
| `net` | 发起网络请求 | 否 | medium | network |
| `process` | 启动子进程 / 执行命令 | 否 | high | system |

    多权限取各维最严者（risk / scope 取最大档；readOnly = 全部属于纯读组 `{fs-read, env-read}`）。
    未声明 `permissions`（空数组或缺省）= **未知能力**，按保守默认：`readOnly=false`、
    `riskLevel="medium"`、`sideEffectScope="system"`。`destructive` 恒 false、`concurrentSafe` 恒
    false（v1 不从声明推导这两个维度）。
    **词表外权限 → 拒绝该工具加载 + warning 诊断**（条目隔离，同插件其余工具照常）；若插件全部
    工具被拒则该插件不加载模块。区块 1 的清单校验只管 kebab-case 格式，词表裁决在区块 2 运行时
    阶段——两个阶段职责不同，不合并。

### C. 注册唯一所有者、命名与冲突裁决

E2-7. **注册唯一路径**：`core/src/tool/extension-tools.ts` 的 `registerExtensionTools(registry, port)`
    是扩展工具进入 `ToolRegistryImpl` 的**唯一**入口；由会话运行时 `initializeRuntimeTooling` 在
    内建工具之后调用（与 MCP 工具经 `registerMcpTools` 同构）。UI / bootstrap 不得直接向注册表
    写扩展工具条目。
    **模型可见名称** = `ext__<pluginName>__<toolName>`（sanitize 规则同 MCP：非
    `[A-Za-z0-9_-]` 折叠为 `_`）。`ext__` 前缀是宿主保留命名空间，扩展插件声明裸名即可，无权也
    无需感知前缀。
    **冲突裁决（fail-closed，绝不覆盖）**：目标名已被注册表占用（内建工具、MCP 工具、其它扩展
    插件）→ **后到者跳过 + warning 诊断**，先注册者胜。顺序确定性：插件按发现顺序、工具按清单
    声明顺序。同插件重复注册同一名字不可能（区块 1 P7 插件内唯一）；同一插件重建（reconcile）
    覆盖**自己**此前注册的同名条目是合法更新，不算冲突。
    **工具面过滤**：与 MCP 同口径，按运行时 `toolAllowlist` / `toolDisallowlist` 过滤后才注册。
    **needsApproval 恒 true**：所有扩展工具必经权限确认（模式豁免可用常规 always-allow 规则记忆，
    不设 `alwaysAsk`）。
E2-8. **启停事件顺序（冷应用）**。与现有插件组件一致，`plugins/setEnabled` 只写配置、不触达已建
    会话；注册表效应发生在下一次 App 构建：

    ```
    用户把目录放进 extensions/        （发现层下次 resolve 生效）
      ↓ resolveZCodePlugins          发现 + 声明校验（区块 1）
      ↓ loadExtensionToolRuntime     filter(extension & enabled) → import 模块 → Port
      ↓ createApp → deps.extensionToolPort
      ↓ initializeRuntimeTooling     registerExtensionTools → 注册表可见、可调用
    用户停用 setEnabled(false)        只写 config；本会话工具仍在
      ↓ 下一次 App 构建               loader 不再产出该插件描述符
      ↓ reconcileExtensionTools      注销旧名、注册新集（幂等，可重入）
    用户卸载 uninstall                删目录 + 清 config（区块 1 语义）
      ↓ 下一次 App 构建               发现层已无此插件 → 同上 reconcile 移除
    ```

    `reconcileExtensionTools(registry, port)` 是纯函数式的重建入口：以 `port.listTools()` 为目标集，
    注销所有 `ext__` 前缀中不在目标集的名字，再注册目标集（同插件同名覆盖视为更新）。区块 2 只
    在 App 构建路径与测试中调用；**区块 4 接管热应用**时只需在启停 / 卸载协议处理点重建 Port 并
    调 reconcile，不需要改注册层。
    幂等边界：同一目标集连续 reconcile 两次，第二次零注销、重注册为同值覆盖；不产生诊断。

### D. 超时与取消

E2-9. **超时**：`timeoutMs` 缺省 **30 000 ms**（与 MCP 工具缺省一致），上限 **300 000 ms**。
    声明为正整数但超上限 → **clamp 到上限 + warning 诊断**（不拒载——超时偏好不是安全风险）；
    区块 1 已保证非正整数进不了声明段。`allowCallOverride: false`（模型不得按调用放大预算）。
    执行由 executor 的 timed 包装竞速到时即弃（`executor/timeout.ts`），模块内部可能仍在运行
    （承诺放弃式），如实标注。
E2-10. **取消**：`cancellation.supported=true`、`cleanup="bestEffort"`；executor 把会话中断的
    `abortSignal` 经 `ToolExecutionContext` 传给 handler，handler 再传进模块
    `context.signal`。模块**应当**监听 signal 提前退出，但宿主不强制——忽略 signal 的模块只能被
    放弃等待，不能被强杀（进程内模型的固有限制，E2-11 同源）。

### E. 启用时的权限确认（区块 1 决策 8 的增强点）——结论：不做

E2-11. **区块 2 不做「启用时逐插件确认 permissions」**。理由：
    ① 「把目录放进 extensions/」本身已是显式意图声明（区块 1 决策 8 的一贯逻辑）；
    ② 逐调用的 `needsApproval=true` 已经把每个工具第一次使用关进标准权限确认流程，风险暴露点
    不缺门；启用时确认只把同一信息提前展示一次，收益不抵一条新协议 + 新 UI 的成本；
    ③ 确认窗 UI 归区块 3 的设置分区界面，协议归属区块 4 的生命周期——现在做会跨区块借地。
    未来最小形态（预留，不实现）：扩展插件分区详情页展示 permissions 徽标；`plugins/setEnabled`
    增加带 `acknowledgedPermissions` 的确认变体；服务端校验 ack 与声明一致才落盘。届时只需扩
    区块 1 的协议命令，注册层零改动。

### F. 异常边界

E2-12. **工具执行崩溃不得拖垮宿主**，责任分层：
    - handler → port → 模块的同步抛错 / Promise 拒绝：`port.invoke` 是 async 函数，同步抛错归一
      为 rejection；executor（`executor/call-runner.ts`）统一 catch，落成
      `ToolExecutionResult.error`，会话继续。
    - 超时 / 取消：executor 竞速放弃（E2-9 / E2-10）。
    - **超出边界**：模块在宿主事件循环里的野回调（`setTimeout` 未捕获异常、未处理的
      `unhandledRejection`）能击穿进程——这是「进程内」形态的固有限制。v1 如实标注，不伪造
      沙箱承诺；真正的隔离（worker_threads / 子进程）属于未来形态，不在本区块。

## 状态所有者

| 状态 | 所有者 | 备注 |
| --- | --- | --- |
| `tools` 声明真相 | manifest（区块 1 校验写回） | `PluginMetadata.tools` 是其投影（本区块新增字段） |
| 已加载模块与 invoke 路由 | `ExtensionToolPort` 实现（adapters loader 构造） | bootstrap 注入 deps；Port 冻结于 App 构建 |
| 注册表条目 | `ToolRegistryImpl`（core） | 唯一写入口 `registerExtensionTools`（E2-7） |
| 启停 / 卸载配置 | 用户 config（`enabledPlugins`，区块 1 语义不变） | 注册表效应经下一次 App 构建生效 |

## 接口

### contracts（`src/plugins/extension-tools.ts`，经 plugins barrel 导出）

```ts
export const EXTENSION_TOOL_PERMISSIONS = ["fs-read","fs-write","net","process","env-read"] as const;
export type ExtensionToolPermission = (typeof EXTENSION_TOOL_PERMISSIONS)[number];
export const EXTENSION_TOOL_DEFAULT_TIMEOUT_MS = 30_000;
export const EXTENSION_TOOL_MAX_TIMEOUT_MS = 300_000;
export const EXTENSION_TOOL_NAME_PREFIX = "ext__";

export interface ExtensionToolContext {
  signal: AbortSignal;
  workingDirectory: string;
  workspaceRoot: string;
}
export interface ExtensionToolImplementation {
  execute(input: unknown, context: ExtensionToolContext): unknown | Promise<unknown>;
}
export interface ExtensionToolModule { tools: Record<string, ExtensionToolImplementation>; }

export interface ExtensionToolDescriptor {
  pluginId: string;        // `<name>@extension`
  pluginName: string;      // manifest name（未 sanitize）
  toolName: string;        // 清单声明的裸名
  description: string;
  timeoutMs: number;       // 已解析缺省 / clamp 后的值
  permissions: readonly ExtensionToolPermission[];
}
export interface ExtensionToolInvokeRequest { pluginId: string; toolName: string; input: unknown; }
export interface ExtensionToolInvokeOptions {
  signal?: AbortSignal; workingDirectory: string; workspaceRoot: string;
}
export interface ExtensionToolPort {
  /** 冻结视图：Port 构建后不变（App 构建期一次性加载，E2-3）。同步返回。 */
  listTools(): readonly ExtensionToolDescriptor[];
  invoke(request: ExtensionToolInvokeRequest, options: ExtensionToolInvokeOptions): Promise<unknown>;
}
```

诊断码（`PluginDiagnosticCode` 新增，全部 warning，均带 `pluginId`）：

| code | 触发 |
| --- | --- |
| `plugin_tools_runtime_unavailable` | entry `import()` 失败（文件缺失 / 非 ESM / 语法错误） |
| `plugin_tools_runtime_invalid` | 模块导出不满足 E2-4（缺 `tools` record / 声明工具缺 execute / 模块多出未声明条目） |
| `plugin_tools_permission_unknown` | 声明了词表外权限，该工具拒绝加载 |
| `plugin_tools_timeout_clamped` | `timeoutMs` 超上限被 clamp |
| `plugin_tools_name_conflict` | 注册名已被占用，该工具跳过（E2-7 裁决） |

### adapters（`src/plugins/extension-tool-loader.ts`，新建）

```ts
export interface ExtensionToolRuntime {
  port?: ExtensionToolPort;                 // 0 个合格工具时缺席
  descriptors: readonly ExtensionToolDescriptor[];
  diagnostics: PluginDiagnostic[];
}
export async function loadExtensionToolRuntime(input: {
  plugins: readonly PluginMetadata[];       // 过滤发生在函数内（E2-1）
  logger?: Logger;
}): Promise<ExtensionToolRuntime>;
```

### core（`src/tool/extension-tools.ts`，新建）

```ts
export interface ExtensionToolRegisterOptions {
  allowedTools?: readonly string[];
  disallowedTools?: readonly string[];
}
export interface RegisterExtensionToolsResult {
  registered: string[];                     // 注册成功的模型可见名
  skipped: Array<{ name: string; pluginId: string; reason: "conflict" | "untrusted-source" | "allowlist" }>;
}
export function registerExtensionTools(
  registry: ToolRegistry, port: ExtensionToolPort, options?: ExtensionToolRegisterOptions,
): RegisterExtensionToolsResult;

export interface ReconcileExtensionToolsResult { registered: string[]; removed: string[]; }
export function reconcileExtensionTools(
  registry: ToolRegistry, port: ExtensionToolPort, options?: ExtensionToolRegisterOptions,
): ReconcileExtensionToolsResult;
```

运行时接线：`AgentRuntimeDeps` 新增 `extensionToolPort?: ExtensionToolPort`；
`initializeRuntimeTooling` 在 `registerRuntimeBuiltInTools` 之后、有 Port 时调用
`registerExtensionTools(runtime.registry, deps.extensionToolPort, { allowedTools: runtime.config.toolAllowlist, disallowedTools: runtime.config.toolDisallowlist })`。

### bootstrap

`create-app.ts`：`resolveStartupPlugins` 之后 `await loadExtensionToolRuntime(...)`，诊断并入
`pluginOutcome.diagnostics`，`extensionToolPort` 注入**根会话运行时** deps。子代理运行时 v1 不注入
（扩展工具只在主会话可见；后续如需下放，只改 deps 装配点）。

## 事件顺序（调用路径）

```
模型发起 tool_use(ext__demo__greet)
  → executor：权限确认（needsApproval=true，fail-closed deny 优先）
  → executor：timed 包装（defaultMs=resolved；abort → ToolCancelled）
  → handler → port.invoke → module.tools.greet.execute(input, context)
      ├─ resolve    → 输出经 resultBudget（inline 100KB / model 50KB，truncate）
      └─ throw/reject → executor catch → ToolExecutionResult.error（会话继续）
```

## 验收场景

1. 合格扩展插件（声明 2 个工具）→ 两描述符产出，缺省超时 30s，模型可见名
   `ext__<plugin>__<tool>`，注册后 `registry.has` 为真，handler 真实调用返回模块结果。
2. `permissions: ["fs-read"]` → readOnly=true、risk=low、scope=workspace；
   `["net","process"]` → risk=high、scope=system、readOnly=false。
3. 词表外权限（如 `fs-rw`）→ 该工具 `plugin_tools_permission_unknown` 拒载，同插件其余工具照常；
   全部被拒 → 不 import 模块（entry 文件缺失也不产生 `runtime_unavailable`）。
4. `timeoutMs: 600000` → clamp 到 300000 + `plugin_tools_timeout_clamped`；
   `timeoutMs` 缺省 → 30000，无诊断。
5. entry 文件缺失 / 非 ESM 语法 → 整插件 `plugin_tools_runtime_unavailable`，其它插件不受影响。
6. 模块缺声明工具的 execute / 多出未声明条目 → 对应条目 `plugin_tools_runtime_invalid`，其余照常。
7. 信任边界：官方插件清单带相同合法 tools 段且启用 → 无描述符、无模块加载；停用的扩展插件同样
   不产出描述符。
8. 命名冲突：两个插件产出同名注册名（sanitize 折叠）→ 先注册者可用，后者
   `plugin_tools_name_conflict` 跳过；与既有非扩展工具同名同样跳过，注册表原条目不变。
9. 启停闭环（E2E）：extensions 放插件 → 启用 → 新构建 App 后注册表可见并可调用 → 停用 →
   新构建 reconcile 后注册表无此工具（其它扩展插件工具保留）→ 卸载（删目录）→ reconcile 后
   彻底消失。同会话内停用不改变注册表（冷应用，E2-8）。
10. 取消：模块监听 `context.signal`，abort 后尽快返回；不监听的模块由 executor 竞速放弃。
11. 回归：`pnpm typecheck`、`pnpm lint`、`pnpm architecture:check --changed` 如实通过；区块 1 全部
    单测继续全绿；`pnpm knip` 无新增孤儿导出。

## 给区块 3 / 4 预留的落点

| 区块 | 在本 spec 之上接哪里 |
| --- | --- |
| 3 UI 沙箱 | `ui.panels` 的运行时接入走独立通道；设置分区展示可直接消费 `PluginMetadata.ui` 与本区块的诊断码风格；权限词表为 UI 另定义（区块 1 已留） |
| 4 生命周期 | 热应用 = 在启停 / 卸载协议处理点重建 `ExtensionToolPort` 并调 `reconcileExtensionTools`；目录升级（同目录换内容）需解决 Node 模块 URL 缓存（cache-busting 或子进程）；`dataPath` 清理、子代理是否下放扩展工具也在这里定 |

## 术语（实现时同步改 CONTEXT.md）

- 新增：**Extension Tool（扩展工具）**：扩展插件经 `tools` 声明段提供的进程内模型工具，模型可见名
  `ext__<插件名>__<工具名>`，逐调用必经权限确认。_Avoid_：插件工具（与 MCP 插件工具混淆）、
  沙箱工具（进程内无沙箱）。

## 可推翻的默认决策（实现侧替用户定，不同意可改）

| # | 决策 | 理由 | 改动代价 |
| --- | --- | --- | --- |
| 1 | 超时缺省 30s / 上限 300s / 超限 clamp 不拒载 | 与 MCP 缺省一致；clamp 比拒载友好 | 常量在 contracts |
| 2 | 未声明 permissions = 未知能力，按 system/medium 保守档 | 宁可吓勿漏；声明空 ≠ 安全 | 映射表一处 |
| 3 | `needsApproval` 恒 true（无 per-tool 豁免通道） | 逐调用是唯一硬门（E2-5/7） | entry 构造一处 |
| 4 | 模型可见名 `ext__<plugin>__<tool>`、冲突先到者胜 | 与 MCP 命名同构；绝不覆盖 | core 一处 |
| 5 | 启停冷应用，不热加载 | 与 skills/commands/MCP 语义一致；热应用留区块 4 | 无需改 |
| 6 | 子代理不注入扩展工具（主会话 only） | 收窄首个暴露面 | deps 装配点 |
| 7 | 不做启用时权限确认窗 | E2-11 | 未来最小形态已预留 |
| 8 | 模块加载每进程一次，不 cache-bust | App 一进程一构建；升级语义归区块 4 | loader 一处 |
