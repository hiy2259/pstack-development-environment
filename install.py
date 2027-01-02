#!/usr/bin/env python3
"""Claude Code 개발 환경의 설치기. ~/.claude(또는 CLAUDE_CONFIG_DIR)에 규칙, 훅, 설정, 플러그인을 놓고 되돌린다.
입구는 bin/cli.mjs 다. 입구가 미리 필요한 프로그램을 보고 나서 인자를 그대로 이 파일에 넘긴다. 명령은 맨 아래의 COMMANDS 에 있다.

지키는 것
- 파일마다 상태를 classify 하나로 판정하고, 명령이 모두 그 판정을 쓴다. 겹친 파일 가운데 고르지 않은 것이 하나라도 있으면 아무것도 쓰지 않는다.
- 쓰기 전에 덮을 파일의 사본과 할 일을 설치 기록(.devkit-setup/installed.json)에 먼저 남긴다. 그래서 끊겨도 다시 부르면 이어서 하고,
  되돌리기는 우리가 더한 것만 뺀다. 사용자가 고친 파일은 지우지 않는다.
- 파일은 같은 폴더의 임시 파일에 쓴 뒤 이름을 바꿔 놓는다. 어느 순간에 끊겨도 옛 내용이거나 새 내용이다.
- 업데이트하기 바로 앞의 모습 하나를 남겨 rollback 이 그대로 되돌린다.
- Claude Code 가 없으면 플러그인만 남기고 나머지를 설치한다. 다시 부르면 남은 플러그인을 설치한다.

Python 3.11 이상, 표준 라이브러리만 쓴다.
"""
from __future__ import annotations

import sys

if sys.version_info < (3, 11):
    sys.exit("✘ Python 3.11 이상이 필요합니다. bin/cli.mjs 로 부르면 알맞은 python3 를 찾습니다.")

import argparse
import copy
import hashlib
import io
import json
import os
import platform
import re
import shlex
import shutil
import stat
import subprocess
import tempfile
import zipfile
import zlib
from collections import Counter
from dataclasses import dataclass, field, replace
from enum import Enum
from pathlib import Path
from typing import Any, Callable, Collection, Iterable

PACKAGE = Path(__file__).resolve().parent
COMMAND = "npx --allow-git=all github:hiy2259/pstack-development-environment"
STORE = ".devkit-setup"
TEMP_MARK = ".devkit-setup-"
SCHEMA = 1

Json = dict[str, Any]


class Stop(Exception):
    """멈추는 까닭. 사람에게 그대로 보인다. 고치는 법까지 담는다."""


def sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


# ── 패키지 ─────────────────────────────────────────────────────

@dataclass(frozen=True)
class Package:
    version: str
    files: dict[str, str]   # 설정 폴더 기준 경로 → sha256
    settings: Json
    plugins: Json
    leaves_stubs = True     # 빠지는 훅을 한 버전 동안 빈 훅으로 둘지

    @staticmethod
    def load() -> Package:
        try:
            files = {f["path"]: f["sha256"] for f in json.loads((PACKAGE / "files.json").read_bytes())}
            settings, plugins = (json.loads((PACKAGE / "payload" / n).read_bytes()) for n in ("settings.json", "plugins.json"))
            version = (PACKAGE / "VERSION").read_text(encoding="utf-8")
            broken = [p for p, digest in files.items() if sha256((PACKAGE / "payload/claude" / p).read_bytes()) != digest]
        except (OSError, ValueError, KeyError) as e:
            raise Stop(f"패키지를 읽지 못했습니다({e}). 패키지를 다시 받으세요.") from e
        if broken:
            raise Stop(f"패키지의 파일이 만든 때와 다릅니다: {', '.join(broken[:5])}{' …' if len(broken) > 5 else ''}. "
                       "같은 명령을 다시 실행하고, 그래도 같으면 패키지 관리자에게 알리세요.")
        return Package(version, files, settings, plugins)

    def read(self, rel: str) -> bytes:
        return (PACKAGE / "payload/claude" / rel).read_bytes()

    def put(self, rel: str, path: Path) -> None:
        write_atomic(path, self.read(rel), mode_of(path, 0o644))


# ── 설치할 자리와 설치 기록 ────────────────────────────────────

@dataclass(frozen=True)
class Place:
    root: Path   # 설정 폴더
    home: Path

    @staticmethod
    def find() -> Place:
        home = Path.home()
        root = Path(os.environ.get("CLAUDE_CONFIG_DIR") or home / ".claude").expanduser().absolute()
        if os.path.lexists(root) and not root.is_dir():
            raise Stop(f"{root} 가 폴더가 아닙니다. 치우거나 고친 뒤 다시 실행하세요.")
        return Place(root, home)

    @property
    def record(self) -> Path:
        return self.root / STORE / "installed.json"

    @property
    def previous(self) -> Path:
        """바로 앞 버전. 모양은 save_previous 에 있다."""
        return self.root / STORE / "previous.zip"

    @property
    def settings(self) -> Path:
        """settings.json 이 심볼릭 링크면 가리키는 진짜 파일. 링크를 끊지 않고 그 파일을 고친다."""
        path = self.root / "settings.json"
        if path.is_symlink() and not path.exists():
            raise Stop(f"{path} 가 없는 곳({os.readlink(path)})을 가리키는 심볼릭 링크입니다. 링크를 고친 뒤 다시 실행하세요.")
        if path.exists() and not path.is_file():
            raise Stop(f"{path} 가 파일이 아닙니다. 치운 뒤 다시 실행하세요.")
        return Path(os.path.realpath(path))


# 예전 설치기가 남긴 기록을 최신 설치기가 읽는다. 그래서 새 칸은 빈 값이 「그 정보가 없음」을 뜻하게 더한다(모자란 칸은 read_record 가 채운다).
# 칸의 뜻을 바꾸거나 칸을 빼려면 SCHEMA 를 올리고, 옛 형식의 기록을 새 형식으로 옮기는 코드를 read_record 에 둔다.

def empty_record() -> Json:
    return {"schema": SCHEMA, "version": "", "finished": False, "files": {}, "kept": {}, "links": {}, "dirs": [],
            "settings": None, "git": None, "plugins": {"markets": {}, "ids": {}}, "pins": {}}   # pins 는 설치한 버전의 plugins.json


def read_record(record: Json, path: Path) -> Json:
    """path 에서 꺼낸 설치 기록에 모자란 칸을 채운다."""
    if record["schema"] != SCHEMA:
        raise Stop(f"{path} 에 적힌 설치 기록의 형식이 {record['schema']} 인데, 이 설치기는 형식 {SCHEMA} 만 읽습니다. 다른 버전의 설치기가 남긴 기록입니다. "
                   f"아무것도 바꾸지 않았습니다. {COMMAND} 를 다시 실행하고, 그래도 같으면 패키지 관리자에게 알리세요.")
    return {**empty_record(), **record}


def load_record(place: Place) -> Json | None:
    try:
        return read_record(json.loads(place.record.read_bytes()), place.record)
    except FileNotFoundError:
        return None
    except (ValueError, KeyError, TypeError) as e:
        raise Stop(f"설치 기록 {place.record} 이 깨져 있어 읽지 못했습니다({e}). 무엇을 설치했는지 알 수 없어 아무것도 하지 않습니다. "
                   "패키지 관리자에게 알리세요.") from e


# ── 디스크에 쓰기 ──────────────────────────────────────────────

def write_atomic(path: Path, data: bytes, mode: int) -> None:
    fd, tmp = tempfile.mkstemp(dir=path.parent, prefix=f".{path.name}{TEMP_MARK}")
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(data)
            f.flush()
            os.fsync(f.fileno())
        os.chmod(tmp, mode)
        os.replace(tmp, path)
    except BaseException:
        if os.path.lexists(tmp):
            os.unlink(tmp)
        raise


def put_or_drop(path: Path, data: bytes | None, mode: int) -> None:
    """data 가 None 이면 파일을 없앤다. mode 는 파일이 없을 때의 권한이다."""
    if data is None:
        path.unlink(missing_ok=True)
    else:
        path.parent.mkdir(parents=True, exist_ok=True)
        write_atomic(path, data, mode_of(path, mode))


def save_record(place: Place, record: Json) -> None:
    data = (json.dumps(record, ensure_ascii=False, indent=1, sort_keys=True) + "\n").encode()
    if place.record.is_file() and place.record.read_bytes() == data:
        return
    place.record.parent.mkdir(parents=True, exist_ok=True)
    write_atomic(place.record, data, 0o600)


def sweep_temps(place: Place, folders: Iterable[Path]) -> None:
    """끊긴 설치가 남긴 임시 파일을 치운다. 이름은 write_atomic 이 만든 것뿐이다."""
    store = place.root / STORE
    for folder in {store, *(p for p in store.rglob("*") if p.is_dir()), *folders}:
        if folder.is_dir():
            for entry in list(os.scandir(folder)):
                if entry.name.startswith(".") and TEMP_MARK in entry.name:
                    os.unlink(entry.path)


def mode_of(path: Path, default: int) -> int:
    return stat.S_IMODE(path.stat().st_mode) if path.is_file() and not path.is_symlink() else default


# ── 파일의 상태 ────────────────────────────────────────────────

class State(Enum):
    ABSENT = "없음"
    SAME = "같음"
    OUTDATED = "옛 버전"      # 우리가 설치했고 사용자가 고치지 않았는데 패키지가 바뀌었다
    EDITED = "고친 파일"      # 우리가 설치한 뒤 사용자가 고쳤다
    FOREIGN = "다른 파일"     # 우리가 설치하지 않았는데 내용이 다르다
    RETIRED = "빠진 파일"     # 우리가 설치했고 새 패키지에는 없다
    LINKED = "링크인 폴더"    # 스킬 폴더 자리에 심볼릭 링크가 있다
    BLOCKED = "파일이 아님"   # 파일 자리에 폴더나 끊긴 링크가 있다
    KEPT = "지금 파일 유지"       # 사용자가 --keep 으로 고른 것


class Action(Enum):
    CREATE = "새로 놓음"
    REPLACE = "바꿈"
    UNLINK = "링크를 폴더로 바꿈"
    DELETE = "지움"
    EMPTY = "빈 훅으로 바꿈"
    RESTORE = "원래 파일로 되돌림"
    ADOPT = "그대로 둠(이미 같음)"
    LEAVE = "그대로 둠"
    KEEP = "지금 파일을 그대로 둠"
    FORGET = "그대로 두고 관리만 멈춤"
    CONFLICT = "충돌"


QUIET = frozenset({Action.LEAVE, Action.ADOPT, Action.KEEP})


@dataclass(frozen=True)
class Node:
    """디스크의 한 자리에 있는 것."""
    digest: str | None         # 파일 내용(링크면 가리키는 파일의 내용)의 sha256
    link: str | None = None    # 심볼릭 링크면 가리키는 곳
    odd: bool = False          # 있기는 한데 파일로 읽을 수 없다


def look(path: Path) -> Node:
    link = os.readlink(path) if path.is_symlink() else None
    if not os.path.lexists(path):
        return Node(None)
    return Node(sha256(path.read_bytes()), link) if path.is_file() else Node(None, link, odd=True)


def classify(want: str | None, node: Node, entry: Json | None) -> State:
    """want 는 패키지에 든 내용의 해시(패키지에 없으면 None), entry 는 설치 기록의 그 파일 칸이다.
    entry 의 before 는 끊긴 설치가 바꾸려던 내용이다. 디스크가 그것이면 아직 바꾸지 못한 것이라 옛 버전으로 보고 이어서 바꾼다."""
    if node.digest is None:
        return State.BLOCKED if node.odd else State.ABSENT
    if node.digest == want:
        return State.SAME
    if entry is None:
        return State.FOREIGN
    if node.digest in (entry["sha256"], entry.get("before")) and node.link in (None, entry.get("link"), entry.get("backup", {}).get("link")):
        return State.OUTDATED if want else State.RETIRED
    return State.EDITED


def decide(state: State, want: str | None, node: Node, entry: Json | None, choice: str | None) -> Action:
    if want is None:
        if state is State.RETIRED and entry and entry["origin"] != "same":
            return Action.DELETE if entry["origin"] == "created" else Action.RESTORE
        return Action.FORGET
    if state is State.ABSENT:
        return Action.CREATE
    if state is State.SAME:
        return Action.LEAVE if entry else Action.ADOPT
    if state is State.OUTDATED:
        return Action.REPLACE
    if choice == "mine":
        return Action.KEEP
    if choice == "new" and (state is not State.BLOCKED or node.link):
        return Action.REPLACE
    return Action.CONFLICT


def stub(rel: str) -> bytes:
    """빠진 훅 자리에 두는 빈 훅. 부르면 아무 일도 하지 않고 0 으로 끝난다."""
    return f"{'//' if rel.endswith('js') else '#'} 새 버전에서 빠진 훅입니다. 열려 있던 세션이 불러도 오류가 나지 않게 두었고, 다음 업데이트에서 지웁니다.\n".encode()


def retire(version: str, rel: str, node: Node, entry: Json) -> Action:
    """지울 훅을 이 버전에서 바로 지울지. 열려 있는 세션이 없는 파일을 부르면 도구 호출이 막힐 수 있어, 빠진 버전(retired)에서는 빈 훅으로 두고 그다음 버전에서 지운다."""
    if entry.get("retired", version) != version:
        return Action.DELETE
    return Action.LEAVE if node.digest == sha256(stub(rel)) else Action.EMPTY


@dataclass(frozen=True)
class Step:
    path: str
    state: State
    action: Action
    node: Node


