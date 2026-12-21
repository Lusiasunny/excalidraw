/**
 * 共享存储。Vercel 的函数实例之间不共享内存，所以白板、调用记录都放 Upstash Redis。
 *
 * 白板：
 *   board:{id}    整块白板的 JSON（条目 + 排好的位置 + 模式 + 版本号）
 *   board:{id}:v  版本号。浏览器轮询只读它（1 条命令），没变就回 204
 * 每次写入都要把整块白板重新排版，所以按整块存；写入用 Lua 做「比较版本再写」：
 * 两个 agent 同时写，后到的那个发现版本变了就重读重排，不会互相覆盖。
 *
 * 调用记录：runs 列表，LPUSH + LTRIM 保留最近 5000 条，同步写（不会因为函数提前结束而丢）。
 *
 * memoryStore 只给本地测试用（同一套工具和 hooks，不连 Upstash）。
 */
import { Redis } from "@upstash/redis";

import type { BoardState } from "../../board-core/types.js";

export interface RunRecord {
  at: string;
  tool: string;
  client: string;
  /** 第 8 条：哪个账号调的（以前的记录没有） */
  account?: string;
  outcome: "ok" | "error" | "blocked";
  ms: number;
  reason?: string;
  args?: string;
}

export interface RunQuery {
  /** ISO 时间，含 */
  since?: string;
  /** ISO 时间，不含 */
  until?: string;
  limit?: number;
}

export interface Store {
  readVersion(id: string): Promise<number>;
  readBoard(id: string): Promise<BoardState>;
  /**
   * 读出白板 → 交给 change 算出新白板 → 比较版本后写回。版本被别人改过就重来（change 会再跑一次，
   * 所以 change 里不要有副作用）。change 抛错时什么也不写。
   */
  updateBoard(
    id: string,
    change: (board: BoardState) => BoardState,
  ): Promise<BoardState>;
  recordRun(r: RunRecord): Promise<void>;
  /** 新的在前 */
  recentRuns(q: RunQuery): Promise<RunRecord[]>;
}

export class ConflictError extends Error {}

export const RUNS_KEEP = 5000;
const CAS_ATTEMPTS = 4;

export const emptyBoard = (id: string): BoardState => ({
  id,
  version: 0,
  mode: "document",
  nextSeq: 0,
  items: [],
});

const inRange = (q: RunQuery) => (r: RunRecord) =>
  (!q.since || r.at >= q.since) && (!q.until || r.at < q.until);

const runLimit = (q: RunQuery) =>
  Math.max(1, Math.min(q.limit ?? 500, RUNS_KEEP));

// ---------------------------------------------------------------- Upstash

let client: Redis | null = null;

const redis = () => {
  if (client) {
    return client;
  }
  const url = process.env.KV_REST_API_URL ?? process.env.UPSTASH_REDIS_REST_URL;
  const token =
    process.env.KV_REST_API_TOKEN ?? process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) {
    throw new Error(
      "服务器没有配置 Upstash（KV_REST_API_URL / KV_REST_API_TOKEN）",
    );
  }
  client = new Redis({ url, token, automaticDeserialization: false });
  return client;
};

const boardKey = (id: string) => `board:${id}`;
const versionKey = (id: string) => `board:${id}:v`;
const RUNS_KEY = "runs";

// KEYS[1]=board  KEYS[2]=version  ARGV[1]=期望的旧版本  ARGV[2]=新 JSON
const CAS_WRITE = `
local v = tonumber(redis.call('GET', KEYS[2]) or '0')
if v ~= tonumber(ARGV[1]) then return -1 end
redis.call('SET', KEYS[1], ARGV[2])
redis.call('SET', KEYS[2], v + 1)
return v + 1
`;

const parseBoard = (id: string, raw: string | null): BoardState =>
  raw
    ? { ...emptyBoard(id), ...(JSON.parse(raw) as BoardState), id }
    : emptyBoard(id);

export const redisStore: Store = {
  async readVersion(id) {
    const v = await redis().get<string>(versionKey(id));
    return v ? Number(v) : 0;
  },

  async readBoard(id) {
    return parseBoard(id, await redis().get<string>(boardKey(id)));
  },

  async updateBoard(id, change) {
    for (let attempt = 0; attempt < CAS_ATTEMPTS; attempt++) {
      const current = await redisStore.readBoard(id);
      const version = current.version + 1;
      const next = { ...change(current), id, version };
      const result = await redis().eval<[string, string], number>(
        CAS_WRITE,
        [boardKey(id), versionKey(id)],
        [String(current.version), JSON.stringify(next)],
      );
      if (Number(result) === version) {
        return next;
      }
    }
    throw new ConflictError("白板正被频繁修改，请稍后重试");
  },

  async recordRun(r) {
    const p = redis().pipeline();
    p.lpush(RUNS_KEY, JSON.stringify(r));
    p.ltrim(RUNS_KEY, 0, RUNS_KEEP - 1);
    await p.exec();
  },

  async recentRuns(q) {
    const raw = await redis().lrange<string>(RUNS_KEY, 0, runLimit(q) - 1);
    return raw
      .map((s) => {
        try {
          return JSON.parse(s) as RunRecord;
        } catch {
          return null;
        }
      })
      .filter((r): r is RunRecord => !!r)
      .filter(inRange(q));
  },
};

