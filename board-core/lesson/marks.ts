/**
 * 标注：讲到什么就在图上标什么（技术方案 5.3 节）。
 *
 * - 自动标注：在每一句「说」和「写」里找锚点名。位置重叠的取长的（「∠ACB」先于「AC」，「长颈漏斗下端」先于
 *   「长颈漏斗」），「△ABC」是三角形不是线段 AB，单位里的字母（「6 V」）不当成电压表。先标说成直角的角
 *   （「∠ACB=90°」「垂直于斜面」），再标这一步标题里讲的东西（「计算 AB 的长度」标 AB），再按长的、靠前的。
 *   并列说的两个（「A、B 两点」「动力臂和阻力臂」）一起标；一句话最多两个标注。
 * - 模型写的「标：」：名字能对上锚点才用，和自动标注冲突时以模型的为准。这句话说到了直角、或说到了这一步
 *   标题里的东西而模型没标，补上（12-15 手机测试：M4 说 ∠ACB=90° 只圈了 C，P4「计算物距」圈了凸透镜）。
 * - 讲解层（辅助线、力、f/2f）：说到名字时画出来，见 layersMentioned。
 */

import type { Anchor, BuiltFigure } from "../figure/types.js";
import type { Mark, MarkAct, Script } from "./script.js";

/** 太大的东西圈出来没有意义 */
const SKIP = new Set(["电路", "杠杆", "光具座"]);

/** 这些名字本身就是方向：不管写的什么动作都画箭头（C1 模型写「注 倒吸」，要的是倒吸的方向） */
const ARROW_KEYS = new Set(["电流方向", "电流", "气体流向", "倒吸"]);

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
};