class Choices:
    """--replace 과 --keep. 폴더를 적으면 그 아래 파일 모두에 맞는다."""

    def __init__(self, place: Place, new: list[str], mine: list[str]) -> None:
        self.picked = {self._rel(place, p): side for side, paths in (("new", new), ("mine", mine)) for p in paths}
        both = {self._rel(place, p) for p in new} & {self._rel(place, p) for p in mine}
        if both:
            raise Stop(f"같은 경로를 --replace 과 --keep 에 함께 적었습니다: {', '.join(sorted(both))}")

    @staticmethod
    def _rel(place: Place, text: str) -> str:
        path = Path(text).expanduser()
        if path.is_absolute():
            if not path.is_relative_to(place.root):
                raise Stop(f"{text} 는 {place.root} 아래의 경로가 아닙니다. plan 에 나온 이름을 그대로 적으세요.")
            path = path.relative_to(place.root)
        return path.as_posix().rstrip("/")

    def of(self, rel: str) -> str | None:
        for part in [rel, *(p.as_posix() for p in Path(rel).parents)]:
            if part in self.picked:
                return self.picked[part]
        return None

    def check(self, known: Iterable[str]) -> None:
        known = list(known)
        lost = [p for p in self.picked if not any(k == p or k.startswith(p + "/") for k in known)]
        if lost:
            raise Stop(f"패키지에 없는 경로입니다: {', '.join(lost)}. plan 에 나온 이름을 그대로 적으세요.")


def unit_of(rel: str) -> str | None:
    """스킬 폴더는 한 벌이다. npx skills 같은 도구가 폴더째 심볼릭 링크로 거는 일이 많아 따로 본다."""
    parts = rel.split("/")
    return "/".join(parts[:2]) if parts[0] == "skills" and len(parts) > 2 else None


def plan_files(pkg: Package, place: Place, record: Json, choices: Choices) -> list[Step]:
    paths = sorted(set(pkg.files) | set(record["files"]))
    steps: list[Step] = []
    skip: dict[str, bool] = {}   # 스킬 폴더 → 링크를 걷고 새로 놓을지(True), 그 아래를 건드리지 않을지(False)
    for unit in sorted({u for u in map(unit_of, paths) if u}):
        spot = place.root / unit
        wanted = any(p.startswith(unit + "/") for p in pkg.files)
        if not spot.is_symlink():
            continue
        choice, node = choices.of(unit), Node(None, os.readlink(spot), odd=True)
        pending = not record["finished"] and record["links"].get(unit) == node.link
        if wanted and (choice == "new" or pending):
            steps.append(Step(unit, State.LINKED, Action.UNLINK, node))
            skip[unit] = True
        elif not wanted or choice == "mine" or unit in record["kept"]:
            steps.append(Step(unit, State.KEPT, Action.KEEP, node))
            skip[unit] = False
        else:
            steps.append(Step(unit, State.LINKED, Action.CONFLICT, node))
            skip[unit] = False
    for rel in paths:
        unit, want, entry = unit_of(rel), pkg.files.get(rel), record["files"].get(rel)
        if unit in skip:
            if skip[unit] and want:
                steps.append(Step(rel, State.ABSENT, Action.CREATE, Node(None)))
            continue
        check_parents(place.root, rel)
        node, choice = look(place.root / rel), choices.of(rel)
        if rel in record["kept"]:
            if want and choice != "new" and node.digest != want:
                steps.append(Step(rel, State.KEPT, Action.KEEP, node))
                continue
            entry = entry or record["kept"][rel].get("entry")
        state = classify(want, node, entry)
        action = decide(state, want, node, entry, choice)
        if action is Action.DELETE and entry and pkg.leaves_stubs and rel.startswith("hooks/"):
            action = retire(pkg.version, rel, node, entry)
        steps.append(Step(rel, state, action, node))
    return steps


def calls(place: Place, start: str, files: Collection[str]) -> tuple[list[str], list[str]]:
    """이 파일과, 이것이 이름을 적어 부르는 같은 폴더의 파일(files 가운데서). 부르는 파일이 또 다른 파일을 부를 수 있어 끝까지 따라간다. 둘째는 읽은 글이다."""
    group, texts = [start], []
    for rel in group:
        path = place.root / rel
        if path.is_file():
            texts.append(path.read_text(encoding="utf-8", errors="replace"))
            group += [r for r in files if r not in group and Path(r).parent == Path(start).parent and Path(r).name in texts[-1]]
    return group, texts


def leave_called(place: Place, steps: list[Step]) -> tuple[list[Step], list[str]]:
    """사용자가 고쳐서 남기는 코드가 부르는 파일은 지우거나 비우지 않고 함께 남긴다. 없으면 남긴 훅이 오류로 끝나 아무것도 막지 못한다. 둘째는 그렇게 남긴 파일이다."""
    going = [s.path for s in steps if s.action in (Action.DELETE, Action.EMPTY)]
    held = [s.path for s in steps if (s.action is Action.KEEP or (s.action is Action.FORGET and s.state is State.EDITED)) and Path(s.path).suffix in (".mjs", ".sh", ".py")]
    needed = {rel for path in held for rel in calls(place, path, going)[0][1:]}
    return [replace(s, action=Action.FORGET) if s.path in needed else s for s in steps], sorted(needed)


def check_parents(root: Path, rel: str) -> None:
    for parent in list(Path(rel).parents)[:-1]:
        spot = root / parent
        if os.path.lexists(spot) and not spot.is_dir():
            raise Stop(f"{spot} 가 폴더가 아니어서 그 아래에 {rel} 을 놓을 수 없습니다. 치우거나 고친 뒤 다시 실행하세요.")


# ── settings.json ──────────────────────────────────────────────
# 우리가 더한 값(Added)은 {"values": {칸: 값}, "lists": {권한 목록: [값]}, "hooks": [{event, matcher, hook}], "created": [빈 채로 만든 칸]} 이다.
# 칸 이름은 "outputStyle" 이나 "enabledPlugins/pstack@cursor-plugins" 처럼 한두 단계 경로다.

MAPS = ("enabledPlugins", "extraKnownMarketplaces")
LISTS = ("allow", "ask", "deny")


def parse_settings(raw: bytes | None, where: Path) -> Json:
    if raw is None or not raw.strip():
        return {}

    def pairs(items: list[tuple[str, Any]]) -> Json:
        out = dict(items)
        if len(out) != len(items):
            raise ValueError("같은 이름의 칸이 두 번 있습니다")
        return out
    try:
        data = json.loads(raw.decode("utf-8"), object_pairs_hook=pairs)
    except ValueError as e:
        raise Stop(f"{where} 를 JSON 으로 읽지 못했습니다({e}). 이 파일을 고친 뒤 다시 실행하세요. 아무것도 바꾸지 않았습니다.") from e
    is_map = lambda v: isinstance(v, dict)
    ok = is_map(data) and all(is_map(data.get(k, {})) for k in (*MAPS, "hooks", "permissions"))
    ok = ok and all(isinstance(data.get("permissions", {}).get(k, []), list) for k in LISTS)
    ok = ok and all(isinstance(groups, list) and all(is_map(g) and isinstance(g.get("hooks", []), list) and all(map(is_map, g.get("hooks", [])))
                                                     for g in groups) for groups in data.get("hooks", {}).values())
    if not ok:
        raise Stop(f"{where} 의 hooks, permissions, enabledPlugins, extraKnownMarketplaces 가운데 Claude Code 문서와 모양이 다른 칸이 있습니다. "
                   "이 파일을 고친 뒤 다시 실행하세요. 아무것도 바꾸지 않았습니다.")
    return data


def dump_settings(value: Json, raw: bytes | None) -> bytes:
    """사용자가 쓰던 들여쓰기와 한글 표기, 끝 줄바꿈을 따른다."""
    text = raw.decode("utf-8") if raw else ""
    indented = re.search(r"^([ \t]+)\S", text, re.M)
    escaped = "\\u" in text and text.isascii()
    end = "\n" if not text or text.endswith("\n") else ""
    write = lambda ascii_only: (json.dumps(value, ensure_ascii=ascii_only, indent=indented[1] if indented else "  ") + end).encode("utf-8")
    try:
        return write(escaped)
    except UnicodeEncodeError:   # 짝이 없는 서로게이트는 \u 표기로만 쓸 수 있다
        return write(True)


def slot(settings: Json, name: str) -> tuple[Json | None, str]:
    top, _, key = name.partition("/")
    return (settings.get(top), key) if key else (settings, top)


def hooks_in(settings: Json) -> list[Json]:
    return [{"event": ev, "matcher": g.get("matcher") or "", "hook": h}
            for ev, groups in settings.get("hooks", {}).items() for g in groups for h in g.get("hooks", [])]


def remove_hook(settings: Json, item: Json) -> None:
    groups = settings.get("hooks", {}).get(item["event"], [])
    for g in groups:
        if (g.get("matcher") or "") == item["matcher"] and item["hook"] in g.get("hooks", []):
            g["hooks"].remove(item["hook"])
            if not g["hooks"]:
                groups.remove(g)
            return


# 우리가 등록하는 모양의 명령. 뒤에 인자나 출력 돌리기가 붙은 것까지 우리 것으로 보고, 다른 명령을 이어 쓴 것은 사용자의 것으로 본다.
OURS = re.compile(r'\w+ "\$\{CLAUDE_CONFIG_DIR:-\$HOME/\.claude\}/([^"]+)"(?:\s[^;&|\n]*)?')


def script_of(item: Any) -> str | None:
    """훅이나 상태줄의 명령이 우리 것이면 그 명령이 부르는 파일(설정 폴더 기준). timeout, matcher, padding 은 보지 않는다."""
    found = OURS.fullmatch(str(item.get("command"))) if isinstance(item, dict) else None
    return found[1] if found else None


def scripts_in(settings: Json) -> set[str]:
    """등록된 훅과 상태줄이 부르는 우리 파일."""
    return {rel for item in [*(h["hook"] for h in hooks_in(settings)), *settings.values()] if (rel := script_of(item))}


def drop_dead(settings: Json, gone: set[str]) -> Json:
    """지울 파일을 부르는 훅 등록과 상태줄을 뺀다. 남으면 없는 파일을 부르고, Ubuntu 의 sh 는 그때 2 로 끝나 도구 호출을 막는다."""
    out = copy.deepcopy(settings)
    for item in hooks_in(out):
        if script_of(item["hook"]) in gone:
            remove_hook(out, item)
    for name in [k for k, v in out.items() if script_of(v) in gone]:
        del out[name]
    return out


def custom_calls(settings: Json, files: Collection[str]) -> list[tuple[str, str, str]]:
    """이 파일들을 부르지만 사용자가 다른 명령을 이어 쓰거나 경로를 바꿔 우리 모양이 아닌 등록. (칸, 명령, 부르는 파일)"""
    items = [(h["event"], h["hook"]) for h in hooks_in(settings)] + [(k, v) for k, v in settings.items() if isinstance(v, dict)]
    return [(name, item["command"], rel) for name, item in items if script_of(item) is None for rel in files if f"/{rel}" in str(item.get("command"))]


def prune(settings: Json, created: list[str]) -> None:
    for name in sorted(created, key=lambda n: -n.count("/")):
        holder, key = slot(settings, name)
        if holder is not None and holder.get(key) in ({}, []):
            del holder[key]


def flatten(fragment: Json) -> tuple[Json, dict[str, list[str]], list[Json]]:
    values = {k: v for k, v in fragment.items() if k not in (*MAPS, "hooks", "permissions")}
    values |= {f"{m}/{k}": v for m in MAPS for k, v in fragment.get(m, {}).items()}
    return values, {k: fragment.get("permissions", {}).get(k, []) for k in LISTS}, hooks_in(fragment)


def unflatten(added: Json) -> Json:
    """더한 값을 다시 payload/settings.json 의 모양으로 만든다."""
    out: Json = {**{m: {} for m in MAPS}, "permissions": added["lists"], "hooks": {}}
    for name, value in added["values"].items():
        holder, key = slot(out, name)
        assert holder is not None
        holder[key] = value
    for item in added["hooks"]:
        out["hooks"].setdefault(item["event"], []).append({"matcher": item["matcher"], "hooks": [item["hook"]]})
    return out


def merge(current: Json, fragment: Json, earlier: list[Json]) -> tuple[Json, Json]:
    """사용자의 설정에 조각을 더한다. 사용자가 정한 값은 그대로 두고, 전에 우리가 더한 값(earlier)만 새 값으로 바꾸거나 뺀다."""
    new = copy.deepcopy(current)
    values, lists, hooks = flatten(fragment)
    created = {c for e in earlier for c in e["created"]}
    added: Json = {"values": {}, "lists": {k: [] for k in LISTS}, "hooks": []}

    def room(name: str, empty: Any) -> Any:
        holder, key = slot(new, name)
        assert holder is not None
        if key not in holder:
            holder[key] = empty
            created.add(name)
        return holder[key]

    for name in {n for e in earlier for n in e["values"]} - set(values):
        holder, key = slot(new, name)
        if holder and key in holder and any(e["values"].get(name) == holder[key] for e in earlier):
            del holder[key]
    for name, value in values.items():
        if "/" in name:
            room(name.split("/")[0], {})
        holder, key = slot(new, name)
        assert holder is not None
        if key not in holder or any(name in e["values"] and e["values"][name] == holder[key] for e in earlier):
            holder[key] = value
            added["values"][name] = value
    for name in LISTS:
        ours = {x for e in earlier for x in e["lists"][name]}
        have = new.get("permissions", {}).get(name, [])
        for x in ours - set(lists[name]):
            if x in have:
                have.remove(x)
        for x in lists[name]:
            if x not in have:
                room("permissions", {})
                have = room(f"permissions/{name}", [])
                have.append(x)
                ours.add(x)
            if x in ours:
                added["lists"][name].append(x)
    old = [h for e in earlier for h in e["hooks"]]
    for item in old:
        if item not in hooks:
            remove_hook(new, item)
    for item in hooks:
        same = [h for h in hooks_in(new) if (h["event"], h["matcher"], h["hook"].get("command")) ==
                (item["event"], item["matcher"], item["hook"]["command"])]
        if not same:
            room("hooks", {})
            room(f"hooks/{item['event']}", []).append(
                {**({"matcher": item["matcher"]} if item["matcher"] else {}), "hooks": [copy.deepcopy(item["hook"])]})
        if not same or (item in old and item in same):
            added["hooks"].append(item)
    prune(new, sorted(created))
    return new, {**added, "created": sorted(created)}


