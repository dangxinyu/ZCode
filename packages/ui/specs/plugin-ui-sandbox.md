# 代码扩展插件 · 区块 3：UI 沙箱、挂载点治理与面板消息桥（`ui` 声明段接入宿主界面）

> 所属链路：区块 1（清单声明段，spec `apps/zcode-cli/packages/adapters/specs/plugin-manifest-extensions.md`）
> → 区块 2（进程内工具，spec `apps/zcode-cli/packages/core/specs/plugin-in-process-tools.md`）
> → **区块 3（本 spec）**：扩展插件的 `ui.panels` 以沙箱面板挂进宿主界面，经消息桥获得受控能力
> → 区块 4：分发与生命周期（启停热应用、远程面板同步、dataPath 清理）。
> 术语按仓库根 `CONTEXT.md`（本区块新增 Extension Panel / Mount Point / Panel Bridge）。
>
> **修订记录**
>
> - 第 1 版（2026-12-03）：初版。定义沙箱形态（桌面 / Web 分端）、挂载点治理模型与
>   v1 槽位取舍、消息桥协议与能力面、UI 权限词表、加载超时与失败隔离、验收场景。
> - 第 2 版（2026-12-03，实现后同步）：新增 **`header-action` 槽位**（用户圈选的头部
>   小图标入口位）并落地 `sidebar-item`。图标入口槽位新增清单字段 `icon`（宿主内置
>   图标词表 `EXTENSION_PANEL_ICONS` 声明式选择，词表外回退 puzzle 不拒载）；
>   `header-action` 数量上限 5、点击语义统一为打开插件全页面板（浮层宿主
>   ExtensionPanelPageOverlay，覆盖会话区保留主导航）。top-bar-strip 的用户诉求
>   由本槽位承接，维持推迟；session-left-rail 维持推迟。
> - 第 3 版（2026-12-03，实现后同步）：用户确认「全都要，为了自由」——新增 4 个槽位并全部
>   落地容器：`settings-nav-item`（设置导航条目，点击在设置内容区开插件页浮层，不侵入
>   SettingsSectionId 封闭路由）、`sidebar-top-action` / `sidebar-bottom-action`（侧栏
>   顶部/底部图标入口，复用 header-action 同型按钮）、`session-left-rail` /
>   `session-right-rail`（会话左右留白挂件轨：≥1280px 宽屏常驻、宽 240px、可折叠、
>   窄屏隐藏——唯一「常驻内容」形态）。`composer-strip` 落容器（输入框上方 96px 条带，
>   横向滚动不折叠）。当前注册表 11 个槽位、10 个有容器，仅 `top-bar-strip` 保持占位。
>   数量上限按用户取向放宽：header-action 维持 5，其余入口类槽位暂不设硬上限。
> - 第 4 版（2026-12-03，实现后同步）：`sidebar-item` 的调整控件终版——**一条常驻细线**
>   （1px 视线 + 上下命中带），按住上下拖动调整上方插件块的可见高度（往上收、往下放、
>   无上限（上限=视口 40%，防横杠吃掉侧栏），块内滚动；localStorage 记忆，最小 **3 个
>   条目高（104px，用户拍板「上界保留三个的位置」）**，键盘 ↑/↓ 微调）。**默认位置 = 内容自然高度（紧跟导航下方）**，40% 仅是拖动上限
>   不是初始值；记忆 key v2——无上限时代拖出的历史脏值作废，仅在用户主动拖动后写入。插件条目以普通
>   导航按钮形态直接排在导航流里，无框、无独立滚动盒；**零插件时线照常可拖**——拖动
>   使线下移，空出的高度即未来插件条目的位置（不放占位空盒）。
>   使线下移，空出的高度即未来插件条目的位置（不放占位空盒）。
> - 第 5 版（2026-12-03，独立验证返工后同步；**本版含需用户确认的 spec 变更**）：
>   1. `sidebar-item` 调整线终版修订——线管理的不再只是「插件块」，而是**导航区整体**
>      （新任务 / 自动化 / 插件市场 / 知识库 / 搜索 与插件条目同处一个可滚动区）。往上拖线
>      → 底部导航按钮依次滚入折叠区；往下拖 → 撑开。上界 = 视口 60%（最小 240px），
>      下界 **104px**（用户箭头指向「搜索」下方；按实测几何「搜索」底边 − 滚动区顶边 = 101px，136px 会多露出「自动化」）。
>      第 4 版的「40% / 104px / 插件块」作废；记忆 key 升 **v3**（旧值作废）。
>   2. 桌面端口发放：沙箱 iframe 未授予 `allow-same-origin`，桌面与 Web 加载后的文档 origin
>      均为 opaque，`postMessage` 的 targetOrigin 统一为 `'*'`（目标窗口由 `contentWindow`
>      限定；按 URL origin 定向会被静默丢弃，导致面板永远收不到 port）。
>   3. U3-7 补全：全页面板浮层宿主订阅插件投影，活跃页所属插件停用 / 卸载时立即关闭
>      （此前只有槽位容器随投影卸载，浮层会残留）。
>   4. `panelAsset/get` 服务端补 realpath 包含校验，与桌面 `zcode-ext-panel://` handler 对齐。
>   5. `session-*-rail` 折叠态宽度收为 24px（仅展开按钮），不再以 240px 透明层压住会话区。
>   6. 面板→宿主请求的 60s 超时改为真实生效（竞速），到点回 `timeout` 并释放并发名额；
>      宿主→面板主动调用（v1 未用、且无 response 帧处理）从桥中移除。
>   7. `session-*-rail` 视觉终版（用户拍板）：**无边线、无底色**，面板内容直接浮在会话区
>      两侧空白处（占真实布局宽度、会话列让位，不再绝对定位盖住正文）；窄屏隐藏改用
>      **CSS 媒体查询**（`hidden min-[1280px]:flex`）而非 JS 视口状态——部分宿主（内嵌浏览器
>      经 CDP 改视口）不派发 resize / matchMedia 事件，JS 判断会锁死轨不渲染。
>   8. `composer-strip` 视觉终版（用户拍板）：面板卡片改为**气泡形式**，与会话用户气泡同一
>      配方（`rounded-xl` + `border-border` + `bg-surface`），尾角 `rounded-br-xs` 指向下方
>      输入框，标题行不画分隔线。
>   9. `composer-strip` 交互终版（用户拍板，推翻第 8 条的「气泡卡片」）：**只做气泡入口**——
>      与状态胶囊（处理中 / 知识库）同排同配方（`rounded-full h-8 bg-input` 胶囊，经
>      `statusContent` 并入 `ComposerStatusRow`），图标 = 清单 `icon` 词表（可自定义），
>      点击开全页面板；**不再在该槽位挂载沙箱 iframe**，96px 内容区上限随之作废；
>      行宽不足时插件气泡 label 最先折叠（ComposerStatusRow 折行清单加入 `extension`）。
>   10. `composer-strip` 点击行为终版（用户拍板并实证，细化第 9 条）：气泡点击**弹小窗**
>       （Popover 320×288，Content 内挂 `ExtensionPanelContainer` 沙箱容器，桥握手同轨），
>       不再开全页面板；展开身份走 ComposerStatusRow 共享 context（一次只开一个，与官方
>       胶囊互斥）；小窗关闭即卸载面板，plugin-data 持久化不丢（记笔记小窗 Web 实证：
>       保存 → 已保存 → 列表即时更新）。
>   11. 面板清单新增 **`scope` 展示范围字段**（用户拍板：左右轨只应在真实会话出现，不在
>       新建会话草稿视图出现）：词表 `EXTENSION_PANEL_SCOPES = always / session / draft`，
>       缺省 `always`（现状不变）；`session` 仅真实会话视图挂载，`draft` 仅新建会话视图，
>       词表外整条拒载（同 location 的 fail-closed 策略）。宿主按当前视图裁决挂载
>       （workspace 轨以 activeTaskId 区分），轮次导航器、头部等既有布局不受影响。
>   12. **顶部 Dock**（`top-bar-strip` 槽位落地，用户拍板：参考 macOS 程序坞）：头部居中一排
>       图标 = 当前会话里「在会话区有面板」的插件（session-left/right-rail、composer-strip），
>       亮 + 下方圆点 = 任一部件开启。点击 = 整个插件一键开 / 关；**悬停弹出部件面板**：
>       列出该插件的每个扩展部件、位置名、位置示意图与**独立开关**——每个部件独立渲染、
>       互不牵连。状态唯一所有者 = `extensionPanelSessionStore`，按「工作区::会话」分键，
>       仅内存态（重启回到缺省排布）。
>   13. **面板 `layout` 排布词表**（用户拍板的 5 种组合，仅适用于两个侧边轨槽位，其他槽位
>       声明即拒载）：`stack`（缺省）可与其他插件并排；`exclusive` 必须独占该侧——同侧
>       exclusive 部件同一时刻只显示一个。互斥不做递归推算：开一个 exclusive 部件时，同侧
>       其他 exclusive 部件**直接置为关闭**；初始被顶掉的部件同样归一化为关闭状态。
>       「只有左轨 → 1/2」「只有右轨 → 3/4」「左右都 exclusive → 5」。
>   14. **开关两层持久化**（用户拍板）：存储改为「全局基线 `global` + 会话覆盖 `sessions`」，
>       localStorage 持久化（`zcode-extension-panel-switches`）。
>       - **全局覆盖所有槽位**：在「设置 → 扩展插件 → 插件详情 → 界面部件」
>         （`ExtensionPluginPartsSettings`）编辑该插件的**全部**界面面板开关；非会话区槽位由
>         `useExtensionPanels` 在投影层直接过滤，所有容器无需逐个接入即生效。
>       - **会话层只管会话区三槽位**（左右轨 / 输入框气泡）：Dock 的操作写会话层，会话一经
>         动过就整体优先于全局，悬停面板提供「恢复跟随全局」。
>       - 独占归一化写当前生效层（不让未动过的会话凭空分叉）；已不存在的部件记录
>         （卸载 / 改名残留）在 Dock 挂载时按「所有启用插件的全部面板」清理。
>         第 12 条「仅内存态」作废。
>   15. **插件 logo**（清单 `ui.logo`，用户拍板：Dock 图标位展示）：插件根内的图片相对路径
>       （png / svg / jpg / jpeg / gif / webp / ico），经面板资源同一通道取图
>       （`plugins/panelAsset/get` → Blob URL，不直连网络）。Dock 图标位与部件面板标题行优先
>       显示 logo，未声明 / 加载失败 / 未取到时回退宿主内置图标（`ui.panels[].icon`）。
>       非法 logo（越界、非图片、非字符串）只丢 logo 并告警，不影响面板挂载。
>   16. **新建任务页独立槽位**（用户拍板：不同位置可以是不同功能，不再靠 scope 共用面板）：
>       新增 `draft-capsule`（问候语下方，与「编排任务」标识**同排**同配方的胶囊——修复此前
>       分属两个容器上下堆叠）与 `draft-shortcut`（输入框下方，与「周报总结 / PPT 制作」等
>       官方快捷入口同配方、排在其下方一行）。两者点击弹小窗，仅受全局开关控制。
>       `composer-strip` 从此**仅会话内**（宿主在 sessionId 为空时不渲染）。
>       三种触发器外观由通用入口 `ExtensionPopoverEntry` 提供（status-capsule / draft-capsule /
>       draft-shortcut），共用同一个沙箱小窗。注册表现为 13 个槽位。
>   17. **导航区分隔线的高度记忆**（用户反馈「不要默认全展开，拖到哪记到哪」）：
>       - 换存储键 = 抹掉用户拖好的位置（v2 → v3 时发生过）。今后调上下界 / 步长**不换键**；
>         读取时依次回退旧版键（v2 → 无后缀），任何正数都认，只兜底下界。
>       - 视口上限不再用 JS 读 `innerHeight`：首帧视口可能未就绪且其后变化不触发重渲染，
>         JS 算出的上限会卡在首帧值并把记忆值永久裁小（实测 540 → 240）。上限改由 CSS
>         `max-height: max(240px, 60vh)` 实时套用，记忆值始终是用户拖出来的原值。
>   18. **分隔线的视觉与命中范围分离**（用户反馈「线短一点，判定范围宽一点」）：视线收成
>       右侧一小段（32px，贴着折叠 / 归档图标那一列），通栏 1px 看起来像区块分割线、过重；
>       命中区仍横贯整行，高度 8px → 16px（负外边距抵掉一半，上下各只外扩 2px，几乎不占额外布局高度）。
>       语义不变：仍是 `role="separator"`，键盘 ↑/↓ 与拖动行为同上。
>   19. **导航区底边渐隐**（用户反馈「线的上边界做模糊透明」）：导航区改用现成的
>       `ScrollFadeViewport`——线下方还有被截住的条目时，底部 24px 用 mask 渐隐到透明；
>   20. **新建任务页悬浮窗槽位 `draft-floating`**（用户需求：便签只出现在新建任务页、位置自定、
>       可随意拖动；拍板：允许多个堆叠、支持拉伸大小、不考虑手机）：
>       - 清单：`location: "draft-floating"` 且 `scope` 必须显式为 `draft`（缺省 = always，拒载；
>         与 layout 相同的 fail-closed 策略）。`layout` 在此槽位声明即拒载。
>       - 宿主：`ExtensionDraftFloatingLayer` 以绝对定位叠在会话区之上（不占布局，portal 无需——
>         SessionPane 根节点即 relative 容器），层级低于拖放遮罩（z-30 < z-50；输入框卡片是 z-20，必须高于它，否则便签下半截点不到）。
>       - 窗口壳归宿主：标题栏（logo + 部件名 + 折叠按钮）是拖动把手；右缘、下缘、右下角三个把手拉伸；
>         最小 200×140，缺省 320×240。点击窗口任意处置顶（后点者在上）。
>       - 拖动 / 拉伸期间 iframe 不接收指针事件（沙箱 iframe 会吞掉指针，进入即断拖），
>         用宿主侧覆盖层挡住；`setPointerCapture` 在把手上，指针离开窗口仍持续。
>       - 位置 / 尺寸按「插件::部件」记入 localStorage（`zcode-extension-panel-draft-floating`，
>         全局而非按工作区）；渲染时按容器尺寸夹回可视范围，拖不丢。
>       - 缺省位置：容器右上角起、按顺序阶梯错开 24px，避开居中的问候语与输入框。
>       - 折叠只剩标题栏；关闭走全局开关（设置 → 扩展插件 → 界面部件），会话层不管草稿页。
>   21. **悬浮窗的无边框多实例**（用户需求：便签点一次出一张、可以有很多张，且要像一张纸
>       而不是带宿主标题栏的窗口）：
>       - 清单 `appearance: "bare"`（词表 `window`（缺省）/ `bare`，仅 `draft-floating` 可声明，
>         其他槽位声明即拒载）：宿主不画标题栏 / 边框 / 阴影 / 拉伸把手，也不自动出现；
>         实例完全由插件通过桥创建。
>       - 桥新增三个方法，均需 `panel-control` 权限，且只能作用于**本插件**的 bare 悬浮部件：
>         `host/floating-open {panelId, width, height, id?}` → `{id}`（id 已存在则原样返回）；
>         `host/floating-close {id}`；`host/floating-move {id, dx, dy}`（相对位移：面板不知道自己的绝对坐标；宿主立即生效，
>         渲染时按容器夹取，落盘合并 200ms）；`host/floating-resize {id, dw, dh}`（尺寸增量，
>         48px ~ 2400px，同样立即生效；`anchor` 指定被拖动的角 se / sw / ne / nw（缺省 se），从左 / 上边缘拉时
>         宿主同步平移、对角不动）；`host/floating-focus {id}` 置顶（只提高该实例的层级，**不调 DOM 顺序**——iframe 被重新插入
>         文档会重新加载；面板内的
>         指针事件传不到宿主文档，置顶只能走桥）。
>         bare 部件未在当前草稿页挂载（被全局关闭 / 非草稿视图）时 open 报 bad-request。
>       - 实例文档的 `host-info` 多带 `instanceId`，面板据此读取自己的内容（plugin-data 自管）。
>       - 新实例缺省出现在会话区**左上角**（16,16），多个按 24px 阶梯错开；拖动由插件在自己的
>         iframe 内用 Pointer Capture 驱动，逐帧调 `host/floating-move`——指针不会离开 iframe
>         文档，天然没有「鼠标进入 iframe 断拖」问题。
>       - 实例列表与位置按「工作区::插件::部件」记入 localStorage
>         （`zcode-extension-panel-floating-instances`）；plugin-data 本就按工作区存，内容与便签
>         实例同生命周期。落盘经去抖存储（200ms）：拖动每帧都要立即反映到界面，但不能每帧
>         写 localStorage。窗口型悬浮窗（第 20 条）行为不变。
>   22. **悬浮窗进会话 + 改名 `floating`**（用户需求「同样的方式放到会话里」；拍板「新建任务是
>       全局的，会话内是会话级别的，不一样」）：
>       - 槽位由 `draft-floating` 改名为 `floating`（未发布，仅测试插件引用）；去掉「scope 必须为
>         draft」的拒载规则。它是唯一两个页面共用的槽位，**scope 在这里才有实际意义**（其他槽位靠
>         各自的宿主只在对应页面渲染来区分）：draft = 只在新建任务页；session = 只在会话内；
>         always = 两边都有。宿主 `selectFloatingPanelsForView` 按当前视图过滤。
>       - 归属（`extensionFloatingOwnerKey`）：新建任务页 = 工作区（全局一份，同工作区所有会话
>         共用）；会话内 = 工作区 + 会话（会话级一份）。两边实例列表互不相干，桥的
>         open / close / move / resize / focus 只作用于调用方所在的那一份。
>       - 宿主渲染 `ExtensionFloatingLayer` 于两种视图（SessionPane 根节点），传 `sessionId` 区分。
>         入口面板要开哪一份由容器的 `floatingSessionId` 决定：会话内入口（composer-strip）传会话 id，
>         新建任务页入口不传。从新建任务发送进入会话时同一层连续存在，不闪。
>       - 内容（plugin-data）仍按工作区存，实例 id 全局唯一，不会串。
>   23. **会话里的悬浮部件归会话层开关**（用户反馈「这个插件没有做会话级别的悬浮展示开关，
>       现在与新建任务共用一个了」）：`floating` 加入 `EXTENSION_SESSION_PANEL_LOCATIONS`。
>       会话内：进顶部 Dock 的悬停部件面板，可按会话单独开 / 关，裁决与左右轨 / 输入框气泡
>       同一规则（`extensionFloatingVisibility.resolveVisibleFloatingPanels`：会话覆盖优先于全局
>       基线）。新建任务页没有会话层：仍只看全局开关。Dock 只在 `sessionId` 非空时把悬浮部件
>       纳入返回值（否则会写出一个新建任务页永远不读的「草稿会话层」）；**hook 本身无条件调用**——
>       按条件调用 hook 会让新建任务页与会话的 hook 数量不同，切换时报
>       `Cannot read properties of undefined (reading 'length')`（打包版首启实测）。
>   24. **悬浮部件被关闭时新建实例的明确提示**（用户反馈：关着悬浮窗点新建，报错里全是内部
>       存储键）。桥错误码新增 `not-mounted`：`host/floating-open` 的目标部件没挂载在当前页面
>       （被开关关闭 / 不属于这个视图或工作区）时回这个码，消息不再带内部键；其余失败仍是
>       `internal`。面板按 `error.code` 给出可操作的提示（去哪里打开开关）。
>       - 滚到底 / 没有溢出时不加遮罩。用 mask 而非盖一层底色渐变：不依赖侧栏底色变量，
>       亮暗主题与背景图下都成立。拖动起点高度不受影响（ref 仍是滚动节点本身）。
>   25. **会话右键菜单槽位 `session-context-menu`**（用户需求：在任务列表会话的右键菜单里挂
>       「关联地址」子菜单——新增并命名网页地址，点名字用默认浏览器打开；设置页再管理
>       增删改查。首个素材插件 `session-links` 随槽位一起落地）：
>       - 清单：`location: "session-context-menu"`；新字段 `menuEmptyLabel` /
>         `menuEmptyLabelI18n`（仅本槽位可声明，其他槽位声明即拒载该条目；区块 1 第 7 版同步）。
>       - **槽位不挂沙箱 iframe**（lifecycle `menu`）：菜单条目 = 面板 `title`（+titleI18n）+
>         内置图标词表 `icon`；子菜单内容由宿主经**既有 `plugins/panelData/get` RPC** 读插件
>         自己的 plugin-data 渲染：会话条目 key = `extensionSessionMenuDataKey(panelId, taskId)`
>         即 `${panelId}:${taskId}`，全局条目 key = `${panelId}`（渲染在会话条目前），文档
>         schema = `pluginPanelSessionMenuDocSchema`（`{version:1, items:[{id,label,url,children?}]}`，
>         url 仅 http/https；children 递归子菜单；单层 ≤32 条、全树 ≤64 条、深度 ≤5——超限 /
>         非法条目丢弃 + warn，坏数据按「无条目」降级，绝不阻塞原生菜单）。菜单打开时按需
>         拉取，无 iframe、无握手超时面。
>       - 点击语义两类：链接条目 → 宿主 `IPlatformService.openExternal`（与面板 open-external
>         同一条协议边界，仅 http/https）；兜底条目（子菜单尾部固定一条，文案 =
>         `menuEmptyLabel` ?? 宿主 i18n「打开面板」）→ **Dialog 弹窗**（用户拍板：菜单动作是
>         眼前一个小窗，不盖会话区；`extensionPanelDialogStore` + `ExtensionPanelDialogLayer`
>         挂在会话 frame，窗内挂同一个沙箱容器，桥握手 / 能力面与全页浮层同轨；sidebar-item /
>         header-action 的全页浮层不受影响）。弹窗与全页浮层的 open 请求都带 `invocationContext`
>         （`{source:"context-menu", taskId, taskTitle}`），原样并入 host-info 的 context
>         （需 workspace-context 权限，与既有 context 同规则下发），面板据此定位被哪个会话
>         唤起；字段可选，对其他槽位零影响。
>       - 调用方两处：任务列表右键菜单（TaskListItemContextMenu，ContextMenuSub）与工作区
>         头部「更多」菜单（WorkspaceHeaderSections，DropdownMenuSub）；编排子任务列表暂不接。
>       - 开关治理：只受全局「界面部件」开关过滤（useExtensionPanels 投影层），不进会话层
>         Dock（菜单条目轻量、无常驻 iframe，不设会话级开关）。停用 / 卸载插件后条目随
>         投影立即消失（U3-7 同语义）。
> - 第 6 版（2026-12-08，实现后同步）：**浏览器面板（`kind: "browser"`，U3-19）落地**。
>   背景是用户需求「在工具内部打开网页但不想用侧边栏」：面板 iframe CSP `frame-src 'none'`
>   永远嵌不了外部网页，浏览器类面板必须宿主出承载区、插件出界面（宿主承接 / 插件主导）。
>   1. 清单 `ui.panels[].kind` 词表 `EXTENSION_PANEL_KINDS = general（缺省）/ browser`；
>      仅 `sidebar-item` / `header-action` 可声明（全页面板槽位才有承载区），其他槽位即拒载
>      （`EXTENSION_PANEL_BROWSER_KIND_MOUNT_POINTS`；contracts / adapters / shared 协议投影三侧同步）。
>   2. UI 权限词表新增 `browser-control`（第 6 项）：授予 `host/browser-navigate {url}`（仅
>      http/https，宿主 fail-closed）、`host/browser-back / forward / reload / stop` 五个桥方法；
>      运行时可用性 = 宿主复合浮层真实传入了承载区指令回调（普通 iframe 容器不下发该能力）。
>   3. 宿主新增事件 `browser-state-changed`：承载区 chrome 状态 `{url, title, isLoading,
>      canGoBack, canGoForward}` 整帧推送（bridge pushEvent 词表扩一项）；`UnifiedBrowserView`
>      新增 `chrome: "full" | "none"`（none = 隐藏内置工具栏）、`commandRequest`（按 id 去重的
>      外部指令）与 `onChromeStateChange` 三个 props。
>   4. 复合浮层 `ExtensionBrowserPageOverlay`（与普通全页浮层同位置渲染，按 kind 路由互斥）：
>      chrome 区 = 插件面板 iframe（56px 行，含宿主原生关闭按钮）＋ 承载区 = `HumanBrowserView`。
>      **keep-alive**：首开后登记常驻面板（`extensionBrowserSurfaceStore`），浮层关闭只 hidden
>      不卸载——iframe 与 webview 都存活，网页状态保住；切换到别的 browser 面板才销毁旧实例；
>      插件停用 / 卸载整份清理（U3-7 同语义）。常驻面板的 lastUrl 仅作重挂载恢复。
>   5. 双端边界：`kind: "browser"` 依赖 Electron webview，Web / 手机端壳不支持——复合浮层
>      在 `supportsEmbeddedBrowser === false` 时不渲染且自动关闭该页（fail-safe，入口不卡死）。
>   6. 验证素材：示例插件 `zcode-plugins/web-browser`（地址栏 + 前进/后退/刷新 chrome）。
>   7. **焦点移交与 ready 补推**（实测返工 2026-12-08）：用户真实点击无法可靠把键盘焦点送进
>      OOPIF 面板 iframe（CDP Input 管线注入可复现「点击→聚焦→输入」全通，真实点击却失效），
>      表现为「打开面板打字无反应」。修复 = 容器新增 `autoFocusFrame`：iframe 挂载时宿主
>      `iframe.focus()` 主动移交 + 面板 ready 后自聚焦地址栏（打开即可输入，无需点击）；
>      同时 `browser-state-changed` 在面板 ready 时用最新快照补推一次（ready 前的推送会被
>      桥丢弃，面板 chrome 曾因此一直停在「等待状态」）。承载区不在 side-pane tab 体系里，
>      UnifiedBrowserView 新增 `reportResidency:false` 跳过 residency 上报（main 按 renderer
>      scope 找不到该 tab 会报错；attach 上报保留，CDP 面不受影响）。
> - 第 7 版（2026-12-08，实现后同步）：**承载区右键菜单扩展点（U3-19）**。宿主接管
>   `UnifiedBrowserView` 的 webview 右键（webview 标签 `context-menu` 事件；Electron 41 的
>   d.ts 未收录该事件，shim 补声明），菜单 = 宿主内置「调试工具」（`openDevTools` /
>   `closeDevTools` 开关，随打开态换文案）＋ 插件注册项；不传 `browserContextMenu` prop 的
>   内置浏览器行为完全不变。
>   1. 桥新增 `host/browser-menu-register {items}`（需 `browser-control`）：`{id≤64, label≤40}`
>      ≤6 项，**整体替换式注册**（面板 ready 后注册一次，重载重新走 ready 重注册）；用户点击
>      已注册项 → 新事件 `browser-menu-action {id}` 回传面板。
>   2. 链路：面板 → 容器 `onBrowserMenuRegister` → 复合浮层暂存（换面板清空防串台）→
>      `UnifiedBrowserView browserContextMenu {pluginItems, onPluginMenuItemClick}`；点击反向
>      经浮层 seq 信号 → 容器 effect 推 `browser-menu-action`。
>   3. 菜单 UI：0 尺寸 fixed 锚点 + 受控 Radix DropdownMenu（webview 的 context-menu 是任意
>      坐标，无原生触发器可用）；坐标按 guest 视图 → 元素 rect 折算（responsive 缩放）后钳制。
>   4. 示例：web-browser 插件注册「在默认浏览器打开」（新增 `open-external` 权限，点击用
>      当前承载区 URL 调 `host/open-external`）——插件侧零宿主改动即可扩菜单。
>   5. **内置项「调试工具」= 停靠式 DevTools**（返工 2026-12-08）：webview guest 的
>      `openDevTools()` 只支持独立窗口（Electron #5094），`devtools://` iframe 又被 Chromium
>      拒绝加载特权 scheme（实测）。改为 main 进程官方 API `setDevToolsWebContents`：新通道
>      `zcode:browser-devtools-dock`（platform `browserDevtoolsDock`，preload/globals/渲染桥
>      四层齐备），main 用自建 `WebContentsView` 承载前端、停靠到发送方窗口；renderer 在
>      `UnifiedBrowserView` 出占位区 + 顶部 DOM 拖拽分隔条（调高度），占位区
>      `getBoundingClientRect`（窗口内容区 DIP，与 contentView 同坐标系）随
>      ResizeObserver/window resize 同步给 main；`docked:false` / 页面隐藏 / 组件卸载 /
>      guest 销毁均撤视图（容器保留，重开零延迟）。**双向停靠**（2026-12-08 用户反馈）：
>      右键菜单两项「调试工具（底部）/（右侧）」，同侧再点 = 关闭、异侧 = 保持打开切换方向；
>      分隔条按方向调（底部调高 / 右侧调宽，8px 命中区）。承载区由换向 flex 容器包裹
>      （flex-col/flex-row），`BrowserViewportSurface` 原位不动，切向不重挂 webview。
>      仅插件浏览器表面（`browserContextMenu`
>      传入方）走停靠式；内置浏览器工具栏的 DevTools 按钮保持独立窗口形态不变。
>      右键菜单坐标语义勘误：webview `context-menu` 事件 params 是**窗口视口坐标**
>      （guest 坐标 + 承载区窗口偏移，CDP 合成右键校准），直接用作 fixed 锚点，叠加
>      getBoundingClientRect 会双倍偏移。菜单收起：guest 内点击不产生宿主 DOM 事件，
>      Radix outside-click 失效，改 document 级 `focusin` 捕获（焦点落菜单外即收起，
>      实测 guest 抢焦点时宿主 document 收到 focusin，target=webview 元素）。
>   6. **Header 标题区跟随插件全页面**（2026-12-08 用户反馈）：扩展全页面（browser /
>      general kind）激活时，`WorkspaceHeaderTitleSection` 经 `extensionPageTitle` 只显示
>      面板内容标题——任务上下文按钮（文件夹）与任务菜单（…）隐藏（浏览器页不是任务
>      上下文）。浏览器页 = 窗口标题语义：优先承载区实时页面标题（browser surface store
>      `lastTitle`，随 browser-state-changed 同步），未加载出时回退面板名；其他插件全页面
>      用面板名；插件 chrome 状态条不再重复显示标题（只留能力标记 + 加载/错误）。
>      页面关闭随 page store 回落任务标题。仅 task variant 生效（draft 态标题区本就不渲染）。
>   7. **浏览历史**（2026-12-08 用户需求）：宿主持有（`browserNavHistoryStore`，localStorage
>      持久化、跨重启、封顶 200 条，连续同 URL 合并 / 刷新标题），仅插件浏览器表面入史
>      （`browserContextMenu` 传入方），内置浏览器 / agent tab 不记。入口 = 右键菜单
>      「浏览历史」区块：最近 8 条（标题优先、缺省 URL）可点击跳转（`openUrl(url,"request")`）
>      +「清空浏览历史」；菜单加宽至 w-72。SPA 路由跳转（did-navigate-in-page）同样入史。
>      **v2 重构（2026-12-08 用户反馈）**：①右键菜单两项调试工具合并为二级菜单（`调试工具 ▸
>      底部/右侧`，同侧再点关闭）；②浏览历史迁出菜单——chrome 条右端加历史按钮（宿主
>      HistoryIcon，紧邻关闭按钮），点击从承载区右侧**滑出历史抽屉**（w-80、translate 过渡，
>      全量历史 + 逐条删除 + 清空都在抽屉里，点条目跳转并收起）；③原生停靠视图让位机制
>      `devtoolsSuppressed`：抽屉打开时 UnifiedBrowserView 撤下 WebContentsView（原生层盖住
>      DOM，不撤会挡住抽屉），关闭即回位（容器/前端保留）；④插件 chrome 移除 `cap✓` 能力
>      标记（用户无感知需求），状态条只剩加载/错误。
>   8. **首航 bootstrap src 直载**（2026-12-08 用户报告「后退不加载、前进正常」）：webview
>      元素挂载 src 原为 `DEFAULT_BROWSER_URL`（about:blank），guest 会话历史第 0 条被空白页
>      占据——首次真实导航后按后退必落空白页。修复：`BrowserViewportSurface` 新增
>      `bootstrapSrc` 覆盖，`UnifiedBrowserView` 在挂载帧把 `pendingUrlRef` 的排队首航 URL
>      （仅 http/https，非 restore 路径）直载为 src；dom-ready 检测 committed === pending 时
>      跳过重复 loadURL（避免双份条目），重定向回退命令式加载。restore / 空白 tab 路径不变。
>      **⚠ 二次返工（同日实测）**：bootstrapSrc 最初在渲染期从 pendingUrlRef 现算——pending
>      在 dom-ready 即清空，任何后续重渲染都会让 React 改写 src 属性，而 **Electron webview
>      对 src 属性变更会重新导航**，加载完成的页面被自动送回 about:blank（用户实测：历史
>      条目加载完成后自跳空白页）。终版 = `guestBootstrapSrcRef`（挂载期冻结）：仅在排队
>      首航 / guest 重建时更新，渲染期只读；元素生命周期内 src 属性恒定。
>      历史点击跳转异常经日志定性为 HMR 更新撕毁常驻 webview（guest-destroyed → rebind）的
>      dev 残骸，重启即清；打包产物无 HMR 不受影响。
>   9. **内置用户脚本引擎（一期，全宿主）**（2026-12-08 用户需求「油猴能力」）：油猴扩展在
>      Electron 扩展兼容路线中属最难档（MV3 依赖 chrome.userScripts / SW，均未完整支持），
>      故不装扩展、自建引擎——`browserUserscriptStore`（localStorage 持久化、≤50 条）：
>      `==UserScript==` 头解析（@name/@match）、Chrome match pattern → RegExp 匹配、
>      GM 简版 shim（`GM_getValue/setValue/deleteValue/listValues/addStyle/log` + unsafeWindow；
>      值宿主持有，注入时整包带入，GM_setValue 写页面内 `__zcGmQueue`，宿主 4s 轮询
>      executeJavaScript 回收持久化）。注入点 = UnifiedBrowserView dom-ready（每次新文档一次，
>      SPA 路由跳转不重跑）；经 `injectUserscriptsRef`（ref 最新值模式）供事件 effect 调用。
>      仅插件浏览器表面启用（`browserContextMenu` 门控）。管理 = chrome 条「用户脚本」按钮 +
>      右侧滑出抽屉（与历史抽屉互斥 `browserDrawer` 联合状态）：列表/启用开关/编辑（简版
>      textarea）/删除/新建（骨架模板）。GM_xmlhttpRequest、@require 外部依赖为二期；
>      管理面板插件化（user-scripts 插件 + 脚本 CRUD 桥方法）为二期。
>      **编辑器安全化（2026-12-08 用户反馈）**：①新建/导入改**草稿模式**——编辑器只持有
>      草稿（`editingScript {id|null, code}`），保存才落库，取消即丢弃（修复「取消仍保存」）；
>      ②删除与覆盖保存均走 `useConfirmDialog`（destructive 变体，描述含脚本名）二次确认；
>      ③新增条目默认 `enabled: false`，列表手动开启后才参与注入。
>  10. **多标签**（2026-12-08 用户需求「浏览器不可能只开一个页面」）：宿主持有标签体系——
>      store `tabs/activeTabId`（上限 10，独立 guest = 独立进程），**标签条在最上（对齐真实
>      浏览器：页签 → 地址栏 → 内容）**，宿主渲染标签条
>      （标题/激活高亮/悬停关闭 ×/末尾 + 新建；最后一个标签关闭 = 整页关闭）。每标签一个
>      独立 `HumanBrowserView`/`<webview>` guest（`browserKey` 含 tabId——main attach 按 key
>      绑定，多标签互异），隐藏不卸载（UnifiedBrowserView isVisible 保活语义），恢复 =
>      per-tab lastUrl 冻结进 initialUrl。**插件 chrome / Header 标题只跟随激活标签**：
>      chrome 状态按 tabId 记账（tabStateCache），切换标签时从缓存回填 surfaceState（隐藏
>      标签不主动推送）；命令（navigate/back/…）与右键菜单/抽屉/调试工具均作用于激活标签。
>      浏览历史/用户脚本对所有标签生效（历史跨标签记录、脚本每标签注入）。CDP 实测双标签
>      独立存活 + 标题互不串台。
>  11. **抽屉外点击自动收起**（2026-12-08 用户反馈）：历史 / 脚本抽屉在 guest 网页、插件
>      地址栏、页签条等抽屉外任意位置点击即收起（Esc 同步）。机制 = 双监听：宿主 DOM 内
>      点击走 pointerdown 捕获；guest / 插件 iframe 的点击不产生宿主 DOM 事件但会抢焦点，
>      走 focusin 捕获（实测落在 webview / iframe 元素）。放行抽屉内部与两个开关按钮
>      （开关按钮自管开合切换，避免「关了又被 click 重开」）。**focusin 有盲区**：webview
>      已持有焦点时再点 guest 不产生焦点变化——打开抽屉时先把焦点交给抽屉容器
>      （tabIndex={-1} + focus），之后任何外部点击都是「焦点被抢走」，监听必触发。
>      **⚠ 盲区补完（同日实测）**：webview 获焦只派发**不冒泡的 `focus`**（无 focusin；
>      普通 div 两者都发）——监听必须 `focus` + `focusin` 双挂（capture 均可收到），
>      右键菜单收起同款修复。焦点事件派发是跨进程异步的，收起有一帧延迟属正常。
>  12. **右键菜单覆盖语义与上下文标准项**（2026-12-08 用户提问「页面自带右键菜单会不会被
>      无条件覆盖」）。**CDP 实测结论：不会**——页面在 `contextmenu` DOM 事件 preventDefault
>      （自绘菜单的标准做法）时，Chromium 根本不向宿主派发 webview `context-menu` 事件
>      （探针：guest 装断言后右键，宿主菜单不弹、guest 计数器 +1），页面菜单照常工作。
>      宿主只替换「默认菜单」层，代价是默认菜单自带的编辑/链接/图片能力丢失——补齐：
>      ①菜单项按 params 上下文动态出（`editFlags` 驱动剪切/复制/粘贴，`linkURL` 出
>      「在新页签打开链接 + 复制链接地址」，`mediaType==="image"` 出「复制图片地址」，全部
>      缺席时整区隐藏）；②编辑动作走 guest 编辑命令（shim 补 `cut/copy/paste/selectAll`），
>      剪贴板写优先 `navigator.clipboard`、隐藏 textarea + `execCommand` 兜底；③「在新页签
>      打开链接」经新 prop `onRequestNewTab` 上浮到浮层 `addBrowserSurfaceTab(url)`（显式
>      URL > 首页 > 空白）。shim params 同步补 `editFlags/srcURL/mediaType/isEditable`。
>  13. **主导航与首开的两个回归**（2026-12-08 用户反馈）：①「点浏览器后新建任务，页面停在
>      浏览器页」——浮层显示只由 `extensionPanelPageStore.active` 驱动，主导航
>      （`showChatMainView`：新建任务 / 选中任务 / 返回）不碰它。修复 = `showChatMainView`
>      统一 `close()` 扩展全页（浏览器页 keep-alive 仅隐藏、可再开；普通插件全页随 close
>      销毁）。②「新开软件首次点浏览器不落主页，关闭再开才正常」——首开时 homepage 异步
>      读取未回，webview 先加载 about:blank，dom-ready 的 chrome 状态回推把
>      `tab.lastUrl` 污染成 about:blank，homepage 读回后「激活标签仍空白才导航」判断
>      失效；第二次打开 homepage 已在内存、命令早于污染发出故正常。修复三处：
>      `setBrowserSurfaceTabPageState` 不把 about:blank 写进 lastUrl（占位不是访问记录，
>      也避免恢复时冻结成 initialUrl）＋ 浮层导航 effect 对 about:blank 双保险 ＋
>      历史记录过滤 about:blank。
>  14. **插件浏览器 guest 的 popup 路由**（2026-12-09 用户反馈「点搜索结果没反应/落首页」）。
>      Electron 41 已移除 webview 的 `new-window` 渲染器事件，guest 的 window.open 走宿主
>      `did-attach-webview` 挂的 `setWindowOpenHandler`（desktopWindowChrome）——此前插件
>      guest 与内置浏览器共用兜底：URL 经 `OpenBrowserUrl` 开**右侧内置侧栏**，而插件浮层
>      盖住主界面时侧栏只后台挂载不可见（owner sessionId="unscoped" → isCurrentOwner=false
>      不抢焦点），表现为「点击没反应」+ guest 后台堆积。修复三层：①新通道
>      `zcode:plugin-browser-open-url`（preload/globals/渲染桥四层齐备），main 按
>      `owner.tabId.startsWith("browser-plugin:")` 识别插件 guest 单独推送，浮层常驻订阅
>      → `addBrowserSurfaceTab(url)`；②跳板 URL（Bing /ck/a 等重定向链）由 main
>      `net.fetch`（带原 referrer、8s 超时、读 res.url 后弃流）先跟随重定向解析真实目标
>      再推送，失败降级原 URL；③**命令导航兜底**：新页签的 initialUrl 直载会被 guest
>      销毁→rebind→restore 链路替换成其他 URL（main 的 `tab.cachedUrl` 在该窗口内记到了
>      别的页面，重挂 restore 把 wx.qq.com 冲掉——污染写入点尚未钉死，留待打点），浮层
>      开页签后随即发 navigate 命令，dom-ready 后命令 loadURL 强纠偏（同 URL 时 openUrl
>      按 lastRequestedUrlRef 去重不重复导航）。CDP 实测：Bing 结果点击 → 新页签稳定落
>      wx.qq.com，10s 后无回跳。
>  15. **书签默认支持**（2026-12-09 用户「收藏书签也要默认支持」）。宿主侧 zustand
>      `browserBookmarkStore`（`zcode.browser-bookmarks.v1`，localStorage 持久化，URL 唯一
>      身份：重复收藏只刷新标题，上限 200，仅收 http/https），空表起步零配置。入口三处：
>      chrome 行星标 toggle（已收藏实心金色；点星标**不弹抽屉**——用户拍板，反馈靠星标
>      实心）、书签抽屉按钮（右侧滑出，同历史抽屉：列表/跳转/删除，Esc 与外点收起），
>      承载区右键「收藏此页」（`onBookmarkCurrentPage` prop，仅 http/https 页面出现）。
>      CDP 实测：星标 toggle 双向（persisted 1↔0、fill currentColor↔none、全程抽屉不弹）、
>      抽屉手动开合、条目点击 navigate 后抽屉关闭。
>  16. **书签栏 v2（Chrome 语义）**（2026-12-09 用户：chrome 行下加书签条 + 文件夹归类 +
>      导入）。store 升级树模型（`zcode.browser-bookmarks.v2`，url 叶子 + folder 子树，
>      v1 扁平一次性迁移）：星标落根层、Chrome 同步（`zcode:plugin-browser-chrome-bookmarks`
>      只读 `discoverChromeProfile` 定位的 Profile Bookmarks JSON，书签栏平铺并入 + 其他/
>      同步书签落「其他书签」文件夹）、Netscape HTML 导入（整树落文件名同名文件夹）。
>      chrome 行 BookmarkIcon 按钮改为书签栏显隐开关（`zcode.browser-bookmarks-bar.v1`
>      记忆，默认显示）；书签抽屉移除。书签栏条 h-8：不滚动——量宽把放不下的条目收进
>      末尾「⋯」下拉（ResizeObserver + 条目 offsetWidth 记账，overflowStart 一次测量
>      稳定不震荡）；HTML5 dnd 拖拽（同级 before/after 插入线、文件夹中部 into 追加、
>      跨层 before/after 静默忽略防环）；favicon 三级回退（节点 iconUrl——收藏瞬间取
>      `onPageMetadataChange` 上报的页面 favicon → Google s2 按域名 → 字母色块）。
>      CDP 实测：favicon img 加载、14 条数据 ⋯ 折叠出现且不再滚动、折叠菜单含溢出条目、
>      拖拽排序 [甲乙丙]→[丙甲乙]、拖「乙站」入「测试夹」folder children 追加、文件夹
>      下拉含子项 + 重命名/删除。
>  17. **页签↔会话绑定（用户显式授权）**（2026-12-09 用户：浏览器窗口里创建/选择 session
>      与页签强行关联）。绑定 store（`zcode.browser-tab-bindings.v1`，按 workspace 分桶：
>      `{sessionId, gen, title, boundAt}`，解绑留 sessionId=null tombstone 只保留 gen）。
>      绑定后 BrowserSurfaceViewport 的 attach 载荷携带绑定 sessionId（HumanBrowserView
>      rest 透传），main 把它冻进 tab.owner——绑定会话可经 browser.user.openTabs() 发现并
>      claimTab 接管；未绑定沿用 "unscoped" 哨兵（任何会话不可见，不泄漏）。换绑必须换
>      key 重挂 guest：main 拒绝已 attach tabId 换会话身份（session-mismatch，且 webview
>      销毁只触发 rebind 不关 tab），故每次 bind/unbind 递增 gen 给 browserKey 加
>      `#b{gen}` 后缀，并显式 `browserViewCloseTab` 旧 key（payload sessionId 须与 owner
>      一致；closeTab 后 closedTabIds 永拒复用，gen 落盘防 HMR 重挂后 key 回退）。UI：
>      工具条 Link2 按钮（testid extension-browser-session-bind，已绑定高亮）→ 弹窗三路
>      （绑定当前会话=activeTaskId / workspace 会话列表 useWorkspaceSessionsIndexItems /
>      新建会话并绑定=startDraft + 挂起态在 activeTaskId null→id 出现时自动补绑）；
>      页签条绑定 chip（Link2Icon）。关页签补 closeTab IPC（顺带修掉未绑定页签此前不
>      清理 main 侧 ManagedTab 的泄漏）；孤儿绑定条目随 tabs 变化 prune。绑定≠遥控：
>      仅授权元数据，会话发起浏览器命令时才产生运行时效果。
>      17a.（同日修正）标题显示三修：「绑定当前会话」路径补存标题（此前只记 sessionId
>      显示成未命名）；已绑定行标题一律先经 sessions index 实时解析（会话改名自动跟随）
>      再回退 binding.title；「新建会话并绑定」补绑加 armedAt+createdAt 校验（2s 容差，
>      用户中途点开旧会话则放弃补绑防误绑），startDraft 前补 deactivateActiveGroup +
>      resetToPrimaryPane 与侧栏新建动线对齐。另实测确认：关闭页签/浏览器页会随 prune
>      清掉对应 workspace 的绑定（页签是绑定载体）；侧栏「项目」分区折叠（持久化偏好
>      projectsExpanded:false）会藏掉全部项目任务，易被误读为"任务丢失"。
>      17b.（同日修正）弹窗右侧溢出"多出来一块"根因：DialogContent 是 grid 容器，grid
>      item 默认 min-width:auto——「绑定当前会话：<长标题>」不可断行，把唯一隐式轨道
>      顶到 491.8px > 卡片 448px，全部子行跟随轨道溢出卡片右侧 61px（CDP 实测数据）。
>      修复：DialogContent 加 `[&>*]:min-w-0`，轨道收回 414px、零溢出，长标题截断。
>      附带真实隐患一并修掉：keep-alive 浮层 hidden 时 React 树存活，Radix portal 弹窗
>      仍渲染在 body 上（A 工作区开的弹窗切走后残留幽灵）——绑定弹窗与书签文件夹弹窗
>      open 条件统一加 Boolean(shown) 门控 + 隐藏时收起状态，CDP 实测开弹窗→关页后
>      弹窗彻底离开 DOM。绑定当前会话按钮同步显示实时会话名（无会话时显示引导文案
>      并禁用）。
>      17c.（同日）选择会话对接 ⌘K「搜索」会话域：对话框内搜索框走 useGlobalTaskList
>      （窗口级任务列表，workspaceTab 从 TabStoreProvider 按 path+identity 匹配，订阅
>      仅弹窗打开时挂）——服务端检索标题+会话正文，命中行带 snippet 次行展示；无关键
>      字回落 sessions index 全量列表（running 置顶+updatedAt 降序，草稿已过滤——即
>      侧栏任务列表同源数据）。空白页签可绑定（去掉绑定按钮 surfaceUrl 门控）。
>      17d.（同日）绑定回流（会话侧反查）：被绑定的会话在自己身上拿标志——侧栏分组行
>      （task-row）右侧元信息区加 Link2 纯展示标志（与 cron/off-peak 标志同型，title 提示
>      绑定页签；不接受点击）；会话区状态胶囊行（SessionPane statusContent，与 composer
>      strip 同排）加 BrowserBindingCapsule 气泡（testid browser-binding-capsule，视觉对齐
>      StatusCapsule 触发器但非 Popover），单击 openBrowserSurfacePanel 打开浏览器浮层并
>      激活最近绑定页签。数据链：selectSessionBoundTabs（绑定 store 反查，按 boundAt 倒序）
>      ∩ surface store 存活页签 = useSessionBrowserBindings 共享 hook——重启后绑定条目
>      落盘但页签集合重置，靠交集过滤幽灵入口。坑：反向查询选择器每次构造新数组，直接喂
>      zustand selector 会因 getSnapshot 引用不稳触发 useSyncExternalStore 无限重渲染
>      （Maximum update depth exceeded，实测炸掉 workspace-chat 子树）——模块级缓存按
>      byWorkspace 引用换代收敛，勿改回裸数组选择器/useShallow（元素为新对象字面量时
>      shallow 依旧判不等）。另一坑：插件 chrome 命令（commandRequest）必须钉死派发时刻
>      的激活页签（commandDispatch {tabId, request}），否则关掉弹窗来源页签后，幸存页签
>      会消费到陈旧命令串味导航。
>      17e.（同日）web-browser 插件内置化（用户拍板：保留插件基座、整体挪进主仓库随包
>      自带）：源码迁入 apps/zcode-cli/packages/web-browser-plugin/（.zcode-plugin 布局），
>      注册 OFFICIAL_PLUGIN_DEFINITIONS（defaultEnabled，listing）+ shared
>      DEFAULT_ENABLED_OFFICIAL_PLUGIN_IDS 同步名单 + bootstrap seed 顶层白名单与桌面
>      打包白名单补 "ui"；P9 同源边界按决策 9 预留通路对 official 开放 UI 面板挂载
>      （useExtensionPanels / 四个 overlay·dock·dialog 盯守 / openBrowserSurfacePanel /
>      bootstrap resolvePanelRuntimePlugin 七处 gate，settings 扩展分区除外——官方插件
>      仍在官方分区管理）。旧 extensions 安装副本与 enabledPlugins["web-browser@extension"]
>      一并移除（插件 id 变为 web-browser@zcode-plugins-official；plugin-data 首页设置
>      为旧 id 数据，需在设置页重设一次）。
>      17f.（同日）浏览器设置转宿主原生（用户两轮拍板收敛）：① 先试过独立设置分区
>      「浏览器」与 Browser Use 的「浏览器控制」并列——侧栏出现两个浏览器入口分不清，
>      弃；② 定稿为单页双模块：「浏览器控制」分区页内，AI 模块（原 BrowserSettingsSection）
>      加标题「AI 浏览器控制（Browser Use）」+ 一句话说明，新增 BrowserPanelSettingsSection
>      模块（标题「浏览器面板」，说明指向左侧导航「浏览器」打开的面板——方向写反被用户
>      纠正过一次），首页设置仍读写官方插件 plugin-data key=homepage（工作区级），保存后
>      setBrowserSurfaceHomepage 镜像进 surface store 即刻生效；③ 插件清单删 browser-settings
>      settings-nav-item 面板、删 ui/settings.html，底部插件设置区入口随重启 reseed 消失
>      （运行中的旧插件列表要等下一次 dev client 启动）。设置导航/分区 id 不新增
>      （browserPanel 试过已回退）。
>      17g.（同日）会话坞（IDEA AI 工具窗形态，用户拍板）：绑定弹窗保留，新建路径升级为
>      浏览器视口右侧常驻坞——chrome 行 PanelRight 开关（extension-browser-session-dock-
>      toggle）+ aside 坞（header/绑定态行/搜索/会话列表/新建按钮），与弹窗共用
>      sessionFilter·bindSessionRows 数据链（useGlobalTaskList 订阅门扩为弹窗∨坞）。
>      默认展开且浮层隐藏不清状态（用户反馈：收起状态等于不存在）；「新建会话并绑定」
>      修复「点了没用」根因——浮层 absolute inset-0 盖住主区，startDraft 的草稿 composer
>      在浮层背后，现发起后 close() 露出 composer，补绑成功（挂起 effect）自动
>      openBrowserSurfacePanel 重开浮层并激活绑定页签，闭环回浏览器。坞绑定即选即绑
>      不关坞；弹窗仍一次性的模态交互。
>      17h.（同日）坞内对话本体（L3 落地，用户拍板「绑定完了呢？我需要上下文，我需要
>      在这个侧滑窗口中与 AI 对话」）：复用仓库既有侧栏 pane 模式——
>      V4PaneConversationProvider(workspace scope) + SessionPane（paneId 固定
>      browser-session-dock，sessionId=绑定会话原地切换与主区同款不重挂；openTrigger
>      "pane"；telemetryVisible=false；focused=浮层可见）。坞视图机：绑定→对话
>      （transcript+composer 全套嵌入），绑定态行加 ListIcon 切换按钮回列表，解绑自动
>      回落列表，行点击绑定后自动进对话；对话内链接 onOpenBrowserUrl 落回浏览器新页签。
>      坞宽 w-80→w-96。坑：overlay 静态 import SessionPane 后 HMR 热替换会搅乱
>      IntlProvider 初始化顺序（useZCodeIntl 必须在 Provider 内 连环崩、侧栏短暂清空）
>      ——reload 即愈，生产打包无此路径；双挂载（主区+坞同会话）实测渲染无冲突。
>      17i.（2026-12-10）弹窗并入坞（用户拍板「这俩功能合并一下得了，为啥非要弄俩」）：
>      chrome 行只留一个 Link2 按钮=坞开关（保留 testid extension-browser-session-bind，
>      高亮跟随坞开关态），PanelRight 独立开关与绑定弹窗整块删除（bindDialogOpen 态、
>      useGlobalTaskList 门、shown-gate 清理、Dialog JSX ~139 行）；弹窗唯一独有的
>      「绑定当前会话」一键入口挪进坞列表顶部（extension-browser-dock-bind-current，
>      激活会话未绑在本页签时显示，绑定后随视图机进对话）。孤儿 i18n 键清理五枚
>      （bindSession/bindSessionTitle/bindSessionHint/bindCurrentSection/bindPickSection/
>      bindCurrentSession 独立键）。实测：用户当前会话绑定后坞内即见真实对话。
>      17j.（2026-12-10）坞内 composer 收缩 + 拖宽（用户五连反馈的 3/4/5）：容器级
>      Tailwind 任意变体 CSS——dock chat 范围内隐藏 browser-binding-capsule（坞即绑定
>      入口，气泡点了回到自己）、隐藏全部 [data-capsule-label]（状态胶囊图标+计数）、
>      隐藏常驻 Skill 触发器 span（size-7 按钮里 nowrap 文字裁出毛边，@xl 折叠不删
>      DOM）。左边界拖拽把手（role=separator，280–640px 钳制，localStorage
>      zcode.browser-dock-width.v1 记忆）用 pointer capture——光标拖进 webview 区域
>      事件仍回传把手，不被 guest 截获断流。CDP 实测拖右 120px 384→264→钳 280 且落盘。
>      遗留：①「工作目录不能选」待精确复现（主区 draft 的 ChatEmptyWorkspacePreviewMenu
>      无 disabled 门、功能正常；坞内直接选目录需把 workspaceTabs+回调链穿进 overlay，
>      另立需求）；②ambient 仅 tabCount+currentUrl，操作走 claimTab 设计链路，共享
>      node_repl 连接身份过期无法代验，待用户坞内实测。
>      17k.（2026-12-10）工作目录可见化（用户拍板「没有任何一个地方能告诉我当前的
>      工作目录是哪的」）：坞头部加目录 chip（FolderIcon+末段目录名，本地路径取末段、
>      带 workspaceIdentity 优先展示身份，tooltip 全路径）——坞的列表/新建/对话全部
>      锁定在该目录，选择与新建从此有目录上下文；新建按钮文案带目录名
>      （browser.dockNewSessionDir「新建会话并绑定 · {dir}」）。本地化路径解析兼容
>      正反斜杠。注意：列表仍按当前 workspace 过滤（sessions index 同源），跨目录
>      选会话/建会话需穿 workspaceTabs+回调链进 overlay，另立需求未做。
>      17l.（2026-12-10）目录可选 + 坞内新建（用户两拍板「选目录再新建」「点了就新建
>      会话就得了，别跳新建界面」）：① 头部目录 chip 升级为 DropdownMenu 选择器，列出
>      已打开的 workspace tab（只读禁选，选中打勾）——列表与主区 draft 菜单同源
>      （sessions index/tab store）；已知未打开的 workspace 不列（UI state 不存路径，
>      远程条目有损，先保持主菜单同源语义，未开先开包）。② 新建按钮按目标分流：
>      本目录=「新建会话并绑定 · dir」；跨目录=「新建会话 · dir」。③ **坞内联新建**：
>      点新建原地切 SessionPane 草稿态（sessionId=null，dockDraftScope 跟随 chip 目标），
>      不关浮层不跳新建页；首条消息 onSessionCreated 拿真实 id——同目录立即绑当前页签
>      （pendingBind 挂起补绑机关整体删除），跨目录仅驻留展示（dockPinnedSession，
>      workspaceKey 归属限制绑定语义）。④ 视图机三态：draft（chip 行显示目标目录+返回）
>      / chat（dockDisplaySession=绑定∪驻留，scope 跟随会话 workspace）/ picker。
>      handleStartDraftInWorkspace 穿线方案随内联方案废弃（未合入）。坑：跨目录 hint
>      文案不能承诺绑定（首版误写，已按 dockDirTargetIsCurrent 分流两条文案）。
>      17m.（2026-12-10）会话坞 composer 焦点恢复陷阱（用户反馈「坞内点按钮再点
>      别处就跳出浏览器回正常会话」）：根因是 composer 各选择器的 onCloseAutoFocus
>      焦点恢复用**全局扁平 testid** document.querySelector——多 composer 并存（主
>      聊天区 + 坞 SessionPane）时恒命中 DOM 顺序在前的主区输入框；焦点落进主区触发
>      pane 壳 onFocusCapture → handleFocusRequest("workspace-main") → syncShell
>      ActiveSession → handlePaneActiveSessionChange → handleSelectTaskInChat →
>      showChatMainView → 扩展页 store.close()，浮层随即隐藏。修复：新增 composer
>      FocusRestore.resolveComposerScopedInput（锚定触发器 closest [data-testid=
>      "v4-composer"]，实例内查询；锚点不在 composer 里才全局回退），接线五处——
>      ModelConfigSelect / ThoughtLevelCycleControl / chat-input-toolbar/display
>      (ConfigSelect) / V4ComposerPinnedSkillEntry / V4ComposerModeControls。坑：
>      ① 调试探针用 aside#/getElementById 查 data-testid 元素恒空，假阴性浪费
>      半天；② 复现时 observe 的 highlight 正则别匹配到 hover: 工具类；③ Radix
>      菜单关关闭焦是跳变主区的时机（菜单开着时点什么都还没事，关闭那一下才跳）。
>      17n.（2026-12-10）会话驻留（用户反馈「绑定的是页签，那切页签不就得换窗口
>      ？都在一个窗口说不通」）：坞显示与会签解耦——新增 dockSessionId 驻留态，
>      dockDisplaySession 优先级 驻留 > 跨目录 dockPinnedSession > 激活页签绑定；
>      首次展示自动跟随激活页签绑定（latch 一次），此后切页签只改「当前页签绑定谁」
>      （授权/操控归属），不动坞显示。切换会话/绑定当前会话/坞内新建三条入口都改写
>      驻留并清对方（sticky↔pinned 互斥，最近动作胜）。chip 行重定义：驻留会话已绑
>      激活页签 = 「已绑定：X」+解绑钮；未绑 = 「会话：X」+绑当前页签钮（1:N，把当前
>      页签也挂到同一会话）；跨目录驻留只读不可绑。页签关闭 prune 绑定不影响驻留，
>      会话解绑全部页签后仍可对话（chip 保留绑回入口）。坑：dockSessionId 无删除
>      校验——会话被删后 SessionPane 显示其缺失态，靠「切换会话」换出。
>      17o.（2026-12-10，推翻 17n 的页签授权层）绑定升级为**面板级**（用户拍板「浏览器
>      只有一个窗口、会话驻留不随页签漂移，那会话就应绑定在浏览器上而不是页签上」）：
>      browserTabBindingStore 重构为 useBrowserPanelBindingStore——byWorkspace[workspaceKey]
>      = 单条 {sessionId, gen, title, boundAt}（bindBrowser/unbindBrowser，pruneTabs 废）；
>      换绑/解绑 = 先对全部存活页签 closeBrowserTabOnMain（旧 key 显式关闭），再 gen++
>      让所有 guest 换 #b{gen} key 整体重挂、attach 新会话身份（实测 executeJavaScript
>      打点标记解绑/重绑后清零 = 重挂成立）。绑定会话名下页签 = 面板全部存活页签
>      （useSessionBrowserBindings 重写为 binding ∩ surface tabs，1:N 语义天然成立）；
>      ambient/claim 的 main 侧 owner 冻结机制不变。坞侧：dockSessionId 驻留态及其
>      latch 效果整体删除（绑定即驻留，无需第二层状态）；chip 两态（已绑定+解绑 /
>      未绑定），「绑当前页签」按钮废；跨目录驻留 dockPinnedSession 保留（优先于面板
>      绑定，最近动作胜）。文案口径改面板（dockUnbound/dockDraftHint*）。坑：旧页签级
>      存档与新媒体形态不兼容，loadPersisted 直接丢弃（绑定是显式授权，丢档回落未绑
>      定态）；多 workspace 共享同一 surface tabs 时面板绑定仍按 workspace 分桶，
>      main 侧 owner 首挂冻结使第二个 workspace 的重挂会被 workspace-mismatch 拒绝
>      ——单 workspace 使用为常态，多窗口共享是既有边界（17 系列未解决，后续若做
>      多窗口再议）。

