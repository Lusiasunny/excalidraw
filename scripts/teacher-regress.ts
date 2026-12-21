/**
 * 发布前后的「不回退」快速检查（《测试方案》第 6 节）：第 2 课 7 项在部署上的表现，加「行为不变」那几条。
 * 第 1 课的 17 项用 ../scripts/step5_local_e2e.mjs（它会开机）。
 *
 *   vercel env run -- node node_modules/vite-node/vite-node.mjs scripts/teacher-regress.ts <站点> <截图目录> [--machine] [--api-only]
 *
 * - 只用测试白板 l2-regress、l2-regress-chat，不碰 main。
 * - 对话框会真调一次模型（收费的 glm-4.5-air，约 0.009 元）。
 * - --machine：经 MCP 在云端机器上写、跑、删 e2e_regress.py（机器停着会开机；测完由调用方停机并确认）。
 * - 钥匙只从本机文件读（~/.config/openlabs/mcp_keys.env、board_account.txt），不打印；
 *   白板和对话框要登录（12-21 起）：用主人账号登录一次，cookie 只留在内存里；
 *   站点是预览部署（*.vercel.app）时，请求加 VERCEL_OIDC_TOKEN 请求头过登录保护（vercel env run 给的）。
 */
/* eslint-disable no-console */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { chromium } from "playwright";

import { parseKeys } from "../api/_lib/auth";

import { mcpClient } from "./nightly-report.mjs";

const args = process.argv.slice(2).filter((a) => a !== "--");
const withMachine = args.includes("--machine");
/** 只测接口，不开浏览器（别的界面测试在跑、要量帧时间时用） */
const apiOnly = args.includes("--api-only");
const [site, shotDir] = args.filter((a) => !a.startsWith("--"));
if (!site || !shotDir) {
  console.error("用法见文件头");
  process.exit(2);
}
const SITE = site.replace(/\/$/, "");
const ORIGIN = new URL(SITE).origin;
fs.mkdirSync(shotDir, { recursive: true });

const dir = path.join(os.homedir(), ".config/openlabs");
const mcpLine = fs
  .readFileSync(path.join(dir, "mcp_keys.env"), "utf8")
  .split("\n")
  .find((l) => l.startsWith("MCP_KEYS="));
const mcpKey = parseKeys(mcpLine?.slice("MCP_KEYS=".length)).find(
  (k) => k.client === "claude",
)?.key;
/** 主人账号（scripts/accounts.ts 写的文件：「账号：…」「密码：…」两行） */
const accountFile = fs.readFileSync(
  path.join(dir, "board_account.txt"),
  "utf8",
);
const field = (label: string) =>
  accountFile.match(new RegExp(`^${label}[：:]\\s*(\\S+)`, "m"))?.[1] ?? "";
const login = { name: field("账号"), password: field("密码") };
if (!mcpKey || !login.name || !login.password) {
  console.error("本机缺 claude 的 MCP 钥匙或白板账号");
  process.exit(2);
}
/** 登录后的 cookie（board_session=…），只在内存里 */
let session = "";

const oidc = process.env.VERCEL_OIDC_TOKEN;
const protectedSite = SITE.includes(".vercel.app");
const fetchSite = ((url: string, init: RequestInit = {}) => {
  const headers = new Headers(init.headers);
  if (oidc && protectedSite && new URL(url).origin === ORIGIN) {
    headers.set("x-vercel-trusted-oidc-idp-token", oidc);
  }
  if (session && new URL(url).origin === ORIGIN) {
    headers.set("cookie", session);
  }
  return fetch(url, { ...init, headers });
}) as typeof fetch;

const results: { name: string; ok: boolean; detail: string }[] = [];
const check = (name: string, ok: boolean, detail = "") => {
  results.push({ name, ok, detail });
  console.log(`${ok ? "✅" : "❌"} ${name}${detail ? `：${detail}` : ""}`);
};
const step = async (name: string, fn: () => Promise<void>) => {
  try {
    await fn();
  } catch (e) {
    check(name, false, `出错 ${(e as Error).message.split("\n")[0]}`);
  }
};
const stamp = new Date().toISOString().slice(0, 16);

