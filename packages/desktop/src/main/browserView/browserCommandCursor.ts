import type { BrowserPoint, ControlledView } from "./browserCommandTypes.js";

/**
 * 页面内虚拟鼠标（2026-12-10，用户拍板「鼠标要能兜底」）：DOM 快照与视觉坐标都不准的
 * 场景下，光标是坐标真相源——它画在页面里，与 CDP Input 事件同坐标系，位置 = 点击落点
 * = 截图入镜（capturePage 拍的是 guest 页面，光标自动入镜当视觉锚）。pointer-events:none
 * 不挡页面、elementFromPoint 也自动跳过它。注入幂等：每次输入派发前确保存在，导航后
 * 自愈；不自动淡出。淡出史：1.5s → 30s → 常驻——两轮实测用户从「模型说完成」到
 * 切过来查看之间隔几十秒，任何 idle 淡出都会让光标「来过又走了」。虚拟鼠标的语义
 * 就是真鼠标：常驻直到页面导航（自愈重画）或页签关闭。样式教训：白箭头在
 * about:blank 纯白底上隐形，改成深色填充+白描边+投影，白底黑底都可辨。
 */

const CURSOR_ID = "__zcode_cursor";

/** main 侧日志出口（guest manager 初始化时注入）；光标注入结果必须留痕，否则「看不见」无从排查。 */
let cursorLog: ((message: string) => void) | null = null;
export function setCursorLogSink(log: (message: string) => void): void {
  cursorLog = log;
}

function safePageTag(view: ControlledView): string {
  try {
    return view.webContents.getURL().slice(0, 60);
  } catch {
    return "<destroyed>";
  }
}

/** 光标元素 + 样式一次性注入；已存在则原样返回（幂等，导航后重新注入即自愈）。 */
const CURSOR_ENSURE_SCRIPT = `(function(){
  if (document.getElementById('${CURSOR_ID}')) return true;
  var style = document.createElement('style');
  style.textContent = '#${CURSOR_ID}{position:fixed;left:0;top:0;z-index:2147483647;pointer-events:none;will-change:transform;transition:transform 240ms cubic-bezier(.2,.8,.3,1),opacity 400ms ease-out;opacity:0;filter:drop-shadow(0 1px 3px rgba(0,0,0,.5));}#${CURSOR_ID} .zc-ripple{position:absolute;left:-11px;top:-11px;width:24px;height:24px;border-radius:50%;border:2px solid rgba(59,130,246,.9);opacity:0;}#${CURSOR_ID} .zc-ripple.zc-ripple-on{animation:zcRipple 450ms ease-out;}@keyframes zcRipple{0%{transform:scale(.4);opacity:.9;}100%{transform:scale(1.8);opacity:0;}}';
  (document.head || document.documentElement).appendChild(style);
  var c = document.createElement('div');
  c.id = '${CURSOR_ID}';
  c.innerHTML = '<svg width="24" height="32" viewBox="0 0 18 24"><polygon points="1,1 1,20 6,15 9,22 12,20 8,13 15,13" fill="#1f2328" stroke="#ffffff" stroke-width="1.6"/></svg><div class="zc-ripple"></div>';
  (document.documentElement || document.body).appendChild(c);
  return true;
})()`;

