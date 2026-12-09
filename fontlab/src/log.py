"""往 progress.jsonl 追加一条记录（只追加，一条一次写完）。

时间只从 `date -u` 取；size/sha256 只从 `wc -c` / `shasum -a 256` 取。

用法（在 ~/fontlab 下）：
  python src/log.py designing "一句话结果"
  python src/log.py ack M1 "怎么处理的"
  python src/log.py ready dist/Pebble-0.1.woff2 "A-Z a-z 0-9 space . , ! ? -" "这一版改了什么"
"""
import json
import os
import subprocess
import sys

FONT = "Pebble"
VERSION = "0.2"
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PROGRESS = os.path.join(ROOT, "progress.jsonl")


def sh(*cmd):
    return subprocess.run(cmd, cwd=ROOT, check=True, capture_output=True, text=True).stdout.strip()


def main(argv):
    if len(argv) < 2:
        sys.exit(__doc__)
    status = argv[1]
    rec = {
        "at": sh("date", "-u", "+%Y-%m-%dT%H:%M:%SZ"),
        "agent": "font-agent",
        "font": FONT,
        "version": os.environ.get("FONT_VERSION", VERSION),
        "status": status,
    }
    if status == "designing" and len(argv) == 3:
        rec["step"] = argv[2]
    elif status == "ack" and len(argv) == 4:
        rec["re"] = argv[2]
        rec["reply"] = argv[3]
    elif status == "ready" and len(argv) == 5:
        path = argv[2]
        if not os.path.isfile(os.path.join(ROOT, path)):
            sys.exit(f"no such file: {path}")
        rec["file"] = path
        rec["size"] = int(sh("wc", "-c", path).split()[0])
        rec["sha256"] = sh("shasum", "-a", "256", path).split()[0]
        rec["glyphs"] = argv[3]
        rec["note"] = argv[4]
    else:
        sys.exit(__doc__)
    line = json.dumps(rec, ensure_ascii=False, separators=(",", ":")) + "\n"
    # 一次 write 写完整行，O_APPEND 保证追加到末尾
    fd = os.open(PROGRESS, os.O_WRONLY | os.O_APPEND | os.O_CREAT, 0o644)
    try:
        os.write(fd, line.encode("utf-8"))
    finally:
        os.close(fd)
    print(line, end="")


if __name__ == "__main__":
    main(sys.argv)