def strip(current: Json, earlier: list[Json], stay: Collection[str] = ()) -> Json:
    """우리가 더한 값만 뺀다. 사용자가 바꾼 값과, 남길 파일(stay)을 부르는 훅과 상태줄은 남는다."""
    ours = [{**e, "hooks": [h for h in e["hooks"] if script_of(h["hook"]) not in stay],
             "values": {k: v for k, v in e["values"].items() if script_of(v) not in stay}} for e in earlier]
    return merge(current, {}, ours)[0]


def user_owned(new: Json, fragment: Json) -> list[str]:
    values, _, _ = flatten(fragment)
    out = []
    for name, value in values.items():
        holder, key = slot(new, name)
        if holder is not None and holder.get(key) != value:
            out.append(name)
    return out


# ── 올릴 때의 검사 ─────────────────────────────────────────────
# git 전역 설정에 hook.devkit.command 와 hook.devkit.event 를 등록하면 git 2.54 이상이 올릴 때마다 devkit.py 를 실행한다. 등록은 이 두 칸만 바꾼다.
# 설치 기록의 git 칸은 {"path": 설정 파일(홈 폴더 안이면 홈 폴더부터의 경로), "backup": 등록하기 전의 사본(파일이 없었으면 None), "before": 등록하기 전의 두 칸, "set": 등록한 두 칸} 이다.
# 설치하는 동안에는 바꾸기 바로 앞의 두 칸을 "was" 에 함께 적어, 중간에 끊겨도 되돌릴 수 있게 한다.

HOOK = "hook.devkit"
Hook = dict[str, list[str]]   # 칸 이름 → 값. git 은 한 칸에 값을 여럿 둘 수 있다


def hook_in(raw: bytes) -> Hook:
    """git 설정 파일의 글에 있는 우리 두 칸."""
    done = subprocess.run(["git", "config", "--file", "-", "--null", "--get-regexp", rf"^{re.escape(HOOK)}\.(command|event)$"], input=raw, capture_output=True)
    if done.returncode not in (0, 1):   # 1 은 맞는 칸이 없다는 뜻이다
        raise Stop(f"git 전역 설정을 읽지 못했습니다: {done.stderr.decode(errors='replace').strip()}. 고친 뒤 다시 실행하세요. 아무것도 바꾸지 않았습니다.")
    found: Hook = {}
    for item in filter(None, os.fsdecode(done.stdout).split("\0")):
        name, _, value = item.partition("\n")
        found.setdefault(name, []).append(value)
    return found


def git(*args: str) -> None:
    done = subprocess.run(["git", *args], stdin=subprocess.DEVNULL, capture_output=True, text=True)
    if done.returncode:
        raise Stop(f"git {args[0]} 이 실패했습니다: {done.stderr.strip()[-600:]}")


def with_hook(raw: bytes, want: Hook) -> bytes:
    """우리 두 칸을 want 로 바꾼 글. 나머지는 git 이 그대로 둔다."""
    now = hook_in(raw)
    with tempfile.TemporaryDirectory(prefix="devkit-git.") as folder:
        path = Path(folder) / "config"
        path.write_bytes(raw)
        for name in sorted({*now, *want}):
            first, *rest = want.get(name) or [None]
            if first is None:
                git("config", "--file", str(path), "--unset-all", name)
            else:
                git("config", "--file", str(path), "--replace-all", name, first)
            for value in rest:
                git("config", "--file", str(path), "--add", name, value)
        return path.read_bytes()


def git_config(place: Place) -> Path:
    """git config --global 이 쓰는 파일. 링크면 가리키는 진짜 파일이다."""
    mine, xdg = place.home / ".gitconfig", Path(os.environ.get("XDG_CONFIG_HOME") or place.home / ".config") / "git/config"
    return Path(os.path.realpath(os.environ.get("GIT_CONFIG_GLOBAL") or (xdg if xdg.is_file() and not mine.exists() else mine)))


def recorded_config(place: Place, saved: Json) -> Path:
    return Path(os.path.realpath(place.home)) / saved["path"]   # 적힌 경로가 절대 경로면 그 경로가 된다


def hook_command(place: Place) -> str:
    """설치될 devkit.py 의 hook-command 가 낼 글. 설치하기 전에 견줄 수 있게, 이 패키지의 devkit.py 를 설치될 자리에 있는 것으로 보고 부른다."""
    sys.path.insert(0, str(PACKAGE / "payload/claude/helpers"))
    sys.dont_write_bytecode = True
    import devkit
    devkit.TOOL = str(place.root / "helpers/devkit.py")
    return devkit.hook_command().strip()


@dataclass(frozen=True)
class HookPlan:
    path: Path
    raw: bytes | None    # 지금 git 전역 설정
    new: bytes | None    # 바꾼 뒤의 git 전역 설정. None 이면 파일을 없앤다
    want: Hook           # 등록할 두 칸. 비면 등록하지 않는다
    note: str = ""


def plan_hook(place: Place, record: Json) -> HookPlan:
    path = recorded_config(place, record["git"]) if record["git"] else git_config(place)
    raw = path.read_bytes() if path.is_file() else None
    leave = lambda why: HookPlan(path, raw, raw, {}, f"올릴 때의 검사를 등록하지 않았습니다. {why}")
    if not find_program("git"):
        return leave("git 이 없습니다. git 을 설치한 뒤 같은 명령을 다시 실행하세요.")
    if not writable(path.parent) or (path.exists() and not path.is_file()):
        return leave(f"git 전역 설정 {path} 를 고칠 수 없습니다. 파일이고 쓸 권한이 있는지 확인하세요.")
    command = hook_command(place)
    if not command:
        return leave("등록할 명령이 비어 있습니다. 패키지를 다시 받으세요.")
    want = {f"{HOOK}.command": [command], f"{HOOK}.event": ["pre-push"]}
    return HookPlan(path, raw, raw if hook_in(raw or b"") == want else with_hook(raw or b"", want), want)


def undo_hook(place: Place, saved: Json, before: Hook, first: bytes | None) -> HookPlan:
    """설치 기록의 git 칸(saved)에 적힌 등록을 before 로 되돌리는 계획. first 는 before 일 때의 git 전역 설정이다(파일이 없었으면 None).
    그 뒤로 다른 곳을 고치지 않았으면 first 그대로, 고쳤으면 두 칸만 되돌린다."""
    path = recorded_config(place, saved)
    raw = path.read_bytes() if path.is_file() else None
    now = hook_in(raw or b"")
    if raw is None or now == before:
        return HookPlan(path, raw, raw, before)
    if now not in (saved["set"], saved.get("was")):
        return HookPlan(path, raw, raw, {}, f"{path} 의 {HOOK} 등록은 설치한 뒤 고친 것이라 남겼습니다. 필요 없으면 직접 지우세요.")
    left = first or b""
    if with_hook(left, now) != raw:
        left = with_hook(raw, before)
    return HookPlan(path, raw, None if first is None and not left.strip() else left, before)


def write_hook(hook: HookPlan) -> None:
    if hook.new != hook.raw:
        put_or_drop(hook.path, hook.new, 0o644)


# ── 플러그인 ───────────────────────────────────────────────────

@dataclass
class PluginPlan:
    commands: list[list[str]] = field(default_factory=list)
    fragment: Json = field(default_factory=lambda: {m: {} for m in MAPS})
    record: Json = field(default_factory=dict)
    must: dict[str, Json | None] = field(default_factory=dict)   # 끝난 뒤 깔려 있어야 하는 플러그인 → plugins.json 의 pin
    off: list[str] = field(default_factory=list)         # 꺼 두었거나 깔지 않는 플러그인
    other: list[str] = field(default_factory=list)       # 사용자가 먼저 깔아 버전이 다른 플러그인
    notices: list[str] = field(default_factory=list)


def read_state(path: Path, key: str | None = None) -> Json:
    """claude 가 적는 플러그인 기록. 깨져 있으면 무엇이 깔렸는지 알 수 없으므로 멈춘다."""
    try:
        data = json.loads(path.read_bytes())
        return data[key] if key else data
    except FileNotFoundError:
        return {}
    except (ValueError, KeyError, TypeError) as e:
        raise Stop(f"플러그인 기록 {path} 을 읽지 못했습니다({e}). claude plugin list 가 되는지 확인한 뒤 다시 실행하세요.") from e


def markets_now(place: Place) -> Json:
    return read_state(place.root / "plugins/known_marketplaces.json")


def every_install(place: Place) -> list[tuple[str, Json]]:
    """깔린 플러그인과 그 설치 기록. 같은 플러그인도 범위(user, project, local)마다 하나씩이다."""
    found = read_state(place.root / "plugins/installed_plugins.json", "plugins").items()
    return [(name, r) for name, rs in found for r in (rs if isinstance(rs, list) else [{**rs, "scope": "user"}])]


def installed_now(place: Place) -> dict[str, Json]:
    """사용자 범위에 깔린 플러그인 → 설치 기록."""
    return {name: r for name, r in every_install(place) if r.get("scope") == "user"}


def address(source: Json) -> tuple[str, str]:
    """등록 정보를 (저장소 주소, 커밋)으로. 짧은 이름, ssh, .git 의 차이를 없앤다."""
    url = f"https://github.com/{source['repo']}" if source.get("repo") else str(source.get("url") or source.get("path") or "")
    url = re.sub(r"^(ssh://)?git@github\.com[:/]", "https://github.com/", url)
    return url.removesuffix("/").removesuffix(".git"), str(source.get("ref") or "")


# plugins.json 의 pin 이 고정할 버전과 커밋이다. null 이면 고정하지 않는 플러그인이고, claude 가 스스로 등록하는 공식 마켓플레이스에서만 온다.
# 그 마켓플레이스는 커밋 고정을 거절하고, plugin install 이 등록까지 한다(2.1.345 부터). 그래서 우리가 등록하지도 지우지도 않는다.

def plan_plugins(pins: Json, place: Place, record: Json, settings: Json) -> PluginPlan:
    """pins 는 plugins.json 의 내용이다."""
    out = PluginPlan(record=copy.deepcopy(record["plugins"]))
    known, have = markets_now(place), installed_now(place)
    enabled, declared = settings.get("enabledPlugins", {}), settings.get("extraKnownMarketplaces", {})
    markets = {m["name"]: m for m in pins["marketplaces"]}
    added: set[str] = set()
    for p in pins["plugins"]:
        pid, name, pin = p["id"], p["id"].split("@")[1], p["pin"]
        installed = have.get(pid)
        if enabled.get(pid) is False:
            out.off.append(pid)
            if name in declared:
                out.fragment["extraKnownMarketplaces"][name] = declared[name]
            why = "규칙이 이 플러그인을 씁니다. " if pin else ""
            out.notices.append(f"{pid} 는 꺼 둔 그대로 두었습니다. {why}켜려면: claude plugin enable {pid} -s user, 그다음 {COMMAND}")
            continue
        install = ["plugin", "install", pid, "-s", "user", "-y"]
        if pin is None:
            out.fragment["enabledPlugins"][pid] = True
            if installed is None:
                out.commands.append(install)
                out.must[pid] = None
                out.record["ids"][pid] = True
            continue
        market, ours = markets[name], out.record["markets"].get(name, [])
        mine = {"source": "git", "url": market["url"], "ref": market["ref"]}
        source = known.get(name, {}).get("source") or declared.get(name, {}).get("source")
        same = source is not None and address(source) == address(mine)
        managed = source is None or (address(source)[0] == address(mine)[0] and address(source)[1] in ours)
        if not same and not managed:
            now = " ".join(address(source)).strip()
            if installed is None:
                out.off.append(pid)
                out.notices.append(f"{pid} 를 설치하지 않았습니다. {name} 마켓플레이스가 다른 주소나 커밋으로 이미 등록되어 있어({now}), 여기서 깔면 규칙을 맞춰 둔 "
                                   f"버전({pin['version']})과 달라집니다. 그 등록이 필요 없으면 claude plugin marketplace remove {name} 을 실행한 뒤 {COMMAND} 를 "
                                   "다시 실행하세요. 등록을 지우면 거기서 깐 플러그인도 함께 지워집니다.")
                continue
            out.fragment["enabledPlugins"][pid] = True
            if installed.get("gitCommitSha") != pin["commit"]:
                out.other.append(pid)
                out.notices.append(f"{pid} 는 이미 깔려 있어 그대로 두었습니다(지금 {installed.get('version')}, 규칙을 맞춰 둔 버전 {pin['version']}).")
            continue
        out.fragment["enabledPlugins"][pid] = True
        registered = known.get(name, {}).get("source")
        out.fragment["extraKnownMarketplaces"][name] = {"source": registered if same and registered else mine}
        if (registered is None or not same) and name not in added:
            out.commands.append(["plugin", "marketplace", "add", f"{market['url']}#{market['ref']}"])
            out.record["markets"][name] = sorted({*ours, market["ref"]})
            added.add(name)
        mine_too = pid in out.record["ids"]
        if installed is None:
            out.commands.append(install)
        elif installed.get("gitCommitSha") != pin["commit"]:
            if not mine_too:
                out.other.append(pid)
                out.notices.append(f"{pid} 는 이미 깔려 있어 그대로 두었습니다(지금 {installed.get('version')}, 규칙을 맞춰 둔 버전 {pin['version']}). "
                                   f"맞추려면: claude plugin update {pid} -s user")
                continue
            out.commands.append(["plugin", "update", pid, "-s", "user"])
        else:
            continue
        out.must[pid] = pin
        out.record["ids"][pid] = True
    return out


