/**
 * v2 板书字：鸿雷板书按题切小包（v2 文档 9.4）。
 *
 * - 整个字体（Honglei Board，鸿雷 + 从 Excalifont / 小赖 / 悠哉补的数理符号，scripts/teacher-font-upload.ts
 *   上传）只存在 Upstash，不进 Git：仓库公开，鸿雷的授权还没核实，学生只拿到每道题用到的字。
 * - 小包的地址由服务端签名（备课完、打开旧题、回答带新字时发给页面）：
 *     /api/lesson?op=font&v=<版本>&c=<这些字>&s=<签名>
 *   签名对不上就 403，所以别人不能拿这个函数切任意的字；地址内容永远不变，CDN 和浏览器缓存一年。
 * - 切：harfbuzz（Excalidraw 自己导出图片时用的那份 wasm）切出 TTF，再压成 woff2。
 *   整个字体第一次用时从 Upstash 取出、解压成 TTF，放在函数内存里，热的函数不再取。
 */
import { createHmac, timingSafeEqual } from "node:crypto";

import { Redis } from "@upstash/redis";

import hbWasm from "../../../packages/excalidraw/subset/harfbuzz/harfbuzz-wasm.js";
import loadWoff2 from "../../../packages/excalidraw/subset/woff2/woff2-loader.js";

export const BOARD_FONT_VERSION = "2.001";
export const BOARD_FONT_FAMILY = "Honglei Board";
/** Upstash 一次请求 ≤ 1 MB：原始字节 700 KB 一块，base64 后约 930 KB */
export const FONT_CHUNK_BYTES = 700 * 1024;
/** 一个小包最多多少个字（一道题 150–250 个，回答补字更少） */
export const MAX_FONT_CHARS = 800;

export const fontKey = (part: string, v = BOARD_FONT_VERSION) =>
  `teacher:font:hb:${v}:${part}`;

/** 每个小包都带上的字：数字、字母、常用标点和数理符号（几百字节，免得回答里多一个逗号就要补包） */
export const BASE_CHARS =
  "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz" +
  "+-=×÷±()（）[]，。、：；？！,.:;?!%°′'\"“”‘’/<>≤≥≠≈√½¼¾²³⁰¹⁴⁵⁶⁷⁸⁹⁺₀₁₂₃₄₅₆₇₈₉∠△⊥∥∵∴πΔ→↑↓①②③④⑤⑥✓";

/** 一段字 → 去掉空白、去重、按码位排好的字串（同样的字一定得到同样的地址） */
export const fontChars = (...texts: string[]): string => {
  const set = new Set<number>();
  for (const t of texts) {
    for (const ch of t ?? "") {
      const cp = ch.codePointAt(0)!;
      if (cp > 0x20 && !(cp >= 0x7f && cp <= 0xa0) && cp !== 0x3000) {
        set.add(cp);
      }
    }
  }
  return [...set]
    .sort((a, b) => a - b)
    .map((c) => String.fromCodePoint(c))
    .join("");
};

const sign = (secret: string, v: string, chars: string) =>
  createHmac("sha256", secret)
    .update(`teacher-font:${v}:${chars}`)
    .digest("base64url")
    .slice(0, 22);

export const fontUrl = (secret: string, chars: string) =>
  `/api/lesson?op=font&v=${BOARD_FONT_VERSION}&c=${encodeURIComponent(
    chars,
  )}&s=${sign(secret, BOARD_FONT_VERSION, chars)}`;

export const checkFontSig = (
  secret: string,
  v: string,
  chars: string,
  s: string,
) => {
  const want = Buffer.from(sign(secret, v, chars));
  const got = Buffer.from(s);
  return want.length === got.length && timingSafeEqual(want, got);
};

// ─────────────────────────── 整个字体 ───────────────────────────

export interface FontSource {
  /** 整个字体（woff2）；没上传返回 null */
  load(v: string): Promise<Uint8Array | null>;
}

