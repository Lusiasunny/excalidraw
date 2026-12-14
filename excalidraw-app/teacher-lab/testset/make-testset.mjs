// 生成讲题测试题的图片：node excalidraw-app/teacher-lab/testset/make-testset.mjs <输出目录>
// 10 道原创初中题，每道一张「截图版」PNG（题目 + 配图）和一张「拍照版」JPG（倾斜、阴影、轻微模糊）。
// 题目、答案和考点写在 problems.json，测试方案引用它。配图全部用代码画（SVG），不用任何现成题库图片。
import { chromium } from "playwright";
import fs from "node:fs";
import path from "node:path";

const OUT = path.resolve(process.argv[2] || "testset-out");
fs.mkdirSync(OUT, { recursive: true });

const S = (w, h, body) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" font-family="Times New Roman, serif" font-size="18" stroke-linecap="round">${body}</svg>`;
const line = (x1, y1, x2, y2, w = 2, extra = "") =>
  `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="#111" stroke-width="${w}" ${extra}/>`;
const t = (x, y, s, size = 18, extra = "") =>
  `<text x="${x}" y="${y}" font-size="${size}" ${extra}>${s}</text>`;
const arrowDefs = `<defs><marker id="ah" markerWidth="10" markerHeight="8" refX="9" refY="4" orient="auto"><path d="M0,0 L10,4 L0,8 z" fill="#111"/></marker></defs>`;
const poly = (pts, w = 2, fill = "none", extra = "") =>
  `<polyline points="${pts
    .map((p) => p.join(","))
    .join(" ")}" fill="${fill}" stroke="#111" stroke-width="${w}" ${extra}/>`;

/** 坐标系：原点 (ox, oy)，每单位 k 像素 */
const axes = (w, h, ox, oy, k, xr, yr) => {
  let s = arrowDefs;
  s += line(10, oy, w - 10, oy, 1.5, 'marker-end="url(#ah)"');
  s += line(ox, h - 10, ox, 10, 1.5, 'marker-end="url(#ah)"');
  for (let x = xr[0]; x <= xr[1]; x++) {
    if (x) {
      s += line(ox + x * k, oy - 4, ox + x * k, oy + 4, 1);
    }
  }
  for (let y = yr[0]; y <= yr[1]; y++) {
    if (y) {
      s += line(ox - 4, oy - y * k, ox + 4, oy - y * k, 1);
    }
  }
  s += t(w - 22, oy + 22, "x", 18, 'font-style="italic"');
  s += t(ox + 8, 22, "y", 18, 'font-style="italic"');
  s += t(ox - 18, oy + 20, "O", 16, 'font-style="italic"');
  return s;
};

