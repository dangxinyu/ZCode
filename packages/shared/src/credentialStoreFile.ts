/**
 * 本产品自有凭据存储文件名（位于 `{dataBaseDir}/.zcode` 应用数据目录下）。
 *
 * 与官方 ZCode 同机共存且共用应用数据目录（任务列表等数据在共享目录中），
 * 但官方同名 credentials.json 使用 `enc:v2:os:` 钥匙串信封，且会以自己的条目
 * 整体重写该文件，本产品的 `enc:v1:` 凭据会被反复抹掉（spec：
 * packages/services/specs/credential-store-isolation.md）。因此凭据文件必须
 * 与官方分离；桌面 Host、Provisioning 与 CLI 共享凭据都引用本常量。
 */
export const ZCODE_CREDENTIALS_FILE_NAME = "dontthink-credentials.json";

/** 官方 ZCode 使用的旧共享凭据文件名；本产品只作一次性迁移读取，不再写入。 */
export const LEGACY_SHARED_ZCODE_CREDENTIALS_FILE_NAME = "credentials.json";
