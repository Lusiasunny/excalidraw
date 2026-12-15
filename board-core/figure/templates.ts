/**
 * 物理、化学的图：模板。模型只填「键=值」，坐标由这里算，所以电路不会画歪、刻度一定对得上。
 *
 * 每件器材是一组（group），整组一起出现（方案 C），并记下外框作为锚点，讲解时按名字标注。
 * 模板后面可以跟「力」「标签」两种语句；别的行记为忽略（实测模型常在模板后面自己乱画）。
 */

import {
  add,
  arcPts,
  circlePts,
  dist,
  lerp,
  mul,
  rightMark,
  rot,
  segmentHitsBox,
  sub,
  unit,
} from "./geom.js";
import { num } from "./parse.js";
import {
  BLUE,
  boxOf,
  dashed,
  GREEN,
  GREY,
  ink,
  INK,
  ORANGE,
  PURPLE,
  RED,
  Sketch,
  subscript,
  textWidth,
  WATER,
} from "./sketch.js";

import type { Stmt } from "./parse.js";
import type { Anchor, FigureCheck, FigureKind, P } from "./types.js";

export interface TemplateResult {
  kind: FigureKind;
  sk: Sketch;
  directions: Record<string, P>;
  errors: string[];
  checks: FigureCheck[];
  ignored: string[];
}

/** 「点=A:0.2」「电源:U」「倾角 30°」统一拆成词 */
export const tokens = (words: string[]) =>
  words
    .flatMap((w) => w.split(/[=＝:：,，]/))
    .map((w) => w.trim())
    .filter(Boolean);

export const BASIC_DIRS: Record<string, P> = {
  上: [0, -1],
  向上: [0, -1],
  竖直向上: [0, -1],
  下: [0, 1],
  向下: [0, 1],
  竖直向下: [0, 1],
  左: [-1, 0],
  向左: [-1, 0],
  水平向左: [-1, 0],
  右: [1, 0],
  向右: [1, 0],
  水平向右: [1, 0],
};

const closestOnSegment = (p: P, a: P, b: P): P => {
  const ab = sub(b, a);
  const d = ab[0] * ab[0] + ab[1] * ab[1];
  const t =
    d < 1e-12
      ? 0
      : Math.max(
          0,
          Math.min(1, ((p[0] - a[0]) * ab[0] + (p[1] - a[1]) * ab[1]) / d),
        );
  return add(a, mul(ab, t));
};

const anchorPoint = (a: Anchor): P =>
  a.kind === "segment" ? lerp(a.a, a.b, 0.5) : a.at;

// ─────────────────────────── 斜面 ───────────────────────────

const incline = (toks: string[], sk: Sketch, dirs: Record<string, P>) => {
  let deg = 30;
  let at = 0.55;
  for (let i = 0; i < toks.length; i++) {
    if (/^(倾角|角度?|角)$/.test(toks[i]) && num(toks[i + 1]) !== null) {
      deg = num(toks[i + 1])!;
    } else if (/°|度$/.test(toks[i]) && num(toks[i]) !== null) {
      deg = num(toks[i])!;
    } else if (/^木块|物块|物体$/.test(toks[i])) {
      const v = toks[i + 1];
      at =
        v === "顶端" || v === "上" || v === "上端"
          ? 0.75
          : v === "底端" || v === "下" || v === "下端"
          ? 0.3
          : at;
    }
  }
  deg = Math.max(10, Math.min(60, deg));
  const th = (deg * Math.PI) / 180;
  const base = Math.min(340, 230 / Math.tan(th));
  const L: P = [40, 300];
  const R: P = [40 + base, 300];
  const T: P = [R[0], 300 - base * Math.tan(th)];
  const dir = unit(sub(T, L));
  const nrm: P = [dir[1], -dir[0]];
  sk.part("斜面", () => {
    sk.path(
      [
        [L[0] - 20, L[1]],
        [R[0] + 30, R[1]],
      ],
      ink(2),
    );
    sk.path([L, T, R], ink(2));
  });
  sk.anchors.斜面 = { kind: "segment", a: L, b: T };
  sk.part("倾角", () => {
    sk.path(arcPts(L, 44, -deg, 0, 12), ink(1.5));
    const mid = rot([1, 0], -deg / 2);
    sk.text(add(L, mul(mid, 66)), `${deg}°`, 17);
  });
  sk.anchors.倾角 = { kind: "angle", at: L, a: R, b: T };
  sk.anchors.底角 = sk.anchors.倾角;
  const c = lerp(L, T, at);
  const bw = 78;
  const bh = 46;
  const p0 = add(c, mul(dir, -bw / 2));
  const p1 = add(c, mul(dir, bw / 2));
  const p2 = add(p1, mul(nrm, bh));
  const p3 = add(p0, mul(nrm, bh));
  sk.part("木块", () => {
    sk.path([p0, p1, p2, p3, p0], ink(2));
  });
  const g = add(c, mul(nrm, bh / 2));
  sk.anchors.重心 = { kind: "point", at: g };
  sk.anchors.接触面 = { kind: "point", at: c };
  sk.anchors.物块 = sk.anchors.木块;
  sk.anchors.物体 = sk.anchors.木块;
  Object.assign(dirs, BASIC_DIRS, {
    垂直斜面向上: nrm,
    垂直于斜面向上: nrm,
    垂直斜面: nrm,
    垂直斜面向下: mul(nrm, -1),
    沿斜面向上: dir,
    沿斜面向下: mul(dir, -1),
  });
};

// ─────────────────────────── 杠杆 ───────────────────────────

