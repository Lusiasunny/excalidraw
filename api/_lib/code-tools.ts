/**
 * 在云端机器上写代码、打开文件、跑代码（第 2 课第 3、4 项）。
 *
 * 每个工具尽量只用一次 exec（exec 的开销约 0.7 秒，和命令本身跑多久无关）：
 * - code_write：内容 gzip + base64 放进命令里，先写临时文件再 mv（不会留下半个文件），顺手打开。
 *   超过一次 exec 的长度上限（约 2 万字符）就分块追加，最后一次才解码、mv。
 * - code_open：VS Code 每个窗口有一个 IPC 套接字，按新旧顺序找第一个连得上的，
 *   用官方的 `code-server --reuse-window` 打开；都连不上说明 VS Code 没开着，如实告诉模型。
 * - code_run：危险命令闸门（只看文本，不开机）→ CPU 闸门 → 确认 tmux 会话 → 往 VS Code 终端（tmux 会话 main）里敲命令 →
 *   在机器上每 0.1 秒查结束标记，最多等 25 秒 → 返回最后 16 KB 输出和退出码。
 *   终端正在跑别的程序（比如 http.server）时开一个新的 tmux 窗口，不打进那个程序。
 *   跑完了顺便列出这次新出现的图片（第 9 条：带 boardId 时 server.ts 取回来放上白板，见 run-board.ts）。
 *
 * 路径一律限定在 ~/project 里：拒绝绝对路径和 ..，在机器上再用 realpath 查一遍（防符号链接）。
 */
import { createHash, randomBytes } from "node:crypto";
import { gzipSync } from "node:zlib";

import { BlockedError, CPU_GATE, ToolError, commandGate } from "./hooks.js";
import {
  APPLY_DEFAULTS,
  CS_DIR,
  CS_PORT,
  ENSURE_TMUX,
  TMUX_SESSION,
  exec,
  sandboxStatus,
} from "./sandbox.js";

/** 一次 exec 的命令最多约 2 万字符（实测），留出脚本本身的余量 */
const INLINE_PAYLOAD = 15_000;
const CHUNK_PAYLOAD = 18_000;
export const MAX_FILE_CHARS = 512_000;
/** 返回给模型的输出只留最后这么多字节，完整日志留在机器上 */
const TAIL_BYTES = 16_384;
export const MAX_WAIT_SEC = 25;
/** 运行记录只保留最近这么多次 */
const KEEP_RUNS = 200;
/** 停机时自动开机，最多等这么久 */
const START_BUDGET_MS = 50_000;

const startOpts = () => ({
  startIfStopped: { deadline: Date.now() + START_BUDGET_MS },
});

/** 单引号包起来给 shell：里面的单引号写成 '\'' */
export const shq = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

const newId = (prefix: string) =>
  `${prefix}${Date.now().toString(36)}${randomBytes(3).toString("hex")}`;

/**
 * 把模型给的路径变成 ~/project 下的相对路径。
 * 接受 "fib.py"、"src/app.py"、"~/project/fib.py"；拒绝绝对路径、..、空路径。
 */
export const projectPath = (input: string) => {
  let s = input.trim().replace(/\\/g, "/");
  s = s.replace(/^~\/project(\/|$)/, "");
  if (!s || s.length > 255 || s.includes("\0")) {
    throw new ToolError(
      "路径为空或太长。用 ~/project 里的相对路径，例如 fib.py 或 src/app.py",
    );
  }
  if (s.startsWith("/") || s.startsWith("~")) {
    throw new ToolError(
      `不能用绝对路径（${input}）：只能写 ~/project 里的文件，用相对路径，例如 fib.py 或 src/app.py`,
    );
  }
  const parts = s.split("/").filter((p) => p && p !== ".");
  if (!parts.length) {
    throw new ToolError("路径指向的是 ~/project 本身，要给一个文件名");
  }
  if (parts.includes("..")) {
    throw new ToolError(
      `路径里不能有 ..（${input}）：只能写 ~/project 里的文件`,
    );
  }
  return parts.join("/");
};

