/**
 * 老师声音的第 2 层：本地模型（sherpa-onnx WebAssembly，matcha 中英 + vocos）。
 * 模型文件不进 Git，构建时从 sherpa-onnx 官方发布下载、校验 sha256，放在 /tts/v1/ 下由我们自己的域名提供。
 */
import type { WasmVoice } from "./speaker";

export const createWasmVoice = async (): Promise<WasmVoice> => ({
  ready: async () => false,
  speak: () => ({
    done: Promise.reject(new Error("not ready")),
    stop: () => {},
  }),
});