// ---------------------------------------------------------------- 云端机器最近一次被用的时间

/**
 * machine:lastUse = 最近一次有人用云端机器的时间（毫秒）。三处会更新：
 * 在机器上跑命令（exec，包括对话框和 MCP 的 code_* 工具、打开 VS Code）、
 * 页面上 VS Code 里有操作（浏览器每 30 秒最多报一次）。
 * 页面上 VS Code 3 分钟没用、要关机时，后端先看它：别处 3 分钟内用过就不关。
 */
const MACHINE_USE_KEY = "machine:lastUse";
// 只往后挪：晚到的旧报告（idleMs 大）不会把别人刚报的时间改早
const MACHINE_USE_MAX = `
local cur = tonumber(redis.call('GET', KEYS[1]) or '0')
if tonumber(ARGV[1]) > cur then redis.call('SET', KEYS[1], ARGV[1], 'EX', 86400) end
return 1
`;

/** 记一次「机器在用」。idleMs：这次操作发生在多久以前。没配 Upstash（本地测试）或写失败都不影响调用方 */
export const markMachineUse = async (idleMs = 0) => {
  if (!(process.env.KV_REST_API_URL ?? process.env.UPSTASH_REDIS_REST_URL)) {
    return;
  }
  try {
    const at = Date.now() - Math.max(0, Math.min(idleMs, 10 * 60_000));
    await redis().eval(MACHINE_USE_MAX, [MACHINE_USE_KEY], [String(at)]);
  } catch (error) {
    console.error(
      "[store] markMachineUse failed:",
      error instanceof Error ? error.message.slice(0, 200) : "",
    );
  }
};

/** 最近一次用机器的时间（毫秒），没有记录是 0 */
export const machineLastUse = async () =>
  Number((await redis().get<string>(MACHINE_USE_KEY)) ?? 0) || 0;

// ---------------------------------------------------------------- 内存（测试用）

export const memoryStore = (): Store & { boards: Map<string, string> } => {
  const boards = new Map<string, string>();
  const runs: RunRecord[] = [];
  const store = {
    boards,
    async readVersion(id: string) {
      return (await store.readBoard(id)).version;
    },
    async readBoard(id: string) {
      return parseBoard(id, boards.get(id) ?? null);
    },
    async updateBoard(id: string, change: (board: BoardState) => BoardState) {
      const current = await store.readBoard(id);
      const next = { ...change(current), id, version: current.version + 1 };
      boards.set(id, JSON.stringify(next));
      return next;
    },
    async recordRun(r: RunRecord) {
      runs.unshift(r);
      runs.length = Math.min(runs.length, RUNS_KEEP);
    },
    async recentRuns(q: RunQuery) {
      return runs.slice(0, runLimit(q)).filter(inRange(q));
    },
  };
  return store;
};

// ---------------------------------------------------------------- 小块数据（图片、运行记录挂哪块板）

/**
 * 键值存储：程序画的图（boardimg:{白板}:{条目}）、没跑完的 code_run 挂在哪块白板上（runboard:{runId}）。
 * 见 run-board.ts。
 */
export interface Kv {
  get(key: string): Promise<string | null>;
  /** ttlSec 不给就一直留着 */
  set(key: string, value: string, ttlSec?: number): Promise<void>;
  del(key: string): Promise<void>;
}

export const redisKv: Kv = {
  async get(key) {
    return (await redis().get<string>(key)) ?? null;
  },
  async set(key, value, ttlSec) {
    if (ttlSec) {
      await redis().set(key, value, { ex: ttlSec });
    } else {
      await redis().set(key, value);
    }
  },
  async del(key) {
    await redis().del(key);
  },
};

export const memoryKv = (): Kv & { data: Map<string, string> } => {
  const data = new Map<string, string>();
  return {
    data,
    async get(key) {
      return data.get(key) ?? null;
    },
    async set(key, value) {
      data.set(key, value);
    },
    async del(key) {
      data.delete(key);
    },
  };
};
