/* eslint-disable */
/**
 * 讲题 v2 老师声音的第 2 层：在学生的设备上合成（v2 文档 9.8）。
 * 引擎和模型由 scripts/fetch-tts.mjs 在构建时放进 /tts/v1/；这里逐个下载模型文件（存进 Cache Storage，下次不用再下），
 * 写进引擎的文件系统，建好合成器以后把文件删掉（模型已经读进合成器，留着要多占一份内存）。
 *
 * 消息：
 *   页面 → {type:"init", base}            → {type:"progress", loaded, total} … {type:"ready", sampleRate, loadMs} | {type:"fail", message}
 *   页面 → {type:"gen", id, text, speed}  → {type:"audio", id, samples, sampleRate, ms} | {type:"gen-fail", id, message}
 */
var tts = null;
var starting = null;
/** 调试：把引擎的输出转给页面（init 时 debug: true） */
var debug = false;
function log(t) {
  if (debug) {
    post({ type: "log", text: String(t).slice(0, 500) });
  }
}

function post(m, transfer) {
  self.postMessage(m, transfer || []);
}

async function getFile(cache, url, size, onBytes) {
  var res = null;
  if (cache) {
    try {
      res = await cache.match(url);
    } catch (e) {
      res = null;
    }
  }
  var fromCache = !!res;
  if (!res) {
    res = await fetch(url);
    if (!res.ok) {
      throw new Error("HTTP " + res.status + " " + url);
    }
  }
  var out = new Uint8Array(size);
  var off = 0;
  if (res.body && res.body.getReader) {
    var reader = res.body.getReader();
    for (;;) {
      var r = await reader.read();
      if (r.done) break;
      if (off + r.value.length > size) {
        throw new Error("文件比清单上的大：" + url);
      }
      out.set(r.value, off);
      off += r.value.length;
      onBytes(r.value.length);
    }
  } else {
    var buf = new Uint8Array(await res.arrayBuffer());
    out.set(buf.subarray(0, size), 0);
    off = buf.length;
    onBytes(buf.length);
  }
  if (off !== size) {
    if (fromCache && cache) {
      try {
        await cache.delete(url);
      } catch (e) {}
    }
    throw new Error("文件大小不对（" + off + " / " + size + "）：" + url);
  }
  if (!fromCache && cache) {
    try {
      await cache.put(url, new Response(out, { headers: { "content-type": "application/octet-stream" } }));
    } catch (e) {
      // 存不下（隐私模式、空间不够）：这次照常用，下次再下
    }
  }
  return out;
}

function matchaConfig() {
  var empty = { model: "", voices: "", tokens: "", dataDir: "", lengthScale: 1.0 };
  return {
    offlineTtsModelConfig: {
      offlineTtsVitsModelConfig: { model: "", lexicon: "", tokens: "", dataDir: "", noiseScale: 0.667, noiseScaleW: 0.8, lengthScale: 1.0 },
      offlineTtsMatchaModelConfig: {
        acousticModel: "./model-steps-3.onnx",
        vocoder: "./vocos-16khz-univ.onnx",
        lexicon: "./lexicon.txt",
        tokens: "./tokens.txt",
        dataDir: "./espeak-ng-data",
        noiseScale: 0.667,
        lengthScale: 1.0,
      },
      offlineTtsKokoroModelConfig: { model: "", voices: "", tokens: "", dataDir: "", lengthScale: 1.0, lexicon: "", lang: "" },
      offlineTtsKittenModelConfig: empty,
      offlineTtsZipVoiceModelConfig: { tokens: "", encoder: "", decoder: "", vocoder: "", dataDir: "", lexicon: "", featScale: 0.1, tShift: 0.5, targetRMS: 0.1, guidanceScale: 1.0 },
      offlineTtsPocketModelConfig: { lmFlow: "", lmMain: "", encoder: "", decoder: "", textConditioner: "", vocabJson: "", tokenScoresJson: "", voiceEmbeddingCacheCapacity: 50 },
      numThreads: 1,
      debug: 0,
      provider: "cpu",
    },
    ruleFsts: "./phone-zh.fst,./date-zh.fst,./number-zh.fst",
    ruleFars: "",
    maxNumSentences: 1,
  };
}

