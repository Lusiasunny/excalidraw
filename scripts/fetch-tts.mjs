#!/usr/bin/env node
/* eslint-disable no-console */
/**
 * 讲题 v2 老师声音的第 2 层（v2 文档 9.8）：在学生的设备上用 WebAssembly 跑开源中文语音模型。
 * 这里把要用的文件下载下来、校验 sha256，放进 public/tts/v1/（不进 Git，构建时现下），由我们自己的域名提供。
 *
 *   引擎：sherpa-onnx 的 WebAssembly TTS（k2-fsa 官方的 Hugging Face Space，固定版本）。
 *         官方包里的 .js 会自己去下一个按模型打包的 .data；我们把这一句换掉，模型文件由 public/tts/worker.js 逐个下载、写进去。
 *   模型：matcha-icefall-zh-en（声学模型，Apache-2.0）+ vocos-16khz-univ（声码器），sherpa-onnx 作者发布。
 *         12-17 在本机比过 7 个模型，读得准、速度、许可综合选它（见 讲题版/v2-开发记录.md）。
 *
 * 用法：
 *   node scripts/fetch-tts.mjs            Vercel 上（有 VERCEL 环境变量）或 TTS_FETCH=1 时下载；否则什么都不做
 *   node scripts/fetch-tts.mjs --force    本机也下载
 *   node scripts/fetch-tts.mjs --from <目录>  从本机已有的文件拷（同样校验 sha256）
 * 下不下来不让构建失败：没有这些文件时第 2 层不可用，声音直接落到第 3 层（只有字幕，并明说）。
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT = path.join(ROOT, "public", "tts", "v1");
const CACHE = path.join(ROOT, "node_modules", ".cache", "tts-v1");

const SPACE =
  "https://huggingface.co/spaces/k2-fsa/web-assembly-zh-en-tts-zipvoice/resolve/a118980aaa8d985d10e57425c1fdc2301c05f4cc";
const MATCHA =
  "https://huggingface.co/csukuangfj/matcha-icefall-zh-en/resolve/fbe59d77057428c32111d5f3ea4ed67a7d440c61";
const VOCODER =
  "https://github.com/k2-fsa/sherpa-onnx/releases/download/vocoder-models";

/** kind：engine 是引擎（worker 直接 importScripts / 由引擎自己去取），model 是写进引擎文件系统的模型文件 */
export const FILES = [
  {
    name: "sherpa-onnx-wasm-main-tts.wasm",
    url: `${SPACE}/sherpa-onnx-wasm-main-tts.wasm`,
    size: 13473435,
    sha256: "d60db5247fa13e92ad291f8cb5cfe2f6823934c0fa430b177724929a587ab9fb",
    kind: "engine",
  },
  {
    name: "sherpa-onnx-wasm-main-tts.js",
    url: `${SPACE}/sherpa-onnx-wasm-main-tts.js`,
    size: 111298,
    sha256: "b8f1d2f26349561e8225a93a6b0ae9c11e4d9e9cd2df44a51fab960d90ce1a04",
    kind: "engine",
    patch: true,
  },
  {
    name: "sherpa-onnx-tts.js",
    url: `${SPACE}/sherpa-onnx-tts.js`,
    size: 33227,
    sha256: "91bb4b3095ad4a449bb99518b15b4b31659886d808fd16656b6dce634405fcf1",
    kind: "engine",
  },
  {
    name: "model-steps-3.onnx",
    url: `${MATCHA}/model-steps-3.onnx`,
    size: 75717082,
    sha256: "524286bf6cf11be74329ae1c682ac69e34d6860c2ea9fd1290319d561540b16a",
    kind: "model",
  },
  {
    name: "vocos-16khz-univ.onnx",
    url: `${VOCODER}/vocos-16khz-univ.onnx`,
    size: 53882848,
    sha256: "b599142a1fb8ff03de3e84ac35ff537c619e56f4267a6fe894851a42844acf9e",
    kind: "model",
  },
  {
    name: "lexicon.txt",
    url: `${MATCHA}/lexicon.txt`,
    size: 1400278,
    sha256: "599efdcdaff4df2a123ce988c2cb90abcd59b919ef609ce36eb587d68b7ca2c0",
    kind: "model",
  },
  {
    name: "tokens.txt",
    url: `${MATCHA}/tokens.txt`,
    size: 21146,
    sha256: "77fee8e5e5dd96b3547119e6159292c648e99e065c54c97777722e3ce710b9a4",
    kind: "model",
  },
  {
    name: "phone-zh.fst",
    url: `${MATCHA}/phone-zh.fst`,
    size: 88630,
    sha256: "1ac2b6fa56b1442320c4de7db08353bab8963a2b57f365eebcdd3a2d3562f8d7",
    kind: "model",
  },
  {
    name: "date-zh.fst",
    url: `${MATCHA}/date-zh.fst`,
    size: 59154,
    sha256: "eb8aa079ae3cb81d8f4404992f39d61a0cb990947512b5b8d1e54d1f6980e718",
    kind: "model",
  },
  {
    name: "number-zh.fst",
    url: `${MATCHA}/number-zh.fst`,
    size: 64482,
    sha256: "743f402181fcfebf76cc2f0546b71fa26476e626fbe4e460fb7b4c3a7a8bd5bd",
    kind: "model",
  },
  // 引擎 2.0.4 要 matcha 中英带 espeak 的数据目录（读英文用）：只要英语的几个文件（约 0.8 MB，整个目录 18 MB）
  {
    name: "espeak-ng-data/intonations",
    url: `${MATCHA}/espeak-ng-data/intonations`,
    size: 2040,
    sha256: "3f8af65fd3eda9759a10f021d61361c120871f463515229c925995c7f90918cc",
    kind: "model",
  },
  {
    name: "espeak-ng-data/phondata",
    url: `${MATCHA}/espeak-ng-data/phondata`,
    size: 550424,
    sha256: "4e0288957874029a8c3c9f41a8f517ad4bf18127046decbdd4b9d1d6807ce3a3",
    kind: "model",
  },
  {
    name: "espeak-ng-data/phonindex",
    url: `${MATCHA}/espeak-ng-data/phonindex`,
    size: 39074,
    sha256: "3ca7b8fa3b42624e4b0f152707e7a39245fce569aa99ea47c055d9e622fcf0c4",
    kind: "model",
  },
  {
    name: "espeak-ng-data/phontab",
    url: `${MATCHA}/espeak-ng-data/phontab`,
    size: 55796,
    sha256: "886f3fa402cb0ba73d483aa8ad000af47a6b7cc06293c75a97913fba68a530f6",
    kind: "model",
  },
  {
    name: "espeak-ng-data/en_dict",
    url: `${MATCHA}/espeak-ng-data/en_dict`,
    size: 166944,
    sha256: "71bd330ba8a2e3e8076e631508208ef49449d6147c17b7bd2b4b1e1468292e35",
    kind: "model",
  },
  {
    name: "espeak-ng-data/lang/gmw/en",
    url: `${MATCHA}/espeak-ng-data/lang/gmw/en`,
    size: 140,
    sha256: "4605d5330801de3641c6e366d15f129ea1f5ffbce8722642aba01ace07ab9c83",
    kind: "model",
  },
  {
    name: "espeak-ng-data/lang/gmw/en-US",
    url: `${MATCHA}/espeak-ng-data/lang/gmw/en-US`,
    size: 257,
    sha256: "41534c2a22df5dd4f1052ff9e1a33a3ea7bff5a26b5c02bdad5ba8ddb7524704",
    kind: "model",
  },
];

