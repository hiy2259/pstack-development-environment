#!/usr/bin/env python3
"""검증을 통과한 커밋은 원격에 올릴 때 다시 검사하지 않고, 검증을 건너뛴 커밋만 올릴 때 검사한다.

    devkit.py register -- <명령>    이 저장소의 검사 명령을 등록한다. 검사할 코드가 없으면 register --no-checks
    devkit.py check                 검사하고, 통과하면 지금 커밋을 통과 기록에 적는다
    devkit.py canon                 설계 정본만 검사한다
    devkit.py off, devkit.py on     이 저장소에서 올릴 때의 검사를 끄고 켠다. check 는 끈 뒤에도 실행된다
    devkit.py off --all             이 저장소의 검사를 모두 끈다. check 와 canon 도 아무것도 하지 않고, register 와 pr 은 거절한다. on 으로 다시 켠다
    devkit.py pr on, devkit.py pr off  개발이 끝나면 PR 까지 열지, 커밋까지만 할지 정한다. 등록하지 않은 저장소에서도 된다
    devkit.py status                이 저장소의 상태와, 이 PC 에서 올릴 때 검사한 횟수를 보인다
    devkit.py hook-command          git 전역 설정 hook.devkit.command 에 넣을 글을 낸다. hook.devkit.event 는 pre-push 로 둔다(git 2.54 이상)
    devkit.py prepush <원격> <주소>  git 의 pre-push 훅이 부른다. 커밋할 때는 아무것도 실행하지 않는다

상태를 두는 곳
    git 설정 devkit.check (그 저장소)    검사 명령. 빈 값은 검사할 코드가 없다는 뜻이다
    git 설정 devkit.off (그 저장소)      참이면 올릴 때의 검사만 끄고, all 이면 모두 끈다. 없거나 거짓이면 켠 것이다
    git 설정 devkit.pr (그 저장소)       참이면 PR 까지 열고, 거짓이면 커밋까지만 한다. 없으면 정해 두지 않은 것이다
    <git 공통 폴더>/devkit-passed        통과한 커밋 해시. 한 줄에 하나씩 적고 worktree 가 함께 쓴다. 검사 명령이 바뀌면 비운다
    ~/.claude/devkit/push-log.jsonl      올릴 때 일어난 일. 한 줄에 하나씩 적고, 저장소는 경로의 해시로만 적는다

종료 코드: 0 통과, 1 실패나 거절, 2 잘못 부름, 3 등록 필요, 4 검사 명령을 실행하지 못함

Python 3.11 표준 라이브러리만 쓴다. 다만 설치할 때의 파이썬이 없어지면 훅이 PC 의 python3 로 실행하므로 3.9 에 없는 문법은 쓰지 않는다.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import shlex
import shutil
import subprocess
import sys
from dataclasses import dataclass
from datetime import datetime, timezone
from enum import Enum
from pathlib import Path

TOOL = os.path.abspath(__file__)
CHECK_KEY, OFF_KEY, PR_KEY = "devkit.check", "devkit.off", "devkit.pr"
PASSED_FILE = "devkit-passed"
HOOK_GIT = (2, 54)   # 전역 설정에 등록한 훅을 실행하기 시작한 git

CANON = "design-canon"
BODY = f"{CANON}/README.md"
BODY_LIMIT = 20_000
AREA_LIMIT = 6_000
READ_LIMIT = 35_000
START, END = "<!-- 목차 -->", "<!-- /목차 -->"
ROW = re.compile(r"^\| *(\d+(?:\.\d+)*) *\| *([^|]+?) *\| *`(areas/[^/`|]+\.md)` *\|([^|]*)\| *$")


def say(text: str) -> None:
    for line in text.splitlines():
        print(f"[devkit] {line}", flush=True)


def me(*args: str) -> str:
    """이 파일을 부르는 명령. 사람이나 Claude 가 그대로 실행할 수 있는 글이다."""
    return shlex.join([sys.executable, TOOL, *args])


# ── 저장소 ─────────────────────────────────────────────────────

class Kind(Enum):
    REGISTERED = "등록됨"
    CANON_ONLY = "정본만 있고 검사 명령이 없음"
    OTHER = "등록하지 않음"


class Checks(Enum):
    """이 저장소에서 어느 검사를 하는지. 값은 git 설정 devkit.off 에 적는 글이다."""
    ON = "false"
    PUSH_OFF = "true"
    ALL_OFF = "all"


class Pr(Enum):
    """개발이 끝나면 PR 까지 여는지. 값은 git 이 --type=bool 로 읽어 주는 글이다."""
    ON = "true"
    OFF = "false"
    UNSET = None


@dataclass(frozen=True)
class Repo:
    top: Path
    common: Path   # worktree 가 함께 쓰는 git 폴더
    kind: Kind
    command: str | None
    checks: Checks
    pr: Pr


def git(*args: str) -> str | None:
    """git 의 출력. 실패하면 None."""
    done = subprocess.run(["git", *args], stdin=subprocess.DEVNULL, capture_output=True)
    return os.fsdecode(done.stdout).rstrip("\n") if done.returncode == 0 else None


def git_runs_hook() -> bool:
    """이 PC 의 git 이 올릴 때의 검사를 실행하는지. 버전을 읽지 못하면 실행한다고 본다."""
    m = re.search(r"(\d+)\.(\d+)", git("version") or "")
    return m is None or (int(m[1]), int(m[2])) >= HOOK_GIT


def set_config(key: str, value: str) -> bool:
    return subprocess.run(["git", "config", "--local", "--replace-all", key, value]).returncode == 0


def find_repo() -> Repo | None:
    """지금 폴더의 저장소. git 저장소가 아니거나 작업 폴더가 없으면(bare) None."""
    where = git("rev-parse", "--show-toplevel", "--git-common-dir")
    if where is None:
        return None
    # git 2.31 보다 낮으면 --path-format 이 없으므로 절대 경로로는 여기서 바꾼다.
    top, common = (Path(os.path.realpath(p)) for p in where.split("\n"))
    # --local 은 include 를 따라가지 않는다. 저장소에 든 파일이 검사 명령을 정할 수 없다.
    command = git("config", "--local", "--get", CHECK_KEY)
    pr = Pr(git("config", "--local", "--type=bool", "--get", PR_KEY))
    return Repo(top, common, kind_of(top, command), command, read_checks(), pr)


def read_checks() -> Checks:
    if git("config", "--local", "--get", OFF_KEY) == Checks.ALL_OFF.value:
        return Checks.ALL_OFF
    # 손으로 적은 yes 나 1 도 참으로 읽는다
    return Checks.PUSH_OFF if git("config", "--local", "--type=bool", "--get", OFF_KEY) == "true" else Checks.ON


def kind_of(top: Path, command: str | None) -> Kind:
    if command is not None:
        return Kind.REGISTERED
    return Kind.CANON_ONLY if (top / BODY).is_file() else Kind.OTHER


# ── 통과 기록 ──────────────────────────────────────────────────

def append(path: Path, line: str) -> bool:
    """한 줄을 덧붙인다. 적지 못해도 검사 결과는 달라지지 않으므로 알리고 넘어간다."""
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        with path.open("a", encoding="utf-8") as f:
            f.write(line + "\n")
    except OSError as e:
        say(f"{path} 에 적지 못했습니다({e.strerror}).")
        return False
    return True


def passed_commits(repo: Repo) -> set[str]:
    try:
        return set((repo.common / PASSED_FILE).read_text(encoding="utf-8", errors="replace").split())
    except OSError:
        return set()


def forget_passed(repo: Repo) -> bool:
    try:
        (repo.common / PASSED_FILE).unlink(missing_ok=True)
    except OSError as e:
        say(f"통과 기록을 비우지 못했습니다({e.strerror}).")
        return False
    return True


def clean_head() -> str | None:
    """HEAD 의 해시. 커밋하지 않은 변경이 있거나 아직 커밋이 없으면 None."""
    return git("rev-parse", "--verify", "HEAD") if git("status", "--porcelain", "--untracked-files=no") == "" else None


# ── 검사 ───────────────────────────────────────────────────────

class Outcome(Enum):
    PASSED = "passed"
    FAILED = "failed"
    NOT_RUN = "not-run"


EXIT = {Outcome.PASSED: 0, Outcome.FAILED: 1, Outcome.NOT_RUN: 4}
EXIT_MISUSED, EXIT_UNREGISTERED = 2, 3


@dataclass(frozen=True)
class Result:
    outcome: Outcome
    why: str = ""


def check_canon(top: Path) -> Result:
    problems = canon_problems(top)
    if problems:
        return Result(Outcome.FAILED, "\n".join([f"설계 정본에서 고칠 곳이 {len(problems)}곳 있습니다.", *(f"- {p}" for p in problems)]))
    say("설계 정본 검사를 통과했습니다.")
    return Result(Outcome.PASSED)


def run_command(top: Path, command: str) -> Result:
    say(f"검사 명령을 실행합니다: {command}")
    # git 이 훅에 넘긴 GIT_DIR 같은 변수가 남아 있으면, 검사 명령이 만든 다른 저장소의 git 이 이 저장소를 고친다.
    ours = (git("rev-parse", "--local-env-vars") or "").split()
    env = {k: v for k, v in os.environ.items() if k not in ours}
    code = subprocess.run(["sh", "-c", command], cwd=top, env=env, stdin=subprocess.DEVNULL).returncode
    if code in (126, 127):
        return Result(Outcome.NOT_RUN, f"검사 명령을 실행하지 못했습니다(종료 코드 {code}): {command}")
    if code:
        return Result(Outcome.FAILED, f"검사 명령이 실패했습니다(종료 코드 {code}): {command}")
    return Result(Outcome.PASSED)


def run_checks(repo: Repo) -> Result:
    if (repo.top / CANON).is_dir():
        result = check_canon(repo.top)
        if result.outcome is not Outcome.PASSED:
            return result
    return run_command(repo.top, repo.command) if repo.command else Result(Outcome.PASSED)


def verify(repo: Repo) -> Result:
    """검사하고, 검사한 내용이 커밋 하나와 같을 때만 그 커밋을 통과 기록에 적는다."""
    before = clean_head()
    result = run_checks(repo)
    if result.outcome is Outcome.PASSED:
        if before is None:
            say("검사를 통과했습니다. 커밋하지 않은 변경이 있어 통과 기록에는 적지 않았습니다.")
        elif before != clean_head():
            say("검사를 통과했습니다. 검사하는 동안 커밋이나 파일이 바뀌어 통과 기록에는 적지 않았습니다.")
        elif before in passed_commits(repo) or append(repo.common / PASSED_FILE, before):
            say(f"검사를 통과했습니다. 커밋 {before[:7]} 은 올릴 때 다시 검사하지 않습니다.")
    return result


# ── 올릴 때 ────────────────────────────────────────────────────

REUSED, NOT_HEAD, UNCOMMITTED, CHANGED = "reused", "not-head", "uncommitted", "changed"   # 올릴 때의 기록에 Outcome 의 값과 함께 적는 일


class Action(Enum):
    SKIP = "건너뜀"
    REUSE = "다시 검사하지 않고 통과"
    CHECK = "지금 검사"
    STOP = "커밋하지 않은 변경이 있어 검사하지 않고 막음"
    NOTIFY = "검사하지 못했다고 알리고 통과"


# (가지에 커밋을 올리는지, 통과 기록이 있는지, 지금 HEAD 인지, 커밋하지 않은 변경이 없는지) → 할 일. None 은 관계없음이다.
# 검사 명령은 작업 폴더에서 실행된다. 커밋하지 않은 변경이 있으면 그 결과가 올리는 커밋의 결과가 아니므로 검사하지 않고 막는다.
PUSH_TABLE = (
    ((False, None, None, None), Action.SKIP),
    ((True, True, None, None), Action.REUSE),
    ((True, False, True, True), Action.CHECK),
    ((True, False, True, False), Action.STOP),
    ((True, False, False, None), Action.NOTIFY),
)


def look_up(table: tuple, *seen: bool | Enum):
    """표에서 본 것과 맞는 첫 줄의 값. 칸의 None 은 관계없음이다."""
    return next(value for row, value in table if all(want is None or want is got for want, got in zip(row, seen)))


def read_pushes(lines: list[str]) -> dict[tuple[bool, str], str]:
    """git 이 넘긴 줄 → {(가지에 커밋을 올리는지, 커밋): 원격의 이름}. 한 커밋을 여러 가지로 올리면 한 번만 본다."""
    pushes = {}
    for line in lines:
        _, commit, remote_ref, _ = line.rsplit(" ", 3)
        deleted = set(commit) == {"0"}
        pushes.setdefault((not deleted and not remote_ref.startswith("refs/tags/"), commit), remote_ref)
    return pushes


def push_log() -> Path:
    return Path.home() / ".claude/devkit/push-log.jsonl"


def log_push(repo: Repo, event: str) -> None:
    append(push_log(), json.dumps({
        "time": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "repo": hashlib.sha256(os.fsencode(repo.common)).hexdigest()[:16],
        "event": event,
    }))


def logged_events() -> list[str]:
    """이 PC 의 모든 저장소에서 올릴 때 일어난 일. 쓰다가 끊겨 읽을 수 없는 줄은 세지 않는다."""
    events = []
    try:
        lines = push_log().read_text(encoding="utf-8", errors="replace").splitlines()
    except OSError:
        return []
    for line in lines:
        try:
            events.append(json.loads(line)["event"])
        except (ValueError, KeyError, TypeError):
            continue
    return events


def prepush(repo: Repo | None) -> int:
    if repo is None or repo.checks is not Checks.ON or repo.kind is not Kind.REGISTERED:
        return 0
    os.dup2(2, 1)   # 훅의 표준 출력은 git push --porcelain 의 출력에 섞인다
    head, clean, passed, blocked = git("rev-parse", "--verify", "HEAD"), clean_head() is not None, passed_commits(repo), False
    for (is_branch, commit), ref in read_pushes(os.fsdecode(sys.stdin.buffer.read()).splitlines()).items():
        action = look_up(PUSH_TABLE, is_branch, commit in passed, commit == head, clean)
        if action is Action.REUSE:
            say(f"커밋 {commit[:7]} 은 검사를 통과했으므로 다시 검사하지 않습니다.")
            log_push(repo, REUSED)
        elif action is Action.NOTIFY:
            say(f"커밋 {commit[:7]}({ref}) 은 지금 작업 중인 커밋이 아니라서 검사하지 못했습니다. 그대로 올립니다.")
            log_push(repo, NOT_HEAD)
        elif action is Action.STOP:
            say(f"커밋 {commit[:7]} 은 검사한 기록이 없습니다. 커밋하지 않은 변경이 있어, 올리는 커밋을 검사할 수 없습니다.")
            say("원격에 올리지 않았습니다. 변경을 커밋하거나 git stash 로 잠시 치운 뒤 다시 올리세요.")
            log_push(repo, UNCOMMITTED)
            return 1
        elif action is Action.CHECK:
            say(f"커밋 {commit[:7]} 은 검사한 기록이 없어 지금 검사합니다.")
            result = verify(repo)
            changed = result.outcome is Outcome.PASSED and clean_head() != commit
            log_push(repo, CHANGED if changed else result.outcome.value)
            report(result)
            if changed:   # 통과한 것은 바뀐 폴더이고, 올라가는 것은 바뀌기 전의 커밋이다
                say("원격에 올리지 않았습니다. 검사하는 동안 파일이나 커밋이 바뀌어, 올리는 커밋은 검사를 통과한 내용과 다릅니다.")
                say("검사 명령이 파일을 고쳤으면 고쳐진 것을 커밋한 뒤 다시 올리세요. Claude 에게 맡기려면 아래 한 줄을 그대로 전하세요.")
                say(f"올리기 전 검사를 하는 동안 파일이 바뀌어 올라가지 않았어. 바뀐 것을 확인해서 커밋하고, {me('check')} 를 실행해서 통과하면 다시 올려 줘.")
                return 1
            if result.outcome is Outcome.NOT_RUN:
                say("검사하지 못한 채 그대로 올립니다.")
            blocked = result.outcome is Outcome.FAILED
    if blocked:
        say("원격에 올리지 않았습니다. Claude 에게 아래 한 줄을 그대로 맡기세요.")
        say(f"올리기 전 검사가 실패했어. {me('check')} 를 실행해서 실패한 곳을 고치고, 커밋한 뒤 다시 올려 줘.")
    return 1 if blocked else 0


def hook_command() -> str:
    """git 이 이 글 뒤에 훅의 인자를 붙여 셸로 실행한다. 이 파일이나 파이썬이 없어져도 올리기를 막지 않는다."""
    usable = "import sys; sys.exit(sys.version_info < (3, 9))"
    script = (f"[ -f {shlex.quote(TOOL)} ] || exit 0; "
              f"for p in {shlex.quote(sys.executable)} python3; do "
              f"\"$p\" -I -c {shlex.quote(usable)} </dev/null >/dev/null 2>&1 && exec \"$p\" -I {shlex.quote(TOOL)} prepush \"$@\"; done; "
              'echo "[devkit] 파이썬을 찾지 못해 검사하지 않고 올립니다." >&2; exit 0')
    return f"sh -c {shlex.quote(script)} devkit"


# ── 끝내는 방법 ────────────────────────────────────────────────

# (PR 까지 여는지, 원격 저장소가 있는지, gh 명령이 있는지) → Claude 가 그대로 따를 글. None 은 관계없음이다.
ENDING_TABLE = (
    ((Pr.ON, True, True), "작업 가지를 올리고 PR 을 엽니다. 기본 가지에는 직접 올리지 않습니다."),
    ((Pr.ON, True, False), "작업 가지만 올립니다. 기본 가지에는 직접 올리지 않습니다. "
                           "gh 가 없어 PR 은 열지 못하므로, PR 을 여는 주소와 gh 를 설치하는 방법을 사용자에게 알립니다."),
    ((Pr.ON, False, None), "원격 저장소가 없으므로 커밋하고 결과를 보고합니다."),
    ((Pr.OFF, None, None), "커밋까지만 하고 결과를 보고합니다. 원격에 올리지 않습니다."),
    ((Pr.UNSET, None, None), "정해 두지 않은 프로젝트이므로 커밋까지만 하고 결과를 보고합니다. 원격에 올리지 않습니다. "
                             f"사용자가 PR 까지 열기를 원하면 이 명령을 실행합니다: {me('pr', 'on')}"),
)


def say_ending(repo: Repo) -> None:
    say(f"끝내는 방법: {look_up(ENDING_TABLE, repo.pr, bool(git('remote')), shutil.which('gh') is not None)}")


# ── 설계 정본 ──────────────────────────────────────────────────
# 정본은 본문 README.md 와 영역 문서 areas/*.md 다. 한 가지 일을 하는 세션은 본문, 그 일의 영역 문서, 목차가 그 영역의
# 「함께 볼 영역」으로 적은 문서를 읽는다. 상한은 그 세션이 읽는 양을 묶는다.

@dataclass(frozen=True)
class Area:
    """목차의 한 줄. see 는 「함께 볼 영역」 칸의 절 번호다."""
    section: str
    title: str
    path: str
    see: tuple[str, ...]


def read_index(body: str) -> tuple[list[Area], list[str]]:
    """목차의 줄과 읽지 못한 까닭. 표의 머리글과 구분 줄은 건너뛴다."""
    if body.count(START) != 1 or body.count(END) != 1 or body.index(START) > body.index(END):
        return [], [f"{BODY} 에 {START} 와 {END} 표지가 차례대로 하나씩 있어야 한다. 그 사이의 표가 목차다"]
    lines = [s.strip() for s in body.split(START)[1].split(END)[0].splitlines() if s.strip()]
    areas, problems = [], []
    for line in lines[2:]:
        m = ROW.match(line)
        if m:
            areas.append(Area(m[1], m[2], m[3], tuple(re.findall(r"\d+(?:\.\d+)*", m[4]))))
        else:
            problems.append(f"목차 줄을 읽지 못했다. 「| 절 번호 | 영역 | `areas/<이름>.md` | 함께 볼 절 번호 |」로 적는다: {line}")
    for what, values in (("절 번호", [a.section for a in areas]), ("영역 문서", [a.path for a in areas])):
        problems += [f"목차에 같은 {what} {v} 이 두 번 나온다" for v in dict.fromkeys(values) if values.count(v) > 1]
    return areas, problems


def canon_problems(top: Path) -> list[str]:
    folder, body_path = top / CANON, top / BODY
    if not body_path.is_file():
        return [f"정본 본문 {BODY} 가 없다. 정본을 쓰지 않기로 했으면 {CANON} 폴더를 지운다"]
    body = body_path.read_text(encoding="utf-8", errors="replace")
    areas, problems = read_index(body)
    sizes = {p.relative_to(folder).as_posix(): len(p.read_text(encoding="utf-8", errors="replace"))
             for p in sorted(folder.rglob("*.md")) if p != body_path}
    if len(body) > BODY_LIMIT:
        problems.append(f"본문 {BODY} 가 {len(body):,}자다. {BODY_LIMIT:,}자 안으로 줄인다. 한 영역에만 쓰이는 글은 그 영역 문서로 옮긴다")
    problems += [f"영역 문서 {CANON}/{name} 가 {size:,}자다. {AREA_LIMIT:,}자 안으로 줄이거나 영역을 둘로 나눈다"
                 for name, size in sizes.items() if size > AREA_LIMIT]
    listed = {a.path for a in areas}
    problems += [f"목차에 없는 파일: {CANON}/{name}. 본문의 목차에 줄을 더한다" for name in sizes if name not in listed]
    problems += [f"파일이 없는 목차 줄: {a.section} {a.title}(`{a.path}`). 파일을 만들거나 줄을 지운다"
                 for a in areas if a.path not in sizes]
    by_section = {a.section: a for a in areas}
    for a in areas:
        missing = [s for s in a.see if s not in by_section]
        if missing:
            problems.append(f"{a.section} {a.title} 의 「함께 볼 영역」이 목차에 없는 절을 가리킨다: {', '.join(missing)}")
        reads = {a.path, *(by_section[s].path for s in a.see if s in by_section)}
        total = len(body) + sum(sizes.get(p, 0) for p in reads)
        if total > READ_LIMIT:
            problems.append(f"{a.section} {a.title} 을 볼 때 함께 읽는 합이 {total:,}자다. {READ_LIMIT:,}자 안이 되게 영역을 나누거나 "
                            "함께 볼 영역을 좁힌다")
    return problems


# ── 명령 ───────────────────────────────────────────────────────

def report(result: Result) -> int:
    if result.why:
        say(result.why)
    return EXIT[result.outcome]


# 검사를 모두 꺼 둔 저장소에서 실행하지 않는 명령 → (알리는 글, 종료 코드)
WHEN_ALL_OFF = {
    "register": ("검사 명령을 등록하지 않았습니다.", 1),
    "pr": ("끝내는 방법을 정하지 않았습니다.", 1),
    "check": ("아무것도 하지 않았습니다.", 0),
    "canon": ("아무것도 하지 않았습니다.", 0),
}


def register(repo: Repo, command: str) -> int:
    # 먼저 비운다. 순서가 반대면 비우지 못했을 때 예전 검사로 통과한 커밋이 새 검사 없이 올라간다.
    if command != repo.command and not forget_passed(repo):
        say("검사 명령을 등록하지 않았습니다.")
        return 1
    if not set_config(CHECK_KEY, command):
        say("git 설정에 적지 못해 등록하지 않았습니다.")
        return 1
    say(f"검사 명령을 등록했습니다: {command}" if command else "검사할 코드가 없는 프로젝트로 등록했습니다.")
    return 0


def check(repo: Repo) -> int:
    if repo.kind is Kind.OTHER:
        say("등록한 검사 명령이 없어 아무것도 하지 않았습니다.")
        return 0
    if repo.kind is Kind.CANON_ONLY:
        report(check_canon(repo.top))
        say("등록한 검사 명령이 없습니다. 린트와 시험 도구를 설정하고 등록하세요.")
        say(f"등록: {me('register')} -- '<린트와 시험을 실행하는 명령>'")
        say(f"검사할 코드가 없는 프로젝트: {me('register', '--no-checks')}")
        return EXIT_UNREGISTERED
    return report(verify(repo))


def canon(repo: Repo) -> int:
    if not (repo.top / CANON).is_dir():
        say(f"정본 폴더 {CANON} 이 없습니다.")
        return 0
    return report(check_canon(repo.top))


def switch(checks: Checks) -> int:
    if not set_config(OFF_KEY, checks.value):
        say("git 설정에 적지 못해 바꾸지 않았습니다.")
        return 1
    say({
        Checks.ON: "이 저장소의 검사를 켰습니다.",
        Checks.PUSH_OFF: "이 저장소에서 올릴 때의 검사를 껐습니다.",
        Checks.ALL_OFF: f"이 저장소의 검사를 모두 껐습니다. 다시 켜는 명령: {me('on')}",
    }[checks])
    return 0


def set_pr(pr: Pr) -> int:
    if not set_config(PR_KEY, pr.value):
        say("git 설정에 적지 못해 바꾸지 않았습니다.")
        return 1
    say(f"이 저장소에서는 개발이 끝나면 {'PR 까지 열도록' if pr is Pr.ON else '커밋까지만 하도록'} 정했습니다.")
    return 0


def status(repo: Repo) -> int:
    events = logged_events()
    failed, stopped, changed = (events.count(e) for e in (Outcome.FAILED.value, UNCOMMITTED, CHANGED))
    say(f"종류: {repo.kind.value}")
    say(f"검사 명령: {'없음' if repo.command is None else repo.command or '검사할 코드가 없음'}")
    off = {Checks.ON: "아니오", Checks.PUSH_OFF: "예", Checks.ALL_OFF: "예. 다른 검사도 모두 껐습니다"}
    say(f"올릴 때의 검사를 껐는지: {off[repo.checks]}")
    say(f"통과 기록: {len(passed_commits(repo))}개")
    say(f"이 PC 에서 올릴 때: 검사함 {events.count(Outcome.PASSED.value) + failed + changed}번, 막음 {failed + stopped + changed}번, 다시 검사하지 않음 {events.count(REUSED)}번")
    return 0


def main(argv: list[str]) -> int:
    for stream in (sys.stdout, sys.stderr):
        stream.reconfigure(encoding="utf-8", errors="backslashreplace")
    split = argv.index("--") if "--" in argv else len(argv)
    own, words = argv[:split], argv[split + 1:]

    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    verbs = ap.add_subparsers(dest="verb", required=True, metavar="명령")
    verbs.add_parser("register").add_argument("--no-checks", action="store_true")
    for verb in ("check", "canon", "on", "status"):
        verbs.add_parser(verb)
    verbs.add_parser("off").add_argument("--all", action="store_true")
    verbs.add_parser("pr").add_argument("value", choices=("on", "off"))
    verbs.add_parser("hook-command")
    verbs.add_parser("prepush").add_argument("remote", nargs="*")
    args = ap.parse_args(own)

    # 한 낱말이면 셸 명령 그대로이고, 여러 낱말이면 셸이 다시 같은 낱말로 나누게 묶는다.
    command = words[0].strip() if len(words) == 1 else shlex.join(words)
    if args.verb == "register" and bool(command) == args.no_checks:
        ap.error("register -- <명령> 과 register --no-checks 가운데 하나로 부르세요")
    if args.verb != "register" and words:
        ap.error("-- 뒤의 명령은 register 에만 적습니다")

    if args.verb == "hook-command":
        print(hook_command())
        return 0
    repo = find_repo()
    if args.verb == "prepush":
        return prepush(repo)
    if repo is None:
        say("git 저장소의 작업 폴더 안에서 실행하세요.")
        return EXIT_MISUSED
    if repo.checks is Checks.ALL_OFF and args.verb in WHEN_ALL_OFF:
        said, code = WHEN_ALL_OFF[args.verb]
        say(f"검사를 모두 꺼 둔 저장소라 {said} 다시 켜는 명령: {me('on')}")
        return code
    if args.verb == "register":
        return register(repo, command)
    if args.verb == "on":
        return switch(Checks.ON)
    if args.verb == "off":
        return switch(Checks.ALL_OFF if args.all else Checks.PUSH_OFF)
    if args.verb == "pr":
        return set_pr(Pr.ON if args.value == "on" else Pr.OFF)
    code = {"check": check, "canon": canon, "status": status}[args.verb](repo)
    if args.verb != "canon" and not git_runs_hook():
        say(f"git 의 버전이 낮아 이 PC 에서는 올릴 때의 검사가 실행되지 않습니다. git 을 {'.'.join(map(str, HOOK_GIT))} 이상으로 올리세요.")
    if repo.checks is not Checks.ALL_OFF and (args.verb == "status" or (args.verb == "check" and code == 0)):
        say_ending(repo)
    return code


if __name__ == "__main__":
    try:
        sys.exit(main(sys.argv[1:]))
    except KeyboardInterrupt:
        sys.exit(130)
