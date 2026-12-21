/**
 * 第 9 条：code_run 带了 boardId，跑完就把结果放到那块白板上。
 *
 * - 一张结果卡片（code 条目，id 固定 vscode-run）：命令、最后几行输出、退出码。每次运行覆盖它，
 *   白板上不会越堆越多；想留住某次的输出，让助手另写一张便签。
 * - 程序画的图：这次运行里 ~/project 新出现或改过的 PNG / JPEG / GIF（code-tools.ts 在机器上找），
 *   每个文件一个 image 条目（id 按路径算，同一个文件再画一次就替换）。图片存 Redis：
 *   boardimg:{白板}:{条目} = { sha, mime, b64 }，浏览器从 GET /api/board?id=…&image=条目&v=sha 下载。
 * - 这些条目都带 dock: "vscode"：服务器排版把它们排在最后，浏览器里板上有 VS Code 时挪到
 *   VS Code 右边、画箭头连上（excalidraw-app/board/boardFlow.ts 的 dockToVSCode）。
 * - 25 秒内没跑完：卡片写「还在运行」，记下 runboard:{runId} → 白板（1 天），
 *   之后 code_run_status 取到结果时自动更新卡片（不用再给 boardId）。
 */
import { createHash } from "node:crypto";

import { sniffImage } from "../../board-core/imageItem.js";

import { applyWrite } from "./board-ops.js";

import type { ItemImage, ItemInput } from "../../board-core/types.js";
import type { Kv, Store } from "./store.js";

export const RUN_CARD_ID = "vscode-run";
/** 一张图最多这么大（原始字节）；matplotlib 默认画的图一般 20–80 KB */
export const MAX_IMAGE_BYTES = 700_000;
/** 一次运行最多放几张图，合计最多多大 */
export const MAX_RUN_IMAGES = 4;
export const MAX_RUN_IMAGE_TOTAL = 1_600_000;
/** 卡片上最多几行输出、每行多少字 */
const CARD_LINES = 16;
const CARD_LINE_CHARS = 72;
const RUN_BOARD_TTL_SEC = 86_400;

export const imageKey = (boardId: string, itemId: string) =>
  `boardimg:${boardId}:${itemId}`;
const runBoardKey = (runId: string) => `runboard:${runId}`;

/** 文件路径 → 图片条目 id（同一个文件总是同一个 id） */
export const imageItemId = (path: string) =>
  `vscode-img-${createHash("sha1").update(path).digest("hex").slice(0, 10)}`;

export interface RunOutcome {
  runId: string;
  command: string;
  finished: boolean;
  exitCode?: number;
  output: string;
}

const clip = (s: string, n: number) =>
  s.length > n ? `${s.slice(0, n - 1)}…` : s;

/** 卡片上的字：命令一行、输出最后几行、结果一行 */
export const runCardText = (r: RunOutcome) => {
  const firstLine = r.command.split("\n")[0];
  const cmd = clip(
    r.command.includes("\n") ? `${firstLine} …` : firstLine,
    CARD_LINE_CHARS,
  );
  const lines = r.output.replace(/\s+$/, "").split("\n");
  const shown = lines[0] === "" && lines.length === 1 ? [] : lines;
  const tail = shown.slice(-CARD_LINES).map((l) => clip(l, CARD_LINE_CHARS));
  const status = !r.finished
    ? `还在运行（${r.runId}），跑完会更新这里`
    : r.exitCode === 0
    ? "退出码 0"
    : `退出码 ${r.exitCode}（出错了）`;
  return [
    `$ ${cmd}`,
    ...(shown.length > CARD_LINES
      ? [`…（前面还有 ${shown.length - CARD_LINES} 行）`]
      : []),
    ...(tail.length ? tail : ["（没有输出）"]),
    `— ${status}`,
  ].join("\n");
};

export interface RunImageFile {
  /** ~/project 里的相对路径 */
  path: string;
  bytes: Uint8Array;
}

export interface RunBoardResult {
  boardId: string;
  version: number;
  card: string;
  images: string[];
  imagesSkipped?: string[];
}

/** 把一次运行的结果写到白板上（卡片 + 图片），返回写到了哪、哪些图没放 */
export const postRunToBoard = async (opts: {
  store: Store;
  kv: Kv;
  boardId: string;
  /** 存图片用的白板名（按账号分开，见 board-scope.ts）；不给就用 boardId */
  imageScope?: string;
  /** 谁跑的：code_run_status 只给同一个账号更新卡片 */
  account?: string | null;
  run: RunOutcome;
  images?: RunImageFile[];
}): Promise<RunBoardResult> => {
  const { store, kv, boardId, run } = opts;
  const scope = opts.imageScope ?? boardId;
  const items: ItemInput[] = [
    { id: RUN_CARD_ID, type: "code", dock: "vscode", text: runCardText(run) },
  ];
  const skipped: string[] = [];
  for (const file of opts.images ?? []) {
    const info = sniffImage(file.bytes);
    if (!info || !info.w || !info.h) {
      skipped.push(`${file.path}（认不出图片格式）`);
      continue;
    }
    if (file.bytes.length > MAX_IMAGE_BYTES) {
      skipped.push(
        `${file.path}（${Math.round(file.bytes.length / 1000)} KB，超过 ${
          MAX_IMAGE_BYTES / 1000
        } KB）`,
      );
      continue;
    }
    const id = imageItemId(file.path);
    const sha = createHash("sha256").update(file.bytes).digest("hex");
    await kv.set(
      imageKey(scope, id),
      JSON.stringify({
        sha,
        mime: info.mime,
        b64: Buffer.from(file.bytes).toString("base64"),
      }),
    );
    const image: ItemImage = { sha, ...info, name: file.path };
    items.push({ id, type: "image", dock: "vscode", image });
  }
  const board = await store.updateBoard(
    boardId,
    (current) => applyWrite(current, items).board,
  );
  if (!run.finished) {
    await kv.set(
      runBoardKey(run.runId),
      JSON.stringify({
        boardId,
        command: run.command,
        ...(opts.account ? { account: opts.account } : {}),
      }),
      RUN_BOARD_TTL_SEC,
    );
  }
  return {
    boardId,
    version: board.version,
    card: RUN_CARD_ID,
    images: items.flatMap((i) => (i.image ? [i.image.name] : [])),
    ...(skipped.length ? { imagesSkipped: skipped } : {}),
  };
};

/** code_run_status：这次运行当初挂在哪块白板上（code_run 没跑完时记的） */
export const runBoardOf = async (kv: Kv, runId: string) => {
  try {
    const raw = await kv.get(runBoardKey(runId));
    const v = raw ? JSON.parse(raw) : null;
    return typeof v?.boardId === "string" && typeof v?.command === "string"
      ? (v as { boardId: string; command: string; account?: string })
      : null;
  } catch {
    return null;
  }
};

export const forgetRunBoard = (kv: Kv, runId: string) =>
  kv.del(runBoardKey(runId)).catch(() => undefined);

/** GET /api/board?image= 用：取图片（v 对不上返回 null，浏览器会重新拉白板） */
export const readBoardImage = async (
  kv: Kv,
  boardId: string,
  itemId: string,
) => {
  const raw = await kv.get(imageKey(boardId, itemId));
  if (!raw) {
    return null;
  }
  try {
    const v = JSON.parse(raw) as { sha: string; mime: string; b64: string };
    return { sha: v.sha, mime: v.mime, bytes: Buffer.from(v.b64, "base64") };
  } catch {
    return null;
  }
};
