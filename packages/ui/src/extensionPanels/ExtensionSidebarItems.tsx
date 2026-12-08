import { useCallback, useRef, useState, type ReactNode } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import { type ExtensionUiPermission } from "@zcode/shared";
import { Button } from "@/components/ui/button.js";
import { ScrollFadeViewport } from "@/components/ui/scroll-fade-viewport.js";
import { cn } from "@/components/lib/utils.js";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { useExtensionPanelHydration } from "@/hooks/useExtensionPanelHydration.js";
import { useExtensionPanels } from "@/hooks/useExtensionPanels.js";
import { ExtensionPanelGlyph } from "@/extensionPanels/extensionPanelIcons.js";
import {
  extensionPanelPageKey,
  useExtensionPanelPageStore,
} from "@/extensionPanels/extensionPanelPageStore.js";

// 区块 3：左侧主导航插件条目（sidebar-item 槽位）与导航区分隔线。
// 条目以普通导航按钮形态排在导航流末尾（无框、无独立区域）。条目下方一条 1px 细线：
// 按住上下拖动调整**整个导航区**（新建任务…知识库 + 插件条目）的可见高度——往上收，
// 底部的按钮/条目滚进折叠区，最远收到「搜索」下方（保留上两个条目：新建任务、
// 新建编排任务）；往下放，任务列表被推下去。零插件时线常驻可拖。高度 localStorage 记忆。

// 实测几何（Web 1440×900，2026-12-03）：滚动区顶边距侧栏顶 63px，「搜索」底边 164px，
// 差 101px → 取 104 让线恰好停在「搜索」下方（用户箭头位置）。136 会多露出「自动化」。
const MIN_HEIGHT_PX = 104;
/**
 * 高度记忆键。**调上下界 / 步长等参数时不要再换键**——换键等于把用户拖好的位置抹掉、
 * 回到默认全展开（v2 → v3 时发生过）。参数变化只需在读取时按当前上下界裁剪。
 * 旧版本的键仅作读取回退，用来找回换键前用户拖到的位置。
 */
const HEIGHT_STORAGE_KEY = "zcode-extension-sidebar-items-height-v3";
const LEGACY_HEIGHT_STORAGE_KEYS = [
  "zcode-extension-sidebar-items-height-v2",
  "zcode-extension-sidebar-items-height",
] as const;
const RESIZE_STEP_PX = 16;

/**
 * 高度上限 = max(240px, 视口高的 60%)：导航区若不设上限，会把下方任务列表整个推出屏幕。
 * 仅在拖动 / 键盘调整时用 JS 计算；渲染时的上限由同名 CSS 规则实时套用。
 */
function resolveMaxHeightPx(): number {
  if (typeof window === "undefined") return 720;
  return Math.max(240, Math.floor(window.innerHeight * 0.6));
}

function readPersistedHeight(): number | null {
  try {
    // 依次读当前键与旧版键；任何正数都认，只按当前上下界裁剪（旧参数下拖到的位置不丢弃）。
    for (const key of [HEIGHT_STORAGE_KEY, ...LEGACY_HEIGHT_STORAGE_KEYS]) {
      const raw = localStorage.getItem(key);
      if (!raw) continue;
      const parsed = Number(raw);
      if (!Number.isFinite(parsed) || parsed <= 0) continue;
      // 这里只兜底下界；上界不在读取时套用——初始化瞬间视口可能还没就绪（实测内嵌浏览器
      // 刷新时 innerHeight 很小），此时按视口裁剪会把记忆值永久改小。上界在渲染时临时套用。
      return Math.max(MIN_HEIGHT_PX, parsed);
    }
    return null;
  } catch {
    return null;
  }
}

