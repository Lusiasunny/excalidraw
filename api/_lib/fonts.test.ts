/**
 * 第 7 项：字体发布的整条路径（font_publish → PUT 上传 → font_list → GET 下载 → 白板响应里的字体信息），
 * 用真的 MCP Client ↔ 服务器（进程内连接）和内存存储；不连 Upstash。
 */
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport, McpServer } from "@modelcontextprotocol/server";

import { serveFont, uploadFont } from "./font-http.js";
import {
  FIRST_FONT_ID,
  MAX_FONT_BYTES,
  detectFormat,
  fontsForBoard,
  memoryFontStore,
  sha256Hex,
} from "./fonts.js";
import { SERVER_INFO, registerBoardTools } from "./server.js";
import { memoryStore } from "./store.js";

const ORIGIN = "https://board.example";

/** 假的字体文件：开头是 wOF2，后面随便填 */
const fakeWoff2 = (n = 64, fill = 7) => {
  const b = new Uint8Array(n).fill(fill);
  b.set([0x77, 0x4f, 0x46, 0x32]); // "wOF2"
  return b;
};

const setup = async (now = { t: Date.now() }) => {
  const fontStore = memoryFontStore(() => now.t);
  const server = new McpServer(SERVER_INFO);
  registerBoardTools(server, {
    store: memoryStore(),
    fontStore,
    client: "publisher",
    origin: ORIGIN,
  });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  const mcp = new Client({ name: "test", version: "1.0.0" });
  await mcp.connect(b);
  const call = async (name: string, args: Record<string, unknown>) => {
    const res = (await mcp.callTool({ name, arguments: args })) as {
      content: Array<{ text: string }>;
      isError?: boolean;
    };
    const text = res.content.map((c) => c.text).join("");
    let json: any = null;
    try {
      json = JSON.parse(text);
    } catch {
      // 出错时是一句话
    }
    return { isError: !!res.isError, text, json };
  };
  const put = (uploadUrl: string, bytes: Uint8Array) =>
    uploadFont(
      new Request(uploadUrl, {
        method: "PUT",
        body: bytes.slice().buffer,
        headers: { "content-length": String(bytes.length) },
      }),
      fontStore,
    );
  const publish = (
    family: string,
    version: string,
    bytes: Uint8Array,
    extra: Record<string, string> = {},
  ) =>
    call("font_publish", {
      family,
      version,
      size: bytes.length,
      sha256: sha256Hex(bytes),
      ...extra,
    });
  return { call, put, publish, fontStore, now };
};

describe("detectFormat", () => {
  it("recognises the four font signatures and nothing else", () => {
    const head = (bytes: number[]) => {
      const b = new Uint8Array(16);
      b.set(bytes);
      return b;
    };
    expect(detectFormat(head([0x77, 0x4f, 0x46, 0x32]))).toBe("woff2");
    expect(detectFormat(head([0x77, 0x4f, 0x46, 0x46]))).toBe("woff");
    expect(detectFormat(head([0x4f, 0x54, 0x54, 0x4f]))).toBe("otf");
    expect(detectFormat(head([0, 1, 0, 0]))).toBe("ttf");
    expect(detectFormat(head([0x74, 0x72, 0x75, 0x65]))).toBe("ttf");
    expect(detectFormat(head([0x3c, 0x68, 0x74, 0x6d]))).toBe(null); // <htm
    expect(detectFormat(new Uint8Array(4))).toBe(null);
  });
});

