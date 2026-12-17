/**
 * 讲题 v2 的排版内核（v2 文档 9.3）：每一块板书、每张卡片放在板上哪里。纯计算，不碰 Excalidraw 和 DOM。
 *
 * 照原型 完整流程/board2.js 的 layout()、links()、drawDividers()、placePop()、dodgePop() 改写：
 * - 手机：一栏。读题（题目、图、读题时的卡片、作答）在上，下面一步一步往下排，卡片插在它那一步后面（缩进）。
 * - 电脑「插在步骤里」：读题在左栏；步骤从左往右分几栏，一栏排满了换下一栏；小标题至少带着下一块一起换栏。
 * - 电脑「放在右边」：主线一栏只有步骤和式子；卡片写在右边，尽量和它说的那一行齐平，
 *   挤不下就往下排，离那一行远了就用一根同色虚线连回去。
 * 坐标是 Excalidraw 的场景坐标：镜头在原点、缩放为 zoom 时，场景坐标 × zoom = 屏幕坐标。
 */

export type Mode2 = "phone" | "inline" | "margin";
export type NoteType = "tq" | "key" | "you";

export interface Dims {
  phone: boolean;
  /** 镜头的缩放：手机 1；电脑屏幕窄时缩小，让「放在右边」的卡片也放得下 */
  zoom: number;
  /** 场景单位下的屏幕宽高（= 屏幕像素 / zoom） */
  W: number;
  H: number;
  /** 板书从这里开始（上面是顶栏和开关） */
  TOP: number;
  /** 电脑：一栏排到这里就换栏（下面是字幕和输入栏） */
  BOTTOM: number;
  /** 手机：左边距、栏宽、卡片缩进 */
  x0: number;
  colW: number;
  ind: number;
  /** 电脑：读题一栏、步骤从哪开始 */
  col0X: number;
  col0W: number;
  colX: number;
  inline: { colW: number; step: number; ind: number };
  margin: { mainW: number; gap: number; noteW: number; step: number };
  /** 式子在步骤小标题下缩进多少（对齐小标题的字，不对齐圈号） */
  eqInd: number;
}

/** 「放在右边」至少要这么宽才放得下（主线 + 间隔 + 卡片） */
const MARGIN_NEED = 500 + 360 + 40 + 330 + 30;

export const dimsFor = (screenW: number, screenH: number): Dims => {
  const phone = screenW <= 600;
  if (phone) {
    const W = screenW;
    return {
      phone,
      zoom: 1,
      W,
      H: screenH,
      TOP: 108,
      BOTTOM: screenH - 140,
      x0: 16,
      colW: W - 32,
      ind: 34,
      col0X: 16,
      col0W: W - 32,
      colX: 16,
      inline: { colW: W - 32, step: 0, ind: 34 },
      margin: { mainW: W - 32, gap: 0, noteW: W - 66, step: 0 },
      eqInd: 34,
    };
  }
  const zoom = Math.max(0.7, Math.min(1, screenW / 1300));
  const W = screenW / zoom;
  const H = screenH / zoom;
  return {
    phone,
    zoom,
    W,
    H,
    TOP: 92,
    BOTTOM: H - 192,
    x0: 44,
    colW: 380,
    ind: 38,
    col0X: 44,
    col0W: 380,
    colX: 500,
    inline: { colW: 400, step: 470, ind: 38 },
    margin: { mainW: 360, gap: 40, noteW: 330, step: 810 },
    eqInd: 38,
  };
};

/** 电脑上默认的旁注放法：屏幕放得下就「放在右边」 */
export const defaultMode = (d: Dims): Mode2 =>
  d.phone ? "phone" : d.W >= MARGIN_NEED ? "margin" : "inline";

export interface LItem {
  id: string;
  /** read：读题那一栏里的东西（标题、题目、图、作答）；head：步骤小标题；eq：一行板书；note：卡片 */
  kind: "read" | "head" | "eq" | "note";
  step: number;
  h: number;
  /** 和上一块之间留多少 */
  gap: number;
  ntype?: NoteType;
  /** 这一类卡片收起来了：不占位置 */
  hidden?: boolean;
  /** 这一行字实际有多宽（「放在右边」的连线从字的右边出发） */
  textW?: number;
}

export interface LPos {
  x: number;
  y: number;
  w: number;
  col: number;
  /** 「放在右边」的卡片：它说的是哪一行 */
  anchor?: string;
}

export interface LLink {
  id: string;
  ntype: NoteType;
  from: [number, number];
  to: [number, number];
}

export interface LResult {
  pos: Record<string, LPos>;
  cols: number;
  /** 电脑上栏和栏之间的分隔线 */
  dividers: { x: number; y: number; h: number }[];
  links: LLink[];
  /** 最下面一块的底（手机上镜头往下跟到这里） */
  bottom: number;
}

const inRead = (it: LItem) => it.step === 0;

