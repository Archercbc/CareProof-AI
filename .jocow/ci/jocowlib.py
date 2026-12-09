"""jocow 共用函式庫：專案設定、路徑與 glob、run 資料夾、任務卡解析。

hooks/、scripts/ 都 import 這一份；裝進專案的 git hook 用的是 install_git_hooks.py 複製過去的副本
（plugin 更新時 ${CLAUDE_PLUGIN_ROOT} 會換路徑，git hook 不能指著它）。只用標準函式庫，Python 3.9 以上。

★ 路徑一律 realpath 後再比對：在自己範圍裡放一個指向別處的 symlink 不能繞過。
★ 比對前做 NFC 正規化與 casefold：macOS 檔案系統不分大小寫，`Data/x` 和 `data/x` 是同一個檔。
"""
from __future__ import annotations

import copy
import json
import os
import re
import shlex
import subprocess
import unicodedata
from dataclasses import dataclass, field
from functools import lru_cache
from pathlib import Path

CONFIG_REL = ".jocow/config.json"
STATE_REL = ".jocow/state"
SCHEMA = "jocow.config.v1"
EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904"

# 食譜卡：英文代號是檔名與設定用的，中文是給人看的。
KINDS = {"bugfix": "修 bug", "feature": "小功能", "refactor": "重構／搬移", "investigate": "調查",
         "cleanup": "整理程式碼", "conflict": "解 PR 衝突", "review": "審 PR",
         "deploy": "部署／上線", "diagnose": "叢集診斷", "monitor": "監控規則",
         "perf": "效能", "prototype": "原型", "plan": "多階段計畫"}
# 任務卡的「食譜卡」欄只能寫這三種；其他食譜卡開出來的卡要改寫成其中一種（check_card.py 會說寫哪一種）。
CARD_KINDS = ("bugfix", "feature", "refactor")
KIND_ALIASES = {**{v: k for k, v in KINDS.items()}, "修bug": "bugfix", "重構": "refactor", "搬移": "refactor",
                "部署": "deploy", "上線": "deploy", "診斷": "diagnose", "監控": "monitor", "告警": "monitor",
                "計畫": "plan", "解衝突": "conflict", "衝突": "conflict", "審PR": "review"}

# 寫手的租約不能包含這些：專案指令檔、Claude Code 設定、jocow 自己的狀態與 run 資料夾。
PROTECTED = ("AGENTS.md", "CLAUDE.md", "CLAUDE.local.md", "**/AGENTS.md", "**/CLAUDE.md",
             ".claude/**", ".jocow/**")

DEFAULTS: dict = {
    "schema": SCHEMA,
    "project": "",
    "runs_dir": ".jocow/runs",
    "evals_dir": "evals",
    "forbidden": [],
    "subsystems": [],
    "test": None,
    "risk": {
        "high_paths": [],
        "high_conditions": [
            "認證、session、權限與角色判斷",
            "寫叢集、部署、備份、還原、資料轉移",
            "跨子系統對接（token、設定鍵名、端點契約）",
            "資料庫 schema、遷移、會刪除或改寫資料的路徑",
            "護欄、閘門、禁區清單本身",
            "機密、個資、遮罩的輸出",
        ],
    },
    "gate": {"command": None, "pre_commit": None, "pre_push": None},
    "cleancode": {
        "tools_dir": "~/.local/share/jocow/tools",
        "crap_threshold": 10,
        "dry_threshold": 0.8,
        "mutation_kinds": ["bugfix", "feature", "cleanup"],
        "baseline": ".jocow/cleancode-baseline.json",
    },
    "commit": {"require_cjk_summary": False, "summary_max": 72, "forbidden_patterns": [], "authors": []},
    "cluster": {"allowed_contexts": []},
    "instructions": {"path": "AGENTS.md", "max_lines": 150, "max_rules": 12, "max_line_chars": 240,
                     "max_paragraph_lines": 2, "headings": None, "rules_heading": None},
    "receipt_env_keys": [],
}


class ConfigError(ValueError):
    """設定檔讀得到但內容不合格。"""


# ---------------------------------------------------------------- 路徑與 glob

def norm(text: str) -> str:
    return unicodedata.normalize("NFC", text).casefold()


