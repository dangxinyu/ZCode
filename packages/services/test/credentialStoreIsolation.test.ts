// 凭据存储文件隔离验收（node:test，`pnpm exec tsx --test` 直跑）。
// spec：packages/services/specs/credential-store-isolation.md。
// 路径断言故意写 dontthink-credentials.json 字面量：常量被误改时这里必须先红。
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createCredentialService } from "../src/credential/credentialService.js";
import { createCredentialCipherProvider } from "../src/credential/providers/credentialCipherProvider.js";
import { getAppConfigDir, setDataBaseDir } from "../src/paths.js";

async function withTempConfigDir(run: () => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), "zcode-credential-isolation-"));
  setDataBaseDir(dir);
  await mkdir(getAppConfigDir(), { recursive: true });
  try {
    await run();
  } finally {
    setDataBaseDir(null);
    await rm(dir, { recursive: true, force: true });
  }
}

test("保存凭据写入自有 dontthink-credentials.json，不创建官方同名文件", async () => {
  await withTempConfigDir(async () => {
    const service = createCredentialService();
    await service.save("test-key", "test-value");
    assert.equal(await service.load("test-key"), "test-value");
    const newFile = join(getAppConfigDir(), "dontthink-credentials.json");
    assert.equal(await readFile(newFile, "utf-8").then((raw) => raw.includes("test-key")), true);
    await assert.rejects(readFile(join(getAppConfigDir(), "credentials.json")));
  });
});

test("旧共享凭据中本产品可读条目并入，官方 v2 密文跳过且旧文件逐字节不变", async () => {
  await withTempConfigDir(async () => {
    const cipher = createCredentialCipherProvider();
    const legacyFile = join(getAppConfigDir(), "credentials.json");
    const legacyRaw = `${JSON.stringify(
      {
        "plain-key": "plain-value",
        "v1-key": cipher.encrypt("v1-secret"),
        "foreign-key": "enc:v2:os:deadbeef:c2FsdGVk",
      },
      null,
      2,
    )}\n`;
    await writeFile(legacyFile, legacyRaw);

    const service = createCredentialService();
    assert.equal(await service.load("v1-key"), "v1-secret");
    assert.equal(await service.load("plain-key"), "plain-value");
    // 官方信封读不得，也不能以密文形态混入本产品存储。
    assert.equal(await service.load("foreign-key"), null);

    await service.save("new-key", "new-value");
    const migratedRaw = await readFile(
      join(getAppConfigDir(), "dontthink-credentials.json"),
      "utf-8",
    );
    for (const key of ["new-key", "v1-key", "plain-key"]) {
      assert.ok(migratedRaw.includes(key), key);
    }
    assert.ok(!migratedRaw.includes("foreign-key"));
    // 旧文件归官方所有：迁移后逐字节不变。
    assert.equal(await readFile(legacyFile, "utf-8"), legacyRaw);
  });
});

test("旧凭据文件损坏时迁移静默降级，不抛错不产生备份", async () => {
  await withTempConfigDir(async () => {
    const legacyFile = join(getAppConfigDir(), "credentials.json");
    await writeFile(legacyFile, "{corrupt");
    const service = createCredentialService();
    assert.equal(await service.load("any-key"), null);
    // 旧文件原样保留，也不得产生 backupCorruptFile 的备份证据。
    assert.equal(await readFile(legacyFile, "utf-8"), "{corrupt");
    const entries = await readdir(getAppConfigDir());
    assert.ok(!entries.some((name) => name.includes(".corrupt")));
  });
});
