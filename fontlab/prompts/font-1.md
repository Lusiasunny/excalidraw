# 字体 agent · 第 1 轮

## 目标
在 ~/fontlab 里从零设计一款原创字体，做出第一个可以发布的版本 0.1。
- 字符：A–Z、a–z、0–9，加上 空格 . , ! ? -（ready 里的 glyphs 写成 "A-Z a-z 0-9 space . , ! ? -"）。
- 名字自己起：一个英文单词，字母开头，不要用 Sprout（作业参考实现用过）。
- 输出：dist/<名字>-0.1.ttf 和 dist/<名字>-0.1.woff2。

## 背景
- 你是「字体 agent」。另一个「发布 agent」会读 progress.jsonl，把标成 ready 的版本发布到白板服务器，在白板上用它写一行字，再往 inbox.md 给你留言。你们从不直接对话。
- 约定写在 ~/fontlab/AGENTS.md，必须逐条遵守：谁写哪个文件、只追加、三种状态、发出去的文件永不覆盖、时间一律用 date -u。先读它。
- 白板是 Excalidraw，在浏览器里用 @font-face 加载 woff2，按非零环绕规则（nonzero）填充。

## 做法
- 每个字写成骨架笔画（中心线：直线段、圆弧或贝塞尔曲线），按笔宽扩成轮廓（skia-pathops 的 Path.stroke，圆头圆角），再把一个字的所有笔画用 pathops 合并（union），得到互不交叠、方向一致的轮廓。
- 字体名、度量（UPM 1000、大写高、x 高、上伸、下伸、笔宽、字距）写成 build.py 顶部的常量。
- 原创：不描摹、不导入、不读取任何现有字体文件的轮廓。
- 一条命令从头生成，可重复：
  uv run --python 3.12 --with fonttools --with brotli --with skia-pathops python build.py
  需要别的包也用 --with 加（例如栅格化自检用的 pillow 或 skia-python）。不 pip install，不碰系统 Python。
- TrueType 的 glyf 表只能放二次曲线：Path.stroke 出来的三次曲线要用 fontTools 的 Cu2QuPen 转，或者改出 CFF 轮廓（T2CharStringPen）。选一种，写进一条 designing。
- name 表里的 family 就是这个名字；版本写进 head.fontRevision 和 name ID 5。

## 参考实现踩过的坑（必须避开）
- 笔画交叠的地方全是白色小洞：笔画轮廓方向相反，浏览器按 nonzero 填充；而 agent 自己的预览用的是另一种画法，看着没问题。所以自检必须用浏览器的规则，最好直接在 Chromium 里看。
- S 画坏了；小写 e、f 不像。这几个字重点检查。
- agent 自己编时间（写成 00:00:00Z）。时间只能从 date -u 取。

## 自检（四项全部通过才写 ready）
1. cmap 覆盖 glyphs 里的每个字符；除空格外每个字都有轮廓；字宽合理。
2. 每个字栅格化两次，一次 nonzero、一次 evenodd，逐像素比较：差异应为 0（说明没有交叠的轮廓，浏览器里不会出洞）。结果数字写进一条 designing。
3. 在 Chromium 里看：写 preview/specimen.html，用 @font-face 加载 dist 里的 woff2，内容包括全部字符、"The quick brown fox jumps over the lazy dog."、"THE QUICK BROWN FOX JUMPS OVER THE LAZY DOG!"、"0123456789"，96px 和 20px 各一份。用 playwright 截图到 preview/<版本>.png（~/fontlab/node_modules 里有 playwright 和下载好的 Chromium：import { chromium } from "playwright"）。用 Read 工具看图，自己判断：没有洞、没有缺字（缺的字会掉回系统字体，样子明显不同）、字距均匀、每个字都认得出。不满意就改，改完重新截图再看，至少改一轮。
4. fontTools 能重新打开 woff2；文件不超过 1 MB（应该只有几十 KB）。

## 记录（progress.jsonl，规矩见 AGENTS.md）
- 开工先读 inbox.md（第 1 轮应该只有标题行）。
- 每个有结果的步骤写一条 designing：一句话写结果，不写打算。例如「度量定了：UPM 1000、大写 700、x 高 500、笔宽 84」「A–Z 骨架写完，union 后 nonzero/evenodd 差异 0 像素」「Chromium 样张：R 的腿和碗挤在一起，把腿的起点右移了 30」。
- 一条记录一次追加写完，时间用 date -u。可以写个小脚本（log.sh 或 log.py，时间在脚本里调 date -u 取）。
- 最后写 ready：file、size（wc -c）、sha256（shasum -a 256）、glyphs、note。然后结束。

## 禁止
- 不发布、不上传、不连网（uv 装包除外）；不碰 ~/fontlab 以外的文件；不改 AGENTS.md、inbox.md、prompts/；不用子 agent。
- 写进 ready 的文件以后永不覆盖、永不删除。

## 结束时回复
字体名、版本、文件大小、四项自检的结果、你自己最不满意的三个字。
