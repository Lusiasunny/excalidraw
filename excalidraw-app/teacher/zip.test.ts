import { describe, expect, it } from "vitest";

import { crc32, safeNames, zipBytes } from "./zip";

describe("导出全部：打包", () => {
  it("CRC32 和标准值一致", () => {
    expect(crc32(new TextEncoder().encode("123456789"))).toBe(0xcbf43926);
  });

  it("文件名去掉不能用的字符，同名加编号", () => {
    expect(safeNames(["1 求 CD/AB.png", "a.png", "a.png", ""])).toEqual([
      "1 求 CD AB.png",
      "a.png",
      "a (2).png",
      "未命名",
    ]);
  });

  it("包的结构：本地头、中央目录、结尾记录对得上", () => {
    const a = new TextEncoder().encode("你好");
    const b = new Uint8Array([1, 2, 3, 4, 5]);
    const buf = zipBytes([
      { name: "第 1 题.png", data: a },
      { name: "b.png", data: b },
    ]);
    const v = new DataView(buf.buffer);
    expect(v.getUint32(0, true)).toBe(0x04034b50);
    const end = buf.length - 22;
    expect(v.getUint32(end, true)).toBe(0x06054b50);
    expect(v.getUint16(end + 10, true)).toBe(2);
    const cenOff = v.getUint32(end + 16, true);
    expect(v.getUint32(cenOff, true)).toBe(0x02014b50);
    // 第二个文件的本地头位置
    const n1 = new TextEncoder().encode("第 1 题.png").length;
    const second = v.getUint32(cenOff + 46 + n1 + 42, true);
    expect(v.getUint32(second, true)).toBe(0x04034b50);
  });
});
