/**
 * 讲题实验：五类初中理科图，用「图元 + 有名字的锚点」描述，坐标全部由代码算。
 *
 * - 图元只有两种：path（折线，可带箭头；hand=true 表示粉笔手绘，用 freedraw 画）和 text。
 * - 圆、弧、矩形都先折成点列，这样「一笔一笔画」时所有图元走同一套逻辑。
 * - 每张图分两段：prims 是图本身，notes 是讲解时在图上的标注（圈点、辅助线、荧光笔）。
 */

export type P = [number, number];

export interface Pen {
  color: string;
  width: number;
  dash?: boolean;
  rough?: number;
  opacity?: number;
}

export type Prim =
  | {
      id: string;
      kind: "path";
      pts: P[];
      pen: Pen;
      arrow?: boolean;
      /** 粉笔手绘（freedraw），用于圈点、划线这类标注 */
      hand?: boolean;
    }
  | {
      id: string;
      kind: "text";
      at: P;
      text: string;
      size: number;
      color: string;
      /** at 是文字的中心（c）还是左上角（l） */
      anchor?: "c" | "l";
    };

export interface Figure {
  name: string;
  title: string;
  /** 学科 / 题型 */
  subject: string;
  w: number;
  h: number;
  anchors: Record<string, P>;
  prims: Prim[];
  notes: Prim[];
}

const INK = "#1e1e1e";
const RED = "#e03131";
const BLUE = "#1971c2";
const GREEN = "#2f9e44";
const HL = "#fab005";

const ink = (width = 2): Pen => ({ color: INK, width, rough: 0 });
const dashed = (color = BLUE): Pen => ({
  color,
  width: 2,
  dash: true,
  rough: 0,
});
const chalk = (color = RED): Pen => ({ color, width: 0.6 });
const marker: Pen = { color: HL, width: 14, opacity: 35, rough: 0 };

export const add = (a: P, b: P): P => [a[0] + b[0], a[1] + b[1]];
export const sub = (a: P, b: P): P => [a[0] - b[0], a[1] - b[1]];
export const mul = (a: P, k: number): P => [a[0] * k, a[1] * k];
export const len = (a: P) => Math.hypot(a[0], a[1]);
export const unit = (a: P): P => mul(a, 1 / len(a));
export const lerp = (a: P, b: P, t: number): P => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
];
const rot = (v: P, deg: number): P => {
  const r = (deg * Math.PI) / 180;
  return [
    v[0] * Math.cos(r) - v[1] * Math.sin(r),
    v[0] * Math.sin(r) + v[1] * Math.cos(r),
  ];
};

/** 点 p 在直线 ab 上的垂足 */
export const foot = (p: P, a: P, b: P): P => {
  const ab = sub(b, a);
  const t =
    ((p[0] - a[0]) * ab[0] + (p[1] - a[1]) * ab[1]) /
    (ab[0] * ab[0] + ab[1] * ab[1]);
  return add(a, mul(ab, t));
};

export const arcPts = (
  c: P,
  r: number,
  a0: number,
  a1: number,
  n = 32,
): P[] => {
  const out: P[] = [];
  for (let i = 0; i <= n; i++) {
    const a = ((a0 + ((a1 - a0) * i) / n) * Math.PI) / 180;
    out.push([c[0] + r * Math.cos(a), c[1] + r * Math.sin(a)]);
  }
  return out;
};

const circle = (c: P, r: number, n = 40) => arcPts(c, r, 0, 360, n);

/** 粉笔圈：比整圈多画一点，起笔和收笔错开，像老师随手一圈 */
const ring = (c: P, r: number): P[] => {
  const out: P[] = [];
  const n = 44;
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const a = ((-120 + 400 * t) * Math.PI) / 180;
    const rr = r * (1 + 0.12 * t);
    out.push([c[0] + rr * Math.cos(a), c[1] + rr * 0.85 * Math.sin(a)]);
  }
  return out;
};

