/**
 * 第 7 项：白板上用到的自定义字体（agent 发布的）在浏览器里怎么用上。
 *
 * GET /api/board 的响应里带 fonts：字体名 → { 编号, 最新版本, 地址 }。对每个字体：
 *   new FontFace(名字, url(地址)) → load() → document.fonts.add()，
 *   再在 Excalidraw 的 FONT_FAMILY 表里登记「"名字" → 编号」，画字时 getFontFamilyString 就能把
 *   元素的 fontFamily 编号翻成 CSS 字体名（键带引号，名字里有空格也没问题）。
 * 出了新版本：先加载新的，再从 document.fonts 里拿掉旧的，调用方据此重建 mcp_ 元素，
 * 板上已经写好的字马上换成新字形。字体加载失败时不登记，字先用默认手写体显示，下次再试。
 */
import { FONT_FAMILY } from "@excalidraw/common";

import type { BoardFont } from "../../board-core/types";

const loaded = new Map<string, { version: number; face: FontFace }>();

export interface FontSync {
  /** 已经能用的自定义字体：名字 → 编号（交给 toSkeletons） */
  ids: Record<string, number>;
  /** 这次有没有新加载（或换了版本）的字体：有就要重建元素 */
  changed: boolean;
}

export const syncBoardFonts = async (
  fonts: Record<string, BoardFont> = {},
): Promise<FontSync> => {
  let changed = false;
  await Promise.all(
    Object.entries(fonts).map(async ([family, font]) => {
      const current = loaded.get(family);
      if (current?.version === font.version) {
        return;
      }
      const face = new FontFace(family, `url(${JSON.stringify(font.url)})`);
      try {
        await face.load();
      } catch {
        return;
      }
      document.fonts.add(face);
      if (current) {
        document.fonts.delete(current.face);
      }
      loaded.set(family, { version: font.version, face });
      (FONT_FAMILY as Record<string, number>)[JSON.stringify(family)] = font.id;
      changed = true;
    }),
  );
  const ids: Record<string, number> = {};
  for (const [family, font] of Object.entries(fonts)) {
    if (loaded.has(family)) {
      ids[family] = font.id;
    }
  }
  return { ids, changed };
};
