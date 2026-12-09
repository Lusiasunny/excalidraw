/**
 * /api/font 的两个处理函数（下载、上传），存储由调用方传入，测试用内存存储。
 */
import {
  CONTENT_TYPES,
  FONT_NAME,
  FONT_VERSION,
  FontError,
  MAX_FONT_BYTES,
  acceptUpload,
} from "./fonts.js";

import type { FontStore } from "./fonts.js";

export const NO_STORE = { "Cache-Control": "no-store" };

export const fail = (status: number, error: string, message: string) =>
  Response.json({ error, message }, { status, headers: NO_STORE });

export const serveFont = async (request: Request, store: FontStore) => {
  const url = new URL(request.url);
  const family = url.searchParams.get("family") ?? "";
  const version = url.searchParams.get("v") ?? "";
  if (!FONT_NAME.test(family) || !FONT_VERSION.test(version)) {
    return fail(400, "bad_request", "要给 family 和 v（版本号，例如 0.2）");
  }
  const found = await store.read(family, version);
  if (!found) {
    return fail(404, "not_found", "没有这个字体版本");
  }
  return new Response(found.bytes.slice().buffer, {
    headers: {
      "Content-Type": CONTENT_TYPES[found.meta.format],
      "Cache-Control": "public, max-age=31536000, immutable",
      "Access-Control-Allow-Origin": "*",
      ETag: `"${found.meta.sha256}"`,
    },
  });
};

export const uploadFont = async (request: Request, store: FontStore) => {
  const token = new URL(request.url).searchParams.get("upload") ?? "";
  if (!/^[A-Za-z0-9_-]{20,64}$/.test(token)) {
    return fail(400, "bad_token", "缺少上传令牌（?upload=…）");
  }
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > MAX_FONT_BYTES) {
    return fail(413, "too_large", "字体文件不能超过 1 MB");
  }
  const bytes = new Uint8Array(await request.arrayBuffer());
  try {
    const meta = await acceptUpload(store, token, bytes);
    return Response.json({ ok: true, ...meta }, { headers: NO_STORE });
  } catch (error) {
    if (error instanceof FontError) {
      return fail(error.status, error.code, error.message);
    }
    throw error;
  }
};
