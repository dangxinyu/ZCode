import {
  Activity,
  Bot,
  BookOpen,
  Clock,
  FileText,
  Folder,
  ListTree,
  Puzzle,
  SquareTerminal,
  Star,
  Tag,
  Wrench,
  type LucideIcon,
} from "lucide-react";
import { EXTENSION_PANEL_ICONS, type ExtensionPanelIcon } from "@zcode/shared";

// 区块 3：图标入口槽位（sidebar-item / header-action）的宿主图标映射。
// 插件清单 `icon` 声明 shared EXTENSION_PANEL_ICONS 的 id；词表外 id 回退 puzzle，
// 不拒载面板（清单校验只管格式，spec：header-action 设计决策）。

const ICON_COMPONENTS: Record<ExtensionPanelIcon, LucideIcon> = {
  puzzle: Puzzle,
  note: FileText,
  folder: Folder,
  terminal: SquareTerminal,
  star: Star,
  clock: Clock,
  wrench: Wrench,
  book: BookOpen,
  list: ListTree,
  bot: Bot,
  activity: Activity,
  tag: Tag,
};

function resolveExtensionPanelIcon(icon: string | undefined): LucideIcon {
  if (icon && (EXTENSION_PANEL_ICONS as readonly string[]).includes(icon)) {
    return ICON_COMPONENTS[icon as ExtensionPanelIcon];
  }
  return Puzzle;
}

export function ExtensionPanelGlyph({
  icon,
  className,
}: {
  icon: string | undefined;
  className?: string;
}) {
  const IconComponent = resolveExtensionPanelIcon(icon);
  return <IconComponent className={className} aria-hidden="true" />;
}
