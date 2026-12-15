/**
 * 讲题模块的「图」：图程序（模型写的文本）→ 内核算出的图元和锚点。
 *
 * - 图元只有 path（折线，可带箭头）和 text 两种；圆、弧、器材都先折成点列，
 *   这样播放器「一笔一笔画」时所有图元走同一套逻辑。
 * - 坐标是图自己的像素坐标（左上角为原点，y 向下），宽 w、高 h；放到白板上时整体平移、缩放。
 * - 锚点按名字找位置：点（A、D）、线段（AB）、角（∠C）、器材（酒精灯、R1）。讲解时的标注都按锚点名画。
 */

export type P = [number, number];

export interface Pen {
  color: string;
  width: number;
  dash?: boolean;
  /** 0 = 直线（几何图要准）；不写按 0 */
  rough?: number;
  /** 0–100 */
  opacity?: number;
}

interface PrimBase {
  id: string;
  /**
   * 什么时候画：0 = 题目给的图（开讲时画）；n = 讲到第 n 步时画（辅助线、力、光线）
   */
  step: number;
  /**
   * 画法：draw = 一笔一笔画（方案 A）；appear = 整个出现（方案 C，物理化学的器材）
   */
  reveal: "draw" | "appear";
  /** 同一组（一件器材）一起出现；数学图里是语句序号，用来「读到哪个条件画哪部分」 */
  group: number;
  /**
   * 讲解层的东西属于哪个名字（辅助线 CD、力 G、F）：讲解里第一次说到这个名字时画；
   * 一直没说到，就在第 step 步讲完时补画。题目给的图（step 0）不写。
   */
  layer?: string;
}

export type Prim =
  | (PrimBase & {
      kind: "path";
      pts: P[];
      pen: Pen;
      arrow?: boolean;
      /** 粉笔手绘（freedraw），用于圈点这类标注 */
      hand?: boolean;
    })
  | (PrimBase & {
      kind: "text";
      at: P;
      text: string;
      size: number;
      color: string;
      /** at 是文字的中心（c）还是左上角（l） */
      anchor?: "c" | "l";
    });

export type Anchor =
  | { kind: "point"; at: P }
  | { kind: "segment"; a: P; b: P }
  | { kind: "angle"; at: P; a: P; b: P }
  | { kind: "box"; at: P; w: number; h: number }
  | { kind: "circle"; at: P; r: number }
  /**
   * 一组折线：三角形的三条边（△AOB）、函数图像在 x 轴下方的部分。at 是放箭头、注的位置。
   */
  | { kind: "path"; parts: P[][]; at: P };

export interface FigureCheck {
  what: string;
  ok: boolean;
}

export type FigureKind =
  | "几何"
  | "函数"
  | "斜面"
  | "杠杆"
  | "电路"
  | "光具座"
  | "装置";

export interface BuiltFigure {
  kind: FigureKind;
  w: number;
  h: number;
  prims: Prim[];
  anchors: Record<string, Anchor>;
  checks: FigureCheck[];
  /** 发回给模型改的错误原文；空 = 可以用 */
  errors: string[];
  /** 解析时丢掉的行（写第二遍、解释、看不懂的行），只记录，不算错 */
  ignored: string[];
  /** 物理模板给的方向词：垂直斜面向上、沿斜面向上……（力的方向，单位向量，y 向下） */
  directions: Record<string, P>;
  /** 数学图：点在题目坐标里的位置（y 向上），用来量长度、和答案对照 */
  world: Record<string, P>;
}
