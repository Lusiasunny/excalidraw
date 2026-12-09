/**
 * 第 7 项：自定义字体的登记、上传和下载。
 *
 * 流程：发布 agent 调 font_publish → 服务器发一个 10 分钟内有效、只能用一次的上传地址 →
 * agent 用 curl -X PUT --data-binary @file 上传 → 服务器校验（令牌、大小 ≤ 1 MB、文件开头的格式标识、
 * 和登记时说的大小 / sha256 一致）后存下 → 浏览器从 /api/font?family=…&v=… 下载（带版本号，永久缓存）。
 *
 * 版本号是点分的数字（0.1、0.2、1.0.3），按数字逐段比大小（0.10 比 0.9 新）。
 *
 * Upstash 里的键：
 *   font:ids               hash 字体名 → 编号（第一次发布时分配，从 1001 起，之后永远不变）
 *   font:nextid            编号计数器
 *   font:versions:{字体名}  hash 版本号 → 元数据 JSON
 *   font:file:{字体名}:{版本} 文件内容（base64）。SET NX：同一个版本永远不会被覆盖
 *   font:upload:{令牌}       上传许可 JSON，EX 600；取出时 GETDEL（用一次就没了）
 *
 * 编号为什么从 1001 起：Excalidraw 自己把 1000 用作 Windows 表情字体的后备编号
 * （packages/common/src/constants.ts 的 FONT_FAMILY_FALLBACKS，font-metadata.ts 里 1000 标成本地字体），
 * 自定义字体用 1000 会继承那份元数据。
 */
import { createHash, randomBytes } from "node:crypto";

import { Redis } from "@upstash/redis";

import { BUILTIN_FONT_IDS } from "../../board-core/skeleton.js";

import { ToolError } from "./hooks.js";

import type { BoardFont, BoardState } from "../../board-core/types.js";

export const MAX_FONT_BYTES = 1024 * 1024;
export const UPLOAD_TTL_SEC = 600;
export const FIRST_FONT_ID = 1001;

/** 字体名：字母开头，字母数字、空格、_、-，最多 32 个字符 */
export const FONT_NAME = /^[A-Za-z][A-Za-z0-9 _-]{0,31}$/;

/** 版本号：1–4 段数字，用点隔开，例如 0.1、0.2、1.0.3 */
export const FONT_VERSION = /^\d{1,6}(\.\d{1,6}){0,3}$/;

/** 按数字逐段比较版本号：a 新返回正数，一样返回 0（1 和 1.0 算一样） */
export const compareVersions = (a: string, b: string) => {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) {
      return d;
    }
  }
  return 0;
};

export type FontFormat = "woff2" | "woff" | "otf" | "ttf";

export const CONTENT_TYPES: Record<FontFormat, string> = {
  woff2: "font/woff2",
  woff: "font/woff",
  otf: "font/otf",
  ttf: "font/ttf",
};

export interface FontVersion {
  version: string;
  size: number;
  sha256: string;
  format: FontFormat;
  /** 上线时间（ISO，服务器时间） */
  at: string;
  /** 这一版有哪些字，例如 "A-Z a-z 0-9"（发布时说的） */
  glyphs?: string;
  /** 这一版改了什么（发布时说的） */
  note?: string;
}

export interface FontEntry {
  family: string;
  id: number;
  versions: FontVersion[];
}

export interface UploadGrant {
  family: string;
  version: string;
  size: number;
  sha256: string;
  glyphs?: string;
  note?: string;
}

export interface FontStore {
  list(): Promise<FontEntry[]>;
  get(family: string): Promise<FontEntry | null>;
  /** 给字体分配编号：已经有就返回原来的 */
  reserveId(family: string): Promise<number>;
  putGrant(token: string, grant: UploadGrant): Promise<void>;
  /** 取出并删除（用一次就没了）；过期或没有返回 null */
  takeGrant(token: string): Promise<UploadGrant | null>;
  /** 存文件和元数据；这个版本已经存在就什么也不做，返回 false */
  save(family: string, meta: FontVersion, bytes: Uint8Array): Promise<boolean>;
  read(
    family: string,
    version: string,
  ): Promise<{ meta: FontVersion; bytes: Uint8Array } | null>;
}

