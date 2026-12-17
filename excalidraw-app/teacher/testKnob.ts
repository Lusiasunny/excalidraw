/**
 * 自动化测试用的快进：localStorage 里设了 teacher:testSpeed（2–50）时，所有等待和动画按这个倍数加快、
 * 不出声音，并把白板和播放器挂到 window.__teacher 上给测试脚本看。没设时是 1，页面行为不变。
 */
export const TIME_SCALE = (() => {
  try {
    const v = Number(window.localStorage.getItem("teacher:testSpeed"));
    return v >= 2 && v <= 50 ? v : 1;
  } catch {
    return 1;
  }
})();

export const TESTING = TIME_SCALE > 1;

/**
 * 测声音用（localStorage 的 teacher:testVoice）：测试时默认不出声；设成 wasm 时照常出声，并且直接用第 2 层（本地模型），
 * 设成 real 时按真实的三层走。没设时是空的。
 */
export const TEST_VOICE = (() => {
  try {
    const v = window.localStorage.getItem("teacher:testVoice");
    return TESTING && (v === "wasm" || v === "real") ? v : "";
  } catch {
    return "";
  }
})();
