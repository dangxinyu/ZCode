# 会话视图底部 dock（对齐官方 4.0 接线）

## 背景与问题

官方 4.0 的会话视图在 composer 上方 / 转录末尾渲染状态胶囊（`ConversationStatusPanel` 经
`ComposerStatusRow`），并把已接纳输入队列作为 composer 的 `queueContent` 紧邻输入框。
本仓库此前把 `ConversationStatusPanel` 以浮层形式钉在转录区右上角，composer 上方区域为空，
队列面板渲染在 bottom dock 外层，且缺少 runtime 意外退出横幅。本次按官方接线补齐，不新增
官方没有的功能。

## 产品规则

1. **statusCapsules 进底部 dock**：`SessionPane` 组装 `statusCapsules = <ConversationStatusPanel …/>`
   （非草稿态），经两条官方同款路径渲染，且只渲染一次：
   - 可输入态：作为 `ConversationComposer` 的 `statusContent`，由 composer 内部
     `ComposerStatusRow` 渲染在错误横幅之后、输入 surface 之前；额度横幅接管错误位
     （`showQuotaBanner`）时置 null。
   - 只读态（subagent 观察视图等）：bottom dock 直接渲染
     `<ComposerStatusRow key={sessionId}>{statusCapsules}</ComposerStatusRow>`。
2. **面板容器适配**：面板不再浮在转录区上方。dock 内以正常流渲染（`layoutMode="none"` +
   `static` 容器覆盖），默认收起为摘要胶囊（variant override 缺省回退 `mini`）；用户显式展开
   （点击摘要 / composer 后台任务入口）时分区在 dock 内展开。转录区不再为浮层面板预留
   横向偏移（`summaryPanelLayout` 恒为 none）。
3. **queueContent 按官方传法**：`queueNode` 由同一份可见队列
   （`pendingGuideProjection?.visibleQueue ?? snapshot.queue`）驱动，仅当
   `sessionId && visibleQueue.items.length > 0` 时组装。composer 收
   `queueContent={blockingInteractionId ? null : queueNode}`；存在阻塞交互时队列改在
   dock 内 `<div className="pb-7">` 独立渲染（抵消队列衔接输入框的负下边距），
   已接纳输入仍可管理。
4. **runtime 意外退出横幅**：主泳道 runtime 进程非预期退出（terminationKind=unexpected）
   且退出码已知后，process manager 发布 `ZCodeAgentRuntimeExitedEvent`；
   `useAgentRuntimeExitNotice` 按 workspaceKey（identity 优先）过滤订阅，
   `AgentRuntimeExitBanner` 在额度横幅之后、待恢复命令横幅之前展示原因，可关闭。
   只展示，不改写会话状态；回合 / 子代理收口仍以重连后的 CLI 投影为准。
   退出码 0xE0000008（Windows 系统可提交内存耗尽）给出内存不足文案，其余为通用文案。
5. bottom dock 内容顺序（可输入态）：额度横幅 → runtime 退出横幅 → 待恢复命令横幅 →
   workspace hook 待审核横幅（本仓库既有）→ 阻塞交互卡片 → 阻塞态队列 → composer
   （内含 statusContent / queueContent）→ 草稿推荐。

## 状态所有者与接口

| 状态 / 接口                                            | 所有者                                                   | 说明                                                                                                            |
| ------------------------------------------------------ | -------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `statusCapsules` / `queueNode` / `showQuotaBanner`     | `SessionPane`（组装，不持有业务状态）                    | 数据来自 snapshot / subagents 投影与既有 quotaBanner hook；props 以本仓库数据源实际能提供的为准。               |
| `ComposerStatusRow`                                    | `src/v4/ComposerStatusRow.tsx`（自官方搬移）             | 居中胶囊行容器 + 折叠测量；共享展开身份 context 由 `StatusCapsule.tsx` 提供；经 `ConversationStatusPanel.tsx` re-export 保持官方导入路径。 |
| `StatusCapsuleContext` / `StatusCapsule`               | `src/v4/StatusCapsule.tsx`（自官方搬移）                 | 胶囊只共享展开身份（同一行一次只开一个 popover），不复制会话状态。                                              |
| `statusContent` / `queueContent`                       | `ConversationComposer` props（ReactNode，被动渲染）      | composer 不解析内容，仅在错误横幅未展示时渲染状态行，队列紧邻输入 surface。                                     |
| `ZCodeAgentRuntimeExitedEvent` / `onRuntimeExited`     | `zcodeAgentProcessManager`（唯一发布方）                 | 仅主泳道（无 lane）unexpected 退出发布；晚于同进程 unavailable。                                                |
| `onAgentRuntimeExited`                                 | `IZCodeAgentService`（可选方法，直通 process manager）   | 与 `onAgentRuntimeLifecycle` 同款直通；远端 / 无该事件的服务面不显示横幅。                                      |
| `useAgentRuntimeExitNotice` / `AgentRuntimeExitBanner` | `src/v4/AgentRuntimeExitBanner.tsx`（自官方搬移）        | hook 持有本地 exit 展示态，dismiss 仅清展示；不写会话投影。                                                     |
| `classifyAgentProcessExitCause`                        | `@zcode/shared/agent-crash-diagnostic`（自官方搬移子集） | 纯函数；只认 Windows 0xE0000008，不按信号推断内存不足。                                                         |