/** 在机器上：P=绝对路径，并确认真实路径（解开符号链接后）仍在 ~/project 里 */
const resolveOnMachine = (rel: string) => `
mkdir -p "$HOME/project" "$HOME/.mcp-runs"
B=$(realpath -m "$HOME/project")
R=$(realpath -m "$B/"${shq(rel)})
case "$R" in "$B/"*) ;; *) echo PATH_OUTSIDE; exit 5;; esac
`;

/**
 * 找一个开着的 VS Code 窗口，在里面打开 $R。
 * 连不上的旧套接字（窗口早就关了）顺手删掉，下次不用再试。
 */
const OPEN_IN_EDITOR = `
S=$(python3 - <<'PY'
import glob, os, socket
socks = sorted(glob.glob("/tmp/vscode-ipc-*.sock"), key=lambda p: os.path.getmtime(p), reverse=True)
for p in socks:
    s = socket.socket(socket.AF_UNIX)
    s.settimeout(0.3)
    try:
        s.connect(p)
        print(p)
        break
    except (ConnectionRefusedError, FileNotFoundError):
        try:
            os.unlink(p)
        except OSError:
            pass
    except OSError:
        pass
    finally:
        s.close()
PY
)
if [ -n "$S" ] && curl -fs -o /dev/null --max-time 2 http://127.0.0.1:${CS_PORT}/healthz; then
  if VSCODE_IPC_HOOK_CLI="$S" timeout 10 "${CS_DIR}/bin/code-server" --reuse-window "$R" >/dev/null 2>&1; then echo OPEN=opened; else echo OPEN=failed; fi
else
  echo OPEN=no_window
fi
`;

const openMessage = (out: string) => {
  if (out.includes("OPEN=opened")) {
    return { opened: true, note: "已在 VS Code 里打开" };
  }
  if (out.includes("OPEN=failed")) {
    return {
      opened: false,
      note: "文件已保存，但在 VS Code 里打开失败；在左侧文件树里点它就能看到",
    };
  }
  return {
    opened: false,
    note: "文件已保存。VS Code 现在没开着：点白板上的 VS Code 打开后，在 project 文件夹里就能看到",
  };
};

const lineValue = (out: string, key: string) =>
  out.match(new RegExp(`^${key}=(.*)$`, "m"))?.[1]?.trim();

// ---------------------------------------------------------------- code_write

export const codeWrite = async (args: {
  path: string;
  content: string;
  open?: boolean;
}) => {
  const rel = projectPath(args.path);
  if (args.content.length > MAX_FILE_CHARS) {
    throw new ToolError(
      `文件太大（${args.content.length} 字符），上限 ${MAX_FILE_CHARS}`,
    );
  }
  const data = Buffer.from(args.content, "utf8");
  const sha256 = createHash("sha256").update(data).digest("hex");
  const b64 = gzipSync(data).toString("base64");
  const id = newId("w");
  const upload = `$HOME/.mcp-runs/upload-${id}.b64`;

  // 大文件：先分块追加到机器上的临时文件
  let source: string;
  if (b64.length <= INLINE_PAYLOAD) {
    source = `printf %s '${b64}'`;
  } else {
    for (let i = 0; i < b64.length; i += CHUNK_PAYLOAD) {
      const chunk = b64.slice(i, i + CHUNK_PAYLOAD);
      const res = await exec(
        `mkdir -p "$HOME/.mcp-runs" && printf %s '${chunk}' ${
          i === 0 ? ">" : ">>"
        } "${upload}"`,
        { timeout: 30, ...startOpts() },
      );
      if (res.exitCode !== 0) {
        await exec(`rm -f "${upload}"`, { timeout: 10 }).catch(() => undefined);
        throw new ToolError("上传文件内容到云端机器失败，请重试");
      }
    }
    source = `cat "${upload}"`;
  }

  const script = `set -o pipefail
${resolveOnMachine(rel)}
mkdir -p "$(dirname "$R")"
T="$(dirname "$R")/.mcp-write-${id}.tmp"
trap 'rm -f "$T" "${upload}"' EXIT
${source} | base64 -d | gunzip > "$T" || { echo WRITE_FAILED; exit 6; }
mv -f "$T" "$R" || { echo WRITE_FAILED; exit 6; }
echo "SHA=$(sha256sum "$R" | cut -c1-64)"
echo "BYTES=$(stat -c %s "$R")"
${args.open === false ? "echo OPEN=skipped" : OPEN_IN_EDITOR}
`;
  const res = await exec(script, { timeout: 40, ...startOpts() });
  const out = res.result ?? "";
  if (out.includes("PATH_OUTSIDE")) {
    throw new ToolError(
      `路径解开符号链接后不在 ~/project 里（${args.path}），拒绝写入`,
    );
  }
  if (res.exitCode !== 0) {
    throw new ToolError("在云端机器上写文件失败，请重试");
  }
  const machineSha = lineValue(out, "SHA");
  const open = out.includes("OPEN=skipped")
    ? { opened: false, note: "文件已保存（没有要求打开）" }
    : openMessage(out);
  return {
    path: `~/project/${rel}`,
    bytes: Number(lineValue(out, "BYTES") ?? data.length),
    sha256,
    verified: machineSha === sha256,
    ...open,
  };
};