## 背景与问题

区块 1 之后，`manifest.ui.panels[]` 已被解析与枚举（设置「扩展插件」分区可展示），但没有任何
运行时效果；区块 2 的工具已可被模型调用。本区块回答七个问题：

1. 面板内容（插件自带的 HTML 文档）以什么形态隔离加载，桌面与 Web / 手机 Web 各是什么方案；
2. 挂载点（插件面板能出现在宿主的哪些位置）如何治理，v1 落地哪几个槽位；
3. 面板与宿主之间的消息桥是什么协议，v1 开放哪些能力；
4. UI 权限词表是什么，与消息桥能力如何映射，越权怎么处置；
5. 面板加载超时与失败隔离怎么做——区块 2 验证会话的高危教训（模块顶层死循环冻住整个
   app-server、野回调击穿进程）**绝不能在面板链路重演**；
6. 首个验收素材 note-kit 的 `notes-panel` 如何走通全链路；
7. `CONTEXT.md` 需要增删哪些术语。

### 沙箱现状核实结论（动手前调查，2026-12-03）

现有 `<webview>` / webview 相关加固**均为「受信任内容」设计，不能直接当作插件面板沙箱**：

- 主窗口 webPreferences **禁用 webviewTag**（`packages/desktop/src/main/desktopCommandHandlers.ts:363`
  附近，`contextIsolation: true, sandbox: true`）；内置浏览器 tab 场景由宿主重开
  `webviewTag: true` 并在 `will-attach-webview` 里硬化（`desktopWindowChrome.ts:640` 起：
  固定 preload、`contextIsolation/nodeIntegration/sandbox`、删 `disablewebsecurity/allowpopups`、
  协议白名单 `isAllowedEmbeddedBrowserUrl`——但白名单只校验**协议**不校验来源身份）。