## 事件顺序

```
runtime 进程意外退出
  └─ child "exit"（stderr 收齐、退出码可用）
       → runtimeLifecycleEmitter: unavailable（既有）
       → terminationKind === "unexpected" && 主泳道
           → runtimeExitedEmitter: ZCodeAgentRuntimeExitedEvent
           → zcodeAgentService.onAgentRuntimeExited 直通
           → useAgentRuntimeExitNotice（workspaceKey 匹配）→ AgentRuntimeExitBanner
           → 用户 dismiss / 切换 workspace → 仅清展示态
重连后的 CLI 投影 → 回合 / 子代理终态（既有链路，横幅不参与）
```

## 与官方的已知差异（数据源 / 设计边界，不硬造）

- 官方 `ConversationStatusPanel` 是胶囊 + popover 详情；本仓库沿用既有摘要 / 分区面板模型，
  dock 内默认 mini、显式展开为内联分区（占 dock 高度）。计划进度与子智能体两枚官方同款
  胶囊已按下方「状态胶囊移植」接入 dock；goal / git 胶囊与官方 activity 头像组不在范围。
- 官方 props 中本仓库数据源没有的不传：`gitCwd`、`endedSubagents`（snapshot 只有
  `endedTotal`）、`completedActivityCount`、`activitySummaryDismissed`、`timersPaused`、
  `pendingSubagentStops`、`onStopSubagent`、`onOpenWorkflowRunDirectory` 的远控紧凑态门禁
  （本仓库无 compactForRemoteControl 对应门禁时按既有回调直传）。
- 只读 dock 的 `readOnlyReason` 提示：本仓库 SessionPane 无该数据源，不渲染。
- composer 状态行的 `initialization?.status !== "failed"` 门禁：本仓库 composer 无
  initialization 投影，仅按错误横幅条件门禁。
- runtime 退出原因分类只搬 `classifyAgentProcessExitCause` 子集；官方完整 crash 诊断 /
  脱敏上报不在本次范围。

## 验收场景

1. 有活动（git / goal / plan / 后台任务 / 子代理 / workflow）的会话：composer 上方出现
   状态摘要胶囊；无活动时该行隐藏（empty:hidden），不占高度。
2. 额度横幅接管错误位时状态行隐藏；错误横幅展示时状态行同样隐藏。
3. 队列有已接纳输入：队列紧邻输入框上方；出现阻塞交互（权限 / 问答）时 composer 隐藏，
   队列仍在 dock 内可管理（pb-7 外层）。
4. 只读 subagent 观察视图：无 composer，dock 仍渲染状态行。
5. runtime 意外退出：横幅出现在额度横幅之后，文案区分内存不足 / 通用；dismiss 后消失；
   切换 workspace 不串台；正常回收 / 换代 / 关闭不触发。
6. `pnpm typecheck` / `pnpm lint` 通过（基线 81 warnings 0 errors）。

## 子智能体 liveness 销账（2026-11-27，CLI 根因修复）

- 现象：状态面板「已运行 N 千分钟」假运行态——子智能体早已结束但仍挂 running。
- 根因：`runningStatus`（bootstrap subagent-session-query.ts）对 runInBackground 子智能体，在父 runtime 空闲释放（background/childProjection 皆缺）且 child 末条 assistant 带 tool round（childOutcome 无终态）时兜底返回 running，永久 stale。
- 修复：以 child session 自身持久化终态 `time.completed` 为判据——runningStatus 见 completed 即返回 undefined（ended）；endedStatus 见 completed 返回 success（而非 lost）。
- 真相源在 CLI projection，UI 不做二次销账（子智能体 child 不进 tasks-index，UI 侧无可靠真相源）。

## 后台进程 liveness 销账（2026-11-27）

- 现象：打包等后台 bash 早已结束，状态面板「进程」仍挂「后台进行中」。
- 根因：runtime 释放丢 `BackgroundTaskCompleted` 事件；registry 纯内存，hydrate 重建的 backgroundWorks 停 running。
- 修复：`backgroundWorkSummarySchema` 增 `pid`；`onBackgroundTaskLifecycle` 从 Started/Completed payload 保留 pid（hydrate 重放旧事件亦能补齐）；`getSnapshot()` 读取时 `reconcileStaleBackgroundWorks()`：running bash 且 pid 进程已不存在（`process.kill(pid,0)` ESRCH）⇒ cancelled + endedAt。
- 与子智能体销账（child session time.completed）同范式：读取侧按持久化/OS 事实销账，不依赖易丢的结束事件。

