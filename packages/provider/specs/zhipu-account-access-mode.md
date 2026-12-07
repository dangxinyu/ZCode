# Zhipu 账号访问类别（access.mode）兼容规则

## 背景

内置 Provider 配置由服务端 CDN 下发，`config.access.mode` 标识智谱账号 provider 的访问类别。
官方会在新套餐上线时追加新的 mode 值；客户端 schema 用 `z.enum` 严格校验，
不认识的值会拒绝**整份**远端配置（`provider-settings.refresh` 失败），导致所有账号
provider 的模型规则无法更新，聊天侧表现为「当前没有可用模型」。

2026-12 线上配置（revision ≥52）已包含 `highspeed`（加速卡），`v2` 字面目录时代之后
的 3.14.0 客户端必须能接受它。

## 规则

1. mode 枚举有两处同值定义，改动必须同步（官方 4.0.0 注释同样约束）：
   - `packages/provider/src/config/provider-data-schema.ts` 的 `zhipuAccountModeDataSchema`
     （Built-in / Personal 配置落盘校验）；
   - `packages/shared/src/zcode-protocol/index.ts` 的 `zcodeProviderAccountAccessSchema.mode`
     （Host→Agent 配置投递协议）。
2. 当前枚举值：`start-plan`、`individual-coding-plan`、`team-coding-plan`、`off-peak`、`highspeed`。
3. `off-peak` 与 `highspeed` 是**派生访问入口**，不是独立套餐：它们跟随当前已连接的
   个人/团队 Coding Plan 的权益，自身没有可校验的套餐 Key。因此：
   - 连接解析（`accountProviderConnectionResolver`）不把派生 mode 送进套餐可用性查询，
     一律按 `isCodingPlanDerivedMode` 与 `off-peak` 同路处理；
   - 派生 provider 的连接状态取自当前选中套餐（individual/team）的可用性；
   - 请求期动态访问解析（`resolveCurrentAccountAccess`）对派生 mode 按 selection.kind
     （individual/team）判定，投影为母套餐的 `planKind`。
4. 接受新枚举值**不代表**实现新套餐的完整功能：highspeed 的请求期鉴权（加速卡 JWT）
   在 3.x 未实现，其 provider 规则（线上为 hidden）不会获得可用连接，仅保证远端配置
   整体可解析、其余 provider 模型规则正常更新。

## 状态所有者

| 状态 | 所有者 |
| --- | --- |
| mode 枚举合法值 | 上两处 schema（同值同步） |
| 派生 mode 判定 | `accountProviderConnectionResolver.isCodingPlanDerivedMode` |
| 远端配置准入 | `packages/provider-node` `decodeZCodeBuiltinRelease`（经 provider schema） |

## 验收场景

1. 内置 Release 含 `access.mode="highspeed"` 的 provider 规则时，`decodeZCodeBuiltinRelease`
   解码成功，不拒绝整份配置。
2. 解码后的 snapshot 中 highspeed provider 以 hidden 状态存在，individual/team/start
   provider 的规则与模型不受影响。
3. `resolveCurrentAccountAccess` 对 `mode="highspeed"`：selection 为
   `individual-coding-plan` 时返回 `planKind="individual-coding-plan"`；selection 为
   `start-plan` 时返回 `null`。
4. 连接解析不把 highspeed provider 当独立套餐查询（无 `coding_plan_*` 校验请求发出）。
