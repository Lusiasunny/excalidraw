# 第 7 项：两个 agent 合作一款字体（Pebble）

本目录是本机工作目录 `~/fontlab` 做完后的副本。两个 agent 都是 `claude -p` 会话，规矩全在 [AGENTS.md](AGENTS.md)。

- **字体 agent** 只在本机干活：设计原创字体，写 `progress.jsonl`（designing / ready / ack）。
- **发布 agent** 读到 ready 后经 MCP 上线：`font_list` → `font_publish` → `curl -X PUT` 上传 → 在白板 `fonts` 上写一行 → 往 `inbox.md` 留言。
- 字体 agent 下一轮开工先 ack 新留言。

## 文件

| 文件 | 是什么 |
| --- | --- |
| `AGENTS.md` | 两个 agent 的约定：谁写哪个文件、只追加、发出去的文件永不覆盖、时间用 `date -u`、发布的三件事各自查重 |
| `build.py` | 一条命令生成字体：骨架笔画 → skia-pathops 扩笔 → union 成无交叠轮廓 → Cu2Qu 转二次曲线 → TTF + WOFF2。版本已 ready 就拒绝再写 dist/ |
| `src/check.py` | 自检 1、2、4：cmap 覆盖、nonzero/evenodd 逐像素比较、fontTools 重开 woff2；另导出 `preview/advances.json` |
| `preview/shot.mjs` | 自检 3：Chromium 截样张，并用 canvas 量字宽对照 hmtx（对不上说明掉回了系统字体） |
| `src/log.py` | 写 `progress.jsonl` 的小工具（时间取系统 UTC） |
| `launch.sh` | `sh launch.sh font N`：字体 agent 第 N 轮，接着上一轮的会话。`sh launch.sh publish N`：发布 agent，每次都是新会话 |
| `prompts/` | 每轮的题目 |
| `progress.jsonl` / `inbox.md` | 这次真实跑下来的记录（没有手改） |
| `dist/` | 已上线的 0.1、0.2 |
| `evidence/` | 正式站白板截图 |

## 怎么跑

```sh
cd ~/fontlab
uv run --python 3.12 --with fonttools --with brotli --with skia-pathops python build.py
uv run --python 3.12 --with fonttools --with brotli --with skia-python --with numpy python src/check.py 0.2
node preview/shot.mjs 0.2
```

发布 agent 的 MCP 地址和钥匙放在 `~/.config/openlabs/fontlab-publisher.env`（权限 600，不进 Git）。`launch.sh` 在启动时生成一个临时的 600 配置文件，结束时删掉；钥匙不导出到 agent 的 shell。

## 这次的运行记录（正式站 lusiasunny.builder.openlabs.live）

| 运行 | 做了什么 | 工具调用 |
| --- | --- | --- |
| font 1 | 设计 Pebble 0.1（68 个字），四项自检全过，写 ready | Bash 33、Edit 20、Read 12、Write 6 |
| publish 1 | 0.1 上传成功，但 `font_list` 读不出来，第二次 `font_publish` 报内部错误：查出 Upstash 的 HGETALL 返回数组，服务端没处理（已修，提交 b41f015c）。这一轮没写白板、没留言 | font_list 4、font_publish 2、curl PUT 1、board_read 1 |
| publish 2 | 修好后重跑：0.1 已上线就不再上传，只补写白板一行和留言 M1（三件事各自查重，所以能自愈） | font_list 1、board_read 2、board_write 1 |
| 人工评审 | inbox 里留言 M2：大写 I 和小写 l 分不清；缺 `: ; ' " ( ) / & @ # _ + =` | — |
| font 2 | 先 ack M1、M2，再出 0.2：l、t 的尾巴加长，补 13 个符号（共 81 个字），写 ready | Bash 22、Edit 18、Read 14 |
| publish 3 | 0.2 上线，**编号仍是 1001**；白板写一行；留言 M3 | font_list 2、font_publish 1、curl PUT 1、board_write 1 |
| publish 4 | 三件事都做过了，什么都不做 | 只有 font_list 1、board_read 1，外加 grep inbox |
| font 3 | ack M3，不出新版本 | Read 1、Grep 2、Bash 1 |

核对：

- 正式站 `/api/font?family=Pebble&v=0.1` 和 `&v=0.2` 下载回来的 sha256，和 ready 记录一致。
- 从本目录的 `build.py` 重新构建 0.2，sha256 逐字节相同。

## 截图

- `evidence/prod-before-0.1.png`：白板 fonts 上只有 0.1 那一行。
- `evidence/prod-after-0.2.png`：0.2 上线后。页面只请求了 `v=0.2`，所以用 0.1 时写的那一行也换成了 0.2 的字形。
- `evidence/prod-compare-line1.png`：同一行文字前后放大对比，t、l 的尾巴变长了。

## 说明

- 编号从 1001 开始：Excalidraw 把 1000 用作 emoji 的后备字体，避开它。
- 正式发布前先在本机内存版 API 上空跑过一遍（`~/fontlab-dry`），发现代理会拦 127.0.0.1，于是在 `launch.sh` 里设了 `NO_PROXY`。
- 发布 agent 用的是现有的 MCP 钥匙 `claude`。单独给它一把 `fontpub` 钥匙要改 Vercel 的 MCP_KEYS，还没做。
