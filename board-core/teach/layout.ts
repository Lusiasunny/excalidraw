/**
 * 讲题白板的排版（产品需求 5.1、5.2、C5）。纯计算：只管每一块放在哪，不碰 Excalidraw。
 *
 * 桌面：左列题目和图（x 0–460），中列步骤（x 520–1040），右列问答（x 1090–1410），三列互不越界。
 * 手机：一列（宽 360），从上到下题目 → 图 → 步骤；问答卡插在当前写到的地方，继续讲时折成一行。
 * 板书是边讲边往下长的，所以排版是「游标」式：每放一块，游标往下走；块和块之间留 gap。
 * 打断时问答卡后面还没有内容（停着），所以手机上折叠只需要把游标收回来，不用挪已经写好的东西。
 */

export type Mode = "desk" | "phone";

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Column {
  x: number;
  w: number;
}

export const COLUMNS: Record<
  Mode,
  { left: Column; steps: Column; qa: Column }
> = {
  desk: {
    left: { x: 0, w: 460 },
    steps: { x: 520, w: 520 },
    qa: { x: 1090, w: 320 },
  },
  phone: {
    left: { x: 0, w: 360 },
    steps: { x: 0, w: 360 },
    qa: { x: 0, w: 360 },
  },
};

/** 字号（场景单位）。手机上镜头按屏宽缩放，360 宽约等于 1 倍 */
export const SIZES: Record<
  Mode,
  {
    text: number;
    title: number;
    problem: number;
    card: number;
    gap: number;
    stepGap: number;
  }
> = {
  desk: { text: 24, title: 24, problem: 19, card: 17, gap: 10, stepGap: 22 },
  phone: { text: 20, title: 20, problem: 16, card: 15, gap: 8, stepGap: 18 },
};

/** 整块板的宽（镜头按这个宽度缩放） */
export const boardWidth = (mode: Mode) => {
  const c = COLUMNS[mode];
  return Math.max(c.left.x + c.left.w, c.steps.x + c.steps.w, c.qa.x + c.qa.w);
};

export interface FlowState {
  leftY: number;
  stepY: number;
  qaY: number;
}

export class Flow {
  leftY = 0;
  stepY = 0;
  qaY = 0;
  readonly cols: typeof COLUMNS[Mode];
  readonly sz: typeof SIZES[Mode];

  constructor(public mode: Mode) {
    this.cols = COLUMNS[mode];
    this.sz = SIZES[mode];
  }

  snapshot(): FlowState {
    return { leftY: this.leftY, stepY: this.stepY, qaY: this.qaY };
  }

  restore(s: FlowState) {
    this.leftY = s.leftY;
    this.stepY = s.stepY;
    this.qaY = s.qaY;
  }

  /** 题目、图：左列（手机上是单列的开头，步骤接在后面） */
  left(w: number, h: number): Rect {
    const c = this.cols.left;
    const r = { x: c.x, y: this.leftY, w: Math.min(w, c.w), h };
    this.leftY += h + this.sz.gap * 2;
    if (this.mode === "phone") {
      this.stepY = Math.max(this.stepY, this.leftY);
    }
    return r;
  }

  /** 步骤区里的一块（标题、一行板书、答案框）；gapBefore：和上一块额外拉开的距离 */
  step(w: number, h: number, gapBefore = 0, indent = 0): Rect {
    const c = this.cols.steps;
    if (this.mode === "phone") {
      this.stepY = Math.max(this.stepY, this.leftY);
    }
    const y = this.stepY + gapBefore;
    const r = { x: c.x + indent, y, w: Math.min(w, c.w - indent), h };
    this.stepY = y + h + this.sz.gap;
    return r;
  }

  /**
   * 问答卡。桌面：放在问答列，和提问时写到的那一行（alignY）对齐，不和上一张卡重叠。
   * 手机：插在当前写到的地方。
   */
  qa(h: number, alignY: number): Rect {
    if (this.mode === "phone") {
      return this.step(this.cols.steps.w, h, this.sz.gap);
    }
    const c = this.cols.qa;
    const y = Math.max(alignY, this.qaY);
    this.qaY = y + h + this.sz.gap * 2;
    return { x: c.x, y, w: c.w, h };
  }

  /**
   * 手机：继续讲时把最后连着的几张卡折成一行一张。cards 是这几张卡（按放的顺序），
   * 它们后面还没有别的内容。返回折好后每张的位置。
   */
  collapse(cards: Rect[], chipH: number): Rect[] {
    if (this.mode !== "phone" || !cards.length) {
      return cards;
    }
    const last = cards[cards.length - 1];
    const joined = cards.every(
      (r, i) =>
        i === 0 ||
        Math.abs(r.y - (cards[i - 1].y + cards[i - 1].h + 2 * this.sz.gap)) <
          0.5,
    );
    if (
      !joined ||
      Math.abs(this.stepY - (last.y + last.h + this.sz.gap)) > 0.5
    ) {
      // 卡后面已经有别的内容：原地变矮，不挪游标（留空，但不会压住后面的东西）
      return cards.map((r) => ({ ...r, h: Math.min(r.h, chipH) }));
    }
    let y = cards[0].y;
    const out = cards.map((r) => {
      const n = { ...r, y, h: chipH };
      y += chipH + 2 * this.sz.gap;
      return n;
    });
    this.stepY = y - this.sz.gap;
    return out;
  }

  /** 已经用到的最下面 */
  get bottom() {
    return Math.max(this.leftY, this.stepY, this.qaY);
  }
}

/** 两个框有没有重叠（边挨着不算） */
export const overlaps = (a: Rect, b: Rect) =>
  a.x < b.x + b.w - 0.01 &&
  b.x < a.x + a.w - 0.01 &&
  a.y < b.y + b.h - 0.01 &&
  b.y < a.y + a.h - 0.01;