## 状态胶囊移植（官方 4.0 StatusCapsule → 底部状态行）

### 产品规则

1. **组件移植**：新增 `src/v4/StatusCapsule.tsx`，自官方 `v4/ConversationStatusPanel.tsx` 搬移
   `StatusCapsule` / `StatusCapsuleTitle` / `StatusCapsuleContext`（含 Popover 展开机制），
   保持官方 DOM 属性（`data-status-capsule` / `data-capsule-label` /
   `data-status-capsule-secondary` / `data-status-capsule-content`）与样式类
   （`rounded-full`、`border-input-border`、`bg-input`、`shadow-(--shadow-composer-soft)`、
   计数 `tabular-nums`）。`ComposerStatusRow` 改为从该文件导入共享 context（删除私有副本）；
   窄宽度折叠测量逻辑仍留在 `ComposerStatusRow`（官方同款）。
2. **渲染位置与门禁**：胶囊组装在 `ConversationStatusPanel` 内。仅当渲染于
   `ComposerStatusRow` 内（`StatusCapsuleContext` 存在，即 dock 两条路径）且 variant=mini、
   且存在计划 / 子智能体 / 知识库用量（usage.total>0）任一数据时，用胶囊替代原 mini 摘要；
   否则保留既有 mini 摘要（goal / git / bash-only 会话行为不变）。variant=panel 仍渲染既有
   完整分区面板，不删功能。
3. **胶囊① 计划进度（id="todo"）**：数据源 `snapshot.plan` →
   `buildConversationStatusPanelModel` 的 `completedCount` / `totalCount`（不新造数据链）。
   文案按官方语义：任一项 inProgress ⇒ `chat.capsule.todo.running`（处理中）；全部完成 ⇒
   `todo.completed`（已完成）；否则 `todo.pending`（待处理）。计数为 `已完成/总数`。
   图标 `ListChecksIcon`，全部完成时换绿色 `CheckCircle2Icon`（官方同款）。
4. **胶囊② 子智能体（id="activity"）**：数据源 SessionPane 既有 `subagents.running`
   （reconciled）→ `model.runningSubagentWorks`，与 `subagents.endedTotal`（经与面板相同的
   `canRenderEndedAgents` 门禁：count>0 且有 parentSessionId 与目录回调）。
   running>0 ⇒ `chat.capsule.activity.running` + 运行数；否则 ended>0 ⇒
   `chat.capsule.activity.completed` + 结束数；两者皆 0 不渲染。图标运行态 `BotIcon`，
   完成态绿色 `CheckCircle2Icon`。
5. **展开行为**：点击胶囊打开官方同款 Popover（共享 context 保证同一行一次只开一个），
   内容复用既有 `PlanStatusSection` / `SubagentStatusSection`（含已结束目录行与停止/打开
   会话操作）。popover 底部提供「展开状态」入口（`chat.summaryPanel.showPanel`）：关闭
   popover 并 `onVariantChange("panel")` 进入既有完整面板，git / goal / 终端 / workflow
   分区仍可达。popover 内导航回调先关闭胶囊再执行（官方 closeOnNavigate 语义）。
6. **纯逻辑与测试**：胶囊文案 / 计数推导抽为 `src/v4/conversationStatusCapsuleModel.ts`
   纯函数，`test/conversationStatusCapsuleModel.test.ts` 覆盖（`pnpm exec tsx --test`）。
7. **i18n**：自官方 zh-CN / en-US 抄 `chat.capsule.todo.*`、`chat.capsule.activity.*`、
   `chat.capsule.activityLabel`。`styles.css` 补 `--shadow-composer-soft`
   （:root 透明、`.theme-zai-light` 软阴影，与官方一致）。

### 与官方差异（本次范围）

- 官方 activity 胶囊聚合 bash / workflow / subagent 三类活动且图标为头像组
  （WorkflowAgentFace / MonitorActivityIcon）；本次按任务范围只聚合子智能体，图标用 lucide
  （BotIcon / 绿色 CheckCircle2Icon），`data-background-*-count` 只保留 subagent 与 total。
- 官方已完成计数只数 success 终态；本仓库 snapshot 只有 `endedTotal`（全部终态），
  完成计数含失败 / 取消，与面板已结束目录同源（不新造明细数据链）。
- goal / git 胶囊、官方 `chat.capsule.files` / `goal.*` 键不在本次范围。

### 验收场景