async function start(base) {
  var t0 = Date.now();
  var mres = await fetch(base + "manifest.json", { cache: "no-cache" });
  if (!mres.ok) {
    throw new Error("没有语音模型（manifest " + mres.status + "）");
  }
  var manifest = await mres.json();
  var cache = null;
  try {
    cache = self.caches ? await self.caches.open("tts-v" + manifest.version) : null;
  } catch (e) {
    cache = null;
  }
  var loaded = 0;
  var lastPost = 0;
  var onBytes = function (n) {
    loaded += n;
    var now = Date.now();
    if (now - lastPost > 250) {
      lastPost = now;
      post({ type: "progress", loaded: loaded, total: manifest.total });
    }
  };
  var files = [];
  // 一个一个下（同时下几个在慢网上反而都慢，也更占内存）
  for (var i = 0; i < manifest.model.length; i++) {
    var f = manifest.model[i];
    files.push([f.name, await getFile(cache, base + f.name, f.size, onBytes)]);
  }
  post({ type: "progress", loaded: manifest.total, total: manifest.total });

  await new Promise(function (resolve, reject) {
    self.Module = {
      locateFile: function (p) {
        return base + p;
      },
      print: log,
      printErr: log,
      setStatus: function () {},
      preRun: [
        function () {
          for (var k = 0; k < files.length; k++) {
            var name = files[k][0];
            var cut = name.lastIndexOf("/");
            var dir = cut > 0 ? "/" + name.slice(0, cut) : "/";
            if (cut > 0) {
              self.Module.FS_createPath("/", name.slice(0, cut), true, true);
            }
            self.Module.FS_createDataFile(dir, name.slice(cut + 1), files[k][1], true, false, true);
          }
        },
      ],
      onRuntimeInitialized: resolve,
      onAbort: function (what) {
        reject(new Error("引擎启动失败：" + what));
      },
    };
    try {
      importScripts(base + "sherpa-onnx-wasm-main-tts.js", base + "sherpa-onnx-tts.js");
    } catch (e) {
      reject(e);
    }
  });
  var cfg = matchaConfig();
  cfg.offlineTtsModelConfig.debug = debug ? 1 : 0;
  tts = createOfflineTts(self.Module, cfg);
  // 模型已经读进合成器：删掉文件系统里那一份，省一倍内存（espeak 的小文件合成时还要读，留着）
  for (var j = 0; j < files.length; j++) {
    if (files[j][0].indexOf("espeak-ng-data/") === 0) continue;
    try {
      self.Module.FS_unlink("/" + files[j][0]);
    } catch (e) {}
  }
  files = null;
  return { sampleRate: tts.sampleRate, loadMs: Date.now() - t0 };
}

self.onmessage = function (e) {
  var m = e.data || {};
  if (m.type === "init") {
    debug = !!m.debug;
    if (!starting) {
      starting = start(m.base || "/tts/v1/");
    }
    starting.then(
      function (r) {
        post({ type: "ready", sampleRate: r.sampleRate, loadMs: r.loadMs });
      },
      function (err) {
        post({ type: "fail", message: String((err && err.message) || err) });
      },
    );
    return;
  }
  if (m.type === "gen") {
    if (!tts) {
      post({ type: "gen-fail", id: m.id, message: "还没准备好" });
      return;
    }
    try {
      var t0 = performance.now();
      var audio = tts.generate({ text: m.text, sid: 0, speed: m.speed || 1.0 });
      var samples = audio.samples;
      post(
        { type: "audio", id: m.id, samples: samples, sampleRate: tts.sampleRate, ms: Math.round(performance.now() - t0) },
        [samples.buffer],
      );
    } catch (err) {
      post({ type: "gen-fail", id: m.id, message: String((err && err.message) || err) });
    }
  }
};
