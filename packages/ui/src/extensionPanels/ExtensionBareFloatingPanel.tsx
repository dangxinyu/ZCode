import { useEffect, useRef } from "react";
import type { IPluginManagementService } from "@zcode/services";
import type { ExtensionPanelProjection } from "@/hooks/useExtensionPanels.js";
import { ExtensionPanelContainer } from "@/extensionPanels/ExtensionPanelContainer.js";
import {
  clampFloatingInstance,
  extensionFloatingOwnerKey,
  extensionFloatingPanelKey,
  extensionFloatingScopeKey,
  FLOATING_INSTANCE_DESELECT_FRAME,
  FLOATING_INSTANCE_FOCUS_EVENT,
  floatingInstanceFocusEvents,
  registerFloatingBarePanel,
  unregisterFloatingBarePanel,
  useExtensionFloatingInstanceStore,
} from "@/extensionPanels/extensionFloatingInstanceStore.js";

/**
 * 无边框悬浮部件（appearance=bare）：自身不渲染任何外壳，只按实例仓库里的列表渲染实例文档。
 * 挂载期间登记在册——桥的 open / close / move 只对登记在册的部件生效。
 */
export function ExtensionBareFloatingPanel({
  item,
  bounds,
  workspacePath,
  workspaceIdentity,
  sessionId,
  pluginService,
}: {
  item: ExtensionPanelProjection;
  bounds: { width: number; height: number };
  sessionId?: string | null;
  workspacePath: string;
  workspaceIdentity?: string;
  pluginService: IPluginManagementService;
}) {
  const storeKey = extensionFloatingPanelKey(
    extensionFloatingOwnerKey(
      extensionFloatingScopeKey(workspacePath, workspaceIdentity),
      sessionId,
    ),
    item.pluginId,
    item.panelId,
  );
  const instances = useExtensionFloatingInstanceStore((state) => state.panels[storeKey]);
  const focusedId = useExtensionFloatingInstanceStore((state) => state.focused[storeKey]);
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    registerFloatingBarePanel(storeKey);
    return () => unregisterFloatingBarePanel(storeKey);
  }, [storeKey]);

  // 选中态广播（选中 = 显示拉伸方块）：点到页面别处 → 全部取消；某张被按下置顶 → 其余取消。
  // 宿主文档收不到 iframe 内的指针事件，所以两条都由这里显式发消息给实例文档。
  useEffect(() => {
    const deselectAll = () => {
      for (const frame of rootRef.current?.querySelectorAll("iframe") ?? []) {
        frame.contentWindow?.postMessage(FLOATING_INSTANCE_DESELECT_FRAME, "*");
      }
    };
    const handleFocus = (event: Event) => {
      const { id } = (event as CustomEvent<{ key: string; id: string }>).detail;
      if ((event as CustomEvent<{ key: string }>).detail.key !== storeKey) return;
      for (const node of rootRef.current?.querySelectorAll("[data-instance-id]") ?? []) {
        if (node.getAttribute("data-instance-id") === id) continue;
        node
          .querySelector("iframe")
          ?.contentWindow?.postMessage(FLOATING_INSTANCE_DESELECT_FRAME, "*");
      }
    };
    document.addEventListener("pointerdown", deselectAll, true);
    floatingInstanceFocusEvents.addEventListener(FLOATING_INSTANCE_FOCUS_EVENT, handleFocus);
    return () => {
      document.removeEventListener("pointerdown", deselectAll, true);
      floatingInstanceFocusEvents.removeEventListener(FLOATING_INSTANCE_FOCUS_EVENT, handleFocus);
    };
  }, [storeKey]);

  return (
    <div ref={rootRef} className="contents">
      {(Array.isArray(instances) ? instances : []).map((instance) => (
        <div
          key={instance.id}
          data-testid="extension-floating-instance"
          data-panel-id={item.panelId}
          data-instance-id={instance.id}
          className="pointer-events-auto absolute"
          // 层级置顶（不调 DOM 顺序：iframe 被重新插入会重新加载）。
          style={{
            zIndex: instance.id === focusedId ? 2 : 1,
            left: clampFloatingInstance(instance.x, instance.width, bounds.width),
            top: clampFloatingInstance(instance.y, instance.height, bounds.height),
            width: instance.width,
            height: instance.height,
          }}
        >
          <ExtensionPanelContainer
            pluginId={item.pluginId}
            pluginName={item.pluginName}
            panelId={item.panelId}
            instanceId={instance.id}
            // 实例自己的桥调用（移动 / 调大小 / 置顶 / 关闭）必须落到它所属的那一份：
            // 会话里的实例不传会话 id，就会被算到新建任务页的全局那一份上，查无此实例。
            floatingSessionId={sessionId}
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
  );
}
