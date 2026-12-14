/**
 * 邀请链接：/teacher?i=<学生id>.<签名>。签名 = HMAC-SHA256(密钥, "teacher-invite:v1:" + 学生id) 的前 22 个字符。
 *
 * - 不用注册，不存邀请表：服务端用同一把密钥算一遍签名就能认出是谁；
 * - 密钥用 TEACHER_INVITE_SECRET，没配就用第 1 课的访问口令 VSCODE_ACCESS_KEY（不新增环境变量也能用）；
 * - 吊销某个人：把学生 id 加到 Redis 的 teacher:revoked 集合里。
 */
import { createHmac } from "node:crypto";

import { sameSecret } from "../sandbox.js";

export const STUDENT_ID = /^[a-z0-9][a-z0-9_-]{1,31}$/;

export const inviteSecret = (env = process.env) =>
  env.TEACHER_INVITE_SECRET || env.VSCODE_ACCESS_KEY || "";

export const signInvite = (student: string, secret: string) =>
  `${student}.${createHmac("sha256", secret)
    .update(`teacher-invite:v1:${student}`)
    .digest("base64url")
    .slice(0, 22)}`;

/** 认出学生 id；不对返回 null */
export const checkInvite = (
  token: string | undefined,
  secret = inviteSecret(),
): string | null => {
  if (!token || !secret) {
    return null;
  }
  const i = token.lastIndexOf(".");
  const student = token.slice(0, i);
  if (i <= 0 || !STUDENT_ID.test(student)) {
    return null;
  }
  return sameSecret(token, signInvite(student, secret)) ? student : null;
};
