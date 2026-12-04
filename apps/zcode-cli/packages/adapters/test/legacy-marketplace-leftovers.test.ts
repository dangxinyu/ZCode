// 区块 4：市场存量文件处置纯函数单测（spec bootstrap/specs/plugin-lifecycle.md L13）。
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  listLegacyMarketplaceLeftovers,
  pruneLegacyMarketplaceLeftovers,
} from "../src/plugins/legacy-marketplace-leftovers.js";

const OFFICIAL = "zcode-plugins-official";
const PERSONAL = "claude-plugins-official";

function createStorageRoot(): { cleanup: () => void; path: string } {
  const path = mkdtempSync(join(tmpdir(), "zc-legacy-"));
  for (const parent of ["marketplaces", "cache"]) {
    for (const id of [OFFICIAL, PERSONAL]) mkdirSync(join(path, parent, id), { recursive: true });
  }
  writeFileSync(
    join(path, "known_marketplaces.json"),
    JSON.stringify({ version: 1, marketplaces: [{ id: OFFICIAL }, { id: PERSONAL }] }),
  );
  writeFileSync(
    join(path, "installed_plugins.json"),
    JSON.stringify({
      version: 1,
      plugins: [
        { id: `demo@${OFFICIAL}`, marketplace: OFFICIAL },
        { id: `playwright@${PERSONAL}`, marketplace: PERSONAL },
      ],
    }),
  );
  return { cleanup: () => rmSync(path, { force: true, recursive: true }), path };
}

test("存量清理：只动非官方市场；dryRun 只列不删；官方记录与目录保留", () => {
  const root = createStorageRoot();
  try {
    const listed = listLegacyMarketplaceLeftovers(root.path).map((item) => item.path.split("/").at(-1));
    assert.deepEqual(listed.sort(), [
      PERSONAL,
      PERSONAL,
      "installed_plugins.json",
      "known_marketplaces.json",
    ]);
    const dryRun = pruneLegacyMarketplaceLeftovers(root.path, { dryRun: true });
    assert.equal(dryRun.removed.length, 4);
    assert.ok(existsSync(join(root.path, "cache", PERSONAL)), "dryRun must not delete");

    const result = pruneLegacyMarketplaceLeftovers(root.path);
    assert.deepEqual(result.failed, []);
    assert.equal(existsSync(join(root.path, "cache", PERSONAL)), false);
    assert.equal(existsSync(join(root.path, "marketplaces", PERSONAL)), false);
    assert.ok(existsSync(join(root.path, "cache", OFFICIAL)));
    assert.ok(existsSync(join(root.path, "marketplaces", OFFICIAL)));
    const installed = JSON.parse(readFileSync(join(root.path, "installed_plugins.json"), "utf8"));
    assert.deepEqual(installed.plugins.map((plugin: { id: string }) => plugin.id), [`demo@${OFFICIAL}`]);
    const known = JSON.parse(readFileSync(join(root.path, "known_marketplaces.json"), "utf8"));
    assert.deepEqual(known.marketplaces.map((item: { id: string }) => item.id), [OFFICIAL]);
    assert.deepEqual(listLegacyMarketplaceLeftovers(root.path), []);
  } finally {
    root.cleanup();
  }
});
