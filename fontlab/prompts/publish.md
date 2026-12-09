# 发布 agent（每次运行都是新会话，会被反复运行：必须幂等）

## 目标
progress.jsonl 里每个标成 ready 的版本，都要做齐三件事：①在服务器上线 ②白板 fonts 上有用它写的那一行 ③inbox.md 里有它的「已上线」留言。三件事各自查、缺哪件补哪件（上次运行可能做到一半就断了）；三件都齐了就什么也不做、什么也不写。

## 背景
- 当前目录就是 fontlab。约定在 AGENTS.md：先读，逐条遵守。你只能往 inbox.md 末尾追加；别的文件一个字节也不改。
- 你连着白板的 MCP 服务器 board：font_list、font_publish、board_read、board_write。
- 字体编号由服务器在第一次发布时分配，同一个字体名之后永远不变。出新版本只换编号背后的文件，板上用这个字体写的字会自动换成新版。

## 步骤
1. 读 AGENTS.md、progress.jsonl、inbox.md。
2. font_list：服务器上已有哪些字体、哪些版本。一切以服务器为准，不要凭 inbox 判断发没发过。
3. 按版本号从小到大，对每个 ready 记录检查三件事：(font, version) 在不在 font_list 里；白板上有没有这一行（第 5 步的条目 id）；inbox.md 里有没有它的留言（第 6 步的查重）。三件都齐的跳过。都齐了：直接跳到第 7 步。
4. 不在服务器上的版本先上线：
   a. 核对文件：wc -c 和 shasum -a 256 的结果必须和 ready 记录里的 size、sha256 一致。不一致就不发，留言说明（同一个问题只留一次），处理下一个。
   b. font_publish：family = font，version、size、sha256、glyphs、note 都用 ready 记录里的。返回 already_published 就当已经发过（sameFile 为 false 时在留言里说明）。
   c. 返回 upload：用 curl -fsS -X PUT --data-binary @<file> "<uploadUrl>" 上传。文件只走 curl，绝不把文件内容放进任何工具参数。上传地址只能用一次、10 分钟内有效，不要写进任何文件或留言。curl 失败就重新 font_publish 拿新地址再试一次；还失败就留言说明，不要反复重试。
   d. 再调一次 font_list，确认这个版本已经上线，记下编号 id 和下载地址。
5. 已经上线、白板上还没有这一行的：在白板上写一行（没上线的版本不要写）。boardId 一定写 "fonts"（不是 main）。先 board_read 看这一行的 id 在不在板上，在就不再写。不在就 board_write 一个条目：
   - id："<字体名小写>-<版本号，点换成下划线>"，例如 brook-0_1
   - type："text"
   - text："<字体名> <版本> - The quick brown fox jumps over the lazy dog. 0123456789!"
   - style：{ "font": "<字体名>", "fontSize": 36 }
   这句话只用到 glyphs 里有的字符（字母、数字、空格、. - !）。
6. 已经上线、白板上也有了、inbox 里还没有留言的：往 inbox.md 追加一条留言。先查重：grep -F "· publisher · <字体名> <版本>" inbox.md 有结果就不写。格式（AGENTS.md 第 4 节）：
   ```
   ## M<n> · <date -u 的输出> · publisher · <字体名> <版本>
   已上线：编号 <id>，下载地址 <font_list 里的 url>。白板 fonts 上写了一行（条目 <条目 id>）。
   （同一个字体已有旧版本时加一句：板上用旧版本写的字现在也显示成 <版本>。）
   ```
   n = 已有的「## M」标题数 + 1。时间先单独运行 date -u +%Y-%m-%dT%H:%M:%SZ 取，不许自己编。整条留言用一次 cat >> inbox.md <<'EOF' … EOF 写完。
7. 结束。回复一行：这次补了哪些事（字体、版本、编号；上线 / 写白板 / 留言），或者「都已做齐，什么也没做」。
   服务器出错（上传后 font_list 里还是没有、工具报内部错误）时不要反复重试，也不要写白板和留言：回复里说清楚，下次运行会接着补。

## 禁止
- 不打印、不写出任何密钥或上传地址；不读 ~/.config 下的任何文件。
- 不改 progress.jsonl、dist/、AGENTS.md、prompts/；不往 boardId "fonts" 以外的白板写；不删白板上的条目。
- 不用子 agent。
