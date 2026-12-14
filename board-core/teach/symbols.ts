/**
 * Pebble 骨架里没有的数学、物理、化学符号（技术方案 4.2「Pebble 补符号」）：∠ △ ⊥ ° Ω √ × ……
 * 单位和 Pebble 一样：1000 一个字号，基线 y=0，y 向上；大写高约 656，小写高约 456，数学轴（减号）在 272。
 * 每个符号是几笔折线，笔顺按手写习惯。上下标数字用 Pebble 的数字缩小后平移得到。
 */

export type Stroke = [number, number][];
export interface Glyph {
  adv: number;
  strokes: Stroke[];
}

const line = (...pts: [number, number][]): Stroke => pts;

/** 圆弧：圆心、半径、起止角（度，逆时针为正），n 段 */
const arc = (
  cx: number,
  cy: number,
  r: number,
  from: number,
  to: number,
  n = 24,
): Stroke => {
  const out: Stroke = [];
  for (let i = 0; i <= n; i++) {
    const a = ((from + ((to - from) * i) / n) * Math.PI) / 180;
    out.push([
      Math.round(cx + r * Math.cos(a)),
      Math.round(cy + r * Math.sin(a)),
    ]);
  }
  return out;
};

const dot = (x: number, y: number, r = 26) => arc(x, y, r, 0, 360, 10);

const AXIS = 272;
const CAP = 656;
const BASE = 44;

