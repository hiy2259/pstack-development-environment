#!/usr/bin/env python3
"""Check and archive a .handoff folder (rules/handoff.md, sections 6 and 7).

  python3 handoff_tidy.py check   <.handoff folder>
  python3 handoff_tidy.py archive <.handoff folder> [--apply] [--include-unlinked]
"""
from __future__ import annotations

import argparse
import os
import re
import subprocess
import sys
import unicodedata
from dataclasses import dataclass
from datetime import datetime, timedelta
from enum import Enum
from pathlib import Path

STATUSES = ("대기", "진행", "완료", "보류", "취소")
ACTIVE = {"대기", "진행"}
UNSETTLED = ACTIVE | {"보류"}
FINISHED = {"완료", "취소", "보류"}
ARCHIVE, DATA, UNLINKED = "보관", "자료", "연결-없음"
LIST_NAME = re.compile(r"^작업목록_(.+)\.md$")
DOC_NAME = re.compile(r"^(\d{4})-?(\d{2})-?(\d{2})[-_](\d{2})-?(\d{2})(?:\d{2})?[-_].+\.md$")
HEADING = re.compile(r"^#{1,6}\s")
SUBHEADING = re.compile(r"^#{2,6}\s")
LINK_SECTION = re.compile(r"^#{1,6}\s+작업목록 연결")
LINK_TARGET = re.compile(r"작업목록_([^\s`'\"/\\<>|\[\]]+?)\.md")
DONE_LINE = re.compile(r"^[\s>#*-]*\**전체 완료\**\s*[:：][\s*`]*(\d{4}[-./]\d{1,2}[-./]\d{1,2})?")
NEXT_LINE = re.compile(r"^[-*]\s*\**다음 작업\**\s*[:：](.*)")
UPDATED_LINE = re.compile(r"^[-*]\s*\**마지막 갱신\**\s*[:：](.*)")
GOAL_LINE = re.compile(r"^[-*]\s*\**지금 목표\**\s*[:：](.*)")
GOAL_IN_LINE = re.compile(r"^[-*]\s*\**목표까지 할 항목\**\s*[:：](.*)")
GOAL_AFTER_LINE = re.compile(r"^[-*]\s*\**목표 뒤 항목\**\s*[:：](.*)")
DEFER_LINE = re.compile(r"^[-*]\s*\**보관 미룸\**\s*[:：](.*)")
RANGE = re.compile(r"(\d+)\s*[~∼〜～]\s*(\d+)")
STAMP = re.compile(r"(\d{4})[-./](\d{1,2})[-./](\d{1,2})(?:[ T]+(\d{1,2}):(\d{2}))?")
DEFER_DATE = re.compile(STAMP.pattern + r"|\d{4}(?:\.\s*\d{1,2}){2}\.?|\d{4}\s*년\s*\d{1,2}\s*월\s*\d{1,2}\s*일")
DEFER_EXAMPLE = "<정한 날짜>, <정한 사람>. <까닭>"
DATE_OR_CLOCK = re.compile(r"\d{4}[-./]\d{1,2}[-./]\d{1,2}|\d{1,2}:[\dx]{2}")
SEPARATOR = re.compile(r":?-+:?")
ITEM_NO = re.compile(r"[A-Za-z]*\d+[A-Za-z\d]*(?:[-.][A-Za-z\d]+)*")


def nfc(text):
    return unicodedata.normalize("NFC", text)


class State(Enum):
    OPEN = "진행 중"
    DONE = "끝남"
    HELD = "보류만 남고 전체 완료 줄 없음"
    CONFLICT = "전체 완료 줄이 있는데 대기·진행 항목이 남음"
    MISREAD = "상태로 읽지 못한 대기·진행·보류 칸 있음"
    UNKNOWN = "상태 값이 규칙 밖인 항목 있음"
    NO_TABLE = "작업목록 표 없음"


