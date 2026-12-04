import { useEffect, useRef, useState, type RefObject } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import type { IPluginManagementService } from "@zcode/services";
import { Button } from "@/components/ui/button.js";
import { cn } from "@/components/lib/utils.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { ExtensionPanelContainer } from "@/extensionPanels/ExtensionPanelContainer.js";
import { useWorkspaceServicesResolution } from "@/hooks/useWorkspaceServices.js";
import { useExtensionPanels } from "@/hooks/useExtensionPanels.js";
import {
  extensionPanelSessionKey,
  resolveVisibleExtensionSessionPanels,
  useEffectiveExtensionPanelHidden,
} from "@/extensionPanels/extensionPanelSessionStore.js";
import { extensionPanelPageKey } from "@/extensionPanels/extensionPanelPageStore.js";

// 区块 3（第三批）：会话左右留白挂件轨（session-left-rail / session-right-rail）。
// 这是唯一「常驻内容」形态的槽位：宽屏（≥1280px）时在会话列左右各占一条 240px 竖轨
// （占真实布局宽度，会话列让位，不盖内容），堆叠该槽位声明的沙箱面板；
// 窄屏 / 移动端由 CSS 媒体查询隐藏（空间不存在，不挤内容）。可整轨折叠为 24px。
// 区块 4 懒挂载：轨被 CSS 隐藏（<1280px）时不挂 iframe——每个面板 iframe 是真实内存，
// 窄桌面 / 手机 Web 上不该为看不见的轨常驻 N 个 iframe。轨首次被布局为可见后才挂载
// （IntersectionObserver；宽屏首屏即命中，行为不变）。不用 matchMedia：部分宿主不派发
// resize / matchMedia 事件（见下方注释）。

export function ExtensionSessionRail({
  side,
  workspacePath,
  workspaceIdentity,
  sessionId,
}: {
  side: "left" | "right";
  workspacePath: string;
  workspaceIdentity?: string;
  /** 当前会话 id（null = 新建会话草稿视图）：scope 裁决与会话级开关分键都用它。 */
  sessionId: string | null;
}) {
  const { intl } = useZCodeIntl();
  const location = side === "left" ? "session-left-rail" : "session-right-rail";
  const items = useExtensionPanels(location);
  const sessionKey = extensionPanelSessionKey(workspacePath, workspaceIdentity, sessionId);
  // 生效的关闭集合：会话自己保存过用会话的，否则用全局基线。
  const hiddenPanels = useEffectiveExtensionPanelHidden(sessionKey);
  const [collapsed, setCollapsed] = useState(false);
  const laidOutRef = useRef<HTMLDivElement | null>(null);
  const laidOut = useLaidOutOnce(laidOutRef);
  const targetServiceResolution = useWorkspaceServicesResolution(
    workspacePath ?? undefined,
    undefined,
    workspaceIdentity,
  );

  // 两层裁决：scope（session 仅真实会话 / draft 仅草稿 / always 两者）+ 会话级开关
  // （顶部 Dock；含 exclusive 槽位互斥，裁决唯一事实源 = resolveVisibleExtensionSessionPanels）。
  const scopedItems = items.filter(
    (item) =>
      item.scope === "always" ||
      (item.scope === "session" && sessionId !== null) ||
      (item.scope === "draft" && sessionId === null),
  );
  const visible = resolveVisibleExtensionSessionPanels(scopedItems, hiddenPanels);
  const visibleItems = scopedItems.filter((item) =>
    visible.has(extensionPanelPageKey(item.pluginId, item.panelId)),
  );
  if (visibleItems.length === 0 || !workspacePath) return null;
  const pluginService: IPluginManagementService =
    targetServiceResolution.services.pluginManagementService;
  return (
    <aside
      ref={laidOutRef}
      className={cn(
        // 占真实布局宽度（面板内容填进会话区两侧的空白，不开辟带边线/底色的独立区域）；
        // 折叠态收成 24px 空白，仅保留展开按钮。窄屏隐藏走 CSS 媒体查询而非 JS 视口状态：
        // 部分宿主（内嵌浏览器 CDP 改视口）不派发 resize / matchMedia 事件，JS 判断会锁死。
        "relative hidden min-[1280px]:flex shrink-0 flex-col",
        collapsed ? "w-6" : "w-60",
      )}
      data-testid={`extension-session-rail-${side}`}
    >
      {/* 折叠按钮放轨底：顶部留给桌面端窗口控制（mac 红绿灯 / Windows 窗控）。 */}
      <div className="mt-auto flex h-6 shrink-0 items-center px-1">
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={intl.formatMessage({ id: "extensionPanels.toggleRail" })}
          onClick={() => setCollapsed((value) => !value)}
        >
          {side === "left" ? (
            <ChevronLeft
              className={cn("size-3.5 transition-transform", collapsed && "rotate-180")}
            />
          ) : (
            <ChevronRight
              className={cn("size-3.5 transition-transform", collapsed && "rotate-180")}
            />
          )}
        </Button>
      </div>
      {!collapsed && laidOut ? (
        // 会话头部已横贯全宽（WorkspaceShellLayout 中头部在布局行之上），轨与内容同起于
        // 头部下沿——轨整条贴边，不留空带；底部留出按钮条。
        <div className="absolute inset-x-0 bottom-6 top-0 flex flex-col divide-y divide-border/50">
          {visibleItems.map((item) => (
            <div
              key={`${item.pluginId}::${item.panelId}`}
              className="min-h-0 flex-1 overflow-hidden"
              data-testid={`extension-session-rail-${side}-item`}
            >
              <ExtensionPanelContainer
                pluginId={item.pluginId}
                pluginName={item.pluginName}
                panelId={item.panelId}
                title={item.title}
                entry={item.entry}
                permissions={item.permissions}
                rootPath={item.rootPath}
                workspacePath={workspacePath}
                workspaceIdentity={workspaceIdentity}
                pluginService={pluginService}
              />
            </div>
          ))}
        </div>
      ) : null}
    </aside>
  );
}

/** 元素首次被布局为可见（非 display:none、有尺寸）后恒为 true；无 IntersectionObserver 的环境直接 true。 */
function useLaidOutOnce(ref: RefObject<HTMLElement | null>): boolean {
  const [laidOut, setLaidOut] = useState(() => typeof IntersectionObserver === "undefined");
  useEffect(() => {
    if (laidOut || typeof IntersectionObserver === "undefined") return;
    const element = ref.current;
    if (!element) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting && entry.target === element)) {
        setLaidOut(true);
        observer.disconnect();
      }
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [laidOut, ref]);
  return laidOut;
}
