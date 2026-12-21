/**
 * 第 7 条：网页登录（账号 + 密码）。登录凭证是服务器发的 HttpOnly cookie，页面读不到也不存；
 * 页面只记「现在登录的是谁」：打开页面问一次 /api/auth?route=me，任何接口回 401 就当已经退出。
 * 对话框、VS Code 元素、白板同步都订阅这里的变化：登录了就连上、刷新白板；退出了就请人登录。
 * 以前的访问口令（…/#key=口令、浏览器记住的口令）不再使用，打开页面时清掉。
 */
type Listener = () => void;

/** undefined = 还没问过服务器 */
let current: string | null | undefined;
const listeners = new Set<Listener>();
const dialogListeners = new Set<Listener>();

const set = (value: string | null) => {
  if (value !== current) {
    current = value;
    listeners.forEach((l) => l());
  }
};

export const accountName = () => current ?? null;
export const accountKnown = () => current !== undefined;
export const isLoggedIn = () => !!current;

export const onAccountChange = (listener: Listener) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

/** 问服务器现在登录的是谁（打开页面时调一次） */
export const refreshAccount = async () => {
  try {
    const res = await fetch("/api/auth?route=me", { cache: "no-store" });
    if (res.ok) {
      const data = (await res.json()) as { name?: string };
      set(data.name ?? null);
    } else if (res.status === 401) {
      set(null);
    } else if (current === undefined) {
      set(null);
    }
  } catch {
    // 断网：先当没登录，接口能用之后再登录
    if (current === undefined) {
      set(null);
    }
  }
};

export const login = async (name: string, password: string) => {
  const res = await fetch("/api/auth?route=login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name, password }),
  });
  const data = (await res.json().catch(() => ({}))) as {
    name?: string;
    message?: string;
  };
  if (!res.ok || !data.name) {
    throw new Error(data.message || `登录失败（${res.status}），请稍后再试`);
  }
  set(data.name);
  return data.name;
};

export const logout = async () => {
  await fetch("/api/auth?route=logout", { method: "POST" }).catch(
    () => undefined,
  );
  set(null);
};

/** 接口回了 401（登录过期、被停用） */
export const markLoggedOut = () => set(null);

/** 叫出登录框（App 里只放一个 LoginDialog） */
export const openLogin = () => dialogListeners.forEach((l) => l());

export const onOpenLogin = (listener: Listener) => {
  dialogListeners.add(listener);
  return () => {
    dialogListeners.delete(listener);
  };
};

/** 清掉以前的访问口令：浏览器记住的、地址栏里的 #key=… */
export const forgetOldAccessKey = () => {
  try {
    localStorage.removeItem("excalidraw-vscode-access-key");
  } catch {
    // ignore
  }
  if (/^#key=/.test(window.location.hash)) {
    window.history.replaceState(
      window.history.state,
      "",
      window.location.pathname + window.location.search,
    );
  }
};

/** 测试用：直接设成「已登录 / 没登录」 */
export const setAccountForTests = (name: string | null | undefined) => {
  if (name === undefined) {
    current = undefined;
    return;
  }
  set(name);
};
