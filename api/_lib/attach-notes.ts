/**
 * 写入时给没写 near 的便签补上 near（第 5 项结论落地，12-21 用户同意「按推荐的来」）。
 *
 * 为什么：便签写了 near，桌面排版（layoutBoard）和手机重排（方案 R）都会把它放在被解释的条目旁边；
 * 没写就都堆到图的最后。白板助手的说明书只是建议写 near，模型会漏。12-21 加难重测（phone-lab/README.md
 * 第 10 节）：便签不写 near 时，只有问 Jev 的 J1 挂得对（便签挂错 J1 7/32、R 21/32）。
 * 所以把 J1 的「附着」那一问搬到写入这一步：一次写入只问一次，结果作为 near 存进白板，
 * 之后桌面、手机打开都不用再问，每次一样。
 *
 * - 只问这次写入里没写 near 的便签，问法和 J1 一样（整板条目 + 箭头当 state，附着对象只在同一节里选），
 *   合并规则也一样（J1-judge 的 judge：把握 ≥ 0.6、不跨节、箭头两端的条目不挪、附着链追到底）。
 *   只问附着，不问角色和重要性（便签的角色按规则就是「补充」）。
 * - 没配 Jev、请求失败或超时：照原样写入，不挡写白板。
 * - Jev 的钥匙只在服务端（JEV_API_KEY / JEV_BASE_URL），不打印、不进日志。
 */
import { jevClient } from "../../board-core/phone/ai.js";
import { buildGraph } from "../../board-core/phone/schemes/J1-graph.js";
import {
  BATCH,
  judge,
  questionsFor,
  stateOf,
} from "../../board-core/phone/schemes/J1-judge.js";

import type { JevAsk } from "../../board-core/phone/types.js";
import type { JevRaw } from "../../board-core/phone/schemes/J1-judge.js";
import type { ItemInput, PlacedItem } from "../../board-core/types.js";

/** 写白板时最多为它等这么久（实测一次 0.3–0.9 秒） */
export const NEAR_TIMEOUT_MS = 6000;

/** 从环境变量建 Jev 客户端；钥匙和地址都要有，缺一个就不问（不会把钥匙发给别家） */
export const jevFromEnv = (env = process.env): JevAsk | null => {
  const key = env.JEV_API_KEY?.trim();
  const base = env.JEV_BASE_URL?.trim();
  if (!key || !base) {
    return null;
  }
  return jevClient({
    key,
    base,
    model: env.JEV_MODEL?.trim() || "jev-latest",
    timeoutMs: NEAR_TIMEOUT_MS,
  });
};

export interface NearGuess {
  /** 便签 id → 它解释的条目 id（只有 Jev 有把握的） */
  near: Record<string, string>;
  /** 问了哪些便签 */
  asked: string[];
  ms?: number;
  /** 请求失败的原因（不含钥匙） */
  error?: string;
}

/** 这次写入里要问的便签：类型是 note、自己没写 near、合并以后也没有 near */
export const notesWithoutNear = (input: ItemInput[], placed: PlacedItem[]) => {
  const byId = new Map(placed.map((i) => [i.id, i]));
  return input
    .filter((i) => i.type === "note" && !i.near)
    .map((i) => i.id)
    .filter((id) => byId.has(id) && !byId.get(id)!.near);
};

/**
 * placed：写入以后的整块白板（排好版的）；ids：要问的便签。
 * 一批最多 BATCH 个便签（每批都带整板 state），几批并发；任何一批失败就全部不补，照原样写。
 */
export const guessNear = async (
  placed: PlacedItem[],
  ids: string[],
  jev: JevAsk | null,
): Promise<NearGuess> => {
  if (!ids.length || !jev) {
    return { near: {}, asked: [] };
  }
  const g = buildGraph(placed);
  const state = stateOf(g);
  const batches: string[][] = [];
  for (let k = 0; k < ids.length; k += BATCH) {
    batches.push(ids.slice(k, k + BATCH));
  }
  const raw = new Map<string, JevRaw>();
  const t0 = Date.now();
  try {
    await Promise.all(
      batches.map(async (batch) => {
        const questions = Object.fromEntries(
          Object.entries(questionsFor(g, batch)).filter(([k]) =>
            k.startsWith("attach_"),
          ),
        );
        const { answers } = await jev(state, questions);
        for (const id of batch) {
          raw.set(id, { attach: answers[`attach_${id}`] });
        }
      }),
    );
  } catch (e) {
    return {
      near: {},
      asked: ids,
      ms: Date.now() - t0,
      error: (e instanceof Error ? e.message : String(e)).slice(0, 200),
    };
  }
  const { judgments } = judge(placed, raw);
  const near: Record<string, string> = {};
  for (const id of ids) {
    const j = judgments.get(id);
    if (j?.attachFrom === "jev" && j.attach) {
      near[id] = j.attach;
    }
  }
  return { near, asked: ids, ms: Date.now() - t0 };
};

/** 把猜到的 near 填进这次写入的条目；目标已经不在了（写入前被删）就不填 */
export const withNear = (
  input: ItemInput[],
  near: Record<string, string>,
  existing: Iterable<string>,
): ItemInput[] => {
  const ids = new Set([...existing, ...input.map((i) => i.id)]);
  return input.map((it) => {
    const target = near[it.id];
    return target && it.type === "note" && !it.near && ids.has(target)
      ? { ...it, near: target }
      : it;
  });
};
