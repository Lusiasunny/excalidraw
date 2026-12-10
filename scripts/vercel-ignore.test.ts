/**
 * Vercel「忽略构建」脚本：在临时 git 仓库里按各种部署情形跑一遍，看它跳过（0）还是构建（1）。
 */
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const SCRIPT = path.resolve(__dirname, "vercel-ignore.sh");

let dir = "";
const sha: Record<string, string> = {};

const git = (...args: string[]) =>
  execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();

const commit = (name: string, files: Record<string, string>) => {
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    writeFileSync(path.join(dir, file), text);
  }
  git("add", "-A");
  git("commit", "-q", "--allow-empty", "-m", name);
  sha[name] = git("rev-parse", "HEAD");
};

/** 在提交 at 上跑脚本，返回退出码：0 跳过，1 构建 */
const run = (at: string, env: Record<string, string>) => {
  git("checkout", "-q", sha[at]);
  const { PATH, HOME } = process.env;
  return spawnSync("sh", [SCRIPT], { cwd: dir, env: { PATH, HOME, ...env } })
    .status;
};

beforeAll(() => {
  dir = mkdtempSync(path.join(tmpdir(), "vercel-ignore-"));
  git("init", "-q");
  git("config", "user.email", "test@example.com");
  git("config", "user.name", "test");
  commit("base", { "src/app.ts": "1" });
  commit("report", { "reports/2026-12-09.md": "日报" });
  commit("code", { "src/app.ts": "2" });
  commit("empty", {});
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("vercel-ignore.sh", () => {
  it("只改了日报：跳过", () => {
    expect(
      run("report", {
        VERCEL_GIT_PREVIOUS_SHA: sha.base,
        VERCEL_GIT_COMMIT_SHA: sha.report,
      }),
    ).toBe(0);
  });

  it("改了代码：构建", () => {
    expect(
      run("code", {
        VERCEL_GIT_PREVIOUS_SHA: sha.report,
        VERCEL_GIT_COMMIT_SHA: sha.code,
      }),
    ).toBe(1);
  });

  it("上一次成功部署之后既有日报又有代码：构建", () => {
    expect(
      run("code", {
        VERCEL_GIT_PREVIOUS_SHA: sha.base,
        VERCEL_GIT_COMMIT_SHA: sha.code,
      }),
    ).toBe(1);
  });

  it("重新部署同一个提交（改了环境变量）：构建", () => {
    expect(
      run("code", {
        VERCEL_GIT_PREVIOUS_SHA: sha.code,
        VERCEL_GIT_COMMIT_SHA: sha.code,
      }),
    ).toBe(1);
  });

  it("空提交：和上一次成功部署比没有差别，跳过", () => {
    expect(
      run("empty", {
        VERCEL_GIT_PREVIOUS_SHA: sha.code,
        VERCEL_GIT_COMMIT_SHA: sha.empty,
      }),
    ).toBe(0);
  });

  it("没有上一次成功部署的提交：和 HEAD^ 比", () => {
    expect(run("report", {})).toBe(0);
    expect(run("code", {})).toBe(1);
  });

  it("上一次成功部署的提交不在仓库里（浅克隆）：构建", () => {
    expect(
      run("report", {
        VERCEL_GIT_PREVIOUS_SHA: "0123456789abcdef0123456789abcdef01234567",
        VERCEL_GIT_COMMIT_SHA: sha.report,
      }),
    ).toBe(1);
  });
});
