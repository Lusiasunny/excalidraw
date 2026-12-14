/**
 * 讲题实验 3：讲解播放器 + 打断。
 *
 * 讲一道几何题（三步）：板书按步骤写，图上的标注跟着步骤画。讲到第 2 步画辅助线 CD 画到一半时，
 * 学生提问 → 暂停 → 问答出现 → 继续 → 画完。检查：
 * - 暂停后多久画面真的停住；停住的那一笔继续时是不是从停下的地方接着画；
 * - 电脑：问答放在右边的问答区，不挤动板书；
 * - 手机：问答插在被打断的那一步后面，后面的内容整体下移；继续讲时问答折叠成一行，后面的内容跟着上移；
 * - 打断过和没打断过，最后的板书（不算问答）完全一样（手机上按块比相对位置）。
 */
import { convertToExcalidrawElements } from "@excalidraw/excalidraw";

import type { ExcalidrawElement } from "@excalidraw/element/types";

import { FIGURES, placeFigure } from "./figures";
import { HAND_FONT, primsToElements } from "./elements";
import { drawAll, Overlay, Stage } from "./draw";

import type { Approach, DrawOpts } from "./draw";

type Skeleton = NonNullable<
  Parameters<typeof convertToExcalidrawElements>[0]
>[number];
type Layout = "desk" | "phone";

const PROBLEM =
  "如图，在 Rt△ABC 中，∠C = 90°，AC = 6，BC = 8，CD ⊥ AB 于点 D，求 CD 的长。";

const STEPS = [
  { lines: ["① 由勾股定理：", "AB = √(6² + 8²) = 10"], notes: [0] },
  {
    lines: ["② 同一个三角形，面积算两遍：", "½·AC·BC = ½·AB·CD"],
    notes: [1, 2, 3, 4],
  },
  { lines: ["③ 6 × 8 = 10 · CD", "所以 CD = 4.8"], notes: [] as number[] },
];

const QA = {
  q: "为什么 AC·BC = AB·CD？",
  a: "三角形 ABC 的面积有两种算法：把 BC 当底、AC 当高，是 ½·AC·BC；把 AB 当底、CD 当高，是 ½·AB·CD。同一个三角形面积相等，所以两边相等。",
};

/** 粗略量字宽：中文按 1 个字号，其余按 0.55 个字号 */
const textWidth = (s: string, size: number) =>
  [...s].reduce((w, c) => w + (/[⺀-￿]/.test(c) ? size : size * 0.55), 0);

const wrap = (s: string, size: number, maxW: number): string[] => {
  const out: string[] = [];
  let cur = "";
  for (const c of [...s]) {
    if (textWidth(cur + c, size) > maxW && cur) {
      out.push(cur);
      cur = c;
    } else {
      cur += c;
    }
  }
  if (cur) {
    out.push(cur);
  }
  return out;
};

let qid = 0;
const txt = (
  id: string,
  x: number,
  y: number,
  s: string,
  size: number,
  color = "#1e1e1e",
): Skeleton =>
  ({
    type: "text",
    id,
    x,
    y,
    text: s,
    fontSize: size,
    fontFamily: HAND_FONT,
    strokeColor: color,
  } as Skeleton);

interface Block {
  key: string;
  y: number;
  h: number;
  els: ExcalidrawElement[];
}

const shiftEl = (el: ExcalidrawElement, dy: number): ExcalidrawElement =>
  ({
    ...el,
    y: el.y + dy,
    version: el.version + 1,
    versionNonce: Math.floor(Math.random() * 2 ** 31),
  } as ExcalidrawElement);

export interface E3Result {
  layout: Layout;
  approach: Approach;
  interrupted: boolean;
  totalMs: number;
  pauseLatencyMs?: number;
  liveLenAtPause?: number;
  liveLenAfterResume?: number;
  /** 每块的相对签名（用来和没打断的那次比） */
  signature: Record<string, string>;
  blockTops: Record<string, number>;
  overlaps: string[];
  qaCollapsed?: boolean;
}

const sig = (els: ExcalidrawElement[], top: number) =>
  els
    .map((e) => {
      const p = (e as unknown as { points?: [number, number][] }).points;
      const t = (e as unknown as { text?: string }).text;
      return `${e.type}@${Math.round(e.x)},${Math.round(e.y - top)}${
        p
          ? `[${p.map((q) => q.map((v) => Math.round(v)).join(",")).join(";")}]`
          : ""
      }${t ? `"${t}"` : ""}`;
    })
    .join("|");

