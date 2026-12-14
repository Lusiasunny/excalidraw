/**
 * 模型写的 JSON 的修复（识题用）：LaTeX 反斜杠按命令白名单转义；字符串里的裸换行转成 \n；
 * 去掉 <think> 和 box 标记；只取第一个 { 到最后一个 }；末尾多余逗号去掉。
 * 白名单而不是「两个以上字母」：实测 \ny（换行 + y）会被误当成 LaTeX 命令。
 */

const LATEX =
  /^(frac|dfrac|tfrac|sqrt|times|div|cdot|pm|mp|neq|ne|leq|le|geq|ge|approx|perp|parallel|angle|triangle|odot|circ|degree|pi|alpha|beta|gamma|theta|Delta|Omega|omega|rho|mu|eta|lambda|text|mathrm|mathbf|xrightarrow|xlongequal|rightarrow|Rightarrow|leftarrow|uparrow|downarrow|because|therefore|quad|qquad|left|right|overline|underline|overset|underset|stackrel|begin|end|sim|infty|log|ln|sin|cos|tan|vec|hat|bar|dot|ce|square|cdots|ldots|prime|mathop|operatorname|xleftarrow|longrightarrow|Longrightarrow|xleftrightharpoons|rightleftharpoons|small|large)(?![a-zA-Z])/;

export const repairJson = (text: string) => {
  let out = "";
  let inStr = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (!inStr) {
      if (c === '"') {
        inStr = true;
      }
      out += c;
      continue;
    }
    if (c === "\\") {
      const rest = text.slice(i + 1);
      if (LATEX.test(rest) || !/^["\\/bfnrtu]/.test(rest)) {
        out += "\\\\";
        continue;
      }
      out += c + (text[i + 1] ?? "");
      i++;
      continue;
    }
    if (c === '"') {
      inStr = false;
      out += c;
      continue;
    }
    if (c === "\n") {
      out += "\\n";
      continue;
    }
    if (c === "\r") {
      continue;
    }
    out += c;
  }
  return out.replace(/,\s*([}\]])/g, "$1");
};

export const parseModelJson = <T = unknown>(
  content: string,
): { ok: true; value: T; repaired: boolean } | { ok: false; why: string } => {
  const c = String(content ?? "")
    .replace(/<think>[\s\S]*?<\/think>/g, "")
    .replace(/<\|(begin|end)_of_box\|>/g, "");
  const a = c.indexOf("{");
  const b = c.lastIndexOf("}");
  if (a < 0 || b < a) {
    return { ok: false, why: "没有 JSON" };
  }
  const body = c.slice(a, b + 1);
  try {
    return { ok: true, value: JSON.parse(body) as T, repaired: false };
  } catch {
    // 修一下再试
  }
  try {
    return {
      ok: true,
      value: JSON.parse(repairJson(body)) as T,
      repaired: true,
    };
  } catch (e) {
    return { ok: false, why: String((e as Error).message).slice(0, 120) };
  }
};
