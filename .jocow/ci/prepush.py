#!/usr/bin/env python3
"""pre-push：對要推的每個 ref 重驗 commit 訊息，再跑專案的完整層閘門（設定檔 gate.pre_push）。

· 訊息：驗「遠端還沒有的 commit」（`<local> --not --remotes=<remote>`）。commit 時用 --no-verify 跳過 commit-msg 的，
  在這裡還是會被抓。
· 閘門的範圍（#3）：遠端已有這個分支，就從遠端的 sha 算。新分支就找離它最近的遠端分支：在
  refs/remotes/<remote>/* 裡挑和 local 之間 commit 數最少的那一個，取 merge-base。一個遠端分支都沒有才退回空樹
  （等於全部重驗）。原本一律拿 origin/main，從 feature 分支切出的新分支會把上百個 commit 全部重驗一次。
· 閘門離開碼 2（not_executed）也擋；確定要推的話，使用者自己設 JOCOW_GATE_ACCEPT_NOT_EXECUTED=1。

由 .jocow/githooks/pre-push 呼叫：python3 prepush.py <remote 名稱> <url>，stdin 是 git 給的 ref 清單。
"""
from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import commit_msg  # noqa: E402
import jocowlib as J  # noqa: E402

ZERO = "0" * 40
ACCEPT_ENV = "JOCOW_GATE_ACCEPT_NOT_EXECUTED"


def git(root: Path, *args: str) -> subprocess.CompletedProcess:
    return subprocess.run(["git", "-C", str(root), *args], capture_output=True, text=True)


def has_commit(root: Path, sha: str) -> bool:
    return git(root, "cat-file", "-e", f"{sha}^{{commit}}").returncode == 0


def nearest_base(root: Path, local_sha: str, remote: str) -> tuple[str, str | None]:
    """(基準 sha, 用的是哪個遠端分支)。沒有任何遠端分支就回 (空樹, None)。"""
    refs = git(root, "for-each-ref", "--format=%(refname)", f"refs/remotes/{remote}/").stdout.split()
    best: tuple[int, str] | None = None
    for ref in refs:
        if ref.endswith("/HEAD"):
            continue
        count = git(root, "rev-list", "--count", f"{ref}..{local_sha}")
        if count.returncode != 0:
            continue
        n = int(count.stdout.strip() or 0)
        if best is None or n < best[0]:
            best = (n, ref)
    if best is None:
        return J.EMPTY_TREE, None
    base = git(root, "merge-base", best[1], local_sha).stdout.strip()
    return (base or J.EMPTY_TREE), best[1]


def gate_argv(template: list[str], base: str, head: str) -> list[str]:
    rng = f"{base}..{head}"
    return [t.replace("{range}", rng).replace("{base}", base).replace("{head}", head) for t in template]


def main(argv: list[str] | None = None, stdin=None) -> int:
    argv = list(sys.argv[1:] if argv is None else argv)
    remote = argv[0] if argv else "origin"
    root = Path(git(Path.cwd(), "rev-parse", "--show-toplevel").stdout.strip() or ".").resolve()
    try:
        cfg = J.load_config(root)
    except J.ConfigError as exc:
        print(f"❌ pre-push：{exc}", file=sys.stderr)
        return 1
    if cfg is None:
        return 0
    status = 0
    for line in (stdin or sys.stdin).read().splitlines():
        parts = line.split()
        if len(parts) != 4:
            continue
        local_ref, local_sha, remote_ref, remote_sha = parts
        if local_sha == ZERO:
            continue
        if remote_sha != ZERO and has_commit(root, remote_sha):
            base, via = remote_sha, remote_ref
        else:
            base, via = nearest_base(root, local_sha, remote)
        print(f"pre-push：{local_ref} → {remote_ref}（基準 {base[:7]}，取自 {via or '空樹'}）", file=sys.stderr)
        bad = commit_msg.check_commits(root, [local_sha, "--not", f"--remotes={remote}"])
        for item in bad:
            print(f"❌ commit 訊息 {item}", file=sys.stderr)
        if bad:
            status = 1
        template = cfg["gate"]["pre_push"]
        if not template:
            continue
        env = {k: v for k, v in os.environ.items() if not k.startswith("GIT_")}
        proc = subprocess.run(gate_argv(template, base, local_sha), cwd=str(root), env=env, stdin=subprocess.DEVNULL)
        if proc.returncode == 2 and os.environ.get(ACCEPT_ENV) == "1":
            print(f"⛔ 閘門有 not_executed；使用者以 {ACCEPT_ENV}=1 放行", file=sys.stderr)
        elif proc.returncode != 0:
            print(f"❌ pre-push 閘門離開碼 {proc.returncode}（2＝有 not_executed，不算通過）", file=sys.stderr)
            status = 1
    return status


if __name__ == "__main__":
    raise SystemExit(main())
