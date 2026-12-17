/**
 * 存成图片（v2 文档 12 页）：导出整块板，包括卡片。板上的字和图用 Excalidraw 导出，卡片按板上的位置画在同一张图上。
 */
import { exportScene } from "@excalidraw/excalidraw";

import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";

import { HONGLEI } from "./font";

import type { NoteData } from "./stage";

export interface CardBox {
  x: number;
  y: number;
  w: number;
  h: number;
  data: NoteData;
}

const PAD = 28;
const SCALE = 2;

const TITLE: Record<NoteData["t"], [string, string, string]> = {
  tq: ["老师问你", "#D4BCF6", "#BFB3F3"],
  key: ["关键", "#F8B2BD", "#F0B0D0"],
  you: ["你问", "#ADDFF5", "#B0C4F5"],
};

/** 卡片里要写的几行：[字, 颜色, 是不是手写体] */
const cardLines = (d: NoteData): [string, string, boolean][] => {
  if (d.t === "tq") {
    const out: [string, string, boolean][] = [[d.q, "#13173A", false]];
    for (const r of d.tries) {
      out.push([
        `你答 ${r.a} ${r.ok ? "✓ 对" : "✗"}`,
        r.ok ? "#2FAE8F" : "#E2607A",
        false,
      ]);
    }
    if (d.hint) {
      out.push([`提示 ${d.hint}`, "#7F84A6", false]);
    }
    if (d.answer) {
      out.push([`答案 ${d.answer}`, "#13173A", true]);
    }
    return out;
  }
  if (d.t === "key") {
    return [
      [d.title, "#13173A", true],
      [d.body, "#3a3f63", false],
    ];
  }
  const out: [string, string, boolean][] = [[d.q, "#13173A", false]];
  if (d.circled) {
    out.push([`圈了这里 ${d.circled}`, "#7F84A6", false]);
  }
  out.push([d.a, "#13173A", true]);
  return out;
};

const wrap = (g: CanvasRenderingContext2D, text: string, maxW: number) => {
  const out: string[] = [];
  for (const para of text.split("\n")) {
    let line = "";
    for (const ch of para) {
      if (g.measureText(line + ch).width > maxW && line) {
        out.push(line);
        line = ch;
      } else {
        line += ch;
      }
    }
    out.push(line);
  }
  return out;
};

const rr = (
  g: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) => {
  g.beginPath();
  g.moveTo(x + r, y);
  g.arcTo(x + w, y, x + w, y + h, r);
  g.arcTo(x + w, y + h, x, y + h, r);
  g.arcTo(x, y + h, x, y, r);
  g.arcTo(x, y, x + w, y, r);
  g.closePath();
};

const drawCard = (
  g: CanvasRenderingContext2D,
  c: CardBox,
  ox: number,
  oy: number,
) => {
  const x = (c.x - ox) * SCALE;
  const y = (c.y - oy) * SCALE;
  const w = c.w * SCALE;
  const h = c.h * SCALE;
  const [label, c1, c2] = TITLE[c.data.t];
  const title = c.data.t === "key" && c.data.label ? c.data.label : label;
  g.save();
  g.shadowColor = "rgba(70,70,160,.18)";
  g.shadowBlur = 18;
  g.shadowOffsetY = 6;
  rr(g, x, y, w, h, 14 * SCALE);
  g.fillStyle = "#fff";
  g.fill();
  g.restore();
  // 标题栏
  g.save();
  rr(g, x, y, w, h, 14 * SCALE);
  g.clip();
  const grad = g.createLinearGradient(x, y, x + w, y);
  grad.addColorStop(0, c1);
  grad.addColorStop(1, c2);
  g.fillStyle = grad;
  g.fillRect(x, y, w, 34 * SCALE);
  g.restore();
  g.fillStyle = "#13173A";
  g.font = `600 ${14 * SCALE}px -apple-system, "PingFang SC", sans-serif`;
  g.textBaseline = "middle";
  g.fillText(title, x + 14 * SCALE, y + 17 * SCALE);
  // 内容
  let ty = y + 34 * SCALE + 12 * SCALE;
  const maxW = w - 28 * SCALE;
  for (const [text, color, hand] of cardLines(c.data)) {
    const size = (hand ? 17 : 15) * SCALE;
    g.font = hand
      ? `${size}px "${HONGLEI}", Xiaolai, "PingFang SC", sans-serif`
      : `${size}px -apple-system, "PingFang SC", sans-serif`;
    g.fillStyle = color;
    g.textBaseline = "top";
    for (const line of wrap(g, text, maxW)) {
      if (ty + size > y + h - 6 * SCALE) {
        return;
      }
      g.fillText(line, x + 14 * SCALE, ty);
      ty += size * 1.5;
    }
    ty += 4 * SCALE;
  }
};

export const boardImage = async (
  api: ExcalidrawImperativeAPI,
  cards: CardBox[],
): Promise<Blob> => {
  const els = api.getSceneElements().filter((e) => !e.isDeleted);
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  const grow = (x: number, y: number, w: number, h: number) => {
    x0 = Math.min(x0, x);
    y0 = Math.min(y0, y);
    x1 = Math.max(x1, x + w);
    y1 = Math.max(y1, y + h);
  };
  for (const e of els) {
    grow(
      Math.min(e.x, e.x + e.width),
      Math.min(e.y, e.y + e.height),
      Math.abs(e.width),
      Math.abs(e.height),
    );
  }
  for (const c of cards) {
    grow(c.x, c.y, c.w, c.h);
  }
  if (!Number.isFinite(x0)) {
    throw new Error("板上还没有东西");
  }
  // 垫一个看不见的框撑住卡片的范围，导出图的左上角就是 (x0 - PAD, y0 - PAD)
  const frame = {
    ...els[0],
    id: "save-frame",
    type: "rectangle",
    x: x0,
    y: y0,
    width: x1 - x0,
    height: y1 - y0,
    angle: 0,
    strokeColor: "transparent",
    backgroundColor: "transparent",
    opacity: 0,
    groupIds: [],
    boundElements: null,
    locked: true,
  } as unknown as typeof els[number];
  const blob = await exportScene({
    type: "png",
    data: {
      elements: [frame, ...els],
      files: api.getFiles(),
      appState: { viewBackgroundColor: "#F1F2F7" } as never,
    },
    config: { padding: PAD, scale: SCALE },
  });
  if (!cards.length) {
    return blob;
  }
  await document.fonts.ready;
  const bmp = await createImageBitmap(blob);
  const cv = document.createElement("canvas");
  cv.width = bmp.width;
  cv.height = bmp.height;
  const g = cv.getContext("2d")!;
  g.drawImage(bmp, 0, 0);
  for (const c of cards) {
    drawCard(g, c, x0 - PAD, y0 - PAD);
  }
  return new Promise<Blob>((res, rej) =>
    cv.toBlob((b) => (b ? res(b) : rej(new Error("存不了图片"))), "image/png"),
  );
};

/** 手机上能分享就分享（存到相册），不然下载 */
export const shareOrDownload = async (blob: Blob, name: string) => {
  const file = new File([blob], name, { type: "image/png" });
  const nav = navigator as Navigator & { canShare?: (d: object) => boolean };
  if (
    window.matchMedia("(max-width: 600px)").matches &&
    nav.canShare?.({ files: [file] })
  ) {
    try {
      await navigator.share({ files: [file], title: "讲题板书" });
      return;
    } catch {
      // 取消了就下载
    }
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
};