class Marker(Enum):
    NONE = "전체 완료 줄 없음"
    UNDATED = "전체 완료 줄에 날짜 없음"
    DATED = "전체 완료 줄 있음"


MEMO_LIMIT = 300  # handoff.md 2절: 완료 근거 / 메모 칸은 300자 안


@dataclass(frozen=True)
class Item:
    number: str
    status: str | None
    task: str = ""


def item_numbers(text):
    return tuple(dict.fromkeys(ITEM_NO.findall(DATE_OR_CLOCK.sub(" ", text))))


def is_under(number, parent):
    n = len(parent)
    return len(number) > n and number.startswith(parent) and not number[n].isdigit()


@dataclass(frozen=True)
class TaskList:
    path: Path
    title: str
    items: tuple
    next_text: str
    updated: datetime | None
    marker: Marker
    unread_lines: tuple
    goal: str | None = None
    goal_in: tuple | None = None
    goal_after: tuple | None = None
    deferral: str | None = None
    long_memos: tuple = ()

    @property
    def deferred(self):
        return self.deferral is not None and self.state is State.DONE

    @property
    def has_goal(self):
        return any(v is not None for v in (self.goal, self.goal_in, self.goal_after))

    def gate_closes(self, gate):
        scope = DATE_OR_CLOCK.sub(" ", gate.task.split("검증")[0])
        closes = set(item_numbers(scope))
        for a, b in RANGE.findall(scope):
            closes.update(str(n) for n in range(int(a), int(b) + 1))
        closes.discard(gate.number)
        return closes

    def goal_problems(self):
        numbers = {i.number for i in self.items}
        inside, after = self.goal_in or (), self.goal_after or ()
        in_set, after_set = set(inside), set(after)
        active_after = {i.number for i in self.items if i.status in ACTIVE and i.number in after_set}
        problems = []
        if self.goal is None:
            problems.append("'목표까지 할 항목'이나 '목표 뒤 항목' 줄은 있는데 '지금 목표' 줄이 없다. 지금 목표를 적거나, 처음 목표로 돌아갔으면 두 줄을 지운다.")
        if not inside:
            problems.append("'목표까지 할 항목' 줄이 없거나 비었다. 지금 목표에 필요한 항목 번호를 적는다.")
        if unknown := [n for n in dict.fromkeys(inside + after) if n not in numbers]:
            problems.append(f"표에 없는 번호({', '.join(unknown)})를 번호 줄에서 뺀다. 번호 줄에는 번호만 쉼표로 적는다.")
        if both := [n for n in inside if n in after_set]:
            problems.append(f"두 번호 줄에 함께 적힌 항목({', '.join(both)})을 한 줄에만 둔다.")
        if missing := [i.number for i in self.items if i.status in ACTIVE and i.number not in in_set | after_set]:
            problems.append(f"어느 번호 줄에도 없는 대기·진행 항목({', '.join(missing)})을 '목표까지 할 항목'이나 '목표 뒤 항목'에 적는다.")
        late_order = [i.number for i in self.items if i.number in active_after]
        for parent in self.items:
            if parent.number not in in_set:
                continue
            if late := [n for n in late_order if is_under(n, parent.number)]:
                problems.append(f"'목표까지'에 둔 부모 항목 {parent.number} 아래에 '목표 뒤' 하위 항목({', '.join(late)})이 있다. 부모 항목 {parent.number}도 '목표 뒤'로 옮기고, 목표 전에 할 부분은 하위 항목으로 떼어 '목표까지'에 둔다.")
            if parent.status in ACTIVE and parent.task.startswith("관문"):
                closes = self.gate_closes(parent)
                if late := [n for n in late_order if n in closes or any(is_under(n, c) for c in closes)]:
                    problems.append(f"'목표까지'에 둔 관문 항목 {parent.number}의 범위에 '목표 뒤' 항목({', '.join(late)})이 들어 있다. 관문의 할 일과 완료 조건에서 그 번호를 빼고, 뺀 항목을 닫을 관문을 새로 더해 '목표 뒤'에 둔다.")
        return problems

    def goal_reached(self):
        in_set = set(self.goal_in or ())
        return bool(in_set) and not any(i.status in ACTIVE and i.number in in_set for i in self.items)

    @property
    def state(self):
        done_marker = self.marker is Marker.DATED
        if not self.items:
            return State.NO_TABLE
        if any(i.status in ACTIVE for i in self.items):
            return State.CONFLICT if done_marker else State.OPEN
        if self.unread_lines:
            return State.MISREAD
        if any(i.status is None for i in self.items):
            return State.UNKNOWN
        if not done_marker and any(i.status == "보류" for i in self.items):
            return State.HELD
        return State.DONE

    @property
    def declared_next(self):
        if self.next_text.startswith("없음"):
            return None
        numbers = {i.number for i in self.items}
        return next((n for n in ITEM_NO.findall(DATE_OR_CLOCK.sub(" ", self.next_text)) if n in numbers), None)

    def children(self, parent):
        return [c for c in self.items if is_under(c.number, parent.number)]

    def expected_next(self):
        candidates = self.items
        if self.has_goal:
            by_number = {i.number: i for i in self.items}
            candidates = [by_number[n] for n in self.goal_in or () if n in by_number]
        for item in candidates:
            children = self.children(item)
            if item.status == "대기" or (item.status == "진행" and all(c.status in FINISHED for c in children)):
                return item.number
        return None


