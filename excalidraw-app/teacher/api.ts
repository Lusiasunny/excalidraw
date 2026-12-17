/**
 * 讲题页和 /api/lesson 说话：邀请口令、普通请求、备课的 SSE 流、事件上报。
 *
 * 邀请链接 /teacher?i=<口令>：第一次打开时存进 localStorage，再把它从地址栏去掉（截图、转发时不带出去）。
 */
import type {
  AskAnswer,
  Glyphs,
  LessonDoc,
  LessonFigure,
  LessonSummary,
  PlanStreamEvent,
  Recognized,
} from "../../board-core/lesson/doc";
import type { LessonEvent } from "../../board-core/lesson/events";

const INVITE_KEY = "teacher:invite";
const ENDPOINT = "/api/lesson";

export const takeInvite = (): string | null => {
  try {
    const url = new URL(window.location.href);
    const i = url.searchParams.get("i");
    if (i) {
      localStorage.setItem(INVITE_KEY, i);
      url.searchParams.delete("i");
      window.history.replaceState(
        window.history.state,
        "",
        url.pathname + (url.search ? url.search : "") + url.hash,
      );
    }
    return localStorage.getItem(INVITE_KEY);
  } catch {
    return null;
  }
};

export const forgetInvite = () => {
  try {
    localStorage.removeItem(INVITE_KEY);
  } catch {
    // 隐私模式
  }
};

const invite = () => {
  try {
    return localStorage.getItem(INVITE_KEY) ?? "";
  } catch {
    return "";
  }
};

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message);
  }
}

const isAbort = (e: unknown) =>
  e instanceof DOMException && e.name === "AbortError";

const send = async (body: object, signal?: AbortSignal): Promise<Response> => {
  try {
    return await fetch(ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...body, invite: invite() }),
      signal,
    });
  } catch (e) {
    if (isAbort(e)) {
      throw e;
    }
    throw new ApiError(0, "network", "连不上服务器，检查一下网络再试");
  }
};

const fail = async (res: Response) => {
  const j = (await res.json().catch(() => ({}))) as {
    error?: string;
    message?: string;
  };
  return new ApiError(
    res.status,
    j.error ?? "error",
    j.message ?? "出错了，再试一次",
  );
};

const post = async <T>(body: object, signal?: AbortSignal): Promise<T> => {
  const res = await send(body, signal);
  if (!res.ok) {
    throw await fail(res);
  }
  return (await res.json()) as T;
};

export type Report = { text: string; facts: Record<string, unknown> } & Record<
  string,
  unknown
>;

export interface AskReply {
  answer: AskAnswer;
  /** 服务端最后认定的是哪一步（0 = 读题） */
  step: number;
  how: string;
  /** 记进提问记录的 id（懂了 / 还没懂用） */
  id: string | null;
  /** 回答里有这道题小包里没有的字：再加载这个小包 */
  fontMore: string | null;
  model: string | null;
  ms: number;
}

export interface JudgeReply {
  /** null = 判不了（看不清、模型不在） */
  ok: boolean | null;
  how: string;
  pitfall?: { name: string; wrong: string; rule: string } | null;
  /** 写在板上的：认出来的字 */
  text?: string;
}

export interface AskRecord {
  id: string;
  t: number;
  kind: "you" | "teacher";
  lesson: string;
  step: number;
  q: string;
  a: string;
  said?: string;
  ok?: boolean | null;
  tries?: number;
  ms?: number;
  hint?: boolean;
  via?: "after" | "circle" | "interrupt";
  circled?: string;
  understood?: boolean;
}

export type Prefs = Record<string, string | number | boolean | string[]>;

