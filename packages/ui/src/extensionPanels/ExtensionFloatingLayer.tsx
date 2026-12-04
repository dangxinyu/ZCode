import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { ChevronDown } from "lucide-react";
import type { IPluginManagementService } from "@zcode/services";
import { Button } from "@/components/ui/button.js";
import { cn } from "@/components/lib/utils.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { ExtensionPanelContainer } from "@/extensionPanels/ExtensionPanelContainer.js";
import { ExtensionPluginLogo } from "@/extensionPanels/ExtensionPluginLogo.js";
import { extensionPanelPageKey } from "@/extensionPanels/extensionPanelPageStore.js";
import {
  FLOATING_WINDOW_TITLE_HEIGHT,
  isCompleteFloatingRect,
  resolveFloatingWindowRect,
  useExtensionFloatingWindowStore,
  type ExtensionFloatingRect,
} from "@/extensionPanels/extensionFloatingWindowStore.js";
import { type ExtensionPanelProjection, useExtensionPanels } from "@/hooks/useExtensionPanels.js";
import { useWorkspaceServicesResolution } from "@/hooks/useWorkspaceServices.js";
import { ExtensionBareFloatingPanel } from "@/extensionPanels/ExtensionBareFloatingPanel.js";
import { useVisibleFloatingPanels } from "@/extensionPanels/extensionFloatingVisibility.js";

// 区块 3：新建任务页悬浮窗槽位（floating）。叠在会话区之上、不占布局；
// 每个面板一个独立小窗：标题栏拖动、右 / 下 / 右下角拉伸、可折叠、位置尺寸记忆。
// 多个悬浮窗允许重叠（用户拍板：允许堆叠），点击哪个哪个在上。

const DEFAULT_WIDTH = 280;
const DEFAULT_HEIGHT = 220;
/** 多个悬浮窗缺省位置的阶梯偏移。 */
const CASCADE_STEP = 24;
const CASCADE_MARGIN = 48;

type GestureKind = "move" | "resize-e" | "resize-s" | "resize-se";

/** 指针捕获：指针已抬起 / 被取消时 setPointerCapture 会抛 NotFoundError，这里吞掉（拖动已无意义）。 */
function capturePointer(target: EventTarget & Element, pointerId: number): void {
  try {
    target.setPointerCapture(pointerId);
  } catch {
    // 指针已不存在，后续 move / up 不会再来。
  }
}

function releasePointer(target: EventTarget & Element, pointerId: number): void {
  if (!target.hasPointerCapture(pointerId)) return;
  target.releasePointerCapture(pointerId);
}

interface Gesture {
  kind: GestureKind;
  pointerX: number;
  pointerY: number;
  start: ExtensionFloatingRect;
}