export const redisFontSource: FontSource = {
  async load(v) {
    const url =
      process.env.KV_REST_API_URL ?? process.env.UPSTASH_REDIS_REST_URL;
    const token =
      process.env.KV_REST_API_TOKEN ?? process.env.UPSTASH_REDIS_REST_TOKEN;
    if (!url || !token) {
      throw new Error("服务器没有配置 Upstash");
    }
    const redis = new Redis({ url, token, automaticDeserialization: false });
    const meta = await redis.get(fontKey("meta", v));
    if (!meta) {
      return null;
    }
    const { n, bytes } = JSON.parse(String(meta)) as {
      n: number;
      bytes: number;
    };
    const parts = await Promise.all(
      Array.from({ length: n }, (_, i) => redis.get(fontKey(String(i), v))),
    );
    const out = Buffer.concat(
      parts.map((p) => Buffer.from(String(p ?? ""), "base64")),
    );
    if (out.length !== bytes) {
      throw new Error(`字体不完整：${out.length}/${bytes}`);
    }
    return new Uint8Array(out);
  },
};

const fullTtf = new Map<string, Promise<ArrayBuffer | null>>();

const ttfOf = (src: FontSource, v: string) => {
  let p = fullTtf.get(v);
  if (!p) {
    p = (async () => {
      const woff2 = await src.load(v);
      if (!woff2) {
        return null;
      }
      const w = await loadWoff2();
      const ttf = w.decompress(woff2.slice().buffer as ArrayBuffer);
      return ttf.slice().buffer as ArrayBuffer;
    })();
    p.catch(() => fullTtf.delete(v));
    fullTtf.set(v, p);
  }
  return p;
};

// ─────────────────────────── harfbuzz 切字 ───────────────────────────

/* eslint-disable @typescript-eslint/no-explicit-any */
let hb: Promise<any> | null = null;
const harfbuzz = () =>
  (hb ??= WebAssembly.instantiate(hbWasm as Uint8Array).then(
    (m: any) => (m.instance ?? m).exports,
  ));

/**
 * 和 Excalidraw 的 harfbuzz-bindings 一样，但每次读写前重新拿一份内存视图：整个字体有 5 MB，
 * malloc 时 wasm 内存会变大，之前拿的视图就作废了（Excalidraw 切的字体小，碰不到）。
 */
const hbSubset = (x: any, font: ArrayBuffer, codePoints: number[]) => {
  const heap = () => new Uint8Array(x.memory.buffer);
  const input = x.hb_subset_input_create_or_fail();
  if (!input) {
    throw new Error("hb_subset_input_create_or_fail 失败");
  }
  const ptr = x.malloc(font.byteLength);
  heap().set(new Uint8Array(font), ptr);
  const blob = x.hb_blob_create(ptr, font.byteLength, 2, 0, 0);
  const face = x.hb_face_create(blob, 0);
  x.hb_blob_destroy(blob);
  const features = x.hb_subset_input_set(input, 6);
  x.hb_set_clear(features);
  x.hb_set_invert(features);
  const unicodes = x.hb_subset_input_unicode_set(input);
  for (const c of codePoints) {
    x.hb_set_add(unicodes, c);
  }
  let sub = 0;
  try {
    sub = x.hb_subset_or_fail(face, input);
  } finally {
    x.hb_subset_input_destroy(input);
  }
  if (!sub) {
    x.hb_face_destroy(face);
    x.free(ptr);
    throw new Error("hb_subset_or_fail 失败");
  }
  const res = x.hb_face_reference_blob(sub);
  const off = x.hb_blob_get_data(res, 0);
  const len = x.hb_blob_get_length(res);
  const out = heap().slice(off, off + len);
  x.hb_blob_destroy(res);
  x.hb_face_destroy(sub);
  x.hb_face_destroy(face);
  x.free(ptr);
  if (!len) {
    throw new Error("切出来是空的");
  }
  return out;
};
/* eslint-enable @typescript-eslint/no-explicit-any */

/** 切一个小包（woff2）；字体没上传返回 null */
export const subsetBoardFont = async (
  src: FontSource,
  v: string,
  chars: string,
): Promise<Uint8Array | null> => {
  const ttf = await ttfOf(src, v);
  if (!ttf) {
    return null;
  }
  const cps = [...new Set([...chars].map((c) => c.codePointAt(0)!))];
  const x = await harfbuzz();
  const sub = hbSubset(x, ttf, cps);
  const w = await loadWoff2();
  return w.compress(sub.buffer as ArrayBuffer);
};
