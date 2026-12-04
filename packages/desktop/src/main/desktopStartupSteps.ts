/**
 * app.whenReady 启动链的单步执行器。
 *
 * 修复依据：whenReady 链原本是一串没有隔离的顶层调用，任何一步抛错，后面的步骤全部不执行——
 * 实测 `installExtensionPanelProtocol` 抛错后，平台 IPC（选择目录、面板授权）与渲染进程 IPC
 * 都没注册，表现为「点安装插件没反应」「面板加载失败」「界面局部卡死」，而窗口照常由
 * app-activate 路径创建，日志里只有一条 unhandledRejection，极难定位。
 *
 * 约定：启动链里**彼此独立的步骤**都用它包起来——单步失败只记一条带步骤名的错误并继续，
 * 保证 IPC 注册这类后续步骤不被前置失败短路；每步完成打一条 info 作为启动标记。
 */
export interface StartupStepLogger {
  info: (...args: unknown[]) => void;
  error: (...args: unknown[]) => void;
}

export type StartupStepResult<T> = { ok: true; value: T } | { ok: false };

export async function runStartupStep<T>(
  logger: StartupStepLogger,
  name: string,
  step: () => T | Promise<T>,
): Promise<StartupStepResult<T>> {
  const startedAt = Date.now();
  try {
    const value = await step();
    logger.info("[startup] step ok", { step: name, durationMs: Date.now() - startedAt });
    return { ok: true, value };
  } catch (error) {
    logger.error("[startup] step failed (startup continues)", {
      step: name,
      durationMs: Date.now() - startedAt,
      error: error instanceof Error ? error.message : String(error),
      stack: error instanceof Error ? error.stack : undefined,
    });
    return { ok: false };
  }
}

/**
 * 给启动步骤函数套一层守卫，语义同 runStartupStep，但**不改变调用处的写法**：
 * 返回的包装函数与原函数签名一致，参数原样透传。用于参数块很大的调用
 * （如 registerPlatformIpcHandlers），避免为了包一层箭头函数把整个参数块重新缩进。
 */
export function guardStartupStep<F extends (...args: never[]) => unknown>(
  logger: StartupStepLogger,
  name: string,
  step: F,
): F {
  const guarded = (...args: Parameters<F>): ReturnType<F> => {
    const startedAt = Date.now();
    const report = (ok: boolean, error?: unknown) => {
      if (ok) {
        logger.info("[startup] step ok", { step: name, durationMs: Date.now() - startedAt });
        return;
      }
      logger.error("[startup] step failed (startup continues)", {
        step: name,
        durationMs: Date.now() - startedAt,
        error: error instanceof Error ? error.message : String(error),
        stack: error instanceof Error ? error.stack : undefined,
      });
    };
    let result: unknown;
    try {
      result = step(...args);
    } catch (error) {
      report(false, error);
      return undefined as ReturnType<F>;
    }
    if (result instanceof Promise) {
      return result.then(
        (value: unknown) => {
          report(true);
          return value;
        },
        (error: unknown) => {
          report(false, error);
          return undefined;
        },
      ) as ReturnType<F>;
    }
    report(true);
    return result as ReturnType<F>;
  };
  return guarded as F;
}