export const runLesson = async (
  api: Stage["api"],
  opts: {
    layout: Layout;
    approach: Approach;
    interrupt: boolean;
    draw: DrawOpts;
    gate?: (name: string) => Promise<void>;
  },
): Promise<E3Result> => {
  const phone = opts.layout === "phone";
  const W = phone ? 343 : 440;
  const X0 = phone ? 16 : 40;
  const size = phone ? 18 : 22;
  const lineH = size * 1.7;
  const gate = opts.gate ?? (async () => {});

  // ── 预先排好所有块（题目、图、三步），元素一次建好 ──
  const blocks: Block[] = [];
  let y = 20;
  const probLines = wrap(PROBLEM, size, W);
  blocks.push({
    key: "problem",
    y,
    h: probLines.length * lineH,
    els: convertToExcalidrawElements(
      probLines.map((s, i) =>
        txt(`prob_${i}`, X0, y + i * lineH, s, size, "#495057"),
      ),
      { regenerateIds: false },
    ) as ExcalidrawElement[],
  });
  y += probLines.length * lineH + 12;
  const raw = FIGURES.geometry();
  const scale = phone ? W / raw.w : 1;
  const fig = placeFigure(raw, [X0, y], scale);
  const figEls = primsToElements(fig.prims);
  const noteEls = primsToElements(fig.notes);
  blocks.push({ key: "figure", y, h: fig.h, els: figEls });
  y += fig.h + 10;

  // 电脑：板书在第二列；手机：接着往下排
  let sx = X0;
  let sy = y;
  if (!phone) {
    sx = 540;
    sy = 40;
  }
  const stepBlocks: Block[] = [];
  STEPS.forEach((st, i) => {
    const lines = st.lines.flatMap((l) => wrap(l, size, phone ? W : 420));
    const b: Block = {
      key: `step${i + 1}`,
      y: sy,
      h: lines.length * lineH,
      els: convertToExcalidrawElements(
        lines.map((s, k) => txt(`st${i}_${k}`, sx, sy + k * lineH, s, size)),
        { regenerateIds: false },
      ) as ExcalidrawElement[],
    };
    stepBlocks.push(b);
    blocks.push(b);
    sy += b.h + 16;
  });

  const stage = new Stage(api);
  const overlay = opts.approach === "B" ? new Overlay(stage) : undefined;
  const viewH = api.getAppState().height;
  const follow = (top: number, h: number) => {
    if (!phone) {
      return;
    }
    const st = api.getAppState();
    const z = st.zoom.value;
    const visTop = -st.scrollY;
    const visBot = visTop + viewH / z;
    if (top + h > visBot - 40 || top < visTop) {
      api.updateScene({ appState: { scrollY: -(top - 120) } });
      overlay?.sync();
    }
  };

  const res: E3Result = {
    layout: opts.layout,
    approach: opts.approach,
    interrupted: opts.interrupt,
    totalMs: 0,
    signature: {},
    blockTops: {},
    overlaps: [],
  };
  const t0 = performance.now();

  // 题目直接出现，图一笔一笔画
  stage.put(blocks[0].els);
  await drawAll(stage, opts.approach, figEls, opts.draw, overlay);

  let qaBlock: Block | null = null;
  const cdId = fig.notes[1].id; // 辅助线 CD
  const noteById = new Map(noteEls.map((e) => [e.id, e]));

  for (let i = 0; i < STEPS.length; i++) {
    const b = stepBlocks[i];
    follow(b.y, b.h);
    await drawAll(stage, opts.approach, b.els, opts.draw, overlay);
    for (const ni of STEPS[i].notes) {
      const el = noteById.get(fig.notes[ni].id)!;
      if (opts.interrupt && el.id === cdId) {
        // 画到一半时学生提问
        const p = drawAll(stage, opts.approach, [el], opts.draw, overlay);
        await new Promise((r) =>
          setTimeout(
            r,
            0.5 *
              Math.max(
                opts.draw.minMs,
                (Math.hypot(el.width, el.height) / opts.draw.speed) * 1000,
              ),
          ),
        );
        const tp = performance.now();
        stage.ctl.pause();
        await new Promise((r) => setTimeout(r, 300));
        res.pauseLatencyMs = Math.max(
          0,
          Math.round(stage.ctl.lastSceneChange - tp),
        );
        const livePts = (stage.live as unknown as { points?: unknown[] } | null)
          ?.points;
        res.liveLenAtPause = livePts ? livePts.length : -1;
        await gate("paused");

        // 问答出现
        qaBlock = makeQA(phone, X0, W, size, phone ? b.y + b.h + 12 : 40);
        if (phone) {
          shiftAfter(stage, blocks, stepBlocks, i, qaBlock.h + 12);
          follow(qaBlock.y, qaBlock.h);
        } else {
          qaBlock.els = qaBlock.els.map(
            (e) => ({ ...e, x: e.x + 960 - X0 } as ExcalidrawElement),
          );
        }
        stage.put(qaBlock.els);
        overlay?.sync();
        await gate("qa");

        // 继续：手机上问答折叠成一行
        if (phone) {
          const chip = makeChip(X0, W, size, qaBlock.y);
          stage.remove(new Set(qaBlock.els.map((e) => e.id)));
          shiftAfter(stage, blocks, stepBlocks, i, chip.h - qaBlock.h);
          qaBlock = chip;
          stage.put(chip.els);
          res.qaCollapsed = true;
          follow(b.y, b.h);
          overlay?.sync();
        }
        await gate("collapsed");
        stage.ctl.resume();
        await new Promise((r) =>
          requestAnimationFrame(() => requestAnimationFrame(r)),
        );
        const after = (stage.live as unknown as { points?: unknown[] } | null)
          ?.points;
        res.liveLenAfterResume = after ? after.length : -1;
        await p;
      } else {
        await drawAll(stage, opts.approach, [el], opts.draw, overlay);
      }
    }
  }
  stage.showPointer(null);
  overlay?.destroy();
  res.totalMs = Math.round(performance.now() - t0);

  // ── 检查 ──
  const scene = api.getSceneElements();
  const byId = new Map(scene.map((e) => [e.id, e]));
  for (const b of blocks) {
    const els = b.els.map((e) => byId.get(e.id) ?? e);
    res.signature[b.key] = sig(els, b.y);
    res.blockTops[b.key] = Math.round(b.y);
  }
  res.signature.notes = sig(
    noteEls.map((e) => byId.get(e.id) ?? e),
    blocks[1].y,
  );
  if (qaBlock) {
    res.blockTops.qa = Math.round(qaBlock.y);
  }
  // 手机上按块检查有没有压在一起（板书列里的块按 y 排序后不应相交）
  const col = [...blocks, ...(qaBlock && phone ? [qaBlock] : [])].sort(
    (a, b) => a.y - b.y,
  );
  for (let k = 1; k < col.length; k++) {
    if (
      phone ||
      col[k].key.startsWith("step") === col[k - 1].key.startsWith("step")
    ) {
      if (col[k - 1].y + col[k - 1].h > col[k].y + 0.5) {
        res.overlaps.push(`${col[k - 1].key}/${col[k].key}`);
      }
    }
  }
  return res;
};

