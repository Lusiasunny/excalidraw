/**
 * 讲题 v2 记在本机的东西：设置的缓存（真的那份在服务端，换设备也在）、每道题讲到哪了（接着听用）、今天讲满了没有。
 */
import type { Prefs } from "./api";
import type { NoteType } from "../../board-core/teach/layout2";

export interface TPrefs {
  name: string;
  grade: string;
  subjects: string[];
  defMode: "teach" | "qa";
  /** 开口讲 */
  voice: boolean;
  rate: number;
  /** 讲到关键处停下来问我 */
  stopAsk: boolean;
  /** 默认收起的卡片 */
  hidden: NoteType[];
  deskMode: "inline" | "margin";
  welcomed: boolean;
}

export const DEFAULT_PREFS: TPrefs = {
  name: "同学",
  grade: "",
  subjects: ["数学"],
  defMode: "teach",
  voice: true,
  rate: 1,
  stopAsk: true,
  hidden: [],
  deskMode: "inline",
  welcomed: false,
};

const NOTE_TYPES: NoteType[] = ["tq", "key", "you"];

/** 服务端存的是松散的键值，这里按类型挑出能用的，其余用默认 */
export const readPrefs = (p: Prefs | null | undefined): TPrefs => {
  const o = p ?? {};
  const str = (k: string, d: string) =>
    typeof o[k] === "string" ? (o[k] as string) : d;
  const bool = (k: string, d: boolean) =>
    typeof o[k] === "boolean" ? (o[k] as boolean) : d;
  const list = (k: string) =>
    Array.isArray(o[k])
      ? (o[k] as unknown[]).filter((x): x is string => typeof x === "string")
      : null;
  const rate = typeof o.rate === "number" ? o.rate : 1;
  return {
    name: str("name", DEFAULT_PREFS.name).slice(0, 12) || "同学",
    grade: ["初一", "初二", "初三"].includes(str("grade", ""))
      ? str("grade", "")
      : "",
    subjects: list("subjects") ?? DEFAULT_PREFS.subjects,
    defMode: o.defMode === "qa" ? "qa" : "teach",
    voice: bool("voice", true),
    rate: [0.8, 1, 1.25].includes(rate) ? rate : 1,
    stopAsk: bool("stopAsk", true),
    hidden: (list("hidden") ?? []).filter((t): t is NoteType =>
      NOTE_TYPES.includes(t as NoteType),
    ),
    deskMode: o.deskMode === "margin" ? "margin" : "inline",
    welcomed: bool("welcomed", false),
  };
};

const get = <T>(k: string): T | null => {
  try {
    const s = localStorage.getItem(k);
    return s ? (JSON.parse(s) as T) : null;
  } catch {
    return null;
  }
};

const set = (k: string, v: unknown) => {
  try {
    if (v === null) {
      localStorage.removeItem(k);
    } else {
      localStorage.setItem(k, JSON.stringify(v));
    }
  } catch {
    // 隐私模式、存满了：不记也能用
  }
};

const PREFS_KEY = "teacher:prefs";

export const cachedPrefs = () => {
  const p = get<Prefs>(PREFS_KEY);
  return p ? readPrefs(p) : null;
};

export const cachePrefs = (p: TPrefs) => set(PREFS_KEY, p);

// ── 每道题讲到哪了 ──

export interface Progress {
  id: string;
  step: number;
  steps: number;
  finished: boolean;
  /** 最后一次讲的时间 */
  t: number;
  asks: number;
  tq: number;
  /** 讲到这一步用了多久（毫秒） */
  ms: number;
  /** 最后用的模式 */
  mode?: "teach" | "qa";
  /** 讲完后打开回看了几次 */
  reviews?: number;
}

const PROG_KEY = "teacher:prog";

export const allProgress = (): Record<string, Progress> =>
  get<Record<string, Progress>>(PROG_KEY) ?? {};

export const getProgress = (id: string): Progress | null =>
  allProgress()[id] ?? null;

export const saveProgress = (p: Progress) => {
  const all = allProgress();
  all[p.id] = p;
  // 只留最近 80 道
  const keep = Object.values(all)
    .sort((a, b) => b.t - a.t)
    .slice(0, 80);
  set(PROG_KEY, Object.fromEntries(keep.map((x) => [x.id, x])));
};

// ── 今天讲满了 ──

const today = () => new Date().toDateString();

export const markFull = () => set("teacher:full", today());

export const isFull = () => get<string>("teacher:full") === today();

export const wipeLocal = () => {
  for (const k of [PREFS_KEY, PROG_KEY, "teacher:full"]) {
    set(k, null);
  }
};
