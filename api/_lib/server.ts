/**
 * 白板 MCP 服务器：所有工具都在这里注册，HTTP（api/mcp.ts）和对话框（api/chat.ts，进程内连接）
 * 共用这一份，所以工具、参数检查和 hooks 只有一套。
 *
 * 客户端是谁：HTTP 来的从密钥认出（ctx.http.authInfo.clientId），进程内的由调用方直接给（dialog）。
 */
import { z } from "zod";

import { FIGURE_HELP } from "../../board-core/figureItem.js";
import { ITEM_TYPES, LAYOUT_MODES } from "../../board-core/types.js";

import {
  guessNear,
  jevFromEnv,
  notesWithoutNear,
  withNear,
} from "./attach-notes.js";
import {
  applyDelete,
  applyLayout,
  applyWrite,
  boardForModel,
  layoutCheck,
} from "./board-ops.js";
import {
  MAX_FILE_CHARS,
  MAX_WAIT_SEC,
  codeOpen,
  codeRun,
  codeRunStatus,
  codeWrite,
  editorSetup,
  fetchProjectFiles,
  machineStatus,
} from "./code-tools.js";
import {
  FONT_NAME,
  FONT_VERSION,
  MAX_FONT_BYTES,
  describeFonts,
  publishFont,
  redisFontStore,
} from "./fonts.js";
import { ownerAccount, scopedStore, storageBoardId } from "./board-scope.js";
import { withHooks } from "./hooks.js";
import {
  MAX_IMAGE_BYTES,
  MAX_RUN_IMAGES,
  MAX_RUN_IMAGE_TOTAL,
  forgetRunBoard,
  postRunToBoard,
  runBoardOf,
} from "./run-board.js";
import { emptyBoard, redisKv, redisStore } from "./store.js";

import type { JevAsk } from "../../board-core/phone/types.js";
import type { NearGuess } from "./attach-notes.js";
import type { WriteReport } from "./board-ops.js";
import type { FontStore } from "./fonts.js";
import type { RunResult } from "./code-tools.js";
import type { Kv, RunRecord, Store } from "./store.js";
import type {
  McpServer,
  StandardSchemaWithJSON,
  ToolAnnotations,
} from "@modelcontextprotocol/server";
import type { BoardState } from "../../board-core/types.js";

export const SERVER_INFO = { name: "excalidraw-board", version: "1.0.0" };

export const SERVER_INSTRUCTIONS = `这是一块 Excalidraw 白板和一台云端机器（带 VS Code）。
- 白板：只写「有类型的条目」，位置由服务器排版，不要给坐标。每个工具都要给 boardId（例如 main）。
  同一个 id 再写一次就是修改。箭头 from/to 填条目 id；便签 note 用 near 指向它解释的条目（忘了写，服务器会按内容猜一个）。
  函数图像、几何图、电路图用 figure 条目：program 写几行图程序，服务器算点、画轴、检查（写法见 board_write 的 program 参数）。
- 代码：code_write 写进 ~/project 并在 VS Code 里打开；code_run 在 VS Code 的终端里运行并返回输出。
  code_run 带上 boardId（用户正在看的那块白板），运行结果会自动变成一张卡片放在白板上 VS Code 旁边、用箭头连上，
  程序画出的图片（png/jpg/gif）也会放上去；不用再 board_write 抄一遍输出。
- 字体：font_list 看已上线的自定义字体；font_publish 发布新版本（拿一次性上传地址）；条目的 style.font 写字体名就用它。`;

const boardIdText = z
  .string()
  .regex(/^[A-Za-z0-9_-]{1,64}$/, "只能用字母、数字、_、-，最多 64 个字符");
const boardId = boardIdText.describe("白板 id，例如 main。必须给，没有默认值");

const itemId = z
  .string()
  .regex(
    /^(?!.*__)[A-Za-z0-9_-]{1,64}$/,
    "只能用字母、数字、_、-（不能有连续两个下划线），最多 64 个字符",
  );