export function ExtensionFloatingLayer({
  workspacePath,
  workspaceIdentity,
  sessionId,
}: {
  workspacePath: string;
  workspaceIdentity?: string;
  /** 传入 = 会话视图（实例会话级）；不传 = 新建任务页（实例全局，按工作区）。 */
  sessionId?: string | null;
}) {
  // scope 在这个槽位有实际意义：两个页面共用同一槽位，由宿主按视图过滤。
  // 开关按视图选层：新建任务页看全局开关，会话内走会话层（可在顶部 Dock 里按会话单独开关）。
  const items = useVisibleFloatingPanels(
    useExtensionPanels("floating"),
    sessionId,
    workspacePath,
    workspaceIdentity,
  );
  const targetServiceResolution = useWorkspaceServicesResolution(
    workspacePath,
    undefined,
    workspaceIdentity,
  );
  const boundsRef = useRef<HTMLDivElement | null>(null);
  const [bounds, setBounds] = useState({ width: 0, height: 0 });
  // 点击置顶的顺序：key 越靠后越在上层。
  const [order, setOrder] = useState<string[]>([]);
  const bringToFront = useCallback((key: string) => {
    setOrder((prev) => [...prev.filter((item) => item !== key), key]);
  }, []);

  useEffect(() => {
    const node = boundsRef.current;
    if (!node) return;
    const update = () => setBounds({ width: node.clientWidth, height: node.clientHeight });
    update();
    if (typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", update);
      return () => window.removeEventListener("resize", update);
    }
    const observer = new ResizeObserver(update);
    observer.observe(node);
    return () => observer.disconnect();
    // 修复依据：插件列表异步到达，容器节点首次挂载时还不存在（items 为空直接 return null）；
    // 只在首次跑一次会让尺寸永远停在 0，缺省位置全部落到左上角。容器出现时必须重新测量。
  }, [items.length > 0]);

  if (items.length === 0 || !workspacePath) return null;
  const pluginService: IPluginManagementService =
    targetServiceResolution.services.pluginManagementService;
  return (
    <div
      ref={boundsRef}
      data-testid="extension-floating-layer"
      // z-30：输入框卡片也是 z-20 且在 DOM 中更靠后，同为 z-20 时便签下半截会被输入框盖住、
      // 点不到（实测确认删除的按钮正好压在输入框上）。仍低于拖放遮罩（z-50）。
      className="pointer-events-none absolute inset-0 z-30"
    >
      {items
        .filter((item) => item.appearance !== "bare")
        .map((item, index) => {
          const key = extensionPanelPageKey(item.pluginId, item.panelId);
          return (
            <ExtensionFloatingWindow
              key={key}
              item={item}
              index={index}
              bounds={bounds}
              zIndex={order.indexOf(key) + 1}
              onBringToFront={() => bringToFront(key)}
              workspacePath={workspacePath}
              workspaceIdentity={workspaceIdentity}
              pluginService={pluginService}
            />
          );
        })}
      {/* 无边框实例排在窗口型之后：同层级时 DOM 靠后者在上，便签始终盖在窗口上。 */}
      {items
        .filter((item) => item.appearance === "bare")
        .map((item) => (
          <ExtensionBareFloatingPanel
            key={extensionPanelPageKey(item.pluginId, item.panelId)}
            item={item}
            bounds={bounds}
            workspacePath={workspacePath}
            workspaceIdentity={workspaceIdentity}
            sessionId={sessionId}
            pluginService={pluginService}
          />
        ))}
    </div>
  );
}

