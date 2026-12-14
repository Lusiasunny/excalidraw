/**
 * 照片：上传前缩到长边 1600 像素的 JPEG（约 300 KB，Vercel 请求体上限 4.5 MB）；
 * 原照片只存在学生自己的浏览器里（IndexedDB），服务端识别完就丢（产品需求第 10 节「隐私」）。
 * 图退回到照片（figure.how = photo）或者「点开原照片」时从这里取。
 */
import { createStore, del, get, keys, set } from "idb-keyval";

const MAX_SIDE = 1600;
const KEEP = 30;

const loadImage = (url: string) =>
  new Promise<HTMLImageElement>((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("不是图片"));
    img.src = url;
  });

export const downscale = async (file: Blob): Promise<string> => {
  if (!file.type.startsWith("image/")) {
    throw new Error("请选一张图片");
  }
  const url = URL.createObjectURL(file);
  try {
    // 新浏览器按照片里的方向信息摆正（image-orientation: from-image 是默认值）
    const img = await loadImage(url);
    const w = img.naturalWidth;
    const h = img.naturalHeight;
    if (!w || !h) {
      throw new Error("图片打不开");
    }
    const k = Math.min(1, MAX_SIDE / Math.max(w, h));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(w * k);
    canvas.height = Math.round(h * k);
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/jpeg", 0.85);
  } finally {
    URL.revokeObjectURL(url);
  }
};

/** 粘贴板里的第一张图 */
export const imageFromPaste = (e: ClipboardEvent): File | null => {
  const items = e.clipboardData?.items;
  if (!items) {
    return null;
  }
  for (const it of Array.from(items)) {
    if (it.kind === "file" && it.type.startsWith("image/")) {
      return it.getAsFile();
    }
  }
  return null;
};

let store: ReturnType<typeof createStore> | null = null;
const photoStore = () => (store ??= createStore("teacher-photos", "photos"));

/** 存原照片（只留最近 KEEP 张） */
export const savePhoto = async (lessonId: string, dataUrl: string) => {
  try {
    await set(lessonId, { at: Date.now(), dataUrl }, photoStore());
    const all = (await keys(photoStore())) as string[];
    if (all.length > KEEP) {
      const withTime = await Promise.all(
        all.map(async (k) => ({
          k,
          at:
            ((await get(k, photoStore())) as { at: number } | undefined)?.at ??
            0,
        })),
      );
      withTime.sort((a, b) => a.at - b.at);
      await Promise.all(
        withTime.slice(0, all.length - KEEP).map((x) => del(x.k, photoStore())),
      );
    }
  } catch {
    // 隐私模式下没有 IndexedDB：不存
  }
};

export const loadPhoto = async (lessonId: string): Promise<string | null> => {
  try {
    const v = (await get(lessonId, photoStore())) as
      | { dataUrl: string }
      | undefined;
    return v?.dataUrl ?? null;
  } catch {
    return null;
  }
};

/** 图片的宽高 */
export const imageSize = async (dataUrl: string) => {
  const img = await loadImage(dataUrl);
  return { w: img.naturalWidth, h: img.naturalHeight };
};
