# Coding Plan API Key 交换（个人套餐请求凭据）

## 背景

个人 Coding Plan 的模型请求需要先用 OAuth access token 向业务接口换取
请求凭据。该交换在登录后约 100ms 即被权益强刷触发（`oauth-login-entitlement`），
刚签发的 token 存在服务端传播窗口，单次失败并不罕见。

两条实测故障链（2026-12-07）：

1. 交换失败/返回空 → 套餐可用性只能判 `unknown`（约定：Key 缺失不等于未订阅）
   → `account-provider-resolution` 对 unknown 沿用上一轮状态 → UI 固化在
   登录前的「未连接」，且登录后没有任何重试触发，直到重启才恢复。
2. 旧实现最后一步调 `GET .../api_keys/{id}/copy` 取 secretKey，该接口已被
   服务端下线（返回「请求地址不允许访问」）；官方 4.0.0 已改为
   `POST .../api_keys/{id}/access_tokens` 签发**项目访问 Token**。

## 规则

1. 交换流程（桌面 Host 与 CLI 共享同一服务端约定）：
   getCustomerInfo → 选个人组织/项目（排除团队项目）→ api_keys 查 `zcode-api-key`
   （缺失则创建，body 带 `usageScene: 1`）→ `POST .../api_keys/{apiKeyId}/access_tokens`
   （body `{clientType: "zcode", clientVersion}`）→ 取 `data.accessToken` 为请求凭据
   （`enable` 缺省视为已启用，与官方 4.0.0 响应 schema 同名同义）。
   api_keys 条目的 `apiKey` 字段是 Key ID，不是可用凭据；`enable` 为假或无 token
   视为失败。
2. `accountProviderCredentialService.loadCodingPlanApiKey` 对**交换本身**做
   有界重试：默认 3 次尝试（含首次）× 2s 间隔；次数与间隔可由 options 注入
   （测试用）。重试仅在已取得 OAuth access token 后进行；无 token 不发起交换。
3. 缓存：主键存裸 Token（CLI 独立运行时按原样读取，不做格式耦合）；
   过期时间写在伴生键 `<key>:expires-at`，只由本服务读写。过期按缺失处理并
   重新签发；历史裸 Key 缓存（无标记）按长期有效兼容沿用。
   响应缺 `expiresIn` 时按 30 分钟保守缓存，提前 5 分钟失效。
4. 命中缓存且未过期的非强刷路径不发起交换（现状保留）。
5. `AccountProviderApiKeyResolver` 与 CLI `coding-plan-api-key` 的交换失败与
   空返回必须记日志（provider 与错误消息，不含 token/Key 值），保证可诊断。
6. 交换成功才写缓存；失败不写、不清缓存。
7. **项目访问 Token 必须以完整原文用于套餐校验与请求鉴权**，不得经过
   `normalizeApiKeyForHeader` 的结构化 Key 提取——该提取按旧 `id.secret` 格式
   设计，会把长 Token 腰斩成首个匹配片段（实测导致套餐校验稳定失败并继承
   「未连接」）。
8. 已知边界：若传播窗口超过重试总时长（约 4s），本轮仍会 unknown 并继承
   旧状态；此时依据规则 5 的日志可直接定位。更长窗口的自愈不在本 spec 范围。

## 状态所有者

| 状态 | 所有者 |
| --- | --- |
| 重试次数/间隔 | `accountProviderCredentialService`（options 可注入） |
| 签发流程与失败日志（Host） | `AccountProviderApiKeyResolver` |
| 签发流程（CLI 独立登录） | `apps/zcode-cli` `coding-plan-api-key.ts` |
| Key 缓存与过期标记 | `accountProviderCredentialStore`（自有凭据文件，见 credential-store-isolation.md） |

## 验收场景

1. 交换前两次失败、第三次成功：调用方拿到 Token，主键与过期标记分别写入。
2. 全部尝试失败：按尝试次数收敛返回 null，不无限重试。
3. 无 OAuth token：不发起任何交换调用。
4. 非强刷且缓存未过期：不发起交换调用。
5. 缓存过期标记已过：重新发起交换并更新主键与标记。
6. 历史裸 Key 缓存（无标记）：直接沿用，不发起交换。
