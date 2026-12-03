import type { ReactNode } from "react";

const CONTAINER_CLASS_NAME =
  "rounded-xl border border-dashed border-border bg-transparent px-4 py-10 text-center";

export function PluginLoadingState({ label }: { label: string }) {
  return (
    <div className={`${CONTAINER_CLASS_NAME} text-ui-base text-foreground-subtle`}>{label}</div>
  );
}

export function PluginSearchEmptyState({ label }: { label: string }) {
  return (
    <div className={`${CONTAINER_CLASS_NAME} text-ui-base text-foreground-subtle`}>{label}</div>
  );
}

/**
 * 无安装入口的空态（市场订阅下线后不再提供「去商店」动作）。
 * `actions` 只承载本地资源的新建入口（新建 hook / MCP / 命令），与安装无关。
 */
export function PluginInstallEmptyState({
  actions,
  description,
  title,
}: {
  actions?: ReactNode;
  description: string;
  title: string;
}) {
  return (
    <div className={`flex flex-col items-center justify-center gap-3 ${CONTAINER_CLASS_NAME}`}>
      <div className="space-y-1">
        <div className="text-ui-base font-medium text-foreground">{title}</div>
        <div className="text-ui-sm text-foreground-subtle">{description}</div>
      </div>
      {actions ? (
        <div className="flex flex-wrap items-center justify-center gap-2">{actions}</div>
      ) : null}
    </div>
  );
}