const main = async () => {
  // ── 登录（第 7 条）：没登录读白板 401；主人登录后能读 ──
  await step("登录", async () => {
    const before = await fetchSite(`${SITE}/api/board?id=l2-regress`);
    const res = await fetchSite(`${SITE}/api/auth?route=login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(login),
    });
    session = (res.headers.get("set-cookie") ?? "").split(";")[0];
    const me = await fetchSite(`${SITE}/api/auth?route=me`);
    check(
      "登录：没登录读白板 401，主人账号能登录",
      before.status === 401 && res.status === 200 && me.status === 200,
      `${before.status} / ${res.status} / ${me.status}`,
    );
  });

  // ── 页面入口：/ 还是原来的白板，/teacher 是讲题 ──
  await step("入口", async () => {
    const home = await fetchSite(`${SITE}/`);
    const teacher = await fetchSite(`${SITE}/teacher`);
    const h = await home.text();
    const t = await teacher.text();
    check(
      "入口：/ 和 /teacher 都回同一个页面（讲题由前端按路径加载）",
      home.status === 200 && teacher.status === 200 && h === t,
      `${home.status} / ${teacher.status}`,
    );
  });

  // ── 第 2 项：MCP 不带钥匙 401；带钥匙能写能读 ──
  await step("MCP", async () => {
    const no = await fetchSite(`${SITE}/api/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    check("MCP 不带钥匙返回 401", no.status === 401, String(no.status));
    const call = mcpClient({
      url: `${SITE}/api/mcp`,
      key: mcpKey,
      fetchImpl: fetchSite,
    });
    const t0 = Date.now();
    await call("board_write", {
      boardId: "l2-regress",
      items: [
        { id: "regress-h", type: "heading", text: `回归检查 ${stamp}` },
        { id: "regress-t", type: "text", text: "讲题模块上线前后的不回退检查" },
      ],
    });
    const read = (await call("board_read", { boardId: "l2-regress" })) as {
      items: { id: string; text?: string }[];
    };
    const got = read.items.find((i) => i.id === "regress-h");
    check(
      "MCP 写入后读回（第 2 项）",
      got?.text === `回归检查 ${stamp}`,
      `${Date.now() - t0} ms`,
    );
    const board = await fetchSite(`${SITE}/api/board?id=l2-regress`);
    const b = (await board.json()) as { items: { id: string }[] };
    check(
      "白板轮询接口能看到 MCP 写的条目",
      board.status === 200 && b.items.some((i) => i.id === "regress-h"),
    );

    // 第 7 项：字体
    const fonts = (await call("font_list", {})) as {
      fonts: { family: string; versions: { version: number; url: string }[] }[];
    };
    const url = fonts.fonts[0]?.versions[0]?.url;
    if (!url) {
      check("字体：font_list 有已上线的字体（第 7 项）", false, "列表是空的");
    } else {
      const f = await fetchSite(new URL(url, SITE).href);
      const bytes = (await f.arrayBuffer()).byteLength;
      check(
        "字体：最新版本能下载（第 7 项）",
        f.status === 200 && bytes > 1000,
        `${fonts.fonts[0].family} v${
          fonts.fonts[0].versions[0].version
        }，${Math.round(bytes / 1024)} KB`,
      );
    }

    // 第 3、4 项：写代码、跑代码（会开机）
    if (withMachine) {
      const w = (await call("code_write", {
        path: "e2e_regress.py",
        content: 'print("regress", 6 * 7)\n',
        open: false,
      })) as { verified?: boolean };
      const r = (await call("code_run", {
        command: "python3 e2e_regress.py",
      })) as { exitCode?: number; output?: string };
      check(
        "写代码、跑代码（第 3、4 项）",
        !!w.verified &&
          r.exitCode === 0 &&
          (r.output ?? "").includes("regress 42"),
        `退出码 ${r.exitCode}`,
      );
      await call("code_run", { command: "rm -f e2e_regress.py" });
    }
  });

  // ── 第 1 项：对话框（真调一次模型） ──
  await step("对话框", async () => {
    // 先清空测试白板：上一次留下的条目还在时，模型会说「已经写好了」不再写（12-15 出过），
    // 这一项就测不出这次有没有写
    await mcpClient({
      url: `${SITE}/api/mcp`,
      key: mcpKey,
      fetchImpl: fetchSite,
    })("board_clear", { boardId: "l2-regress-chat" });
    const t0 = Date.now();
    const res = await fetchSite(`${SITE}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        boardId: "l2-regress-chat",
        messages: [
          { role: "user", content: "把 agent 的三个部件写到白板上并排好版" },
        ],
      }),
    });
    const text = await res.text();
    const events = text
      .split("\n")
      .filter((l) => l.startsWith("data: "))
      .map((l) => JSON.parse(l.slice(6)) as Record<string, unknown>);
    const wrote = events.some(
      (e) => e.type === "step" && e.tool === "board_write" && e.ok,
    );
    const done = events.find((e) => e.type === "done");
    const board = await fetchSite(`${SITE}/api/board?id=l2-regress-chat`);
    const b = (await board.json()) as { items: { type: string }[] };
    check(
      "对话框画图（第 1 项）",
      res.status === 200 && wrote && !!done && b.items.length >= 4,
      `${((Date.now() - t0) / 1000).toFixed(1)} s，${
        b.items.length
      } 个条目，模型 ${done?.model ?? "-"}，调用 ${
        events
          .filter((e) => e.type === "step")
          .map((e) => `${e.tool}${e.ok ? "" : "✗"}`)
          .join("、") || "无"
      }`,
    );
  });

  // ── 讲题接口：坏请求不是 500 ──
  await step("讲题接口", async () => {
    const r = await fetchSite(`${SITE}/api/lesson`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ op: "list" }),
    });
    check(
      "讲题接口不带邀请口令被拒绝（400 格式不对 / 401，不是 500）",
      r.status === 400 || r.status === 401,
      String(r.status),
    );
  });

  // ── 浏览器：对话框默认关着；手机按方案 R 重排（第 5 项） ──
  if (apiOnly) {
    finish();
    return;
  }
  const browser = await chromium.launch();
  const ctxFor = async (phone: boolean) => {
    const ctx = await browser.newContext(
      phone
        ? {
            viewport: { width: 390, height: 844 },
            deviceScaleFactor: 2,
            isMobile: true,
            hasTouch: true,
            serviceWorkers: "block",
          }
        : { viewport: { width: 1440, height: 900 }, serviceWorkers: "block" },
    );
    // 用上面登录拿到的 cookie（没登录白板内容不显示）
    const [cookieName, cookieValue] = session.split("=");
    if (cookieName && cookieValue) {
      await ctx.addCookies([
        {
          name: cookieName,
          value: cookieValue,
          url: SITE,
          httpOnly: true,
          secure: SITE.startsWith("https:"),
          sameSite: "Lax",
        },
      ]);
    }
    if (oidc && protectedSite) {
      await ctx.route(
        (u) => u.origin === ORIGIN,
        (route) =>
          route.continue({
            headers: {
              ...route.request().headers(),
              "x-vercel-trusted-oidc-idp-token": oidc,
            },
          }),
      );
    }
    return ctx;
  };
  await step("桌面页面", async () => {
    const ctx = await ctxFor(false);
    const page = await ctx.newPage();
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(`${SITE}/?board=l2-regress`);
    await page.locator("canvas").first().waitFor({ timeout: 30_000 });
    await page
      .getByText(`回归检查 ${stamp}`)
      .first()
      .waitFor({ timeout: 20_000 })
      .catch(() => {});
    await page.waitForTimeout(3000);
    await page.screenshot({ path: path.join(shotDir, "desk-l2-regress.png") });
    const btn = await page
      .getByRole("button", { name: "白板助手" })
      .isVisible();
    const panel = await page
      .getByRole("region", { name: "白板对话框" })
      .isVisible()
      .catch(() => false);
    check(
      "桌面：原来的白板能打开，对话框默认关着",
      btn && !panel && !errors.length,
      errors.slice(0, 2).join(" | "),
    );
    await ctx.close();
  });
  await step("手机重排", async () => {
    const shots: Buffer[] = [];
    for (const q of ["", "&layout=original"]) {
      const ctx = await ctxFor(true);
      const page = await ctx.newPage();
      await page.goto(`${SITE}/?board=l2-regress-chat${q}`);
      await page.locator("canvas").first().waitFor({ timeout: 30_000 });
      await page.waitForTimeout(5000);
      const file = path.join(
        shotDir,
        `phone-l2-regress-chat${q ? "-original" : ""}.png`,
      );
      shots.push(await page.screenshot({ path: file }));
      await ctx.close();
    }
    check(
      "手机：普通白板仍按方案 R 重排（和 ?layout=original 不一样，第 5 项）",
      !shots[0].equals(shots[1]),
    );
  });
  await browser.close();
  finish();
};

const finish = () => {
  const bad = results.filter((r) => !r.ok);
  console.log(`\n${results.length - bad.length}/${results.length} 通过`);
  fs.writeFileSync(
    path.join(shotDir, `regress${apiOnly ? "-api" : ""}.json`),
    JSON.stringify(results, null, 2),
  );
  process.exit(bad.length ? 1 : 0);
};

void main();