- `will-attach-webview` 的防线建立在「能向宿主窗口 DOM 插入 `<webview>` 的页面是可信的」
  这个前提上。插件面板是**不可信内容**，若为它重开 webviewTag，任何宿主页 XSS 都能创建
  guest，攻击面不增反减。
- `<webview>` guest 与宿主 renderer 同属一个 Chromium 进程（webview 不做进程级隔离），
  恶意 / 卡死页面会拖垮宿主 renderer——正是本区块要消灭的风险形态。
- `CodingPlanEmbeddedWebviewDialog.tsx` 的错误兜底（`did-fail-load` 主 frame 才报错、
  `render-process-gone` 进错误态）是**信任官网**前提下的体验兜底，同样不构成安全边界。

**结论：不够。** 面板沙箱必须是独立方案，见 U3-1 / U3-2。

## 产品规则

### A. 沙箱与加载

U3-1. **沙箱形态 = `<iframe>`，桌面走站点隔离，Web 走属性沙箱；不用 `<webview>`。** - **桌面**：宿主 renderer 创建 `<iframe sandbox="allow-scripts allow-forms">`，面板内容经
**授权文件协议 `zcode-ext-panel://`** 加载。该 scheme 以
`registerSchemesAsPrivileged` 声明 `standard + secure`（参照
`packages/desktop/src/main/localMediaPreviewProtocol.ts` 的模式），构成独立 site，
Chromium 站点隔离将其放进独立 renderer 进程——面板卡死只冻该进程，崩溃只影响该面板，
宿主 UI 不受牵连。**实现时必须实证**：桌面加载面板后用 OS 进程清单确认面板在独立
renderer 进程；若站点隔离对 custom scheme iframe 不生效，回退方案为每面板独立
`WebContentsView`（可推翻决策 11）。