const color = z
  .string()
  .regex(/^#[0-9a-fA-F]{3,8}$/, "颜色写成 #rrggbb")
  .optional();

const itemSchema = z
  .object({
    id: itemId.describe(
      "条目 id，自己起，例如 step1、note-cache。再写同一个 id 就是修改",
    ),
    type: z
      .enum(ITEM_TYPES)
      .describe(
        "heading 标题 | text 段落 | list 列表 | note 便签 | box 方框 | code 代码块 | arrow 箭头 | figure 图（函数图像、几何图、电路图）",
      ),
    text: z
      .string()
      .max(4000)
      .optional()
      .describe("文字（heading/text/note/box/code 必填）"),
    items: z
      .array(z.string().max(500))
      .max(50)
      .optional()
      .describe("list 的各项"),
    level: z
      .union([z.literal(1), z.literal(2)])
      .optional()
      .describe("heading 级别，1 或 2"),
    shape: z
      .enum(["rectangle", "ellipse", "diamond"])
      .optional()
      .describe("box 的形状"),
    from: itemId.optional().describe("arrow 的起点条目 id"),
    to: itemId.optional().describe("arrow 的终点条目 id"),
    label: z.string().max(200).optional().describe("arrow 上的字"),
    near: itemId
      .optional()
      .describe("note：它在解释哪个条目，便签会放在那个条目旁边"),
    program: z
      .string()
      .max(4000)
      .optional()
      .describe(`figure 必填：图程序。${FIGURE_HELP}`),
    style: z
      .object({
        color: color.describe("文字和线条颜色"),
        bg: color.describe("背景色（box、note）"),
        font: z
          .string()
          .max(64)
          .optional()
          .describe(
            "excalifont（默认手写体）| nunito | code，或 font_list 里的自定义字体",
          ),
        fontSize: z.number().min(8).max(96).optional().describe("字号（像素）"),
      })
      .optional(),
  })
  .strict();

const layoutMode = z
  .enum(LAYOUT_MODES)
  .describe(
    "document 文档（从上到下，图在中间）| grid 网格（卡片三列平铺，箭头是直线、会穿过别的卡片：只用于没有箭头的条目）| flow 流程图（所有连起来的条目画成一张图）",
  );

const projectFile = z
  .string()
  .min(1)
  .max(255)
  .describe("~/project 里的相对路径，例如 fib.py 或 src/app.py");

/** 一段时间内各工具、各客户端、各结果的次数（日报直接用这些数字，不让模型自己数） */
export const countRuns = (runs: RunRecord[]) => {
  const tally = (key: (r: RunRecord) => string) =>
    runs.reduce<Record<string, number>>((acc, r) => {
      acc[key(r)] = (acc[key(r)] ?? 0) + 1;
      return acc;
    }, {});
  return {
    total: runs.length,
    byTool: tally((r) => r.tool),
    byClient: tally((r) => r.client),
    byOutcome: tally((r) => r.outcome),
  };
};

export interface BoardServerOptions {
  store?: Store;
  fontStore?: FontStore;
  /** 进程内连接（对话框）直接给客户端名；HTTP 连接从密钥认出 */
  client?: string;
  /** 拼上传地址用的站点地址；HTTP 连接从请求里取，进程内连接用这个或 PUBLIC_ORIGIN */
  origin?: string;
  /** 给没写 near 的便签猜 near 用的 Jev；不给就从环境变量建，null = 不猜 */
  jev?: JevAsk | null;
  /** 第 9 条：程序画的图、没跑完的运行挂在哪块板（默认 Upstash） */
  kv?: Kv;
  /**
   * 第 8 条：进程内连接（对话框）直接给账号（登录的人）；HTTP 连接从令牌认出（authInfo.extra.account）。
   * 白板按账号分开存（board-scope.ts）
   */
  account?: string | null;
  /** 白板主人的账号；不给就用环境变量 BOARD_OWNER（测试里直接给） */
  owner?: string | null;
  /** 测试用：换掉在云端机器上跑命令、取文件的函数 */
  code?: {
    run?: typeof codeRun;
    status?: typeof codeRunStatus;
    fetchFiles?: typeof fetchProjectFiles;
  };
}

type Ctx = {
  http?: {
    authInfo?: { clientId?: string; extra?: Record<string, unknown> };
    req?: Request;
  };
};

/**
 * 对外公布完整的参数 JSON Schema（模型照着填），但 SDK 那层不拦：真正的检查在 withHooks 里做，
 * 参数不对的调用也会进调用记录。
 */
const advertised = (schema: z.ZodType): StandardSchemaWithJSON => {
  const std = schema[
    "~standard"
  ] as unknown as StandardSchemaWithJSON["~standard"];
  return {
    "~standard": {
      version: 1,
      vendor: "excalidraw-board",
      validate: (value: unknown) => ({ value }),
      jsonSchema: {
        input: (o) => std.jsonSchema.input(o),
        output: (o) => std.jsonSchema.output(o),
      },
    },
  };
};

export const registerBoardTools = (
  server: McpServer,
  opts: BoardServerOptions = {},
) => {
  const store = opts.store ?? redisStore;
  const fontStore = opts.fontStore ?? redisFontStore;
  const jev = opts.jev === undefined ? jevFromEnv() : opts.jev;
  const kv = opts.kv ?? redisKv;
  const runOnMachine = opts.code?.run ?? codeRun;
  const runStatus = opts.code?.status ?? codeRunStatus;
  const fetchFiles = opts.code?.fetchFiles ?? fetchProjectFiles;
  const owner = opts.owner !== undefined ? opts.owner : ownerAccount();
  const accountOf = (ctx: Ctx): string | null => {
    if (opts.account !== undefined) {
      return opts.account;
    }
    const a = ctx?.http?.authInfo?.extra?.account;
    return typeof a === "string" ? a : null;
  };
  /** 这次调用的人能看到的白板（按账号换存储名） */
  const storeOf = (ctx: Ctx) => scopedStore(store, accountOf(ctx), owner);

  /**
   * 第 9 条：把运行结果放上白板（run-board.ts）。图片按大小挑：单张太大、超过张数或合计上限的跳过。
   * 放不上不影响 code_run 本身的结果，只在返回里说明原因
   */
  const runToBoard = async (
    ctx: Ctx,
    boardId: string,
    command: string,
    result: RunResult,
  ) => {
    try {
      const pick: string[] = [];
      const skipped: string[] = [];
      let total = 0;
      for (const img of result.images ?? []) {
        if (img.size > MAX_IMAGE_BYTES) {
          skipped.push(
            `${img.path}（${Math.round(img.size / 1000)} KB，超过 ${
              MAX_IMAGE_BYTES / 1000
            } KB）`,
          );
        } else if (
          pick.length >= MAX_RUN_IMAGES ||
          total + img.size > MAX_RUN_IMAGE_TOTAL
        ) {
          skipped.push(`${img.path}（一次最多放 ${MAX_RUN_IMAGES} 张）`);
        } else {
          pick.push(img.path);
          total += img.size;
        }
      }
      const images =
        result.finished && pick.length ? await fetchFiles(pick) : [];
      const account = accountOf(ctx);
      const posted = await postRunToBoard({
        store: storeOf(ctx),
        kv,
        boardId,
        imageScope: storageBoardId(account, boardId, owner),
        account,
        run: { ...result, command },
        images,
      });
      const allSkipped = [...skipped, ...(posted.imagesSkipped ?? [])];
      return {
        ...posted,
        ...(allSkipped.length ? { imagesSkipped: allSkipped } : {}),
        note: "运行结果已放在白板上 VS Code 旁边（卡片 vscode-run，图片 vscode-img-*），不用再抄到白板上",
      };
    } catch (error) {
      return {
        boardId,
        error: `运行结果没能放上白板：${
          error instanceof Error ? error.message.slice(0, 200) : String(error)
        }`,
      };
    }
  };
  const originOf = (ctx: Ctx) => {
    const req = ctx?.http?.req;
    if (req) {
      return new URL(req.url).origin;
    }
    const env = process.env.PUBLIC_ORIGIN;
    return (opts.origin ?? env ?? "").replace(/\/$/, "");
  };
  const deps = {
    store,
    clientOf: (ctx: Ctx) =>
      opts.client ?? ctx?.http?.authInfo?.clientId ?? "unknown",
    accountOf,
  };

  const define = <S extends z.ZodObject>(
    name: string,
    config: { description: string; schema: S; annotations?: ToolAnnotations },
    handler: (args: z.infer<S>, ctx: Ctx) => Promise<unknown>,
  ) =>
    server.registerTool(
      name,
      {
        description: config.description,
        inputSchema: advertised(config.schema),
        annotations: config.annotations,
      },
      withHooks(name, deps, config.schema, (args, ctx: Ctx) =>
        handler(args, ctx),
      ),
    );

  const summary = (board: BoardState) => ({
    version: board.version,
    mode: board.mode,
    total: board.items.length,
    check: layoutCheck(board.items, board.mode),
  });

  // ------------------------------------------------------------ 白板

  define(
    "board_read",
    {
      description:
        "读白板上的全部条目（id、类型、文字、位置框 at=[x,y,w,h]）和版本号",
      schema: z.object({ boardId }),
      annotations: { readOnlyHint: true },
    },
    async ({ boardId: id }, ctx) =>
      boardForModel(await storeOf(ctx).readBoard(id)),
  );

  define(
    "board_write",
    {
      description:
        "往白板写条目（新增或按 id 修改），写完服务器自动重新排版，不会重叠。" +
        "一次可以写很多个；箭头可以连同一次写入里的新条目。" +
        "可选 layout 同时切换排版方式。返回新增/修改了哪些、版本号和排版检查结果",
      schema: z.object({
        boardId,
        items: z.array(itemSchema).min(1).max(100),
        layout: layoutMode.optional(),
      }),
    },
    async (args, ctx) => {
      const store = storeOf(ctx);
      // 先按这次写入试排一遍，找出没写 near 的便签，问 Jev 它们解释的是谁（见 attach-notes.ts）。
      // 试排出错（参数不对等）就不问，下面真正写入时会把错误原样报给模型
      let guess: NearGuess = { near: {}, asked: [] };
      if (jev && args.items.some((i) => i.type === "note" && !i.near)) {
        try {
          const trial = applyWrite(
            await store.readBoard(args.boardId),
            args.items,
            args.layout,
          ).board.items;
          guess = await guessNear(
            trial,
            notesWithoutNear(args.items, trial),
            jev,
          );
        } catch {
          // 试排失败：照原样写
        }
        if (guess.asked.length) {
          // 在 Vercel 日志里看补 near 的效果：问了几张、补了几张、多久、出错原因（不含钥匙）
          console.info(
            `[near] ${args.boardId} asked=${guess.asked.length} filled=${
              Object.keys(guess.near).length
            } ms=${guess.ms ?? 0}${guess.error ? ` error=${guess.error}` : ""}`,
          );
        }
      }
      let report: WriteReport = { added: [], updated: [] };
      const board = await store.updateBoard(args.boardId, (current) => {
        const items = withNear(
          args.items,
          guess.near,
          current.items.map((i) => i.id),
        );
        const result = applyWrite(current, items, args.layout);
        report = result.report;
        return result.board;
      });
      const filled = Object.fromEntries(
        Object.entries(guess.near).filter(
          ([id, to]) => board.items.find((i) => i.id === id)?.near === to,
        ),
      );
      return {
        ...summary(board),
        ...report,
        ...(Object.keys(filled).length
          ? {
              nearFilled: filled,
              nearNote:
                "这些便签没写 near，服务器按内容判断了它们解释的条目，已放在那个条目旁边；不对就用 board_write 改 near",
            }
          : {}),
      };
    },
  );

  define(
    "board_layout",
    {
      description: "按指定方式把整块白板重新排一遍（document / grid / flow）",
      schema: z.object({ boardId, mode: layoutMode }),
    },
    async (args, ctx) =>
      summary(
        await storeOf(ctx).updateBoard(args.boardId, (current) =>
          applyLayout(current, args.mode),
        ),
      ),
  );

  define(
    "board_delete",
    {
      description: "按 id 删除条目；连着它们的箭头一起删",
      schema: z.object({ boardId, ids: z.array(itemId).min(1).max(300) }),
      annotations: { destructiveHint: true },
    },
    async (args, ctx) => {
      let detail = {
        removed: [] as string[],
        alsoRemoved: [] as string[],
        missing: [] as string[],
      };
      const board = await storeOf(ctx).updateBoard(args.boardId, (current) => {
        const { board: next, ...rest } = applyDelete(current, args.ids);
        detail = rest;
        return next;
      });
      return { version: board.version, total: board.items.length, ...detail };
    },
  );

  define(
    "board_clear",
    {
      description:
        "清空白板上由 agent 写的全部条目（人手画的不受影响），排版方式回到 document",
      schema: z.object({ boardId }),
      annotations: { destructiveHint: true },
    },
    async ({ boardId: id }, ctx) => {
      // 清空就是重新开始：排版方式也回到默认的 document
      const board = await storeOf(ctx).updateBoard(id, () => emptyBoard(id));
      return { version: board.version, total: 0 };
    },
  );

  // ------------------------------------------------------------ 代码

  define(
    "code_write",
    {
      description:
        "把文件写进云端机器的 ~/project（整文件覆盖），并在 VS Code 里打开。" +
        "返回 sha256 和 verified（机器上的内容和你给的一致）",
      schema: z.object({
        path: projectFile,
        content: z.string().max(MAX_FILE_CHARS).describe("完整的文件内容"),
        open: z
          .boolean()
          .optional()
          .describe("写完是否在 VS Code 里打开，默认 true"),
      }),
    },
    codeWrite,
  );

  define(
    "code_open",
    {
      description: "在 VS Code 里打开 ~/project 里的文件",
      schema: z.object({ path: projectFile }),
    },
    codeOpen,
  );

  define(
    "code_run",
    {
      description:
        "在 VS Code 的终端（tmux 会话 main）里运行一条 shell 命令，工作目录默认 ~/project。" +
        `最多等 ${MAX_WAIT_SEC} 秒，返回退出码和最后 16 KB 输出；没跑完返回 runId，用 code_run_status 继续取。` +
        "机器 CPU 很忙、或命令一跑就收不回来（删家目录或 ~/project、写坏磁盘、关机、关掉 VS Code 或终端）时会被拦下并说明原因",
      schema: z.object({
        command: z
          .string()
          .min(1)
          .max(8000)
          .describe("shell 命令，例如 python3 fib.py"),
        cwd: z
          .string()
          .max(255)
          .optional()
          .describe("~/project 里的子目录，默认 ~/project"),
        wait: z
          .number()
          .min(1)
          .max(MAX_WAIT_SEC)
          .optional()
          .describe(`最多等几秒，默认 ${MAX_WAIT_SEC}`),
        boardId: boardIdText
          .optional()
          .describe(
            "用户正在看的白板 id。给了就把运行结果（卡片 + 程序画的图片）自动放到这块白板上 VS Code 旁边",
          ),
      }),
    },
    async (args, ctx) => {
      const result = await runOnMachine(args);
      return args.boardId
        ? {
            ...result,
            board: await runToBoard(
              ctx,
              args.boardId,
              args.command.trim(),
              result,
            ),
          }
        : result;
    },
  );

  define(
    "code_run_status",
    {
      description:
        "取一次 code_run 的后续输出和退出码（那次没在等待时间内跑完时用）",
      schema: z.object({
        runId: z.string().max(32),
        wait: z
          .number()
          .min(0)
          .max(MAX_WAIT_SEC)
          .optional()
          .describe("还没跑完时最多再等几秒，默认 0"),
        boardId: boardIdText
          .optional()
          .describe(
            "白板 id。code_run 时给过 boardId 的不用再给，跑完会自动更新白板上的结果卡片",
          ),
      }),
    },
    async (args, ctx) => {
      const result = await runStatus(args);
      if (!result.finished) {
        return result;
      }
      // code_run 没跑完时记过挂在哪块板；这次跑完了，更新那张卡片（只认同一个账号记的）
      const found = await runBoardOf(kv, args.runId);
      const linked =
        found && (found.account ?? null) === accountOf(ctx) ? found : null;
      const boardId = args.boardId ?? linked?.boardId;
      if (!boardId) {
        return result;
      }
      const board = await runToBoard(
        ctx,
        boardId,
        linked?.command ?? "(code_run)",
        result,
      );
      if (linked && !("error" in board)) {
        await forgetRunBoard(kv, args.runId);
      }
      return { ...result, board };
    },
  );

  define(
    "editor_setup",
    {
      description:
        "准备云端机器：装 tmux，让 VS Code 的终端接到 code_run 用的会话上。只在第一次需要，其他 code_* 工具会自己确认",
      schema: z.object({}),
    },
    editorSetup,
  );

  define(
    "machine_status",
    {
      description:
        "云端机器的状态（started / stopped …）和今天的用量。只查看，不会开机",
      schema: z.object({}),
      annotations: { readOnlyHint: true },
    },
    machineStatus,
  );

  // ------------------------------------------------------------ 字体（第 7 项）

  define(
    "font_list",
    {
      description:
        "已上线的自定义字体：名字、编号（Excalidraw 的 fontFamily，第一次发布时分配，之后不变）、" +
        "各版本（大小、sha256、上线时间、下载地址），新的在前。发布前先查这里，以服务器为准",
      schema: z.object({}),
      annotations: { readOnlyHint: true },
    },
    async () => ({ fonts: describeFonts(await fontStore.list()) }),
  );

  define(
    "font_publish",
    {
      description:
        "发布字体的一个版本。这个版本已经上线就直接返回 already_published，什么也不做；" +
        '否则返回一个 10 分钟内有效、只能用一次的上传地址，用 curl -fsS -X PUT --data-binary @文件 "地址" 上传' +
        "（≤ 1 MB，woff2 / woff / otf / ttf，大小和 sha256 要和这里填的一致）。" +
        "上线后，白板条目的 style.font 写这个字体名就会用它显示",
      schema: z.object({
        family: z
          .string()
          .regex(
            FONT_NAME,
            "字母开头，只用字母、数字、空格、_、-，最多 32 个字符",
          )
          .describe("字体名，例如 Sprout"),
        version: z
          .string()
          .regex(FONT_VERSION, "点分的数字，例如 0.1、0.2、1.0.3")
          .describe("版本号，例如 0.1、0.2，要比已上线的最新版本大"),
        size: z
          .number()
          .int()
          .min(12)
          .max(MAX_FONT_BYTES)
          .describe("文件字节数"),
        sha256: z
          .string()
          .regex(/^[0-9a-fA-F]{64}$/, "64 位十六进制")
          .describe("文件的 sha256（shasum -a 256 文件）"),
        glyphs: z
          .string()
          .max(200)
          .optional()
          .describe("这一版有哪些字，例如 A-Z a-z 0-9 space . , ! ? -"),
        note: z
          .string()
          .max(500)
          .optional()
          .describe("这一版改了什么，一两句话"),
      }),
    },
    async (args, ctx) => {
      const origin = originOf(ctx);
      if (!origin) {
        throw new Error(
          "服务器不知道自己的地址，没法给上传地址（PUBLIC_ORIGIN）",
        );
      }
      return publishFont(fontStore, args, origin);
    },
  );

  // ------------------------------------------------------------ 记录

  define(
    "runs_recent",
    {
      description:
        "最近的工具调用记录（时间、工具、客户端、ok/error/blocked、耗时、原因），以及按工具、客户端、结果统计好的次数",
      schema: z.object({
        since: z
          .string()
          .datetime({ offset: true })
          .optional()
          .describe("开始时间（ISO，含）"),
        until: z
          .string()
          .datetime({ offset: true })
          .optional()
          .describe("结束时间（ISO，不含）"),
        limit: z
          .number()
          .int()
          .min(1)
          .max(5000)
          .optional()
          .describe("最多看最近多少条，默认 500"),
        show: z
          .number()
          .int()
          .min(0)
          .max(200)
          .optional()
          .describe("返回多少条明细，默认 50"),
      }),
      annotations: { readOnlyHint: true },
    },
    async (args, ctx) => {
      const norm = (s?: string) => (s ? new Date(s).toISOString() : undefined);
      // 主人看得到所有人的记录，别人只看得到自己的（board-scope.ts）
      const runs = await storeOf(ctx).recentRuns({
        since: norm(args.since),
        until: norm(args.until),
        limit: args.limit,
      });
      return { ...countRuns(runs), records: runs.slice(0, args.show ?? 50) };
    },
  );
};