@dataclass(frozen=True)
class Doc:
    path: Path
    stamp: datetime
    links: tuple
    mentions: tuple


@dataclass(frozen=True)
class Move:
    src: Path
    dst: Path
    kind: str


def read(path):
    return nfc(path.read_text(encoding="utf-8", errors="replace"))


def has_pipe(line):
    return "|" in line.replace("\\|", "")


def cells_of(row):
    return [c.strip().strip("*`~ ") for c in row.strip().replace("\\|", "/").strip("|").split("|")]


def is_separator(line):
    return has_pipe(line) and all(SEPARATOR.fullmatch(c) for c in cells_of(line))


def is_example(deferral):
    # Only the rule's own template is an example, so a half-filled real line still holds the list.
    return re.sub(r"[\s*`]", "", deferral) == DEFER_EXAMPLE.replace(" ", "")


def parse_list(path, title):
    lines = read(path).splitlines()
    start = next((i for i, line in enumerate(lines) if SUBHEADING.match(line) or line.lstrip().startswith("|")), len(lines))
    next_text, updated, goal, goal_in, goal_after = "", None, None, None, None
    # Any line counts, code blocks and body included: a wrong hold shows in check, a missed one moves a kept list.
    values = (m.group(1).strip() for line in lines if (m := DEFER_LINE.match(line.strip())))
    deferral = next((v for v in values if not is_example(v)), None)
    for line in lines[:start]:
        if m := NEXT_LINE.match(line.strip()):
            next_text = m.group(1).strip()
        elif m := GOAL_LINE.match(line.strip()):
            goal = m.group(1).strip()
        elif m := GOAL_IN_LINE.match(line.strip()):
            goal_in = item_numbers(m.group(1))
        elif m := GOAL_AFTER_LINE.match(line.strip()):
            goal_after = item_numbers(m.group(1))
        elif (m := UPDATED_LINE.match(line.strip())) and (s := STAMP.search(m.group(1))):
            y, mo, d, hh, mm = s.groups()
            updated = datetime(int(y), int(mo), int(d), int(hh or 0), int(mm or 0))
    dates = [m.group(1) for line in lines[:start] if (m := DONE_LINE.match(line))]
    marker = Marker.DATED if any(dates) else Marker.UNDATED if dates else Marker.NONE
    items, read_unsettled, cols, in_table = [], set(), None, False
    memo_col, long_memos = None, []
    for i in range(start, len(lines)):
        stripped = lines[i].strip()
        if not has_pipe(stripped):
            in_table = False
            continue
        cells = cells_of(stripped)
        if not (in_table or stripped.startswith("|")):
            continue
        in_table = True
        if is_separator(stripped):
            continue
        if i + 1 < len(lines) and is_separator(lines[i + 1]):
            cols = (
                (cells.index("번호"), cells.index("상태"), cells.index("할 일") if "할 일" in cells else None)
                if "번호" in cells and "상태" in cells else None
            )
            memo_col = next((k for k, c in enumerate(cells) if "메모" in c), None) if cols else None
        elif cols:
            number, status, task = (cells[c] if c is not None and c < len(cells) else "" for c in cols)
            items.append(Item(number, status if status in STATUSES else None, task))
            # A memo with an unescaped | spills into later cells, so count everything from the memo column on.
            if memo_col is not None and len(memo := " | ".join(cells[memo_col:])) > MEMO_LIMIT:
                long_memos.append((number, len(memo)))
            if status in UNSETTLED:
                read_unsettled.add(i)
    unread = tuple(
        i + 1 for i, line in enumerate(lines)
        if i not in read_unsettled and has_pipe(line) and UNSETTLED.intersection(cells_of(line))
    )
    return TaskList(path, title, tuple(items), next_text, updated, marker, unread, goal, goal_in, goal_after, deferral, tuple(long_memos))


