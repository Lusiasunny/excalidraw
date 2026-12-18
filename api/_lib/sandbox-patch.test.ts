/**
 * 往 code-server 启动页里加「有操作就告诉父页面」的脚本（PATCH_ACTIVITY）：
 * 在临时目录里放一个假的 workbench.html，真的跑一遍 bash + python3。
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Script } from "node:vm";

import { ACTIVITY_SCRIPT, CS_VERSION, PATCH_ACTIVITY } from "./sandbox.js";

const ANCHOR =
  '<meta id="vscode-workbench-web-configuration" data-settings="{{WORKBENCH_WEB_CONFIGURATION}}">';
const MARKER = "<!-- excalidraw-vscode: activity -->";

const setup = (content: string) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "cs-patch-"));
  const file = path.join(
    home,
    `.local/lib/code-server-${CS_VERSION}-linux-amd64/lib/vscode/out/vs/code/browser/workbench/workbench.html`,
  );
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
  const run = () =>
    execFileSync("bash", ["-c", PATCH_ACTIVITY], {
      env: { ...process.env, HOME: home },
    });
  return { home, file, run };
};

describe("PATCH_ACTIVITY", () => {
  it("脚本本身是合法的 JS", () => {
    // 只编译、不运行
    expect(() => new Script(ACTIVITY_SCRIPT)).not.toThrow();
  });

  it("插在启动参数后面、带 nonce，只插一次，留 .orig 备份", () => {
    const original = `<head>\n\t\t${ANCHOR}\n</head>`;
    const { file, run, home } = setup(original);
    run();
    run();
    const s = fs.readFileSync(file, "utf8");
    expect(s.split(MARKER)).toHaveLength(2);
    expect(s).toContain(
      `<script nonce="{{WORKBENCH_SCRIPT_NONCE}}">${ACTIVITY_SCRIPT}</script>`,
    );
    expect(s.indexOf(ANCHOR)).toBeLessThan(s.indexOf(MARKER));
    expect(fs.readFileSync(`${file}.orig`, "utf8")).toBe(original);
    fs.rmSync(home, { recursive: true, force: true });
  });

  it("找不到插入位置（升级后页面变了）就不改", () => {
    const original = "<head>\n<meta id=other>\n</head>";
    const { file, run, home } = setup(original);
    run();
    expect(fs.readFileSync(file, "utf8")).toBe(original);
    expect(fs.existsSync(`${file}.orig`)).toBe(false);
    fs.rmSync(home, { recursive: true, force: true });
  });
});