const figs = {
  M1() {
    const ox = 120,
      oy = 150,
      k = 30;
    const pts = [];
    for (let i = 0; i <= 60; i++) {
      const x = -1.8 + (5.6 * i) / 60;
      pts.push([ox + x * k, oy - (x * x - 2 * x - 3) * k]);
    }
    return S(
      330,
      300,
      axes(330, 300, ox, oy, k, [-3, 6], [-4, 4]) +
        poly(pts, 2) +
        t(ox - k - 22, oy - 8, "A", 17, 'font-style="italic"') +
        t(ox + 3 * k + 4, oy - 8, "B", 17, 'font-style="italic"') +
        t(ox + 6, oy + 3 * k + 6, "C", 17, 'font-style="italic"') +
        `<circle cx="${ox + k}" cy="${oy + 4 * k}" r="3"/>` +
        t(ox + k + 6, oy + 4 * k + 20, "D", 17, 'font-style="italic"'),
    );
  },
  M2() {
    const C = [60, 250],
      A = [60, 70],
      B = [300, 250];
    const ab = [B[0] - A[0], B[1] - A[1]];
    const tt =
      ((C[0] - A[0]) * ab[0] + (C[1] - A[1]) * ab[1]) /
      (ab[0] ** 2 + ab[1] ** 2);
    const D = [A[0] + ab[0] * tt, A[1] + ab[1] * tt];
    return S(
      340,
      290,
      poly([A, B, C, A], 2) +
        line(C[0], C[1], D[0], D[1], 2) +
        poly(
          [
            [C[0], C[1] - 14],
            [C[0] + 14, C[1] - 14],
            [C[0] + 14, C[1]],
          ],
          1.2,
        ) +
        t(A[0] - 22, A[1] + 4, "A", 18, 'font-style="italic"') +
        t(B[0] + 6, B[1] + 6, "B", 18, 'font-style="italic"') +
        t(C[0] - 20, C[1] + 18, "C", 18, 'font-style="italic"') +
        t(D[0] + 6, D[1] - 6, "D", 18, 'font-style="italic"'),
    );
  },
  M3() {
    const ox = 70,
      oy = 210,
      k = 40;
    return S(
      330,
      270,
      axes(330, 270, ox, oy, k, [-1, 6], [-1, 4]) +
        line(ox - 0.6 * k, oy - 2.3 * k, ox + 5.4 * k, oy + 0.7 * k, 2) +
        t(ox - 22, oy - 2 * k - 2, "A", 17, 'font-style="italic"') +
        t(ox + 4 * k - 4, oy + 22, "B", 17, 'font-style="italic"'),
    );
  },
  M4() {
    const O = [170, 150],
      r = 110;
    const A = [O[0] - r, O[1]],
      B = [O[0] + r, O[1]];
    const ang = (-120 * Math.PI) / 180; // C 在上半圆，∠ABC = 30°
    const C = [O[0] + r * Math.cos(ang), O[1] + r * Math.sin(ang)];
    return S(
      340,
      290,
      `<circle cx="${O[0]}" cy="${O[1]}" r="${r}" fill="none" stroke="#111" stroke-width="2"/>` +
        poly([A, C, B, A], 2) +
        `<circle cx="${O[0]}" cy="${O[1]}" r="2.5"/>` +
        t(A[0] - 22, A[1] + 6, "A", 18, 'font-style="italic"') +
        t(B[0] + 6, B[1] + 6, "B", 18, 'font-style="italic"') +
        t(C[0] - 6, C[1] - 8, "C", 18, 'font-style="italic"') +
        t(O[0] - 6, O[1] + 22, "O", 18, 'font-style="italic"'),
    );
  },
  P1() {
    return S(
      380,
      230,
      arrowDefs +
        `<rect x="40" y="96" width="300" height="10" fill="#ddd" stroke="#111" stroke-width="1.5"/>` +
        poly(
          [
            [60, 106],
            [46, 136],
            [74, 136],
            [60, 106],
          ],
          1.5,
          "#bbb",
        ) +
        line(30, 136, 90, 136, 2) +
        line(190, 106, 190, 150, 1.5) +
        `<rect x="170" y="150" width="40" height="34" fill="#eee" stroke="#111" stroke-width="1.5"/>` +
        t(181, 173, "G", 17, 'font-style="italic"') +
        line(320, 96, 320, 30, 2, 'marker-end="url(#ah)"') +
        t(328, 40, "F", 18, 'font-style="italic"') +
        t(54, 90, "O", 17, 'font-style="italic"') +
        t(184, 90, "A", 17, 'font-style="italic"') +
        t(312, 125, "B", 17, 'font-style="italic"'),
    );
  },
  P2() {
    const L = [30, 230],
      R = [350, 230],
      T = [350, 230 - 320 * Math.tan(Math.PI / 6)];
    const dir = [Math.cos(-Math.PI / 6), Math.sin(-Math.PI / 6)];
    const nrm = [dir[1], -dir[0]];
    const b = [L[0] + (T[0] - L[0]) * 0.5, L[1] + (T[1] - L[1]) * 0.5];
    const p = (o, a, c) => [
      o[0] + dir[0] * a + nrm[0] * c,
      o[1] + dir[1] * a + nrm[1] * c,
    ];
    return S(
      380,
      260,
      poly([L, R, T, L], 2) +
        poly(
          [
            p(b, -36, 0),
            p(b, 36, 0),
            p(b, 36, 44),
            p(b, -36, 44),
            p(b, -36, 0),
          ],
          2,
          "#eee",
        ) +
        `<path d="M ${L[0] + 46} ${L[1]} A 46 46 0 0 0 ${
          L[0] + 46 * Math.cos(Math.PI / 6)
        } ${L[1] - 46 * Math.sin(Math.PI / 6)}" fill="none" stroke="#111"/>` +
        t(L[0] + 54, L[1] - 8, "30°", 15),
    );
  },
  P3() {
    const box = (x, y, label) =>
      `<rect x="${x}" y="${y}" width="56" height="20" fill="#fff" stroke="#111" stroke-width="2"/>` +
      t(x + 14, y - 8, label, 16, 'font-style="italic"');
    const meter = (x, y, l) =>
      `<circle cx="${x}" cy="${y}" r="15" fill="#fff" stroke="#111" stroke-width="2"/>` +
      t(x - 6, y + 6, l, 17);
    return S(
      380,
      280,
      line(40, 60, 40, 125, 2) +
        line(24, 125, 56, 125, 2.5) +
        line(32, 137, 48, 137, 4) +
        line(40, 137, 40, 230, 2) +
        line(40, 60, 100, 60, 2) +
        box(100, 50, "R₁") +
        line(156, 60, 220, 60, 2) +
        box(220, 50, "R₂") +
        line(276, 60, 340, 60, 2) +
        line(340, 60, 340, 230, 2) +
        line(340, 230, 205, 230, 2) +
        meter(190, 230, "A") +
        line(175, 230, 140, 230, 2) +
        `<circle cx="134" cy="230" r="3" fill="none" stroke="#111"/>` +
        line(134, 230, 96, 214, 2) +
        `<circle cx="92" cy="230" r="3" fill="none" stroke="#111"/>` +
        t(104, 210, "S", 16, 'font-style="italic"') +
        line(89, 230, 40, 230, 2) +
        line(90, 60, 90, 120, 1.5) +
        line(90, 120, 113, 120, 1.5) +
        meter(128, 120, "V") +
        line(143, 120, 166, 120, 1.5) +
        line(166, 120, 166, 60, 1.5) +
        t(12, 135, "U", 15, 'font-style="italic"'),
    );
  },
  P4() {
    let s = `<rect x="20" y="200" width="520" height="22" fill="#f5f5f5" stroke="#111" stroke-width="1.5"/>`;
    for (let c = 0; c <= 100; c += 2) {
      const x = 30 + c * 5;
      s += line(x, 200, x, c % 10 === 0 ? 212 : 206, 1);
      if (c % 10 === 0) {
        s += t(x - (c >= 10 ? 8 : 4), 238, String(c), 13);
      }
    }
    s += t(552, 238, "cm", 13);
    const cx = 30 + 20 * 5;
    s += `<rect x="${
      cx - 7
    }" y="120" width="14" height="80" fill="#fff" stroke="#111" stroke-width="1.5"/><path d="M ${cx} 120 q -8 -16 0 -30 q 8 14 0 30" fill="#ffa94d" stroke="#e8590c"/>`;
    const lx = 30 + 50 * 5;
    s +=
      `<ellipse cx="${lx}" cy="140" rx="9" ry="56" fill="#e7f5ff" stroke="#111" stroke-width="1.5"/>` +
      line(lx, 196, lx, 200, 1.5);
    const sx = 30 + 85 * 5;
    s += `<rect x="${
      sx - 4
    }" y="80" width="8" height="120" fill="#ddd" stroke="#111" stroke-width="1.5"/>`;
    return S(585, 250, s);
  },
  C1() {
    let s = line(20, 250, 150, 250, 4) + line(50, 250, 50, 40, 3);
    s += `<g transform="rotate(10 200 120)"><path d="M 60 104 L 200 104 M 60 136 L 200 136 M 60 104 A 16 16 0 0 0 60 136" fill="none" stroke="#111" stroke-width="2"/><rect x="186" y="104" width="14" height="32" fill="#fff" stroke="#111" stroke-width="1.5"/><path d="M 66 128 L 96 128" stroke="#862e9c" stroke-width="7"/></g>`;
    s += line(50, 116, 120, 122, 2.5);
    s +=
      `<path d="M 104 250 L 112 208 L 156 208 L 164 250 Z" fill="#fff" stroke="#111" stroke-width="2"/>` +
      line(134, 208, 134, 196, 2) +
      `<path d="M 128 196 L 134 170 L 140 196 Z" fill="#ffd8a8" stroke="#e8590c"/>`;
    s += poly(
      [
        [200, 136],
        [262, 140],
        [262, 228],
        [298, 228],
      ],
      2.5,
    );
    s +=
      `<path d="M 232 170 L 232 258 L 400 258 L 400 170" fill="none" stroke="#111" stroke-width="2"/>` +
      line(232, 186, 400, 186, 1, 'stroke-dasharray="6 4"');
    s += `<path d="M 298 150 L 298 236 L 350 236 L 350 150 L 340 144 L 308 144 Z" fill="none" stroke="#111" stroke-width="2"/>`;
    s +=
      t(150, 290, "a", 18, 'font-style="italic"') +
      line(146, 284, 136, 240, 1) +
      t(372, 290, "b", 18, 'font-style="italic"') +
      line(370, 284, 340, 236, 1);
    return S(420, 300, s);
  },
  C2() {
    let s = `<path d="M 70 120 L 70 160 L 30 250 L 170 250 L 130 160 L 130 120" fill="none" stroke="#111" stroke-width="2"/>`;
    s += `<path d="M 40 230 L 160 230" stroke="#4dabf7" stroke-width="1.5"/><path d="M 60 236 l 10 -8 l 10 8 M 96 238 l 8 -7 l 9 7" fill="none" stroke="#868e96" stroke-width="2"/>`;
    s += `<rect x="66" y="108" width="68" height="14" fill="#ddd" stroke="#111" stroke-width="1.5"/>`;
    s +=
      line(86, 108, 86, 236, 2) +
      `<path d="M 86 108 L 86 70 L 66 40 L 106 40 L 86 70" fill="none" stroke="#111" stroke-width="2"/>`;
    s += poly(
      [
        [114, 108],
        [114, 80],
        [250, 80],
        [250, 200],
      ],
      2.5,
    );
    s +=
      `<path d="M 230 120 L 230 240 A 20 20 0 0 0 270 240 L 270 120" fill="none" stroke="#111" stroke-width="2"/>` +
      line(232, 200, 268, 200, 1.5, 'stroke="#4dabf7"');
    s +=
      t(30, 30, "长颈漏斗", 15) +
      t(10, 280, "锥形瓶", 15) +
      t(250, 285, "澄清石灰水", 15);
    return S(360, 300, s);
  },
};