1. 计划有 inProgress：dock 显示「处理中 已完成数/总数」；全部完成：「已完成 y/y」+ 绿色勾。
2. 子智能体运行中：显示「活跃中 n」；结束且目录门禁满足：显示「已完成 n」；皆 0 不渲染。
3. 点击胶囊弹出对应既有分区详情；同一行两枚胶囊互斥展开；「展开状态」进入完整面板，
   最小化后回到胶囊。
4. 无计划 / 子智能体的会话（仅 goal / git / bash）：保留原 mini 摘要与展开行为。
5. `pnpm typecheck` / `pnpm lint` 通过（基线 81 warnings 0 errors）。

## 知识库状态胶囊（id="knowledge"，用户需求 2026-11-27「搜索到并实际上用得到的知识库也可以有这样一个胶囊」）

### 产品规则

1. **渲染门禁**：本会话（父 + 子会话集合）知识库 usage.total>0 时渲染第三枚
   `StatusCapsule`（id="knowledge"），与 todo / activity 同款范式（共享展开身份 context、
   官方 DOM 属性与样式类）。usage.total=0 不渲染；无计划 / 子智能体但有用量时，
   知识库胶囊单独开门（dockCapsuleMode 门禁含用量）。
2. **数据源**：`useFeatureKnowledgeUsage(sessionIds)`（`src/hooks/useFeatureKnowledgeUsage.ts`）
   经 app 级 base services `featureKnowledgeService.listUsage` 查询 host `feature_kb_usage`
   （知识库是本地 host 全局库，与 `useFeatureKnowledge` 同范式，不经远端 accessor）。
   sessionIds = `[parentSessionId, ...subagentSessionIds]`；`subagentSessionIds` 为
   SessionPane 传入的 `snapshot.subagents.childSessionIds`（含已结束子会话——子智能体
   结束后其用量仍计入父会话聚合，不随 running 投影清空而丢失）。刷新：挂载 / ids 变化
   即查 + 5s 轮询 + `onDynamicFeatureKnowledgeChanged` 订阅触发（best-effort；usage 写入
   本身不发广播，轮询是主刷新路径）。hook 仅在 dock 胶囊形态（context 存在）启用，
   panel / 浮层形态不轮询。
3. **胶囊外观**：icon `BookOpenIcon`（lucide）；label `chat.capsule.knowledge.label`
   （知识库）；secondary = 去重功能点数（按 featureId 去重，无 id 按 featureName），
   无任何 feature 信息（旧记录 / 仅 search）时退回 total。窄宽度折叠名单
   （ComposerStatusRow）加入 "knowledge"。
4. **展开明细（Popover）**：点击打开官方同款 Popover（同一行一次只开一个），内容：
   - 「用量明细」标题（`chat.capsule.knowledge.detail`）+ 按 tool 计数行
     （搜索 / 读取 / 提案 / 召回，仅计数>0 的行；`chat.capsule.knowledge.tool.*`）。
   - 用过的功能点列表：featureName + 次数（`chat.capsule.knowledge.featureCount`）+
     最近使用时间（本地化短时间）；按最近使用倒序。无 feature 明细时显示
     `chat.capsule.knowledge.noFeatures` 空态。
   - **不提供** `CapsulePanelExpandRow`：完整分区面板没有知识库分区，展开入口会指向
     不含该内容的面板（点了没反应的入口比没有入口更糟），省略。
5. **纯逻辑与测试**：用量聚合（total / byTool / features 去重分组 / lastUsedAt /
   secondary 退回）抽为 `conversationStatusCapsuleModel.ts` 的
   `buildKnowledgeCapsuleSummary` 纯函数，`test/conversationStatusCapsuleModel.test.ts` 覆盖。
6. **组件落点**：胶囊 + popover 内容在 `src/v4/KnowledgeStatusCapsule.tsx`（面板文件已
   超长，不再往里堆）；`ConversationStatusPanel` 只调用 hook 并按门禁渲染该组件。
7. **i18n**：zh-CN / en-US 增 `chat.capsule.knowledge.label / detail / tool.search /
   tool.read / tool.propose / tool.recall / featureCount / noFeatures / empty`。

### 验收场景

1. 会话内 agent 调 SearchFeatures / ReadFeatureDoc / ProposeFeatureUpdate（含内联子智能体）
   后，dock 出现「知识库 n」胶囊；子智能体结束后计数不丢。
2. 点击胶囊弹出用量明细：按工具计数 + 功能点列表（名称 / 次数 / 最近时间）；
   与 todo / activity 胶囊互斥展开。
3. 仅 search 无 feature 信息：secondary 退回总次数，明细功能点区显示空态文案。
4. 未调用知识库的会话不渲染该胶囊；host 无知识库服务（旧 host / 测试 double）时
   available=false，不渲染、不报错。
5. `pnpm typecheck` / `pnpm lint` 通过（基线 81 warnings 0 errors）。