def plugin_removal(place: Place, ids: Collection[str], markets: Collection[str]) -> tuple[list[list[str]], list[str]]:
    """플러그인과 마켓플레이스를 지우는 명령, 알릴 것."""
    have, known = installed_now(place), markets_now(place)
    gone = [p for p in ids if p in have]
    commands, notes = [["plugin", "uninstall", p, "-s", "user", "-y"] for p in gone], []
    for name in filter(known.__contains__, markets):
        # 마켓플레이스를 지우면 claude 가 거기서 깐 플러그인을 범위와 상관없이 함께 지운다
        others = sorted({p for p, r in every_install(place) if p.endswith("@" + name) and not (p in gone and r.get("scope") == "user")})
        if others:
            notes.append(f"{name} 마켓플레이스는 다른 플러그인({', '.join(others)})이 쓰고 있어 남겼습니다.")
        else:
            commands.append(["plugin", "marketplace", "remove", name])
    return commands, notes


def claude(place: Place, args: list[str]) -> None:
    print(f"  $ claude {' '.join(args)}", flush=True)
    done = subprocess.run(["claude", *args], cwd=place.home, stdin=subprocess.DEVNULL, capture_output=True, text=True)
    if done.returncode:
        raise Stop(f"claude {' '.join(args)} 가 실패했습니다(종료 {done.returncode}). {(done.stderr or done.stdout).strip()[-600:]}")


# ── 필요한 프로그램 ────────────────────────────────────────────
# 설치하고 버전을 보는 일은 입구(bin/cli.mjs)가 한다. 여기서는 부를 수 있는지만 본다.

def is_wsl() -> bool:
    return platform.system() == "Linux" and "microsoft" in platform.release().lower()


def find_program(name: str) -> str | None:
    """PATH 에서 찾은 진짜 프로그램. 부르면 설치 창만 뜨는 macOS 의 git 껍데기와, WSL 의 PATH 에 섞인 Windows 쪽 프로그램은 뺀다."""
    path = shutil.which(name)
    if path and platform.system() == "Darwin" and path == "/usr/bin/git":
        if subprocess.run(["xcode-select", "-p"], capture_output=True).returncode:
            return None
    return None if path and is_wsl() and path.startswith("/mnt/") else path


# ── 계획 ───────────────────────────────────────────────────────

@dataclass
class Plan:
    pkg: Package
    place: Place
    record: Json
    steps: list[Step]
    plugins: PluginPlan
    raw: bytes | None        # 지금 settings.json
    current: Json
    text: bytes | None       # 바꾼 뒤의 settings.json
    settings: Json           # 바꾼 뒤의 설정
    added: Json
    hook: HookPlan
    notices: list[str]

    @property
    def conflicts(self) -> list[Step]:
        return [s for s in self.steps if s.action is Action.CONFLICT]

    @property
    def changes(self) -> list[Step]:
        return [s for s in self.steps if s.action not in QUIET and s.action is not Action.CONFLICT]


def short(version: str) -> str:
    """VERSION 의 앞 두 줄(날짜와 내용)."""
    return " / ".join(version.strip().splitlines()[:2])


def earlier_of(record: Json) -> list[Json]:
    s = record["settings"]
    return [s["added"], *s.get("pending", [])] if s else []


def make_plan(pkg: Package, place: Place, choices: Choices) -> Plan:
    record = load_record(place) or empty_record()
    path = place.settings
    raw = path.read_bytes() if path.is_file() else None
    current = parse_settings(raw, path)
    choices.check([*pkg.files, *record["files"]])
    steps, called = leave_called(place, plan_files(pkg, place, record, choices))
    plugins = plan_plugins(pkg.plugins, place, record, current)
    fragment = {**pkg.settings, **plugins.fragment}
    notices = list(plugins.notices) + [f"고친 파일이 부르는 파일이라 남겼습니다: {place.root / rel}" for rel in called]
    if plugins.commands and not find_program("claude") and not isinstance(pkg, Previous):   # 되돌릴 때는 plan_rollback 이 정한다
        notices.append("Claude Code 가 없어 플러그인은 설치하지 않습니다. Claude Code 를 설치한 뒤 같은 명령을 다시 실행하면 플러그인만 이어서 설치합니다.")
    style = str(fragment.get("outputStyle", ""))
    if any(style.startswith(p.split("@")[0] + ":") for p in plugins.off):
        fragment.pop("outputStyle")   # 꺼 둔 플러그인의 출력 스타일을 가리키면 없는 스타일이 된다
    gone = {s.path for s in steps if s.path not in pkg.files and (s.action in (Action.DELETE, Action.EMPTY, Action.LEAVE) or s.state is State.ABSENT)}   # LEAVE 는 이미 둔 빈 훅이다
    new, added = merge(drop_dead(current, gone), fragment, earlier_of(record))
    notices += [f"settings.json 의 {name} 에 새 버전에서 빠지는 파일({rel})을 부르는 명령이 있습니다. 고쳐 쓴 명령이라 남겼으니 직접 고치거나 지우세요: {command}"
                for name, command, rel in custom_calls(new, gone)]
    theirs = user_owned(new, fragment)
    if theirs:
        notices.append(f"settings.json 에 이미 정해 둔 값이라 그대로 둔 칸: {', '.join(theirs)}")
    both = [x for x in current.get("permissions", {}).get("allow", []) if x in added["lists"]["deny"]]
    if both:
        notices.append(f"settings.json 의 permissions.allow 에 허용해 둔 줄 {len(both)}개가 이 환경이 금지하는 줄과 같습니다. 금지가 허용보다 앞서므로 설치 뒤에는 이 명령이 막힙니다: {', '.join(both)}")
    if current.get("disableAllHooks") is True:
        notices.append("settings.json 의 disableAllHooks 가 true 라서 설치해도 훅과 상태줄이 돌지 않습니다. 값은 그대로 두었습니다. 쓰려면 이 칸을 지우세요.")
    hook = plan_hook(place, record)
    notices += [hook.note] if hook.note else []
    hooks = place.root / "hooks"
    if os.path.realpath(hooks) != str(hooks):
        notices.append(f"{hooks} 의 경로에 심볼릭 링크가 있습니다(진짜 자리 {os.path.realpath(hooks)}). 일부 훅은 링크를 거쳐 부르면 움직이지 않으니 "
                       f"설치한 뒤 {COMMAND} verify 로 확인하세요.")
    return Plan(pkg, place, record, steps, plugins, raw, current, raw if new == current else dump_settings(new, raw), new, added, hook, notices)


WHY = {
    State.EDITED: "설치한 뒤 고친 파일입니다.",
    State.FOREIGN: "이름이 같은데 내용이 다른 파일이 이미 있습니다.",
    State.LINKED: "이 자리에 심볼릭 링크가 있습니다. 가리키는 곳의 파일은 어느 쪽을 골라도 바꾸지 않습니다.",
    State.BLOCKED: "이 자리에 파일이 아닌 것이 있습니다.",
}


def show_plan(plan: Plan, every: bool) -> None:
    """바뀔 것을 보인다. every 가 거짓이면 새로 놓는 파일은 폴더마다 수만 보인다."""
    done = sum(s.action in (Action.LEAVE, Action.ADOPT) for s in plan.steps)
    back = isinstance(plan.pkg, Previous)
    print(f"설치할 자리: {plan.place.root}\n{'되돌릴' if back else '설치할'} 버전: {short(plan.pkg.version)}")
    if plan.record["version"] and not plan.record["finished"] and (not back or plan.record["version"] == plan.pkg.version):
        print(f"지난번 {'되돌리기' if back else '설치'}가 끝나지 않았습니다. 남은 일을 이어서 합니다.")
    print(f"파일: 바꿀 것 {len(plan.changes)}개, 그대로 {done}개, 지금 파일 유지 {sum(s.action is Action.KEEP for s in plan.steps)}개, "
          f"겹침 {len(plan.conflicts)}개")
    if not every:
        new = Counter(s.path.partition("/")[0] for s in plan.steps if s.action is Action.CREATE)
        for folder, count in new.items():
            print(f"  {Action.CREATE.value}: {folder}/ {count}개")
    for s in plan.steps:
        if s.action not in (Action.CONFLICT, Action.LEAVE, Action.ADOPT) and (every or s.action is not Action.CREATE):
            plain = s.action is Action.CREATE or (back and s.state in (State.OUTDATED, State.RETIRED))   # 되돌릴 때는 디스크에 있는 것이 새 버전이다
            print(f"  {s.action.value}: {s.path}" + ("" if plain else f" ({s.state.value})"))
    if plan.settings != plan.current:
        old, new = plan.current, plan.settings
        names = [k for k in new if k not in (*MAPS, "hooks", "permissions") and old.get(k) != new[k]]
        names += [f"{m}/{k}" for m in MAPS for k, v in new.get(m, {}).items() if old.get(m, {}).get(k) != v]
        count = {k: len(new.get("permissions", {}).get(k, [])) - len(old.get("permissions", {}).get(k, [])) for k in LISTS}
        print("settings.json: 값 " + (", ".join(names) or "없음") + f" / 훅 {len(hooks_in(new)) - len(hooks_in(old)):+d}개 / 권한 "
              + ", ".join(f"{k} {n:+d}" for k, n in count.items()))
    else:
        print("settings.json: 바꿀 것 없음")
    if plan.hook.new != plan.hook.raw:
        print(f"올릴 때의 검사: git 전역 설정 {plan.hook.path} 에 {HOOK} 를 등록")
    for c in plan.plugins.commands:
        print(f"플러그인: claude {' '.join(c)}")
    for n in plan.notices:
        print(f"알림: {n}")


def replaceable(step: Step) -> bool:
    """겹친 것을 새 파일로 바꿀 수 있는지. 파일 자리에 폴더가 있으면 그 안의 것을 잃으므로 바꾸지 않는다."""
    return step.state is not State.BLOCKED or step.node.link is not None


def show_conflicts(plan: Plan) -> None:
    print("\n겹치는 파일이 있어 아무것도 바꾸지 않았습니다. 파일마다 어느 쪽을 쓸지 골라 함께 적어 다시 실행하세요. 폴더를 적으면 그 아래 모두에 적용됩니다.")
    for s in plan.conflicts:
        print(f"  {s.path}: {WHY[s.state]}")
        if s.node.link:
            print(f"    링크가 가리키는 곳: {s.node.link}")
        if replaceable(s):
            print(f"    새 파일로 바꾸려면: --replace {s.path}   (지금 파일의 사본은 {plan.place.root / STORE / 'backups'} 에 남깁니다)")
        else:
            print("    새 파일로 바꾸려면 그 폴더를 직접 옮긴 뒤 다시 실행하세요.")
        print(f"    지금 파일을 그대로 두려면: --keep {s.path}")


def ask(question: str) -> str:
    try:
        return input(question).strip()
    except EOFError:
        print()
        raise Stop("답을 받지 못해 멈췄습니다. 아무것도 바꾸지 않았습니다.") from None


def ask_conflicts(plan: Plan) -> tuple[list[str], list[str]]:
    """겹친 파일마다 어느 쪽을 쓸지 묻는다. (새 파일로 바꿀 것, 그대로 둘 것)"""
    picked: dict[str, list[str]] = {"1": [], "2": []}
    rest = ""   # 남은 것 모두에 쓰기로 한 답
    print(f"\n이름은 같고 내용이 다른 파일이 {len(plan.conflicts)}개 있습니다. 어느 쪽을 쓸지 고르세요. "
          f"새 파일로 바꾸면 지금 파일의 사본은 {plan.place.root / STORE / 'backups'} 에 남깁니다.")
    for i, s in enumerate(plan.conflicts, 1):
        choices = {"1": "새 파일로 바꿈", "2": "지금 파일을 그대로 둠", "3": "남은 파일 모두 새 파일로 바꿈", "4": "남은 파일 모두 그대로 둠", "0": "멈춤"}
        if not replaceable(s):
            choices = {k: v for k, v in choices.items() if k in "20"}
        answer = rest if rest in choices else ""
        if not answer:
            print(f"\n[{i}/{len(plan.conflicts)}] {s.path}: {WHY[s.state]}" + (f" 링크가 가리키는 곳: {s.node.link}" if s.node.link else ""))
            print("  " + "   ".join(f"{k}. {v}" for k, v in choices.items()))
        while answer not in choices:
            answer = ask("번호: ")
        if answer == "0":
            raise Stop("멈췄습니다. 아무것도 바꾸지 않았습니다.")
        if answer in "34":
            answer = rest = {"3": "1", "4": "2"}[answer]
        picked[answer].append(s.path)
    print()
    return picked["1"], picked["2"]


# ── 적용 ───────────────────────────────────────────────────────

def copy_ref(rel: str, node: Node) -> Json:
    """덮을 것의 사본을 둘 자리. 이름이 내용에서 나오므로 다시 불러도 같다. 링크는 가리키는 곳만 적는다(그 파일은 건드리지 않는다)."""
    return {"link": node.link} if node.link is not None else {"file": f"backups/{str(node.digest)[:16]}/{rel}"}


def save_copy(place: Place, path: Path, ref: Json | None) -> None:
    """덮기 바로 앞에 사본을 만든다. 끊겼다 다시 부르면 path 가 이미 새 내용일 수 있으므로, 이름에 적힌 내용일 때만 만든다."""
    if not ref or "file" not in ref or not path.is_file():
        return
    saved, data = place.root / STORE / ref["file"], path.read_bytes()
    if sha256(data)[:16] == ref["file"].split("/")[1] and not saved.is_file():
        saved.parent.mkdir(parents=True, exist_ok=True)
        write_atomic(saved, data, stat.S_IMODE(path.stat().st_mode))