// ---------------------------------------------------------------- code_open

export const codeOpen = async (args: { path: string }) => {
  const rel = projectPath(args.path);
  const script = `${resolveOnMachine(rel)}
[ -f "$R" ] || { echo NOT_FOUND; exit 0; }
${OPEN_IN_EDITOR}`;
  const res = await exec(script, { timeout: 30, ...startOpts() });
  const out = res.result ?? "";
  if (out.includes("PATH_OUTSIDE")) {
    throw new ToolError(`路径解开符号链接后不在 ~/project 里（${args.path}）`);
  }
  if (out.includes("NOT_FOUND")) {
    throw new ToolError(`~/project/${rel} 不存在，先用 code_write 写入`);
  }
  const open = openMessage(out);
  return { path: `~/project/${rel}`, ...open };
};

// ---------------------------------------------------------------- code_run

/* eslint-disable no-control-regex -- 这里就是要匹配终端控制符 */
/** 去掉颜色控制符；进度条用 \r 覆盖的行只留最后一段 */
export const cleanTerminalText = (s: string) =>
  s
    .replace(/\x1b\][^\x07\x1b]*(\x07|\x1b\\)/g, "")
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "")
    .replace(/\x1b[()][A-Z0-9]/g, "")
    .split("\n")
    .map((line) => {
      const parts = line.replace(/\r$/, "").split("\r");
      return parts[parts.length - 1];
    })
    .join("\n");
/* eslint-enable no-control-regex */

/** CPU 闸门：读容器的 cgroup 用量（不是宿主机负载），采样 CPU_GATE.windowSec 秒 */
const cpuGate = () => {
  const windowUsec = Math.round(CPU_GATE.windowSec * 1_000_000);
  return `
CG=/sys/fs/cgroup
if [ -r $CG/cpu.stat ] && [ -r $CG/cpu.max ]; then
  read Q P < $CG/cpu.max
  [ "$Q" = max ] && Q=$(( P * $(nproc) ))
  u1=$(awk '/^usage_usec/{print $2}' $CG/cpu.stat)
  sleep ${CPU_GATE.windowSec}
  u2=$(awk '/^usage_usec/{print $2}' $CG/cpu.stat)
  BUSY=$(( (u2 - u1) * 100 * P / (${windowUsec} * Q) ))
  echo "CPU=$BUSY"
  echo "CORES=$(( (Q + P / 2) / P ))"
  if [ "$BUSY" -ge ${CPU_GATE.maxBusyPct} ]; then
    TOP=$(python3 - <<'PY'
import os, time
def snap():
    d = {}
    for p in os.listdir("/proc"):
        if p.isdigit():
            try:
                s = open("/proc/%s/stat" % p).read()
                r = s.rfind(")")
                f = s[r + 2:].split()
                d[p] = (s[s.find("(") + 1:r], int(f[11]) + int(f[12]))
            except Exception:
                pass
    return d
a = snap(); time.sleep(${CPU_GATE.windowSec}); b = snap()
hz = os.sysconf("SC_CLK_TCK")
top = sorted(((b[p][1] - a[p][1], p, b[p][0]) for p in b if p in a), reverse=True)[:3]
print("; ".join("%s (pid %s) %d%%" % (n, p, round(t * 100 / hz / ${CPU_GATE.windowSec})) for t, p, n in top if t > 0))
PY
)
    echo "TOP=$TOP"
    echo GATE=blocked
    exit 0
  fi
fi
`;
};

