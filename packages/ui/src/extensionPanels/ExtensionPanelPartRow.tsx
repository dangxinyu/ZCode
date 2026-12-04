import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import { Switch } from "@/components/ui/switch.js";
import type { ExtensionPanelMountPointId } from "@zcode/shared";
import { ExtensionPanelGlyph } from "@/extensionPanels/extensionPanelIcons.js";

// 区块 3：插件「界面部件」行（顶部 Dock 悬停面板与设置页共用，用户拍板）。
// 一行 = 部件图标 + 部件名 + 位置名 + 位置示意图 + 开关。作用域（全局 / 会话）由调用方
// 通过 checked / onCheckedChange 决定，本组件不碰状态。

type Rect = {
  top?: string;
  bottom?: string;
  left?: string;
  right?: string;
  width: string;
  height: string;
};

/**
 * 各槽位在布局图上的高亮块（百分比定位）。图意：左窄列 = 侧栏，顶部细条 = 标题栏，
 * 右下大块 = 主区；设置页相关槽位的主区画一张横向卡片以示区分。
 */
const HIGHLIGHTS: Record<string, Rect> = {
  // 主区右缘竖条（标题栏以下）。
  "side-pane": { top: "30%", right: "6%", width: "14%", height: "64%" },
  // 侧栏中部一行。
  "sidebar-item": { top: "44%", left: "6%", width: "22%", height: "14%" },
  // 标题栏右端的小方块。
  "header-action": { top: "7%", right: "8%", width: "10%", height: "13%" },
  // 主区内的一张横向卡片。
  "settings-section": { top: "52%", left: "38%", width: "52%", height: "34%" },
  // 侧栏靠上一行（上方有分隔线）。
  "settings-nav-item": { top: "70%", left: "6%", width: "22%", height: "12%" },
  // 主区中部偏左的一张小窗（新建任务页与会话页都有，可在页面上拖动）。
  floating: { top: "18%", left: "46%", width: "22%", height: "32%" },
  // 侧栏最上 / 最下的小方块。
  "sidebar-top-action": { top: "7%", left: "10%", width: "14%", height: "12%" },
  "sidebar-bottom-action": { bottom: "7%", left: "6%", width: "22%", height: "14%" },
};

/** 设置页类槽位：主区画一张卡片轮廓，和普通会话视图区分。 */
const SETTINGS_LIKE = new Set(["settings-section", "settings-nav-item"]);

/** 位置示意图：一张小应用布局图，高亮该部件所在区域（形状 + 位置共同区分槽位）。 */
function ExtensionPanelPartLocationPreview({ location }: { location: ExtensionPanelMountPointId }) {
  const rect = HIGHLIGHTS[location];
  const isDraftView = location === "draft-capsule" || location === "draft-shortcut";
  return (
    <span
      aria-hidden="true"
      data-part-location={location}
      className="relative inline-block h-9 w-14 shrink-0 overflow-hidden rounded-[6px] border border-border bg-surface"
    >
      {/* 侧栏列（左）与标题栏（上）的淡色底，交代图的含义；新建任务页是居中的空页面，另画版式。 */}
      {isDraftView ? (
        <>
          {/* 问候语一行 + 输入框 */}
          <span className="absolute left-[30%] top-[22%] h-[5%] w-[40%] rounded-[2px] bg-foreground/15" />
          <span className="absolute left-[20%] top-[42%] h-[30%] w-[60%] rounded-[3px] border border-border" />
        </>
      ) : (
        <>
          <span className="absolute inset-y-0 left-0 w-[34%] border-r border-border/70 bg-foreground/10" />
          <span className="absolute inset-x-0 top-0 h-[24%] border-b border-border/70 bg-foreground/10" />
        </>
      )}
      {isDraftView ? (
        // 问候语与输入框之间的胶囊 / 输入框下方的芯片。
        <span
          className="absolute rounded-[3px] bg-primary"
          style={
            location === "draft-capsule"
              ? { top: "31%", left: "38%", width: "24%", height: "9%" }
              : { bottom: "7%", left: "37%", width: "26%", height: "10%" }
          }
        />
      ) : null}
      {!isDraftView && SETTINGS_LIKE.has(location) ? (
        <span className="absolute left-[42%] top-[36%] h-[62%] w-[52%] rounded-[2px] border border-border" />
      ) : null}
      {!isDraftView && rect ? (
        <span
          className="absolute rounded-[2px] bg-primary shadow-[0_0_0_1px_color-mix(in_oklab,var(--color-primary)_55%,transparent)]"
          style={{
            top: rect.top,
            bottom: rect.bottom,
            left: rect.left,
            right: rect.right,
            width: rect.width,
            height: rect.height,
          }}
        />
      ) : null}
      {location === "composer-strip" ? (
        <span className="absolute bottom-[8%] left-1/2 h-[14%] w-[36%] -translate-x-1/2 rounded-full bg-primary" />
      ) : null}
      {location === "session-left-rail" ? (
        <span className="absolute bottom-[8%] left-[38%] h-[64%] w-[9%] rounded-[2px] bg-primary" />
      ) : null}
      {location === "session-right-rail" ? (
        <span className="absolute bottom-[8%] right-[24%] h-[64%] w-[9%] rounded-[2px] bg-primary" />
      ) : null}
    </span>
  );
}

export function ExtensionPanelPartRow({
  icon,
  title,
  location,
  visible,
  onCheckedChange,
  testId,
  panelId,
}: {
  icon?: string;
  title: string;
  location: ExtensionPanelMountPointId;
  visible: boolean;
  onCheckedChange: (visible: boolean) => void;
  testId?: string;
  /** 部件（面板）id，便于定位与测试。 */
  panelId?: string;
}) {
  const { intl } = useZCodeIntl();
  const locationLabel = intl.formatMessage({
    id: `extensionPanels.location.${location}` as "extensionPanels.location.session-left-rail",
  });
  return (
    <li
      data-testid={testId}
      data-panel-id={panelId}
      data-visible={visible ? "true" : "false"}
      className="flex items-center gap-2 rounded-lg px-1.5 py-1 hover:bg-surface-hover"
    >
      <ExtensionPanelGlyph icon={icon} className="size-3.5 shrink-0" />
      {/* 部件名完整显示：窄容器下折行，不截断（用户拍板）。 */}
      <span className="min-w-0 flex-1 text-ui-base leading-tight break-words">{title}</span>
      <span className="shrink-0 text-ui-caption text-foreground-subtle">{locationLabel}</span>
      <ExtensionPanelPartLocationPreview location={location} />
      <Switch size="xs" checked={visible} aria-label={title} onCheckedChange={onCheckedChange} />
    </li>
  );
}
