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