@lru_cache(maxsize=512)
def _glob_regex(pattern: str) -> re.Pattern:
    out, i = [], 0
    while i < len(pattern):
        if pattern.startswith("**/", i):
            out.append("(?:.*/)?")
            i += 3
        elif pattern.startswith("**", i):
            out.append(".*")
            i += 2
        elif pattern[i] == "*":
            out.append("[^/]*")
            i += 1
        elif pattern[i] == "?":
            out.append("[^/]")
            i += 1
        else:
            out.append(re.escape(pattern[i]))
            i += 1
    return re.compile("".join(out))


def matches(rel: str, pattern: str) -> bool:
    """rel 是相對專案根目錄的 posix 路徑（根目錄本身是空字串）。`dir/**` 也涵蓋 dir 本身。"""
    rel, pattern = norm(rel), norm(pattern)
    if pattern == "**":
        return True
    if pattern.endswith("/**") and rel == pattern[:-3]:
        return True
    return _glob_regex(pattern).fullmatch(rel) is not None


def could_contain(rel: str, pattern: str) -> bool:
    """rel 這個目錄底下（含自己）有沒有可能出現符合 pattern 的路徑。"""
    rel_parts = [p for p in norm(rel).split("/") if p]
    pat_parts = norm(pattern).split("/")
    for i, part in enumerate(rel_parts):
        if i >= len(pat_parts):
            return False
        if pat_parts[i] == "**":
            return True
        if _glob_regex(pat_parts[i]).fullmatch(part) is None:
            return False
    return True


def static_prefix(pattern: str) -> str:
    parts = []
    for part in pattern.split("/"):
        if any(ch in part for ch in "*?["):
            break
        parts.append(part)
    return "/".join(parts)


def inside(rel: str | None, base: str) -> bool:
    """rel 在 base 目錄裡（含 base 本身）；base 為空字串代表根目錄。"""
    if rel is None:
        return False
    rel, base = norm(rel), norm(base).rstrip("/")
    return base == "" or rel == base or rel.startswith(base + "/")


def resolve(raw: str, cwd: str | None, root: Path) -> tuple[Path, str | None]:
    """回 (realpath, 相對根目錄的 posix 路徑或 None＝在專案外)。"""
    path = Path(os.path.expanduser(raw))
    if not path.is_absolute():
        path = Path(cwd or root) / path
    real = Path(os.path.realpath(path))
    root_real = Path(os.path.realpath(root))
    try:
        rel = real.relative_to(root_real).as_posix()
    except ValueError:
        return real, None
    return real, "" if rel == "." else rel


def lexical_rel(raw: str, cwd: str | None, root: Path) -> str | None:
    """照字面算相對根目錄的路徑：不解開專案裡的軟連結（根目錄本身經過的軟連結照樣解開，例如 macOS 的 /var → /private/var）。
    在專案外回 None。禁區要同時比這個和 resolve() 的結果。
    ★ resolve() 用 realpath：專案裡的軟連結指到專案外時，實際位置在外面，禁區就比不到。
      2026-11-09 在 HEISI 的 worktree 用軟連結接回子 repo，經過軟連結的 Read、Grep、cat 都放行了。"""
    path = Path(os.path.expanduser(raw))
    if not path.is_absolute():
        path = Path(cwd or root) / path
    path = Path(os.path.normpath(path))
    root_real = Path(os.path.realpath(root))
    for anc in (*reversed(path.parents), path):
        if Path(os.path.realpath(anc)) == root_real:
            rest = path.relative_to(anc).as_posix()
            return "" if rest == "." else rest
    return None


# ---------------------------------------------------------------- 子代理的 Bash 允許清單（hook 與 check_card 共用）

SHELL_META = re.compile(r"[;&|<>`$\n\\]")


def split_simple(command: str) -> list[str] | None:
    """單一指令拆成 argv；含管線、重導、串接、替換、換行或跳脫字元就回 None。"""
    if SHELL_META.search(command):
        return None
    try:
        return shlex.split(command)
    except ValueError:
        return None


