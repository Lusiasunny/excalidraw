/**
 * 讲题的存储（Upstash，和白板同一个库，键都以 teacher: 开头，不碰白板的键）。
 *
 * | 键 | 内容 |
 * | teacher:lesson:<id> | 题目、图程序、讲解脚本、验算结果（90 天） |
 * | teacher:lessons:<学生> | 这个学生的题目摘要（id、时间、学科、题干开头），新的在前（最多 200） |
 * | teacher:events:<学生>:<日期> | 事件（打断、提问、作答、听完），保留 30 天 |
 * | teacher:report:<学生>:<日期> | 学习报告 |
 * | teacher:quota:<用途>:<学生>:<日期> | 当天次数：备课最多 30 道，识题 60 次，提问 200 次，看手写 100 次，判答 300 次 |
 * | teacher:asks:<学生> | v2 提问记录（你问、老师问你），新的在前（最多 500，180 天） |
 * | teacher:askmarks:<学生> | v2 提问记录的「懂了 / 还没懂」（记录 id → 1 / 0） |
 * | teacher:prefs:<学生> | v2 设置（称呼、年级、声音、排版……） |
 * | teacher:students:<日期> | 当天用过的学生（夜间报告用） |
 * | teacher:revoked | 吊销的学生 id |
 *
 * 日期按北京时间：学生在国内，夜间任务在北京时间 22:50 跑。照片不存。
 */
import { Redis } from "@upstash/redis";

import type { LessonSummary } from "../../../board-core/lesson/doc.js";

export type { LessonSummary } from "../../../board-core/lesson/doc.js";

/** 每个学生每天的次数上限：备课 30 道题（产品需求），识题可以重拍，提问按每道题十来次算 */
export const DAY_QUOTA = {
  plan: 30,
  recognize: 60,
  ask: 200,
  /** v2 看手写（问答模式、在板上作答），12-17 定的每人每天 100 次 */
  hand: 100,
  /** v2 判答：规则判不了才调模型，按一道题 3 个问、30 道题再留余量 */
  judge: 300,
} as const;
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
  /** 当天用了几次（不加） */
  usedQuota(student: string, kind: QuotaKind): Promise<number>;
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
  /** v2 提问记录 */
  addAsk(student: string, rec: AskRecord): Promise<void>;
  listAsks(student: string, limit: number): Promise<AskRecord[]>;
  markAsk(student: string, id: string, understood: boolean): Promise<void>;
  getPrefs(student: string): Promise<Record<string, unknown>>;
  setPrefs(student: string, prefs: Record<string, unknown>): Promise<void>;
  /** 删除这个学生的全部记录（题、事件、报告、提问、设置）；次数不删 */
  wipe(student: string): Promise<number>;
  /** v2 删掉一道题：题、列表里那一项、这道题的提问记录 */
  deleteLesson(student: string, id: string): Promise<boolean>;
}

