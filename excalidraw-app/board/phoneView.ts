/**
 * 第 5 项：手机上看白板。屏幕窄（手机竖屏）时，agent 写的条目先按方案 R（规则拓扑，见
 * board-core/phone/schemes/R.ts 和第 5 项报告）重排成适合屏宽的一列再画。
 *
 * - 只改显示：服务器上的白板、桌面上的样子都不变，也不回写。
 * - 排版代码按需加载（动态 import），桌面不下载这部分。
 * - 方案 R 不调模型、几毫秒、断网也能用；排版出错就照桌面样子画，不会让白板打不开。
 */
import type { PlacedItem } from "../../board-core/types";

/** 窄于这个宽度就按手机排（手机竖屏都在 430 px 以内，平板竖屏 ≥ 744 px） */
export const PHONE_QUERY = "(max-width: 600px)";

/** 地址里带 ?layout=original 就照原样画，不重排（截图脚本要原样画各方案的结果；也可以在手机上看桌面摆法） */
export const keepOriginalLayout = (search: string) =>
  new URLSearchParams(search).get("layout") === "original";

export const isPhoneScreen = () =>
  typeof window !== "undefined" &&
  !keepOriginalLayout(window.location.search) &&
  !!window.matchMedia?.(PHONE_QUERY).matches;

/** 排版宽度：按屏宽，限在 320–480 px（实测 320–430 px 四块测试白板都没有硬伤） */
export const phoneWidth = (screen: number) =>
  Math.round(Math.max(320, Math.min(480, screen)));

export const phoneItems = async (
  items: PlacedItem[],
  width: number,
): Promise<PlacedItem[]> => {
  if (!items.length) {
    return items;
  }
  const { run } = await import("../../board-core/phone/schemes/R");
  const res = await run(structuredClone(items), { width });
  return res.items;
};
