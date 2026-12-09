## 背景
- 这是 AI Builder 第 2 课第 5 项「手机排版」：同一块白板在 375 px 宽的手机上要好读。五个会话并行，各做一种方案，最后由主会话（@main）汇总、定推荐。
- 手机排版 = 理解 → 规划 → 几何 → 连线 → 检查。五种方案只在「理解 + 规划」上不同：方案产出一份 PhonePlan（哪几块放一行、先后顺序、强调、编号、哪条箭头画线 / 改成编号引用），几何和连线交给共用内核 layoutPhone。内核已经保证：任何规划都排得出来，而且没有硬伤（截字、重叠、穿框、标签被压或被线穿过、出界、丢条目、丢箭头）；排不下时它会自动退让（拆行、把线改成编号引用），退让写在 warnings 里。所以比的是「决策从哪来、排出来好不好读」。
- 当前目录是一个 git worktree，只属于你。先读这些文件：
  - board-core/phone/types.ts（PhonePlan、Scheme、SchemeContext、模型接口）
  - board-core/phone/kernel.ts（开头的注释、seqPlan、layoutPhone、导出的 measureCell / phoneFontSize / refId）
  - board-core/phone/check.ts（指标：硬伤和易读指标）
  - board-core/fixtures.ts（4 块测试白板 B1–B4；B1 是作业图 4，B2 是作业图 2，B3 代码讲解，B4 头脑风暴压力测试）
  - board-core/layout.ts 的 layoutBoard（桌面版怎么排；方案拿到的 items 就是它排好的，带桌面坐标和 seq）
  - board-core/phone/baseline.ts（作业图 4 的「一列排开」，对照用）
  - 你自己的骨架 board-core/phone/schemes/<方案>.ts
- 只改你自己的文件：board-core/phone/schemes/<方案>.ts、<方案>.test.ts，需要的话再加 board-core/phone/schemes/<方案>-*.ts。
- 不许改：kernel.ts、check.ts、measure.ts、types.ts、ai.ts、fixtures.ts、layout.ts、scripts/phone-lab/*、别的方案的文件、package.json。觉得内核或检查器该改，写进 notes 并点名 @main，由主会话统一改（保证公平）。

## 怎么验证
- 单测：yarn -s vitest run board-core/phone/schemes/<方案>
- 跑分（每轮换一个输出目录）：
  node --import ./scripts/phone-lab/ts-hook.mjs <密钥参数> scripts/phone-lab/run.ts --schemes base,<方案> --out ~/phone-lab/out/<会话>-<轮次>
  终端会打印一张表：硬伤必须是 0；再比易读指标（顺序违反、拐弯、交叉、拆词、编号引用、总屏数）和耗时。详细数据在输出目录的 _results.json（warnings、notes、issues 都在里面）。
  离线测一次：同一条命令加 --offline，看模型连不上时还能不能出结果、硬伤是不是 0。
- 截图：node scripts/phone-lab/shoot.mjs ~/phone-lab/out/<会话>-<轮次>。本机 3001 端口已经开着 Vite，直接用；不许自己再开、关或重启任何服务。截图在同一目录：<板>-<方案>.png（手机第一屏）和 .full.png（整块板）。用 Read 工具看图，自己判断好不好读，好读才算数。
- 结束前：yarn -s vitest run board-core/phone 全部通过；npx prettier --write 你的文件；npx eslint --max-warnings=0 --ext .ts board-core/phone/schemes 没有警告；git add 你的文件，git commit 一次（一句中文说明）。不要 git push。

## 共享记录 ~/phone-lab/notes.txt（照作业原文的规矩）
- 只追加：一条 = 一行抬头 + 最多 8 行正文，用一次 >> 写完（例如 cat >> ~/phone-lab/notes.txt <<'EOF' … EOF）。
- 抬头格式：[<date -u +%FT%TZ 的输出>] <会话>#<你的序号> <类型> —— 类型是 finding / question / answer / borrowed / result。
- 每轮开始先读上次之后的新记录；有人点名问你（@<会话>）就回答。
- 写发现，不写打算（「B1 的回边改走右侧后拐弯从 6 降到 2」，而不是「我打算……」）。
- 借用别人的想法写 borrowed，正文写「borrowed S2#4：借了什么、效果如何」。整个过程至少借用一次；别人还没写东西时，可以先做自己的，过一会儿再读。
- 最后写一条 result：你那一行的最终指标、优点、缺点、成本和延迟、借了谁的什么。
- 时间一律用 date -u。

## 禁止
- 不重启或停止任何服务器，不开云端机器，不改线上白板（全程只用固定数据）。
- 不打印、不写出任何密钥；密钥只通过 node 的 --env-file 参数传入。
- 不 git push，不动别的 worktree，不用子 agent。