- **Web / 手机 Web**：宿主 renderer 创建
  `<iframe sandbox="allow-scripts allow-forms">`（**不给** `allow-same-origin` /
  `allow-top-navigation` / `allow-popups`），面板资产经 RPC 取回后以 Blob URL 加载。
  此形态无进程隔离，是同源应用嵌不可信内容的业界标准属性级沙箱；面板拿不到宿主任何
  对象（`parent` 可达面被 sandbox 清空，`window.zcode` 不可见）。
- 主窗口 webviewTag 保持禁用，不为面板重开（见背景节核实结论）。
- **选 iframe 不选 webview 的理由**：① webview 需要宿主重开 webviewTag，扩大攻击面；
  ② webview guest 与宿主同进程，隔离性反而不如站点隔离的 iframe；③ 面板是静态
  HTML/JS/CSS，不需要 Node 互操作或 Electron 特权 API；④ 手机 Web 没有 webview 对应物，
  iframe 方案双端同构。

U3-2. **面板加载必须有超时与失败隔离，失败绝不阻塞宿主**（区块 2 高危教训的结构性对冲）：

- 挂载动作是纯异步副作用，宿主任何代码路径**不得**同步等待面板就绪；不存在「面板没
  ready 就锁住某个服务」的窗口。
- 加载握手：iframe 挂载后宿主启动计时，面板经桥发出第一条 `ready`（U3-10）即视为加载
  成功；**超时 10s** 未 ready → 容器进入「加载失败」占位（插件名 + 重试 + 到扩展插件
  分区卸载的指引），销毁 iframe。占位与销毁不影响宿主其它区域。