/** 直角符号：在顶点 v 处、沿 v→a 和 v→b 两个方向各走 s */
const rightMark = (v: P, a: P, b: P, s = 12): P[] => {
  const u1 = mul(unit(sub(a, v)), s);
  const u2 = mul(unit(sub(b, v)), s);
  return [add(v, u1), add(add(v, u1), u2), add(v, u2)];
};

let seq = 0;
const nid = (p: string) => `${p}_${++seq}`;

const path = (pts: P[], pen: Pen, extra: Partial<Prim> = {}): Prim =>
  ({ id: nid("p"), kind: "path", pts, pen, ...extra } as Prim);
const text = (
  at: P,
  s: string,
  size = 22,
  color = INK,
  anchor: "c" | "l" = "c",
): Prim => ({ id: nid("t"), kind: "text", at, text: s, size, color, anchor });

/** ① 数学·几何：直角三角形斜边上的高 */
const geometry = (): Figure => {
  const k = 30;
  const C: P = [70, 290];
  const A: P = [70, 290 - 6 * k];
  const B: P = [70 + 8 * k, 290];
  const D = foot(C, A, B);
  return {
    name: "geometry",
    title: "直角三角形 ABC，∠C=90°，AC=6，BC=8，求斜边上的高 CD",
    subject: "数学·几何",
    w: 400,
    h: 340,
    anchors: { A, B, C, D },
    prims: [
      path([A, C], ink()),
      path([C, B], ink()),
      path([B, A], ink()),
      path(rightMark(C, A, B), ink(1.5)),
      text(add(A, [-16, -6]), "A"),
      text(add(B, [16, 6]), "B"),
      text(add(C, [-16, 14]), "C"),
      text(add(lerp(A, C, 0.5), [-16, 0]), "6", 20, "#555", "c"),
      text(add(lerp(C, B, 0.5), [0, 18]), "8", 20, "#555"),
    ],
    notes: [
      path([lerp(A, B, -0.02), lerp(A, B, 1.02)], marker),
      path([C, D], dashed()),
      path(rightMark(D, A, C), { ...ink(1.5), color: BLUE }),
      text(add(D, [26, -22]), "D", 22, BLUE),
      path(ring(D, 22), chalk(), { hand: true }),
    ],
  };
};

/** ② 数学·函数：y = x² − 2x − 3 的图像，顶点和与 x 轴的交点 */
const fn = (): Figure => {
  const k = 34;
  const O: P = [150, 200];
  const S = (x: number, y: number): P => [O[0] + x * k, O[1] - y * k];
  const f = (x: number) => x * x - 2 * x - 3;
  const curve: P[] = [];
  for (let i = 0; i <= 60; i++) {
    const x = -1.7 + (5.4 * i) / 60;
    curve.push(S(x, f(x)));
  }
  const ticks: Prim[] = [];
  for (let x = -3; x <= 6; x++) {
    if (x !== 0) {
      ticks.push(path([add(S(x, 0), [0, -4]), add(S(x, 0), [0, 4])], ink(1)));
    }
  }
  for (let y = -4; y <= 5; y++) {
    if (y !== 0) {
      ticks.push(path([add(S(0, y), [-4, 0]), add(S(0, y), [4, 0])], ink(1)));
    }
  }
  const V = S(1, -4);
  const R1 = S(-1, 0);
  const R2 = S(3, 0);
  return {
    name: "function",
    title: "二次函数 y = x² − 2x − 3 的图像",
    subject: "数学·函数",
    w: 420,
    h: 380,
    anchors: { O, V, R1, R2, Y0: S(0, -3) },
    prims: [
      path([S(-3.5, 0), S(6.5, 0)], ink(1.5), { arrow: true }),
      path([S(0, -5.2), S(0, 5.5)].reverse(), ink(1.5), { arrow: true }),
      ...ticks,
      text(add(S(6.5, 0), [6, 14]), "x", 20),
      text(add(S(0, 5.5), [14, 2]), "y", 20),
      text(add(O, [-12, 14]), "O", 18),
      path(curve, { color: BLUE, width: 2.5, rough: 0 }),
    ],
    notes: [
      path(circle(R1, 4, 12), { ...ink(2), color: RED }),
      path(circle(R2, 4, 12), { ...ink(2), color: RED }),
      text(add(R1, [-26, -16]), "(−1,0)", 16, RED),
      text(add(R2, [26, -16]), "(3,0)", 16, RED),
      path([V, S(1, 0)], dashed(RED)),
      path([V, S(0, -4)], dashed(RED)),
      path(ring(V, 14), chalk(), { hand: true }),
      text(add(V, [44, 8]), "顶点(1,−4)", 16, RED),
    ],
  };
};

