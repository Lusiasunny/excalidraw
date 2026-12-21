/* eslint-disable no-console -- 命令行脚本，输出就是给人看的 */
/**
 * 白板账号管理（第 7 条：账号只能由白板主人建，不开放注册）。直接改正式站的 Upstash。
 *
 *   node --import ./scripts/phone-lab/ts-hook.mjs --env-file=<含 KV_REST_API_URL/TOKEN 的 env 文件> \
 *     scripts/accounts.ts <命令>
 *
 *   add <账号> --out <文件>      建账号，随机密码写进 <文件>（权限 600），不打印
 *   passwd <账号> --out <文件>   换一个随机密码（已登录的网页、插件不受影响；要踢下线就 disable）
 *   disable <账号> / enable <账号>  停用 / 恢复（停用后网页和插件马上都用不了）
 *   list                        列出所有账号（不含密码）
 *
 * 账号名：小写字母开头，小写字母、数字、_、-，2–32 个字符。
 * 密码只写进文件：把文件发给对方或自己打开看，别贴进聊天记录、别进 Git。
 */
import fs from "node:fs";

import { Redis } from "@upstash/redis";

import {
  ACCOUNT_NAME,
  getAccount,
  hashPassword,
  newPassword,
  putAccount,
} from "../api/_lib/accounts.js";
import { redisKv } from "../api/_lib/store.js";

const [cmd, name, ...rest] = process.argv.slice(2);
const outIndex = rest.indexOf("--out");
const out = outIndex >= 0 ? rest[outIndex + 1] : undefined;
const site = "https://lusiasunny.builder.openlabs.live";

const die = (message: string): never => {
  console.error(message);
  process.exit(1);
};

const writeSecret = (file: string, account: string, password: string) => {
  fs.writeFileSync(
    file,
    `白板账号（第 2 课作业）\n网址：${site}\n账号：${account}\n密码：${password}\n` +
      `插件（Claude Code / Codex）连白板时会弹出登录页，用同一个账号密码。\n`,
    { mode: 0o600 },
  );
  fs.chmodSync(file, 0o600);
};

const needName = () => {
  if (!name || !ACCOUNT_NAME.test(name)) {
    die("账号名不对：小写字母开头，小写字母、数字、_、-，2–32 个字符");
  }
  return name!;
};

if (cmd === "add" || cmd === "passwd") {
  const account = needName();
  if (!out) {
    die("要给 --out <文件>：密码只写进文件，不打印");
  }
  const existing = await getAccount(redisKv, account);
  if (cmd === "add" && existing) {
    die(`账号 ${account} 已经有了；要换密码用 passwd`);
  }
  if (cmd === "passwd" && !existing) {
    die(`没有账号 ${account}`);
  }
  const password = newPassword();
  await putAccount(redisKv, {
    name: account,
    hash: await hashPassword(password),
    created: existing?.created ?? new Date().toISOString(),
    ...(existing?.disabled ? { disabled: true } : {}),
  });
  writeSecret(out!, account, password);
  console.log(
    `${
      cmd === "add" ? "建好了" : "换好了"
    }：账号 ${account}，密码在 ${out}（权限 600）`,
  );
} else if (cmd === "disable" || cmd === "enable") {
  const account = needName();
  const existing = await getAccount(redisKv, account);
  if (!existing) {
    die(`没有账号 ${account}`);
  }
  await putAccount(redisKv, { ...existing!, disabled: cmd === "disable" });
  console.log(`${account} ${cmd === "disable" ? "已停用" : "已恢复"}`);
} else if (cmd === "list") {
  const redis = new Redis({
    url: process.env.KV_REST_API_URL ?? process.env.UPSTASH_REDIS_REST_URL!,
    token:
      process.env.KV_REST_API_TOKEN ?? process.env.UPSTASH_REDIS_REST_TOKEN!,
    automaticDeserialization: false,
  });
  let cursor = "0";
  const names: string[] = [];
  do {
    const [next, keys] = await redis.scan(cursor, {
      match: "account:*",
      count: 200,
    });
    cursor = String(next);
    names.push(...keys.map((k) => k.slice("account:".length)));
  } while (cursor !== "0");
  for (const n of names.sort()) {
    const a = await getAccount(redisKv, n);
    console.log(
      `${n}\t建于 ${a?.created ?? "?"}${a?.disabled ? "\t已停用" : ""}`,
    );
  }
  if (!names.length) {
    console.log("还没有账号");
  }
} else {
  die("用法见文件开头：add / passwd / disable / enable / list");
}
