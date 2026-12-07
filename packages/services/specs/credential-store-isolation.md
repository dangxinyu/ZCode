# Don't-think 凭据存储文件隔离（dontthink-credentials.json）

## 背景

本产品与官方 ZCode 桌面版同机并存，且按用户要求共用同一应用数据目录 `~/.zcode/v2`
（任务列表、会话、索引等数据在其中，分开会导致任务列表清空）。
但两者的凭据加密信封互不兼容：

- 本产品：`enc:v1:<iv>.<tag>.<ciphertext>`（`credentialCipherProvider`，AES-256-GCM，
  密钥来自环境/本机 fallback secret）。
- 官方 3.19.1+：`enc:v2:os:<keyfp>:...`（OS 钥匙串托管），且官方会以自己的条目集
  **整体重写同名 `credentials.json`**（实测 2026-12-07 全部 14 条变为 v2:os，
  含 `oauth:active_provider`、`zcodejwttoken`、套餐 api-key）。

后果：官方每次重写共享凭据文件，本产品读到的 value 都是外来密文
（`decrypt` 对非 `enc:v1:` 前缀原样返回），`restoreCachedSession` 把密文当成
provider 名后清空整个会话 → 登录反复失效 →「当前没有可用模型」。

## 规则

1. 本产品的凭据存储文件为应用数据目录下的 **`dontthink-credentials.json`**，
   官方 ZCode 的 `credentials.json` 不再被本产品读写。
2. 唯一事实源：`@zcode/shared` 的 `ZCODE_CREDENTIALS_FILE_NAME`；桌面 Host
   （`credentialService`）、Provisioning（`providerProvisioningSource`）、CLI 共享凭据
   （`apps/zcode-cli` `shared-credentials`）必须引用同一常量。
3. 迁移边界（惰性、单向、不删旧文件）：读取时若新文件不存在，从旧 `credentials.json`
   并入本产品可读的条目——非 `enc:` 明文与 `enc:v1:` 信封原样沿用；
   其他 `enc:*`（官方 v2 等）一律跳过，不能把读不得的密文带进新存储。
   旧文件只读，任何情况下不修改、不备份、不删除（它归官方所有）。
4. 存储清理（`storageCatalog` 保护名单）与日志导出（`exportLogs` 脱敏名单）
   必须同时收录新文件名。
5. 已知不在本 spec 范围：`decrypt` 对未知 `enc:` 前缀的静默透传硬ening
   （文件隔离后外来密文不会再进入本产品存储，如需加固另行立项）。

## 状态所有者

| 状态 | 所有者 |
| --- | --- |
| 凭据文件名 | `@zcode/shared` `ZCODE_CREDENTIALS_FILE_NAME` |
| 新存储读写与惰性迁移 | `packages/services` `credentialService.readAll` |
| CLI 共享凭据路径 | `apps/zcode-cli` `resolveSharedZCodeCredentialsPath` |
| 旧 `credentials.json` | 官方 ZCode（本产品只读迁移源） |

## 验收场景

1. 首次保存凭据后，应用数据目录出现 `dontthink-credentials.json`，且不创建
   `credentials.json`。
2. 旧 `credentials.json` 含 `enc:v1:` 条目、明文条目与 `enc:v2:os:` 条目时：
   新存储能读到前两者的值，读不到第三者；旧文件内容逐字节不变。
3. 旧文件为损坏 JSON 时迁移静默降级为空存储，不抛错、不产生备份文件。
4. 清理保护名单与日志导出脱敏名单包含 `dontthink-credentials.json`。
