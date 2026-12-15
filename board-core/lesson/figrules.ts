/**
 * 物理化学的图：按规则选模板（识题的图种类 + 题干关键词），能用规则填参数的直接写出图程序，
 * 不调模型（斜面、光具座、实验装置）；杠杆、电路要模型填参数。
 */

export interface RecognizedLike {
  subject: string;
  text: string;
  figure: {
    kind?: string;
    labels?: { text: string; what?: string }[];
    objects?: string[];
    relations?: string[];
  } | null;
}

export type FigurePlan =
  | { how: "none" }
  | { how: "math" }
  | { how: "rule"; program: string; template: string }
  | { how: "model"; template: "杠杆" | "电路" }
  | { how: "photo"; why: string };

const APPARATUS: [RegExp, string][] = [
  [/高锰酸钾/, "高锰酸钾制氧排水法"],
  [/氯酸钾/, "氯酸钾制氧排水法"],
  [/过氧化氢|双氧水/, "过氧化氢制氧"],
  [/二氧化碳|大理石|石灰石/, "二氧化碳制取并检验"],
  [/电解水|水的电解|电解/, "电解水"],
];

/** 实验装置模板里有的器材名（标签能对上这些就标） */
export const PARTS = [
  "酒精灯",
  "集气瓶",
  "试管",
  "铁架台",
  "水槽",
  "导管",
  "棉花",
  "锥形瓶",
  "长颈漏斗",
  "分液漏斗",
  "澄清石灰水",
  "橡皮塞",
  "玻璃片",
];

const allText = (r: RecognizedLike) =>
  [r.text, ...(r.figure?.objects ?? []), ...(r.figure?.relations ?? [])].join(
    "\n",
  );

export const planFigure = (r: RecognizedLike): FigurePlan => {
  const kind = String(r.figure?.kind ?? "");
  if (!r.figure || kind === "无") {
    return { how: "none" };
  }
  if (r.subject === "数学") {
    return { how: "math" };
  }
  const t = r.text;
  const all = allText(r);
  if (/电路/.test(kind) || /串联|并联|电流表|电压表/.test(t)) {
    return { how: "model", template: "电路" };
  }
  if (/杠杆/.test(t)) {
    return { how: "model", template: "杠杆" };
  }
  if (/斜面/.test(t)) {
    return { how: "rule", template: "斜面", program: inclineProgram(r) };
  }
  if (/光具座|凸透镜成像|凸透镜/.test(t) || /光学/.test(kind)) {
    const p = benchProgram(t);
    return p
      ? { how: "rule", template: "光具座", program: p }
      : { how: "photo", why: "光具座的位置没读出来" };
  }
  for (const [re, name] of APPARATUS) {
    if (re.test(all)) {
      return {
        how: "rule",
        template: "装置",
        program: apparatusProgram(r, name),
      };
    }
  }
  return { how: "photo", why: `没有「${kind || "这类图"}」的模板` };
};

const inclineProgram = (r: RecognizedLike) => {
  const t = r.text;
  const deg =
    /倾角\D{0,4}(\d+(?:\.\d+)?)\s*°/.exec(t)?.[1] ??
    /(\d+(?:\.\d+)?)\s*°\s*的斜面/.exec(t)?.[1] ??
    "30";
  const lines = [`模板 斜面 倾角=${deg} 木块=中间`];
  // 「请画出……」的力是答案，讲到时才画；题目图里本来就有的力（标签里有）一开始就画。
  // 同一句里「画出」写在这个力前面，就是要学生画的：识题有时把题干里的 G、F 也当成图上的标签
  // （12-15 手机测试 P2，原图只有斜面和木块），不能因此一开讲就把答案画出来。
  const labels = new Set((r.figure?.labels ?? []).map((l) => l.text));
  const askedAt = (i: number) => {
    const from = Math.max(t.lastIndexOf("。", i), t.lastIndexOf("；", i)) + 1;
    const before = t.slice(from, i);
    return /画出|作出|画上/.test(before) && !/已/.test(before);
  };
  const asked = /画出|作出|画上/.test(t);
  let step = 0;
  const force = (re: RegExp, def: string, dir: string, from: string) => {
    const m = re.exec(t);
    if (!m) {
      return;
    }
    const name = m[1] ?? def;
    const s = askedAt(m.index) || (asked && !labels.has(name)) ? ++step : 0;
    lines.push(`力 ${name} 从=${from} 方向=${dir}${s ? ` 第${s}步` : ""}`);
  };
  force(/重力\s*([A-Za-z])?/, "G", "竖直向下", "重心");
  force(/支持力\s*([A-Za-z])?/, "F", "垂直斜面向上", "接触面");
  force(/摩擦力\s*([A-Za-z])?/, "f", "沿斜面向上", "接触面");
  return lines.join("\n");
};

/** 「凸透镜……固定在光具座 50 cm 刻度处，蜡烛放在 20 cm 刻度处」 */
export const benchProgram = (t: string): string | null => {
  const pos: Record<string, number> = {};
  let last = "";
  for (const clause of t.split(/[，。；,;\n]/)) {
    const obj = /(蜡烛|凸透镜|透镜|光屏)/.exec(clause)?.[1];
    if (obj) {
      last = obj === "透镜" ? "凸透镜" : obj;
    }
    const m = /(\d+(?:\.\d+)?)\s*cm\s*(刻度|处|的位置|位置)/.exec(clause);
    if (m && last && pos[last] === undefined) {
      pos[last] = Number(m[1]);
    }
  }
  const f = /焦距\s*(?:f\s*)?(?:为|是|=|＝)?\s*(\d+(?:\.\d+)?)\s*cm/.exec(
    t,
  )?.[1];
  if (pos.蜡烛 === undefined || pos.凸透镜 === undefined) {
    return null;
  }
  const parts = [`模板 光具座 蜡烛=${pos.蜡烛} 凸透镜=${pos.凸透镜}`];
  if (pos.光屏 !== undefined) {
    parts.push(`光屏=${pos.光屏}`);
  }
  if (f) {
    parts.push(`焦距=${f}`);
  }
  return parts.join(" ");
};

const apparatusProgram = (r: RecognizedLike, name: string) => {
  const lines = [`模板 装置 ${name}`];
  for (const l of r.figure?.labels ?? []) {
    const text = l.text.trim();
    const part =
      PARTS.find((p) => text.includes(p)) ??
      PARTS.find((p) => (l.what ?? "").includes(p));
    if (!part) {
      continue;
    }
    lines.push(
      text === part || text.includes(part)
        ? `标签 ${part}`
        : `标签 ${text} ${part}`,
    );
  }
  return lines.join("\n");
};
