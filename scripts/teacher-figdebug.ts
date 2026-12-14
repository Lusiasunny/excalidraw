// 调试：数学图程序（真模型），打印每次写的程序和检查错误
/* eslint-disable no-console */
import recorded from "../board-core/lesson/__fixtures__/recognized.json";
import { buildFigure } from "../board-core/figure/index.js";
import { callModels, teacherEndpoint } from "../api/_lib/teacher/models.js";
import {
  figureFixPrompt,
  mathFigurePrompt,
} from "../api/_lib/teacher/prompts.js";

const ep = teacherEndpoint()!;
const [id, solved, model = "glm-4.7"] = process.argv
  .slice(2)
  .filter((a) => a !== "--");
const rec = (recorded as any)[id];
let messages: any[] = [
  { role: "user", content: mathFigurePrompt(rec, solved) },
];
for (let i = 0; i < 2; i++) {
  const r = await callModels(ep, [{ model, thinking: false }], messages, {
    deadline: Date.now() + 60000,
    timeoutMs: 50000,
    maxTokens: 2048,
    temperature: 0.1,
  });
  const fig = buildFigure(r.content.trim(), {
    labels: (rec.figure?.labels ?? []).map((l: any) => l.text),
  });
  console.log(
    `--- 第${i + 1}次 ${r.ms}ms\n${r.content.trim()}\n错误：${JSON.stringify(
      fig.errors,
    )}`,
  );
  if (!fig.errors.length) {
    break;
  }
  messages = [
    ...messages,
    { role: "assistant", content: r.content },
    { role: "user", content: figureFixPrompt(fig.errors) },
  ];
}