const lever = (
  toks: string[],
  sk: Sketch,
  dirs: Record<string, P>,
  errors: string[],
) => {
  let pivot = "O";
  const pos: Record<string, number> = {};
  const order: string[] = [];
  let hang: string | null = null;
  let hangLabel = "G";
  let pull: string | null = null;
  let pullDir: P = [0, -1];
  const pullLabel = "F";
  const FILL = /^(支点名|点名|位置|名|在|处|点|的)$/;
  const nextName = (i: number) => {
    for (let j = i + 1; j < toks.length; j++) {
      if (FILL.test(toks[j])) {
        continue;
      }
      return /^[A-Z][0-9'′]*$/.test(toks[j]) ? { n: toks[j], j } : null;
    }
    return null;
  };
  const setPos = (n: string, d: number) => {
    if (!(n in pos)) {
      order.push(n);
    }
    pos[n] = d;
  };
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    if (/^支点名?$/.test(t)) {
      const x = nextName(i);
      if (x) {
        pivot = x.n;
        i = x.j;
      }
    } else if (/^(挂重|重物|物体|挂)$/.test(t)) {
      const x = nextName(i);
      if (x) {
        hang = x.n;
        i = x.j;
        if (
          toks[i + 1] &&
          /^[A-Z]$/.test(toks[i + 1]) &&
          toks[i + 1] !== hang &&
          !(toks[i + 1] in pos)
        ) {
          hangLabel = toks[++i];
        }
      }
    } else if (/^(拉力|力|动力)$/.test(t)) {
      const x = nextName(i);
      if (x) {
        pull = x.n;
        i = x.j;
        const d = toks[i + 1];
        if (d && BASIC_DIRS[d]) {
          pullDir = BASIC_DIRS[d];
          i++;
        }
      }
    } else if (/^[A-Z][0-9'′]*$/.test(t) || /^点名?$/.test(t)) {
      const x = /^点名?$/.test(t) ? nextName(i) : { n: t, j: i };
      if (!x) {
        continue;
      }
      let j = x.j + 1;
      while (j < toks.length && FILL.test(toks[j])) {
        j++;
      }
      const v = num(toks[j]);
      if (v !== null) {
        setPos(x.n, v);
        i = j;
      } else if (!(x.n in pos) && x.n !== pivot) {
        setPos(x.n, NaN);
        i = x.j;
      }
    } else if (/^[A-Z][A-Z]$/.test(t) && num(toks[i + 1]) !== null) {
      // OA 0.2、AB 0.2：线段长
      const [a, b] = [t[0], t[1]];
      const v = num(toks[i + 1])!;
      const pa = a === pivot ? 0 : pos[a];
      if (pa !== undefined && !Number.isNaN(pa)) {
        setPos(b, pa + (pa < 0 ? -v : v));
      } else if (b === pivot) {
        setPos(a, v);
      }
      i++;
    } else if (/^F\d?$|^G$/.test(t)) {
      // 拉力名、重力名
    }
  }
  delete pos[pivot];
  const known = Object.values(pos).filter((v) => !Number.isNaN(v));
  let k = known.length
    ? Math.max(...known.map(Math.abs)) / Math.max(1, order.length)
    : 1;
  order.forEach((n, i) => {
    if (Number.isNaN(pos[n])) {
      pos[n] = (i + 1) * k;
    }
  });
  if (!order.length) {
    errors.push(
      "杠杆要写点的位置：「模板 杠杆 支点=O 点=A:0.2 点=B:0.4 挂重=A 拉力=B:上」",
    );
    ["A", "B"].forEach((n, i) => setPos(n, i + 1));
  }
  if (hang && !(hang in pos) && hang !== pivot) {
    errors.push(`挂重的点 ${hang} 没有位置`);
    hang = null;
  }
  if (pull && !(pull in pos) && pull !== pivot) {
    errors.push(`拉力的点 ${pull} 没有位置`);
    pull = null;
  }
  const ds = [0, ...Object.values(pos)];
  const lo = Math.min(...ds);
  const hi = Math.max(...ds);
  k = 300 / Math.max(hi - lo, 1e-6);
  const X = (d: number) => 50 + (d - lo) * k;
  const y = 120;
  const x0 = X(lo) - 14;
  const x1 = X(hi) + 14;
  const at = (n: string): P => [X(n === pivot ? 0 : pos[n]), y];
  sk.part("杠杆", () => {
    sk.path(
      [
        [x0, y - 5],
        [x1, y - 5],
        [x1, y + 5],
        [x0, y + 5],
        [x0, y - 5],
      ],
      ink(1.8),
    );
  });
  sk.part("支点", () => {
    const px = X(0);
    sk.path(
      [
        [px, y + 5],
        [px - 14, y + 34],
        [px + 14, y + 34],
        [px, y + 5],
      ],
      ink(1.6),
    );
    sk.path(
      [
        [px - 26, y + 34],
        [px + 26, y + 34],
      ],
      ink(2),
    );
    for (let i = -2; i <= 2; i++) {
      sk.path(
        [
          [px + i * 10 - 4, y + 42],
          [px + i * 10 + 4, y + 34],
        ],
        ink(1, GREY),
      );
    }
    sk.text([px - 22, y - 16], pivot, 18);
  });
  sk.anchors[pivot] = { kind: "point", at: [X(0), y] };
  for (const n of order) {
    const p = at(n);
    sk.part(null, () => {
      sk.path(
        [
          [p[0], y - 5],
          [p[0], y + 5],
        ],
        ink(1.5),
      );
      // 拉力的箭头在这个点上：字放到箭头另一边，不压线
      const busy = n === pull;
      sk.text(
        [busy ? p[0] - 16 : p[0], busy && pullDir[1] > 0 ? y + 22 : y - 18],
        n,
        18,
      );
    });
    sk.anchors[n] = { kind: "point", at: p };
  }
  if (hang) {
    const p = at(hang);
    sk.part("重物", () => {
      sk.path(
        [
          [p[0], y + 5],
          [p[0], y + 52],
        ],
        ink(1.5),
      );
      sk.path(
        [
          [p[0] - 20, y + 52],
          [p[0] + 20, y + 52],
          [p[0] + 20, y + 86],
          [p[0] - 20, y + 86],
          [p[0] - 20, y + 52],
        ],
        ink(1.8),
      );
      sk.text([p[0], y + 69], hangLabel, 18);
    });
    sk.anchors[hangLabel] = sk.anchors.重物;
    sk.anchors.物体 = sk.anchors.重物;
  }
  if (pull) {
    const p = at(pull);
    const tip = add(p, mul(pullDir, 76));
    sk.part(pullLabel, () => {
      sk.path([add(p, mul(pullDir, 6)), tip], ink(2), { arrow: true });
      sk.text(add(tip, [14, pullDir[1] < 0 ? 10 : -10]), pullLabel, 18);
    });
    sk.anchors[pullLabel] = { kind: "segment", a: p, b: tip };
  }
  // 力臂、线段：OA、OB、AB 都能标
  const names = [pivot, ...order];
  for (const a of names) {
    for (const b of names) {
      if (a !== b) {
        sk.anchors[`${a}${b}`] = { kind: "segment", a: at(a), b: at(b) };
      }
    }
  }
  // 力臂：杠杆水平、力竖直时就是支点到作用点（讲「动力臂是 OB」时描出来；12-15 P1 只标了一个力臂）
  if (hang && hang !== pivot) {
    sk.anchors.阻力臂 = { kind: "segment", a: at(pivot), b: at(hang) };
  }
  if (pull && pull !== pivot && Math.abs(pullDir[0]) < 1e-9) {
    sk.anchors.动力臂 = { kind: "segment", a: at(pivot), b: at(pull) };
  }
  Object.assign(dirs, BASIC_DIRS);
  void pullLabel;
};

// ─────────────────────────── 电路 ───────────────────────────

type CompType =
  | "电源"
  | "开关"
  | "电流表"
  | "电压表"
  | "电阻"
  | "灯"
  | "变阻器";
const COMP: Record<string, CompType> = {
  电源: "电源",
  电池: "电源",
  开关: "开关",
  电流表: "电流表",
  电压表: "电压表",
  电阻: "电阻",
  定值电阻: "电阻",
  灯: "灯",
  灯泡: "灯",
  小灯泡: "灯",
  滑动变阻器: "变阻器",
  变阻器: "变阻器",
};
interface Comp {
  type: CompType;
  name: string;
  across?: string;
}

const drawComp = (
  sk: Sketch,
  c: Comp,
  mid: P,
  along: P,
  outward: P,
  slot: number,
) => {
  // 在 mid 处、沿 along 方向放一个元件，左右各留导线；标签放在 outward 一侧
  const a = add(mid, mul(along, -slot / 2));
  const b = add(mid, mul(along, slot / 2));
  const n: P = [-along[1], along[0]];
  const label = subscript(c.name);
  const lab = (d: number) => sk.text(add(mid, mul(outward, d)), label, 17);
  switch (c.type) {
    case "电阻":
    case "变阻器": {
      const hw = 24;
      const hh = 9;
      sk.path([a, add(mid, mul(along, -hw))], ink(2));
      sk.path(
        [
          add(add(mid, mul(along, -hw)), mul(n, -hh)),
          add(add(mid, mul(along, hw)), mul(n, -hh)),
          add(add(mid, mul(along, hw)), mul(n, hh)),
          add(add(mid, mul(along, -hw)), mul(n, hh)),
          add(add(mid, mul(along, -hw)), mul(n, -hh)),
        ],
        ink(2),
      );
      sk.path([add(mid, mul(along, hw)), b], ink(2));
      if (c.type === "变阻器") {
        sk.path(
          [
            add(add(mid, mul(along, 10)), mul(outward, 30)),
            add(add(mid, mul(along, 4)), mul(outward, 10)),
          ],
          ink(1.5),
          { arrow: true },
        );
        lab(46);
      } else {
        lab(24);
      }
      return;
    }
    case "灯":
    case "电流表":
    case "电压表": {
      const r = c.type === "灯" ? 13 : 15;
      sk.path([a, add(mid, mul(along, -r))], ink(2));
      sk.path(circlePts(mid, r, 36), ink(2));
      sk.path([add(mid, mul(along, r)), b], ink(2));
      if (c.type === "灯") {
        const d = r * 0.7;
        sk.path([add(mid, [-d, -d]), add(mid, [d, d])], ink(1.5));
        sk.path([add(mid, [d, -d]), add(mid, [-d, d])], ink(1.5));
        lab(28);
      } else {
        const letter = c.type === "电流表" ? "A" : "V";
        sk.text(mid, letter, 18);
        if (c.name !== letter) {
          lab(30);
        }
      }
      return;
    }
    case "开关": {
      const l = add(mid, mul(along, -16));
      const r = add(mid, mul(along, 16));
      sk.path([a, add(l, mul(along, -3))], ink(2));
      sk.path(circlePts(l, 3, 10), ink(1.5));
      sk.path([l, add(add(r, mul(along, -2)), mul(outward, 16))], ink(2));
      sk.path(circlePts(r, 3, 10), ink(1.5));
      sk.path([add(r, mul(along, 3)), b], ink(2));
      lab(28);
      return;
    }
    case "电源": {
      sk.path([a, add(mid, mul(along, -5))], ink(2));
      sk.path(
        [
          add(add(mid, mul(along, -5)), mul(n, -16)),
          add(add(mid, mul(along, -5)), mul(n, 16)),
        ],
        ink(2.5),
      );
      sk.path(
        [
          add(add(mid, mul(along, 5)), mul(n, -8)),
          add(add(mid, mul(along, 5)), mul(n, 8)),
        ],
        ink(4.5),
      );
      sk.path([add(mid, mul(along, 5)), b], ink(2));
      lab(28);
    }
  }
};

const circuit = (stmts: Stmt[], sk: Sketch, errors: string[]) => {
  const comps: Comp[] = [];
  const meters: Comp[] = [];
  let mode: "串联" | "并联" = "串联";
  let pending: Comp[] = [];
  const flush = () => {
    if (mode === "并联") {
      const v = pending.find((c) => c.type === "电压表");
      const target = pending.find((c) => c !== v && c.type !== "电压表");
      if (v && target) {
        v.across = target.name;
        meters.push(v);
        // 「并联 电压表=V 电阻=R1」里的 R1 指已有的元件，不是新元件
        if (!comps.some((c) => c.name === target.name)) {
          comps.push(target);
        }
      } else {
        comps.push(...pending);
      }
    } else {
      comps.push(...pending);
    }
    pending = [];
  };
  for (const s of stmts) {
    const toks = tokens(
      s.kw === "模板" ? s.words.slice(1) : [s.kw, ...s.words],
    );
    for (let i = 0; i < toks.length; i++) {
      const t = toks[i];
      if (t === "串联" || t === "并联") {
        flush();
        mode = t;
        continue;
      }
      if (t === "在" || t === "两端" || t === "测") {
        const target = toks[i + 1];
        const v = pending.find((c) => c.type === "电压表");
        if (v && target) {
          v.across = target;
          i++;
        }
        continue;
      }
      const type = COMP[t];
      if (type) {
        const nameTok = toks[i + 1];
        const name =
          nameTok &&
          !COMP[nameTok] &&
          nameTok !== "串联" &&
          nameTok !== "并联" &&
          /^[A-Za-z][A-Za-z0-9₀-₉']*$/.test(nameTok)
            ? nameTok
            : type === "电源"
            ? "电源"
            : type === "电流表"
            ? "A"
            : type === "电压表"
            ? "V"
            : type === "开关"
            ? "S"
            : t;
        if (name !== t && nameTok === name) {
          i++;
        }
        const existing = comps.find((c) => c.name === name);
        if (mode === "并联" && existing) {
          pending.push(existing);
        } else {
          pending.push({ type, name });
        }
      }
    }
  }
  flush();
  // 电压表：写在串联里也当作测某个元件（「在=R1」）；没写测谁的，测第一个用电器
  for (const c of [...comps]) {
    if (c.type === "电压表") {
      comps.splice(comps.indexOf(c), 1);
      meters.push(c);
    }
  }
  for (const m of meters) {
    if (!m.across || !comps.some((c) => c.name === m.across)) {
      const load = comps.find(
        (c) => c.type === "电阻" || c.type === "灯" || c.type === "变阻器",
      );
      if (m.across) {
        errors.push(`电压表 ${m.name} 测的 ${m.across} 不在电路里`);
      }
      m.across = load?.name;
    }
  }
  let battery = comps.find((c) => c.type === "电源");
  if (!battery) {
    battery = { type: "电源", name: "电源" };
  } else {
    comps.splice(comps.indexOf(battery), 1);
  }
  if (!comps.length) {
    errors.push("电路里没有元件：「模板 电路 串联 电源=U 开关=S 电阻=R1」");
  }
  // 用电器放上边，开关、电流表放下边（课本电路图常见的样子）
  const loads = comps.filter(
    (c) => c.type === "电阻" || c.type === "灯" || c.type === "变阻器",
  );
  const others = comps.filter((c) => !loads.includes(c));
  let top = loads;
  let bottom = others;
  if (!top.length || !bottom.length) {
    const all = [...top, ...bottom];
    top = all.slice(0, Math.ceil(all.length / 2));
    bottom = all.slice(Math.ceil(all.length / 2));
  }
  const slot = 70;
  const gap = 26;
  const span = Math.max(top.length, bottom.length, 2) * (slot + gap) + gap;
  const xl = 60;
  const xr = xl + span;
  const yt = 70;
  const yb = 250;
  const wire = (pts: P[]) => sk.path(pts, ink(2));
  const centers: Record<string, { mid: P; along: P; outward: P }> = {};
  // 电源在左边：长线（正极）朝上
  sk.part(battery.name, () => {
    const mid: P = [xl, (yt + yb) / 2];
    wire([[xl, yt], add(mid, [0, -slot / 2])]);
    drawComp(sk, battery!, mid, [0, 1], [-1, 0], slot);
    wire([add(mid, [0, slot / 2]), [xl, yb]]);
    centers[battery!.name] = { mid, along: [0, 1], outward: [-1, 0] };
  });
  const place = (list: Comp[], y: number, leftToRight: boolean, outward: P) => {
    const step = (xr - xl) / (list.length + 1);
    const xs = list.map((_, i) => xl + step * (i + 1));
    const order = leftToRight ? xs : [...xs].reverse();
    let prev: P = leftToRight ? [xl, y] : [xr, y];
    list.forEach((c, i) => {
      const mid: P = [order[i], y];
      const along: P = [leftToRight ? 1 : -1, 0];
      sk.part(null, () => wire([prev, add(mid, mul(along, -slot / 2))]));
      sk.part(c.name, () => drawComp(sk, c, mid, along, outward, slot));
      centers[c.name] = { mid, along, outward };
      prev = add(mid, mul(along, slot / 2));
    });
    sk.part(null, () => wire([prev, leftToRight ? [xr, y] : [xl, y]]));
  };
  place(top, yt, true, [0, -1]);
  sk.part(null, () =>
    wire([
      [xr, yt],
      [xr, yb],
    ]),
  );
  place(bottom, yb, false, [0, 1]);
  // 电压表：并在元件两端，画在电路里面一侧
  for (const m of meters) {
    const t = m.across ? centers[m.across] : undefined;
    if (!t) {
      continue;
    }
    sk.part(m.name, () => {
      const inward = mul(t.outward, -1);
      const a = add(t.mid, mul(t.along, -slot / 2 - 6));
      const b = add(t.mid, mul(t.along, slot / 2 + 6));
      const depth = 58;
      const vm = add(t.mid, mul(inward, depth));
      const pen = ink(1.6);
      sk.path([a, add(a, mul(inward, depth)), add(vm, mul(t.along, -15))], pen);
      sk.path(circlePts(vm, 15, 36), pen);
      sk.text(vm, "V", 18);
      sk.path([add(vm, mul(t.along, 15)), add(b, mul(inward, depth)), b], pen);
      sk.path(circlePts(a, 2.5, 8), ink(3));
      sk.path(circlePts(b, 2.5, 8), ink(3));
      if (m.name !== "V") {
        sk.text(add(vm, mul(t.along, 30)), subscript(m.name), 17);
      }
    });
  }
  sk.anchors.电路 = boxOf(sk.prims)!;
  // 电流方向：从正极出发，沿上边从左到右
  sk.anchors.电流方向 = {
    kind: "segment",
    a: [xl + 20, yt - 14],
    b: [xr - 20, yt - 14],
  };
  sk.anchors.电流 = sk.anchors.电流方向;
};

// ─────────────────────────── 光具座 ───────────────────────────

const bench = (toks: string[], sk: Sketch, errors: string[]) => {
  let candle = 20;
  let lens = 50;
  let screen = 85;
  let f: number | null = null;
  let scaleLen = 100;
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    const v = num(toks[i + 1]);
    const v2 = num(toks[i + 2]);
    if (/^蜡烛$/.test(t) && v !== null) {
      candle = v;
    } else if (/^(凸透镜|透镜)$/.test(t) && v !== null) {
      lens = v;
    } else if (/^光屏$/.test(t) && v !== null && v2 === null) {
      screen = v;
    } else if (/^焦距|f$/.test(t) && v !== null) {
      f = v;
    } else if (/^(长度?|量程|刻度)$/.test(t) && v !== null) {
      scaleLen = v;
    }
  }
  if (!(candle < lens)) {
    errors.push(`蜡烛（${candle}）应在凸透镜（${lens}）左边`);
  }
  scaleLen = Math.max(scaleLen, candle, lens, screen);
  const k = 460 / scaleLen;
  const X = (c: number) => 40 + c * k;
  const y = 250;
  sk.part("光具座", () => {
    sk.path(
      [
        [X(0) - 12, y],
        [X(scaleLen) + 12, y],
        [X(scaleLen) + 12, y + 22],
        [X(0) - 12, y + 22],
        [X(0) - 12, y],
      ],
      ink(1.6),
    );
    for (let c = 0; c <= scaleLen; c += 5) {
      sk.path(
        [
          [X(c), y],
          [X(c), y + (c % 10 === 0 ? 11 : 6)],
        ],
        ink(1, INK),
      );
    }
    for (let c = 0; c <= scaleLen; c += 10) {
      sk.text([X(c), y + 36], String(c), 13);
    }
    sk.text([X(scaleLen) + 30, y + 36], "cm", 13);
  });
  sk.part("蜡烛", () => {
    const x = X(candle);
    sk.path(
      [
        [x - 7, y],
        [x - 7, y - 70],
        [x + 7, y - 70],
        [x + 7, y],
        [x - 7, y],
      ],
      ink(1.6),
    );
    sk.path(
      [
        [x, y - 70],
        [x, y - 76],
      ],
      ink(1.2),
    );
    sk.path(
      [
        [x, y - 76],
        [x - 7, y - 88],
        [x, y - 106],
        [x + 7, y - 88],
        [x, y - 76],
      ],
      ink(1.6, ORANGE),
    );
  });
  sk.part("凸透镜", () => {
    const x = X(lens);
    const pts: P[] = [];
    for (let i = 0; i <= 40; i++) {
      const a = (i / 40) * Math.PI * 2;
      pts.push([x + 9 * Math.cos(a), y - 70 + 56 * Math.sin(a)]);
    }
    sk.path(pts, ink(1.6));
    sk.path(
      [
        [x, y - 14],
        [x, y],
      ],
      ink(1.6),
    );
  });
  sk.part("光屏", () => {
    const x = X(screen);
    sk.path(
      [
        [x - 4, y],
        [x - 4, y - 130],
        [x + 4, y - 130],
        [x + 4, y],
        [x - 4, y],
      ],
      ink(1.6),
    );
  });
  sk.anchors.透镜 = sk.anchors.凸透镜;
  sk.anchors.烛焰 = { kind: "point", at: [X(candle), y - 92] };
  sk.anchors.物距 = {
    kind: "segment",
    a: [X(candle), y - 2],
    b: [X(lens), y - 2],
  };
  sk.anchors.像距 = {
    kind: "segment",
    a: [X(lens), y - 2],
    b: [X(screen), y - 2],
  };
  for (let c = 0; c <= scaleLen; c += 10) {
    sk.anchors[`${c}cm`] = { kind: "point", at: [X(c), y + 36] };
  }
  if (f !== null && f > 0) {
    // 焦点和二倍焦距：讲解层，讲到「f」「2f」时才画
    const marks: [string, number][] = [
      ["F", lens - f],
      ["2F", lens - 2 * f],
      ["F'", lens + f],
      ["2F'", lens + 2 * f],
    ];
    for (const [n, c] of marks) {
      if (c < 0 || c > scaleLen) {
        continue;
      }
      sk.anchors[n] = { kind: "point", at: [X(c), y - 2] };
      const old = { step: sk.step, layer: sk.layer };
      sk.step = 1;
      sk.layer = n.includes("2") ? "2f" : "f";
      sk.part(null, () => {
        sk.path(
          [
            [X(c), y - 2],
            [X(c), y - 16],
          ],
          ink(2, BLUE),
        );
        sk.text([X(c), y - 26], n, 15, BLUE);
      });
      sk.step = old.step;
      sk.layer = old.layer;
    }
    sk.anchors.f = sk.anchors.F;
    sk.anchors["2f"] = sk.anchors["2F"];
  }
};

// ─────────────────────────── 实验装置 ───────────────────────────

const ALIAS: Record<string, string[]> = {
  酒精灯: ["酒精灯", "灯"],
  试管: ["试管", "大试管"],
  集气瓶: ["集气瓶", "瓶"],
  铁架台: ["铁架台"],
  水槽: ["水槽"],
  导管: ["导管", "导气管"],
  棉花: ["棉花", "一团棉花"],
  锥形瓶: ["锥形瓶"],
  长颈漏斗: ["长颈漏斗", "漏斗"],
  分液漏斗: ["分液漏斗"],
  澄清石灰水: ["澄清石灰水", "石灰水"],
  橡皮塞: ["橡皮塞", "胶塞", "塞子"],
  玻璃片: ["玻璃片"],
  电源: ["电源", "电池"],
};

const partName = (sk: Sketch, word: string): string | null => {
  if (sk.anchors[word]) {
    return word;
  }
  for (const [k, names] of Object.entries(ALIAS)) {
    if (names.includes(word) && sk.anchors[k]) {
      return k;
    }
  }
  return null;
};

/** 加热固体制气（高锰酸钾、氯酸钾），排水法收集 */
const heatSolid = (sk: Sketch, cotton: boolean, drug: string) => {
  const M: P = [232, 236];
  const axis = rot([-1, 0], 12);
  const B = add(M, mul(axis, 160));
  const nrm: P = [axis[1], -axis[0]];
  const r = 15;
  sk.part("铁架台", () => {
    sk.path(
      [
        [20, 340],
        [140, 340],
      ],
      ink(4),
    );
    sk.path(
      [
        [42, 340],
        [42, 90],
      ],
      ink(3),
    );
    const c = lerp(M, B, 0.38);
    sk.path([[42, c[1] - 26], add(c, mul(nrm, -(r + 2)))], ink(2.5));
  });
  sk.part("试管", () => {
    const a0 = (Math.atan2(nrm[1], nrm[0]) * 180) / Math.PI;
    sk.path([add(M, mul(nrm, r)), add(B, mul(nrm, r))], ink(2));
    sk.path(arcPts(B, r, a0, a0 + 180, 16), ink(2));
    sk.path([add(B, mul(nrm, -r)), add(M, mul(nrm, -r))], ink(2));
  });
  sk.anchors.试管口 = { kind: "point", at: M };
  sk.anchors.管口 = sk.anchors.试管口;
  sk.anchors.试管底 = { kind: "point", at: B };
  sk.part(drug, () => {
    const p = lerp(M, B, 0.84);
    const base = add(p, mul(nrm, r - 3));
    sk.path([add(base, mul(axis, -16)), add(base, mul(axis, 18))], {
      color: PURPLE,
      width: 6,
      rough: 0,
    });
  });
  sk.anchors.药品 = sk.anchors[drug];
  if (cotton) {
    sk.part("棉花", () => {
      const c = add(M, mul(axis, 16));
      sk.path(
        [0, 1, 2, 3, 4, 5, 6].map((i) =>
          add(c, [
            Math.cos(i * 1.1) * (6 + (i % 2) * 3),
            Math.sin(i * 1.1) * (6 + (i % 2) * 3),
          ]),
        ),
        ink(1.6, GREY),
      );
    });
  }
  sk.part("橡皮塞", () => {
    const a = add(M, mul(axis, 8));
    const b = add(M, mul(axis, -6));
    sk.path(
      [
        add(a, mul(nrm, r + 1)),
        add(b, mul(nrm, r + 3)),
        add(b, mul(nrm, -r - 3)),
        add(a, mul(nrm, -r - 1)),
        add(a, mul(nrm, r + 1)),
      ],
      ink(1.8),
    );
  });
  const lx = lerp(M, B, 0.72)[0];
  sk.part("酒精灯", () => {
    sk.path(
      [
        [lx - 30, 340],
        [lx - 22, 298],
        [lx + 22, 298],
        [lx + 30, 340],
        [lx - 30, 340],
      ],
      ink(2),
    );
    sk.path(
      [
        [lx, 298],
        [lx, 287],
      ],
      ink(2),
    );
    sk.path(
      [
        [lx - 9, 286],
        [lx, 232],
        [lx + 9, 286],
        [lx - 9, 286],
      ],
      ink(1.8, ORANGE),
    );
  });
  const p0 = add(M, mul(axis, -6));
  const p1 = add(M, mul(axis, -72));
  const end: P = [392, 304];
  sk.part("导管", () => {
    sk.path([p0, p1, [p1[0], 326], [end[0], 326], end], ink(2.5));
  });
  sk.anchors.导管 = { kind: "segment", a: p0, b: p1 };
  sk.anchors.导管口 = { kind: "point", at: end };
  sk.anchors.倒吸 = {
    kind: "segment",
    a: [p1[0] + 4, 318],
    b: add(p1, [4, -6]),
  };
  sk.part("水槽", () => {
    sk.path(
      [
        [270, 270],
        [270, 340],
        [510, 340],
        [510, 270],
      ],
      ink(2),
    );
    sk.path(
      [
        [270, 286],
        [510, 286],
      ],
      dashed(WATER, 1.5),
    );
  });
  sk.anchors.水 = { kind: "segment", a: [270, 286], b: [510, 286] };
  sk.part("集气瓶", () => {
    sk.path(
      [
        [382, 312],
        [382, 298],
        [362, 288],
        [362, 190],
        [422, 190],
        [422, 288],
        [402, 298],
        [402, 312],
      ],
      ink(2),
    );
  });
};

/** 锥形瓶 + 漏斗（固液不加热） */
const flask = (
  sk: Sketch,
  funnel: "长颈漏斗" | "分液漏斗",
  liquidY: number,
  solid: string,
  liquid: string,
) => {
  const cx = 100;
  const halfAt = (y: number) => (y <= 185 ? 15 : 15 + ((y - 185) / 115) * 42);
  sk.part("锥形瓶", () => {
    sk.path(
      [
        [cx - 15, 150],
        [cx - 15, 185],
        [cx - 57, 300],
        [cx + 57, 300],
        [cx + 15, 185],
        [cx + 15, 150],
      ],
      ink(2),
    );
  });
  sk.part(liquid, () => {
    sk.path(
      [
        [cx - halfAt(liquidY) + 2, liquidY],
        [cx + halfAt(liquidY) - 2, liquidY],
      ],
      ink(1.6, WATER),
    );
  });
  sk.anchors.液面 = sk.anchors[liquid];
  sk.part(solid, () => {
    for (const x of [-30, -6, 20]) {
      sk.path(
        [
          [cx + x - 8, 299],
          [cx + x, 289],
          [cx + x + 8, 299],
        ],
        ink(2, GREY),
      );
    }
  });
  sk.part("橡皮塞", () => {
    sk.path(
      [
        [cx - 19, 140],
        [cx + 19, 140],
        [cx + 16, 158],
        [cx - 16, 158],
        [cx - 19, 140],
      ],
      ink(1.8),
    );
  });
  const fx = cx - 6;
  if (funnel === "长颈漏斗") {
    const lowEnd = liquidY + 14;
    sk.part("长颈漏斗", () => {
      sk.path(
        [
          [fx - 22, 50],
          [fx + 22, 50],
          [fx + 2, 84],
          [fx + 2, lowEnd],
          [fx - 2, lowEnd],
          [fx - 2, 84],
          [fx - 22, 50],
        ],
        ink(2),
      );
    });
    sk.anchors.长颈漏斗下端 = { kind: "point", at: [fx, lowEnd] };
    sk.anchors.漏斗下端 = sk.anchors.长颈漏斗下端;
  } else {
    sk.part("分液漏斗", () => {
      sk.path(
        [
          [fx - 8, 96],
          [fx - 22, 70],
          [fx - 14, 46],
          [fx + 14, 46],
          [fx + 22, 70],
          [fx + 8, 96],
          [fx - 8, 96],
        ],
        ink(2),
      );
      sk.path(
        [
          [fx - 12, 106],
          [fx + 12, 106],
        ],
        ink(3),
      );
      sk.path(
        [
          [fx, 96],
          [fx, 200],
        ],
        ink(2),
      );
    });
  }
  return { cx, pipeX: cx + 9 };
};

const co2 = (sk: Sketch) => {
  const { pipeX } = flask(sk, "长颈漏斗", 236, "大理石", "稀盐酸");
  sk.part("导管", () => {
    sk.path(
      [
        [pipeX, 150],
        [pipeX, 96],
        [262, 96],
        [262, 248],
      ],
      ink(2.5),
    );
  });
  sk.anchors.导管 = { kind: "segment", a: [pipeX + 10, 96], b: [252, 96] };
  sk.anchors.气体流向 = { kind: "segment", a: [pipeX + 20, 84], b: [246, 84] };
  sk.part("试管", () => {
    sk.path(
      [
        [242, 126],
        [242, 256],
        ...arcPts([262, 256], 20, 180, 0, 12),
        [282, 256],
        [282, 126],
      ],
      ink(2),
    );
  });
  sk.part("澄清石灰水", () => {
    sk.path(
      [
        [244, 206],
        [280, 206],
      ],
      ink(1.6, WATER),
    );
  });
  sk.anchors.石灰水 = sk.anchors.澄清石灰水;
};

const h2o2 = (sk: Sketch) => {
  const { pipeX } = flask(sk, "分液漏斗", 262, "二氧化锰", "过氧化氢溶液");
  sk.part("导管", () => {
    sk.path(
      [
        [pipeX, 150],
        [pipeX, 110],
        [290, 110],
        [290, 300],
      ],
      ink(2.5),
    );
  });
  sk.anchors.导管 = { kind: "segment", a: [pipeX + 10, 110], b: [280, 110] };
  sk.part("集气瓶", () => {
    sk.path(
      [
        [280, 200],
        [280, 212],
        [260, 222],
        [260, 320],
        [320, 320],
        [320, 222],
        [300, 212],
        [300, 200],
      ],
      ink(2),
    );
  });
  sk.part("玻璃片", () => {
    sk.path(
      [
        [262, 197],
        [284, 197],
      ],
      ink(3),
    );
    sk.path(
      [
        [296, 197],
        [318, 197],
      ],
      ink(3),
    );
  });
};

const electrolysis = (sk: Sketch) => {
  sk.part("水槽", () => {
    sk.path(
      [
        [60, 120],
        [60, 280],
        [340, 280],
        [340, 120],
      ],
      ink(2),
    );
    sk.path(
      [
        [60, 140],
        [340, 140],
      ],
      dashed(WATER, 1.5),
    );
  });
  const tube = (x: number, gasTo: number, name: string) => {
    sk.part(name, () => {
      sk.path(
        [
          [x - 20, 250],
          [x - 20, 70],
          ...arcPts([x, 70], 20, 180, 360, 12),
          [x + 20, 70],
          [x + 20, 250],
        ],
        ink(2),
      );
      sk.path(
        [
          [x - 18, gasTo],
          [x + 18, gasTo],
        ],
        ink(1.4, WATER),
      );
    });
  };
  tube(130, 160, "试管a");
  tube(270, 110, "试管b");
  sk.part("电极", () => {
    sk.path(
      [
        [130, 270],
        [130, 228],
      ],
      ink(4),
    );
    sk.path(
      [
        [270, 270],
        [270, 228],
      ],
      ink(4),
    );
  });
  sk.part("电源", () => {
    sk.path(
      [
        [130, 270],
        [130, 310],
        [190, 310],
      ],
      ink(2),
    );
    sk.path(
      [
        [190, 300],
        [190, 320],
      ],
      ink(4.5),
    );
    sk.path(
      [
        [206, 294],
        [206, 326],
      ],
      ink(2.5),
    );
    sk.path(
      [
        [206, 310],
        [270, 310],
        [270, 270],
      ],
      ink(2),
    );
  });
  sk.part(null, () => {
    sk.text([96, 300], "负极", 15);
    sk.text([306, 300], "正极", 15);
    sk.text([130, 40], "a", 18);
    sk.text([270, 40], "b", 18);
  });
  sk.anchors.负极 = { kind: "point", at: [130, 270] };
  sk.anchors.正极 = { kind: "point", at: [270, 270] };
};

const APPARATUS: { test: RegExp; name: string; draw: (sk: Sketch) => void }[] =
  [
    {
      test: /高锰酸钾/,
      name: "高锰酸钾制氧排水法",
      draw: (sk) => heatSolid(sk, true, "高锰酸钾"),
    },
    {
      test: /氯酸钾/,
      name: "氯酸钾制氧排水法",
      draw: (sk) => heatSolid(sk, false, "氯酸钾"),
    },
    { test: /过氧化氢|双氧水/, name: "过氧化氢制氧", draw: h2o2 },
    { test: /二氧化碳|大理石|石灰石/, name: "二氧化碳制取并检验", draw: co2 },
    { test: /电解/, name: "电解水", draw: electrolysis },
  ];

/** 「标签 a 酒精灯」：字母放在器材外面，画一条引线；「标签 长颈漏斗」：名字本身 */
const placeLabels = (
  sk: Sketch,
  labels: [string, string][],
  errors: string[],
) => {
  const placed: { c: P; hw: number; hh: number }[] = [];
  const all = boxOf(sk.prims);
  const center: P = all && all.kind === "box" ? all.at : [200, 200];
  sk.group++;
  for (const [text, target] of labels) {
    const name = partName(sk, target);
    if (!name) {
      errors.push(`标签「${text}」指的「${target}」图上没有`);
      continue;
    }
    const a = sk.anchors[name];
    const box =
      a.kind === "box"
        ? a
        : { kind: "box" as const, at: anchorPoint(a), w: 8, h: 8 };
    const size = text.length === 1 ? 18 : 15;
    const hw = textWidth(text, size) / 2 + 2;
    const hh = size / 2 + 2;
    const outward = unit(sub(box.at, center));
    const range = sk.parts[name] ?? [0, 0];
    const own = new Set(sk.prims.slice(range[0], range[1]));
    /** 引线连到这件器材的线上最近的点（没有线就连外框） */
    const nearOf = (c: P): P => {
      let near: P = [
        Math.max(box.at[0] - box.w / 2, Math.min(box.at[0] + box.w / 2, c[0])),
        Math.max(box.at[1] - box.h / 2, Math.min(box.at[1] + box.h / 2, c[1])),
      ];
      let bestD = Infinity;
      for (const p of own) {
        if (p.kind !== "path") {
          continue;
        }
        for (let i = 0; i + 1 < p.pts.length; i++) {
          const q = closestOnSegment(c, p.pts[i], p.pts[i + 1]);
          const d = dist(q, c);
          if (d < bestD) {
            bestD = d;
            near = q;
          }
        }
      }
      return near;
    };
    /** 引线碰到别的器材（或者连到的点正好压在别的器材的线上）就容易看错 */
    const leaderHits = (c: P, near: P) => {
      const d = unit(sub(near, c));
      const a = add(c, mul(d, Math.abs(d[0]) * hw + Math.abs(d[1]) * hh));
      for (const p of sk.prims) {
        if (p.kind !== "path" || own.has(p)) {
          continue;
        }
        for (let i = 0; i + 1 < p.pts.length; i++) {
          if (segmentHitsBox(p.pts[i], p.pts[i + 1], near, 4, 4)) {
            return true;
          }
          const q = closestOnSegment(
            lerp(a, near, 0.5),
            p.pts[i],
            p.pts[i + 1],
          );
          if (dist(q, lerp(a, near, 0.5)) < 2) {
            return true;
          }
        }
      }
      return false;
    };
    let best: P = [box.at[0], box.at[1] - box.h / 2 - 30];
    let bestScore = -Infinity;
    for (let k = 0; k < 16; k++) {
      const ang = (k * Math.PI) / 8;
      const d: P = [Math.cos(ang), Math.sin(ang)];
      for (const extra of [26, 44]) {
        const reach =
          Math.abs(d[0]) * (box.w / 2 + hw) +
          Math.abs(d[1]) * (box.h / 2 + hh) +
          extra;
        const c = add(box.at, mul(d, reach));
        let score = 10 * (d[0] * outward[0] + d[1] * outward[1]) - extra / 10;
        for (const p of sk.prims) {
          if (p.kind === "path") {
            for (let i = 0; i + 1 < p.pts.length; i++) {
              if (segmentHitsBox(p.pts[i], p.pts[i + 1], c, hw, hh)) {
                score -= 50;
                break;
              }
            }
          } else {
            const w = textWidth(p.text, p.size) / 2;
            if (
              Math.abs(p.at[0] - c[0]) < w + hw &&
              Math.abs(p.at[1] - c[1]) < p.size / 2 + hh
            ) {
              score -= 80;
            }
          }
        }
        for (const q of placed) {
          if (
            Math.abs(q.c[0] - c[0]) < q.hw + hw &&
            Math.abs(q.c[1] - c[1]) < q.hh + hh
          ) {
            score -= 100;
          }
        }
        if (leaderHits(c, nearOf(c))) {
          score -= 60;
        }
        if (score > bestScore) {
          bestScore = score;
          best = c;
        }
      }
    }
    const near = nearOf(best);
    const dirToBox = unit(sub(near, best));
    const startReach = Math.abs(dirToBox[0]) * hw + Math.abs(dirToBox[1]) * hh;
    const start = add(best, mul(dirToBox, startReach));
    sk.text(best, text, size, INK);
    if (dist(start, near) > 6) {
      sk.path([start, near], ink(1, GREY));
    }
    placed.push({ c: best, hw, hh });
    if (text !== name) {
      sk.anchors[text] = sk.anchors[name];
    }
  }
};

// ─────────────────────────── 力（模板后面跟的语句） ───────────────────────────

const FORCE_COLORS = [RED, BLUE, GREEN, PURPLE];

const forces = (
  sk: Sketch,
  stmts: Stmt[],
  dirs: Record<string, P>,
  errors: string[],
) => {
  let ci = 0;
  for (const s of stmts) {
    const toks = s.words;
    const name =
      s.args[0] && !s.args[0].includes("=") ? s.args[0] : `F${ci + 1}`;
    const fromWord = s.kv.从 ?? s.kv.作用点 ?? s.args[s.args.indexOf("从") + 1];
    const fromName = fromWord
      ? partName(sk, fromWord) ?? (sk.anchors[fromWord] ? fromWord : null)
      : null;
    const from =
      (fromName && sk.anchors[fromName]) ??
      sk.anchors.重心 ??
      Object.values(sk.anchors).find((a) => a.kind === "box");
    if (!from) {
      errors.push(`${s.raw} → 找不到作用点`);
      continue;
    }
    const start = from.kind === "box" ? from.at : anchorPoint(from);
    let d: P | null = null;
    const dirWord = s.kv.方向 ?? toks.find((t) => dirs[t] || BASIC_DIRS[t]);
    if (dirWord && (dirs[dirWord] || BASIC_DIRS[dirWord])) {
      d = dirs[dirWord] ?? BASIC_DIRS[dirWord];
    } else {
      const deg = num(s.kv.角 ?? s.kv.角度);
      if (deg !== null) {
        const r = (deg * Math.PI) / 180;
        d = [Math.cos(r), -Math.sin(r)];
      }
    }
    if (!d) {
      errors.push(`${s.raw} → 力要写方向：「力 G 从=重心 方向=竖直向下」`);
      continue;
    }
    const lenRaw = num(s.kv.长);
    const L = lenRaw === null ? 90 : lenRaw <= 5 ? lenRaw * 45 : lenRaw;
    const tip = add(start, mul(d, L));
    const color = s.step > 0 ? FORCE_COLORS[ci++ % FORCE_COLORS.length] : INK;
    const old = { step: sk.step, layer: sk.layer };
    sk.step = s.step;
    sk.layer = s.step > 0 ? name : undefined;
    sk.part(null, () => {
      sk.path([start, tip], { color, width: 2.5, rough: 0 }, { arrow: true });
      const side: P = [-d![1], d![0]];
      sk.text(
        add(add(tip, mul(d!, 10)), mul(side, 14)),
        subscript(name),
        18,
        color,
      );
      // 垂直于斜面的力从接触面画时，加一个直角符号
      const slope = sk.anchors.斜面;
      if (
        slope?.kind === "segment" &&
        fromName === "接触面" &&
        dirWord &&
        /垂直/.test(dirWord)
      ) {
        const along = unit(sub(slope.b, slope.a));
        sk.path(
          rightMark(start, add(start, d!), add(start, along), 10),
          ink(1.4, color),
        );
        // 讲「垂直于斜面」时在这里标直角
        sk.anchors.垂直 = {
          kind: "angle",
          at: start,
          a: add(start, mul(d!, 30)),
          b: add(start, mul(along, 30)),
        };
      }
    });
    sk.step = old.step;
    sk.layer = old.layer;
    sk.anchors[name] = { kind: "segment", a: start, b: tip };
  }
};

// ─────────────────────────── 入口 ───────────────────────────

export const TEMPLATE_NAMES = [
  "斜面",
  "杠杆",
  "电路",
  "光具座",
  "装置",
] as const;

/**
 * 模板图。stmts[0] 是「模板 …」；后面是同一张图的其他语句。
 * 一行里写了好几句（「模板 装置 … 标签 a 酒精灯 标签 b 集气瓶」）也拆开。
 */
export const buildTemplate = (
  stmts: Stmt[],
  ignored: string[],
  hintLabels: string[] = [],
): TemplateResult => {
  const errors: string[] = [];
  const checks: FigureCheck[] = [];
  const sk = new Sketch();
  sk.reveal = "appear";
  const dirs: Record<string, P> = {};
  const [head, ...rest] = stmts;
  // 拆开写在同一行的「标签」「并联」「力」
  const headWords: string[] = [];
  const extra: Stmt[] = [];
  let cur: Stmt | null = null;
  for (const w of head.words) {
    if (w === "标签" || w === "并联" || w === "力") {
      cur = {
        kw: w,
        args: [],
        kv: {},
        words: [],
        step: head.step,
        raw: head.raw,
      };
      extra.push(cur);
      continue;
    }
    if (cur) {
      cur.words.push(w);
      const m = /^([^=＝]+)[=＝](.+)$/.exec(w);
      if (m) {
        cur.kv[m[1]] = m[2];
      } else {
        cur.args.push(w);
      }
    } else {
      headWords.push(w);
    }
  }
  const all = [...extra, ...rest];
  const kindWord = headWords[0] ?? "";
  const headToks = tokens(headWords.slice(1));
  const labels: [string, string][] = [];
  for (const s of all.filter((x) => x.kw === "标签")) {
    const ws = s.args
      .filter((a) => !/^(文字|指向|指向的东西|点|标)$/.test(a))
      .map((a) => a.replace(/^["“”'‘’「」]+|["“”'‘’「」]+$/g, ""))
      .filter(Boolean);
    if (ws.length >= 2) {
      labels.push([ws[0], ws.slice(1).join("")]);
    } else if (ws.length === 1) {
      labels.push([ws[0], ws[0]]);
    }
  }
  let kind: FigureKind = "装置";
  if (/斜面/.test(kindWord)) {
    kind = "斜面";
    incline(headToks, sk, dirs);
  } else if (/杠杆/.test(kindWord)) {
    kind = "杠杆";
    lever(headToks, sk, dirs, errors);
  } else if (/电路/.test(kindWord)) {
    kind = "电路";
    circuit(
      [
        { ...head, words: headWords },
        ...all.filter((x) => x.kw === "并联" || x.kw === "支路"),
      ],
      sk,
      errors,
    );
  } else if (/光具座|凸透镜|透镜/.test(kindWord)) {
    kind = "光具座";
    bench(headToks, sk, errors);
  } else {
    const which = headWords.join("");
    const app = APPARATUS.find((a) => a.test.test(which));
    if (!app) {
      errors.push(
        `没有「${which}」这个装置模板（有：${APPARATUS.map((a) => a.name).join(
          "、",
        )}）`,
      );
    } else {
      app.draw(sk);
      checks.push({ what: `装置：${app.name}`, ok: true });
    }
  }
  // 物理化学题的标签：识题给的标签里，能对上器材名的自动补上
  for (const h of hintLabels) {
    if (
      kind === "装置" &&
      !labels.some((l) => l[0] === h) &&
      partName(sk, h) &&
      !sk.prims.some((p) => p.kind === "text" && p.text === h)
    ) {
      labels.push([h, h]);
    }
  }
  if (kind === "装置" || kind === "光具座") {
    placeLabels(sk, labels, errors);
  }
  forces(
    sk,
    all.filter((x) => x.kw === "力"),
    dirs,
    errors,
  );
  for (const s of all) {
    if (!["标签", "力", "并联", "支路"].includes(s.kw)) {
      ignored.push(s.raw);
    }
  }
  return { kind, sk, directions: dirs, errors, checks, ignored };
};