/** 官方引擎会去下按模型打包的 .data（这里是 zipvoice 的 200 MB）：把这一句换掉，模型由 worker 自己写进文件系统 */
export const patchEngine = (src) => {
  const re = /loadPackage\(\{files:\[[\s\S]*?\],remote_package_size:\d+\}\)/g;
  const hits = src.match(re) ?? [];
  if (hits.length !== 1) {
    throw new Error(`引擎里找到 ${hits.length} 处 loadPackage，应该正好 1 处`);
  }
  return src.replace(re, "void 0");
};

const sha = (buf) => createHash("sha256").update(buf).digest("hex");

const download = async (f) => {
  const cached = path.join(CACHE, f.sha256);
  if (fs.existsSync(cached)) {
    const buf = fs.readFileSync(cached);
    if (buf.length === f.size && sha(buf) === f.sha256) {
      return buf;
    }
  }
  let last = null;
  for (let i = 0; i < 3; i++) {
    try {
      const res = await fetch(f.url, { redirect: "follow" });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length !== f.size || sha(buf) !== f.sha256) {
        throw new Error(`大小或 sha256 对不上（${buf.length} 字节）`);
      }
      fs.mkdirSync(CACHE, { recursive: true });
      fs.writeFileSync(cached, buf);
      return buf;
    } catch (e) {
      last = e;
    }
  }
  throw new Error(`${f.name} 下载失败：${last?.message ?? last}`);
};

