// ===== 视口管理：画布严格等于 visualViewport（地址栏伸缩时底部不被截断） =====
export const viewport = { w: 0, h: 0, safe: { top: 0, right: 0, bottom: 0, left: 0 }, listeners: [], game: null };
function readSafeArea() {
  const probe = document.getElementById('safe-probe');
  if (!probe) return;
  const cs = getComputedStyle(probe);
  viewport.safe = {
    top: parseFloat(cs.paddingTop) || 0, right: parseFloat(cs.paddingRight) || 0,
    bottom: parseFloat(cs.paddingBottom) || 0, left: parseFloat(cs.paddingLeft) || 0,
  };
}
export function fitViewport() {
  const vv = window.visualViewport;
  const w = Math.round(vv ? vv.width : window.innerWidth);
  const h = Math.round(vv ? vv.height : window.innerHeight);
  if (!w || !h) return;
  const changed = w !== viewport.w || h !== viewport.h;
  viewport.w = w; viewport.h = h;
  readSafeArea();
  const el = document.getElementById('game');
  el.style.width = w + 'px'; el.style.height = h + 'px';
  const lobby = document.getElementById('lobby');
  lobby.style.width = w + 'px'; lobby.style.height = h + 'px';
  const tc = document.getElementById('touch-controls');
  tc.style.width = w + 'px'; tc.style.height = h + 'px';
  if (viewport.game && changed) {
    viewport.game.scale.resize(w, h);
    viewport.game.scale.refresh(); // RESIZE 模式下按父容器新尺寸刷新画布
    viewport.listeners.forEach(fn => { try { fn(w, h); } catch (e) { /* 忽略单个监听错误 */ } });
  }
}
window.addEventListener('resize', fitViewport);
window.addEventListener('orientationchange', () => { fitViewport(); setTimeout(fitViewport, 120); setTimeout(fitViewport, 400); });
if (window.visualViewport) {
  window.visualViewport.addEventListener('resize', fitViewport);
  window.visualViewport.addEventListener('scroll', fitViewport);
}
