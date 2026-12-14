/**
 * 把图画成 SVG：单测里看图、导出笔记、退路的预览都用它。
 * upToStep：只画到第几步（0 = 题目给的图）。
 */

import type { BuiltFigure, P } from "./types.js";

const esc = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

const arrowHead = (a: P, b: P, color: string, w: number) => {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const l = Math.hypot(dx, dy) || 1;
  const ux = dx / l;
  const uy = dy / l;
  const s = 8 + w * 2;
  const p1: P = [b[0] - ux * s - uy * s * 0.45, b[1] - uy * s + ux * s * 0.45];
  const p2: P = [b[0] - ux * s + uy * s * 0.45, b[1] - uy * s - ux * s * 0.45];
  return `<path d="M${p1[0].toFixed(1)} ${p1[1].toFixed(1)} L${b[0].toFixed(
    1,
  )} ${b[1].toFixed(1)} L${p2[0].toFixed(1)} ${p2[1].toFixed(
    1,
  )}" fill="none" stroke="${color}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round"/>`;
};

export const toSVG = (fig: BuiltFigure, upToStep = Infinity) => {
  const out: string[] = [];
  for (const p of fig.prims) {
    if (p.step > upToStep) {
      continue;
    }
    if (p.kind === "path") {
      const d = p.pts
        .map((q, i) => `${i ? "L" : "M"}${q[0].toFixed(1)} ${q[1].toFixed(1)}`)
        .join(" ");
      const op =
        p.pen.opacity !== undefined
          ? ` stroke-opacity="${p.pen.opacity / 100}"`
          : "";
      out.push(
        `<path d="${d}" fill="none" stroke="${p.pen.color}" stroke-width="${
          p.pen.width
        }"${
          p.pen.dash ? ' stroke-dasharray="6 4"' : ""
        }${op} stroke-linecap="round" stroke-linejoin="round"/>`,
      );
      if (p.arrow) {
        out.push(
          arrowHead(
            p.pts[p.pts.length - 2],
            p.pts[p.pts.length - 1],
            p.pen.color,
            p.pen.width,
          ),
        );
      }
    } else {
      out.push(
        `<text x="${p.at[0].toFixed(1)}" y="${p.at[1].toFixed(1)}" font-size="${
          p.size
        }" fill="${p.color}" text-anchor="${
          p.anchor === "l" ? "start" : "middle"
        }" dominant-baseline="central" font-family="PingFang SC, sans-serif">${esc(
          p.text,
        )}</text>`,
      );
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${fig.w}" height="${
    fig.h
  }" viewBox="0 0 ${fig.w} ${
    fig.h
  }"><rect width="100%" height="100%" fill="#fff"/>${out.join("")}</svg>`;
};