export const api = {
  /** alt：「换个老师」，先用备用模型 */
  recognize: (image: string, signal?: AbortSignal, alt?: boolean) =>
    post<{ problem: Recognized; model: string; ms: number; font: string }>(
      { op: "recognize", image, ...(alt ? { alt } : {}) },
      signal,
    ),
  list: () =>
    post<{ student: string; lessons: LessonSummary[]; font?: string }>({
      op: "list",
    }),
  get: (id: string) =>
    post<{ lesson: LessonDoc; font: string; glyphs?: Glyphs }>({
      op: "get",
      id,
    }),
  ask: (
    o: {
      lesson: string;
      step: number;
      question: string;
      guess?: number;
      guessHow?: "circle" | "mention" | "words";
      circled?: string;
      finished?: boolean;
      again?: string;
      /** 加图问：一起发的一张图（data URL） */
      image?: string;
    },
    signal?: AbortSignal,
  ) => post<AskReply>({ op: "ask", ...o }, signal),
  judge: (
    o: {
      lesson: string;
      step: number;
      q: string;
      input?: string;
      image?: string;
    },
    signal?: AbortSignal,
  ) => post<JudgeReply>({ op: "judge", ...o }, signal),
  asks: (
    o: {
      add?: Omit<
        AskRecord,
        "id" | "t" | "kind" | "understood" | "via" | "circled"
      > & {
        kind: "teacher";
      };
      mark?: { id: string; understood: boolean };
    } = {},
  ) => post<{ asks: AskRecord[]; font?: string }>({ op: "asks", ...o }),
  prefs: (set?: Prefs) => post<{ prefs: Prefs }>({ op: "prefs", set }),
  wipe: () => post<{ wiped: boolean }>({ op: "wipe", confirm: "删除全部" }),
  report: () => post<{ date: string; report: Report | null }>({ op: "report" }),
  /** 同类题：同一个方法、换数，程序验算过 */
  similar: (lesson: string) =>
    post<{
      problem: Recognized;
      answer: string;
      alts: string[];
      method: string;
      say: string;
      figure: LessonFigure | null;
    }>({ op: "similar", lesson }),
  /** 删掉一道题（题、提问记录） */
  del: (id: string) => post<{ deleted: boolean }>({ op: "delete", id }),
  /** 今天还能讲几道 */
  quota: () => post<{ left: number; limit: number }>({ op: "quota" }),
  events: (events: LessonEvent[]) =>
    post<{ saved: number }>({ op: "events", events }),
};

/**
 * 备课：读 SSE，每来一个事件调一次 onEvent。正常结束时最后一个事件是 done 或 error；
 * 流断了却没有这两个，按网络错误处理。
 */
export const planLesson = async (
  problem: Recognized,
  onEvent: (e: PlanStreamEvent) => void,
  signal: AbortSignal,
  alt?: boolean,
): Promise<void> => {
  const res = await send(
    { op: "plan", problem, ...(alt ? { alt } : {}) },
    signal,
  );
  if (!res.ok || !res.body) {
    throw await fail(res);
  }
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  let finished = false;
  const handle = (block: string) => {
    const data = block
      .split("\n")
      .filter((l) => l.startsWith("data:"))
      .map((l) => l.slice(5).trimStart())
      .join("\n");
    if (!data) {
      return;
    }
    try {
      const e = JSON.parse(data) as PlanStreamEvent;
      if (e.type === "done" || e.type === "error") {
        finished = true;
      }
      onEvent(e);
    } catch {
      // 半截的块等下一段
    }
  };
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) {
        break;
      }
      buf += dec.decode(value, { stream: true });
      let i: number;
      while ((i = buf.indexOf("\n\n")) >= 0) {
        handle(buf.slice(0, i));
        buf = buf.slice(i + 2);
      }
    }
    if (buf.trim()) {
      handle(buf);
    }
  } catch (e) {
    if (isAbort(e)) {
      throw e;
    }
    throw new ApiError(0, "network", "连接断了，再试一次");
  }
  if (!finished) {
    throw new ApiError(0, "network", "连接断了，再试一次");
  }
};

/** 事件攒一批再发；页面关掉时用 sendBeacon 发最后一批 */
export class EventLog {
  private queue: LessonEvent[] = [];
  private timer: number | null = null;

  add(e: Omit<LessonEvent, "t">) {
    const data = e.data
      ? Object.fromEntries(
          Object.entries(e.data).map(([k, v]) => [
            k,
            typeof v === "string" ? v.slice(0, 300) : v,
          ]),
        )
      : undefined;
    this.queue.push({ ...e, data, t: Date.now() });
    if (this.queue.length > 300) {
      this.queue.splice(0, this.queue.length - 300);
    }
    if (this.timer === null) {
      this.timer = window.setTimeout(() => {
        this.timer = null;
        void this.flush();
      }, 15_000);
    }
  }

  async flush() {
    while (this.queue.length) {
      const batch = this.queue.splice(0, 100);
      try {
        await api.events(batch);
      } catch {
        // 发不出去就放回去，下次再发
        this.queue.unshift(...batch);
        return;
      }
    }
  }

  beacon() {
    if (!this.queue.length || !navigator.sendBeacon) {
      return;
    }
    const batch = this.queue.splice(0, 100);
    const blob = new Blob(
      [JSON.stringify({ op: "events", invite: invite(), events: batch })],
      {
        type: "application/json",
      },
    );
    navigator.sendBeacon(ENDPOINT, blob);
  }
}