const fromDir = (dir, f) => {
  const p = [
    path.join(dir, f.name),
    path.join(dir, "matcha-icefall-zh-en", f.name),
  ].find((x) => fs.existsSync(x));
  if (!p) {
    throw new Error(`${dir} 里没有 ${f.name}`);
  }
  const buf = fs.readFileSync(p);
  if (buf.length !== f.size || sha(buf) !== f.sha256) {
    throw new Error(`${p} 的大小或 sha256 对不上`);
  }
  return buf;
};

const main = async () => {
  const args = process.argv.slice(2);
  const fromIdx = args.indexOf("--from");
  const from = fromIdx >= 0 ? args.slice(fromIdx + 1) : null;
  const want =
    args.includes("--force") ||
    !!from ||
    !!process.env.VERCEL ||
    process.env.TTS_FETCH === "1";
  if (!want) {
    console.log("[tts] 不在 Vercel 上，跳过下载语音模型（要下载加 --force）");
    return;
  }
  const t0 = Date.now();
  const bufs = await Promise.all(
    FILES.map(async (f) => {
      if (from) {
        for (const d of from) {
          try {
            return fromDir(d, f);
          } catch {
            // 换下一个目录
          }
        }
        throw new Error(`${f.name} 在给的目录里都没有`);
      }
      return download(f);
    }),
  );
  fs.mkdirSync(OUT, { recursive: true });
  FILES.forEach((f, i) => {
    const out = f.patch ? patchEngine(bufs[i].toString("utf8")) : bufs[i];
    fs.mkdirSync(path.dirname(path.join(OUT, f.name)), { recursive: true });
    fs.writeFileSync(path.join(OUT, f.name), out);
  });
  const model = FILES.filter((f) => f.kind === "model").map((f) => ({
    name: f.name,
    size: f.size,
  }));
  const manifest = {
    version: 1,
    voice: "matcha-icefall-zh-en + vocos-16khz-univ",
    model,
    total: model.reduce((s, f) => s + f.size, 0),
  };
  fs.writeFileSync(
    path.join(OUT, "manifest.json"),
    `${JSON.stringify(manifest, null, 2)}\n`,
  );
  console.log(
    `[tts] 语音模型就绪：${FILES.length} 个文件，模型 ${(
      manifest.total /
      1024 /
      1024
    ).toFixed(1)} MB，用时 ${((Date.now() - t0) / 1000).toFixed(1)} 秒`,
  );
};

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main().catch((e) => {
    // 不让构建失败：没有模型时第 2 层不可用，落到只有字幕
    console.warn(`[tts] 语音模型没准备好，第 2 层声音不可用：${e.message}`);
    try {
      fs.rmSync(path.join(OUT, "manifest.json"), { force: true });
    } catch {
      // 忽略
    }
  });
}
