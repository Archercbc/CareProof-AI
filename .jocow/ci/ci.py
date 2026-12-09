#!/usr/bin/env python3
"""CI 的進入點：在 CI 跑和本機 git hook 同一套檢查。

install_ci.py 會把這支和它用到的模組複製到專案的 `.jocow/ci/`，而且要進版控（CI 的機器上沒有 jocow plugin）。

照 pstack 的做法（cursor/plugins 的 `.github/workflows/validate-plugins.yml` 與 `/correct`）：
· 本機和 CI 跑同一個指令。
· 產生出來的副本進版控，CI 檢查它們沒有被手改。

依序檢查四件事，每件都跑完才回報：
  1. 副本：`.jocow/ci/` 每個檔的 sha256 要和 jocow-ci.json 記的一致。
  2. commit 訊息：<base>..<head> 每個非合併 commit 照設定檔的 commit 規則重驗，補上本機 `--no-verify` 的洞。
  3. 指令檔：範圍內改過 instructions.path（預設 AGENTS.md）就檢查它只當路由。
  4. 閘門：跑設定檔的 gate.pre_push，`{range}`／`{base}`／`{head}` 換成這次的範圍。這和本機 pre-push 是同一個指令。

★ CI 綠燈不是驗收：任務卡的完成證明、審查照舊。CI 只是在伺服器端多擋一層，擋住跳過本機 hook 的 commit。
★ base 不能用的時候（全 0＝新分支；checkout 裡沒有＝被 force push 蓋掉），訊息只驗 head 這一個 commit，閘門從空樹算。
★ 閘門回 2（not_executed）在 CI 一律算不過；本機的 JOCOW_GATE_ACCEPT_NOT_EXECUTED 放行在這裡不認。

用法：python3 .jocow/ci/ci.py --base <sha> --head <sha>
離開碼：0 全過／1 有不過的。
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import check_agents_md  # noqa: E402
import commit_msg  # noqa: E402
import jocowlib as J  # noqa: E402
import prepush  # noqa: E402

MANIFEST = "jocow-ci.json"
ZERO = "0" * 40


def git(root: Path, *args: str) -> subprocess.CompletedProcess:
    return subprocess.run(["git", "-C", str(root), *args], capture_output=True, text=True)


def copies_problems(folder: Path) -> list[str]:
    """副本和 manifest 記的 sha256 對不對得上。"""
    try:
        files = json.loads((folder / MANIFEST).read_text(encoding="utf-8"))["files"]
        items = sorted(files.items())
    except (OSError, ValueError, KeyError, TypeError, AttributeError):
        return [f"{MANIFEST} 讀不到；重跑 install_ci.py"]
    found = []
    for name, want in items:
        path = folder / name
        if not path.is_file():
            found.append(f"{name} 不在")
        elif hashlib.sha256(path.read_bytes()).hexdigest() != want:
            found.append(f"{name} 和 {MANIFEST} 記的不一致（被手改過？要改請改 jocow 再重跑 install_ci.py）")
    return found


def usable_base(root: Path, base: str | None) -> str | None:
    if not base or base == ZERO:
        return None
    return base if git(root, "cat-file", "-e", f"{base}^{{commit}}").returncode == 0 else None


def instructions_problems(root: Path, cfg: dict, base: str | None, head: str) -> list[str] | None:
    """範圍內沒改過指令檔回 None（這一步跳過）。"""
    limits = cfg["instructions"]
    target = limits["path"]
    changed = git(root, "diff", "--name-only", base or J.EMPTY_TREE, head, "--", target).stdout.strip()
    if not changed:
        return None
    shown = git(root, "show", f"{head}:{target}")
    if shown.returncode != 0:
        return []  # 這個範圍把指令檔刪掉了，沒有東西可以檢查
    return [f"{target}：{line}" for line in check_agents_md.problems(shown.stdout, root, limits)]


def run_gate(root: Path, cfg: dict, base: str | None, head: str) -> tuple[bool, str]:
    template = cfg["gate"]["pre_push"]
    if not template:
        return True, "⚠ 設定檔沒有 gate.pre_push：本機 pre-push 也不跑閘門，CI 照樣不跑"
    argv = prepush.gate_argv(template, base or J.EMPTY_TREE, head)
    print("  $ " + " ".join(argv), flush=True)
    env = {k: v for k, v in os.environ.items() if not k.startswith("GIT_") and k != prepush.ACCEPT_ENV}
    proc = subprocess.run(argv, cwd=str(root), env=env, stdin=subprocess.DEVNULL)
    if proc.returncode == 0:
        return True, "✅ 閘門通過"
    note = "（2＝有 not_executed，CI 不放行）" if proc.returncode == 2 else ""
    return False, f"❌ 閘門離開碼 {proc.returncode}{note}"


def report(title: str, found: list[str]) -> bool:
    print(f"▶ {title}", flush=True)
    for line in found:
        print(f"  ❌ {line}", flush=True)
    if not found:
        print("  ✅ 通過", flush=True)
    return not found


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="jocow 的 CI 檢查（和本機 pre-push 同一套）")
    ap.add_argument("--root", type=Path, default=None)
    ap.add_argument("--base", default=None, help="範圍的起點（PR 的 base sha，或 push 之前的 sha）")
    ap.add_argument("--head", default="HEAD", help="範圍的終點（預設 HEAD）")
    args = ap.parse_args(argv)
    root = (args.root or Path(git(Path.cwd(), "rev-parse", "--show-toplevel").stdout.strip() or ".")).resolve()
    try:
        cfg = J.load_config(root)
    except J.ConfigError as exc:
        print(f"❌ {exc}")
        return 1
    if cfg is None:
        print(f"❌ {root} 沒有 {J.CONFIG_REL}")
        return 1
    head = git(root, "rev-parse", "--verify", "-q", f"{args.head}^{{commit}}").stdout.strip()
    if not head:
        print(f"❌ 找不到 head commit：{args.head}")
        return 1
    base = usable_base(root, args.base)
    if base:
        revs, scope = [f"{base}..{head}"], f"{base[:7]}..{head[:7]}"
    else:
        revs, scope = ["-1", head], f"只有 {head[:7]}"
        print(f"⚠ base {args.base or '（沒給）'} 不能用（新分支，或被 force push 蓋掉）：訊息只驗 head，閘門從空樹算")
    print(f"jocow CI：範圍 {scope}", flush=True)

    ok = report("副本（.jocow/ci/ 沒被手改）", copies_problems(HERE))
    ok = report("commit 訊息", commit_msg.check_commits(root, revs)) and ok
    found = instructions_problems(root, cfg, base, head)
    if found is None:
        print(f"▶ 指令檔\n  · 範圍內沒改 {cfg['instructions']['path']}，跳過")
    else:
        ok = report("指令檔（只當路由）", found) and ok
    print("▶ 閘門（gate.pre_push）", flush=True)
    passed, message = run_gate(root, cfg, base, head)
    print(f"  {message}", flush=True)
    ok = passed and ok
    print("✅ jocow CI 全部通過" if ok else "❌ jocow CI 有不過的，見上面")
    return 0 if ok else 1


if __name__ == "__main__":
    raise SystemExit(main())