/** 跑完后在 ~/project 里找这次新出现或改过的图片（第 9 条：放上白板），最多列这么多个 */
const MAX_LISTED_IMAGES = 8;

/**
 * 看结束标记、打印结果（code_run 和 code_run_status 共用）。
 * 跑完了还列出比 .cmd 新的图片（IMG=字节数 相对路径）；跳过隐藏目录、node_modules、虚拟环境
 */
const waitAndReport = (run: string, waitSec: number) => `
for i in $(seq 1 ${
  waitSec * 10
}); do [ -f "${run}.exit" ] && break; sleep 0.1; done
[ -f "${run}.exit" ] && echo "EXIT=$(cat "${run}.exit")"
echo "LOG_BYTES=$(stat -c %s "${run}.log" 2>/dev/null || echo 0)"
if [ -f "${run}.exit" ]; then
  find "$HOME/project" -maxdepth 4 \\( -name node_modules -o -name '.?*' -o -name __pycache__ -o -name venv \\) -prune -o -type f -newer "${run}.cmd" \\( -iname '*.png' -o -iname '*.jpg' -o -iname '*.jpeg' -o -iname '*.gif' \\) -printf 'IMG=%s %P\\n' 2>/dev/null | head -n ${MAX_LISTED_IMAGES}
fi
echo "---MCP-LOG---"
tail -c ${TAIL_BYTES} "${run}.log" 2>/dev/null
exit 0
`;

const parseRunOutput = (runId: string, out: string) => {
  const [head, ...rest] = out.split("---MCP-LOG---\n");
  const exitCode = lineValue(head, "EXIT");
  const logBytes = Number(lineValue(head, "LOG_BYTES") ?? 0);
  const where = lineValue(head, "WHERE");
  const output = cleanTerminalText(rest.join("---MCP-LOG---\n"));
  const images = [...head.matchAll(/^IMG=(\d+) (.+)$/gm)].map((m) => ({
    path: m[2].trim(),
    size: Number(m[1]),
  }));
  return {
    runId,
    finished: exitCode !== undefined,
    ...(exitCode !== undefined ? { exitCode: Number(exitCode) } : {}),
    ...(where ? { terminal: where } : {}),
    output,
    truncated: logBytes > TAIL_BYTES,
    log: `~/.mcp-runs/${runId}.log`,
    ...(images.length ? { images } : {}),
  };
};

export type RunResult = ReturnType<typeof parseRunOutput> & { note?: string };

/**
 * 从机器上取图片文件（一次 exec）。paths 是 waitAndReport 列出来的 ~/project 相对路径；
 * 再查一遍不含 ..、不是绝对路径。取不到的文件跳过
 */