- 运行期无响应：桥上每条请求都有独立超时（U3-12），面板死循环 → 面板进程冻结 → 宿主
  按请求超时显示「面板无响应」占位（附手动重载按钮，重建 iframe）；宿主 UI 本体不受影响。
- 桌面 iframe 所在 renderer 进程崩溃（OOPIF 崩溃宿主拿不到事件）：**不做自动重建**，
  靠请求超时判无响应 + 手动重载兜底（可推翻决策 7）。
- **服务端边界**：面板是纯前端资源，agent / app-server 进程在本区块**不加载任何面板
  代码**；区块 2「模块顶层死循环冻住 session/create」的故障面不在本链路。此边界写明
  是为了防止实现时把面板逻辑误挂到服务端。

U3-3. **面板内容源与资源边界**：

- **桌面**：新增授权文件协议 `zcode-ext-panel://panel/<pluginName>/<插件根内相对路径>`。
  打开面板前，宿主经 `IPlatformService` 新命令向 main 注册授权
  `{ pluginName → rootPath }`（TTL 30 分钟，参照 localMediaPreview 的授权 registry 模式）；
  协议 handler 只服务已授权插件，路径经 realpath 解析后必须落在 `rootPath` 内（越界拒绝），
  MIME 按扩展名白名单（html / js / css / png / jpg / svg / woff / woff2 / json），单资源
  上限 2 MB。`pluginName` 来自清单 name（区块 1 已过 `PLUGIN_NAME_PATTERN`，天然无路径
  穿越）。协议响应附带 CSP 头（见下）。