def lists_named(text, known):
    found = []
    for m in re.finditer("작업목록_", text):
        title = next((t for t in known if text.startswith(f"{t}.md", m.end())), None)
        if title is None and (target := LINK_TARGET.match(text, m.start())):
            title = target.group(1)
        if title:
            found.append(title)
    return tuple(dict.fromkeys(found))


def parse_doc(path, stamp, known):
    text = read(path)
    section, inside = [], False
    for line in text.splitlines():
        if HEADING.match(line):
            inside = bool(LINK_SECTION.match(line))
        elif inside:
            section.append(line)
    return Doc(path, stamp, lists_named("\n".join(section), known), lists_named(text, known))


def stamp_of(match):
    try:
        return datetime(*map(int, match.groups()))
    except ValueError:
        return None


def scan(folder):
    lists, dated, others, nested = [], [], [], []
    for entry in sorted(folder.iterdir()):
        name = nfc(entry.name)
        if name in (ARCHIVE, DATA):
            continue
        if entry.is_symlink():
            others.append(entry)
        elif entry.is_file() and (m := LIST_NAME.match(name)):
            lists.append(parse_list(entry, m.group(1)))
        elif entry.is_file() and (m := DOC_NAME.match(name)) and (stamp := stamp_of(m)):
            dated.append((entry, stamp))
        else:
            others.append(entry)
            if entry.is_dir() and any(LIST_NAME.match(nfc(p.name)) or DOC_NAME.match(nfc(p.name)) for p in entry.iterdir()):
                nested.append(entry)
    known = {t.title for t in lists} | set(subdirs(folder / ARCHIVE))
    docs = [parse_doc(entry, stamp, known) for entry, stamp in dated]
    return lists, docs, others, nested


def subdirs(folder):
    return {nfc(p.name): p for p in folder.iterdir() if p.is_dir() or p.is_symlink()} if folder.is_dir() else {}