def put_back(place: Place, rel: str, ref: Json) -> bool:
    """사본을 제자리에 되돌리고 사본은 치운다. 이미 되돌려 사본이 없으면 False."""
    path = place.root / rel
    if "link" in ref:
        if os.path.lexists(path):
            os.unlink(path)
        os.symlink(ref["link"], path)
        return True
    saved = place.root / STORE / ref["file"]
    if not saved.is_file():
        return False
    write_atomic(path, saved.read_bytes(), stat.S_IMODE(saved.stat().st_mode))
    drop_backup(place, ref)
    return True


def is_original(node: Node, ref: Json | None) -> bool:
    """덮기 전의 것이 이미 제자리에 있는지. 되돌리다 끊긴 뒤 다시 불렀을 때 그렇다."""
    if not ref:
        return False
    return node.link == ref["link"] if "link" in ref else node.link is None and str(node.digest)[:16] == ref["file"].split("/")[1]


def drop_backup(place: Place, ref: Json | None) -> None:
    if ref and "file" in ref:
        saved = place.root / STORE / ref["file"]
        saved.unlink(missing_ok=True)
        remove_empty(saved.parent, place.root / STORE)


def remove_empty(folder: Path, stop: Path) -> None:
    while folder != stop and folder.is_dir() and not any(folder.iterdir()):
        folder.rmdir()
        folder = folder.parent


def drop_empty(store: Path) -> None:
    """기록 폴더 안의 빈 폴더를 지운다. 사본을 치우다 끊기면 남는다."""
    for folder in sorted((p for p in store.rglob("*") if p.is_dir()), key=lambda p: -len(p.parts)):
        if not any(folder.iterdir()):
            folder.rmdir()


def clear_store(place: Place) -> list[Path]:
    """기록 폴더에서 끊긴 임시 파일과 빈 폴더를 치우고, 비면 폴더도 지운다. 남은 파일을 낸다."""
    store = place.root / STORE
    sweep_temps(place, [])
    drop_empty(store)
    if store.is_dir() and not any(store.iterdir()):
        store.rmdir()
    return sorted(p for p in store.rglob("*") if p.is_file())


def next_entry(plan: Plan, step: Step, old: Json | None) -> Json:
    want = plan.pkg.files.get(step.path)
    if want is None:   # 빠진 훅 자리의 빈 훅
        before = {"before": step.node.digest} if step.action is Action.EMPTY else {}
        return {"origin": "created", "sha256": sha256(stub(step.path)), "retired": plan.pkg.version, **before}
    if step.action is Action.ADOPT:
        return {"origin": "same", "sha256": want, **({"link": step.node.link} if step.node.link else {})}
    entry = dict(old or {"origin": "created"})
    entry.pop("retired", None)
    if step.action is Action.REPLACE:
        node = step.node
        resumed = node.digest is not None and node.digest == entry.get("before")
        ours = node.digest is not None and node.digest == entry.get("sha256") and entry["origin"] != "same"
        if not resumed and not ours:   # 사용자의 것을 덮는다. 처음이면 되돌릴 원본이고, 설치한 뒤 고친 것이면 따로 남기는 사본이다
            ref = copy_ref(step.path, node)
            entry = {"origin": "replaced", "backup": ref} if old is None or entry["origin"] == "same" else {**entry, "copy": ref}
        if node.digest:
            entry["before"] = node.digest
    else:
        drop_pending(entry)
    entry["sha256"] = want
    return entry


def drop_pending(entry: Json) -> None:
    """바꾸는 동안에만 두는 칸을 지운다. before 는 바꾸려던 내용, copy 는 그 내용을 남길 자리다."""
    entry.pop("before", None)
    entry.pop("copy", None)


def new_dirs(place: Place, rels: Iterable[str], units: set[str]) -> set[str]:
    """새로 만들게 되는 폴더. 링크를 걷을 스킬 폴더(units) 아래는 지금 링크를 거쳐 보이더라도 새로 만든다."""
    under = lambda p: any(p.startswith(u + "/") for u in units)
    return {p.as_posix() for rel in rels for p in Path(rel).parents if under(p.as_posix()) or not (place.root / p).is_dir()} - units - {STORE}


def writable(folder: Path) -> bool:
    """이 폴더에, 아직 없으면 그것을 만들 윗 폴더에 쓸 수 있는지."""
    while not folder.exists():
        folder = folder.parent
    return os.access(folder, os.W_OK | os.X_OK)


def check_writable(spots: Iterable[Path]) -> None:
    for folder in sorted({s.parent for s in spots}):
        if not writable(folder):
            raise Stop(f"{folder} 에 쓸 권한이 없습니다. 권한을 고친 뒤 다시 실행하세요. 아무것도 바꾸지 않았습니다.")


def apply(plan: Plan) -> bool:
    """계획대로 바꾼다. 바꿀 것이 없었으면 False. 패키지가 앞 버전(Previous)이면 그때의 모습으로 되돌린다."""
    pkg, place = plan.pkg, plan.place
    back = pkg if isinstance(pkg, Previous) else None
    check_writable([place.record, place.settings, *(place.root / s.path for s in plan.changes)])
    units = {s.path for s in plan.steps if s.action is Action.UNLINK}
    dirs = new_dirs(place, [s.path for s in plan.steps if s.action is Action.CREATE] + [f"{STORE}/x"], units)
    sweep_temps(place, [place.settings.parent, plan.hook.path.parent, *((place.root / s.path).parent for s in plan.steps)])

    # 1. 할 일을 먼저 적는다. 여기서부터 끊기면 다시 불렀을 때 이 기록을 보고 이어 간다.
    record = copy.deepcopy(plan.record)
    files, was_kept = record["files"], record["kept"]
    kept = record["kept"] = {}
    for s in plan.steps:
        old = files.get(s.path) or was_kept.get(s.path, {}).get("entry")
        if s.action is Action.UNLINK:
            record["links"][s.path] = s.node.link
        elif s.action is Action.KEEP:
            files.pop(s.path, None)
            kept[s.path] = {"entry": old} if old else {}
        elif back and s.path in back.files and not back.placed(s.path):
            if s.path in was_kept:   # 사용자의 것이었던 내용이 돌아오는 자리다. 끊겨도 설치기의 것으로 보지 않게 지금 기록을 그대로 둔다
                kept[s.path] = was_kept[s.path]
        elif s.action not in (Action.DELETE, Action.RESTORE, Action.FORGET):
            files[s.path] = next_entry(plan, s, old)
    record["dirs"] = sorted((set(record["dirs"]) | dirs) - set(record["links"]))
    settings = record["settings"]
    if settings is None:
        node = Node(None) if plan.raw is None else Node(sha256(plan.raw))
        settings = {"backup": copy_ref("settings.json", node) if plan.raw is not None else None}
    record["settings"] = {**settings, "added": plan.added, "pending": earlier_of(plan.record)}
    if plan.hook.want:
        raw = plan.hook.raw
        home = os.path.realpath(place.home)
        spot = plan.hook.path.relative_to(home) if plan.hook.path.is_relative_to(home) else plan.hook.path
        first = {"path": str(spot), "backup": copy_ref("gitconfig", Node(sha256(raw))) if raw is not None else None, "before": hook_in(raw or b"")}
        record["git"] = {**(record["git"] or first), "set": plan.hook.want, "was": hook_in(raw or b"")}
    record["plugins"], record["pins"] = plan.plugins.record, pkg.plugins
    record |= {"version": pkg.version, "finished": False}
    if back is None and finish(plan, record) == plan.record and nothing_to_do(plan):
        return False
    if back is None and plan.record["finished"] and plan.record["version"] != pkg.version:
        save_previous(plan)
    save_record(place, record)

    # 2. 파일. 훅 등록보다 먼저 놓아 없는 파일을 가리키는 등록이 생기지 않게 한다.
    for s in plan.steps:
        path = place.root / s.path
        if s.action is Action.UNLINK:
            os.unlink(path)
        elif s.action in (Action.CREATE, Action.REPLACE):
            for ref in ("backup", "copy"):
                save_copy(place, path, files.get(s.path, {}).get(ref))
            path.parent.mkdir(parents=True, exist_ok=True)
            pkg.put(s.path, path)
        elif s.action is Action.EMPTY:
            write_atomic(path, stub(s.path), mode_of(path, 0o644))
        elif s.action is Action.DELETE:
            path.unlink()
        elif s.action is Action.RESTORE:
            put_back(place, s.path, plan.record["files"][s.path]["backup"])
        elif s.action is Action.FORGET:
            ref = plan.record["files"].get(s.path, {}).get("backup")
            if is_original(s.node, ref):
                drop_backup(place, ref)

    # 3. 설정, 올릴 때의 검사, 플러그인. claude 는 설정의 주소와 다른 등록을 거절하므로 설정을 먼저 쓴다.
    write_settings(plan, record["settings"])
    if record["git"]:
        save_copy(place, plan.hook.path, record["git"]["backup"])
    write_hook(plan.hook)
    run_plugins(place, plan.plugins, plan.settings)
    retired = [s.path for s in plan.steps if s.action in (Action.DELETE, Action.RESTORE, Action.FORGET)]
    links = {unit: link for unit, link in record["links"].items() if unit not in back.record["links"]} if back else {}   # 업데이트할 때 폴더로 바꾼 링크
    stuck = remove_dirs(place, {p.as_posix() for rel in retired for p in Path(rel).parents} & set(record["dirs"]), links)
    if back:
        notes = [f"{place.root / rel} 에 다른 파일이 있어 링크로 되돌리지 못했습니다. 가리키던 곳: {links[rel]}" for rel in stuck]
        for n in notes:
            print(f"알림: {n}")
        save_record(place, back.record)
        drop_previous(place, back.record)
    else:
        save_record(place, finish(plan, record))
    return True


def nothing_to_do(plan: Plan) -> bool:
    return not (plan.changes or plan.text != plan.raw or plan.hook.new != plan.hook.raw or plan.plugins.commands)


def finish(plan: Plan, record: Json) -> Json:
    """다 끝난 뒤의 기록. 끊긴 설치를 이으려고 적어 둔 것을 지운다."""
    out = copy.deepcopy(record)
    for s in plan.steps:
        if s.action in (Action.DELETE, Action.RESTORE, Action.FORGET):
            out["files"].pop(s.path, None)
    for entry in out["files"].values():
        drop_pending(entry)
    out["settings"].pop("pending", None)
    if out["git"]:
        out["git"].pop("was", None)
    return {**out, "finished": True}


def write_settings(plan: Plan, saved: Json) -> None:
    path = plan.place.settings
    save_copy(plan.place, path, saved["backup"])
    if plan.text != plan.raw:
        put_or_drop(path, plan.text, 0o600)


def run_plugins(place: Place, plugins: PluginPlan, settings: Json) -> None:
    """settings 는 이미 써 둔 settings.json 의 값이다."""
    if not plugins.commands or not find_program("claude"):
        return
    path = place.settings
    before = path.read_bytes() if path.is_file() else None
    for command in plugins.commands:
        claude(place, command)
    now = installed_now(place)
    wrong = [p for p, pin in plugins.must.items() if p not in now or (pin and now[p].get("gitCommitSha") != pin["commit"])]
    if wrong:
        raise Stop(f"명령은 끝났지만 플러그인이 깔리지 않았거나 맞춰 둔 버전이 아닙니다: {', '.join(wrong)}. claude plugin list 로 확인한 뒤 다시 실행하세요.")
    # claude 가 같은 내용을 자기 서식으로 다시 썼으면 사용자의 서식으로 돌려놓는다.
    after = path.read_bytes() if path.is_file() else None
    if before is not None and after != before and parse_settings(after, path) == settings:
        write_atomic(path, before, mode_of(path, 0o600))


# ── 앞 버전 ────────────────────────────────────────────────────
# 업데이트하기 바로 앞의 모습을 .devkit-setup/previous.zip 하나에 담는다. 파일 하나라서 만들다가 끊겨도 앞의 것이 그대로 있고, 지울 때도 한 번에 지워진다.
# 버전을 다시 내려받아 되돌리면 인터넷이 필요하고, 사용자가 고른 파일과 settings.json 의 차례까지는 되살리지 못한다.

@dataclass(frozen=True)
class Previous(Package):
    """앞 버전. 패키지처럼 다루어 설치와 같은 길로 되돌린다. files 는 그때 디스크에 있던 내용이라 사용자가 고친 파일도 들어 있다.
    빠지는 훅을 빈 훅으로 두지 않는다. 되돌린 뒤의 파일은 업데이트하기 전과 같아야 하기 때문이다."""
    record: Json              # 그때의 설치 기록
    spots: Json               # 경로 → {"sha256", "mode": 권한, "link": 링크였으면 가리키던 곳}
    after: Json               # 업데이트가 만든 settings.json 의 값. 지금도 이 값이면 사용자가 고치지 않은 것이다
    data: dict[str, bytes]    # 담은 파일. files/<경로>, settings.json, gitconfig
    leaves_stubs = False

    def read(self, rel: str) -> bytes:
        return self.data[f"files/{rel}"]

    def put(self, rel: str, path: Path) -> None:
        spot = self.spots[rel]
        if spot["link"] is None:
            write_atomic(path, self.read(rel), mode_of(path, spot["mode"]))
        else:
            path.unlink(missing_ok=True)
            os.symlink(spot["link"], path)

    def placed(self, rel: str) -> bool:
        """그때 이 자리에 설치기가 놓은 내용이 있었는지. 아니면 사용자의 것이다."""
        return self.record["files"].get(rel, {}).get("sha256") == self.files[rel]