const makeQA = (
  phone: boolean,
  X0: number,
  W: number,
  size: number,
  y: number,
): Block => {
  const s = Math.round(size * 0.85);
  const inner = (phone ? W : 400) - 24;
  const qLines = wrap(`你问：${QA.q}`, s, inner);
  const aLines = wrap(`老师：${QA.a}`, s, inner);
  const lh = s * 1.6;
  const h = (qLines.length + aLines.length) * lh + 24;
  const id = ++qid;
  const sk: Skeleton[] = [
    {
      type: "rectangle",
      id: `qa${id}_box`,
      x: X0,
      y,
      width: phone ? W : 400,
      height: h,
      backgroundColor: "#fff9db",
      fillStyle: "solid",
      strokeColor: "#f08c00",
      roughness: 0,
      roundness: { type: 3 },
    } as Skeleton,
    ...qLines.map((l, k) =>
      txt(`qa${id}_q${k}`, X0 + 12, y + 12 + k * lh, l, s, "#e8590c"),
    ),
    ...aLines.map((l, k) =>
      txt(
        `qa${id}_a${k}`,
        X0 + 12,
        y + 12 + (qLines.length + k) * lh,
        l,
        s,
        "#1e1e1e",
      ),
    ),
  ];
  return {
    key: "qa",
    y,
    h,
    els: convertToExcalidrawElements(sk, {
      regenerateIds: false,
    }) as ExcalidrawElement[],
  };
};

const makeChip = (X0: number, W: number, size: number, y: number): Block => {
  const s = Math.round(size * 0.8);
  const h = s * 1.9;
  const id = ++qid;
  const label = `💬 你问：${QA.q}  ▸ 展开`;
  const sk: Skeleton[] = [
    {
      type: "rectangle",
      id: `qa${id}_chip`,
      x: X0,
      y,
      width: Math.min(W, textWidth(label, s) + 24),
      height: h,
      backgroundColor: "#fff9db",
      fillStyle: "solid",
      strokeColor: "#f08c00",
      roughness: 0,
      roundness: { type: 3 },
    } as Skeleton,
    txt(`qa${id}_t`, X0 + 12, y + (h - s * 1.25) / 2, label, s, "#e8590c"),
  ];
  return {
    key: "qa",
    y,
    h,
    els: convertToExcalidrawElements(sk, {
      regenerateIds: false,
    }) as ExcalidrawElement[],
  };
};

/** 手机：第 i 步之后的块整体下移 dy（已经画上去的元素跟着动，没画的改计划位置） */
const shiftAfter = (
  stage: Stage,
  blocks: Block[],
  stepBlocks: Block[],
  i: number,
  dy: number,
) => {
  const moved = new Map<string, ExcalidrawElement>();
  for (let k = i + 1; k < stepBlocks.length; k++) {
    const b = stepBlocks[k];
    b.y += dy;
    b.els = b.els.map((e) => {
      const n = shiftEl(e, dy);
      moved.set(n.id, n);
      return n;
    });
  }
  // blocks 里放的是同一批 Block 对象，位置已经跟着改了
  void blocks;
  stage.replace(moved);
};