describe("font publishing", () => {
  it("publishes, uploads once, lists and serves a version with an immutable URL", async () => {
    const { call, put, publish, fontStore } = await setup();
    const file = fakeWoff2();

    const pub = await publish("Sprout", "0.1", file, {
      glyphs: "A-Z 0-9",
      note: "第一版",
    });
    expect(pub.isError).toBe(false);
    expect(pub.json).toMatchObject({
      status: "upload",
      family: "Sprout",
      id: FIRST_FONT_ID,
      version: "0.1",
      method: "PUT",
      expiresInSec: 600,
    });
    expect(pub.json.uploadUrl).toMatch(
      /^https:\/\/board\.example\/api\/font\?upload=[A-Za-z0-9_-]{20,}$/,
    );

    const up = await put(pub.json.uploadUrl, file);
    expect(up.status).toBe(200);
    expect(await up.json()).toMatchObject({
      ok: true,
      family: "Sprout",
      version: "0.1",
      size: file.length,
      format: "woff2",
      glyphs: "A-Z 0-9",
    });

    // 同一个地址不能再用
    const again = await put(pub.json.uploadUrl, file);
    expect(again.status).toBe(403);

    const list = await call("font_list", {});
    expect(list.json.fonts).toEqual([
      expect.objectContaining({
        family: "Sprout",
        id: FIRST_FONT_ID,
        latest: "0.1",
        versions: [
          expect.objectContaining({
            version: "0.1",
            size: file.length,
            sha256: sha256Hex(file),
            glyphs: "A-Z 0-9",
            note: "第一版",
            url: "/api/font?family=Sprout&v=0.1",
          }),
        ],
      }),
    ]);

    const got = await serveFont(
      new Request(`${ORIGIN}/api/font?family=Sprout&v=0.1`),
      fontStore,
    );
    expect(got.status).toBe(200);
    expect(got.headers.get("content-type")).toBe("font/woff2");
    expect(got.headers.get("cache-control")).toContain("immutable");
    expect(new Uint8Array(await got.arrayBuffer())).toEqual(file);

    const missing = await serveFont(
      new Request(`${ORIGIN}/api/font?family=Sprout&v=0.2`),
      fontStore,
    );
    expect(missing.status).toBe(404);
  });

  it("does nothing the second time (publisher run twice) and keeps the id across versions", async () => {
    const { put, publish } = await setup();
    const v1 = fakeWoff2(64, 1);
    await put((await publish("Sprout", "0.9", v1)).json.uploadUrl, v1);

    const twice = await publish("Sprout", "0.9", v1);
    expect(twice.json).toMatchObject({
      status: "already_published",
      id: FIRST_FONT_ID,
      version: "0.9",
      sameFile: true,
      url: `${ORIGIN}/api/font?family=Sprout&v=0.9`,
    });
    expect(twice.json.uploadUrl).toBeUndefined();

    const v2 = fakeWoff2(80, 2);
    // 0.10 比 0.9 新（逐段按数字比）
    const pub2 = await publish("Sprout", "0.10", v2);
    expect(pub2.json).toMatchObject({ status: "upload", id: FIRST_FONT_ID });
    expect((await put(pub2.json.uploadUrl, v2)).status).toBe(200);

    // 第二款字体拿下一个编号
    const other = await publish("Pebble", "1", fakeWoff2());
    expect(other.json.id).toBe(FIRST_FONT_ID + 1);

    // 已经上线的版本号换了文件也不会覆盖
    const same = await publish("Sprout", "0.9", v2);
    expect(same.json.status).toBe("already_published");
    expect(same.json.sameFile).toBe(false);

    // 比最新版本旧的版本号不能发
    const old = await publish("Sprout", "0.5", v2);
    expect(old.isError).toBe(true);
    expect(old.text).toContain("0.10");
  });

  it("rejects bad names, oversize, wrong file, mismatched content and expired links", async () => {
    const { put, publish, call, now } = await setup();
    expect((await publish("1bad", "1", fakeWoff2())).isError).toBe(true);
    expect((await publish("Sprout", "v1", fakeWoff2())).isError).toBe(true);
    expect((await publish("Sprout", "1..2", fakeWoff2())).isError).toBe(true);
    expect(
      (
        await call("font_publish", {
          family: "Big",
          version: "1",
          size: MAX_FONT_BYTES + 1,
          sha256: "a".repeat(64),
        })
      ).isError,
    ).toBe(true);

    // 不是字体
    const html = new TextEncoder().encode("<html>not a font at all</html>");
    const p1 = await publish("Sprout", "1", html);
    const r1 = await put(p1.json.uploadUrl, html);
    expect(r1.status).toBe(415);

    // 和登记的不一致
    const file = fakeWoff2();
    const p2 = await publish("Sprout", "1", file);
    const r2 = await put(p2.json.uploadUrl, fakeWoff2(64, 9));
    expect(r2.status).toBe(422);

    // 过期（10 分钟）
    const p3 = await publish("Sprout", "1", file);
    now.t += 601_000;
    const r3 = await put(p3.json.uploadUrl, file);
    expect(r3.status).toBe(403);
    expect((await r3.json()).message).toContain("过期");

    // 没有令牌
    const r4 = await uploadFont(
      new Request(`${ORIGIN}/api/font`, {
        method: "PUT",
        body: file.slice().buffer,
      }),
      memoryFontStore(),
    );
    expect(r4.status).toBe(400);
  });

  it("tells the browser which custom fonts a board uses", async () => {
    const { put, publish, fontStore } = await setup();
    const file = fakeWoff2();
    await put((await publish("Sprout", "0.3", file)).json.uploadUrl, file);
    const fonts = await fontsForBoard(
      {
        id: "fonts",
        version: 1,
        mode: "document",
        nextSeq: 2,
        items: [
          {
            id: "a",
            type: "text",
            text: "hi",
            style: { font: "Sprout" },
            seq: 0,
            x: 0,
            y: 0,
            w: 10,
            h: 10,
          },
          {
            id: "b",
            type: "text",
            text: "hi",
            style: { font: "nunito" },
            seq: 1,
            x: 0,
            y: 20,
            w: 10,
            h: 10,
          },
          {
            id: "c",
            type: "text",
            text: "hi",
            style: { font: "Unknown" },
            seq: 2,
            x: 0,
            y: 40,
            w: 10,
            h: 10,
          },
        ],
      },
      fontStore,
    );
    expect(fonts).toEqual({
      Sprout: {
        id: FIRST_FONT_ID,
        version: "0.3",
        url: "/api/font?family=Sprout&v=0.3",
      },
    });
  });
});