def save_previous(plan: Plan) -> None:
    place, record = plan.place, plan.record
    spots, data = {}, {}
    for rel in sorted({*record["files"], *record["kept"]}):
        path, unit = place.root / rel, unit_of(rel)
        node = look(path)
        if node.digest is not None and not (unit and (place.root / unit).is_symlink()):
            spots[rel] = {"sha256": node.digest, "mode": stat.S_IMODE(path.stat().st_mode), "link": node.link}
            data[f"files/{rel}"] = path.read_bytes()
    data |= {name: raw for name, raw in (("settings.json", plan.raw), ("gitconfig", plan.hook.raw)) if raw is not None}
    data["state.json"] = json.dumps({"record": record, "spots": spots, "after": plan.settings}, ensure_ascii=False).encode()
    packed = io.BytesIO()
    with zipfile.ZipFile(packed, "w") as z:
        for name, value in data.items():
            z.writestr(zipfile.ZipInfo(name), value, zipfile.ZIP_DEFLATED)
    place.previous.parent.mkdir(parents=True, exist_ok=True)
    write_atomic(place.previous, packed.getvalue(), 0o600)


def load_previous(place: Place, record: Json) -> Previous | None:
    """되돌릴 앞 버전. 지금 버전과 같으면 되돌리기를 마치고 치우다가 끊긴 것이라 없는 것으로 본다."""
    try:
        with zipfile.ZipFile(place.previous) as z:
            data = {name: z.read(name) for name in z.namelist()}
        state = json.loads(data["state.json"])
        old, spots = read_record(state["record"], place.previous), state["spots"]
        if record["finished"] and record["version"] == old["version"]:
            return None
        # 앞 버전의 pins 를 모르면, 업데이트가 플러그인을 바꾸지 않았을 때만 지금 버전의 것과 같다고 본다
        pins = old["pins"] or (record["pins"] if old["plugins"] == record["plugins"] else {})
        if not pins:
            raise Stop("앞 버전의 설치 기록에 어느 버전의 플러그인을 썼는지 적혀 있지 않아 되돌릴 수 없습니다. 아무것도 바꾸지 않았습니다.")
        return Previous(old["version"], {rel: spot["sha256"] for rel, spot in spots.items()}, unflatten(old["settings"]["added"]), pins,
                        old, spots, state["after"], data)
    except FileNotFoundError:
        return None
    except (zipfile.BadZipFile, zlib.error, ValueError, KeyError, TypeError) as e:
        raise Stop(f"앞 버전을 담은 {place.previous} 을 읽지 못했습니다({e}). 되돌릴 수 없습니다. 아무것도 바꾸지 않았습니다.") from e


def drop_previous(place: Place, record: Json) -> None:
    """되돌리기를 마친 뒤, 디스크에 같은 내용이 있고 설치 기록이 가리키지 않는 사본과 앞 버전을 치운다."""
    store = place.root / STORE
    refs = [e.get("backup") for e in record["files"].values()] + [e.get("entry", {}).get("backup") for e in record["kept"].values()]
    refs += [record[k]["backup"] for k in ("settings", "git") if record[k]]
    used = {ref["file"] for ref in refs if ref and "file" in ref}
    config = recorded_config(place, record["git"]) if record["git"] else git_config(place)
    for saved in [p.relative_to(store).as_posix() for p in (store / "backups").rglob("*") if p.is_file()]:
        rel = saved.split("/", 2)[2]
        if saved not in used and is_original(look(config if rel == "gitconfig" else place.root / rel), {"file": saved}):
            drop_backup(place, {"file": saved})
    drop_empty(store)
    place.previous.unlink(missing_ok=True)


def plan_rollback(old: Previous, place: Place) -> Plan:
    plan = make_plan(old, place, Choices(place, [], []))
    # 새 버전에서 빠져 업데이트가 원래 파일로 되돌려 둔 자리는 다시 바꾸고, 그 밖에 겹친 것은 업데이트한 뒤에 사용자가 고친 것이라 그대로 둔다
    again = [s.path for s in plan.conflicts if s.state is State.FOREIGN and is_original(s.node, old.record["files"].get(s.path, {}).get("backup"))]
    plan = make_plan(old, place, Choices(place, again, [s.path for s in plan.conflicts if s.path not in again]))
    held = lambda s: s.action is Action.KEEP and any(rel == s.path or rel.startswith(s.path + "/") for rel in old.files)
    plan.notices += [f"업데이트한 뒤에 고친 파일이라 그대로 두었습니다: {place.root / s.path}" for s in plan.steps
                     if held(s) or (s.action is Action.FORGET and s.state is State.EDITED)]

    path, record, before = place.settings, plan.record, old.data.get("settings.json")
    if plan.current in (old.after, parse_settings(before, path)):
        plan.text, plan.settings = before, parse_settings(before, path)
    if record["git"]:
        if plan.hook.note:
            raise Stop(f"git 전역 설정을 되돌릴 수 없습니다. {plan.hook.note} 아무것도 바꾸지 않았습니다.")
        plan.hook = undo_hook(place, record["git"], (old.record["git"] or {"set": record["git"]["before"]})["set"], old.data.get("gitconfig"))
        plan.notices += [plan.hook.note] if plan.hook.note else []
    new = {k: sorted(set(record["plugins"][k]) - set(old.record["plugins"][k])) for k in ("ids", "markets")}
    commands, notes = plugin_removal(place, new["ids"], new["markets"])
    plan.plugins.commands[:0] = commands
    plan.notices += notes
    if plan.plugins.commands and not find_program("claude"):
        if not {*installed_now(place), *markets_now(place)} & {*record["plugins"]["ids"], *record["plugins"]["markets"]}:   # claude 없이 설치하고 업데이트했다
            plan.plugins.commands = []
            plan.notices.append("이 설치기가 설치한 플러그인이 없어 플러그인은 바꾸지 않습니다.")
            return plan
        raise Stop("플러그인을 되돌리려면 claude 가 필요합니다. 설치하거나 PATH 에 더한 뒤 다시 실행하세요. 아무것도 바꾸지 않았습니다.")
    return plan


# ── 되돌리기 ───────────────────────────────────────────────────

def remove_dirs(place: Place, dirs: Iterable[str], links: Json | None = None) -> list[str]:
    """우리가 만든 폴더 가운데 빈 것을 깊은 것부터 지우고, 링크였던 스킬 폴더는 링크로 되돌린다. 링크로 되돌리지 못한 것을 낸다."""
    links, stuck = links or {}, []
    for rel in sorted({*dirs, *links}, key=lambda d: (-len(Path(d).parts), d)):
        spot = place.root / rel
        if spot.is_dir() and not spot.is_symlink():
            cache = spot / "__pycache__"
            if cache.is_dir() and all(p.suffix == ".pyc" for p in cache.iterdir()):
                shutil.rmtree(cache)   # 도구를 돌리면 파이썬이 만드는 사본이다
            if not any(spot.iterdir()):
                spot.rmdir()
        if rel in links and not spot.is_symlink():
            if os.path.lexists(spot):
                stuck.append(rel)
            else:
                spot.parent.mkdir(parents=True, exist_ok=True)
                os.symlink(links[rel], spot)
    return stuck


def is_edited(place: Place, rel: str, entry: Json) -> bool:
    """사용자가 설치한 뒤 고친 파일인지. 처음부터 사용자의 것이거나, 원래 것으로 되돌렸거나, 지웠으면 아니다."""
    node = look(place.root / rel)
    if entry["origin"] == "same" or is_original(node, entry.get("backup")) or (node.digest is None and not node.odd):
        return False
    return node.link is not None or not (node.digest == entry["sha256"] or (node.digest == entry.get("before") and "copy" not in entry))


def called_by_custom(record: Json, current: Json) -> set[str]:
    """되돌리면 없어질 파일 가운데 사용자가 고쳐 쓴 등록이 부르는 것. 지우면 그 등록이 없는 파일을 불러 도구 호출을 막는다."""
    return {rel for _, _, rel in custom_calls(current, [rel for rel, entry in record["files"].items() if entry["origin"] == "created"])}


def staying(place: Place, record: Json, current: Json) -> set[str]:
    """되돌려도 남길 파일. 사용자가 고친 것과 고쳐 쓴 등록이 부르는 것, 그리고 그것이 등록된 훅이나 상태줄이면 같은 폴더에서 함께 움직이는 파일과 policy/ 에서 읽는 파일이다."""
    files, called = record["files"], called_by_custom(record, current)
    stay = called | {rel for rel, entry in files.items() if is_edited(place, rel, entry)} | {rel for rel, kept in record["kept"].items() if kept.get("entry")}
    for script in scripts_in(current) | {rel for _, _, rel in custom_calls(current, [*files, *record["kept"]])}:
        group, texts = calls(place, script, files)
        if texts and stay & set(group):   # 정책 파일은 group 에 넣지 않는다. 정책만 고친 사용자에게 훅까지 남기지 않기 위해서다
            stay |= {*group, *(rel for rel in files if Path(rel).parent == Path("policy") and any(Path(rel).name in text for text in texts))}
    return stay


def remove(place: Place) -> int:
    record = load_record(place)
    if record is None:
        clear_store(place)
        print(f"{place.root} 에 설치한 기록이 없습니다. 되돌릴 것이 없습니다.")
        return 0
    path = place.settings
    raw = path.read_bytes() if path.is_file() else None
    current = parse_settings(raw, path)
    commands, notes = plugin_removal(place, record["plugins"]["ids"], record["plugins"]["markets"])
    if commands and not find_program("claude"):
        raise Stop("플러그인을 지우려면 claude 가 필요합니다. 설치하거나 PATH 에 더한 뒤 다시 실행하세요. 아무것도 바꾸지 않았습니다.")
    if record["git"] and not find_program("git"):
        raise Stop("git 전역 설정을 되돌리려면 git 이 필요합니다. 설치하거나 PATH 에 더한 뒤 다시 실행하세요. 아무것도 바꾸지 않았습니다.")
    config = {recorded_config(place, record["git"]).parent} if record["git"] else set()
    for folder in {place.record.parent, path.parent, *config, *((place.root / rel).parent for rel in record["files"])}:
        if folder.is_dir() and not os.access(folder, os.W_OK | os.X_OK):
            raise Stop(f"{folder} 에 쓸 권한이 없습니다. 권한을 고친 뒤 다시 실행하세요. 아무것도 바꾸지 않았습니다.")
    sweep_temps(place, [path.parent, *config, *((place.root / rel).parent for rel in record["files"])])
    # 여기서부터 끊기면 다시 불렀을 때 남은 것만 되돌린다.
    save_record(place, {**record, "finished": False})
    stay = staying(place, record, current)
    gone = {rel for rel, entry in record["files"].items() if entry["origin"] == "created"} - stay
    left = strip(drop_dead(current, gone), earlier_of(record), stay)
    alive, called = scripts_in(left), called_by_custom(record, current)
    also = lambda rel: f"{place.root / rel}" + (" (settings.json 의 등록도 그대로 두어 계속 움직입니다)" if rel in alive else "")
    if record["settings"]:
        restore_settings(place, record["settings"], raw, current, left)
    if record["git"]:
        kept = place.root / STORE / record["git"]["backup"]["file"] if record["git"]["backup"] else None
        hook = undo_hook(place, record["git"], record["git"]["before"], kept and (kept.read_bytes() if kept.is_file() else b""))
        write_hook(hook)
        notes += filter(None, [hook.note])
    for command in commands:
        claude(place, command)

    for rel, entry in record["files"].items():
        spot, node = place.root / rel, look(place.root / rel)
        ref = entry.get("backup")
        if entry["origin"] == "same" or (unit_of(rel) and (place.root / str(unit_of(rel))).is_symlink()):
            continue
        if is_original(node, ref):
            drop_backup(place, ref)
        elif node.digest is None and not node.odd:
            if ref:
                put_back(place, rel, ref)
        elif rel not in stay:
            if ref is None:
                spot.unlink()
            else:
                put_back(place, rel, ref)
        else:
            why = "고친 파일이라" if is_edited(place, rel, entry) else "settings.json 에 고쳐 쓴 등록이 부르는 파일이라" if rel in called else "남긴 파일과 함께 움직이는 파일이라"
            notes.append(f"{why} 남겼습니다: {also(rel)}")
    for rel in record["kept"]:
        notes.append(f"그대로 두기로 한 파일이라 건드리지 않았습니다: {also(rel)}")
    for rel in remove_dirs(place, [d for d in record["dirs"] if d != "."], record["links"]):
        notes.append(f"{place.root / rel} 에 다른 파일이 있어 원래 링크로 되돌리지 못했습니다. 원래 가리키던 곳: {record['links'][rel]}")

    if record["settings"]:
        drop_backup(place, record["settings"]["backup"])
    if record["git"]:
        drop_backup(place, record["git"]["backup"])
    for found in (place.root / "devkit").glob("update-check.json*"):   # 새 버전 알림이 적은 것
        found.unlink()
    remove_empty(place.root / "devkit", place.root)
    pushes = place.home / ".claude/devkit/push-log.jsonl"
    if pushes.exists():
        notes.append(f"올릴 때 검사한 횟수의 기록은 남겼습니다. 필요 없으면 지우세요: {pushes}")
    place.previous.unlink(missing_ok=True)
    place.record.unlink()
    left = clear_store(place)
    if left:
        notes.append(f"덮기 전에 남긴 사본이 있습니다. 필요 없으면 지우세요: {', '.join(str(p) for p in left)}")
    if "." in record["dirs"]:
        remove_dirs(place, ["."])
    for n in notes:
        print(f"알림: {n}")
    print("설치한 것을 되돌렸습니다." + (" claude 가 스스로 만든 파일(plugins/ 의 기록과 캐시, backups/, ~/.claude.json)은 남아 있을 수 있습니다." if commands else ""))
    return 0


def restore_settings(place: Place, saved: Json, raw: bytes | None, current: Json, left: Json) -> None:
    path, ref = place.settings, saved["backup"]
    copy_of = place.root / STORE / ref["file"] if ref else None
    first = copy_of.read_bytes() if copy_of and copy_of.is_file() else None
    if ref is None and not left:
        path.unlink(missing_ok=True)
    elif first is not None and left == parse_settings(first, path):
        if raw != first:
            write_atomic(path, first, mode_of(path, stat.S_IMODE(copy_of.stat().st_mode) if copy_of else 0o600))
    elif left != current:
        write_atomic(path, dump_settings(left, raw), mode_of(path, 0o600))


