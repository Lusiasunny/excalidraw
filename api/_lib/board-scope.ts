/**
 * 第 8 条：每个账号只看得到、改得了自己的白板。
 *
 * 做法：同一个白板名，不同账号存在不同的键下（各管各的，不会「名字被别人占了」）。
 * - 白板主人（环境变量 BOARD_OWNER）用原来的键 board:{名字}：以前所有的白板都归主人，不用搬数据；
 * - 别的账号存在 board:{账号}.{名字}（白板名里不能有「.」，所以不会和主人的撞）。
 * 浏览器、对话框、MCP 都只给白板名，服务器按登录的账号换成存储用的名字；返回时再换回来。
 *
 * 没配 BOARD_OWNER（本地测试）或没有账号时，一律当主人处理（和以前一样）。
 * 调用记录也记上账号：主人看得到所有人的记录（日报要用），别人只看得到自己的。
 */
import type { BoardState } from "../../board-core/types.js";
import type { RunRecord, Store } from "./store.js";

export const ownerAccount = (
  env: Record<string, string | undefined> = process.env,
) => env.BOARD_OWNER || null;

const isOwner = (account: string | null | undefined, owner: string | null) =>
  !account || !owner || account === owner;

/** 白板名 → 存储用的名字 */
export const storageBoardId = (
  account: string | null | undefined,
  id: string,
  owner = ownerAccount(),
) => (isOwner(account, owner) ? id : `${account}.${id}`);

/** 按账号换名字的 Store：工具和接口照常用白板名 */
export const scopedStore = (
  store: Store,
  account: string | null | undefined,
  owner = ownerAccount(),
): Store => {
  if (isOwner(account, owner)) {
    return account
      ? { ...store, recordRun: (r) => store.recordRun({ ...r, account }) }
      : store;
  }
  const sid = (id: string) => `${account}.${id}`;
  const back = (b: BoardState, id: string): BoardState => ({ ...b, id });
  return {
    readVersion: (id) => store.readVersion(sid(id)),
    readBoard: async (id) => back(await store.readBoard(sid(id)), id),
    updateBoard: async (id, change) =>
      back(
        await store.updateBoard(sid(id), (b) => ({
          ...change(back(b, id)),
          id: sid(id),
        })),
        id,
      ),
    recordRun: (r: RunRecord) => store.recordRun({ ...r, account: account! }),
    recentRuns: async (q) =>
      (await store.recentRuns(q)).filter((r) => r.account === account),
  };
};
