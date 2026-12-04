import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, renameSync, rmSync } from "node:fs";
import { access, cp, mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { appendPluginSourceCleanupError, cleanupPluginSourceBestEffort } from "./helpers.js";



interface AtomicTransactionRecordV1 {
  stageName: string;
  version: 1;
}

interface AtomicTransactionRecordV2 {
  authorityPath?: string;
  hadTarget: boolean;
  mode: "coordinated" | "standalone";
  ownerId: string;
  ownerPid: number;
  stageName: string;
  transactionId: string;
  version: 2;
}

type AtomicTransactionRecord = AtomicTransactionRecordV1 | AtomicTransactionRecordV2;

const atomicProcessOwnerId = randomUUID();
const activeAtomicReservations = new Set<string>();
const activeAtomicTargets = new Map<
  string,
  Pick<AtomicTransactionRecordV2, "authorityPath" | "hadTarget" | "mode" | "transactionId">
>();

function getAtomicRecoveryPaths(targetPath: string): {
  backupPath: string;
  transactionPath: string;
} {
  const parent = dirname(targetPath);
  const name = basename(targetPath);
  return {
    backupPath: join(parent, `.${name}.backup`),
    transactionPath: join(parent, `.${name}.transaction.json`),
  };
}

export function recoverAtomicTargetSync(targetPath: string): string {
  const parent = dirname(targetPath);
  const name = basename(targetPath);
  const { backupPath, transactionPath } = getAtomicRecoveryPaths(targetPath);
  const targetKey = resolve(targetPath);
  const activeTransaction = activeAtomicTargets.get(targetKey);

  let transaction: AtomicTransactionRecord | undefined;
  try {
    const parsed = JSON.parse(
      readFileSync(transactionPath, "utf8"),
    ) as Partial<AtomicTransactionRecord>;
    if (parsed.version === 1 && typeof parsed.stageName === "string") {
      transaction = { stageName: parsed.stageName, version: 1 };
    } else if (
      parsed.version === 2 &&
      typeof parsed.stageName === "string" &&
      typeof parsed.transactionId === "string" &&
      typeof parsed.ownerId === "string" &&
      Number.isSafeInteger(parsed.ownerPid) &&
      (parsed.ownerPid ?? 0) > 0 &&
      typeof parsed.hadTarget === "boolean" &&
      (parsed.mode === "coordinated" || parsed.mode === "standalone") &&
      (parsed.authorityPath === undefined || typeof parsed.authorityPath === "string")
    ) {
      transaction = parsed as AtomicTransactionRecordV2;
    }
  } catch {
    transaction = undefined;
  }

  // marker 只表示事务已经开始，不能证明 writer 已退出。普通 overview/discovery
  // 读取若恢复仍活跃的事务，会抢走 rollback backup，甚至删除 writer 的 staging。
  // 读取活跃事务时返回“已提交的一代”：权威状态未带 transactionId 时读 backup，带 id 后读 target。
  if (activeTransaction) {
    return resolveLiveAtomicReadPath(targetPath, backupPath, activeTransaction);
  }
  if (transaction?.version === 2 && isAtomicTransactionOwnerAlive(transaction)) {
    return resolveLiveAtomicReadPath(targetPath, backupPath, transaction);
  }

  if (transaction?.version === 2 && transaction.mode === "coordinated") {
    const authorityCommitted =
      typeof transaction.authorityPath === "string" &&
      authorityContainsTransactionSync(transaction.authorityPath, transaction.transactionId);
    if (authorityCommitted) {
      if (existsSync(targetPath) && existsSync(backupPath)) {
        rmSync(backupPath, { force: true, recursive: true });
      } else if (!existsSync(targetPath) && existsSync(backupPath)) {
        // 理论上权威状态只会在 target 激活后写入；异常磁盘状态下优先恢复一个完整版本。
        renameSync(backupPath, targetPath);
      }
    } else if (existsSync(backupPath)) {
      rmSync(targetPath, { force: true, recursive: true });
      renameSync(backupPath, targetPath);
    } else if (!transaction.hadTarget) {
      rmSync(targetPath, { force: true, recursive: true });
    }
  } else if (!existsSync(targetPath) && existsSync(backupPath)) {
    renameSync(backupPath, targetPath);
  } else if (existsSync(targetPath) && existsSync(backupPath)) {
    rmSync(backupPath, { force: true, recursive: true });
  }

  if (transaction?.stageName.startsWith(`.${name}.stage-`)) {
    rmSync(join(parent, transaction.stageName), { force: true, recursive: true });
  }
  rmSync(transactionPath, { force: true });
  return targetPath;
}

function resolveLiveAtomicReadPath(
  targetPath: string,
  backupPath: string,
  transaction: Pick<
    AtomicTransactionRecordV2,
    "authorityPath" | "hadTarget" | "mode" | "transactionId"
  >,
): string {
  if (
    transaction.mode === "coordinated" &&
    transaction.authorityPath &&
    authorityContainsTransactionSync(transaction.authorityPath, transaction.transactionId)
  ) {
    return targetPath;
  }
  if (existsSync(backupPath)) return backupPath;
  if (transaction.hadTarget && existsSync(targetPath)) return targetPath;
  return backupPath;
}

function isAtomicTransactionOwnerAlive(transaction: AtomicTransactionRecordV2): boolean {
  if (transaction.ownerPid === process.pid) {
    return transaction.ownerId === atomicProcessOwnerId;
  }
  try {
    process.kill(transaction.ownerPid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

function authorityContainsTransactionSync(authorityPath: string, transactionId: string): boolean {
  const readableAuthorityPath = recoverAtomicTargetSync(authorityPath);
  let value: unknown;
  try {
    value = JSON.parse(readFileSync(readableAuthorityPath, "utf8")) as unknown;
  } catch {
    return false;
  }
  const pending: unknown[] = [value];
  while (pending.length > 0) {
    const current = pending.pop();
    if (!current || typeof current !== "object") continue;
    if (!Array.isArray(current) && "cacheTransactionId" in current) {
      const record = current as { cacheTransactionId?: unknown };
      if (record.cacheTransactionId === transactionId) return true;
    }
    pending.push(...(Array.isArray(current) ? current : Object.values(current)));
  }
  return false;
}

async function writeAtomicTransaction(
  targetPath: string,
  stagePath: string,
  input: Pick<AtomicTransactionRecordV2, "authorityPath" | "hadTarget" | "mode" | "transactionId">,
): Promise<void> {
  const { transactionPath } = getAtomicRecoveryPaths(targetPath);
  const record: AtomicTransactionRecordV2 = {
    ...(input.authorityPath ? { authorityPath: resolve(input.authorityPath) } : {}),
    hadTarget: input.hadTarget,
    mode: input.mode,
    ownerId: atomicProcessOwnerId,
    ownerPid: process.pid,
    stageName: basename(stagePath),
    transactionId: input.transactionId,
    version: 2,
  };
  try {
    // in-process reservation 无法覆盖 CLI/Desktop 等多进程 writer。
    // marker 必须排他创建，避免第二个进程覆写仍存活事务的 owner 与 rollback 快照。
    await writeFile(transactionPath, `${JSON.stringify(record)}\n`, {
      encoding: "utf8",
      flag: "wx",
    });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") {
      throw new Error(`Atomic directory activation is already active: ${targetPath}`, {
        cause: error,
      });
    }
    throw error;
  }
}

export async function writeFileAtomically(path: string, data: string | Uint8Array): Promise<void> {
  const parent = dirname(path);
  const name = basename(path);
  await mkdir(parent, { recursive: true });
  recoverAtomicTargetSync(path);
  const temporaryPath = join(parent, `.${name}.stage-${randomUUID()}`);
  const { backupPath, transactionPath } = getAtomicRecoveryPaths(path);
  const transactionId = randomUUID();
  let targetMoved = false;
  let committed = false;
  try {
    await writeFile(temporaryPath, data);
    try {
      // POSIX 可直接原子替换同目录文件，不制造 target 缺失窗口。
      // Windows 若拒绝覆盖已有目标，再进入带确定性 backup 的可恢复路径。
      await rename(temporaryPath, path);
      committed = true;
      return;
    } catch (replaceError) {
      if (!(await pathExists(path))) throw replaceError;
    }
    await writeAtomicTransaction(path, temporaryPath, {
      hadTarget: true,
      mode: "standalone",
      transactionId,
    });
    await rename(path, backupPath);
    targetMoved = true;
    try {
      await rename(temporaryPath, path);
      committed = true;
    } catch (error) {
      if (targetMoved && !(await pathExists(path))) {
        try {
          await rename(backupPath, path);
          targetMoved = false;
        } catch (rollbackError) {
          throw appendPluginSourceCleanupError(error, rollbackError);
        }
      }
      throw error;
    }
  } finally {
    await cleanupPluginSourceBestEffort(async () => {
      await rm(temporaryPath, { force: true });
    });
    if (committed && targetMoved) {
      await cleanupPluginSourceBestEffort(async () => {
        await rm(backupPath, { force: true });
      });
    }
    if (committed || !targetMoved) {
      await cleanupPluginSourceBestEffort(async () => {
        await rm(transactionPath, { force: true });
      });
    }
  }
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (!signal?.aborted) return;
  const error = new Error("Plugin operation cancelled");
  error.name = "AbortError";
  throw error;
}