def plan(folder, lists, docs, include_unlinked):
    archive, data = subdirs(folder / ARCHIVE), subdirs(folder / DATA)
    kept = {nfc(t.title) for t in lists if t.deferred}
    open_titles = {nfc(t.title): t.title for t in lists if t.state is not State.DONE}
    closed = [t for t in lists if t.state is State.DONE and not t.deferred]
    closed_titles = {nfc(t.title): t.title for t in closed}
    for key, path in archive.items():
        if key != UNLINKED and key not in open_titles and key not in kept:
            closed_titles.setdefault(key, path.name)
    moves = [Move(t.path, folder / ARCHIVE / t.title / t.path.name, "끝난 목록") for t in closed]
    for key, title in closed_titles.items():
        if key in data:
            moves.append(Move(data[key], folder / ARCHIVE / title / DATA, "끝난 목록의 자료"))
    newest = {}
    for doc in docs:
        for key in doc.links:
            if key in open_titles:
                newest[key] = max(newest.get(key, doc.stamp), doc.stamp)
    open_text = "\n".join(read(t.path) for t in lists if t.state is not State.DONE)
    unlinked = held = 0
    for doc in docs:
        if any(k in kept for k in doc.links):
            continue
        open_keys = [k for k in doc.links if k in open_titles]
        if open_keys:
            if not all(doc.stamp < newest[k] for k in open_keys):
                continue
            move = Move(doc.path, folder / ARCHIVE / open_titles[open_keys[0]] / doc.path.name, "진행 중 목록의 지난 문서")
        elif doc.links and all(k in closed_titles for k in doc.links):
            move = Move(doc.path, folder / ARCHIVE / closed_titles[doc.links[0]] / doc.path.name, "끝난 목록의 문서")
        elif any(k in open_titles or k in kept for k in doc.mentions):
            continue
        else:
            move = None
        if nfc(doc.path.name) in open_text:
            held += 1
        elif move:
            moves.append(move)
        else:
            unlinked += 1
            if include_unlinked:
                moves.append(Move(doc.path, folder / ARCHIVE / UNLINKED / doc.path.name, "연결 없는 문서"))
    return moves, unlinked, held


def blocked(move, folder):
    base = os.path.realpath(folder) + os.sep
    if not all(os.path.realpath(p).startswith(base) for p in (move.src, move.dst)):
        return "대상 폴더 밖을 가리킴"
    if os.path.lexists(move.dst):
        return "보관 위치에 같은 이름이 있음"
    return None


def rel(path, folder):
    return str(path.relative_to(folder))


def commits_since(folder, since):
    top = subprocess.run(["git", "-C", str(folder), "rev-parse", "--show-toplevel"], capture_output=True, text=True)
    if top.returncode != 0:
        return None
    handoff = next((p for p in (folder, *folder.parents) if p.name == ".handoff"), folder)
    exclude = os.path.relpath(handoff, os.path.realpath(top.stdout.strip()))
    log = subprocess.run(
        ["git", "-C", top.stdout.strip(), "log", "--since", (since + timedelta(minutes=1)).strftime("%Y-%m-%d %H:%M:%S"),
         "--format=%H", "--", ".", f":(exclude){exclude}"],
        capture_output=True, text=True,
    )
    return len(log.stdout.split()) if log.returncode == 0 else None


