#!/bin/sh
# 开一轮 agent（无界面的 Claude Code，claude -p）。
#   sh ~/fontlab/launch.sh font 1      字体 agent 第 1 轮：新会话，题目 prompts/font-1.md
#   sh ~/fontlab/launch.sh font 2      字体 agent 第 2 轮：接着上一轮的会话（--resume），题目 prompts/font-2.md
#   sh ~/fontlab/launch.sh publish 3   发布 agent 第 3 次运行：每次都是新会话，题目 prompts/publish.md
#                                      连哪个 MCP 由 ~/.config/openlabs/fontlab-publisher.env 的 BOARD_MCP_URL 决定
# 日志：logs/<角色>-<轮次>.jsonl（stream-json，最后一行有 session_id）。
set -eu
ROLE="$1"
N="$2"
LAB="${FONTLAB:-$HOME/fontlab}"   # 演练时用 FONTLAB=~/fontlab-dry 指向一份副本
cd "$LAB"
LOG="$LAB/logs/$ROLE-$N.jsonl"
[ -e "$LOG" ] && { echo "已经有 $LOG，换一个轮次号" >&2; exit 2; }

COMMON_TOOLS='Read Edit Write Glob Grep Bash(date:*) Bash(cat:*) Bash(ls:*) Bash(wc:*) Bash(head:*) Bash(tail:*) Bash(grep:*) Bash(shasum:*) Bash(printf:*) Bash(echo:*)'

case "$ROLE" in
  font)
    PROMPT_FILE="$LAB/prompts/font-$N.md"
    RESUME=""
    if [ "$N" -gt 1 ]; then
      PREV="$LAB/logs/font-$((N - 1)).jsonl"
      SID=$(grep -o '"session_id":"[^"]*"' "$PREV" | tail -1 | cut -d'"' -f4)
      [ -n "$SID" ] || { echo "在 $PREV 里找不到 session_id" >&2; exit 2; }
      RESUME="--resume $SID"
    fi
    # shellcheck disable=SC2086
    exec claude -p "$(cat "$PROMPT_FILE")" $RESUME \
      --permission-mode acceptEdits \
      --allowedTools $COMMON_TOOLS 'Bash(uv:*)' 'Bash(node:*)' 'Bash(mkdir:*)' 'Bash(python3:*)' \
      --output-format stream-json --verbose \
      > "$LOG" 2> "$LAB/logs/$ROLE-$N.err"
    ;;
  publish)
    # 密钥只在这个脚本的 shell 变量里（不 export，agent 的命令读不到），
    # 临时写进一个 600 的 MCP 配置文件交给 claude，运行结束就删掉。
    . "${PUBLISHER_ENV:-$HOME/.config/openlabs/fontlab-publisher.env}"
    CFG=$(mktemp "$HOME/.config/openlabs/fontlab-mcp.XXXXXX")
    trap 'rm -f "$CFG"' EXIT INT TERM
    chmod 600 "$CFG"
    printf '{"mcpServers":{"board":{"type":"http","url":"%s","headers":{"Authorization":"Bearer %s"}}}}\n' \
      "$BOARD_MCP_URL" "$BOARD_MCP_KEY" > "$CFG"
    unset BOARD_MCP_KEY
    # 本机终端设了代理：连本机（演练用的 127.0.0.1）不能走代理，否则 MCP 拿到的是代理的 502
    NO_PROXY="127.0.0.1,localhost${NO_PROXY:+,$NO_PROXY}"
    no_proxy="$NO_PROXY"
    export NO_PROXY no_proxy
    # shellcheck disable=SC2086
    claude -p "$(cat "$LAB/prompts/publish.md")" \
      --permission-mode acceptEdits \
      --strict-mcp-config --mcp-config "$CFG" \
      --allowedTools $COMMON_TOOLS 'Bash(curl:*)' \
        mcp__board__font_list mcp__board__font_publish mcp__board__board_read mcp__board__board_write \
      --output-format stream-json --verbose \
      > "$LOG" 2> "$LAB/logs/$ROLE-$N.err"
    ;;
  *) echo "用法：sh launch.sh font <轮次> | publish <轮次>" >&2; exit 2 ;;
esac
