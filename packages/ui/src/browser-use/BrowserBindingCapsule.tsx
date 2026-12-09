import { Link2Icon } from "lucide-react";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { useSessionBrowserBindings, formatSessionBindingTooltip } from "@/browser-use/useSessionBrowserBindings.js";
import { openBrowserSurfacePanel } from "@/extensionPanels/openBrowserSurfacePanel.js";

// U3-19 绑定回流（会话侧）：当前会话被浏览器页签绑定时，在状态胶囊行（composer 上方，
// 与 todo / 子智能体 / 知识库胶囊同排）显示一个气泡；点击打开浏览器浮层并激活最近绑定
// 的页签。绑定/解绑即时生效；只读交集（绑定 store ∩ 存活页签），不新增数据链。
// 视觉对齐 StatusCapsule 触发器（圆角胶囊、outline），但它不是 Popover——单击即跳转。

export function BrowserBindingCapsule({
  workspacePath,
  workspaceIdentity,
  sessionId,
}: {
  workspacePath?: string;
  workspaceIdentity?: string;
  sessionId?: string | null;
}) {
  const { intl } = useZCodeIntl();
  const workspaceKey = workspaceIdentity?.trim() || workspacePath;
  const bindings = useSessionBrowserBindings(workspaceKey ?? null, sessionId ?? null);
  if (!sessionId || bindings.length === 0) return null;
  const tooltip = formatSessionBindingTooltip(bindings, intl);
  return (
    <button
      type="button"
      data-testid="browser-binding-capsule"
      data-browser-bound-count={bindings.length}
      title={tooltip}
      aria-label={tooltip}
      onClick={() => {
        openBrowserSurfacePanel(bindings[0]?.tabId);
      }}
      className="inline-flex h-8 min-w-0 max-w-64 shrink-0 items-center gap-1.5 rounded-full border-[0.5px] border-input-border bg-input bg-clip-border pl-2 pr-2.5 text-ui-base shadow-(--shadow-composer-soft) backdrop-blur-md hover:bg-surface-hover"
    >
      <Link2Icon className="size-4 shrink-0" />
      <span data-capsule-label className="min-w-0 truncate">
        {intl.formatMessage({ id: "browser.bindingCapsule" })}
      </span>
      {bindings.length > 1 ? (
        <span data-status-capsule-secondary className="shrink-0 text-foreground-subtle">
          {bindings.length}
        </span>
      ) : null}
    </button>
  );
}