# ── 상태 보기 ──────────────────────────────────────────────────

def released_since(version: str, *source: str) -> Json | None:
    """이 버전 뒤에 나온 것을 모은 {"date", "required", "summary"}. 없으면 None 이다. 자리를 주지 않으면 원격의 목록을 읽는다. 견주는 일은 새 버전 알림 훅이 한다."""
    try:
        return json.loads(subprocess.run(["node", str(PACKAGE / "payload/claude/hooks/new-version-check.mjs"), "--since", version, *source],
                                         capture_output=True, text=True, check=True).stdout)
    except (OSError, subprocess.CalledProcessError, ValueError) as e:
        raise Stop(f"새 버전이 있는지 확인하지 못했습니다({e}).") from e


def newer_version(version: str) -> str:
    try:
        news = released_since(version)
    except Stop:
        return "확인하지 못했습니다(원격의 목록을 읽지 못함)"
    if not news:
        return "없습니다. 지금 버전이 최신입니다."
    return f"{news['date']}{' (꼭 받아야 하는 업데이트)' if news['required'] else ''}\n    바뀐 내용: {news['summary']}\n    받으려면: {COMMAND} update"


def previous_version(place: Place, record: Json) -> str:
    try:
        old = load_previous(place, record)
    except Stop as e:
        return str(e)
    return f"{short(old.version)}\n    되돌리려면: {COMMAND} rollback" if old else "없습니다. 업데이트하면 바로 앞 버전 하나를 둡니다."


def status(plan: Plan) -> None:
    print("설치한 개발 환경")
    if not plan.record["version"]:
        print(f"  설치하지 않았습니다. 설치하려면: {COMMAND}")
        return
    print(f"  버전: {short(plan.record['version'])}")
    print(f"  새 버전: {newer_version(plan.record['version'])}")
    print(f"  앞 버전: {previous_version(plan.place, plan.record)}")
    on = plan.hook.want and plan.hook.new == plan.hook.raw
    print("  올릴 때의 검사: " + (f"등록됨({plan.hook.path})" if on else f"등록되지 않음. 등록하려면: {COMMAND}"))
    if not plan.conflicts and nothing_to_do(plan) and plan.record["finished"]:
        print("  내용: 이 설치기가 설치하는 것과 같습니다.")
    else:
        print(f"  내용: 이 설치기가 설치하는 것({short(plan.pkg.version)})과 다릅니다. 다른 곳을 보려면: {COMMAND} plan")


def run_devkit(place: Place, folder: Path, *args: str) -> int:
    """그 폴더에서 검사 도구를 실행한다. 아직 설치하지 않았으면 이 패키지에 든 것을 쓴다."""
    if not folder.is_dir():
        raise Stop(f"{folder} 폴더가 없습니다.")
    spots = (place.root / "helpers/devkit.py", PACKAGE / "payload/claude/helpers/devkit.py")
    return subprocess.run([sys.executable, "-B", next(p for p in spots if p.is_file()), *args], cwd=folder).returncode


def in_repo(folder: Path) -> bool:
    return bool(find_program("git")) and subprocess.run(["git", "rev-parse", "--show-toplevel"], cwd=folder, capture_output=True).returncode == 0


# ── 확인 ───────────────────────────────────────────────────────
# 훅마다 막거나 움직여야 하는 입력과 지나가야 하는 입력을 하나씩 넣어 본다. 설치된 settings.json 의 명령을 그대로 돌린다.

@dataclass(frozen=True)
class Case:
    name: str
    given: Json
    passes: Callable[[str], bool]
    env: Json = field(default_factory=dict)


def denied(out: str) -> bool:
    try:
        answer = json.loads(out)
    except ValueError:
        return False
    return answer.get("decision") == "block" or answer.get("hookSpecificOutput", {}).get("permissionDecision") == "deny"


def quiet(out: str) -> bool:
    return not out.strip()


def notified(out: str) -> bool:
    try:
        return bool(json.loads(out)["hookSpecificOutput"]["additionalContext"])
    except (ValueError, KeyError):
        return False


def hook_cases(place: Place, tmp: Path, pkg: Package) -> dict[tuple[str, str], list[Case]]:
    tool = lambda name, given, **more: {"hook_event_name": "PreToolUse", "tool_name": name, "tool_input": given, "cwd": str(tmp), **more}
    question = {"question": "어떤 색으로 할까요?", "header": "색", "multiSelect": False,
                "options": [{"label": "가. 파랑", "description": "차분한 색"}, {"label": "나. 빨강", "description": "눈에 띄는 색"}]}
    long, short = "가" * 2001, "마쳤습니다."
    reply = lambda text: tool("SubagentHandback", {"message": text}, agent_id="a1", agent_type="general-purpose")

    # 이름이 같은 전역 규칙을 복사해 둔 프로젝트
    copied, clean = tmp / "copied", tmp / "clean"
    (copied / ".claude/rules").mkdir(parents=True)
    clean.mkdir()
    (copied / ".claude/rules/git-commit.md").write_text("옛 사본\n", encoding="utf-8")

    # 압축 전의 질문과 답이 든 세션 기록, 멈춘 담당의 기록
    log = tmp / "s1.jsonl"
    rows = [{"type": "assistant", "message": {"content": [{"type": "tool_use", "id": "t1", "name": "AskUserQuestion", "input": {"questions": [question]}}]}},
            {"type": "user", "message": {"content": [{"type": "tool_result", "tool_use_id": "t1", "content": "가. 파랑"}]}}]
    log.write_text("".join(json.dumps(r, ensure_ascii=False, separators=(",", ":")) + "\n" for r in rows), encoding="utf-8")
    metas = tmp / "s1/subagents"
    metas.mkdir(parents=True)
    for name in ("w1", "w2"):
        (metas / f"agent-{name}.meta.json").write_text("{}", encoding="utf-8")
    stopped = lambda name: json.loads((metas / f"agent-{name}.meta.json").read_bytes()).get("finished") is True
    stop = lambda name, said: {"hook_event_name": "PostToolUse", "tool_name": "TaskStop", "tool_input": {"task_id": name}, "tool_response": said,
                               "session_id": "s1", "transcript_path": str(log)}

    # 버전 알림 둘은 설정 폴더의 설치 기록을 읽으므로, 훅만 진짜 자리를 가리키는 가짜 설정 폴더를 쓴다. 새 버전 알림은 원격 대신 여기에 만든 목록을 읽는다
    base = json.loads(pkg.read("policy/pstack-baseline.json"))
    releases = tmp / "releases.json"
    releases.write_text(json.dumps([{"content": "새것", "date": "2027-01-02", "changes": ["확인용"], "required": False}]), encoding="utf-8")
    pstack = lambda version, commit: {"plugins": {base["plugin"]: [{"scope": "user", "version": version, "gitCommitSha": commit, "installPath": str(tmp)}]}}
    env = {}
    for name, rel, record in (("other", "plugins/installed_plugins.json", pstack("0.0.1", "0" * 40)), ("match", "plugins/installed_plugins.json", pstack(base["version"], base["commit"])),
                              ("behind", f"{STORE}/installed.json", {"version": "날짜: 2027-01-01\n내용: 옛것\n"}), ("latest", f"{STORE}/installed.json", {"version": "날짜: 2027-01-02\n내용: 새것\n"})):
        fake = tmp / name
        (fake / rel).parent.mkdir(parents=True)
        (fake / rel).write_text(json.dumps(record), encoding="utf-8")
        for folder in ("hooks", "policy"):
            (fake / folder).symlink_to(place.root / folder)
        env[name] = {"CLAUDE_CONFIG_DIR": str(fake), "DEVKIT_RELEASES": str(releases)}

    # 설정 폴더의 대조는 설치 기록을 읽으므로, 기록과 파일이 어긋난 가짜 설정 폴더와 맞는 가짜 설정 폴더를 쓴다
    for name, digest in (("changed", "0" * 64), ("same", sha256("설치한 글\n".encode()))):
        fake = tmp / name
        (fake / STORE).mkdir(parents=True)
        (fake / "hooks").symlink_to(place.root / "hooks")
        (fake / "CLAUDE.md").write_text("설치한 글\n", encoding="utf-8")
        (fake / STORE / "installed.json").write_text(json.dumps({**empty_record(), "finished": True, "files": {"CLAUDE.md": {"origin": "created", "sha256": digest}}}), encoding="utf-8")
        env[name] = {"CLAUDE_CONFIG_DIR": str(fake)}
    rule, note = str(place.root / "rules/a.md"), str(place.root / "projects/p/memory/a.md")

    return {
        ("PreToolUse", "bash-guard.sh"): [Case("변수가 든 폴더 삭제를 막음", tool("Bash", {"command": "rm -rf $S"}), denied),
                                          Case("ls 를 지나 보냄", tool("Bash", {"command": "ls"}), quiet)],
        ("PreToolUse", "claude-dir-guard.mjs"): [Case("규칙 파일의 수정을 막음", tool("Edit", {"file_path": rule, "old_string": "a", "new_string": "b"}), denied),
                                                 Case("셸 명령으로 규칙 파일에 쓰는 것을 막음", tool("Bash", {"command": f"echo x > {shlex.quote(rule)}"}), denied),
                                                 Case("자동 메모리에 쓰는 것을 지나 보냄", tool("Write", {"file_path": note, "content": "x"}), quiet),
                                                 Case("규칙 파일을 읽는 명령을 지나 보냄", tool("Bash", {"command": f"cat {shlex.quote(rule)}"}), quiet)],
        ("PreToolUse", "ask-guard.mjs"): [Case("질문 둘을 막음", tool("AskUserQuestion", {"questions": [question, question]}), denied),
                                          Case("규칙에 맞는 질문을 지나 보냄", tool("AskUserQuestion", {"questions": [question]}), quiet)],
        ("PreToolUse", "subagent-reply-size.mjs"): [Case("긴 회신을 막음", reply(long), denied), Case("짧은 회신을 지나 보냄", reply(short), quiet)],
        ("SubagentStop", "subagent-reply-size.mjs"): [
            Case(f"{what} 마지막 글을 {'막음' if check is denied else '지나 보냄'}", {"hook_event_name": "SubagentStop", "agent_id": "a1",
                 "agent_type": "general-purpose", "last_assistant_message": text}, check) for what, text, check in (("긴", long, denied), ("짧은", short, quiet))],
        ("PreToolUse", "agent-spawn-guard.mjs"): [Case("담당이 이름을 붙여 띄우는 것을 막음", tool("Agent", {"name": "x", "prompt": "p"}, agent_id="a1"), denied),
                                                  Case("메인이 띄우는 것을 지나 보냄", tool("Agent", {"name": "x", "prompt": "p"}), quiet)],
        ("PreToolUse", "kdp-scope-guard.mjs"): [Case("글 종류가 없는 점검을 막음", tool("Agent", {"prompt": "korean-draft-polish 의 점검-기준.md 로 점검"}), denied),
                                                Case("다른 담당을 지나 보냄", tool("Agent", {"prompt": "역할: 개발"}), quiet)],
        ("PreToolUse", "agent-role-policy.mjs"): [Case("역할 줄이 없는 담당을 막음", tool("Agent", {"prompt": "고쳐 주세요"}), denied),
                                                  Case("역할 줄이 있으면 정한 모델로 띄움", tool("Agent", {"prompt": "역할: 개발\n고쳐 주세요"}),
                                                       lambda out: not denied(out) and '"model":"opus"' in out)],
        ("PostToolUse", "taskstop-finish.mjs"): [Case("멈춘 담당에 끝났다고 적음", stop("w1", "Successfully stopped task: w1"), lambda out: quiet(out) and stopped("w1")),
                                                 Case("멈추지 못한 담당은 그대로 둠", stop("w2", "No task found"), lambda out: quiet(out) and not stopped("w2"))],
        ("SessionStart", "rule-copy-check.mjs"): [Case("전역 규칙의 사본을 알림", {"source": "startup", "cwd": str(copied)}, notified),
                                                  Case("사본이 없으면 조용함", {"source": "startup", "cwd": str(clean)}, quiet)],
        ("SessionStart", "pstack-version-check.mjs"): [Case("맞춰 둔 버전과 다르면 알림", {"source": "startup"}, notified, env["other"]),
                                                       Case("맞춰 둔 버전이면 조용함", {"source": "startup"}, quiet, env["match"])],
        ("SessionStart", "new-version-check.mjs"): [Case("새 버전이 있으면 알림", {"source": "startup"}, notified, env["behind"]),
                                                    Case("지금이 최신이면 조용함", {"source": "startup"}, quiet, env["latest"])],
        ("SessionStart", "claude-dir-check.mjs"): [Case("설치한 뒤 바뀐 파일을 알림", {"source": "startup"}, notified, env["changed"]),
                                                   Case("바뀐 것이 없으면 조용함", {"source": "startup"}, quiet, env["same"])],
        ("SessionStart", "compact-recall.mjs"): [Case("압축 뒤 최근 답을 다시 보임", {"source": "compact", "transcript_path": str(log)}, notified),
                                                 Case("새 세션에서는 조용함", {"source": "startup", "transcript_path": str(log)}, quiet)],
    }


def run_hook(command: str, given: Json, cwd: Path, extra: Json) -> tuple[str, str]:
    # 이 설치기를 Claude Code 세션 안에서 불러도 사람이 연 세션처럼 돌게, 세션이 넣은 변수를 뺀다
    env = {k: v for k, v in os.environ.items() if k not in ("CLAUDE_CODE_ENTRYPOINT", "CLAUDE_PROJECT_DIR", "CLAUDECODE")}
    done = subprocess.run(["sh", "-c", command], input=json.dumps(given, ensure_ascii=False), cwd=cwd, env={**env, **extra},
                          capture_output=True, text=True, timeout=60)
    return done.stdout, done.stderr.strip() or (f"종료 {done.returncode}" if done.returncode else "")


