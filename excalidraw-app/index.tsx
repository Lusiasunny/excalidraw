import { lazy, StrictMode, Suspense } from "react";
import { createRoot } from "react-dom/client";
import { registerSW } from "virtual:pwa-register";

import "../excalidraw-app/sentry";

import ExcalidrawApp from "./App";
import { APP_ROUTES } from "./app_routes";

// AI 讲题：只在 /teacher 上按需加载，其他路径不下载这部分代码
const TeacherApp = lazy(() => import("./teacher/TeacherApp"));
const isTeacher =
  window.location.pathname.replace(/\/+$/, "") === APP_ROUTES.teacher;

// the entry's JavaScript and CSS loaded and ran (`scripts/stats/perf.mjs`)
performance.mark("excalidraw:app-start");

window.__EXCALIDRAW_SHA__ = import.meta.env.VITE_APP_GIT_SHA;
const rootElement = document.getElementById("root")!;
const root = createRoot(rootElement);
registerSW();
root.render(
  <StrictMode>
    {isTeacher ? (
      <Suspense fallback={null}>
        <TeacherApp />
      </Suspense>
    ) : (
      <ExcalidrawApp />
    )}
  </StrictMode>,
);