/** 一条提问记录：你问（kind=you）或老师问你（kind=teacher） */
export interface AskRecord {
  id: string;
  t: number;
  kind: "you" | "teacher";
  lesson: string;
  /** 第几步（0 = 读题） */
  step: number;
  q: string;
  /** 老师的回答（你问）或标准答案（老师问你） */
  a: string;
  /** 老师问你：学生答的、对不对、试了几次 */
  said?: string;
  ok?: boolean | null;
  tries?: number;
  /** 老师问你：从出题到答对（或看答案）用了多久，毫秒；看没看提示 */
  ms?: number;
  hint?: boolean;
  /** 你问：怎么问的（讲后问 / 圈了这里 / 讲的时候打断问）和圈住的字 */
  via?: "after" | "circle" | "interrupt";
  circled?: string;
  /** 学生标的：懂了 / 还没懂（listAsks 时从 askmarks 合进来） */
  understood?: boolean;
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
  async usedQuota(student, kind) {
    const v = await redis().get(`teacher:quota:${kind}:${student}:${cnDate()}`);
    return Number(v ?? 0) || 0;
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
  async addAsk(student, rec) {
    const r = redis();
    const key = `teacher:asks:${student}`;
    await r.lpush(key, JSON.stringify(rec));
    await r.ltrim(key, 0, 499);
    await r.expire(key, 180 * DAY);
  },
  async listAsks(student, limit) {
    const r = redis();
    const [list, marks] = await Promise.all([
      r.lrange(`teacher:asks:${student}`, 0, limit - 1),
      r.hgetall(`teacher:askmarks:${student}`),
    ]);
    const m = (marks ?? {}) as Record<string, unknown>;
    return list
      .map(parse)
      .filter((x): x is AskRecord => !!x && typeof x === "object")
      .map((x) =>
        x.id in m ? { ...x, understood: String(m[x.id]) === "1" } : x,
      );
  },
  async markAsk(student, id, understood) {
    const key = `teacher:askmarks:${student}`;
    await redis().hset(key, { [id]: understood ? "1" : "0" });
    await redis().expire(key, 180 * DAY);
  },
  async getPrefs(student) {
    const v = parse(await redis().get(`teacher:prefs:${student}`));
    return v && typeof v === "object" ? (v as Record<string, unknown>) : {};
  },
  async setPrefs(student, prefs) {
    await redis().set(`teacher:prefs:${student}`, JSON.stringify(prefs), {
      ex: 365 * DAY,
    });
  },
  async wipe(student) {
    const r = redis();
    const lessons = (await r.lrange(`teacher:lessons:${student}`, 0, -1)).map(
      parse,
    ) as { id?: string }[];
    const keys = [
      ...lessons
        .map((l) => l?.id)
        .filter((id): id is string => typeof id === "string")
        .map((id) => `teacher:lesson:${id}`),
      `teacher:lessons:${student}`,
      `teacher:asks:${student}`,
      `teacher:askmarks:${student}`,
      `teacher:prefs:${student}`,
    ];
    for (let d = 0; d <= 91; d++) {
      const date = cnDate(Date.now() - d * DAY * 1000);
      keys.push(`teacher:report:${student}:${date}`);
      if (d <= 31) {
        keys.push(`teacher:events:${student}:${date}`);
        await r.srem(`teacher:students:${date}`, student);
      }
    }
    let n = 0;
    for (let i = 0; i < keys.length; i += 50) {
      n += await r.del(...keys.slice(i, i + 50));
    }
    return n;
  },
  async deleteLesson(student, id) {
    const r = redis();
    const key = `teacher:lessons:${student}`;
    const raw = await r.lrange(key, 0, -1);
    const hit = raw.find(
      (x) => (parse(x) as { id?: string } | null)?.id === id,
    );
    if (hit === undefined) {
      return false;
    }
    // Upstash 取出来的已经是对象：lrem 要原样的字符串
    await r.lrem(key, 0, typeof hit === "string" ? hit : JSON.stringify(hit));
    await r.del(`teacher:lesson:${id}`);
    const akey = `teacher:asks:${student}`;
    const asks = await r.lrange(akey, 0, -1);
    for (const a of asks) {
      if ((parse(a) as { lesson?: string } | null)?.lesson === id) {
        await r.lrem(akey, 0, typeof a === "string" ? a : JSON.stringify(a));
      }
    }
    return true;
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
    async usedQuota(s, kind) {
      return (data.get(`quota:${kind}:${s}:${cnDate()}`) as number) ?? 0;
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
    async addAsk(s, rec) {
      data.set(`asks:${s}`, [rec, ...list(`asks:${s}`)].slice(0, 500));
    },
    async listAsks(s, limit) {
      const marks =
        (data.get(`askmarks:${s}`) as Record<string, boolean>) ?? {};
      return (list(`asks:${s}`) as AskRecord[])
        .slice(0, limit)
        .map((x) => (x.id in marks ? { ...x, understood: marks[x.id] } : x));
    },
    async markAsk(s, id, understood) {
      data.set(`askmarks:${s}`, {
        ...((data.get(`askmarks:${s}`) as object) ?? {}),
        [id]: understood,
      });
    },
    async getPrefs(s) {
      return (data.get(`prefs:${s}`) as Record<string, unknown>) ?? {};
    },
    async setPrefs(s, p) {
      data.set(`prefs:${s}`, p);
    },
    async wipe(s) {
      let n = 0;
      for (const sum of list(`lessons:${s}`) as LessonSummary[]) {
        n += data.delete(`lesson:${sum.id}`) ? 1 : 0;
      }
      for (const k of [...data.keys()]) {
        if (
          k === `lessons:${s}` ||
          k === `asks:${s}` ||
          k === `askmarks:${s}` ||
          k === `prefs:${s}` ||
          k.startsWith(`events:${s}:`) ||
          k.startsWith(`report:${s}:`)
        ) {
          data.delete(k);
          n++;
        }
      }
      return n;
    },
    async deleteLesson(s, id) {
      const ls = list(`lessons:${s}`) as LessonSummary[];
      if (!ls.some((l) => l.id === id)) {
        return false;
      }
      data.set(
        `lessons:${s}`,
        ls.filter((l) => l.id !== id),
      );
      data.delete(`lesson:${id}`);
      data.set(
        `asks:${s}`,
        (list(`asks:${s}`) as AskRecord[]).filter((a) => a.lesson !== id),
      );
      return true;
    },
  };
};