- **Web**：新协议方法 `plugins/panelAsset/get`（params：`workspace` + `pluginId` +
  `path`，result：`contentBase64` + `mime`），服务端做与桌面 handler 同一套校验
  （插件根内 resolveInside、MIME 白名单、2 MB 上限）；renderer 组装 Blob URL 作为 iframe src。
- **CSP（桌面协议响应头）**：
  `default-src zcode-ext-panel:; script-src zcode-ext-panel: 'unsafe-inline';
style-src zcode-ext-panel: 'unsafe-inline'; img-src zcode-ext-panel: data: blob:;
font-src zcode-ext-panel: data:; connect-src 'none'; frame-src 'none';
object-src 'none'; base-uri 'none'`。
- **v1 面板无网络直连**（`connect-src 'none'`）：面板需要网络数据必须走桥的
  `tool/invoke`（本插件声明了 `net` 权限的工具）。写明这是能力边界而非疏漏。
- iframe `sandbox` **不给** `allow-same-origin`：面板是 opaque origin，读不到宿主
  localStorage / IndexedDB / DOM。面板自身持久化走桥 `plugin-data` 能力（U3-11）。

### B. 挂载点治理

U3-4. **挂载点是宿主声明、插件引用的通用资源**（P15 落地）。宿主维护唯一常量表
`EXTENSION_PANEL_MOUNT_POINTS`（contracts 导出），每项声明
`{ id, surfaces, container, lifecycle }`；插件清单 `location` 只能引用表内 id（区块 1 校验
升级为按此表判定，未知 location 的面板条目拒绝）。**新增槽位 = 扩枚举 + 新增一个宿主容器
组件**，清单结构、既有插件、桥协议零改动——直接落实用户「包括但不局限于」的要求。
宿主渲染按「启用插件 × location」投影生成槽位内容，**禁止任何按插件 id 的分支**。

U3-5. **挂载点总表（v1 声明 6 个，落地 4 个）**：

| id                  | 位置                                      | v1      | 理由                                                                                                          |
| ------------------- | ----------------------------------------- | ------- | ------------------------------------------------------------------------------------------------------------- |
| `side-pane`         | 任务窗口右缘 Side Pane                    | ✅ 落地 | 容器体系现成（`workspaceSidePane.ts` tab union + 渲染路由）；清单已声明；是验证沙箱+桥的正确首载体            |
| `settings-section`  | 设置「扩展插件」分区详情内嵌卡            | ✅ 落地 | 区块 1 已铺好分区；详情展开挂载、收起卸载，成本极低                                                           |
| `sidebar-item`      | 左侧主导航条目（点击进插件全页面板）      | ✅ 落地 | 用户点名首位（主导航入口/整页诉求）；条目投影 + 一个全屏面板宿主，复用同一容器组件                            |
| `composer-strip`    | 会话输入区上/下方条带                     | ✅ 落地 | 高度受限的单横带，实现成本低，插件高频诉求位                                                                  |
| `header-action`     | 头部动作按钮区的小图标按钮（第 2 版新增） | ✅ 落地 | 用户圈选位；图标用宿主内置词表声明式选择，点击统一开插件全页面板，上限 5 个                                   |
| `top-bar-strip`     | 顶部栏条带                                | ⏸ 推迟  | 条带形态仍推迟；其用户诉求由 `header-action` 承接                                                             |
| `session-left-rail` | 会话区域左缘竖条                          | ⏸ 推迟  | 会话左缘目前无容器概念，需动 workbench 布局树（`paneLayoutTree`）与 Side Pane 的左右关系，桌面/手机布局差异大 |

    推迟 ≠ 不做：v1 跑稳后按同一枚举扩槽位、加容器组件即可（给区块 4 / 后续版本预留）。

U3-6. **槽位容器约束**：

| 槽位                        | 初始尺寸 / 约束                                                                                                                                                                                            | 生命周期                                                                               | 手机 Web 形态                           |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- | --------------------------------------- |
| `side-pane`                 | 复用 Side Pane 宽度与拖拽调宽；无独立 resize API                                                                                                                                                           | tab 打开挂载，关闭销毁；与现有 tab 并列排序（扩展 tab 排原生 tab 之后）；v1 无后台保活 | 抽屉 / 底 sheet（沿用现有移动抽屉语义） |
| `settings-section`          | 详情卡内嵌，高度自适应（上限视口 60%）                                                                                                                                                                     | 详情展开挂载，收起卸载                                                                 | 分区详情同构                            |
| `sidebar-item`              | 全屏面板宿主（导航区右侧主区域），v1 复用容器不做布局树深集成                                                                                                                                              | 进入挂载，离开卸载                                                                     | 单列全页                                |
| `composer-strip`            | **气泡 + 小窗（交互终版）**：与状态胶囊同排同配方（rounded-full 胶囊），图标 = 清单 `icon` 词表；点击弹 Popover 小窗（320×288），窗内挂沙箱面板容器（同轨的消息桥），关闭即卸载；行宽不足时 label 最先折叠 | 无面板常驻态（点击临时开小窗）                                                         | 输入框上方胶囊                          |
| `top-bar-strip`（预留）     | 标题栏下方细条带                                                                                                                                                                                           | 会话级                                                                                 | 无（不投影）                            |
| `session-left-rail`（预留） | 固定宽竖条                                                                                                                                                                                                 | 会话级                                                                                 | 无（不投影）                            |

U3-7. **启停 / 卸载对已挂载面板立即生效**（**有意区别于区块 2 工具的冷应用**）：
停用或卸载插件 → 已挂载的该插件 iframe **立即销毁**、槽位条目消失；启用 → 下次打开该
槽位时出现（不热插已挂载容器）。理由：工具冷应用是因为注册表重建成本高、会话内模型
已引用的工具面不宜突变；而面板是用户眼前的活跃 UI，「停用了还在显示」会被理解为
停用失败，且 iframe 销毁零成本。 卸载（删目录）时若面板挂载 → 销毁 + 提示。

