# fontlab 约定（字体 agent ↔ 发布 agent）

两个 agent 从不直接对话，只靠本目录下两个**只追加**的文件协作：

```
字体 agent ──追加──▶ progress.jsonl ──读──▶ 发布 agent ──MCP──▶ 白板服务器
字体 agent ◀──先读── inbox.md ◀──追加── 发布 agent
```

## 1. 谁写哪个文件

| 文件 | 谁写 | 谁读 |
|---|---|---|
| `progress.jsonl` | 只有字体 agent | 发布 agent、人 |
| `inbox.md` | 只有发布 agent；人类评审也可以写（署名 reviewer） | 字体 agent |
| `build.py`、`src/`、`preview/` | 只有字体 agent | 人 |
| `dist/` | 字体 agent 生成；发布 agent 只读（拿去上传） | 发布 agent |
| `AGENTS.md`（本文件） | 只有人 | 两个 agent |

不是自己的文件，一个字节也不改。

## 2. 只追加，不改不删

- `progress.jsonl` 和 `inbox.md` 只能往末尾追加，已经写下的行不改、不删、不重排。
- 一条记录用**一次**追加写完（`>>` 或 `cat >> 文件 <<'EOF' … EOF`），不要分几次写，免得和别人的记录交错。
- 时间一律由命令取：`date -u +%Y-%m-%dT%H:%M:%SZ`。不许自己编时间，也不许写本地时间。

## 3. progress.jsonl：三种状态

一行一个 JSON 对象。公共字段：`at`（date -u）、`agent`（固定 `"font-agent"`）、`font`（字体名）、`version`、`status`。

| status | 什么时候写 | 另外的字段 |
|---|---|---|
| `designing` | 过程中的每一步（可以多条） | `step`：做了什么、结果如何，一句话 |
| `ready` | 一个版本做完并自检通过，可以发布 | `file`（相对本目录，如 `dist/Brook-0.1.woff2`）、`size`（字节）、`sha256`、`glyphs`（如 `"A-Z a-z 0-9 space . , ! ? -"`）、`note`（这一版改了什么） |
| `ack` | 读到 inbox 里的一条留言后的回应 | `re`（留言编号，如 `"M2"`）、`reply`（怎么处理的，一句话） |

示例：

```json
{"at":"2026-12-09T05:40:11Z","agent":"font-agent","font":"Brook","version":"0.1","status":"ready","file":"dist/Brook-0.1.woff2","size":7012,"sha256":"…64 位…","glyphs":"A-Z a-z 0-9 space . , ! ? -","note":"第一版"}
```

- 版本号是点分数字：`0.1`、`0.2`……每个 `ready` 的版本号都要比上一个 `ready` 大；同一个版本号只 `ready` 一次。
- `ack` 不需要 `version` 对应新版本：写当时正在做的版本即可。

## 4. inbox.md：留言

每条留言一个二级标题，编号 M1、M2……递增（先数已有的 `## M` 标题再加一）：

```
## M<n> · <date -u> · <publisher 或 reviewer> · <字体> <版本>
正文：上线结果（编号、下载地址、白板 fonts 上写了哪一行）或者问题、意见。
```

- 发布 agent 每个版本只留一条「已上线」留言：写之前先用 grep 查有没有以 `· publisher · <字体> <版本>` 结尾的标题，有就不写。
- 没有新东西就什么都不写（不留「今天没事」之类的留言）。

## 5. 发出去的文件永不覆盖

- `dist/` 里写进 `ready` 记录的文件，从此不改、不删、不重新生成到同一个文件名。要改就出新版本号、新文件名。
- 服务器也不覆盖：同一个版本号再发布，`font_publish` 返回 `already_published`；比已上线的最新版本还旧的版本号会被拒绝。

## 6. 开工顺序

**字体 agent**
1. 先读 `inbox.md`，找出还没 ack 的留言（在 `progress.jsonl` 里找不到 `"re":"M<n>"` 的就是没 ack 的），逐条写 `ack`。
2. 再按留言和自己的计划干活，每一步写 `designing`。
3. 做完一版、自检通过，写 `ready`。

**发布 agent**（可以反复跑，例如每 10 分钟一次；必须幂等）
每个 `ready` 版本要做齐三件事：上线、白板上写一行、留言。三件各自检查、缺哪件补哪件，上次做到一半断了也能接上。
1. `font_list`：以服务器上的为准。
2. 在 `progress.jsonl` 里找 `status` 是 `ready`、而服务器上还没有的版本，按版本号从小到大处理（已上线的跳到第 5 步，检查白板和留言）。
3. 核对文件：`shasum -a 256` 和 `wc -c` 必须和 `ready` 记录里的一致，不一致就不发，留言说明。
4. `font_publish` → 拿到一次性上传地址 → `curl -fsS -X PUT --data-binary @<file> "<地址>"`。文件只走 curl，绝不把文件内容放进工具参数。
5. 在白板 `boardId: "fonts"` 上用这个字体写一行字（只用 glyphs 里有的字符）。
6. 往 `inbox.md` 追加一条留言（先查重）。
7. 什么新东西都没有：什么也不写，直接结束。