def test_allows(sub: dict, argv: list[str]) -> bool:
    """寫手能不能跑這條指令：要以子系統的測試指令開頭，後面加的參數不能在 test_extra_deny 裡。"""
    if not sub.get("test"):
        return False
    try:
        prefix = shlex.split(sub["test"])
    except ValueError:
        return False
    if argv[:len(prefix)] != prefix:
        return False
    deny = sub.get("test_extra_deny", [])
    for tok in argv[len(prefix):]:
        if any(tok == d or tok.startswith(d + "=") for d in deny):
            return False
    return True


def writer_can_run(sub: dict, command: str) -> bool:
    argv = split_simple(command)
    return argv is not None and test_allows(sub, argv)


def normpath(path: str) -> str | None:
    """相對路徑去掉 . 與 ..；往上跑出根目錄回 None。"""
    parts: list[str] = []
    for part in path.split("/"):
        if part in ("", "."):
            continue
        if part == "..":
            if not parts:
                return None
            parts.pop()
        else:
            parts.append(part)
    return "/".join(parts)


# ---------------------------------------------------------------- 專案與設定

def find_root(start: str | os.PathLike | None = None) -> Path:
    """專案根目錄：CLAUDE_PROJECT_DIR → start 所在的 git 頂層 → start。"""
    env = os.environ.get("CLAUDE_PROJECT_DIR")
    if env and Path(env).is_dir():
        return Path(env).resolve()
    base = Path(start or os.getcwd())
    proc = subprocess.run(["git", "-C", str(base), "rev-parse", "--show-toplevel"],
                          capture_output=True, text=True, env=git_env())
    if proc.returncode == 0 and proc.stdout.strip():
        return Path(proc.stdout.strip()).resolve()
    return base.resolve()


def git_env() -> dict[str, str]:
    """拿掉 GIT_DIR／GIT_INDEX_FILE 等變數：在 git hook 裡呼叫時它們會讓 -C 失效。"""
    return {k: v for k, v in os.environ.items() if not k.startswith("GIT_")}


def _merge(base: dict, extra: dict) -> dict:
    out = copy.deepcopy(base)
    for key, value in extra.items():
        if isinstance(value, dict) and isinstance(out.get(key), dict):
            out[key] = _merge(out[key], value)
        else:
            out[key] = value
    return out


def load_config(root: Path) -> dict | None:
    """沒有 `.jocow/config.json` 回 None（這個專案沒啟用 jocow）。讀得到但不合格丟 ConfigError。"""
    path = Path(root) / CONFIG_REL
    if not path.is_file():
        return None
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
    except ValueError as exc:
        raise ConfigError(f"{CONFIG_REL} 不是合法 JSON：{exc}") from exc
    if not isinstance(raw, dict):
        raise ConfigError(f"{CONFIG_REL} 最外層要是物件")
    raw = {k: v for k, v in raw.items() if not k.startswith("_")}
    cfg = _merge(DEFAULTS, raw)
    validate_config(cfg)
    return cfg


def validate_config(cfg: dict) -> None:
    if cfg.get("schema") != SCHEMA:
        raise ConfigError(f"schema 要是 {SCHEMA!r}，現在是 {cfg.get('schema')!r}")
    for i, rule in enumerate(cfg["forbidden"]):
        if not isinstance(rule, dict) or not rule.get("glob") or not rule.get("reason"):
            raise ConfigError(f"forbidden[{i}] 要有 glob 與 reason")
    ids = set()
    for i, sub in enumerate(cfg["subsystems"]):
        if not isinstance(sub, dict) or not sub.get("id") or "path" not in sub:
            raise ConfigError(f"subsystems[{i}] 要有 id 與 path")
        if sub["id"] in ids:
            raise ConfigError(f"subsystems 的 id 重複：{sub['id']}")
        ids.add(sub["id"])
        if sub["path"].startswith("/") or ".." in sub["path"].split("/"):
            raise ConfigError(f"subsystems[{i}].path 要是專案內的相對路徑")
    for key in ("command", "pre_commit", "pre_push"):
        value = cfg["gate"].get(key)
        if value is not None and not (isinstance(value, list) and all(isinstance(x, str) for x in value)):
            raise ConfigError(f"gate.{key} 要是字串陣列（argv），不是一整串 shell 指令")
    for pattern in cfg["commit"]["forbidden_patterns"]:
        try:
            re.compile(pattern)
        except re.error as exc:
            raise ConfigError(f"commit.forbidden_patterns 有壞掉的正規式 {pattern!r}：{exc}") from exc


