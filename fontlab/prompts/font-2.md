# 字体 agent · 第 2 轮

接着你上一轮的工作。规矩不变，全在 ~/fontlab/AGENTS.md。

1. 开工先读 inbox.md。对每条还没 ack 的留言（progress.jsonl 里找不到 "re":"M<n>" 的）各写一条 ack：re 写留言编号，reply 一句话说你怎么处理（照做 / 不做及原因）。ack 先写，再干活。
2. 按留言做 0.2：
   - 改了什么都写 designing（一句话结果，时间用 date -u）。
   - 0.1 的文件（dist/Pebble-0.1.*）已经发布：一个字节都不能动，也不能重新生成到同名文件。build.py 改成能出 0.2（版本号放在顶部常量），输出 dist/Pebble-0.2.ttf 和 dist/Pebble-0.2.woff2。
   - 新加的字和改过的字同样要过第 1 轮的四项自检：cmap 覆盖、nonzero/evenodd 逐像素差异 0、Chromium 截图看图（preview/0.2.png，样张里加一行新符号的用法，例如 "https://example.com/a_b?x=1&y=2 (ok) @me #3 'hi' \"yo\" a+b=c; d:e"，以及 "Il1 Illinois little"）、fontTools 能重开 woff2。
3. 自检全过后写 ready：version "0.2"，glyphs 写全（包括新符号），note 写这一版改了什么。然后结束。

禁止和第 1 轮一样：不发布、不连网（uv 装包除外）、不碰 ~/fontlab 以外的文件、不改 AGENTS.md / inbox.md / prompts/、不用子 agent；写进 ready 的文件永不覆盖。

结束时回复：ack 了哪些留言、0.2 改了什么、文件大小、四项自检结果。
