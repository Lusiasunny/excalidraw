/**
 * 讲题的存储（Upstash，和白板同一个库，键都以 teacher: 开头，不碰白板的键）。
 *
 * | 键 | 内容 |
 * | teacher:lesson:<id> | 题目、图程序、讲解脚本、验算结果（90 天） |
 * | teacher:lessons:<学生> | 这个学生的题目摘要（id、时间、学科、题干开头），新的在前（最多 200） |
 * | teacher:events:<学生>:<日期> | 事件（打断、提问、作答、听完），保留 30 天 |
 * | teacher:report:<学生>:<日期> | 学习报告 |
 * | teacher:quota:<用途>:<学生>:<日期> | 当天次数：备课最多 30 道，识题 60 次，提问 200 次 |
 * | teacher:students:<日期> | 当天用过的学生（夜间报告用） |
 * | teacher:revoked | 吊销的学生 id |
 *
 * 日期按北京时间：学生在国内，夜间任务在北京时间 22:50 跑。照片不存。
 */
import { Redis } from "@upstash/redis";

import type { LessonSummary } from "../../../board-core/lesson/doc.js";

export type { LessonSummary } from "../../../board-core/lesson/doc.js";

/** 每个学生每天的次数上限：备课 30 道题（产品需求），识题可以重拍，提问按每道题十来次算 */
export const DAY_QUOTA = { plan: 30, recognize: 60, ask: 200 } as const;
export type QuotaKind = keyof typeof DAY_QUOTA;
const DAY = 86_400;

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

/** 北京时间的日期 2026-12-14 */
export const cnDate = (t = Date.now()) =>
  new Date(t + 8 * 3600_000).toISOString().slice(0, 10);

export interface TeacherStore {
  isRevoked(student: string): Promise<boolean>;
  /** 当天第几次（超过 DAY_QUOTA[kind] 就拒绝） */
  bumpQuota(student: string, kind: QuotaKind): Promise<number>;
  saveLesson(
    student: string,
    summary: LessonSummary,
    doc: unknown,
  ): Promise<void>;
  getLesson(id: string): Promise<unknown | null>;
  listLessons(student: string, limit: number): Promise<LessonSummary[]>;
  addEvents(student: string, events: unknown[]): Promise<void>;
  getEvents(student: string, date: string): Promise<unknown[]>;
  studentsOn(date: string): Promise<string[]>;
  saveReport(student: string, date: string, report: unknown): Promise<void>;
  getReport(student: string, date: string): Promise<unknown | null>;
}

const parse = (s: unknown) => {
  if (typeof s !== "string") {
    return s ?? null;
  }
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
};

export const redisTeacherStore: TeacherStore = {
  async isRevoked(student) {
    return (await redis().sismember("teacher:revoked", student)) === 1;
  },
  async bumpQuota(student, kind) {
    const key = `teacher:quota:${kind}:${student}:${cnDate()}`;
    const n = await redis().incr(key);
    if (n === 1) {
      await redis().expire(key, 2 * DAY);
    }
    return n;
  },
  async saveLesson(student, summary, doc) {
    const r = redis();
    await r.set(`teacher:lesson:${summary.id}`, JSON.stringify(doc), {
      ex: 90 * DAY,
    });
    await r.lpush(`teacher:lessons:${student}`, JSON.stringify(summary));
    await r.ltrim(`teacher:lessons:${student}`, 0, 199);
  },
  async getLesson(id) {
    return parse(await redis().get(`teacher:lesson:${id}`));
  },
  async listLessons(student, limit) {
    return (await redis().lrange(`teacher:lessons:${student}`, 0, limit - 1))
      .map(parse)
      .filter((x): x is LessonSummary => !!x && typeof x === "object");
  },
  async addEvents(student, events) {
    if (!events.length) {
      return;
    }
    const date = cnDate();
    const r = redis();
    const key = `teacher:events:${student}:${date}`;
    await r.rpush(key, ...events.map((e) => JSON.stringify(e)));
    await r.expire(key, 30 * DAY);
    await r.sadd(`teacher:students:${date}`, student);
    await r.expire(`teacher:students:${date}`, 30 * DAY);
  },
  async getEvents(student, date) {
    return (
      await redis().lrange(`teacher:events:${student}:${date}`, 0, -1)
    ).map(parse);
  },
  async studentsOn(date) {
    return (await redis().smembers(`teacher:students:${date}`)).map(String);
  },
  async saveReport(student, date, report) {
    await redis().set(
      `teacher:report:${student}:${date}`,
      JSON.stringify(report),
      { ex: 90 * DAY },
    );
  },
  async getReport(student, date) {
    return parse(await redis().get(`teacher:report:${student}:${date}`));
  },
};

/** 单测和本机调试用 */
export const memoryTeacherStore = (): TeacherStore & {
  data: Map<string, unknown>;
} => {
  const data = new Map<string, unknown>();
  const list = (k: string) => (data.get(k) as unknown[]) ?? [];
  return {
    data,
    async isRevoked(s) {
      return list("revoked").includes(s);
    },
    async bumpQuota(s, kind) {
      const k = `quota:${kind}:${s}:${cnDate()}`;
      const n = ((data.get(k) as number) ?? 0) + 1;
      data.set(k, n);
      return n;
    },
    async saveLesson(s, summary, doc) {
      data.set(`lesson:${summary.id}`, doc);
      data.set(`lessons:${s}`, [summary, ...list(`lessons:${s}`)]);
    },
    async getLesson(id) {
      return data.get(`lesson:${id}`) ?? null;
    },
    async listLessons(s, limit) {
      return (list(`lessons:${s}`) as LessonSummary[]).slice(0, limit);
    },
    async addEvents(s, events) {
      const d = cnDate();
      data.set(`events:${s}:${d}`, [...list(`events:${s}:${d}`), ...events]);
      data.set(`students:${d}`, [
        ...new Set([...(list(`students:${d}`) as string[]), s]),
      ]);
    },
    async getEvents(s, d) {
      return list(`events:${s}:${d}`);
    },
    async studentsOn(d) {
      return list(`students:${d}`) as string[];
    },
    async saveReport(s, d, r) {
      data.set(`report:${s}:${d}`, r);
    },
    async getReport(s, d) {
      return data.get(`report:${s}:${d}`) ?? null;
    },
  };
};