def subsystems(cfg: dict) -> list[dict]:
    """沒宣告子系統的專案視為一個子系統 main，範圍是整個 repo。"""
    if cfg["subsystems"]:
        return cfg["subsystems"]
    return [{"id": "main", "path": "", "test": cfg.get("test"), "brief": []}]


def subsystem(cfg: dict, sub_id: str) -> dict | None:
    return next((s for s in subsystems(cfg) if s["id"] == sub_id), None)


def similar_peers(cfg: dict, sub_id: str) -> list[dict]:
    me = subsystem(cfg, sub_id)
    group = (me or {}).get("similar_group")
    if not group:
        return []
    return [s for s in subsystems(cfg) if s.get("similar_group") == group and s["id"] != sub_id]


def forbidden_hit(rel: str | None, cfg: dict) -> str | None:
    if rel is None:
        return None
    for rule in cfg["forbidden"]:
        if matches(rel, rule["glob"]):
            return f"{rule['glob']}（{rule['reason']}）"
    return None


def forbidden_below(rel: str, cfg: dict) -> list[str]:
    """rel 底下（含更深層）有哪些禁區；rel 為空字串代表根目錄。"""
    base = norm(rel).rstrip("/")
    found = []
    for rule in cfg["forbidden"]:
        prefix = norm(static_prefix(rule["glob"]))
        if base == "" or prefix == base or prefix.startswith(base + "/"):
            if prefix != base or not rule["glob"].endswith("/**"):
                found.append(rule["glob"])
    return found


def is_protected(rel: str) -> bool:
    return any(matches(rel, pattern) for pattern in PROTECTED)


# ---------------------------------------------------------------- run 資料夾與狀態

def runs_dir(root: Path, cfg: dict) -> Path:
    return Path(root) / cfg["runs_dir"]


def state_dir(root: Path) -> Path:
    return Path(root) / STATE_REL


def current_run(root: Path) -> Path | None:
    pointer = state_dir(root) / "current_run"
    if not pointer.is_file():
        return None
    rel = pointer.read_text(encoding="utf-8").strip()
    path = Path(root) / rel
    return path if rel and path.is_dir() else None


def run_of_card(card_path: Path) -> Path:
    return Path(card_path).resolve().parent.parent


def card_id(card_path: Path) -> str:
    return Path(card_path).stem