export const SYMBOLS: Record<string, Glyph> = {
  "∠": { adv: 660, strokes: [line([560, CAP], [80, BASE], [600, BASE])] },
  "△": {
    adv: 660,
    strokes: [line([330, CAP], [80, BASE], [580, BASE], [330, CAP])],
  },
  "⊥": {
    adv: 660,
    strokes: [line([330, CAP], [330, BASE]), line([80, BASE], [580, BASE])],
  },
  "°": { adv: 260, strokes: [arc(130, 580, 70, 90, 450, 14)] },
  "′": { adv: 200, strokes: [line([140, 680], [80, 500])] },
  Ω: {
    adv: 680,
    strokes: [
      [
        [80, BASE],
        [220, BASE],
        [200, 150],
        ...arc(340, 380, 250, 235, -55, 28),
        [470, 150],
        [450, BASE],
        [600, BASE],
      ],
    ],
  },
  "√": {
    adv: 640,
    strokes: [line([60, 330], [150, 370], [260, BASE], [420, 720], [620, 720])],
  },
  "×": {
    adv: 600,
    strokes: [line([130, 110], [470, 450]), line([470, 110], [130, 450])],
  },
  "÷": {
    adv: 608,
    strokes: [line([94, AXIS], [514, AXIS]), dot(304, 460), dot(304, 86)],
  },
  "±": {
    adv: 608,
    strokes: [
      line([94, 340], [514, 340]),
      line([304, 540], [304, 140]),
      line([94, BASE], [514, BASE]),
    ],
  },
  "·": { adv: 300, strokes: [dot(150, AXIS, 30)] },
  // 比小写字母高一点、开口大一点（12-15 界面测试：原来的小，看着像 ‹）
  "<": { adv: 680, strokes: [line([600, 520], [80, AXIS], [600, 24])] },
  ">": { adv: 680, strokes: [line([80, 520], [600, AXIS], [80, 24])] },
  "≤": {
    adv: 608,
    strokes: [
      line([514, 540], [94, 370], [514, 200]),
      line([94, BASE], [514, BASE]),
    ],
  },
  "≥": {
    adv: 608,
    strokes: [
      line([94, 540], [514, 370], [94, 200]),
      line([94, BASE], [514, BASE]),
    ],
  },
  "≠": {
    adv: 608,
    strokes: [
      line([94, 364], [514, 364]),
      line([94, 180], [514, 180]),
      line([380, 500], [230, 44]),
    ],
  },
  "≈": {
    adv: 608,
    strokes: [
      [
        ...arc(199, 320, 105, 180, 0, 8),
        ...arc(409, 320, 105, 180, 360, 8).slice(1),
      ],
      [
        ...arc(199, 160, 105, 180, 0, 8),
        ...arc(409, 160, 105, 180, 360, 8).slice(1),
      ],
    ],
  },
  "~": {
    adv: 608,
    strokes: [
      [
        ...arc(199, AXIS, 105, 180, 0, 8),
        ...arc(409, AXIS, 105, 180, 360, 8).slice(1),
      ],
    ],
  },
  "%": {
    adv: 760,
    strokes: [
      arc(190, 530, 110, 90, 450, 14),
      line([620, CAP], [140, BASE]),
      arc(570, 170, 110, 90, 450, 14),
    ],
  },
  "*": {
    adv: 500,
    strokes: [
      line([250, 620], [250, 300]),
      line([110, 540], [390, 380]),
      line([390, 540], [110, 380]),
    ],
  },
  "[": {
    adv: 330,
    strokes: [line([250, 706], [120, 706], [120, -136], [250, -136])],
  },
  "]": {
    adv: 330,
    strokes: [line([80, 706], [210, 706], [210, -136], [80, -136])],
  },
  "{": {
    adv: 360,
    strokes: [
      line(
        [270, 706],
        [190, 680],
        [180, 360],
        [110, 285],
        [180, 210],
        [190, -110],
        [270, -136],
      ),
    ],
  },
  "}": {
    adv: 360,
    strokes: [
      line(
        [90, 706],
        [170, 680],
        [180, 360],
        [250, 285],
        [180, 210],
        [170, -110],
        [90, -136],
      ),
    ],
  },
  "|": { adv: 260, strokes: [line([130, 720], [130, -150])] },
  π: {
    adv: 600,
    strokes: [
      line([70, 420], [530, 456]),
      line([220, 440], [190, BASE]),
      line([400, 450], [400, 110], [450, BASE]),
    ],
  },
  α: {
    adv: 620,
    strokes: [line(...arc(250, 230, 190, 20, 340, 18), [560, BASE]).reverse()],
  },
  β: {
    adv: 580,
    strokes: [
      [
        [120, -160],
        [120, 560],
        ...arc(260, 560, 140, 180, -90, 10),
        ...arc(270, 240, 200, 90, -180, 14),
      ],
    ],
  },
  θ: {
    adv: 560,
    strokes: [arc(280, 350, 230, 90, 450, 24), line([90, 350], [470, 350])],
  },
  ρ: {
    adv: 580,
    strokes: [[[110, -170], ...arc(290, 250, 190, 200, 560, 20)]],
  },
  μ: {
    adv: 580,
    strokes: [
      line([120, 456], [120, -170]),
      [[120, 200], ...arc(270, 200, 150, 180, 360, 10), [420, 456]],
    ],
  },
  "∵": { adv: 600, strokes: [dot(300, 470), dot(130, 90), dot(470, 90)] },
  "∴": { adv: 600, strokes: [dot(300, 90), dot(130, 470), dot(470, 470)] },
  "→": {
    adv: 720,
    strokes: [
      line([60, AXIS], [660, AXIS]),
      line([520, 400], [660, AXIS], [520, 144]),
    ],
  },
  "←": {
    adv: 720,
    strokes: [
      line([660, AXIS], [60, AXIS]),
      line([200, 400], [60, AXIS], [200, 144]),
    ],
  },
  "⇒": {
    adv: 760,
    strokes: [
      line([60, 360], [600, 360]),
      line([60, 184], [600, 184]),
      line([520, 500], [700, AXIS], [520, 44]),
    ],
  },
  "↑": {
    adv: 400,
    strokes: [
      line([200, BASE], [200, 700]),
      line([80, 580], [200, 700], [320, 580]),
    ],
  },
  "↓": {
    adv: 400,
    strokes: [
      line([200, 700], [200, BASE]),
      line([80, 164], [200, BASE], [320, 164]),
    ],
  },
  "⊙": {
    adv: 660,
    strokes: [arc(330, 330, 280, 90, 450, 28), dot(330, 330, 30)],
  },
  "∥": {
    adv: 420,
    strokes: [line([200, 706], [100, -60]), line([360, 706], [260, -60])],
  },
  "℃": {
    adv: 860,
    strokes: [arc(110, 600, 60, 90, 450, 12), arc(560, 350, 290, 50, 310, 22)],
  },
};
SYMBOLS["Δ"] = SYMBOLS["△"];

/** 上标、下标数字：Pebble 的数字缩到 0.58 倍，上标抬高、下标压低 */
const SUPER: Record<string, string> = {
  "⁰": "0",
  "¹": "1",
  "²": "2",
  "³": "3",
  "⁴": "4",
  "⁵": "5",
  "⁶": "6",
  "⁷": "7",
  "⁸": "8",
  "⁹": "9",
  "⁺": "+",
  "⁻": "-",
};
const SUB: Record<string, string> = {
  "₀": "0",
  "₁": "1",
  "₂": "2",
  "₃": "3",
  "₄": "4",
  "₅": "5",
  "₆": "6",
  "₇": "7",
  "₈": "8",
  "₉": "9",
  "₊": "+",
  "₋": "-",
};

export const scriptGlyph = (
  ch: string,
  base: Record<string, Glyph>,
): Glyph | null => {
  const up = SUPER[ch];
  const down = SUB[ch];
  const src = base[up ?? down ?? ""];
  if (!src) {
    return null;
  }
  const k = 0.58;
  const dy = up ? 330 : -150;
  return {
    adv: Math.round(src.adv * k),
    strokes: src.strokes.map((s) =>
      s.map(
        ([x, y]) =>
          [Math.round(x * k), Math.round(y * k + dy)] as [number, number],
      ),
    ),
  };
};