/** 看文件开头认格式：wOF2 / wOFF / OTTO / TrueType（00 01 00 00 或 true） */
export const detectFormat = (bytes: Uint8Array): FontFormat | null => {
  if (bytes.length < 12) {
    return null;
  }
  const tag = String.fromCharCode(...bytes.slice(0, 4));
  if (tag === "wOF2") {
    return "woff2";
  }
  if (tag === "wOFF") {
    return "woff";
  }
  if (tag === "OTTO") {
    return "otf";
  }
  if (
    tag === "true" ||
    (bytes[0] === 0 && bytes[1] === 1 && bytes[2] === 0 && bytes[3] === 0)
  ) {
    return "ttf";
  }
  return null;
};

export const sha256Hex = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");

export const newUploadToken = () => randomBytes(24).toString("base64url");

/** 字体文件的地址（带版本号，内容永远不变，可以永久缓存） */
export const fontPath = (family: string, version: string) =>
  `/api/font?family=${encodeURIComponent(family)}&v=${encodeURIComponent(
    version,
  )}`;

const latestFirst = (vs: FontVersion[]) =>
  [...vs].sort((a, b) => compareVersions(b.version, a.version));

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

const IDS = "font:ids";
const NEXT_ID = "font:nextid";
const versionsKey = (family: string) => `font:versions:${family}`;
const fileKey = (family: string, v: string) => `font:file:${family}:${v}`;
const grantKey = (token: string) => `font:upload:${token}`;

// KEYS[1]=font:ids KEYS[2]=font:nextid ARGV[1]=字体名 ARGV[2]=第一个编号
const RESERVE_ID = `
local id = redis.call('HGET', KEYS[1], ARGV[1])
if id then return tonumber(id) end
local n = redis.call('INCR', KEYS[2]) + tonumber(ARGV[2]) - 1
redis.call('HSET', KEYS[1], ARGV[1], n)
return n
`;

/**
 * HGETALL 的结果转成对象。关了 automaticDeserialization 之后，@upstash/redis 原样返回
 * Redis 的回复：[字段, 值, 字段, 值, …] 数组，不是对象（直接 Object.values 会把字段名当值）。
 */
export const hashToRecord = (raw: unknown): Record<string, string> => {
  if (Array.isArray(raw)) {
    const out: Record<string, string> = {};
    for (let i = 0; i + 1 < raw.length; i += 2) {
      out[String(raw[i])] = String(raw[i + 1]);
    }
    return out;
  }
  return raw && typeof raw === "object"
    ? Object.fromEntries(
        Object.entries(raw as Record<string, unknown>).map(([k, v]) => [
          k,
          typeof v === "string" ? v : JSON.stringify(v),
        ]),
      )
    : {};
};

const parseVersions = (raw: Record<string, string>) =>
  latestFirst(
    Object.values(raw).flatMap((s) => {
      try {
        const v = JSON.parse(s);
        return v &&
          typeof v === "object" &&
          typeof v.version === "string" &&
          FONT_VERSION.test(v.version)
          ? [v as FontVersion]
          : [];
      } catch {
        return [];
      }
    }),
  );