def check(folder):
    lists, docs, others, nested = scan(folder)
    fixes = 0
    for t in lists:
        counts = ", ".join(f"{s} {n}" for s in STATUSES if (n := sum(i.status == s for i in t.items)))
        unknown = [i.number or "?" for i in t.items if i.status is None]
        state = t.state
        parts, todo = [state.value, counts or "항목 없음"], []
        if unknown:
            shown = ", ".join(unknown[:5]) + (" 등" if len(unknown) > 5 else "")
            todo.append(f"상태 값이 규칙 밖인 항목 {len(unknown)}개({shown})를 {'·'.join(STATUSES)} 가운데 하나로 고친다.")
        if t.marker is Marker.UNDATED:
            parts.append(t.marker.value)
            todo.append("'전체 완료:' 줄에 날짜가 없어 끝남 표시로 보지 않았다. 끝났으면 '전체 완료: <날짜 시간>'으로 고친다.")
        if state is State.DONE:
            if t.marker is Marker.NONE:
                parts.append(t.marker.value)
                todo.append("맨 위에 '전체 완료: <날짜 시간>'을 적는다.")
            if t.deferred:
                stamp = DEFER_DATE.search(t.deferral)
                parts.append(f"보관 미룸({stamp.group(0)})" if stamp else "보관 미룸 줄에 날짜 없음")
                if not stamp:
                    todo.append("'보관 미룸:' 줄에 사용자가 정한 날짜와 정한 사람을 적는다. 그때까지도 옮기지 않는다.")
        elif state is State.HELD:
            todo.append("사용자가 보류에 동의했으면 맨 위에 '전체 완료: <날짜 시간>'을 적는다. 그때까지 옮기지 않는다.")
        elif state is State.CONFLICT:
            todo.append("다시 연 목록이면 '전체 완료:' 줄을 지우고, 끝난 목록이면 대기·진행 항목의 상태를 고친다.")
        elif state is State.MISREAD:
            shown = ", ".join(map(str, t.unread_lines[:5])) + (" 등" if len(t.unread_lines) > 5 else "")
            todo.append(f"{shown}번째 줄의 대기·진행·보류 칸을 작업 항목의 상태로 읽지 못했다. 그 행을 '번호'·'상태' 열이 있는 표에 두고, 칸 안의 세로선은 \\|로 적는다. 그때까지 옮기지 않는다.")
        elif state is State.NO_TABLE:
            todo.append("'번호'와 '상태' 열이 있는 작업목록 표를 찾지 못했다. 양식대로 고친다.")
        elif state is State.OPEN:
            expected = t.expected_next()
            if t.has_goal:
                in_set, after_set = set(t.goal_in or ()), set(t.goal_after or ())
                left_in = sum(i.status in ACTIVE and i.number in in_set for i in t.items)
                left_after = sum(i.status in ACTIVE and i.number in after_set for i in t.items)
                parts.append(f"지금 목표 있음(목표까지 남은 항목 {left_in}, 목표 뒤 남은 항목 {left_after})")
                todo.extend(t.goal_problems())
            if t.has_goal and t.goal_reached():
                parts.append("목표까지 할 항목이 모두 끝남")
                todo.append("목표에 닿았다. '목표 바뀐 기록'에 닿은 때를 적고, 사용자에게 '목표 뒤 항목'을 보여 주며 다음 목표를 묻는다. 답에 따라 '지금 목표' 줄과 두 번호 줄을 고치거나 지운다.")
            elif expected and t.declared_next != expected:
                parts.append(f"다음 작업 {t.declared_next or '없음'} (규칙상 {expected})")
                todo.append(f"'다음 작업'을 규칙에 맞는 번호({expected})로 고친다.")
            elif t.has_goal and expected is None:
                parts.append(f"다음 작업 {t.declared_next or '없음'} (목표까지 할 항목에서 고를 것 없음)")
            else:
                parts.append(f"다음 작업 {t.declared_next or '없음'} (맞음)")
            if t.long_memos:
                shown = ", ".join(f"{n}({k}자)" for n, k in t.long_memos[:5]) + (" 등" if len(t.long_memos) > 5 else "")
                parts.append(f"{MEMO_LIMIT}자 넘는 메모 {len(t.long_memos)}개")
                todo.append(f"메모 칸이 {MEMO_LIMIT}자를 넘는 항목 {len(t.long_memos)}개({shown})의 내용을 .handoff/자료/<작업목록 제목>/ 의 파일로 옮기고 칸에는 그 경로만 적는다.")
            if t.updated is None:
                parts.append("마지막 갱신 없음")
                todo.append("'마지막 갱신'을 적는다.")
            elif (n := commits_since(folder, t.updated)) is None:
                parts.append("git 저장소 아님")
            else:
                parts.append(f"갱신 뒤 커밋 {n}개")
                if n:
                    todo.append(f"마지막 갱신 뒤 커밋 {n}개의 해시를 작업목록에 적는다.")
        print(f"{t.path.name}: " + ". ".join(parts) + ".")
        for line in todo:
            print(f"  고칠 것: {line}")
        fixes += len(todo)
    if not lists:
        print("작업목록 없음.")
    moves, unlinked, held = plan(folder, lists, docs, include_unlinked=False)
    kinds = {}
    for move in moves:
        kinds[move.kind] = kinds.get(move.kind, 0) + 1
    if moves or unlinked:
        print("보관할 수 있는 항목:")
        for kind, n in kinds.items():
            print(f"  {kind} {n}개")
        if unlinked:
            print(f"  연결 없는 문서 {unlinked}개 (사용자에게 묻고 --include-unlinked 로 옮긴다)")
    if moves:
        print(f"  고칠 것: archive {folder} --apply 를 돌린다.")
        fixes += 1
    if held:
        print(f"그대로 둘 문서: 끝나지 않은 목록이 파일 이름을 적어 둔 문서 {held}개(그 목록이 끝날 때까지 옮기지 않음)")
    if others:
        print(f"그 밖의 파일·폴더 {len(others)}개(손대지 않음): " + ", ".join(nfc(p.name) for p in others[:10]))
    for sub in nested:
        print(f"하위 폴더 {nfc(sub.name)}/ 에도 핸드오프 파일이 있다. 그 폴더로 따로 돌린다.")
    print(f"결과: 고칠 것 {fixes}건." if fixes else "결과: 고칠 것 없음.")
    return 1 if fixes else 0