/** ③ 物理·力学：斜面上静止的木块受力分析 */
const force = (): Figure => {
  const L: P = [40, 300];
  const R: P = [400, 300];
  const T: P = [400, 300 - 360 * Math.tan(Math.PI / 6)];
  const dir = unit(sub(T, L)); // 沿斜面向上
  const nrm: P = [dir[1], -dir[0]]; // 垂直斜面向外
  const base = lerp(L, T, 0.55);
  const bw = 80;
  const bh = 48;
  const p0 = add(base, mul(dir, -bw / 2));
  const p1 = add(base, mul(dir, bw / 2));
  const p2 = add(p1, mul(nrm, bh));
  const p3 = add(p0, mul(nrm, bh));
  const G0 = add(base, mul(nrm, bh / 2));
  const Gend = add(G0, [0, 110]);
  const th = Math.PI / 6;
  const g1 = add(G0, mul(dir, -110 * Math.sin(th)));
  const g2 = add(G0, mul(nrm, -110 * Math.cos(th)));
  return {
    name: "force",
    title: "倾角 30° 的斜面上静止的木块，画出它受到的力",
    subject: "物理·力学",
    w: 440,
    h: 340,
    anchors: { L, R, T, G0, Gend },
    prims: [
      path([L, R, T, L], ink()),
      path([p0, p1, p2, p3, p0], ink()),
      path(arcPts(L, 46, -30, 0, 10), ink(1.5)),
      text(add(L, [66, -12]), "30°", 18),
    ],
    notes: [
      path([G0, Gend], { color: RED, width: 2.5, rough: 0 }, { arrow: true }),
      text(add(Gend, [16, 0]), "G", 20, RED),
      path(
        [G0, add(G0, mul(nrm, 92))],
        { color: BLUE, width: 2.5, rough: 0 },
        {
          arrow: true,
        },
      ),
      text(add(add(G0, mul(nrm, 92)), [14, -6]), "N", 20, BLUE),
      path(
        [G0, add(G0, mul(dir, 78))],
        { color: GREEN, width: 2.5, rough: 0 },
        {
          arrow: true,
        },
      ),
      text(add(add(G0, mul(dir, 78)), [10, -16]), "f", 20, GREEN),
      path([Gend, g1], dashed("#868e96")),
      path([Gend, g2], dashed("#868e96")),
      path(ring(add(L, [60, -8]), 22), chalk(), { hand: true }),
    ],
  };
};