/** 每一块的宽（排版前先按这个宽排字、量高） */
export const widthOf = (
  d: Dims,
  mode: Mode2,
  it: Pick<LItem, "kind" | "step">,
) => {
  const note = it.kind === "note";
  if (it.step === 0 || it.kind === "read") {
    return d.phone ? d.colW : d.col0W;
  }
  if (d.phone || mode === "phone") {
    return d.colW - (note ? d.ind : 0);
  }
  if (mode === "margin") {
    return note ? d.margin.noteW : d.margin.mainW;
  }
  return d.inline.colW - (note ? d.inline.ind : 0);
};

/** 读题那一栏：一块接一块往下排 */
const stackRead = (
  items: LItem[],
  x: number,
  y0: number,
  w: number,
  pos: Record<string, LPos>,
) => {
  let y = y0;
  let first = true;
  for (const it of items) {
    if (it.hidden) {
      continue;
    }
    const g = first ? 0 : it.gap;
    pos[it.id] = { x, y: y + g, w, col: 0 };
    y = y + g + it.h;
    first = false;
  }
  return y;
};

export const layout2 = (items: LItem[], d: Dims, mode: Mode2): LResult => {
  const pos: Record<string, LPos> = {};
  const read = items.filter(inRead);
  const main = items.filter((it) => !inRead(it));
  const links: LLink[] = [];
  let cols = 1;
  let bottom: number;

  if (d.phone || mode === "phone") {
    let y = stackRead(read, d.x0, d.TOP, d.colW, pos);
    if (read.some((r) => !r.hidden)) {
      y += 34;
    }
    let first = true;
    for (const it of main) {
      if (it.hidden) {
        continue;
      }
      const note = it.kind === "note";
      const g = first ? 0 : it.gap;
      pos[it.id] = {
        x: d.x0 + (note ? d.ind : 0),
        y: y + g,
        w: d.colW - (note ? d.ind : 0),
        col: 1,
      };
      y = y + g + it.h;
      first = false;
    }
    bottom = y;
  } else if (mode === "inline") {
    const c = d.inline;
    bottom = stackRead(read, d.col0X, d.TOP - 6, d.col0W, pos);
    const vis = main.filter((it) => !it.hidden);
    let col = 1;
    let y = d.TOP;
    let first = true;
    vis.forEach((it, i) => {
      let g = first ? 0 : it.gap;
      let need = g + it.h;
      const nx = vis[i + 1];
      // 小标题不能孤零零留在一栏底下：至少带着下一块一起换栏
      if (it.kind === "head" && nx) {
        need += nx.gap + nx.h;
      }
      if (!first && y + need > d.BOTTOM) {
        col++;
        y = d.TOP;
        g = 0;
      }
      const note = it.kind === "note";
      pos[it.id] = {
        x: d.colX + (col - 1) * c.step + (note ? c.ind : 0),
        y: y + g,
        w: c.colW - (note ? c.ind : 0),
        col,
      };
      y = y + g + it.h;
      bottom = Math.max(bottom, y);
      first = false;
    });
    cols = col;
  } else {
    const m = d.margin;
    bottom = stackRead(read, d.col0X, d.TOP - 6, d.col0W, pos);
    let col = 1;
    let y = d.TOP;
    let first = true;
    let noteBottom = -1e9;
    let lastMain: LItem | null = null;
    for (const it of main) {
      if (it.hidden) {
        continue;
      }
      if (it.kind === "note") {
        const lp = lastMain ? pos[lastMain.id] : null;
        const cc = lp ? lp.col : col;
        const ny = Math.max(lp ? lp.y - 4 : y, noteBottom + 14);
        pos[it.id] = {
          x: d.colX + (cc - 1) * m.step + m.mainW + m.gap,
          y: ny,
          w: m.noteW,
          col: cc,
          anchor: lastMain?.id,
        };
        noteBottom = ny + it.h;
        bottom = Math.max(bottom, noteBottom);
        continue;
      }
      const g = first ? 0 : it.gap;
      let y0 = y + g;
      if (!first && y0 + it.h + (it.kind === "head" ? 50 : 0) > d.BOTTOM) {
        col++;
        y0 = d.TOP;
        noteBottom = -1e9;
      }
      pos[it.id] = { x: d.colX + (col - 1) * m.step, y: y0, w: m.mainW, col };
      y = y0 + it.h;
      bottom = Math.max(bottom, y);
      first = false;
      lastMain = it;
    }
    cols = col;
    // 卡片离它说的那一行远了（往下挤了），画一根虚线连回去
    const byId = new Map(items.map((it) => [it.id, it]));
    for (const it of main) {
      const p = pos[it.id];
      if (it.kind !== "note" || it.hidden || !p?.anchor) {
        continue;
      }
      const a = byId.get(p.anchor)!;
      const ap = pos[p.anchor];
      if (p.y - ap.y <= 18) {
        continue;
      }
      const textW = a.textW ?? m.mainW - d.eqInd;
      const ind = a.kind === "eq" ? d.eqInd : 0;
      links.push({
        id: it.id,
        ntype: it.ntype ?? "you",
        from: [ap.x + ind + textW + 10, ap.y + a.h / 2],
        to: [p.x - 3, p.y + 16],
      });
    }
  }

  const dividers: LResult["dividers"] = [];
  if (!(d.phone || mode === "phone")) {
    const step = mode === "margin" ? d.margin.step : d.inline.step;
    for (let c = 1; c <= cols; c++) {
      dividers.push({
        x: d.colX + (c - 1) * step - 36,
        y: d.TOP - 30,
        h: d.BOTTOM - d.TOP + 50,
      });
    }
  }
  return { pos, cols, dividers, links, bottom };
};