const problems = JSON.parse(
  fs.readFileSync(new URL("./problems.json", import.meta.url), "utf8"),
);

const html = (p) => `<!doctype html><html><head><meta charset="utf-8"><style>
body{margin:0;background:#fff;font-family:"PingFang SC","Songti SC",serif;color:#111}
.paper{width:760px;padding:28px 36px;box-sizing:border-box;background:#fffdf8}
.no{font-weight:bold;margin-right:6px}.q{font-size:20px;line-height:1.8}
.fig{display:flex;justify-content:center;margin:12px 0 4px}.cap{text-align:center;font-size:14px;color:#555}
</style></head><body><div class="paper"><div class="q"><span class="no">${
  p.no
}.</span>${p.text
  .replace(/\n/g, "<br>")
  .replace(/[₀-₉]/g, (d) => `<sub>${d.charCodeAt(0) - 0x2080}</sub>`)}</div>
<div class="fig">${figs[p.id]()}</div><div class="cap">第 ${
  p.no
} 题图</div></div></body></html>`;

const browser = await chromium.launch();
const page = await browser.newPage({
  viewport: { width: 760, height: 600 },
  deviceScaleFactor: 2,
});
for (const p of problems) {
  await page.setContent(html(p));
  const el = await page.$(".paper");
  await el.screenshot({ path: path.join(OUT, `${p.id}-截图版.png`) });
  // 拍照版：纸张倾斜、透视、左上暗右下亮、轻微模糊，存成有压缩的 JPG
  await page.setContent(`<!doctype html><html><head><meta charset="utf-8">${
    html(p).match(/<style>[\s\S]*?<\/style>/)[0]
  }</head><body style="margin:0;background:#6b6b6b">
    <div style="padding:40px;perspective:1400px"><div style="transform:rotateX(6deg) rotateZ(-2.2deg);filter:blur(0.5px) contrast(0.92) brightness(0.97);box-shadow:0 8px 24px rgba(0,0,0,.5);width:760px;position:relative">
    ${html(p)
      .replace(/^[\s\S]*<body>/, "")
      .replace(/<\/body>[\s\S]*$/, "")}
    <div style="position:absolute;inset:0;background:linear-gradient(135deg,rgba(0,0,0,.16),rgba(0,0,0,0) 55%,rgba(255,255,255,.08))"></div></div></div></body></html>`);
  await page.setViewportSize({ width: 860, height: 600 });
  const h = await page.evaluate(() => document.body.scrollHeight);
  await page.screenshot({
    path: path.join(OUT, `${p.id}-拍照版.jpg`),
    type: "jpeg",
    quality: 62,
    clip: { x: 0, y: 0, width: 860, height: h },
  });
  await page.setViewportSize({ width: 760, height: 600 });
  console.log(`${p.id} ok`);
}
await browser.close();
fs.copyFileSync(
  new URL("./problems.json", import.meta.url),
  path.join(OUT, "problems.json"),
);