def archive(folder, apply, include_unlinked):
    lists, docs, _, _ = scan(folder)
    moves, unlinked, held = plan(folder, lists, docs, include_unlinked)
    moved = skipped = 0
    for t in lists:
        if t.state not in (State.OPEN, State.DONE):
            print(f"그대로 둠: {t.path.name} ({t.state.value}). check 로 고칠 것을 본다.")
        elif t.deferred:
            print(f"그대로 둠: {t.path.name} (보관 미룸). 미룸을 풀면 '보관 미룸:' 줄을 지운다.")
    for move in moves:
        arrow = f"{rel(move.src, folder)} → {rel(move.dst, folder)}"
        if reason := blocked(move, folder):
            print(f"건너뜀: {arrow} ({reason})")
            skipped += 1
            continue
        if apply:
            move.dst.parent.mkdir(parents=True, exist_ok=True)
            os.rename(move.src, move.dst)
            moved += 1
        print(arrow)
    if unlinked and not include_unlinked:
        print(f"연결 없는 문서 {unlinked}개는 그대로 둔다. 옮기려면 --include-unlinked 를 붙인다.")
    if held:
        print(f"끝나지 않은 목록이 파일 이름을 적어 둔 문서 {held}개는 그 목록이 끝날 때까지 그대로 둔다.")
    if not moves:
        print("옮길 것 없음.")
    elif apply:
        print(f"옮김 {moved}개, 건너뜀 {skipped}개.")
    else:
        print("미리보기다. 옮기려면 --apply 를 붙인다.")
    return 1 if skipped else 0


def main():
    parser = argparse.ArgumentParser(description="핸드오프 폴더 점검과 보관")
    sub = parser.add_subparsers(dest="command", required=True)
    sub.add_parser("check").add_argument("folder")
    arc = sub.add_parser("archive")
    arc.add_argument("folder")
    arc.add_argument("--apply", action="store_true")
    arc.add_argument("--include-unlinked", action="store_true")
    args = parser.parse_args()
    folder = Path(args.folder).resolve()
    if not folder.is_dir():
        print(f"폴더가 아니다: {args.folder}", file=sys.stderr)
        return 2
    if (folder / ARCHIVE).is_symlink():
        print(f"{ARCHIVE} 폴더가 심볼릭 링크라서 멈춘다.", file=sys.stderr)
        return 2
    if args.command == "check":
        return check(folder)
    return archive(folder, args.apply, args.include_unlinked)


if __name__ == "__main__":
    sys.exit(main())