/** ④ 物理·电学：电源、开关、灯泡、电流表串联，电压表并在灯泡两端 */
const circuit = (): Figure => {
  const x0 = 60;
  const x1 = 380;
  const y0 = 60;
  const y1 = 280;
  const prims: Prim[] = [];
  // 电源在左边：长线是正极、短线是负极
  const by = (y0 + y1) / 2;
  prims.push(
    path(
      [
        [x0, y0],
        [x0, by - 14],
      ],
      ink(),
    ),
  );
  prims.push(
    path(
      [
        [x0 - 20, by - 14],
        [x0 + 20, by - 14],
      ],
      ink(2.5),
    ),
  );
  prims.push(
    path(
      [
        [x0 - 10, by + 2],
        [x0 + 10, by + 2],
      ],
      ink(4),
    ),
  );
  prims.push(
    path(
      [
        [x0, by + 2],
        [x0, y1],
      ],
      ink(),
    ),
  );
  prims.push(text([x0 - 34, by - 8], "电源", 16, "#555"));
  // 上边：开关
  const sx = (x0 + x1) / 2 - 40;
  prims.push(
    path(
      [
        [x0, y0],
        [sx, y0],
      ],
      ink(),
    ),
  );
  prims.push(path(circle([sx, y0], 3, 8), ink(2)));
  prims.push(
    path(
      [
        [sx, y0],
        [sx + 46, y0 - 18],
      ],
      ink(),
    ),
  );
  prims.push(path(circle([sx + 52, y0], 3, 8), ink(2)));
  prims.push(
    path(
      [
        [sx + 52, y0],
        [x1, y0],
      ],
      ink(),
    ),
  );
  prims.push(text([sx + 24, y0 - 32], "S", 18));
  // 右边：灯泡（圆里一个叉）
  const lc: P = [x1, (y0 + y1) / 2];
  prims.push(path([[x1, y0], add(lc, [0, -20])], ink()));
  prims.push(path(circle(lc, 20), ink()));
  prims.push(path([add(lc, [-14, -14]), add(lc, [14, 14])], ink(1.5)));
  prims.push(path([add(lc, [14, -14]), add(lc, [-14, 14])], ink(1.5)));
  prims.push(path([add(lc, [0, 20]), [x1, y1]], ink()));
  prims.push(text(add(lc, [-36, 0]), "L", 18));
  // 下边：电流表
  const ac: P = [(x0 + x1) / 2, y1];
  prims.push(path([[x1, y1], add(ac, [20, 0])], ink()));
  prims.push(path(circle(ac, 18), ink()));
  prims.push(text(ac, "A", 20));
  prims.push(path([add(ac, [-18, 0]), [x0, y1]], ink()));
  // 电压表并在灯两端
  const vx = x1 + 70;
  const vc: P = [vx, lc[1]];
  const notes: Prim[] = [
    path([[x1, y0 + 30], [vx, y0 + 30], add(vc, [0, -18])], {
      ...ink(),
      color: BLUE,
    }),
    path(circle(vc, 18), { ...ink(), color: BLUE }),
    text(vc, "V", 20, BLUE),
    path([add(vc, [0, 18]), [vx, y1 - 30], [x1, y1 - 30]], {
      ...ink(),
      color: BLUE,
    }),
    path(
      [
        [x0 + 30, y0 - 10],
        [x1 - 30, y0 - 10],
      ],
      { color: RED, width: 2, rough: 0 },
      { arrow: true },
    ),
    path(
      [
        [x1 - 30, y1 + 12],
        [x0 + 30, y1 + 12],
      ],
      { color: RED, width: 2, rough: 0 },
      { arrow: true },
    ),
    path(ring(ac, 28), chalk(), { hand: true }),
  ];
  return {
    name: "circuit",
    title: "电流表测灯泡电流、电压表测灯泡两端电压",
    subject: "物理·电学",
    w: 480,
    h: 330,
    anchors: { A: ac, V: vc, L: lc },
    prims,
    notes,
  };
};

