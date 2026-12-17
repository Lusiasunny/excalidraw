/**
 * 安全的算式求值：只认数字、x（或别的单个字母变量）、+ − × ÷ * / ^ ²³、括号、√ 和几个函数。
 * 不执行任何代码。图程序画曲线、验算讲解里的算式都用它。
 *
 * 支持的写法（模型和板书里常见的）：
 *   2x、3(x+1)、x²、√27、√(6²+8²)、sqrt(27)、6×8÷10、1/2*4*2、−3（全角负号）、π
 *   sin、cos、tan（角度制）、abs
 */

export class ExprError extends Error {}

const FUNCS: Record<string, (v: number) => number> = {
  sqrt: Math.sqrt,
  abs: Math.abs,
  sin: (d) => Math.sin((d * Math.PI) / 180),
  cos: (d) => Math.cos((d * Math.PI) / 180),
  tan: (d) => Math.tan((d * Math.PI) / 180),
};

/** 把各种写法统一成 ASCII：× ÷ − ² ³ √ π、LaTeX 的 \frac{a}{b} \sqrt{x} \times \cdot \div */
export const normalizeExpr = (src: string) => {
  let s = String(src);
  // LaTeX
  for (let i = 0; i < 4; i++) {
    s = s.replace(/\\[dt]?frac\s*\{([^{}]*)\}\s*\{([^{}]*)\}/g, "(($1)/($2))");
    s = s.replace(/\\sqrt\s*\{([^{}]*)\}/g, "sqrt($1)");
  }
  s = s
    .replace(/\\left|\\right/g, "")
    .replace(/\\times|\\cdot/g, "*")
    .replace(/\\div/g, "/")
    .replace(/\\pi/g, "π")
    .replace(/\{/g, "(")
    .replace(/\}/g, ")")
    .replace(/[×·⋅∙]/g, "*")
    .replace(/÷/g, "/")
    .replace(/[−–—]/g, "-")
    .replace(/（/g, "(")
    .replace(/）/g, ")")
    .replace(/½/g, "(1/2)")
    .replace(/⅓/g, "(1/3)")
    .replace(/⅔/g, "(2/3)")
    .replace(/¼/g, "(1/4)")
    .replace(/¾/g, "(3/4)")
    .replace(/²/g, "^2")
    .replace(/³/g, "^3")
    .replace(/√\s*\(/g, "sqrt(")
    .replace(/√\s*([0-9.]+|[a-z])/g, "sqrt($1)")
    .replace(/\s+/g, "");
  return s;
};

type Tok =
  | { t: "num"; v: number }
  | { t: "var"; v: string }
  | { t: "fn"; v: string }
  | { t: "op"; v: string };

const tokenize = (s: string): Tok[] => {
  const out: Tok[] = [];
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    const num = /^\d+(\.\d+)?|^\.\d+/.exec(s.slice(i));
    if (num) {
      out.push({ t: "num", v: parseFloat(num[0]) });
      i += num[0].length;
      continue;
    }
    const fn = /^(sqrt|abs|sin|cos|tan)/.exec(s.slice(i));
    if (fn) {
      out.push({ t: "fn", v: fn[0] });
      i += fn[0].length;
      continue;
    }
    if (c === "π") {
      out.push({ t: "num", v: Math.PI });
      i++;
      continue;
    }
    if (/[a-zA-Z]/.test(c)) {
      out.push({ t: "var", v: c });
      i++;
      continue;
    }
    if ("+-*/^()".includes(c)) {
      out.push({ t: "op", v: c });
      i++;
      continue;
    }
    throw new ExprError(`算式里有看不懂的字符「${c}」`);
  }
  // 隐式乘法：2x、2(、)(、)x、x(、x y
  const res: Tok[] = [];
  for (const tk of out) {
    const prev = res[res.length - 1];
    const prevEnds =
      prev &&
      (prev.t === "num" ||
        prev.t === "var" ||
        (prev.t === "op" && prev.v === ")"));
    const curStarts =
      tk.t === "num" ||
      tk.t === "var" ||
      tk.t === "fn" ||
      (tk.t === "op" && tk.v === "(");
    if (prevEnds && curStarts && !(prev.t === "num" && tk.t === "num")) {
      res.push({ t: "op", v: "*" });
    }
    res.push(tk);
  }
  return res;
};

/** 编译成函数；vars 里给出变量的值（默认只有 x） */
export const compileExpr = (src: string) => {
  const toks = tokenize(normalizeExpr(src));
  if (!toks.length) {
    throw new ExprError("算式是空的");
  }
  return (vars: Record<string, number> = {}) => {
    let i = 0;
    const peek = () => toks[i];
    const take = () => toks[i++];
    const expect = (v: string) => {
      const tk = take();
      if (!tk || tk.t !== "op" || tk.v !== v) {
        throw new ExprError(`算式「${src}」少了「${v}」`);
      }
    };
    const primary = (): number => {
      const tk = take();
      if (!tk) {
        throw new ExprError(`算式「${src}」不完整`);
      }
      if (tk.t === "num") {
        return tk.v;
      }
      if (tk.t === "var") {
        if (!(tk.v in vars)) {
          throw new ExprError(`算式「${src}」里的 ${tk.v} 没有值`);
        }
        return vars[tk.v];
      }
      if (tk.t === "fn") {
        const nx = peek();
        if (nx && nx.t === "op" && nx.v === "(") {
          take();
          const v = add();
          expect(")");
          return FUNCS[tk.v](v);
        }
        return FUNCS[tk.v](power());
      }
      if (tk.v === "(") {
        const v = add();
        expect(")");
        return v;
      }
      if (tk.v === "-") {
        return -power();
      }
      if (tk.v === "+") {
        return power();
      }
      throw new ExprError(`算式「${src}」在「${tk.v}」处看不懂`);
    };
    const power = (): number => {
      const b = primary();
      const nx = peek();
      if (nx && nx.t === "op" && nx.v === "^") {
        take();
        // 右结合；-x^2 由 primary 的一元负号处理成 -(x^2)
        return Math.pow(b, unaryPow());
      }
      return b;
    };
    const unaryPow = (): number => {
      const nx = peek();
      if (nx && nx.t === "op" && nx.v === "-") {
        take();
        return -power();
      }
      return power();
    };
    const mulDiv = (): number => {
      let v = power();
      for (;;) {
        const nx = peek();
        if (nx && nx.t === "op" && (nx.v === "*" || nx.v === "/")) {
          take();
          const r = power();
          v = nx.v === "*" ? v * r : v / r;
        } else {
          return v;
        }
      }
    };
    const add = (): number => {
      let v = mulDiv();
      for (;;) {
        const nx = peek();
        if (nx && nx.t === "op" && (nx.v === "+" || nx.v === "-")) {
          take();
          const r = mulDiv();
          v = nx.v === "+" ? v + r : v - r;
        } else {
          return v;
        }
      }
    };
    const v = add();
    if (i !== toks.length) {
      throw new ExprError(`算式「${src}」后面多了东西`);
    }
    return v;
  };
};

export const evalExpr = (src: string, vars: Record<string, number> = {}) =>
  compileExpr(src)(vars);

/** 两个数是否相等（相对误差 0.5%，或绝对误差 1e-6），用于验算 */
export const nearlyEqual = (a: number, b: number) =>
  Math.abs(a - b) <= Math.max(1e-6, 0.005 * Math.max(Math.abs(a), Math.abs(b)));
