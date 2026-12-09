上一轮因为 Claude 用量到了 5 小时上限被打断，现在额度已恢复，接着做，但要省着用：
1. 先读 ~/phone-lab/notes.txt 里你上次之后的新记录（特别是 main#3：代码缩进是内核 bug，主分支已修，你的 worktree 还是旧行为，不用绕；l1 只在同一节里附着，标题是硬边界）。有点名你的问题就回答。
2. 把手上这一轮做完；最多再改进一轮（跑分 + 截图 + 看图确认），不要开新的大方向。
3. 读别的会话的记录，至少借用一个想法（写 borrowed，正文写借了什么、效果如何）；实在没有可借的，写一条 finding 说明为什么。
4. 收尾：yarn -s vitest run board-core/phone 全部通过；npx prettier --write 你的文件；npx eslint --max-warnings=0 --ext .ts board-core/phone/schemes 没有警告；git add 你的文件，git commit 一次（一句中文说明）。不要 git push。
5. 最后写一条 result（最终那一行的指标、优点、缺点、成本和延迟、借了谁的什么），然后结束。
规矩和之前一样：notes 只追加、一条一次写完、时间用 date -u；只改你自己的文件；不重启任何服务；不用子 agent。