def write_json_atomic(path: Path, data: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f".{path.name}.{os.getpid()}.tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    os.replace(tmp, path)


# ---------------------------------------------------------------- 任務卡

SECTION_NAMES = ("目標", "檔案租約", "介面原文", "易混淆名稱", "完成證明", "禁止事項", "已知狀態")
HEADER_KEYS = ("run", "食譜卡", "子系統", "基準", "風險")
# 選填的卡頭欄位：沒寫就用預設，舊卡照樣合格。
OPTIONAL_HEADER_KEYS = ("寫法", "寫手")
# 寫手可以用的模型等級。★ 不放 opus：審查員是 opus，寫手也用 opus，「審查用不同模型」就失效了。
WRITER_MODELS = ("sonnet", "haiku")
DEFAULT_WRITER_MODEL = "sonnet"
STYLE_KINDS = ("照既有", "指定", "空白")
_HEAD_SEP = r"\s*(?:——|—|--|：|:)\s*"
_FIELD = re.compile(r"^-\s*([^：:]+?)\s*[：:]\s*(.*)$")
# ★ 標記可以寫在同一對括號（新增、測試），也可以分開寫（新增）（測試）：2026-11-08 試跑時中樞寫成後者，
#   舊的寫法只認一對括號，整行被靜默略過，租約少了那個檔，寫手就被擋。check_card 現在也會抓解析不了的租約行。
_LEASE = re.compile(r"^-\s*`([^`]+)`\s*((?:[（(][^）)]*[）)]\s*)*)\s*(?:[：:]\s*(.*))?$")
_TAG_GROUP = re.compile(r"[（(]([^）)]*)[）)]")
_SOURCE = re.compile(r"^(?:—|--|——)\s*`([^`:]+):(\d+)(?:-(\d+))?`")
# 想寫出處但寫壞的行：破折號開頭，或 `--` 後面接空白、反引號、行尾。`--` 緊接著字的是原文，不是出處。
# ★ 2026-12-04 cgu-campusbus：引用 CSS 自訂屬性（`--order-ink: #123;`）的原文行被當成寫壞的出處行，卡過不了。
_SOURCE_ATTEMPT = re.compile(r"^(?:—|--(?=[\s`]|$))")
# 「寫法」裡長得像檔案路徑的反引號：沒有空白、括號和 CSS／程式的符號，不以 - 開頭，而且有目錄或副檔名。
# ★ 2026-12-04 cgu-campusbus：說明文字裡的 `var(--x)` 被當成範例檔，報「不存在」。
_PATHLIKE = re.compile(r"^(?!-)[^\s()（）{}\[\]<>;=,#$*]+$")
_HAS_DIR_OR_EXT = re.compile(r"/|\.[A-Za-z0-9]+$")
_LINE_SUFFIX = re.compile(r":\d+(?:-\d+)?$")
_EXPECT = re.compile(r"^(紅|綠|不適用)")


@dataclass
class LeaseEntry:
    path: str
    new: bool = False
    test: bool = False
    deleted: bool = False
    note: str = ""


@dataclass
class Quote:
    text: str
    path: str
    start: int
    end: int


@dataclass
class Proof:
    command: str | None = None
    manual: str | None = None
    self_test: str | None = None
    before: str = ""
    after: str = ""

    @property
    def before_state(self) -> str | None:
        m = _EXPECT.match(self.before.strip())
        return m.group(1) if m else None

    @property
    def after_state(self) -> str | None:
        m = _EXPECT.match(self.after.strip())
        return m.group(1) if m else None


@dataclass
class Card:
    path: Path
    title: str = ""
    fields: dict = field(default_factory=dict)
    sections: dict = field(default_factory=dict)
    lease: list = field(default_factory=list)
    quotes: list = field(default_factory=list)
    quote_errors: list = field(default_factory=list)
    proof: Proof | None = None

    @property
    def id(self) -> str:
        return card_id(self.path)

    @property
    def kind(self) -> str | None:
        raw = self.fields.get("食譜卡", "").strip().strip("`")
        return raw if raw in KINDS else KIND_ALIASES.get(raw)

    @property
    def subsystem(self) -> str:
        return self.fields.get("子系統", "").strip().strip("`")

    @property
    def risk(self) -> str | None:
        raw = self.fields.get("風險", "").strip()
        for level in ("一般", "高"):
            if raw.startswith(level):
                return level
        return None

    @property
    def risk_reason(self) -> str:
        raw = self.fields.get("風險", "").strip()
        return re.sub(r"^(一般|高)\s*(?:——|—|--|：|:)?\s*", "", raw)

    @property
    def writer_model(self) -> str | None:
        """卡頭「寫手」指定的模型等級；沒寫回預設。寫了不認得的值回 None（check_card 會報）。"""
        raw = self.fields.get("寫手", "").strip()
        if not raw:
            return DEFAULT_WRITER_MODEL
        head = re.split(_HEAD_SEP, raw, maxsplit=1)[0].strip().strip("`").lower()
        return head if head in WRITER_MODELS else None

    @property
    def writer_reason(self) -> str:
        parts = re.split(_HEAD_SEP, self.fields.get("寫手", "").strip(), maxsplit=1)
        return parts[1].strip() if len(parts) > 1 else ""

    @property
    def style(self) -> tuple[str | None, str]:
        """卡頭「寫法」：(種類, 後面的內容)。沒寫＝照既有；寫了不認得的開頭，種類回 None。"""
        raw = self.fields.get("寫法", "").strip()
        if not raw:
            return "照既有", ""
        for kind in STYLE_KINDS:
            if raw.startswith(kind):
                return kind, re.sub(rf"^{_HEAD_SEP}", "", raw[len(kind):]).strip()
        return None, raw

    @property
    def style_examples(self) -> list[str]:
        """「寫法：照既有——範例 `a.py`、`b.py`」裡反引號包住的路徑（結尾的 `:行號` 去掉）。
        只取長得像路徑的：說明文字裡的 `var(--x)`、`--role-ink` 不是範例檔。"""
        kind, rest = self.style
        if kind != "照既有":
            return []
        found = [_LINE_SUFFIX.sub("", raw.strip()) for raw in re.findall(r"`([^`]+)`", rest)]
        return [path for path in found if _PATHLIKE.match(path) and _HAS_DIR_OR_EXT.search(path)]


def _section_key(heading: str) -> str:
    heading = heading.strip()
    for name in SECTION_NAMES:
        if heading.startswith(name):
            return name
    return heading


def parse_card(path: Path) -> Card:
    text = Path(path).read_text(encoding="utf-8")
    card = Card(path=Path(path))
    current = None
    for raw in text.splitlines():
        line = raw.rstrip()
        if line.startswith("# ") and not card.title:
            card.title = line[2:].strip()
            continue
        if line.startswith("## "):
            current = _section_key(line[3:])
            card.sections.setdefault(current, [])
            continue
        if current is None:
            m = _FIELD.match(line.strip())
            if m and m.group(1).strip() in HEADER_KEYS + OPTIONAL_HEADER_KEYS:
                card.fields[m.group(1).strip()] = m.group(2).strip()
            continue
        card.sections[current].append(line)
    card.lease = _parse_lease(card.sections.get("檔案租約", []))
    card.quotes, card.quote_errors = _parse_quotes(card.sections.get("介面原文", []))
    if "完成證明" in card.sections:
        card.proof = _parse_proof(card.sections["完成證明"])
    return card


def _parse_lease(lines: list[str]) -> list[LeaseEntry]:
    entries = []
    for line in lines:
        m = _LEASE.match(line.strip())
        if not m:
            continue
        tags = [t for group in _TAG_GROUP.findall(m.group(2) or "") for t in re.split(r"[、,，\s]+", group) if t]
        path = m.group(1).strip()
        if path.startswith("./"):
            path = path[2:]
        entries.append(LeaseEntry(path=path, new="新增" in tags, test="測試" in tags, deleted="刪除" in tags,
                                  note=(m.group(3) or "").strip()))
    return entries


def _parse_quotes(lines: list[str]) -> tuple[list[Quote], list[str]]:
    quotes, errors, buf = [], [], []
    for line in lines + [""]:
        stripped = line.strip()
        if stripped.startswith(">"):
            body = stripped[1:].strip() if stripped != ">" else ""
            m = _SOURCE.match(body)
            if m:
                text = "\n".join(buf).strip()
                if not text:
                    errors.append(f"出處 `{m.group(1)}:{m.group(2)}` 前面沒有原文")
                else:
                    start = int(m.group(2))
                    quotes.append(Quote(text, m.group(1), start, int(m.group(3) or start)))
                buf = []
            elif _SOURCE_ATTEMPT.match(body):
                errors.append(f"出處格式要是「— `路徑:行號`」或「— `路徑:起-迄`」：{body[:60]}")
                buf = []
            else:
                buf.append(body)
        elif buf and stripped == "":
            errors.append(f"這段原文沒有出處行：{buf[0][:60]}")
            buf = []
    return quotes, errors


def _parse_proof(lines: list[str]) -> Proof:
    proof = Proof()
    for line in lines:
        m = _FIELD.match(line.strip())
        if not m:
            continue
        key, value = m.group(1).strip(), m.group(2).strip()
        cm = re.match(r"^`(.+)`$", value)
        if key == "指令":
            proof.command = cm.group(1) if cm else value
        elif key == "寫手自測":
            proof.self_test = cm.group(1) if cm else value
        elif key == "操作":
            proof.manual = value
        elif key == "修前預期":
            proof.before = value
        elif key == "修後預期":
            proof.after = value
    return proof


def section_text(card: Card, name: str) -> str:
    return "\n".join(card.sections.get(name, [])).strip()


def lease_allows(card: Card, rel: str, phase: str | None = None) -> bool:
    """寫手能不能改 rel：要是租約裡的檔（或租約寫成 `目錄/**` 的底下）；phase=test 時只准標（測試）的那幾條。"""
    for entry in card.lease:
        if phase == "test" and not entry.test:
            continue
        pattern = entry.path
        if pattern.endswith("/"):
            pattern += "**"
        if matches(rel, pattern):
            return True
    return False