export const redisFontStore: FontStore = {
  async list() {
    const ids = hashToRecord(await redis().hgetall(IDS));
    const entries = await Promise.all(
      Object.keys(ids).map((f) => redisFontStore.get(f)),
    );
    return entries.filter((e): e is FontEntry => !!e);
  },

  async get(family) {
    const [id, versions] = await Promise.all([
      redis().hget<string>(IDS, family),
      redis().hgetall(versionsKey(family)),
    ]);
    return id
      ? {
          family,
          id: Number(id),
          versions: parseVersions(hashToRecord(versions)),
        }
      : null;
  },

  async reserveId(family) {
    const id = await redis().eval<[string, string], number>(
      RESERVE_ID,
      [IDS, NEXT_ID],
      [family, String(FIRST_FONT_ID)],
    );
    return Number(id);
  },

  async putGrant(token, grant) {
    await redis().set(grantKey(token), JSON.stringify(grant), {
      ex: UPLOAD_TTL_SEC,
    });
  },

  async takeGrant(token) {
    const raw = await redis().getdel<string>(grantKey(token));
    return raw ? (JSON.parse(raw) as UploadGrant) : null;
  },

  async save(family, meta, bytes) {
    const ok = await redis().set(
      fileKey(family, meta.version),
      Buffer.from(bytes).toString("base64"),
      { nx: true },
    );
    if (ok !== "OK") {
      return false;
    }
    await redis().hset(versionsKey(family), {
      [String(meta.version)]: JSON.stringify(meta),
    });
    return true;
  },

  async read(family, version) {
    const [raw, meta] = await Promise.all([
      redis().get<string>(fileKey(family, version)),
      redis().hget<string>(versionsKey(family), String(version)),
    ]);
    if (!raw || !meta) {
      return null;
    }
    return {
      meta: JSON.parse(meta) as FontVersion,
      bytes: new Uint8Array(Buffer.from(raw, "base64")),
    };
  },
};

// ---------------------------------------------------------------- 内存（测试用）

export const memoryFontStore = (
  now: () => number = Date.now,
): FontStore & { grants: Map<string, unknown> } => {
  const ids = new Map<string, number>();
  let next = 0;
  const versions = new Map<string, Map<string, FontVersion>>();
  const files = new Map<string, Uint8Array>();
  const grants = new Map<string, { grant: UploadGrant; until: number }>();
  const store = {
    grants,
    async list() {
      const out: FontEntry[] = [];
      for (const f of ids.keys()) {
        out.push((await store.get(f))!);
      }
      return out;
    },
    async get(family: string) {
      const id = ids.get(family);
      return id === undefined
        ? null
        : {
            family,
            id,
            versions: latestFirst([...(versions.get(family)?.values() ?? [])]),
          };
    },
    async reserveId(family: string) {
      if (!ids.has(family)) {
        ids.set(family, FIRST_FONT_ID + next++);
      }
      return ids.get(family)!;
    },
    async putGrant(token: string, grant: UploadGrant) {
      grants.set(token, { grant, until: now() + UPLOAD_TTL_SEC * 1000 });
    },
    async takeGrant(token: string) {
      const g = grants.get(token);
      grants.delete(token);
      return g && g.until > now() ? g.grant : null;
    },
    async save(family: string, meta: FontVersion, bytes: Uint8Array) {
      const key = `${family}:${meta.version}`;
      if (files.has(key)) {
        return false;
      }
      files.set(key, bytes);
      const vs = versions.get(family) ?? new Map<string, FontVersion>();
      vs.set(meta.version, meta);
      versions.set(family, vs);
      return true;
    },
    async read(family: string, version: string) {
      const bytes = files.get(`${family}:${version}`);
      const meta = versions.get(family)?.get(version);
      return bytes && meta ? { meta, bytes } : null;
    },
  };
  return store;
};

// ---------------------------------------------------------------- 业务逻辑（工具和接口共用）

/** 板上用到的自定义字体（内置的 excalifont / nunito / code 不算）→ 最新版本的编号和地址 */
export const fontsForBoard = async (
  board: BoardState,
  store: FontStore,
): Promise<Record<string, BoardFont>> => {
  const used = new Set(
    board.items
      .map((it) => it.style?.font)
      .filter(
        (f): f is string =>
          !!f && !(f in BUILTIN_FONT_IDS) && FONT_NAME.test(f),
      ),
  );
  const out: Record<string, BoardFont> = {};
  for (const family of used) {
    const entry = await store.get(family);
    const latest = entry?.versions[0];
    if (entry && latest) {
      out[family] = {
        id: entry.id,
        version: latest.version,
        url: fontPath(family, latest.version),
      };
    }
  }
  return out;
};