const plain = (s: string) =>
  s
    .replace(/[₀-₉]/g, (d) => SUB[d])
    .replace(/_\{?(\d+)\}?/g, "$1")
    .replace(/\\angle\s*/g, "∠")
    .replace(/\\triangle\s*/g, "△")
    .replace(/\\odot\s*/g, "⊙")
    .replace(/\\perp/g, "⊥")
    .replace(/\\lt(?![a-z])/g, "<")
    .replace(/\\gt(?![a-z])/g, ">")
    .replace(/\\leq?(?![a-z])/g, "≤")
    .replace(/\\geq?(?![a-z])/g, "≥")
    .replace(/\$/g, " ");

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** 「AOB」「A'B」拆成点名 */
const pointsOf = (s: string) => s.match(/[A-Z][0-9'′]*/g) ?? [];

const perms = (xs: string[]): string[][] =>
  xs.length <= 1
    ? [xs]
    : xs.flatMap((x, i) =>
        perms([...xs.slice(0, i), ...xs.slice(i + 1)]).map((p) => [x, ...p]),
      );

/** 函数图像在 x 轴下方、上方的部分：说「y<0」「函数值小于 0」「x 轴下方」时标 */
const REGION: Record<string, RegExp> = {
  x轴下方:
    /y\s*(?:<|＜|≤|<=|≦)\s*0(?![\d.])|函数值(?:小于|为负|<\s*0)|(?:x\s*轴|横轴)的?下方/,
  x轴上方:
    /y\s*(?:>|＞|≥|>=|≧)\s*0(?![\d.])|函数值(?:大于|为正|>\s*0)|(?:x\s*轴|横轴)的?上方/,
};

/**
 * 方向类的名字也认这些说法（12-15 预览 C2：模型说「CO₂ 通入澄清石灰水」，没说「气体流向」）。
 * 「气体从漏斗口逸出」不算（那是漏出去，不是导管里的流向）。
 */
const SAYS: Record<string, RegExp> = {
  气体流向:
    /气体流向|通入|导出|(?:气体|二氧化碳|CO2|氧气|O2|氢气|H2)[^，。；,;]{0,6}(?:进入|流向|流入|通过|经过|导入)/,
};

type Span = [number, number];

/** 名字在文字里第一次出现的位置（字母名要有边界），没出现返回 null */
const findName = (text: string, key: string): Span | null => {
  const span = (m: RegExpExecArray | null): Span | null =>
    m ? [m.index, m.index + m[0].length] : null;
  if (REGION[key]) {
    return span(REGION[key].exec(text));
  }
  if (SAYS[key]) {
    return span(SAYS[key].exec(text));
  }
  // 光具座的刻度只在说「20 cm 刻度」「20 cm 处」时标（「u = 30 cm」是距离，不是位置）
  const tick = /^(\d+)cm$/.exec(key);
  if (tick) {
    return span(
      new RegExp(`(?<![\\d.])${tick[1]}\\s*cm\\s*(刻度|处)`).exec(text),
    );
  }
  // △AOB 写成 △ABO、△OAB 都算
  if (key.startsWith("△")) {
    const alt = perms(pointsOf(key.slice(1)))
      .map((p) => escapeRe(p.join("")))
      .join("|");
    return span(new RegExp(`△\\s*(?:${alt})(?![A-Za-z0-9'′])`).exec(text));
  }
  // ∠ACB 写成 ∠BCA 也算
  const ang = key.startsWith("∠") ? pointsOf(key.slice(1)) : [];
  if (ang.length === 3) {
    const [x, v, y] = ang;
    return span(
      new RegExp(
        `∠\\s*(?:${escapeRe(x + v + y)}|${escapeRe(
          y + v + x,
        )})(?![A-Za-z0-9'′])`,
      ).exec(text),
    );
  }
  if (/[A-Za-z]/.test(key)) {
    const re = new RegExp(
      `(?<![A-Za-z△])(?<![\\d.]\\s?)${escapeRe(key)}(?![A-Za-z0-9'′])`,
    );
    return span(re.exec(text));
  }
  const i = text.indexOf(key);
  return i < 0 ? null : [i, i + key.length];
};

/** 角的度数（按锚点的三个点算） */
const degOf = (a: Anchor) => {
  if (a.kind !== "angle") {
    return NaN;
  }
  const u = [a.a[0] - a.at[0], a.a[1] - a.at[1]];
  const v = [a.b[0] - a.at[0], a.b[1] - a.at[1]];
  const c =
    (u[0] * v[0] + u[1] * v[1]) /
    (Math.hypot(u[0], u[1]) * Math.hypot(v[0], v[1]) || 1);
  return (Math.acos(Math.max(-1, Math.min(1, c))) * 180) / Math.PI;
};

const isRight = (a: Anchor | undefined) =>
  !!a && a.kind === "angle" && Math.abs(degOf(a) - 90) < 3;

/** 这句话说这个角是直角（「∠ACB=90°」「∠ACB 是直角」） */
const saysRight = (key: string, text: string) => {
  const ps = key.startsWith("∠") ? pointsOf(key.slice(1)) : [];
  if (ps.length !== 3) {
    return false;
  }
  const [x, v, y] = ps;
  return new RegExp(
    `∠\\s*(?:${escapeRe(x + v + y)}|${escapeRe(
      y + v + x,
    )})\\s*(?:=|＝|是|为)\\s*(?:90|直角)`,
  ).test(text);
};

const actFor = (key: string, a: Anchor, text = ""): MarkAct => {
  if (ARROW_KEYS.has(key)) {
    return "箭头";
  }
  if (a.kind === "angle" && (key === "垂直" || saysRight(key, text))) {
    return "直角";
  }
  if (a.kind === "segment" || a.kind === "circle" || a.kind === "path") {
    return "荧光";
  }
  return "圈";
};

/** 模型写的动作按锚点改一下：方向类画箭头；「圈」线段、三角形改成荧光笔描（圈在中点像在圈另一个点） */
const fixAct = (act: MarkAct, key: string, a: Anchor): MarkAct => {
  if (ARROW_KEYS.has(key)) {
    return "箭头";
  }
  if (act === "直角" && a.kind !== "angle") {
    return actFor(key, a);
  }
  if (act === "圈" && (a.kind === "segment" || a.kind === "path")) {
    return "荧光";
  }
  return act;
};

/** 模型或学生写的名字 → 锚点表里的键 */
export const resolveName = (
  raw: string,
  anchors: Record<string, Anchor>,
): string | null => {
  const n = plain(raw)
    // 「B(4,0)」「OA（阻力臂）」「AB=10」：去掉坐标、说明和值
    .replace(/[(（][^)）]*[)）]?/g, "")
    .replace(/[=＝].*$/, "")
    .replace(/^三角形/, "△")
    .replace(/^(点|线段|直线|器材)/, "")
    .replace(/\s+/g, "");
  if (!n) {
    return null;
  }
  if (anchors[n]) {
    return n;
  }
  if (n.startsWith("△")) {
    const want = pointsOf(n.slice(1)).sort().join();
    return (
      Object.keys(anchors).find(
        (k) => k.startsWith("△") && pointsOf(k.slice(1)).sort().join() === want,
      ) ?? null
    );
  }
  if (anchors.x轴下方 && /下方|y[<＜≤]0|小于0/.test(n)) {
    return "x轴下方";
  }
  if (anchors.x轴上方 && /上方|y[>＞≥]0|大于0/.test(n)) {
    return "x轴上方";
  }
  if (/^[A-Z]{2}$/.test(n) && anchors[n[1] + n[0]]) {
    return n[1] + n[0];
  }
  // ∠C：找顶点是 C 的角
  const ang = /^∠([A-Z][0-9'′]*)$/.exec(n);
  if (ang) {
    const key = Object.keys(anchors).find(
      (k) => k.startsWith("∠") && k.length === 4 && k[2] === ang[1],
    );
    return key ?? (anchors[ang[1]] ? ang[1] : null);
  }
  // 「直角 OAB」少写了 ∠
  const ang3 = /^∠?([A-Z])([A-Z])([A-Z])$/.exec(n);
  if (ang3) {
    const fwd = `∠${ang3[1]}${ang3[2]}${ang3[3]}`;
    const rev = `∠${ang3[3]}${ang3[2]}${ang3[1]}`;
    return anchors[fwd]
      ? fwd
      : anchors[rev]
      ? rev
      : anchors[ang3[2]]
      ? ang3[2]
      : null;
  }
  // 「顶点D」「斜边AB」：中文说明后面跟着点名、线段名（12-15 预览 M1 写了「圈 顶点D」）
  const tail = /^[一-龥]+((?:[A-Z][0-9'′]*){1,3})$/.exec(n);
  if (tail && resolveName(tail[1], anchors)) {
    return resolveName(tail[1], anchors);
  }
  // 中文器材名：包含关系（「试管口」→「试管口」，「这个酒精灯」→「酒精灯」）
  if (/[一-龥]/.test(n)) {
    const keys = Object.keys(anchors)
      .filter((k) => /[一-龥]/.test(k) && k.length >= 2)
      .sort((a, b) => b.length - a.length);
    return (
      keys.find((k) => n.includes(k)) ?? keys.find((k) => k.includes(n)) ?? null
    );
  }
  return null;
};

interface Hit {
  key: string;
  at: number;
  end: number;
  act: MarkAct;
}

/**
 * 一句话自动加的标注（0～2 个）。title 是这一步的小标题：标题里讲的东西先标。
 */
export const autoMarks = (
  text: string,
  anchors: Record<string, Anchor>,
  title = "",
): Mark[] => {
  const t = plain(text);
  const mk = (h: { key: string; act: MarkAct }): Mark => ({
    act: h.act,
    on: h.key,
    from: "auto",
  });
  // 「CD⊥AB」：在垂足画直角
  const perp = /([A-Z])([A-Z])\s*⊥\s*([A-Z])([A-Z])/.exec(t);
  if (perp) {
    const [, a, b, c, d] = perp;
    const l1 = [a, b];
    const l2 = [c, d];
    // 找一个直角：顶点在这两条线上，两条边一条在第一条线上、一条在第二条线上（CD⊥AB → ∠CDB）
    const key = Object.keys(anchors).find((k) => {
      if (!k.startsWith("∠") || k.length !== 4 || !isRight(anchors[k])) {
        return false;
      }
      const [x, v, y] = [k[1], k[2], k[3]];
      return (
        [...l1, ...l2].includes(v) &&
        ((l1.includes(x) && l2.includes(y)) ||
          (l2.includes(x) && l1.includes(y)))
      );
    });
    if (key) {
      return [{ act: "直角", on: key, from: "auto" }];
    }
  }
  const hits: Hit[] = [];
  for (const key of Object.keys(anchors)) {
    if (SKIP.has(key) || key.length === 0) {
      continue;
    }
    const sp = findName(t, key);
    if (sp) {
      hits.push({
        key,
        at: sp[0],
        end: sp[1],
        act: actFor(key, anchors[key], t),
      });
    }
  }
  // 「∠C=90°」「∠C 是直角」：顶点是 C 的直角
  for (const m of t.matchAll(
    /∠\s*([A-Z][0-9'′]*)(?![A-Z])\s*(?:=|＝|是|为)\s*(?:90|直角)/g,
  )) {
    const key = Object.keys(anchors).find(
      (k) =>
        k.startsWith("∠") &&
        pointsOf(k.slice(1))[1] === m[1] &&
        isRight(anchors[k]),
    );
    if (key) {
      hits.push({
        key,
        at: m.index!,
        end: m.index! + m[0].length,
        act: "直角",
      });
    }
  }
  const len = (h: Hit) => h.end - h.at;
  // 位置重叠的取长的（同样长取靠前的）
  const kept = hits.filter(
    (h) =>
      !hits.some(
        (o) =>
          o !== h &&
          o.at < h.end &&
          h.at < o.end &&
          (len(o) > len(h) || (len(o) === len(h) && o.at < h.at)),
      ),
  );
  if (!kept.length) {
    return [];
  }
  const tt = plain(title);
  const inTitle = (k: string) => !!tt && findName(tt, k) !== null;
  const rank = (h: Hit) => [
    h.act === "直角" ? 0 : 1,
    inTitle(h.key) ? 0 : 1,
    -len(h),
    h.at,
  ];
  kept.sort((p, q) => {
    const a = rank(p);
    const b = rank(q);
    for (let i = 0; i < a.length; i++) {
      if (a[i] !== b[i]) {
        return a[i] - b[i];
      }
    }
    return 0;
  });
  const first = kept[0];
  const out = [mk(first)];
  // 并列说的两个一起标：「A、B 两点」「交于 A(-1,0)、B(3,0)」「动力臂和阻力臂」
  const joined = (p: Hit, q: Hit) => {
    const [x, y] = p.at < q.at ? [p, q] : [q, p];
    const gap = t.slice(x.end, y.at).replace(/[(（][^)）]*[)）]/g, "");
    return /^\s*(?:、|和|与|及|以及|,|，)\s*$/.test(gap);
  };
  const second = kept.find(
    (h) =>
      h !== first &&
      anchors[h.key] !== anchors[first.key] &&
      anchors[h.key].kind === anchors[first.key].kind &&
      joined(first, h),
  );
  if (second) {
    out.push(mk(second));
  } else {
    // 说到的直角、方向（气体流向、电流、倒吸）不是最先的那个，也一起标（C2「CO₂ 通入澄清石灰水」）
    const strong = kept.find(
      (h) =>
        h !== first &&
        (h.act === "直角" || ARROW_KEYS.has(h.key)) &&
        anchors[h.key] !== anchors[first.key],
    );
    if (strong) {
      out.push(mk(strong));
    }
  }
  return out;
};

/** 一句话自动加的标注里最先的一个 */
export const autoMark = (
  text: string,
  anchors: Record<string, Anchor>,
  title = "",
): Mark | null => autoMarks(text, anchors, title)[0] ?? null;

/** 讲解层里这句话说到的名字（CD、G、F、2f…） */
export const layersMentioned = (text: string, layers: string[]): string[] => {
  const t = plain(text);
  return layers.filter(
    (l) =>
      findName(t, l) !== null || (l === "图像" && /图像|抛物线|直线/.test(t)),
  );
};

/** 讲解层的名字 */
export const layerNames = (fig: BuiltFigure) => [
  ...new Set(fig.prims.flatMap((p) => (p.layer ? [p.layer] : []))),
];

/**
 * 给脚本的每一句定标注：模型写的能对上锚点就用（最多两个）；模型没写就用自动标注。另外补三样：
 * - 这句话说到的直角、方向（电流、气体、倒吸）模型没标的，补上（这时一句最多三个）——
 *   12-15 预览 P2 模型标了「接触面」「F」，说了「垂直于斜面」却没标直角；
 * - 这一步标题里讲的东西（「求斜边 AB 的长度」的 AB、「求顶点 D 的坐标」的 D）整步都没标到，
 *   标在这一步第一次说到它的那句上，没说到就标在第一句。
 * 返回对不上锚点、被丢掉的名字（记进 notes）。
 */
export const attachMarks = (script: Script, fig: BuiltFigure | null) => {
  const lost: string[] = [];
  const anchors = fig?.anchors ?? {};
  const strong = (m: Mark) => m.act === "直角" || ARROW_KEYS.has(m.on);
  for (const st of script.steps) {
    // 同一步里上一句刚标过的，这一句不再标（一次一个重点，不反复扫同一条线）
    let last = new Set<string>();
    // 这一步已经标过的（补标只补一次）
    const done = new Set<Anchor>();
    const same = (ms: Mark[], on: string) =>
      ms.some((m) => anchors[m.on] === anchors[on]);
    for (const b of st.beats) {
      const fromModel: Mark[] = [];
      for (const m of b.marks) {
        const on = resolveName(m.on, anchors);
        if (!on) {
          lost.push(m.on);
          continue;
        }
        if (same(fromModel, on)) {
          continue;
        }
        fromModel.push({
          ...m,
          act: fixAct(m.act, on, anchors[on]),
          on,
          from: "model",
        });
      }
      const auto = autoMarks([b.say, ...b.write].join(" "), anchors, st.title);
      let marks: Mark[];
      if (fromModel.length) {
        marks = fromModel.slice(0, 2);
        // 模型只标了并列的两个里的一个（「A(-1,0)、B(3,0)」只圈了 A）：另一个也标
        const pair = auto.length === 2 && auto.some((a) => same(marks, a.on));
        for (const a of auto) {
          const inTitle = findName(plain(st.title), a.on) !== null;
          if (
            marks.length < (strong(a) ? 3 : 2) &&
            (strong(a) || inTitle || pair) &&
            !done.has(anchors[a.on]) &&
            !same(marks, a.on)
          ) {
            marks.push(a);
          }
        }
      } else {
        const prev = last;
        marks = auto.filter((m) => !prev.has(m.on));
      }
      b.marks = marks;
      last = new Set([...marks, ...auto].map((m) => m.on));
      for (const m of marks) {
        done.add(anchors[m.on]);
      }
    }
    const subject = autoMarks(st.title, anchors)[0];
    if (subject && !done.has(anchors[subject.on]) && st.beats.length) {
      const said = (b: typeof st.beats[number]) =>
        findName(plain([b.say, ...b.write].join(" ")), subject.on) !== null;
      const b = st.beats.find(said) ?? st.beats[0];
      if (b.marks.length < 3) {
        b.marks.unshift(subject);
      }
    }
  }
  return lost;
};

/** 「直角 C」只写了顶点：找顶点是 C 的那个角（∠ACB）；有好几个时挑最接近 90° 的 */
const angleAt = (v: string, anchors: Record<string, Anchor>): string | null => {
  let best: string | null = null;
  let bestErr = Infinity;
  for (const [k, a] of Object.entries(anchors)) {
    if (a.kind !== "angle") {
      continue;
    }
    const m = /^∠([A-Z][0-9'′]*)([A-Z][0-9'′]*)([A-Z][0-9'′]*)$/.exec(k);
    if (!m || m[2] !== v) {
      continue;
    }
    const ux = a.a[0] - a.at[0];
    const uy = a.a[1] - a.at[1];
    const wx = a.b[0] - a.at[0];
    const wy = a.b[1] - a.at[1];
    const cos =
      (ux * wx + uy * wy) / (Math.hypot(ux, uy) * Math.hypot(wx, wy) || 1);
    const err = Math.abs(cos);
    if (err < bestErr) {
      bestErr = err;
      best = k;
    }
  }
  return best;
};

/**
 * v2 读题：每一条条件的标注对上图上的名字（「长 A C 6」→ 线段 AC，「直角 C」→ ∠ACB）。
 * 模型没写或对不上：按这条条件的字自动标（最多 2 个）。返回对不上的名字。
 */
export const attachReadMarks = (script: Script, fig: BuiltFigure | null) => {
  const lost: string[] = [];
  const anchors = fig?.anchors ?? {};
  for (const r of script.read ?? []) {
    const out: Mark[] = [];
    for (const m of r.marks) {
      let on: string | null = null;
      if (m.act === "直角" && /^[A-Z][0-9'′]*$/.test(m.on)) {
        on = angleAt(m.on, anchors);
      }
      on = on ?? resolveName(m.on, anchors);
      if (!on) {
        lost.push(m.on);
        continue;
      }
      if (out.some((x) => anchors[x.on] === anchors[on!] && x.act === m.act)) {
        continue;
      }
      const act =
        m.act === "长" || m.act === "描"
          ? m.act
          : fixAct(m.act, on, anchors[on]);
      out.push({ ...m, act, on, from: "model" });
    }
    r.marks = out.length ? out.slice(0, 3) : readAutoMarks(r.text, anchors);
  }
  return lost;
};

/**
 * 读题时模型没写标注：按条件的字标（v2 文档 08 页：边上写数、角画直角、垂足画直角）。
 * 「AC = 6」→ 长 AC 6；「∠C = 90°」→ 直角；「CD ⊥ AB」→ 垂足的直角。整个三角形不涂荧光（太重，盖住后面的标）。
 */
export const readAutoMarks = (
  text: string,
  anchors: Record<string, Anchor>,
): Mark[] => {
  const t = plain(text);
  const out: Mark[] = [];
  const lenRe =
    /([A-Z][0-9'′]?)([A-Z][0-9'′]?)\s*[=＝]\s*(\d+(?:\.\d+)?\s*(?:cm|mm|m|km|厘米|米)?)/g;
  for (let m = lenRe.exec(t); m; m = lenRe.exec(t)) {
    const on = resolveName(m[1] + m[2], anchors);
    if (on && anchors[on]?.kind === "segment") {
      out.push({ act: "长", on, text: m[3].trim(), from: "auto" });
    }
  }
  const right =
    /∠\s*([A-Z][0-9'′]?(?:[A-Z][0-9'′]?[A-Z][0-9'′]?)?)\s*[=＝]\s*90\s*°/.exec(
      t,
    );
  if (right) {
    const name = right[1];
    const on =
      name.length === 1
        ? angleAt(name, anchors)
        : resolveName(`∠${name}`, anchors);
    if (on) {
      out.push({ act: "直角", on, from: "auto" });
    }
  }
  if (out.length) {
    return out.slice(0, 3);
  }
  return autoMarks(text, anchors)
    .filter((m) => anchors[m.on]?.kind !== "path")
    .slice(0, 2);
};