export function ExtensionSidebarItems({
  workspacePath,
  workspaceIdentity,
  children,
}: {
  workspacePath: string;
  workspaceIdentity?: string;
  /** 被这条线管理的导航内容（固定导航按钮）；缺省时只管理插件条目自身。 */
  children?: ReactNode;
}) {
  const { intl } = useZCodeIntl();
  useExtensionPanelHydration({ workspacePath, workspaceIdentity });
  const items = useExtensionPanels("sidebar-item");
  const active = useExtensionPanelPageStore((state) => state.active);
  const open = useExtensionPanelPageStore((state) => state.open);
  const close = useExtensionPanelPageStore((state) => state.close);
  // null = 未拖过：线保持在内容自然高度，不预设任何初始高度。
  const [heightPx, setHeightPx] = useState<number | null>(readPersistedHeight);
  const [isDragging, setIsDragging] = useState(false);
  const dragStartRef = useRef<{ pointerY: number; startHeight: number } | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);

  /** 拖动起点 = 当前可见高度；未拖过时实测内容自然高度。 */
  const resolveStartHeight = useCallback((): number => {
    if (heightPx !== null) return heightPx;
    return Math.max(MIN_HEIGHT_PX, contentRef.current?.scrollHeight ?? MIN_HEIGHT_PX);
  }, [heightPx]);

  const persist = useCallback((height: number) => {
    try {
      localStorage.setItem(HEIGHT_STORAGE_KEY, String(height));
    } catch {
      // 隐私模式等 localStorage 不可用场景：本次会话内仍生效，不记忆即可。
    }
  }, []);

  const handlePointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      event.preventDefault();
      dragStartRef.current = {
        pointerY: event.clientY,
        startHeight: resolveStartHeight(),
      };
      event.currentTarget.setPointerCapture(event.pointerId);
      setIsDragging(true);
    },
    [resolveStartHeight],
  );

  const clamp = useCallback(
    (value: number): number => Math.min(resolveMaxHeightPx(), Math.max(MIN_HEIGHT_PX, value)),
    [],
  );

  const handlePointerMove = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      const dragStart = dragStartRef.current;
      if (!dragStart) return;
      setHeightPx(clamp(dragStart.startHeight + (event.clientY - dragStart.pointerY)));
    },
    [clamp],
  );

  const handlePointerUp = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      dragStartRef.current = null;
      event.currentTarget.releasePointerCapture(event.pointerId);
      setIsDragging(false);
      setHeightPx((height) => {
        if (height !== null) persist(height);
        return height;
      });
    },
    [persist],
  );

  const handleKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
      event.preventDefault();
      const next = clamp(
        resolveStartHeight() + (event.key === "ArrowUp" ? -RESIZE_STEP_PX : RESIZE_STEP_PX),
      );
      persist(next);
      setHeightPx(next);
    },
    [clamp, persist, resolveStartHeight],
  );

  // 记忆值只兜底下界；视口上限交给 CSS（max-height: max(240px, 60vh)）实时计算——不用 JS 读
  // innerHeight：首帧视口可能未就绪且其后变化不触发重渲染，JS 算出的上限会卡在首帧的值。
  const visibleHeightPx = heightPx === null ? null : Math.max(MIN_HEIGHT_PX, heightPx);

  return (
    <div className="flex flex-col" data-testid="extension-sidebar-items">
      <ScrollFadeViewport
        ref={contentRef}
        className={cn(
          "flex-col gap-1",
          visibleHeightPx !== null && "max-h-[max(240px,60vh)] overflow-y-auto pr-0.5",
        )}
        style={
          visibleHeightPx !== null ? { flex: "0 0 auto", height: visibleHeightPx } : undefined
        }
      >
        {children}
        {items.map((item) => {
          const key = extensionPanelPageKey(item.pluginId, item.panelId);
          const isActive = active?.key === key;
          return (
            <Button
              key={key}
              variant="ghost"
              onClick={() => {
                if (isActive) {
                  close();
                  return;
                }
                open({
                  pluginId: item.pluginId,
                  pluginName: item.pluginName,
                  panelId: item.panelId,
                  title: item.title,
                  entry: item.entry,
                  permissions: item.permissions as readonly ExtensionUiPermission[],
                  rootPath: item.rootPath,
                  icon: item.icon,
                  kind: item.kind,
                });
              }}
              data-icon="inline-start"
              data-testid="extension-sidebar-item"
              data-plugin-id={item.pluginId}
              size="lg"
              aria-pressed={isActive}
              aria-label={item.title}
              title={item.title}
              className={cn(
                "w-full shrink-0 justify-start gap-2 text-foreground hover:bg-surface-hover hover:text-foreground",
                isActive && "bg-selected text-foreground",
              )}
            >
              <ExtensionPanelGlyph icon={item.icon} className="size-4" />
              {item.title}
            </Button>
          );
        })}
      </ScrollFadeViewport>
      {/* 把手：视线只是右侧一小段（通栏细线看着像区块分割线），命中区横贯整行、上下各留 ~7px；拖动 = 调整上方导航区的可见高度。 */}
      <div
        role="separator"
        aria-orientation="horizontal"
        aria-label={intl.formatMessage({
          id: "extensionPanels.resizeSidebarItems",
        })}
        tabIndex={0}
        data-testid="extension-sidebar-items-resizer"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onKeyDown={handleKeyDown}
        className="-my-1 group flex h-4 cursor-row-resize items-center justify-end"
      >
        <div
          className={cn(
            "mr-2 h-px w-8 rounded-full bg-border/50 transition-colors",
            "group-hover:bg-border group-focus-visible:bg-border",
            isDragging && "bg-selected",
          )}
        />
      </div>
    </div>
  );
}
