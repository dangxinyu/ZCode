// 插件发现类单测共用的临时目录夹具（node:test）。
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export interface TempStorageRoot {
  cleanup: () => void;
  path: string;
}

export function createTempStorageRoot(label: string): TempStorageRoot {
  const path = mkdtempSync(join(tmpdir(), `zcode-plugin-test-${label}-`));
  return {
    path,
    cleanup: () => rmSync(path, { force: true, recursive: true }),
  };
}

export type PluginTestSource = "extension" | "inline";

export interface WritePluginInput {
  manifest: Record<string, unknown>;
  /** 额外写入插件根的文件：相对路径 → 内容。 */
  files?: Record<string, string>;
  /** 目录名；缺省取 manifest.name。 */
  name?: string;
  source: PluginTestSource;
}

/** 按 source 把插件落到对应发现位置：extension → <root>/extensions/<name>/，inline → 直接返回根。 */
export function writePlugin(storageRoot: TempStorageRoot, input: WritePluginInput): string {
  const name = input.name ?? String(input.manifest.name);
  const rootPath = input.source === "extension" ? join(storageRoot.path, "extensions", name) : join(storageRoot.path, "inline", name);
  writePluginAt(rootPath, input);
  return rootPath;
}

export function writePluginAt(rootPath: string, input: Omit<WritePluginInput, "name" | "source">): void {
  mkdirSync(join(rootPath, ".zcode-plugin"), { recursive: true });
  writeFileSync(join(rootPath, ".zcode-plugin", "plugin.json"), JSON.stringify(input.manifest, null, 2));
  for (const [relativePath, contents] of Object.entries(input.files ?? {})) {
    const filePath = join(rootPath, relativePath);
    mkdirSync(join(filePath, ".."), { recursive: true });
    writeFileSync(filePath, contents);
  }
}