/** ⑤ 化学·实验：加热高锰酸钾制氧气，排水法收集 */
const apparatus = (): Figure => {
  const prims: Prim[] = [];
  // 铁架台
  prims.push(
    path(
      [
        [30, 330],
        [150, 330],
      ],
      ink(3),
    ),
  );
  prims.push(
    path(
      [
        [60, 330],
        [60, 70],
      ],
      ink(3),
    ),
  );
  // 试管：管口略向下倾斜（试管底在左上，口在右下）
  const tilt = 12;
  const mouth: P = [250, 170];
  const axis = rot([-1, 0], tilt);
  const bottom = add(mouth, mul(axis, 170));
  const nrm: P = [axis[1], -axis[0]];
  const r = 16;
  const upperM = add(mouth, mul(nrm, r));
  const lowerM = add(mouth, mul(nrm, -r));
  const upperB = add(bottom, mul(nrm, r));
  const lowerB = add(bottom, mul(nrm, -r));
  const a0 = (Math.atan2(nrm[1], nrm[0]) * 180) / Math.PI;
  prims.push(path([upperM, upperB], ink()));
  prims.push(path(arcPts(bottom, r, a0, a0 + 180, 16), ink()));
  prims.push(path([lowerB, lowerM], ink()));
  // 夹子
  const clampAt = lerp(mouth, bottom, 0.3);
  prims.push(
    path([[60, clampAt[1] - 4], add(clampAt, mul(nrm, r + 4))], ink(2.5)),
  );
  // 药品（试管底部的一小堆）
  const pile = lerp(mouth, bottom, 0.82);
  prims.push(
    path(
      [
        add(pile, mul(nrm, -r + 2)),
        add(add(pile, mul(axis, 22)), mul(nrm, -r + 2)),
      ],
      { color: "#862e9c", width: 5, rough: 0 },
    ),
  );
  // 酒精灯
  const lampX = 150;
  prims.push(
    path(
      [
        [lampX - 30, 330],
        [lampX - 22, 286],
        [lampX + 22, 286],
        [lampX + 30, 330],
      ],
      ink(),
    ),
  );
  prims.push(
    path(
      [
        [lampX, 286],
        [lampX, 270],
      ],
      ink(2),
    ),
  );
  prims.push(
    path(
      [
        [lampX - 8, 268],
        [lampX, 236],
        [lampX + 8, 268],
        [lampX - 8, 268],
      ],
      { color: "#f08c00", width: 2, rough: 0 },
    ),
  );
  // 导管：从管口出来，弯下去进水槽
  const pipe0 = mouth;
  prims.push(path([pipe0, [330, 170], [330, 270], [372, 270]], ink(2)));
  // 水槽和集气瓶
  prims.push(
    path(
      [
        [300, 220],
        [300, 330],
        [500, 330],
        [500, 220],
      ],
      ink(),
    ),
  );
  prims.push(
    path(
      [
        [300, 240],
        [500, 240],
      ],
      { color: BLUE, width: 1.5, dash: true, rough: 0 },
    ),
  );
  prims.push(
    path(
      [
        [372, 200],
        [372, 300],
        [432, 300],
        [432, 200],
        [420, 196],
        [384, 196],
        [372, 200],
      ],
      ink(),
    ),
  );
  prims.push(text([92, 356], "铁架台", 16, "#555"));
  prims.push(text([150, 352], "酒精灯", 16, "#555"));
  prims.push(text([402, 352], "水槽", 16, "#555"));
  const cotton = add(mouth, mul(axis, 14));
  return {
    name: "apparatus",
    title: "加热高锰酸钾制取氧气（排水法收集）",
    subject: "化学·实验",
    w: 520,
    h: 370,
    anchors: { mouth, bottom, cotton, lamp: [lampX, 270], bottle: [402, 250] },
    prims,
    notes: [
      path(ring(cotton, 14), chalk(), { hand: true }),
      text(add(cotton, [40, -38]), "棉花", 16, RED),
      path(
        [add(mouth, [-120, 40]), add(mouth, [-4, 6])],
        { color: RED, width: 2, rough: 0 },
        { arrow: true },
      ),
      text(add(mouth, [-150, 58]), "管口略向下", 16, RED),
      path(
        [
          [372, 180],
          [432, 180],
        ],
        { ...marker, width: 10 },
      ),
    ],
  };
};

export const FIGURES: Record<string, () => Figure> = {
  geometry,
  function: fn,
  force,
  circuit,
  apparatus,
};

/** 把一张图整体平移、缩放（手机上整块缩放用） */
export const placeFigure = (fig: Figure, at: P, scale = 1): Figure => {
  const tp = (p: P): P => [at[0] + p[0] * scale, at[1] + p[1] * scale];
  const tprim = (pr: Prim): Prim =>
    pr.kind === "path"
      ? {
          ...pr,
          pts: pr.pts.map(tp),
          pen: { ...pr.pen, width: pr.pen.width * Math.max(scale, 0.75) },
        }
      : {
          ...pr,
          at: tp(pr.at),
          size: Math.max(12, Math.round(pr.size * Math.max(scale, 0.8))),
        };
  const anchors: Record<string, P> = {};
  for (const [k, v] of Object.entries(fig.anchors)) {
    anchors[k] = tp(v);
  }
  return {
    ...fig,
    w: fig.w * scale,
    h: fig.h * scale,
    anchors,
    prims: fig.prims.map(tprim),
    notes: fig.notes.map(tprim),
  };
};
