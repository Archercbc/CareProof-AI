#!/usr/bin/env python3
"""commit 訊息規則：照專案設定檔的 `commit` 檢查，commit-msg hook 與 pre-push 共用。

為什麼用 git hook 擋、不只靠劇本或 Claude Code 的 hook：
· git hook 不管是誰 commit 都會跑：你在終端機、IDE、或代理都一樣。
· 訊息用編輯器或 `-F 檔案` 寫的時候，Claude Code 的 PreToolUse 看不到內容；commit-msg 看得到最後真的要寫進去的那份。
· `--no-verify` 會跳過 commit-msg，所以 pre-push 會把要推的每個 commit 再驗一次（jocow 的 hook 也會先問）。

規則（.jocow/config.json 的 commit）：
· require_cjk_summary：第一行要有中文字。★ 繁體還是簡體用腳本很難判準，這裡只擋「沒有中文」。
· summary_max：第一行字數上限。
· forbidden_patterns：任一行符合就擋（例如工具署名）。
· authors：作者要在名單內（`名字 <email>`）；空的就不檢查。
合併 commit（有 MERGE_HEAD）只檢查禁止的字樣與作者，預設的英文合併訊息不擋。

用法：
  python3 commit_msg.py check-file <訊息檔>     commit-msg hook
  python3 commit_msg.py check-range <A>..<B>     檢查範圍內每個非合併 commit
離開碼：0 合格／1 不合格。
"""
from __future__ import annotations

import argparse
import re
import subprocess
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import jocowlib as J  # noqa: E402

CJK = re.compile(r"[㐀-䶿一-鿿豈-﫿]")
SCISSORS = re.compile(r"^# -+ >8 -+$")
IDENT = re.compile(r"^(.*<[^>]*>)")


def clean(message: str) -> str:
    """照 git 預設的 cleanup：拿掉 # 開頭的註解行，剪刀線以下全部不算。"""
    out = []
    for line in message.splitlines():
        if SCISSORS.match(line):
            break
        if line.startswith("#"):
            continue
        out.append(line.rstrip())
    return "\n".join(out).strip()


def problems(message: str, author: str | None, rules: dict, merge: bool = False) -> list[str]:
    found = []
    text = clean(message)
    summary = next((line for line in text.splitlines() if line.strip()), "")
    if not summary:
        return ["訊息是空的"]
    if not merge:
        if rules.get("require_cjk_summary") and not CJK.search(summary):
            found.append(f"第一行要有中文：「{summary[:60]}」")
        limit = rules.get("summary_max")
        if limit and len(summary) > limit:
            found.append(f"第一行 {len(summary)} 字，上限 {limit} 字")
    for pattern in rules.get("forbidden_patterns", []):
        for line in text.splitlines():
            if re.search(pattern, line):
                found.append(f"有不允許的字樣（{pattern}）：「{line.strip()[:60]}」")
                break
    allowed = rules.get("authors") or []
    if allowed and author is not None and author not in allowed:
        found.append(f"作者 {author} 不在允許名單（{'、'.join(allowed)}）")
    return found


def git(root: Path, *args: str) -> subprocess.CompletedProcess:
    # ★ 在 git hook 裡跑：GIT_DIR、GIT_INDEX_FILE 會指到正確的 repo，這裡不清掉。
    return subprocess.run(["git", "-C", str(root), *args], capture_output=True, text=True)


def author_ident(root: Path) -> str | None:
    proc = git(root, "var", "GIT_AUTHOR_IDENT")
    if proc.returncode != 0:
        return None
    m = IDENT.match(proc.stdout.strip())
    return m.group(1).strip() if m else None


def rules_for(root: Path) -> dict | None:
    cfg = J.load_config(root)
    return None if cfg is None else cfg["commit"]


def check_file(root: Path, path: Path) -> int:
    rules = rules_for(root)
    if rules is None:
        return 0
    merge_head = git(root, "rev-parse", "-q", "--git-path", "MERGE_HEAD").stdout.strip()
    merge = bool(merge_head) and (root / merge_head if not Path(merge_head).is_absolute() else Path(merge_head)).exists()
    found = problems(path.read_text(encoding="utf-8", errors="replace"), author_ident(root), rules, merge)
    for line in found:
        print(f"❌ commit 訊息：{line}", file=sys.stderr)
    if found:
        print("   規則在 .jocow/config.json 的 commit；改好訊息再 commit（訊息還留在 .git/COMMIT_EDITMSG）。", file=sys.stderr)
    return 1 if found else 0


def check_commits(root: Path, revs: list[str]) -> list[str]:
    """revs 是 git log 的參數，例如 ["A..B"] 或 [<sha>, "--not", "--remotes=origin"]。回不合格的描述。"""
    rules = rules_for(root)
    if rules is None:
        return []
    proc = git(root, "log", "--no-merges", "--format=%H%x1f%an <%ae>%x1f%B%x1e", *revs)
    if proc.returncode != 0:
        return [f"讀不到 commit：{proc.stderr.strip()[:200]}"]
    bad = []
    for record in proc.stdout.split("\x1e"):
        record = record.strip("\n")
        if not record:
            continue
        sha, author, body = (record.split("\x1f") + ["", ""])[:3]
        for line in problems(body, author, rules):
            bad.append(f"{sha[:7]}：{line}")
    return bad


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="jocow commit 訊息規則")
    ap.add_argument("--root", type=Path, default=None)
    sub = ap.add_subparsers(dest="cmd", required=True)
    f = sub.add_parser("check-file")
    f.add_argument("path", type=Path)
    r = sub.add_parser("check-range")
    r.add_argument("range")
    args = ap.parse_args(argv)
    root = (args.root or Path(git(Path.cwd(), "rev-parse", "--show-toplevel").stdout.strip() or ".")).resolve()
    if args.cmd == "check-file":
        return check_file(root, args.path)
    bad = check_commits(root, [args.range])
    for line in bad:
        print(f"❌ {line}", file=sys.stderr)
    return 1 if bad else 0


if __name__ == "__main__":
    raise SystemExit(main())
