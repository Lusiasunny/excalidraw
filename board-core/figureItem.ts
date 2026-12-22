/**
 * 白板上的「图」条目（第 6 条，12-21）：函数图像、几何图、电路图、杠杆……
 *
 * 复用讲题的图程序内核（board-core/figure/）：模型只写几行图程序（坐标系、函数式子、点和线段、
 * 「模板 电路 …」），内核算点、画轴、检查；出错的说明原样发回给模型改。
 * 算出来的图当成一块内容，和方框、VS Code 一样按顺序排，谁都不压谁。
 *
 * 服务端（排版、检查）、浏览器（画成元素）、手机排版内核用同一份，所以这里不依赖任何包。
 */
import { buildFigure } from "./figure/index.js";
import { TEMPLATE_NAMES } from "./figure/templates.js";

import type { BuiltFigure } from "./figure/index.js";

const TEMPLATE_HEAD = new RegExp(
  `^(\\s*(?:[-*•]\\s*)?)(${TEMPLATE_NAMES.join(
    "|",
  )})图?(?:\\s*[:：]\\s*|\\s+|$)`,
);

/**
 * 模型漏写「模板」两个字时补上（12-22 正式站：glm-4.7-flash 把电路图写成「电路 串联 电源=U …」，
 * 一行都认不出，连着重试 4 次一字不改）：
 * - 「电路 串联 …」「电路图：串联 …」「杠杆 …」→「模板 电路 串联 …」；
 * - 「串联 电源=U 电阻=R1 …」（连「电路」也没写）→「模板 电路 串联 …」。
 * 已经写了「模板」的不动；只补第一处（一张图只有一个模板）。白板上的图都经过这里，讲题不经过。
 */
export const normalizeFigureProgram = (program: string): string => {
  const lines = program.split(/\r?\n/);
  if (lines.some((l) => /^\s*(?:[-*•]\s*)?模板(?:\s|[:：]|$)/.test(l))) {
    return program;
  }
  for (let i = 0; i < lines.length; i++) {
    if (TEMPLATE_HEAD.test(lines[i])) {
      lines[i] = lines[i].replace(TEMPLATE_HEAD, "$1模板 $2 ").trimEnd();
      return lines.join("\n");
    }
    if (
      /^\s*串联\s/.test(lines[i]) &&
      /(电源|电池|电阻|灯)[=＝]/.test(lines[i])
    ) {
      lines[i] = lines[i].replace(/^\s*/, "$&模板 电路 ");
      return lines.join("\n");
    }
  }
  return program;
};

/** 同一段图程序只算一次（排版一次写入要量好几遍） */
const cache = new Map<string, BuiltFigure>();
const CACHE_MAX = 64;

export const figureOf = (program: string): BuiltFigure => {
  const hit = cache.get(program);
  if (hit) {
    return hit;
  }
  const fig = buildFigure(normalizeFigureProgram(program));
  if (cache.size >= CACHE_MAX) {
    cache.delete(cache.keys().next().value!);
  }
  cache.set(program, fig);
  return fig;
};

const short = (s: string, n: number) =>
  s.length > n ? `${s.slice(0, n)}…` : s;

/** 图程序的问题（空 = 能画） */
export const figureErrors = (program: string | undefined): string[] => {
  if (!program?.trim()) {
    return ["缺少 program（图程序）"];
  }
  const fig = figureOf(program);
  if (fig.errors.length) {
    // 内核只说「图程序是空的」，其实是一行都没认出来：说清是哪几行、每行该怎么开头，模型才知道改哪
    return fig.errors.map((e) =>
      e === "图程序是空的" && fig.ignored.length
        ? `一行都没认出来（${fig.ignored
            .slice(0, 2)
            .map((l) => `「${short(l, 40)}」`)
            .join(
              "",
            )}）。每行要以关键词开头：坐标系、曲线、直线、点、线段、圆……；电路图、杠杆、斜面要写成「模板 电路 串联 电源=U 开关=S 电阻=R1」这样，开头是「模板」`
        : e,
    );
  }
  return fig.prims.length ? [] : ["图程序没有画出任何东西"];
};

/** 图最小这么宽（再窄字就看不清了） */
export const FIGURE_MIN_W = 160;

/** 图条目的大小：按图自己的大小，比 maxW 宽就等比缩小（不放大） */
export const figureSize = (program: string | undefined, maxW: number) => {
  const fig = figureOf(program ?? "");
  if (!fig.w || !fig.h) {
    return { w: FIGURE_MIN_W, h: FIGURE_MIN_W / 2, scale: 1 };
  }
  const scale = Math.min(1, Math.max(FIGURE_MIN_W, maxW) / fig.w);
  return {
    w: Math.round(fig.w * scale),
    h: Math.round(fig.h * scale),
    scale,
  };
};

/** 给模型看的图程序写法（工具说明、对话框提示词共用）。例子不用测试题 */
export const FIGURE_HELP = `figure 图：函数图像、几何图、电路图用它，program 写图程序（一行一条语句，词之间用空格，不写解释）。
函数图：先写坐标系，再写曲线或直线。表达式只用 x、数字、+ - * / ^、括号和 sqrt abs sin cos tan（三角函数按角度算，例如 x=0..360）：
坐标系 x=-3..3 y=-1..9
曲线 y=x^2 x=-3..3
直线 y=2*x+1 x=-2..3
点 A 0 1
几何图：点 A 0 0 / 线段 A B / 圆 O r=3 / 直角 C A B（顶点写最前面）/ 点 D 垂足 C 到 A B / 点 M 中点 A B
电路图：模板 电路 串联 电源=U 开关=S 电阻=R1 电流表=A（元件按电路顺序写；有电源、开关、电流表、电压表、电阻、灯、滑动变阻器）
电压表另起一行：并联 电压表=V 在=R1
图程序有错时工具会返回错误说明，照着改了再写。图的标题另写一个 heading 或 text。`;