def update_hint(version: str) -> str:
    """이 버전 뒤에 이 설치기의 버전이 나왔으면 실패한 까닭의 끝에 붙일 안내. 나오지 않았거나 확인하지 못했으면 빈 글이다."""
    try:
        news = released_since(version, str(PACKAGE / "releases.json"))
    except Stop:
        return ""
    return f". 새 버전({news['date']})이 나왔습니다. 받으려면: {COMMAND} update" if news else ""


def verify(plan: Plan) -> int:
    place, pkg, good, bad = plan.place, plan.pkg, 0, 0

    def check(name: str, ok: bool, why: str = "") -> None:
        nonlocal good, bad
        good, bad = good + ok, bad + (not ok)
        print(f"  {'통과' if ok else '실패'} {name}" + (f": {why}" if why and not ok else ""))

    if not plan.record["version"]:
        raise Stop(f"아직 설치하지 않았습니다. 먼저 {COMMAND} 를 실행하세요.")
    print("파일과 설정")
    off = [s.path for s in plan.steps if s.action not in QUIET]
    check(f"설치한 파일 {len(plan.steps) - len(off)}개", not off, f"패키지와 다른 파일: {', '.join(off)}{update_hint(plan.record['version']) if off else ''}")
    check("git 전역 설정에 올릴 때의 검사가 등록됨", bool(plan.hook.want) and plan.hook.new == plan.hook.raw, plan.hook.note or f"{COMMAND} 를 다시 실행하세요")
    check("settings.json 에 빠진 것이 없음", plan.settings == plan.current, f"{COMMAND} 를 다시 실행하세요")
    print("훅")
    check("훅이 켜져 있음", plan.current.get("disableAllHooks") is not True, "settings.json 의 disableAllHooks 가 true 입니다")
    with tempfile.TemporaryDirectory(prefix="devkit-verify.") as folder:
        tmp = Path(os.path.realpath(folder))
        cases = hook_cases(place, tmp, pkg)
        here = hooks_in(plan.current)
        for item in hooks_in(pkg.settings):
            command = item["hook"]["command"]
            script = re.sub(r'.*/hooks/([^"\s]+).*', r"\1", command)
            if f"hooks/{script}" in plan.record["kept"]:
                print(f"  건너뜀 {script}: 지금 파일을 그대로 두기로 한 훅입니다")
                continue
            if not any((h["event"], h["matcher"], h["hook"].get("command")) == (item["event"], item["matcher"], command) for h in here):
                check(f"{script} ({item['event']})", False, "settings.json 에 등록되어 있지 않습니다")
                continue
            for case in cases.get((item["event"], script), []):
                out, err = run_hook(command, case.given, tmp, case.env)
                check(f"{script}: {case.name}", case.passes(out) and not err, err or f"나온 것: {out[:200]!r}")
            if (item["event"], script) not in cases:
                check(f"{script} ({item['event']})", False, "확인할 입력이 정해져 있지 않습니다")
        print("상태줄")
        line = plan.current.get("statusLine", {}).get("command", "")
        if line == pkg.settings["statusLine"]["command"]:
            given = {"model": {"display_name": "확인용 모델"}, "cwd": str(tmp), "workspace": {"current_dir": str(tmp), "project_dir": str(tmp)}}
            out, err = run_hook(line, given, tmp, {})
            check("모델 이름이 나옴", "확인용 모델" in out and not err, err or repr(out[:200]))
        else:
            print("  건너뜀: 따로 정한 상태줄을 쓰고 있습니다")
    print("플러그인")
    done = subprocess.run(["claude", "plugin", "list", "--json"], cwd=place.home, stdin=subprocess.DEVNULL, capture_output=True, text=True)
    try:
        listed = {p["id"]: p for p in json.loads(done.stdout)}
    except (ValueError, KeyError, TypeError):
        listed = {}
    for p in pkg.plugins["plugins"]:
        now, pin = listed.get(p["id"], {}), p["pin"]
        if p["id"] in plan.plugins.off:
            print(f"  건너뜀 {p['id']}: 아래 알림의 까닭으로 설치하거나 켜지 않았습니다" if not now else f"  건너뜀 {p['id']}: 꺼 두었습니다")
            continue
        if p["id"] in plan.plugins.other:
            print(f"  건너뜀 {p['id']}: 먼저 깔아 둔 {now.get('version', '모르는 버전')} 을 그대로 쓰고 있습니다")
            continue
        check(f"{p['id']} {pin['version'] if pin else '(버전을 고정하지 않음)'}", (pin is None or now.get("version") == pin["version"]) and now.get("enabled") is True,
              f"지금 버전 {now.get('version', '없음')}, 켜짐 {now.get('enabled', False)}")
    for n in plan.notices:
        print(f"알림: {n}")
    print(f"\n통과 {good}, 실패 {bad}")
    return 1 if bad else 0


# ── 명령줄 ─────────────────────────────────────────────────────

def agreed(question: str) -> bool:
    return ask(f"{question} [Y/n] ").lower() in ("", "y", "yes", "네", "예", "ㅛ")


CLOSE = "열려 있는 Claude Code 세션을 모두 닫은 뒤에 진행하세요. 훅은 열려 있는 세션에서도 바로 바뀌어, 하던 일이 막히거나 다르게 움직일 수 있습니다."


def run_install(args: argparse.Namespace, place: Place) -> int:
    """설치와 업데이트. 다른 버전이 설치되어 있으면 업데이트라고 말한다. 하는 일은 같다."""
    pkg, talk = Package.load(), sys.stdin.isatty()
    plan = make_plan(pkg, place, Choices(place, args.replace, args.keep))
    now = plan.record["version"]
    updating = bool(now) and (now != pkg.version or (not plan.record["finished"] and place.previous.is_file()))
    if updating:
        print(f"업데이트: {short(now)} → {short(pkg.version)}" if now != pkg.version else f"끝나지 않은 업데이트를 이어서 합니다: {short(now)}")
        try:
            news = released_since(now, str(PACKAGE / "releases.json"))
        except Stop:
            news = None
        if news:
            print(f"바뀐 내용: {news['summary']}")
        print(f"{CLOSE}\n")
    show_plan(plan, every=False)
    if plan.conflicts and talk:
        new, mine = ask_conflicts(plan)
        plan = make_plan(pkg, place, Choices(place, args.replace + new, args.keep + mine))
    if plan.conflicts:
        show_conflicts(plan)
        return 2
    verb = "업데이트" if updating else "설치"
    if talk and not nothing_to_do(plan) and not agreed(f"이대로 {verb}할까요?"):
        print(f"{verb}하지 않았습니다. 아무것도 바꾸지 않았습니다.")
        return 1
    if not apply(plan):
        print("이미 최신 버전입니다. 바꾼 것이 없습니다.")
    elif updating:
        print(f"""
업데이트를 마쳤습니다. 새로 여는 Claude Code 세션부터 모두 적용됩니다.
앞 버전으로 되돌리려면: {COMMAND} rollback""")
    else:
        print(f"""
설치를 마쳤습니다. 새로 여는 Claude Code 세션부터 적용됩니다.

다음에 할 일
  1. 개발할 프로젝트를 설정합니다: {COMMAND} add <폴더>
  2. 그 폴더에서 claude 를 열고, 만들고 싶은 것을 그대로 말합니다. 예: 「로그인 화면을 만들어 줘」
설치한 훅이 막는지 확인하려면: {COMMAND} verify""")
    return 0


def run_update(args: argparse.Namespace, place: Place) -> int:
    if load_record(place) is None:
        raise Stop(f"설치한 기록이 없어 업데이트할 것이 없습니다. 설치하려면: {COMMAND}")
    return run_install(args, place)


def run_rollback(args: argparse.Namespace, place: Place) -> int:
    record = load_record(place)
    if record is None:
        print("설치한 기록이 없습니다. 되돌릴 것이 없습니다.")
        return 0
    old = load_previous(place, record)
    if old is None:
        if place.previous.is_file():
            drop_previous(place, record)
        print(f"되돌릴 앞 버전이 없습니다. 지금 버전은 {short(record['version'])} 입니다. 바꾼 것이 없습니다.")
        return 0
    plan = plan_rollback(old, place)
    print(f"되돌리기: {short(record['version'])} → {short(old.version)}\n{CLOSE}\n")
    show_plan(plan, every=False)
    if sys.stdin.isatty() and not agreed("이대로 되돌릴까요?"):
        print("되돌리지 않았습니다. 아무것도 바꾸지 않았습니다.")
        return 1
    apply(plan)
    print(f"""
앞 버전으로 되돌렸습니다. 새로 여는 Claude Code 세션부터 모두 적용됩니다.
새 버전을 다시 받으려면: {COMMAND} update""")
    return 0


def run_plan(args: argparse.Namespace, place: Place) -> int:
    plan = make_plan(Package.load(), place, Choices(place, args.replace, args.keep))
    show_plan(plan, every=True)
    if plan.conflicts:
        show_conflicts(plan)
        return 2
    print("바꿀 것이 없습니다." if nothing_to_do(plan) else f"설치하려면: {COMMAND}")
    return 0


def run_status(args: argparse.Namespace, place: Place) -> int:
    status(make_plan(Package.load(), place, Choices(place, [], [])))
    folder = Path(args.folder or ".").expanduser().absolute()
    if not args.folder and not in_repo(folder):
        return 0
    print(f"\n저장소 {folder}")
    return run_devkit(place, folder, "status")


def run_add(argv: list[str]) -> int:
    import add
    return add.main(argv)


# 명령 → (하는 일, 실행하는 것). add 는 자기 옵션을 스스로 읽으므로 main 이 뒤의 인자를 그대로 넘긴다.
COMMANDS: dict[str, tuple[str, Callable[[argparse.Namespace, Place], int] | None]] = {
    "install": ("PC 에 개발 환경을 설치한다. 명령을 적지 않아도 설치한다", run_install),
    "add": ("프로젝트 폴더를 설정한다", None),
    "update": ("설치한 개발 환경을 새 버전으로 바꾼다", run_update),
    "rollback": ("바로 앞 버전으로 되돌린다", run_rollback),
    "status": ("설치한 버전, 미리 필요한 프로그램, 저장소의 상태를 보인다", run_status),
    "off": ("그 저장소에서 올릴 때의 검사를 끈다. --all 을 붙이면 검사를 모두 끈다",
            lambda args, place: run_devkit(place, Path(args.folder).expanduser(), "off", *(["--all"] if args.all else []))),
    "on": ("그 저장소에서 껐던 검사를 다시 켠다", lambda args, place: run_devkit(place, Path(args.folder).expanduser(), "on")),
    "remove": ("설치한 것을 지우고 설치 전으로 되돌린다", lambda args, place: remove(place)),
    "plan": ("설치하면 바뀔 것을 보인다. 아무것도 바꾸지 않는다", run_plan),
    "verify": ("설치한 훅과 플러그인이 동작하는지 확인한다", lambda args, place: verify(make_plan(Package.load(), place, Choices(place, [], [])))),
}


def parser() -> argparse.ArgumentParser:
    ap = argparse.ArgumentParser(prog=COMMAND, description="Claude Code 개발 환경을 설치하고 프로젝트를 설정한다. 명령 없이 실행하면 설치한다.")
    verbs = ap.add_subparsers(dest="command", required=True, metavar="명령")
    subs = {name: verbs.add_parser(name, help=what, description=what + ".", add_help=name != "add") for name, (what, _) in COMMANDS.items()}
    for name in ("install", "update", "plan"):
        subs[name].add_argument("--replace", metavar="경로", action="append", default=[], help="겹친 파일을 새 파일로 바꾼다. 지금 파일은 사본을 남긴다")
        subs[name].add_argument("--keep", metavar="경로", action="append", default=[], help="겹친 파일을 지금 그대로 둔다")
    for name in ("install", "update"):
        subs[name].add_argument("--install-programs", action="store_true", help="미리 필요한 프로그램이 없으면 묻지 않고 설치한다")   # 입구가 읽는다
    subs["status"].add_argument("folder", nargs="?", metavar="폴더", help="이 저장소의 상태도 보인다. 적지 않으면 지금 폴더")
    for name in ("off", "on"):
        subs[name].add_argument("folder", metavar="폴더")
    subs["off"].add_argument("--all", action="store_true", help="올릴 때의 검사뿐 아니라 그 저장소의 검사를 모두 끈다")
    return ap


def unfinished(place: Place) -> bool:
    try:
        record = load_record(place)
    except (Stop, OSError):
        return False
    return record is not None and not record["finished"]


def main(argv: list[str]) -> int:
    sys.stdout.reconfigure(line_buffering=True)   # 실행한 프로그램의 출력과 차례가 섞이지 않게 한다
    if argv[:1] == ["add"]:
        return run_add(argv[1:])
    if not argv or (argv[0].startswith("-") and argv[0] not in ("-h", "--help")):
        argv = ["install", *argv]
    args = parser().parse_args(argv)
    try:
        place = Place.find()
    except Stop as e:
        print(f"✘ {e}", file=sys.stderr)
        return 1
    try:
        return COMMANDS[args.command][1](args, place)
    except Stop as e:
        said = str(e)
    except OSError as e:
        said = f"{e.filename or ''}: {e.strerror or e}"
    except KeyboardInterrupt:
        said = "사용자가 멈췄습니다."
    print(f"✘ {said}", file=sys.stderr)
    if args.command in ("install", "update", "rollback", "remove") and unfinished(place):
        print("끝나지 않은 일이 있습니다. 이유를 고친 뒤 같은 명령을 다시 실행하면 남은 일을 이어서 합니다.", file=sys.stderr)
    return 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