/** 连线的路径（SVG path 的 d）：从那一行的右边弯到卡片左上 */
export const linkPath = (l: LLink) => {
  const f = (n: number) => n.toFixed(1);
  const [ax, ay] = l.from;
  const [nx, ny] = l.to;
  return `M${f(ax)} ${f(ay)} C${f(ax + 60)} ${f(ay)} ${f(nx - 60)} ${f(ny)} ${f(
    nx,
  )} ${f(ny)}`;
};

export interface Box2 {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface PopPlace {
  x: number;
  y: number;
  w: number;
  /** 尖角的位置：手机是离左边多少，电脑是离上边多少 */
  caret: number;
  /** 尖角指不到小标签了（卡片让到很远），不画尖角 */
  noCaret: boolean;
  /** 尖角落在白色正文那一段，跟着变成正文的颜色 */
  caretOnBody: boolean;
}

/**
 * 点开收起的卡片放哪（原型 placePop + dodgePop）。
 * 手机：小标签下面，整栏宽，尖角朝上指着小标签。
 * 电脑：小标签右边（「放在右边」时放进右边那一列）；会压住别的卡片就挪到它们上面或下面，尖角跟着指回小标签。
 */
export const placePop = (
  d: Dims,
  mode: Mode2,
  pill: Box2,
  popH: number,
  opts: { col?: number; inRead?: boolean; notes?: Box2[] } = {},
): PopPlace => {
  if (d.phone || mode === "phone") {
    const caret = Math.max(
      14,
      Math.min(d.colW - 28, pill.x + pill.w / 2 - d.x0 - 7),
    );
    return {
      x: d.x0,
      y: pill.y + pill.h + 12,
      w: d.colW,
      caret,
      noCaret: false,
      caretOnBody: false,
    };
  }
  const w = 340;
  let x = pill.x + pill.w + 16;
  if (mode === "margin" && !opts.inRead && opts.col) {
    x = Math.max(
      x,
      d.colX +
        (opts.col - 1) * d.margin.step +
        d.margin.mainW +
        d.margin.gap -
        18,
    );
  }
  let y = pill.y + pill.h / 2 - 24;
  const boxes = (opts.notes ?? [])
    .filter((b) => b.x < x + w && b.x + b.w > x)
    .map((b) => ({ t: b.y, b: b.y + b.h }));
  const hits = (t: number) =>
    boxes.some((b) => t < b.b + 12 && t + popH > b.t - 12);
  if (hits(y)) {
    const cy = pill.y + pill.h / 2;
    const cands = boxes
      .flatMap((b) => [b.t - 12 - popH, b.b + 12])
      .filter((t) => t > d.TOP - 30 && !hits(t))
      .sort((p, q) => Math.abs(p + 24 - cy) - Math.abs(q + 24 - cy));
    if (cands.length) {
      y = cands[0];
    }
  }
  const ay = pill.y + pill.h / 2 - y - 7;
  return {
    x,
    y,
    w,
    caret: Math.max(14, Math.min(popH - 28, ay)),
    noCaret: ay < 6 || ay > popH - 20,
    caretOnBody: ay > 22,
  };
};

/**
 * 收起 / 放回卡片、换旁注放法时，屏幕中间那一行留在原地（原型 keepSpot）：
 * 返回镜头要往上挪多少（场景单位，正数 = 内容往下走了，镜头跟着往下）。
 */
export const keepSpotShift = (
  before: Record<string, LPos>,
  after: Record<string, LPos>,
  items: LItem[],
  view: { top: number; bottom: number },
) => {
  const mid = (view.top + view.bottom) / 2;
  let best: LItem | null = null;
  let bd = Infinity;
  for (const it of items) {
    const p = before[it.id];
    if (it.kind === "note" || it.hidden || !p) {
      continue;
    }
    const dd = Math.abs(p.y + it.h / 2 - mid);
    if (dd < bd) {
      bd = dd;
      best = it;
    }
  }
  if (!best || !after[best.id]) {
    return 0;
  }
  return after[best.id].y - before[best.id].y;
};
