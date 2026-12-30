import { LobbyScene } from './scenes/LobbyScene.js';
import { BattleScene } from './scenes/BattleScene.js';
import { net } from './net.js';

net.connect();
new Phaser.Game({
  type: Phaser.AUTO,
  parent: 'game',
  backgroundColor: '#101736',
  scale: { mode: Phaser.Scale.RESIZE, width: '100%', height: '100%' },
  scene: [LobbyScene, BattleScene],
});
