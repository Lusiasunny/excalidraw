/**
 * 把测试白板的桌面版写成 json，给 shoot.mjs --desktop 截桌面原图（对照表最上面那张）。
 *
 *   node --import ./scripts/phone-lab/ts-hook.mjs scripts/phone-lab/desktop.ts <目录> [--set old|hard|all]
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { TEST_BOARDS } from "../../board-core/fixtures.js";
import { layoutBoard } from "../../board-core/layout.js";
import { HARD_BOARDS } from "../../board-core/phone/hardBoards.js";

const args = process.argv.slice(2);
const dir = args.find((a) => !a.startsWith("--"));
const i = args.indexOf("--set");
const set = i >= 0 ? args[i + 1] : "all";
if (!dir) {
  throw new Error("用法：desktop.ts <目录> [--set old|hard|all]");
}
const pool =
  set === "old"
    ? TEST_BOARDS
    : set === "hard"
    ? HARD_BOARDS
    : { ...TEST_BOARDS, ...HARD_BOARDS };
mkdirSync(dir, { recursive: true });
for (const [board, items] of Object.entries(pool)) {
  writeFileSync(
    path.join(dir, `${board}-desktop.json`),
    JSON.stringify({
      board,
      scheme: "desktop",
      items: layoutBoard(items, "document"),
    }),
  );
}
process.stdout.write(`写好 ${Object.keys(pool).length} 块板的桌面版：${dir}\n`);
