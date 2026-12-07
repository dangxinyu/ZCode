// CLI 共享凭据路径与桌面 Host 同源验收（node:test，`pnpm exec tsx --test` 直跑）。
// spec：packages/services/specs/credential-store-isolation.md。
// 路径断言故意写 dontthink-credentials.json 字面量：常量被误改时这里必须先红。
import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { resolveSharedZCodeCredentialsPath } from "../src/auth/shared-credentials.js";

test("CLI 共享凭据路径指向本产品自有文件，不再指向官方同名 credentials.json", () => {
  const expected = join("/base", ".zcode", "dontthink-credentials.json");
  assert.equal(resolveSharedZCodeCredentialsPath({ baseDir: "/base" }), expected);
  assert.equal(
    resolveSharedZCodeCredentialsPath({ env: { ZCODE_DATA_BASE_DIR: "/base" } }),
    expected,
  );
});
