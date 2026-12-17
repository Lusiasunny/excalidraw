import { describe, expect, it } from "vitest";

import { FILES, patchEngine } from "../../scripts/fetch-tts.mjs";

import { speakable } from "./tts";
import { checkAudio, forModel } from "./wasmVoice";

const tone = (sec: number, sr = 16000, amp = 0.3) => {
  const a = new Float32Array(Math.round(sec * sr));
  for (let i = 0; i < a.length; i++) {
    a[i] = amp * Math.sin((2 * Math.PI * 220 * i) / sr);
  }
  return a;
};

describe("第 2 层声音：送给模型的字", () => {
  it("字母换成中文近音字（模型词典里没有字母）", () => {
    expect(forModel("AB 等于 10")).toBe("诶 比 等于 10");
    expect(forModel(speakable("CD ⊥ AB"))).toBe("西 迪 垂直于 诶 比");
  });

  it("符号读出来", () => {
    expect(forModel("x = 1")).toBe("艾克斯 等于 1");
    expect(forModel("3-1 = 2")).toBe("3减1 等于 2");
    expect(forModel("50%")).toBe("百分之50");
    expect(forModel("y < 0")).toBe("歪 小于 0");
  });

  it("中文标点前不留空格", () => {
    expect(forModel("求 AB。")).toBe("求 诶 比。");
  });
});

describe("第 2 层声音：合成出来的能不能用", () => {
  const text = "在直角三角形中，AC 等于 6，BC 等于 8。"; // 约 16 个字 ≈ 3.6 秒

  it("有声音、时长对：能用", () => {
    const r = checkAudio(tone(3.5), 16000, text);
    expect(r.ok).toBe(true);
    expect(r.rmsDb).toBeGreaterThan(-20);
  });

  it("静音：不能用", () => {
    expect(checkAudio(new Float32Array(16000 * 3), 16000, text).ok).toBe(false);
  });

  it("太短（没合成出来）、太长（卡住了）：不能用", () => {
    expect(checkAudio(tone(0.1), 16000, text).ok).toBe(false);
    expect(checkAudio(tone(30), 16000, text).ok).toBe(false);
  });

  it("语速快一点，时长按语速算", () => {
    expect(checkAudio(tone(2.6), 16000, text, 1.25).ok).toBe(true);
  });
});

describe("第 2 层声音：构建时下载的文件", () => {
  it("每个文件都固定了大小和 sha256", () => {
    for (const f of FILES as {
      name: string;
      url: string;
      size: number;
      sha256: string;
    }[]) {
      expect(f.url).toMatch(/^https:\/\//);
      expect(f.size).toBeGreaterThan(100);
      expect(f.sha256).toMatch(/^[0-9a-f]{64}$/);
      // 固定版本，不跟着 main 变
      expect(f.url).not.toMatch(/resolve\/main\//);
    }
  });

  it("引擎里自带的整包下载换掉，只换一处", () => {
    const src =
      'var a=1;loadPackage({files:[{filename:"/x.onnx",start:0,end:9}],remote_package_size:9});var b=2';
    expect(patchEngine(src)).toBe("var a=1;void 0;var b=2");
    expect(() => patchEngine("var a=1")).toThrow();
    expect(() => patchEngine(`${src};${src}`)).toThrow();
  });
});