/** 参数或文件不对：继承 ToolError，说明原样给模型看（工具里）；HTTP 接口按 status 回 */
export class FontError extends ToolError {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/** font_list 返回给模型的样子 */
export const describeFonts = (entries: FontEntry[]) =>
  entries.map((e) => ({
    family: e.family,
    id: e.id,
    latest: e.versions[0]?.version ?? null,
    versions: e.versions.map((v) => ({
      version: v.version,
      size: v.size,
      sha256: v.sha256,
      at: v.at,
      ...(v.glyphs ? { glyphs: v.glyphs } : {}),
      ...(v.note ? { note: v.note } : {}),
      url: fontPath(e.family, v.version),
    })),
  }));

/**
 * font_publish：这个版本已经上线就不再发上传地址（发布 agent 连跑两次，第二次什么也不做）；
 * 否则分配编号（第一次）并发一个一次性的上传许可。
 */
export const publishFont = async (
  store: FontStore,
  req: UploadGrant,
  origin: string,
) => {
  if (!FONT_NAME.test(req.family)) {
    throw new FontError(
      400,
      "bad_family",
      "字体名要以字母开头，只用字母、数字、空格、_、-，最多 32 个字符",
    );
  }
  if (!FONT_VERSION.test(req.version)) {
    throw new FontError(
      400,
      "bad_version",
      "版本号要写成点分的数字，例如 0.1、0.2、1.0.3",
    );
  }
  if (req.size > MAX_FONT_BYTES) {
    throw new FontError(413, "too_large", "字体文件不能超过 1 MB");
  }
  const entry = await store.get(req.family);
  const existing = entry?.versions.find((v) => v.version === req.version);
  if (existing) {
    return {
      status: "already_published" as const,
      family: req.family,
      id: entry!.id,
      version: existing.version,
      sameFile: existing.sha256 === req.sha256.toLowerCase(),
      url: `${origin}${fontPath(req.family, existing.version)}`,
    };
  }
  const latest = entry?.versions[0]?.version;
  if (latest !== undefined && compareVersions(req.version, latest) <= 0) {
    throw new FontError(
      409,
      "old_version",
      `版本号要比已上线的最新版本（${latest}）大`,
    );
  }
  const id = await store.reserveId(req.family);
  const token = newUploadToken();
  await store.putGrant(token, { ...req, sha256: req.sha256.toLowerCase() });
  return {
    status: "upload" as const,
    family: req.family,
    id,
    version: req.version,
    method: "PUT",
    uploadUrl: `${origin}/api/font?upload=${token}`,
    expiresInSec: UPLOAD_TTL_SEC,
    howTo: `curl -fsS -X PUT --data-binary @<文件> "<uploadUrl>"（只能用一次，${
      UPLOAD_TTL_SEC / 60
    } 分钟内有效）`,
  };
};

/** 上传：校验令牌、大小、格式、sha256，存下。返回上线后的元数据 */
export const acceptUpload = async (
  store: FontStore,
  token: string,
  bytes: Uint8Array,
  now: () => Date = () => new Date(),
) => {
  if (bytes.length > MAX_FONT_BYTES) {
    throw new FontError(413, "too_large", "字体文件不能超过 1 MB");
  }
  const grant = await store.takeGrant(token);
  if (!grant) {
    throw new FontError(
      403,
      "bad_token",
      "上传地址无效：已经用过、过期（10 分钟）或不存在，请重新 font_publish",
    );
  }
  const format = detectFormat(bytes);
  if (!format) {
    throw new FontError(
      415,
      "not_a_font",
      "不是字体文件（开头应该是 wOF2 / wOFF / OTTO / TrueType）",
    );
  }
  const sha256 = sha256Hex(bytes);
  if (bytes.length !== grant.size || sha256 !== grant.sha256) {
    throw new FontError(
      422,
      "mismatch",
      `文件和 font_publish 时说的不一致（大小 ${bytes.length}/${
        grant.size
      }，sha256 ${sha256 === grant.sha256 ? "一致" : "不一致"}）`,
    );
  }
  const meta: FontVersion = {
    version: grant.version,
    size: bytes.length,
    sha256,
    format,
    at: now().toISOString(),
    ...(grant.glyphs ? { glyphs: grant.glyphs } : {}),
    ...(grant.note ? { note: grant.note } : {}),
  };
  const saved = await store.save(grant.family, meta, bytes);
  if (!saved) {
    throw new FontError(409, "exists", "这个版本已经上线，不会覆盖");
  }
  return { family: grant.family, ...meta };
};
