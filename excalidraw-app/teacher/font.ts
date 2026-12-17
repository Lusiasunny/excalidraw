/**
 * 讲题 v2 的板书字：鸿雷板书按题切的小包（v2 文档 9.4）。
 *
 * - 服务端给的地址（/api/lesson?op=font&c=字&s=签名）里就带着这个包有哪些字：
 *   每个包注册成同一个字体名的一个 FontFace，unicode-range 写成包里的字，几个包叠起来用。
 * - 在 Excalidraw 的字体表里登记成 `"Honglei Board", Xiaolai`（编号 1101）：包里没有的字退到小赖手写体，不出方框。
 *   小赖是 Excalidraw 自带的（Excalifont 的中文后备），先让它把小赖的字体注册进 document.fonts。
 * - 量字宽、画字之前要等字体真的加载好（document.fonts.load），否则量出来是系统字的宽。
 */
import { FONT_FAMILY } from "@excalidraw/common";
import { Fonts } from "@excalidraw/excalidraw";

import type { ExcalidrawElement } from "@excalidraw/element/types";

export const HONGLEI = "Honglei Board";
/** 白板上的字体编号（作业二的自定义字体从 1001 起，讲题用 1101） */
export const HONGLEI_ID = 1101;
export const HONGLEI_CSS = `"${HONGLEI}", Xiaolai, "PingFang SC", sans-serif`;
/** 学生写的字：Excalifont（中文退到小赖） */
export const KID_ID = FONT_FAMILY.Excalifont;

(FONT_FAMILY as Record<string, number>)[`"${HONGLEI}", Xiaolai`] = HONGLEI_ID;

/**
 * Excalidraw 每加载完一个字体就把板上所有字的缓存清掉、整块重画（Fonts.onLoaded）：板上字多时一次 90 ms，
 * 手机 4 倍慢 CPU 上更久（「你问」的回答到了、字包加载完的那一下会卡）。鸿雷的小包都是写字前等好的
 * （ensureChars），已经写上的字用不着重画，所以只有鸿雷小包的这个事件在 Excalidraw 之前截下来。
 * 这个模块在 Excalidraw 挂上之前就加载，监听排在它前面。
 */
if (typeof document !== "undefined" && document.fonts) {
  document.fonts.addEventListener("loadingdone", (e) => {
    const faces =
      (e as unknown as { fontfaces?: readonly FontFace[] }).fontfaces ?? [];
    if (
      faces.length &&
      faces.every((f) => f.family.replace(/["']/g, "") === HONGLEI)
    ) {
      e.stopImmediatePropagation();
    }
  });
}

const packs = new Map<string, Promise<boolean>>();
const have = new Set<string>();

/** 地址里的字 → unicode-range（相邻的码位合成一段） */
export const rangeOf = (chars: string) => {
  const cps = [...new Set([...chars].map((c) => c.codePointAt(0)!))].sort(
    (a, b) => a - b,
  );
  const out: string[] = [];
  for (let i = 0; i < cps.length; i++) {
    let j = i;
    while (j + 1 < cps.length && cps[j + 1] === cps[j] + 1) {
      j++;
    }
    const h = (n: number) => n.toString(16).toUpperCase();
    out.push(i === j ? `U+${h(cps[i])}` : `U+${h(cps[i])}-${h(cps[j])}`);
    i = j;
  }
  return out.join(", ");
};

const charsOfUrl = (url: string) => {
  try {
    return new URL(url, location.origin).searchParams.get("c") ?? "";
  } catch {
    return "";
  }
};

let fallbackReady: Promise<void> | null = null;

/** 让 Excalidraw 把小赖（和 Excalifont）的字体注册进 document.fonts，并加载这些字要用到的分片 */
export const loadFallback = (chars: string) => {
  const el = {
    type: "text",
    fontFamily: FONT_FAMILY.Excalifont,
    text: chars,
    originalText: chars,
    isDeleted: false,
  } as unknown as ExcalidrawElement;
  const p = Fonts.loadElementsFonts([el]).then(
    () => {},
    () => {},
  );
  fallbackReady = fallbackReady ? fallbackReady.then(() => p) : p;
  return p;
};

/** 加载一个小包；同一个地址只加载一次。失败返回 false（字照样退到小赖显示） */
export const loadFontPack = (url: string | null | undefined) => {
  if (!url) {
    return Promise.resolve(false);
  }
  const hit = packs.get(url);
  if (hit) {
    return hit;
  }
  const chars = charsOfUrl(url);
  const p = (async () => {
    const face = new FontFace(HONGLEI, `url(${JSON.stringify(url)})`, {
      unicodeRange: chars ? rangeOf(chars) : undefined,
      display: "block",
    });
    try {
      await face.load();
    } catch {
      packs.delete(url);
      return false;
    }
    document.fonts.add(face);
    for (const c of chars) {
      have.add(c);
    }
    return true;
  })();
  packs.set(url, p);
  // 包里没有的字（学生打的字）退到小赖：小赖也先注册上
  void loadFallback(chars.slice(0, 200) || "的");
  return p;
};

/** 这些字都在已经加载的小包里了吗（不在的退到小赖） */
export const missingChars = (text: string) =>
  [...new Set([...text])].filter((c) => c.trim() && !have.has(c)).join("");

/** 画字之前：等这些字要用的字体（鸿雷的包、小赖的分片）都加载好 */
export const ensureChars = async (text: string, size = 20) => {
  const miss = missingChars(text);
  if (miss) {
    await loadFallback(miss);
  }
  try {
    await document.fonts.load(`${size}px ${HONGLEI_CSS}`, text);
  } catch {
    // 加载失败就用系统字
  }
};

let ctx: CanvasRenderingContext2D | null = null;

/** 按板书字量宽（和 Excalidraw 量字用同一种 canvas 测量） */
export const measureHand = (size: number, kid = false) => {
  if (!ctx) {
    ctx = document.createElement("canvas").getContext("2d");
  }
  const font = kid
    ? `${size}px Excalifont, Xiaolai, sans-serif`
    : `${size}px "${HONGLEI}", Xiaolai, sans-serif`;
  const cache = new Map<string, number>();
  return (s: string) => {
    const hit = cache.get(s);
    if (hit !== undefined) {
      return hit;
    }
    ctx!.font = font;
    const w = ctx!.measureText(s).width;
    cache.set(s, w);
    return w;
  };
};