U3-8. **同槽位多插件**：以并列条目 / 卡片承载（side-pane 复用 tab、sidebar 并列条目、
设置详情并列卡片、composer-strip 并列胶囊）。多插件无数量硬限，仅受槽位容器约束
（composer-strip 超限折叠）。

### C. 消息桥（Panel Bridge）

U3-9. **唯一通道 = 定向 MessagePort（结构性防伪），宿主 UI 层实现，main 进程零新增 IPC**：

- 宿主 renderer 在挂载面板时 `new MessageChannel()`：`port1` 经
  `iframe.contentWindow.postMessage(..., [port1])` 转交给面板（Chromium 支持跨进程
  port 转交，桌面 OOPIF / Web 同构）；`port2` 留在宿主侧桥。
- **身份绑定发放时刻**：端口按 `(pluginId, panelId)` 发放，宿主桥收到消息时按端口所属
  注册条目取身份，**不信任消息体内自报的 pluginId**。伪造者拿不到 port，无通道可言；
  这比「postMessage + origin 白名单」严谨（sandbox iframe 的 `event.origin` 是
  `"null"`，源校验本就不可靠）。
- port 转交的 `targetOrigin`：桌面用 `zcode-ext-panel://` 精确匹配；Web 端面板是
  opaque origin，用 `'*'`（目标窗口由 `contentWindow` 调用对象本身限定，不引入第三方面）。
- 桌面 / Web 桥协议完全同构；两端差异只在面板内容源（U3-3）。

U3-10. **握手与消息帧**（schema 定义于 `packages/shared/src/plugin-panel-protocol.ts`，
Zod 校验，宿主侧校验全部入站消息）：

    ```
    宿主 → 面板（挂载时）：     MessageChannel port 转交
    面板 → 宿主（首条）：       { kind: "ready", protocolVersion }
    宿主 → 面板（握手应答）：   { kind: "host-info", protocolVersion, capabilities,
                                 theme, locale, context }
    面板 → 宿主（请求）：       { kind: "request", id, method, params }
    宿主 → 面板（响应）：       { kind: "response", id, ok, result? , error?: { code, message } }
    宿主 → 面板（事件推送）：   { kind: "event", event: "theme-changed" | "locale-changed"
                                 | "capabilities-changed", payload }
    ```

    `protocolVersion` 不一致 → 宿主回 error，面板自行降级或提示（协议常量
    `PLUGIN_PANEL_PROTOCOL_VERSION` 导出，双端 import 同一常量）。

U3-11. **v1 能力面（每条能力对应一个权限，见 U3-14）**：

| method                                | 方向      | 说明                                                                                                                                                                                                                                                                       |
| ------------------------------------- | --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ |
| `tool/invoke`                         | 面板→宿主 | 调用**本插件**已声明且启用的扩展工具。宿主按端口身份把面板传的裸工具名解析为 `ext__<pluginName>__<tool>`，走与模型调用完全相同的 RPC 会话链路（executor → 权限确认（needsApproval 恒 true，弹窗）→ 工具执行）；跨插件工具、未知工具 → error `tool-not-found`。缺省超时 60s |
| `plugin-data/get` / `plugin-data/set` | 面板→宿主 | 服务端插件 dataPath 下 `ui-panel.json`（单文件 JSON，总量 ≤ 64 KB）读写。新协议方法 `plugins/panelData/get                                                                                                                                                                 | set`；这是 v1 面板的唯一持久化 |
| `host/context`                        | 面板→宿主 | 基础部分（`locale` / `theme` / `capabilities` / `sessionId`）免权限；`workspaceRoot` / `workingDirectory` 需 `workspace-context` 权限，未授权时这两个字段省略。**不含**账号、凭据、日志路径等敏感字段                                                                      |
| `host/close-panel`                    | 面板→宿主 | 关闭自身面板（side-pane 关 tab、其它槽位卸载自身）                                                                                                                                                                                                                         |
| `host/resize-panel`                   | 面板→宿主 | 在槽位容器约束内调整自身尺寸（v1 仅 side-pane 调宽生效）                                                                                                                                                                                                                   |
| `host/open-external`                  | 面板→宿主 | 打开外链：仅 `http:` / `https:`，经 `IPlatformService.openExternal`；其它协议拒绝                                                                                                                                                                                          |

    事件推送：主题切换 → `theme-changed`（附新 CSS 变量快照）；语言切换 → `locale-changed`；
    插件工具启停导致能力面变化 → `capabilities-changed`。

U3-12. **校验、频控与超时**：入站消息 Zod 校验，非法 → 拒绝 + 运行时日志（不入
PluginDiagnostic 持久层）；每端口并发在途请求上限 8，超出直接 error；每条请求宿主侧
60s 超时（`tool/invoke` 以工具自身 `timeoutMs`（≤300s）为准）；iframe 卸载即
`port.close()`，在途请求全部 reject、残留消息丢弃。

### D. UI 权限词表

U3-13. **独立于区块 2 工具词表**（区块 1 预留），五项，kebab-case：

| 权限                | 授予的桥能力                                             |
| ------------------- | -------------------------------------------------------- |
| `tools`             | `tool/invoke`                                            |
| `plugin-data`       | `plugin-data/get`、`plugin-data/set`                     |
| `open-external`     | `host/open-external`                                     |
| `panel-control`     | `host/close-panel`、`host/resize-panel`                  |
| `workspace-context` | `host/context` 中的 `workspaceRoot` / `workingDirectory` |

    能力白名单 = 声明权限 ∩ 运行时可用能力，经 `host-info.capabilities` 下发；面板必须按
    capabilities 自适应（未授予能力的方法收到 `capability-denied`）。

U3-14. **词表裁决（与区块 2 两条有意差异，理由写明）**：

- **词表外权限 → 拒载该面板 + `plugin_ui_permission_unknown` warning**（对齐区块 2 的
  条目隔离：同插件其余面板照常）。拒载而非降级：逼插件作者修正声明，诊断清晰。
- **未声明 `permissions` → 桥能力面为空**（纯展示面板）。与工具侧「未知能力按
  system/medium 保守档标注」不同：UI 权限授予的是宿主 API 通道而非风险标注，不声明
  = 不需要通道，直接不发端口能力，天然最小暴露。
- 清单校验阶段（区块 1）只管 kebab-case 格式；词表裁决在挂载运行时阶段，职责不合并。

U3-15. **越权处置**：面板调用未授予能力 → error `capability-denied` 返回给面板 + 宿主
warn 日志；**不自动卸载面板**（误用与攻击难分，卸载过激；v1 不做自动熔断，可推翻
决策 7）。用户侧可见的处置入口是设置分区的启停 / 卸载。

### E. 布局与体验

U3-16. **DESIGN.md 对齐**：挂载点容器 chrome（tab、卡片、条带、条目）全部复用宿主组件与
token（`text-ui-*` 字号、语义色、radius、焦点样式）；面板**内部**内容由插件自绘。
宿主把当前主题的 CSS 变量快照随 `host-info` / `theme-changed` 推送给面板（跨进程
CSS 变量无法直接继承，快照推送是最简方案），让插件面板尽量随明暗主题；宿主容器自身
严格走主题系统，四主题（System / Zai Light / Zai Dark / 变体）均需目验。
U3-17. **国际化**：容器 chrome 文案走宿主 i18n（新增键）；面板标题按
`titleI18n[locale] ?? title`（区块 1 清单字段）解析；面板内容语言由插件自理
（宿主经握手推送 locale）。
U3-18. **双端**：桌面与手机 Web 均为验收端（U3-8 每槽位的移动形态）；触控目标、滚动、
安全区遵守 DESIGN.md 响应式规则；E2E 覆盖两端。
U3-19. **浏览器面板（kind:"browser"）**：宿主承接、插件主导——插件面板 iframe 只出
chrome（地址栏 / 按钮，56px 行），网页像素由宿主网页承载区（`HumanBrowserView`
`chrome:"none"`）渲染；桥新增 `host/browser-*` 五方法（需新权限词 `browser-control`，
仅 http/https）与 `browser-state-changed` 事件；承载区右键菜单为插件扩展点（宿主内置
「调试工具」，插件经 `host/browser-menu-register` 整体替换式注入 ≤6 项，点击经
`browser-menu-action` 回传）。仅全页面板槽位可声明 kind（其余拒载）；
keep-alive 语义与双端 fail-safe 见第 6 版变更记录。

## 状态所有者

| 状态                                     | 所有者                                                  | 备注                                                                         |
| ---------------------------------------- | ------------------------------------------------------- | ---------------------------------------------------------------------------- | ---- |
| 面板声明真相                             | manifest（区块 1 校验写回）                             | `PluginMetadata.ui` 投影经现有 `plugins/list` 通路下发（本区块新增投影字段） |
| 挂载点注册表                             | `EXTENSION_PANEL_MOUNT_POINTS`（contracts 常量）        | 宿主渲染与清单校验共同引用                                                   |
| 已挂载面板实例（iframe / port 生命周期） | `extensionPanelStore`（Zustand，packages/ui/src/store） | UI 侧唯一收口；区块 4 热应用只动这里                                         |
| 桥协议                                   | `packages/shared/src/plugin-panel-protocol.ts`          | schema + 常量 + 类型，双端同构                                               |
| 面板数据                                 | 服务端 RPC（插件 dataPath）                             | `plugins/panelData/get                                                       | set` |
| 权限授予集合                             | 运行时从 manifest 推导                                  | 不落盘，无独立持久状态                                                       |
| 桌面内容源授权                           | main 授权 registry（TTL）                               | 经 `IPlatformService` 命令注册，参照 media preview 模式                      |

## 接口

### contracts（`src/plugins/index.ts` 增补）

```ts
export const EXTENSION_UI_PERMISSIONS = [
  "tools", "plugin-data", "open-external", "panel-control", "workspace-context",
] as const;
export type ExtensionUiPermission = (typeof EXTENSION_UI_PERMISSIONS)[number];

export interface ExtensionPanelMountPoint {
  id: string;                 // = 清单 location 的合法取值
  surfaces: ("desktop" | "web-mobile")[];
  lifecycle: "tab" | "detail" | "page" | "strip";
}
export const EXTENSION_PANEL_MOUNT_POINTS = [
  { id: "side-pane", ... }, { id: "settings-section", ... },
  { id: "sidebar-item", ... }, { id: "composer-strip", ... },
  { id: "top-bar-strip", ... }, { id: "session-left-rail", ... },
] as const;

// PluginMetadata 新增投影（经 plugins/list 下发）：
export interface PluginUiPanelsProjection {
  panels: Array<{ id: string; title: string; titleI18n?: Record<string, string>;
                  location: string; permissions: readonly ExtensionUiPermission[] }>;
}
```

清单校验升级（adapters，区块 1 代码的一处改动）：面板 `location` 改按
`EXTENSION_PANEL_MOUNT_POINTS` 判定；未知值 → `plugin_ui_panel_declaration_invalid`。

### shared（`src/plugin-panel-protocol.ts`，新建）

```ts
export const PLUGIN_PANEL_PROTOCOL_VERSION = 1;
// 桥消息帧类型 + Zod schema（U3-10 五种 kind）
// 能力方法常量：PANEL_METHOD_TOOL_INVOKE = "tool/invoke" 等
```

### 协议（`packages/shared/src/zcode-protocol/index.ts` 新增方法）

| 方法                     | params                            | result                                    |
| ------------------------ | --------------------------------- | ----------------------------------------- |
| `plugins/panelAsset/get` | `workspace, pluginId, path`       | `contentBase64, mime`（Web 端面板内容源） |
| `plugins/panelData/get`  | `workspace, pluginId, key`        | `value`                                   |
| `plugins/panelData/set`  | `workspace, pluginId, key, value` | `ok`（超 64 KB 总量 → error）             |

### ui（packages/ui/src）

| 项                                                              | 位置                                                                        |
| --------------------------------------------------------------- | --------------------------------------------------------------------------- |
| 面板容器（iframe + 超时 + 失败占位 + port 握手 + 主题快照注入） | `extensionPanels/ExtensionPanelContainer.tsx`（新建）                       |
| 宿主侧桥（身份绑定、schema 校验、能力分发、RPC 转接）           | `extensionPanels/extensionPanelBridge.ts`（新建）                           |
| 已挂载面板与槽位映射 store                                      | `store/extensionPanelStore.ts`（新建）                                      |
| 面板枚举 / 挂载 / 卸载 hook                                     | `hooks/useExtensionPanels.ts`（新建，经 useServices 访问服务）              |
| side-pane tab 类型扩展                                          | `lib/workspaceSidePane.ts` union 增 `ExtensionSidePaneTab` + 渲染路由       |
| 设置详情内嵌面板卡                                              | `settings/ExtensionsSection.tsx` 详情区接入容器                             |
| 侧边栏条目 + 全屏面板宿主                                       | `WorkspaceSidebar.tsx` 投影 + `extensionPanels/ExtensionPanelPage.tsx`      |
| 输入区条带容器                                                  | `v4/ConversationComposer` 上方 `extensionPanels/ExtensionComposerStrip.tsx` |