/** 移动到 (x,y) 并点亮；常驻不淡出；路径撒拖尾点（用户反馈「看不到移动路径」）。 */
function cursorMoveScript(x: number, y: number): string {
  return `(function(){
  var c = document.getElementById('${CURSOR_ID}');
  if (!c) return false;
  var m = c.style.transform.match(/translate\((-?[\d.]+)px,\s*(-?[\d.]+)px\)/);
  var sx = m ? parseFloat(m[1]) : ${x};
  var sy = m ? parseFloat(m[2]) : ${y};
  var dx = ${x} - sx, dy = ${y} - sy;
  if (Math.abs(dx) + Math.abs(dy) > 40) {
    var doc = document.documentElement || document.body;
    for (var i = 1; i <= 4; i++) {
      (function(t) {
        var d = document.createElement('div');
        d.style.cssText = 'position:fixed;left:' + (sx + dx * t - 3) + 'px;top:' + (sy + dy * t - 3) +
          'px;width:6px;height:6px;border-radius:50%;background:rgba(59,130,246,.45);' +
          'pointer-events:none;z-index:2147483646;opacity:1;transition:opacity .55s ease-out .1s;';
        doc.appendChild(d);
        requestAnimationFrame(function() { d.style.opacity = '0'; });
        setTimeout(function() { if (d.parentNode) d.parentNode.removeChild(d); }, 800);
      })(i / 5);
    }
  }
  c.style.transform = 'translate(${x}px,${y}px)';
  c.style.opacity = '1';
  if (window.__zcodeCursorHideTimer) { clearTimeout(window.__zcodeCursorHideTimer); window.__zcodeCursorHideTimer = null; }
  return true;
})()`;
}

/** 按下涟漪（click/drag 的 mousePressed 时刻）。 */
const CURSOR_CLICK_SCRIPT = `(function(){
  var c = document.getElementById('${CURSOR_ID}');
  if (!c) return false;
  var r = c.querySelector('.zc-ripple');
  if (!r) return false;
  r.classList.remove('zc-ripple-on');
  void r.offsetWidth;
  r.classList.add('zc-ripple-on');
  return true;
})()`;

async function runCursorScript(view: ControlledView, script: string): Promise<void> {
  // 尽力而为：光标是视觉反馈，注入失败（页面跳变中 / CSP 沙箱页面）不阻塞输入派发。
  try {
    const returned = await view.webContents.executeJavaScript(script);
    cursorLog?.(`[browser-use] cursor script ok url=${safePageTag(view)} returned=${String(returned)}`);
  } catch (error) {
    cursorLog?.(
      `[browser-use] cursor script FAILED url=${safePageTag(view)} error=${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

/** 注入后立刻从页面读回光标真实状态：在不在 DOM、transform、可见矩形。 */
const CURSOR_VERIFY_SCRIPT = `(function(){
  var c = document.getElementById('${CURSOR_ID}');
  if (!c) return { exists: false };
  var r = c.getBoundingClientRect();
  return {
    exists: true,
    transform: c.style.transform,
    opacity: c.style.opacity,
    rect: { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) },
    docUrl: location.href.slice(0, 120),
    viewport: { w: window.innerWidth, h: window.innerHeight }
  };
})()`;

/** 光标滑到 point（每次鼠标类输入派发前调用；幂等注入 + 移动 + 点亮 + 回读留痕）。 */
export async function syncCursorAt(view: ControlledView, point: BrowserPoint): Promise<void> {
  // 拼接必须分号分隔：两个 IIFE 相邻时 ASI 不生效，前段返回值会被当函数调用
  // （`true(function(){...})` → TypeError），移动/点亮静默失败，光标永远 opacity:0
  // ——「创建成功、从未显示」实锤于 2026-12-11 cursor verify 日志。
  await runCursorScript(
    view,
    `${CURSOR_ENSURE_SCRIPT}; ${cursorMoveScript(point.cx, point.cy)};`,
  );
  try {
    const state = (await view.webContents.executeJavaScript(CURSOR_VERIFY_SCRIPT)) as
      | { exists: boolean; transform?: string; opacity?: string; rect?: { x: number; y: number; w: number; h: number }; docUrl?: string; viewport?: { w: number; h: number } }
      | undefined;
    cursorLog?.(`[browser-use] cursor verify url=${safePageTag(view)} ${JSON.stringify(state)}`);
  } catch (error) {
    cursorLog?.(
      `[browser-use] cursor verify FAILED url=${safePageTag(view)} error=${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

/** 按下涟漪（mousePressed 时刻调用）。 */
export async function pulseCursorClick(view: ControlledView): Promise<void> {
  await runCursorScript(view, CURSOR_CLICK_SCRIPT);
}
