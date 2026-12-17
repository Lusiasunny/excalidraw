/**
 * woff2 压缩（字体小包用），照 packages/excalidraw/subset/woff2/woff2-loader.ts 写的服务端版。
 *
 * 不能直接引那个文件：它写的是 `import bindings from "./woff2-bindings"`（不带扩展名），
 * Vercel 上函数按 Node ESM 加载，认不出不带扩展名的相对路径，整个 /api/lesson 一启动就崩
 * （ERR_MODULE_NOT_FOUND，12-18 在预览上查出，从加字体小包起就是坏的；本机 vite-node 跑测试不会出这个错）。
 */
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

export const loadWoff2 = (): Promise<Woff2> =>
  (loaded ??= new Promise<Woff2>((resolve, reject) => {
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
        resolve({
          compress: (b) => toBytes(m.woff2Enc(b, b.byteLength)),
          decompress: (b) => toBytes(m.woff2Dec(b, b.byteLength)),
        });
      });
    } catch (e) {
      reject(e);
    }
  }));