export const fetchProjectFiles = async (
  paths: string[],
): Promise<Array<{ path: string; bytes: Uint8Array }>> => {
  const safe = paths.filter(
    (p) => p && !p.startsWith("/") && !p.split("/").includes(".."),
  );
  if (!safe.length) {
    return [];
  }
  const script = safe
    .map(
      (p, i) =>
        `echo "---F ${i}"; base64 -w0 "$HOME/project/"${shq(
          p,
        )} 2>/dev/null; echo`,
    )
    .join("\n");
  const res = await exec(`${script}\nexit 0`, { timeout: 30 });
  const out = res.result ?? "";
  const files: Array<{ path: string; bytes: Uint8Array }> = [];
  for (const part of out.split(/^---F /m).slice(1)) {
    const nl = part.indexOf("\n");
    const i = Number(part.slice(0, nl));
    const b64 = part.slice(nl + 1).trim();
    if (safe[i] && b64) {
      files.push({ path: safe[i], bytes: Buffer.from(b64, "base64") });
    }
  }
  return files;
};

export const codeRun = async (args: {
  command: string;
  cwd?: string;
  wait?: number;
}): Promise<RunResult> => {
  const command = args.command.trim();
  if (!command) {
    throw new ToolError("命令是空的");
  }
  if (command.length > 8000) {
    throw new ToolError(
      "命令太长（上限 8000 字符）；长脚本先用 code_write 写成文件再运行",
    );
  }
  commandGate(command);
  const cwd = args.cwd ? projectPath(args.cwd) : "";
  const waitSec = Math.max(
    1,
    Math.min(Math.round(args.wait ?? MAX_WAIT_SEC), MAX_WAIT_SEC),
  );
  const runId = newId("r");
  const run = `$HOME/.mcp-runs/${runId}`;
  const eof = `MCP_CMD_${randomBytes(6).toString("hex")}`;

  // 机器上的运行脚本：先显示命令，再照作业的写法跑：输出 tee 到日志，退出码写进 .exit
  // （先写临时文件再 mv，读的一方不会读到空文件）。PYTHONUNBUFFERED：输出经过 tee 时 Python
  // 默认整块缓冲，加上它才能边跑边在终端里看到。
  const script = `${cpuGate()}
${ENSURE_TMUX}
mkdir -p "$HOME/project" "$HOME/.mcp-runs"
cat > "${run}.cmd" <<'${eof}'
${command}
${eof}
cat > "${run}.sh" <<'MCP_RUNNER_EOF'
cd "$HOME/project"/${shq(cwd)} 2>/dev/null || cd "$HOME/project"
printf '\\033[36m$ %s\\033[0m\\n' "$(head -c 400 "${run}.cmd")"
PYTHONUNBUFFERED=1 bash "${run}.cmd" 2>&1 | tee "${run}.log"
echo "\${PIPESTATUS[0]}" > "${run}.exit.tmp" && mv -f "${run}.exit.tmp" "${run}.exit"
MCP_RUNNER_EOF
tmux has-session -t ${TMUX_SESSION} 2>/dev/null || tmux new-session -d -s ${TMUX_SESSION} -c "$HOME"
read -r PANE SH_PID <<EOF_PANE
$(tmux display-message -p -t ${TMUX_SESSION}: '#{pane_id} #{pane_pid}')
EOF_PANE
# 终端空闲 = 前台进程组就是 shell 自己。不能看进程名：上一次 code_run 起的程序（比如 http.server）
# 跑在运行脚本的 bash 下面，进程名也是 bash
FG=$(ps -o tpgid= -p "$SH_PID" | tr -d ' ')
if [ "$FG" = "$SH_PID" ]; then
  echo "WHERE=current"
else
  CUR=$(ps -eo pgid=,comm= | awk -v g="$FG" '$1 == g && $2 != "bash" && $2 != "tee" { c = $2 } END { print (c ? c : "a program") }')
  PANE=$(tmux new-window -t ${TMUX_SESSION}: -c "$HOME" -P -F '#{pane_id}') || { echo NEW_WINDOW_FAILED; exit 7; }
  echo "WHERE=new_window (the terminal was busy running $CUR)"
fi
tmux send-keys -t "$PANE" -l " bash ${run}.sh" && tmux send-keys -t "$PANE" Enter
ls -1t "$HOME/.mcp-runs"/r*.sh 2>/dev/null | tail -n +${
    KEEP_RUNS + 1
  } | sed 's/\\.sh$//' | while read -r f; do rm -f "$f".sh "$f".cmd "$f".log "$f".exit; done
${waitAndReport(run, waitSec)}`;

  const res = await exec(script, { timeout: waitSec + 45, ...startOpts() });
  const out = res.result ?? "";
  if (out.includes("GATE=blocked")) {
    const cpu = Number(lineValue(out, "CPU"));
    const cores = lineValue(out, "CORES");
    const top = lineValue(out, "TOP");
    // 短时间内可能略超配额（突发），显示成 100%+
    const shown = cpu > 100 ? "100%+" : `${cpu}%`;
    throw new BlockedError(
      `云端机器的 CPU 正忙（${
        cores ? `${cores} 核配额` : "配额"
      }用了 ${shown}，阈值 ${CPU_GATE.maxBusyPct}%），没有运行命令。${
        top ? `占 CPU 最多的进程：${top}。` : ""
      }等它们结束，或者先结束掉它们（例如 pkill <进程名>）再试。`,
    );
  }
  if (out.includes("TMUX_INSTALL_FAILED")) {
    throw new ToolError(
      "云端机器上装 tmux 失败，没法在终端里运行；稍后重试或先调 editor_setup",
    );
  }
  if (res.exitCode !== 0 || !out.includes("---MCP-LOG---")) {
    throw new ToolError("在云端机器上启动命令失败，请重试");
  }
  const result = parseRunOutput(runId, out);
  return result.finished
    ? result
    : {
        ...result,
        note: `${waitSec} 秒内还没跑完，命令仍在终端里运行。用 code_run_status 和 runId 取后续输出`,
      };
};

