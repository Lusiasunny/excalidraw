/**
 * Upstash 版字体存储（redisFontStore）：用一个按 Redis 原始回复说话的假客户端替换 @upstash/redis。
 * 关了 automaticDeserialization 之后 HGETALL 回的是 [字段, 值, …] 数组——线上第一次发布就栽在这里
 * （上传成功，font_list 却是空的，再发布报内部错误），内存存储测不出来。
 */
import { vi } from "vitest";

import { acceptUpload, hashToRecord, publishFont, sha256Hex } from "./fonts.js";

vi.mock("@upstash/redis", () => {
  const kv = new Map<string, string>();
  const hashes = new Map<string, Map<string, string>>();
  const hash = (k: string) => {
    if (!hashes.has(k)) {
      hashes.set(k, new Map());
    }
    return hashes.get(k)!;
  };
  class Redis {
    async hgetall(k: string) {
      // 原始回复：扁平数组；没有这个键时是空数组
      return [...(hashes.get(k) ?? new Map()).entries()].flat();
    }
    async hget(k: string, f: string) {
      return hashes.get(k)?.get(f) ?? null;
    }
    async hset(k: string, obj: Record<string, string>) {
      for (const [f, v] of Object.entries(obj)) {
        hash(k).set(f, String(v));
      }
      return Object.keys(obj).length;
    }
    async set(k: string, v: string, opts: { nx?: boolean } = {}) {
      if (opts.nx && kv.has(k)) {
        return null;
      }
      kv.set(k, v);
      return "OK";
    }
    async get(k: string) {
      return kv.get(k) ?? null;
    }
    async getdel(k: string) {
      const v = kv.get(k) ?? null;
      kv.delete(k);
      return v;
    }
    async eval(_script: string, keys: string[], args: string[]) {
      // RESERVE_ID：有编号就返回原来的，没有就计数器 +1
      const [ids, next] = keys;
      const [family, first] = args;
      const have = hash(ids).get(family);
      if (have) {
        return Number(have);
      }
      const n = Number(kv.get(next) ?? "0") + 1;
      kv.set(next, String(n));
      const id = n + Number(first) - 1;
      hash(ids).set(family, String(id));
      return id;
    }
  }
  return { Redis };
});

const woff2 = (fill: number) => {
  const b = new Uint8Array(64).fill(fill);
  b.set([0x77, 0x4f, 0x46, 0x32]);
  return b;
};

describe("hashToRecord", () => {
  it("turns a flat HGETALL reply into an object and leaves objects alone", () => {
    expect(hashToRecord(["a", "1", "b", "2"])).toEqual({ a: "1", b: "2" });
    expect(hashToRecord({ a: "1" })).toEqual({ a: "1" });
    expect(hashToRecord(null)).toEqual({});
    expect(hashToRecord([])).toEqual({});
  });
});

describe("redisFontStore", () => {
  it("publishes, lists, serves and refuses to publish twice", async () => {
    process.env.KV_REST_API_URL = "https://fake.upstash.io";
    process.env.KV_REST_API_TOKEN = "fake-token-for-tests";
    const { redisFontStore: store } = await import("./fonts.js");

    const v1 = woff2(1);
    const req = (version: string, bytes: Uint8Array) => ({
      family: "Pebble",
      version,
      size: bytes.length,
      sha256: sha256Hex(bytes),
      glyphs: "A-Z",
    });
    const pub = await publishFont(store, req("0.1", v1), "https://x.test");
    expect(pub).toMatchObject({ status: "upload", id: 1001 });
    const token = new URL(
      (pub as { uploadUrl: string }).uploadUrl,
    ).searchParams.get("upload")!;
    await acceptUpload(store, token, v1);

    const list = await store.list();
    expect(list).toEqual([
      expect.objectContaining({
        family: "Pebble",
        id: 1001,
        versions: [expect.objectContaining({ version: "0.1", glyphs: "A-Z" })],
      }),
    ]);
    expect((await store.read("Pebble", "0.1"))?.bytes).toEqual(v1);

    // 第二次：已经上线，不再给上传地址；新版本沿用编号
    expect(
      await publishFont(store, req("0.1", v1), "https://x.test"),
    ).toMatchObject({
      status: "already_published",
      sameFile: true,
    });
    const v2 = woff2(2);
    const pub2 = await publishFont(store, req("0.2", v2), "https://x.test");
    expect(pub2).toMatchObject({ status: "upload", id: 1001 });
    await acceptUpload(
      store,
      new URL((pub2 as { uploadUrl: string }).uploadUrl).searchParams.get(
        "upload",
      )!,
      v2,
    );
    expect((await store.get("Pebble"))!.versions.map((v) => v.version)).toEqual(
      ["0.2", "0.1"],
    );
  });
});
