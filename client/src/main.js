import { LobbyScene } from './scenes/LobbyScene.js';
import { BattleScene } from './scenes/BattleScene.js';
import { net } from './net.js';
import { viewport, fitViewport } from './viewport.js';
import { audio } from './audio.js';

// 阻止长按菜单 / 双指缩放 / 下拉刷新干扰战斗
document.addEventListener('contextmenu', e => e.preventDefault());
document.addEventListener('gesturestart', e => e.preventDefault());
document.addEventListener('touchmove', e => {
  if (!e.target.closest('#lobby')) e.preventDefault();
}, { passive: false });

// ===== 全屏（失败静默，如 iOS Safari 不支持元素全屏） =====
const fsBtn = document.getElementById('fullscreen-btn');
function updateFsBtn() { fsBtn.textContent = document.fullscreenElement ? '⛶ 退出全屏' : '⛶ 全屏'; }
fsBtn.addEventListener('click', async () => {
  try {
    if (document.fullscreenElement) { await document.exitFullscreen(); }
    else {
      await document.documentElement.requestFullscreen({ navigationUI: 'hide' }).catch(() => document.documentElement.requestFullscreen());
      try { await screen.orientation?.lock?.('landscape'); } catch (e) { /* 不支持则忽略 */ }
    }
  } catch (e) { /* 静默 */ }
  setTimeout(fitViewport, 150);
});
document.addEventListener('fullscreenchange', () => { updateFsBtn(); fitViewport(); setTimeout(fitViewport, 200); });

// ===== 音频：首次手势解锁（移动端策略），静音开关记忆 =====
const muteBtn = document.getElementById('mute-btn');
function updateMuteBtn() { muteBtn.textContent = audio.muted ? '🔇 静音' : '🔊 音效'; }
muteBtn.addEventListener('click', () => { audio.unlock(); audio.toggleMute(); updateMuteBtn(); if (!audio.muted) audio.sfx('click'); });
updateMuteBtn();
const unlockAudio = () => { if (!audio.unlocked) audio.unlock(); };
document.addEventListener('pointerdown', unlockAudio, { passive: true });
document.addEventListener('keydown', unlockAudio);
document.addEventListener('click', (e) => {
  if (e.target.closest('#lobby button, #lobby .pick, #fullscreen-btn')) audio.sfx('click');
});

fitViewport();
net.connect();
const game = new Phaser.Game({
  type: Phaser.AUTO,
  parent: 'game',
  backgroundColor: '#101736',
  // RESIZE + 容器尺寸由 visualViewport 精确驱动（见 fitViewport），
  // 比 FIT 更适合手机多变的横屏比例：按钮为真实像素尺寸，不被缩放得太小。
  scale: { mode: Phaser.Scale.RESIZE, width: viewport.w || '100%', height: viewport.h || '100%', autoCenter: Phaser.Scale.CENTER_BOTH },
  fps: { target: 60, smoothStep: true },
  render: { antialias: true, powerPreference: 'high-performance', roundPixels: false },
  input: { activePointers: 4 },
  scene: [LobbyScene, BattleScene],
});
viewport.game = game;
fitViewport();
// 调试/自动化测试钩子（无副作用）
window.__net = net; window.__game = game; window.__viewport = viewport; window.__audio = audio;