export const codeRunStatus = async (args: {
  runId: string;
  wait?: number;
}): Promise<RunResult> => {
  if (!/^r[0-9a-z]{6,24}$/.test(args.runId)) {
    throw new ToolError(
      "runId 格式不对（code_run 返回的 runId，例如 r1abc2de3f4a5b）",
    );
  }
  const waitSec = Math.max(
    0,
    Math.min(Math.round(args.wait ?? 0), MAX_WAIT_SEC),
  );
  const run = `$HOME/.mcp-runs/${args.runId}`;
  const res = await exec(
    `[ -f "${run}.sh" ] || { echo NOT_FOUND; exit 0; }
${waitAndReport(run, waitSec)}`,
    { timeout: waitSec + 20, ...startOpts() },
  );
  const out = res.result ?? "";
  if (out.includes("NOT_FOUND")) {
    throw new ToolError(
      `找不到 ${args.runId}（只保留最近 ${KEEP_RUNS} 次运行）`,
    );
  }
  return parseRunOutput(args.runId, out);
};

// ---------------------------------------------------------------- 机器

/** 第一次用之前：装 tmux、写默认设置（VS Code 终端接到 tmux 会话上）。之后的 code_* 也会自己确认 */
export const editorSetup = async () => {
  const res = await exec(
    `${APPLY_DEFAULTS}
${ENSURE_TMUX}
echo "TMUX=$(tmux -V)"
if curl -fs -o /dev/null --max-time 2 http://127.0.0.1:${CS_PORT}/healthz; then echo VSCODE=running; else echo VSCODE=stopped; fi`,
    { timeout: 120, ...startOpts() },
  );
  const out = res.result ?? "";
  if (out.includes("TMUX_INSTALL_FAILED") || res.exitCode !== 0) {
    throw new ToolError("在云端机器上装 tmux 失败，请稍后重试");
  }
  return {
    tmux: lineValue(out, "TMUX"),
    vscode: out.includes("VSCODE=running") ? "running" : "not running",
    note: "VS Code 的终端会接到 tmux 会话 main 上；code_run 的命令和输出会出现在那里",
  };
};

/** 机器状态和今天的用量。只查不开机（每天只有 3 小时） */
export const machineStatus = async () => sandboxStatus();
