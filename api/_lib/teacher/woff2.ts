/**
 * woff2 压缩（字体小包用），照 packages/excalidraw/subset/woff2/woff2-loader.ts 写的服务端版。
 *
 * 不能直接引那个文件：它写的是 `import bindings from "./woff2-bindings"`（不带扩展名），
 * Vercel 上函数按 Node ESM 加载，认不出不带扩展名的相对路径，整个 /api/lesson 一启动就崩
 * （ERR_MODULE_NOT_FOUND，12-18 在预览上查出，从加字体小包起就是坏的；本机 vite-node 跑测试不会出这个错）。
 *
 * 第二个坑：emscripten 生成的 bindings 认出是 Node 就用 `__dirname` 和 `require`，ESM 里这两个都没有
 * （ReferenceError）。给了 wasmBinary 它并不读文件，所以只在调它的那一下临时补上，调完拿掉，不留全局变量。
 * 线上的加载方式在本机用 scripts/check-api-esm.mjs 复现（逐个文件转 ESM，用裸 Node 跑）。
 */
import { createRequire } from "node:module";

import bindings from "../../../packages/excalidraw/subset/woff2/woff2-bindings.js";
import binary from "../../../packages/excalidraw/subset/woff2/woff2-wasm.js";

type Vector = { size(): number; get(i: number): number; delete(): void };

export interface Woff2 {
  compress: (buffer: ArrayBuffer) => Uint8Array;
  decompress: (buffer: ArrayBuffer) => Uint8Array;
}

/** wasm 内存里的结果拷出来，并释放（不释放每次都漏一整份） */
const toBytes = (v: Vector) => {
  try {
    const out = new Uint8Array(v.size());
    for (let i = 0; i < out.length; i++) {
      out[i] = v.get(i);
    }
    return out;
  } finally {
    v.delete();
  }
};

let loaded: Promise<Woff2> | null = null;

/** 临时补上 emscripten 在 Node 里要的 __dirname、require，返回拿掉它们的函数 */
const nodeShims = () => {
  const g = globalThis as Record<string, unknown>;
  const added: string[] = [];
  if (typeof g.__dirname === "undefined") {
    g.__dirname = process.cwd();
    added.push("__dirname");
  }
  if (typeof g.require === "undefined") {
    g.require = createRequire(`${process.cwd()}/`);
    added.push("require");
  }
  return () => added.forEach((k) => delete g[k]);
};

export const loadWoff2 = (): Promise<Woff2> =>
  (loaded ??= new Promise<Woff2>((resolve, reject) => {
    const unshim = nodeShims();
    try {
      // emscripten 的 then 不守 Promise 规范，外面再包一层
      (
        bindings as unknown as (o: { wasmBinary: unknown }) => {
          then: (
            f: (m: {
              woff2Enc: (b: ArrayBuffer, n: number) => Vector;
              woff2Dec: (b: ArrayBuffer, n: number) => Vector;
            }) => void,
          ) => void;
        }
      )({ wasmBinary: binary }).then((m) => {
        unshim();
        resolve({
          compress: (b) => toBytes(m.woff2Enc(b, b.byteLength)),
          decompress: (b) => toBytes(m.woff2Dec(b, b.byteLength)),
        });
      });
    } catch (e) {
      unshim();
      reject(e);
    }
  }));
