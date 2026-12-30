#!/usr/bin/env python3
"""切分 AI 源图 -> client/assets/hero-sheet.png (11帧) + client/assets/icons/<skillId>.png (24张)。
帧序: 0待机 1挥砍预备 2挥砍 3跳跃 4-7奔跑 8普攻横斩 9普攻上挑 10普攻下劈。帧尺寸 288x272。
图标顺序与 shared/data/skills.js SKILLS 数组一致。"""
import os
import numpy as np
from PIL import Image
from scipy import ndimage

ROOT = os.path.join(os.path.dirname(__file__), '..')
SRC = os.path.join(ROOT, 'art-src')
OUT = os.path.join(ROOT, 'client', 'assets')
RUN = 'media-generation-game-sprite-sheet-of-the-exact-0-ea7924ab-02b7-4f2a-b4b2-b61d029ba311.webp'
ACT = 'media-generation-game-sprite-sheet-of-the-exact-0-166b2d29-fc6d-459c-9e36-f889a6ff55f0.webp'
BASIC = 'media-generation-game-sprite-sheet-of-the-exact-0-6d7b4e6c-b2dd-4827-b902-2d355efa2fa5.webp'
ICONS = 'media-generation-mobile-game-skill-icon-sheet-e-0-f6f028ec-13a0-4e1f-8e82-d77e1b81892a.webp'
SKILL_IDS = ['swift', 'iron-skin', 'heal', 'mana-surge', 'rage', 'frost-nova',
             'armor-break', 'silence', 'poison', 'gravity-well', 'slash', 'heavy-smash',
             'whirlwind', 'uppercut', 'triple-cut', 'fireball', 'ice-shard', 'meteor',
             'arc-bolt', 'star-rain', 'dash-strike', 'blink', 'sky-leap', 'shadow-step']
FW, FH, SCALE = 288, 272, 0.375


def keyed(path):
    """品红抠图: 返回 RGBA 数组 + 前景 mask。"""
    im = np.array(Image.open(path).convert('RGB')).astype(np.float32)
    r, g, b = im[:, :, 0], im[:, :, 1], im[:, :, 2]
    # 品红度: min(r,b)-g 越大越像背景
    mag = np.minimum(r, b) - g
    alpha = np.clip(1.0 - (mag - 30) / 90.0, 0, 1)
    alpha = ndimage.binary_erosion(alpha > 0.5, iterations=1) * np.maximum(alpha, 0.0)
    alpha = np.where(ndimage.binary_erosion(alpha > 0.5, iterations=1), alpha, alpha * 0.35)
    # 去溢色: 压低超过 g 的 r/b 分量
    spill = np.maximum(np.minimum(r, b) - g - 25, 0)
    im[:, :, 0] -= spill * 0.85
    im[:, :, 2] -= spill * 0.85
    rgba = np.dstack([np.clip(im, 0, 255), alpha * 255]).astype(np.uint8)
    return rgba, alpha > 0.5


def frames_of(path, count=4):
    """按连通域质心把 count 个角色分开 (剑尖/围巾会跨等分列)。
    返回 (图, 全身质心x, 下半身质心x)，后者用于剑弧很大的普攻帧按身体对齐。"""
    rgba, mask = keyed(path)
    lab, n = ndimage.label(mask)
    sizes = ndimage.sum(mask, lab, range(1, n + 1))
    cents = ndimage.center_of_mass(mask, lab, range(1, n + 1))
    out = []
    col_w = rgba.shape[1] / count
    for q in range(count):
        ids = [i + 1 for i in range(n) if sizes[i] > 500 and q * col_w <= cents[i][1] < (q + 1) * col_w]
        m = np.isin(lab, ids)
        ys, xs = np.where(m)
        crop = rgba[ys.min():ys.max() + 1, xs.min():xs.max() + 1].copy()
        crop[~m[ys.min():ys.max() + 1, xs.min():xs.max() + 1], 3] = 0
        cx = cents[ids[0] - 1][1] - xs.min()
        lower = m.copy(); lower[:620, :] = False
        lower_cx = np.where(lower)[1].mean() - xs.min()
        out.append((Image.fromarray(crop), cx, lower_cx))
    return out


def build_sheet():
    act = frames_of(os.path.join(SRC, ACT))   # 待机 预备 挥砍 跳跃
    run = frames_of(os.path.join(SRC, RUN))   # 奔跑x4
    basic = frames_of(os.path.join(SRC, BASIC), count=3)  # 普攻 横斩 上挑 下劈
    sheet = Image.new('RGBA', (FW * 11, FH), (0, 0, 0, 0))
    for i, (img, cx, _lower) in enumerate(act + run):
        w, h = round(img.width * SCALE), round(img.height * SCALE)
        img = img.resize((w, h), Image.LANCZOS)
        x = i * FW + round(FW * 0.47 - cx * SCALE)
        y = FH - 6 - h
        sheet.alpha_composite(img, (max(i * FW, min(x, (i + 1) * FW - w)), y))
    # 普攻源图角色占比更大、剑弧宽高溢出: 按身体高度归一化缩放 (0.34)，
    # 按下半身质心对齐到帧内 x=140 (与旧帧身体中心一致)，脚底对齐。
    for j, (img, _cx, lower_cx) in enumerate(basic):
        i = 8 + j
        scale = 0.34
        w, h = round(img.width * scale), round(img.height * scale)
        img = img.resize((w, h), Image.LANCZOS)
        x = i * FW + round(140 - lower_cx * scale)
        y = FH - 6 - h
        sheet.alpha_composite(img, (max(i * FW, min(x, (i + 1) * FW - w)), max(0, y)))
    sheet = sheet.quantize(colors=256, method=Image.FASTOCTREE)
    sheet.save(os.path.join(OUT, 'hero-sheet.png'), optimize=True)
    print('hero-sheet.png', sheet.size)


def build_icons():
    im = Image.open(os.path.join(SRC, ICONS)).convert('RGB')
    os.makedirs(os.path.join(OUT, 'icons'), exist_ok=True)
    for idx, sid in enumerate(SKILL_IDS):
        row, col = divmod(idx, 6)
        x = round(20 + col * 253.2)
        y = round(18 + row * 252.3)
        icon = im.crop((x, y, x + 232, y + 232)).resize((128, 128), Image.LANCZOS)
        icon = icon.quantize(colors=256, method=Image.MEDIANCUT)
        icon.save(os.path.join(OUT, 'icons', sid + '.png'), optimize=True)
    print('icons', len(SKILL_IDS))


if __name__ == '__main__':
    build_sheet()
    build_icons()