### desktop（packages/desktop/src/main）

| 项                                                                                   | 位置                                                                          |
| ------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------- |
| `zcode-ext-panel://` 协议注册（app ready 前 `registerSchemesAsPrivileged`）+ handler | `desktopExtensionPanelProtocol.ts`（新建，参照 localMediaPreviewProtocol.ts） |
| 面板源授权命令（DesktopCommandIds 增 `authorize-extension-panel-source`）            | `desktopMainIpcPlatform.ts` + `desktopCommandHandlers.ts`                     |

main 不新增其它 IPC：桥全程在 renderer 层（U3-9）。

## 消息时序图

```
启用插件（设置「扩展插件」分区，区块 1 语义）
  → plugins/list 投影 ui.panels → 各槽位容器按 location 枚举条目

用户打开面板（侧边栏条目 / Side Pane tab / 设置详情卡 / 输入区条带）
  ├─ 桌面: IPlatformService.authorizeExtensionPanelSource(pluginName, rootPath)
  │         → main 授权 registry（TTL 30min）
  │         iframe src = zcode-ext-panel://panel/<pluginName>/<entry>
  └─ Web:   RPC plugins/panelAsset/get → Blob URL → iframe src（sandbox）
  宿主 new MessageChannel
    port1 → iframe.contentWindow.postMessage（定向转交）
  面板 → 宿主  { ready, protocolVersion }          （10s 超时 → 失败占位 + 销毁 iframe）
  宿主 → 面板  { host-info, capabilities, theme, locale, context }
  …双向 req/resp：
    tool/invoke   → RPC 会话链路 → 权限确认弹窗 → ext__ 工具执行 → 结果回面板
    plugin-data/* → plugins/panelData/*（服务端 dataPath）
    越权 / 未知方法 → { ok:false, error:{ code:"capability-denied" | "tool-not-found" } }
  主题 / 语言 / 能力变化 → { event: theme-changed | locale-changed | capabilities-changed }

关闭面板 / 停用插件 / 卸载插件 → port.close() + iframe 销毁（立即生效，U3-7）
```

## 验收场景

沙箱与失败隔离：

1. 桌面启用 note-kit → side-pane 打开便签面板 → 10s 内 ready 渲染；OS 进程清单确认面板在
   独立 renderer 进程（站点隔离实证，U3-1）；明暗主题切换 → 面板收到 theme-changed。
   （验证素材升级：实现时给 `/tmp/zc-verify/note-kit/ui/panel.html` 补一段桥演示脚本——
   声明 `plugin-data` / `tools` 权限、ready 握手、读写一条便签数据；素材仍在 /tmp，不进仓库。）
2. 面板 HTML 写死循环 → 宿主 UI 不冻结；加载/请求按超时进入失败 / 无响应占位，可手动重载、
   可关闭；同槽位其它插件面板不受影响。
3. 面板脚本 `fetch("https://…")` → CSP 拒绝（桌面）；Web 端 sandbox iframe 同验拒绝。
4. 面板脚本访问 `parent` / `window.zcode` / 宿主 DOM → 不可达（opaque origin）。
5. 未声明 permissions 的面板 → 正常显示但能力面为空，任何 method 返回 `capability-denied`。
6. 声明词表外权限 → 面板拒载 + `plugin_ui_permission_unknown` warning，其余面板照常。
7. 越权：声明了 `tools` 但调 `host/open-external` → `capability-denied`。
8. 停用插件 → 已挂载面板立即销毁、条目消失；重新启用 → 再次打开出现（不热插）。
9. 卸载插件 → 面板销毁 + 设置分区不再列出。

消息桥：

10. `tool/invoke` 调本插件工具 → 权限确认弹窗 → 同意后工具结果回到面板；拒绝 → 面板收到 error。
11. `tool/invoke` 传其它插件或未知的工具名 → `tool-not-found`。
12. `plugin-data/set` → `plugin-data/get` 往返一致；写入超 64 KB 总量 → error。
13. `host/open-external` 传 `file:` / `javascript:` → 拒绝；`https:` → 系统浏览器打开。
14. 面板发非法 schema 消息 / 超并发上限 → 拒绝 + 日志，桥不崩。

挂载点（桌面 + 手机 Web 两侧各验）：

15. `side-pane`：扩展 tab 出现且标题按 `titleI18n` 显示，与原生 tab 共存、可排序可关闭；
    关闭后 iframe 销毁（重开为全新面板）。
16. `settings-section`：扩展插件分区详情展开出现面板卡，收起即卸载。
17. `sidebar-item`：主导航出现插件条目（多插件并列），点击进入全页面板，返回后卸载。
18. `composer-strip`：会话内出现条带，高度受限不挤压输入框；会话切换销毁重建。
19. 手机 Web：side-pane 呈抽屉/底 sheet，其余三槽位按 U3-8 形态可用。
20. 全部槽位在 Zai Light / Zai Dark 下目验无主题破相。

回归：

21. `pnpm typecheck`、`pnpm lint`、`pnpm architecture:check --changed` 如实通过；
    `pnpm knip` 无新增孤儿导出；区块 1 / 2 全部单测继续全绿。
22. app-server 级真实链路冒烟（`/tmp/zc-verify/smoke3.mjs` 可复跑 + 新增面板链路 CASE），
    每步监控进程存活——面板加载超时 / 死循环素材注入后服务仍存活（呼应区块 2 教训）。
23. 主窗口 webviewTag 仍禁用；内置浏览器（webview 加固）与 Coding Plan webview 行为不变。

## 首个挂载验证素材

note-kit 插件的 `notes-panel`（`/tmp/zc-verify/note-kit/ui/panel.html`，side-pane 声明已在
清单）：实现完成后首个验收即用它走通场景 1–13；素材 HTML 由实现侧补桥演示脚本（仍在 /tmp，
不进仓库），保持「验证素材不入库」的既有约定。

## 给区块 4 预留的落点

| 项                                                     | 在本 spec 之上接哪里                                                                                                                  |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------- |
| 启停 / 卸载热应用                                      | `extensionPanelStore` 是 UI 侧唯一收口；「启用→槽位条目即时出现」「目录升级→授权 registry 刷新」只动 store 与授权 TTL，容器与桥零改动 |
| 远程面板同步（plugin-sync 改造）                       | 面板挂载投影走 `plugins/list` 既有通路，远程同步只需同步 `enabledPlugins`，桥协议无需跨端变更                                         |
| dataPath 清理                                          | `ui-panel.json` 单文件在插件 dataPath 下，卸载清理与区块 4 的 dataPath 清理同一处收口                                                 |
| 扩槽位（top-bar-strip / session-left-rail 及未来更多） | 只扩 `EXTENSION_PANEL_MOUNT_POINTS` + 新容器组件；清单结构、桥协议、既有插件零改动                                                    |
| 面板资产缓存与保活                                     | Web 端 Blob 重建策略、side-pane 后台保活语义（参照 browser tab 的 residency 模式）留待后续                                            |
| 桌面站点隔离实证结论                                   | 验收场景 1 的进程隔离证据归档；不成立则触发可推翻决策 11 的回退                                                                       |

## 术语（实现时同步改 CONTEXT.md）

- 新增：**Extension Panel（扩展面板）**：扩展插件经 `ui.panels` 声明的界面面板，以沙箱
  iframe 加载插件自带 HTML 文档，经 Panel Bridge 获得受控能力；桌面站点隔离进程、Web 属性
  沙箱。_Avoid_：插件界面（含糊）、webview 面板（实现误导）、插件页面。
- 新增：**Mount Point（挂载点）**：宿主声明的面板槽位通用资源（side-pane / settings-section /
  sidebar-item / composer-strip，以及预留的 top-bar-strip / session-left-rail）；插件以清单
  `location` 引用，新增槽位只扩枚举不改清单结构。_Avoid_：位置、插槽。
- 新增：**Panel Bridge（面板消息桥）**：面板与宿主间唯一的定向 MessagePort 通道，身份绑定
  发放时刻；能力面受 UI 权限词表约束。_Avoid_：IPC、postMessage 直连。
- 修改：「Extension Declaration」条目补述——`ui` 段自区块 3 起接运行时（沙箱面板 + 消息桥），
  不再只是声明语义。

## 可推翻的默认决策（实现侧替用户定，不同意可改）

| #   | 决策                                                         | 理由                                                   | 改动代价          |
| --- | ------------------------------------------------------------ | ------------------------------------------------------ | ----------------- |
| 1   | 沙箱 = iframe（桌面站点隔离），不用 webview                  | webview 需重开 webviewTag 扩攻击面、guest 与宿主同进程 | 容器组件一处      |
| 2   | 桌面内容源 = custom scheme 授权协议，不用 file://            | file 源 opaque、无授权边界、可读任意 file: 子资源      | main 一协议文件   |
| 3   | 桥 = MessageChannel 定向端口，不用 postMessage+origin 白名单 | port 结构性防伪；sandbox origin 为 "null" 不可靠       | 桥实现一处        |
| 4   | UI 权限未声明 = 零能力面板，非高风险标注                     | UI 授的是 API 通道，不声明 = 不需要，零暴露最简        | 词表映射一处      |
| 5   | 停用/卸载面板立即销毁，非冷应用                              | UI 是用户眼前活跃面，残留会被当停用失败；销毁零成本    | store 动作一处    |
| 6   | `tool/invoke` 逐调用权限确认（与模型调用同门）               | 防面板成为绕过确认的后门；确认窗在用户眼前体验可接受   | 无（复用区块 2）  |
| 7   | 崩溃 iframe 不自动重建，靠超时占位 + 手动重载；无自动熔断    | OOPIF 崩溃事件不可得；误用/攻击难分，卸载过激          | 未来可加          |
| 8   | Web 端 Blob URL 加载，不做服务端静态 HTTP 路由               | 不动 server；与桌面共用 RPC 校验，两端同构             | panelAsset 一方法 |
| 9   | 加载超时 10s / 请求超时 60s / 授权 TTL 30min                 | 与区块 2 缺省同量级；TTL 参照 media preview            | 常量一处          |
| 10  | 主题 = CSS 变量快照推送，非实时继承                          | 跨进程 CSS 变量不能继承                                | 容器一处          |
| 11  | 站点隔离实证不成立 → 回退每面板独立 WebContentsView          | 保留逃生门，不赌 Chromium 行为                         | 容器组件重写      |
| 12  | v1 面板无网络直连（connect-src 'none'）                      | 需要网络走工具（net 权限），能力面最小                 | CSP 头一处        |

## 待用户拍板项清单（批准本 spec 即视为全部确认，逐项可改）

1. **v1 槽位取舍（最重要）**：建议落地 4 个——`side-pane`、`settings-section`、
   `sidebar-item`、`composer-strip`；推迟 `top-bar-strip`（顶部栏）、`session-left-rail`
   （会话左缘竖条）到 v1 跑稳后按同一枚举扩。是否接受推迟这两个？
2. **sidebar-item 的「整页」形态**：v1 用全屏面板宿主复用容器组件，不做 workbench 布局树
   深集成（不能与 Side Pane / 终端 frame 同时分屏）。是否接受？
3. **UI 权限词表五项**：`tools` / `plugin-data` / `open-external` / `panel-control` /
   `workspace-context`。确认或增删？
4. 词表外权限 = 面板拒载 + warning（区块 2 对齐）。确认？
5. 未声明 permissions = 零能力静态面板（比工具侧的保守标注更严）。确认？
6. 面板启停 / 卸载**立即生效**（有意区别于区块 2 工具的冷应用）。确认？
7. `tool/invoke` 逐调用权限确认弹窗（面板调用与模型调用同门，无免确认通道）。确认？
8. v1 无面板后台保活：side-pane 关 tab 即销毁，插件状态靠 `plugin-data` 自存。确认？
9. Web / 手机 Web 端接受属性级 sandbox（无进程隔离）；桌面独立源站点隔离。确认？
10. v1 面板无网络直连，网络数据必须走本插件工具。确认？
11. 加载超时 10s、请求超时 60s。确认数值？
