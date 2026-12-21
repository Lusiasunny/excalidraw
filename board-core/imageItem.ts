/**
 * 图片条目（第 9 条：程序画出的图）的显示大小，服务端排版、手机排版、浏览器共用。
 * 规则：按原始宽高比，宽不超过格子、也不超过 IMAGE_MAX_W，高不超过 IMAGE_MAX_H；只缩小不放大。
 */
import type { ItemImage } from "./types.js";

export const IMAGE_MAX_W = 520;
export const IMAGE_MAX_H = 420;
/** 再窄就看不清了 */
export const IMAGE_MIN_W = 120;

export const imageSize = (image: ItemImage | undefined, maxW: number) => {
  const w0 = Math.max(1, image?.w ?? IMAGE_MIN_W);
  const h0 = Math.max(1, image?.h ?? IMAGE_MIN_W);
  const s = Math.min(1, IMAGE_MAX_W / w0, IMAGE_MAX_H / h0, maxW / w0);
  return {
    w: Math.max(1, Math.round(w0 * s)),
    h: Math.max(1, Math.round(h0 * s)),
  };
};

/** PNG / JPEG / GIF 文件头 → 格式和像素宽高；认不出返回 null */
export const sniffImage = (
  bytes: Uint8Array,
): Pick<ItemImage, "mime" | "w" | "h"> | null => {
  const u16be = (i: number) => (bytes[i] << 8) | bytes[i + 1];
  const u32be = (i: number) =>
    ((bytes[i] << 24) >>> 0) + (bytes[i + 1] << 16) + u16be(i + 2);
  if (
    bytes.length >= 24 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    return { mime: "image/png", w: u32be(16), h: u32be(20) };
  }
  if (
    bytes.length >= 10 &&
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46
  ) {
    return {
      mime: "image/gif",
      w: bytes[6] | (bytes[7] << 8),
      h: bytes[8] | (bytes[9] << 8),
    };
  }
  if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    // 找 SOF0–SOF15（不含 DHT C4、JPG C8、DAC CC）里的高和宽
    let i = 2;
    while (i + 9 < bytes.length) {
      if (bytes[i] !== 0xff) {
        i++;
        continue;
      }
      const marker = bytes[i + 1];
      if (
        marker === 0xd8 ||
        marker === 0x01 ||
        (marker >= 0xd0 && marker <= 0xd7)
      ) {
        i += 2;
        continue;
      }
      const len = u16be(i + 2);
      if (
        marker >= 0xc0 &&
        marker <= 0xcf &&
        marker !== 0xc4 &&
        marker !== 0xc8 &&
        marker !== 0xcc
      ) {
        return { mime: "image/jpeg", h: u16be(i + 5), w: u16be(i + 7) };
      }
      i += 2 + len;
    }
  }
  return null;
};
