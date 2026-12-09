#!/usr/bin/env python3
"""檢查專案的指令檔（預設 AGENTS.md）只當文件路由、而且夠短。

為什麼：指令檔每個 session 都會整份載入（官方建議 200 行以內；用 `@` 匯入的檔一起載入，不會省 context）。
越寫越長、塞進細節與現況，遵守率就會下降。所以它只放「去哪裡找」和少數硬規矩，細節放在被指到的檔裡，用到才讀。

檢查（.jocow/config.json 的 instructions 可調）：
· 總行數上限（max_lines）；每行字數上限（max_line_chars），太長的那一行通常是該搬走的細節。
· 段落不能長：連續的一般文字行最多 max_paragraph_lines 行。條列、編號、表格、標題、程式碼區塊不算段落。
· 反引號外不能出現 `@路徑`：匯入會讓被匯入的檔整份跟著載入；路徑要用反引號包起來當路由。
· 路由指到的檔要存在：反引號裡看起來像路徑的字（有 / 或常見副檔名），第一段在專案根目錄存在、或被 git 忽略
  （本機限定的文件，例如 `.docs/`）時，整條路徑就要存在或被忽略。含 {…}、<…>、* 的佔位與網址不檢查。
· 硬規矩條數上限（max_rules）：標題符合 rules_heading 的那一節裡，條列不能超過這個數；放不下就表示該做成 hook 或閘門。
· 只准一個 H1；設定了 headings 時，H2 只能是清單上的那幾個（jocow 建議的格式是「每輪必載」「路由」）。
程式碼區塊（```）裡的內容不檢查。

2026-11-08 拿真實專案的 AGENTS.md 試跑：原本只認 jocow 自己的中文標題和「- 主題：`路徑` — 一句話」，
一份寫得很好的英文路由（權威順序、路由表、九條硬規矩）幾乎每行都被擋。改成檢查「當路由」該有的性質，格式不限。

用法：python3 check_agents_md.py [--root <專案>] [--file <相對路徑>]
離開碼：0 合格／1 不合格／2 沒執行（檔案不存在）。
"""
from __future__ import annotations

import argparse
import re
import subprocess
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import jocowlib as J  # noqa: E402

IMPORT = re.compile(r"(^|\s)@[\w./~-]")
CODE_SPAN = re.compile(r"`([^`]+)`")
LIST_ITEM = re.compile(r"^\s*(?:[-*+]|\d+[.)])\s+")
PATHLIKE = re.compile(r"^[\w.@~-][\w./@~+-]*$")
EXTENSIONS = (".md", ".json", ".py", ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".sh", ".toml", ".yml", ".yaml",
              ".sql", ".txt", ".cfg", ".ini", ".lock")
DEFAULT_RULES_HEADING = r"每輪必載|硬規矩|Hard Rules"


def path_candidate(token: str) -> str | None:
    token = token.strip()
    if any(ch in token for ch in "{}<>*$ ") or token.startswith(("http://", "https://", "-", "~")):
        return None
    if not PATHLIKE.match(token):
        return None
    if "/" not in token and not token.endswith(EXTENSIONS):
        return None
    return token.split("#", 1)[0].rstrip("/") or None


def ignored(root: Path, paths: list[str]) -> set[str]:
    if not paths:
        return set()
    proc = subprocess.run(["git", "-C", str(root), "check-ignore", "--no-index", "--stdin"], input="\n".join(paths),
                          capture_output=True, text=True, env=J.git_env())
    return {line.strip() for line in proc.stdout.splitlines() if line.strip()}


def problems(text: str, root: Path, limits: dict) -> list[str]:
    limits = {**J.DEFAULTS["instructions"], **(limits or {})}
    found: list[str] = []
    lines = text.splitlines()
    if len(lines) > limits["max_lines"]:
        found.append(f"共 {len(lines)} 行，上限 {limits['max_lines']} 行")
    headings = limits.get("headings")
    rules_heading = re.compile(limits.get("rules_heading") or DEFAULT_RULES_HEADING)
    in_fence, h1, paragraph, section_is_rules, rules = False, 0, 0, False, 0
    candidates: list[tuple[int, str]] = []
    for number, raw in enumerate(lines, 1):
        line = raw.rstrip()
        where = f"第 {number} 行"
        if line.lstrip().startswith("```"):
            in_fence = not in_fence
            paragraph = 0
            continue
        if in_fence:
            continue
        if not line.strip():
            paragraph = 0
            continue
        if len(line) > limits["max_line_chars"]:
            found.append(f"{where} 有 {len(line)} 字，上限 {limits['max_line_chars']} 字：細節請搬到被路由到的檔")
        if IMPORT.search(CODE_SPAN.sub("", line)):
            found.append(f"{where} 用了 `@` 匯入：被匯入的檔會整份載入；路徑請用反引號包起來當路由")
        candidates += [(number, c) for c in (path_candidate(t) for t in CODE_SPAN.findall(line)) if c]
        if line.startswith("#"):
            paragraph = 0
            level = len(line) - len(line.lstrip("#"))
            title = line[level:].strip()
            if level == 1:
                h1 += 1
            elif level == 2:
                section_is_rules = bool(rules_heading.search(title))
                if headings and not any(title.startswith(h) for h in headings):
                    found.append(f"{where} 的 H2「{title}」不在允許清單（{'、'.join(headings)}）")
            continue
        if LIST_ITEM.match(line) or line.lstrip().startswith("|"):
            paragraph = 0
            if section_is_rules and LIST_ITEM.match(line) and not line.startswith((" ", "\t")):
                rules += 1
            continue
        paragraph += 1
        if paragraph == limits["max_paragraph_lines"] + 1:
            found.append(f"{where} 段落超過 {limits['max_paragraph_lines']} 行：指令檔只放路由與硬規矩，說明寫進被路由到的檔")
    if h1 != 1:
        found.append(f"要剛好一個 H1（現在 {h1} 個）")
    if rules > limits["max_rules"]:
        found.append(f"硬規矩有 {rules} 條，上限 {limits['max_rules']} 條：放不下就表示該做成 hook 或閘門")

    roots = {c.split("/", 1)[0] for _, c in candidates}
    skip = ignored(root, sorted(roots | {c for _, c in candidates}))
    for number, path in candidates:
        first = path.split("/", 1)[0]
        if not ((root / first).exists() or first in skip):
            continue  # 第一段不在根目錄：多半是相對別的資料夾的寫法，不當成 repo 路徑
        if not ((root / path).exists() or path in skip or first in skip):
            found.append(f"第 {number} 行 指到的 `{path}` 不存在")
    return found


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="檢查指令檔只當路由")
    ap.add_argument("--root", type=Path, default=None)
    ap.add_argument("--file", default=None, help="相對專案根目錄；預設讀設定檔 instructions.path")
    args = ap.parse_args(argv)
    root = (args.root or J.find_root()).resolve()
    try:
        cfg = J.load_config(root) or J.DEFAULTS
    except J.ConfigError as exc:
        print(f"check_agents_md：{exc}", file=sys.stderr)
        return 1
    limits = cfg["instructions"]
    rel = args.file or limits["path"]
    path = root / rel
    if not path.is_file():
        print(f"check_agents_md：沒執行，{rel} 不存在")
        return 2
    text = path.read_text(encoding="utf-8")
    found = problems(text, root, limits)
    for line in found:
        print(f"❌ {rel}：{line}")
    if not found:
        print(f"✅ {rel} 只當路由（{len(text.splitlines())} 行）")
    return 1 if found else 0


if __name__ == "__main__":
    raise SystemExit(main())