function ExtensionFloatingWindow({
  item,
  index,
  bounds,
  zIndex,
  onBringToFront,
  workspacePath,
  workspaceIdentity,
  pluginService,
}: {
  item: ExtensionPanelProjection;
  index: number;
  bounds: { width: number; height: number };
  zIndex: number;
  onBringToFront: () => void;
  workspacePath: string;
  workspaceIdentity?: string;
  pluginService: IPluginManagementService;
}) {
  const { intl } = useZCodeIntl();
  const key = extensionPanelPageKey(item.pluginId, item.panelId);
  const storedRect = useExtensionFloatingWindowStore((state) => state.rects[key]);
  const setRect = useExtensionFloatingWindowStore((state) => state.setRect);
  const gestureRef = useRef<Gesture | null>(null);
  const latestRectRef = useRef<ExtensionFloatingRect | null>(null);
  const [liveRect, setLiveRect] = useState<ExtensionFloatingRect | null>(null);
  const [interacting, setInteracting] = useState(false);

  const baseRect: ExtensionFloatingRect = isCompleteFloatingRect(storedRect)
    ? storedRect
    : {
        x: Math.max(0, bounds.width - DEFAULT_WIDTH - CASCADE_MARGIN - index * CASCADE_STEP),
        y: CASCADE_STEP * (index + 1),
        width: DEFAULT_WIDTH,
        height: DEFAULT_HEIGHT,
      };
  const rect = liveRect ?? baseRect;
  const collapsed = rect.collapsed === true;
  const visibleHeight = collapsed ? FLOATING_WINDOW_TITLE_HEIGHT : rect.height;

  const handlePointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>, kind: GestureKind) => {
      event.preventDefault();
      event.stopPropagation();
      onBringToFront();
      gestureRef.current = {
        kind,
        pointerX: event.clientX,
        pointerY: event.clientY,
        start: rect,
      };
      capturePointer(event.currentTarget, event.pointerId);
      setInteracting(true);
    },
    [onBringToFront, rect],
  );

  const handlePointerMove = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      const gesture = gestureRef.current;
      if (!gesture) return;
      const next = resolveFloatingWindowRect(
        gesture.start,
        gesture.kind,
        event.clientX - gesture.pointerX,
        event.clientY - gesture.pointerY,
        bounds,
        gesture.start.collapsed === true ? FLOATING_WINDOW_TITLE_HEIGHT : gesture.start.height,
      );
      latestRectRef.current = next;
      setLiveRect(next);
    },
    [bounds],
  );

  const handlePointerUp = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      const gesture = gestureRef.current;
      if (!gesture) return;
      gestureRef.current = null;
      releasePointer(event.currentTarget, event.pointerId);
      setInteracting(false);
      setRect(key, latestRectRef.current ?? gesture.start);
      latestRectRef.current = null;
      setLiveRect(null);
    },
    [key, setRect],
  );

  // 记忆的位置在容器变小后可能越界：每帧按当前容器夹回（不改写记忆值，拖动时才落盘）。
  const x = Math.min(Math.max(0, rect.x), Math.max(0, bounds.width - rect.width));
  const y = Math.min(Math.max(0, rect.y), Math.max(0, bounds.height - visibleHeight));

  const resizeHandle = "absolute z-10 touch-none select-none";

  return (
    <section
      data-testid="extension-floating-window"
      data-panel-id={key}
      data-interacting={interacting ? "true" : "false"}
      className="pointer-events-auto absolute flex flex-col overflow-hidden rounded-lg border border-border bg-surface shadow-lg"
      style={{ left: x, top: y, width: rect.width, height: visibleHeight, zIndex }}
      onPointerDownCapture={onBringToFront}
    >
      {/* 标题栏 = 拖动把手。 */}
      <div
        data-testid="extension-floating-titlebar"
        onPointerDown={(event) => handlePointerDown(event, "move")}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        className={cn(
          "flex h-7 shrink-0 cursor-move touch-none items-center gap-1.5 border-b border-border/60 px-2",
          collapsed && "border-b-0",
        )}
      >
        <ExtensionPluginLogo
          pluginId={item.pluginId}
          logo={item.logo}
          icon={item.icon}
          workspacePath={workspacePath}
          workspaceIdentity={workspaceIdentity}
          pluginService={pluginService}
          className="size-3.5"
        />
        <span className="min-w-0 flex-1 truncate text-ui-caption select-none">{item.title}</span>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={intl.formatMessage({ id: "extensionPanels.floatingToggleCollapse" })}
          aria-expanded={!collapsed}
          data-testid="extension-floating-collapse"
          onPointerDown={(event) => event.stopPropagation()}
          onClick={() => setRect(key, { ...rect, collapsed: !collapsed })}
          className="-mr-1 size-5"
        >
          <ChevronDown className={cn("size-3.5 transition-transform", collapsed && "rotate-180")} />
        </Button>
      </div>
      {collapsed ? null : (
        <div className={cn("relative min-h-0 flex-1", interacting && "pointer-events-none")}>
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
          {/* 拖动 / 拉伸期间的指针屏蔽层：沙箱 iframe 会吞掉指针事件，不挡住拖动就断。 */}
          {interacting ? <div className="absolute inset-0" /> : null}
        </div>
      )}
      {collapsed ? null : (
        <>
          <div
            data-testid="extension-floating-resize-e"
            onPointerDown={(event) => handlePointerDown(event, "resize-e")}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerUp}
            className={cn(resizeHandle, "inset-y-0 right-0 w-1.5 cursor-ew-resize")}
          />
          <div
            data-testid="extension-floating-resize-s"
            onPointerDown={(event) => handlePointerDown(event, "resize-s")}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerUp}
            className={cn(resizeHandle, "inset-x-0 bottom-0 h-1.5 cursor-ns-resize")}
          />
          <div
            data-testid="extension-floating-resize-se"
            onPointerDown={(event) => handlePointerDown(event, "resize-se")}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerUp}
            className={cn(
              resizeHandle,
              "bottom-0 right-0 size-3 cursor-nwse-resize rounded-tl bg-border/40",
            )}
          />
        </>
      )}
    </section>
  );
}
