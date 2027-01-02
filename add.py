#!/usr/bin/env python3
"""프로젝트 폴더를 준비한다. 프레임워크, 린트, 시험 도구는 만들지 않는다. 그 일은 Claude 가 그 프로젝트에서 처음 개발할 때 한다.

    python3 -B add.py <폴더> [옵션]     입구는 add 뒤의 인자를 그대로 main 에 넘긴다

폴더의 종류를 하나로 정하고(look), 답을 모으고(ask), 할 일의 목록을 만들어(make_plan) 보인 뒤 실행한다.
할 일에는 지금 있는 것과 견주어 모자란 것만 넣는다. 그래서 다시 실행해도 결과가 같고, 끊긴 뒤에 다시 실행하면 남은 일만 한다.
묻는 일은 모두 첫 변경보다 앞에 있다. 터미널 입력이 없으면 묻지 않고, 옵션으로 받지 못한 답은 기본값으로 둔다.
저장소의 상태는 devkit.py 가 읽고 쓴다. devkit.py 가 지금 폴더를 보므로 이 파일도 그 폴더로 옮겨 가서 일한다.

종료 코드: 0 마침(바꾸지 않고 알리기만 한 경우도), 1 실패하거나 사용자가 멈춤, 2 잘못 부름
"""
from __future__ import annotations

import argparse
import contextlib
import io
import os
import re
import shlex
import subprocess
import sys
from dataclasses import dataclass, field
from enum import Enum
from functools import partial
from pathlib import Path
from typing import Callable

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent / "payload/claude/helpers"))
import devkit  # noqa: E402

COMMAND = "npx --allow-git=all github:hiy2259/pstack-development-environment"
# 설치한 검사 도구. 설정 폴더는 install.py 의 Place.find 와 같은 방법으로 정한다. 상대 경로일 수 있어 look 이 폴더를 옮기기 전인 여기서 정한다
INSTALLED = Path(os.environ.get("CLAUDE_CONFIG_DIR") or Path.home() / ".claude").expanduser().absolute() / "helpers/devkit.py"
CANON, BODY, HANDOFF, IGNORE_FILE = devkit.CANON, devkit.BODY, ".handoff", ".gitignore"
HANDOFF_LINE, OLD_HANDOFF_LINE = f"{HANDOFF}/", f"/{HANDOFF}/"   # 앞의 줄은 어느 깊이의 폴더든 가리고, 예전 줄은 맨 위 폴더만 가린다
COMMIT_MESSAGE = "chore: 프로젝트 폴더를 준비함"
REQUEST = "정본에 적힌 대로 프로젝트를 만들고 게시판 기능을 만들어 줘"


class Stop(Exception):
    """멈추는 이유. 사람에게 그대로 보인다."""


# ── 사용할 예정 ────────────────────────────────────────────────

@dataclass(frozen=True)
class Slot:
    title: str
    folder: str   # 화면과 서버를 모두 쓸 때 나누는 폴더
    frameworks: tuple[str, ...]


SLOTS = (Slot("화면", "web", ("React", "Next", "Vue", "Nuxt")), Slot("서버", "api", ("Spring Boot", "FastAPI")))
NONE, OTHER, UNDECIDED = "없음", "기타(직접 입력)", "정하지 않음"
YES, NO = "예", "아니오"
ALIASES = {"none": NONE, "y": YES, "yes": YES, "네": YES, "n": NO, "no": NO, "아니요": NO, "기타": OTHER}

# 프레임워크를 만들면 그 프레임워크의 .gitignore 가 합쳐진다. 여기에는 소스 폴더의 이름과 겹치지 않는 줄만 둔다.
COMMON_IGNORE = (".DS_Store", ".env", ".env.*", "!.env.example", "*.log")
NODE_IGNORE = ("node_modules/", "coverage/", "*.tsbuildinfo")
IGNORE = {
    "React": (*NODE_IGNORE, "dist/", "*.local"),
    "Next": (*NODE_IGNORE, ".next/", "next-env.d.ts"),
    "Vue": (*NODE_IGNORE, "dist/", "*.local"),
    "Nuxt": (*NODE_IGNORE, "dist/", ".nuxt/", ".output/", ".data/", ".nitro/", ".cache/"),
    "Spring Boot": (".gradle/", "build/", "!**/src/main/**/build/", "!**/src/test/**/build/",
                    "target/", "!**/src/main/**/target/", "!**/src/test/**/target/"),
    "FastAPI": (".venv/", "__pycache__/", "*.py[cod]", ".pytest_cache/", ".ruff_cache/", ".mypy_cache/"),
}


def by_name(text: str, labels: tuple[str, ...]) -> str | None:
    """이름이 맞는 선택지. 「next.js」와 「spring-boot」처럼 적어도 찾는다."""
    def plain(name: str) -> str:
        return re.sub(r"[\s_.-]|js$", "", name.casefold())
    wanted = ALIASES.get(text.casefold(), text)
    return next((label for label in labels if plain(label) == plain(wanted)), None)


def to_plan(slot: Slot, text: str) -> str:
    """사람이 적은 이름 → 정본의 표에 적을 이름. 표나 목차를 깨뜨리는 글은 받지 않는다."""
    name = " ".join(text.split())
    if not 0 < len(name) <= 40 or not name.isprintable() or set(name) & set("|<>"):
        raise argparse.ArgumentTypeError("이름은 40자 안의 한 줄로 적으세요. |, <, >는 쓸 수 없습니다.")
    return by_name(name, (*slot.frameworks, NONE)) or name


def ignore_lines(plans: tuple[str, ...]) -> list[str]:
    return list(dict.fromkeys([*COMMON_IGNORE, *(line for plan in plans for line in IGNORE.get(plan, ()))]))


def canon_text(plans: tuple[str, ...]) -> str:
    """정본 본문. plans 는 SLOTS 와 차례가 같고, 묻지 않은 폴더에서는 비어 있다."""
    why = {UNDECIDED: "프로젝트를 준비할 때 고르지 않았습니다. 처음 개발할 때 정하고 이 줄을 고칩니다."}
    rows = [(f"{slot.title}에 사용할 예정: {plan}", why.get(plan, "프로젝트를 준비할 때 골랐습니다.")) for slot, plan in zip(SLOTS, plans)]
    if plans and not {NONE, UNDECIDED} & set(plans):
        rows.append((", ".join(f"{slot.title}: `{slot.folder}` 폴더" for slot in SLOTS),
                     "화면과 서버는 사용하는 도구와 실행하는 방법이 달라서 폴더를 나눕니다."))
    return f"""# 설계 정본

이 문서는 이 프로젝트의 설계를 적어 두는 기준 문서입니다. 일을 시작하기 전에 읽고, 결정한 것은 결정 이유와 함께 이 문서에 적습니다.

이 프로젝트의 개발 환경을 설치하지 않았으면 터미널에서 아래 명령을 한 번 실행합니다.

```sh
{COMMAND}
```

## 결정 사항

| 결정 사항 | 결정 이유 |
|---|---|
{"".join(f"| {what} | {reason} |{chr(10)}" for what, reason in rows)}
## 영역 문서

한 영역에만 쓰이는 설계는 `{CANON}/areas/` 폴더에 문서로 나누어 적고, 아래 목차에 한 줄씩 더합니다.

{devkit.START}
| 절 | 영역 | 문서 | 함께 볼 영역 |
|---|---|---|---|
{devkit.END}
"""


# ── 폴더의 종류 ────────────────────────────────────────────────

class Kind(Enum):
    ALL_OFF = "검사를 모두 꺼 둔 저장소의 폴더"
    OFF = "검사를 꺼 둔 폴더"
    INNER_CODE = "git 저장소 안에 있는, 코드가 있는 하위 폴더"
    EMPTY = "빈 폴더"
    INNER_EMPTY = "다른 git 저장소 안에 있는 빈 폴더"
    CODE = "코드가 있는 git 저장소"
    PLAIN_CODE = "코드가 있지만 git 저장소가 아닌 폴더"


# (저장소에서 하는 검사, git 저장소에 속함, 그 저장소의 맨 위 폴더임, 코드가 있음) → 종류. None 은 관계없음이다.
KIND_TABLE = (
    ((devkit.Checks.ALL_OFF, None, None, None), Kind.ALL_OFF),
    ((devkit.Checks.PUSH_OFF, None, None, None), Kind.OFF),
    ((devkit.Checks.ON, False, None, False), Kind.EMPTY),
    ((devkit.Checks.ON, False, None, True), Kind.PLAIN_CODE),
    ((devkit.Checks.ON, True, True, False), Kind.EMPTY),
    ((devkit.Checks.ON, True, True, True), Kind.CODE),
    ((devkit.Checks.ON, True, False, False), Kind.INNER_EMPTY),
    ((devkit.Checks.ON, True, False, True), Kind.INNER_CODE),
)
NEW = (Kind.EMPTY, Kind.INNER_EMPTY)   # 사용할 예정을 묻고 .gitignore 를 만드는 종류

# 이 이름만 있으면 빈 폴더로 본다. 저장소를 처음 만들 때 생기는 것, 폴더를 열기만 해도 생기는 것, add 가 만드는 것이다.
NOT_CODE = {".git", ".gitattributes", ".DS_Store", ".claude", ".idea", ".vscode", IGNORE_FILE, CANON, HANDOFF}
NOT_CODE_STEMS = {"README", "LICENSE", "LICENCE"}   # README.md, README.ko.md 처럼 뒤에 무엇이 붙어도 된다


def is_code(name: str) -> bool:
    return name not in NOT_CODE and name.split(".")[0].upper() not in NOT_CODE_STEMS


@dataclass(frozen=True)
class Folder:
    path: Path
    kind: Kind
    repo: devkit.Repo | None    # 이 폴더가 속한 저장소
    has_canon: bool
    public: bool | None         # 저장소에서 정본을 가려 두었으면 True, 이 폴더의 정본이 git 에 들었으면 False, 정해지지 않았으면 None


def look(path: Path) -> Folder:
    """폴더를 읽기만 한다. 아직 없는 폴더는 가장 가까운 상위 폴더에서 본다."""
    if path.exists() and not path.is_dir():
        raise Stop(f"폴더가 아닙니다: {path}")
    here = next(p for p in (path, *path.parents) if p.is_dir())
    os.chdir(here)
    repo = devkit.find_repo()
    if repo is None and any((p / ".git").exists() for p in (here, *here.parents)):
        run_git("rev-parse", "--show-toplevel", "--git-common-dir")   # 소유자가 다르거나 .git 이 깨졌다. git 이 말하는 이유로 멈춘다
    exists = here == path
    kind = devkit.look_up(
        KIND_TABLE,
        repo.checks if repo else devkit.Checks.ON,
        repo is not None,
        repo is not None and exists and os.path.samefile(repo.top, path),
        exists and any(is_code(name) for name in os.listdir(path)),
    )
    public = None
    if repo and not all(missing(exclude_file(), [line]) for line in (f"/{CANON}/", exclude_line(CANON))):
        public = True
    elif repo and exists and devkit.git("ls-files", "--", CANON):
        public = False
    return Folder(path, kind, repo, (path / BODY).is_file(), public)


def why_left_alone(folder: Folder) -> str | None:
    """아무것도 바꾸지 않는 종류이면 그 이유와 할 일."""
    if folder.kind in (Kind.OFF, Kind.ALL_OFF):
        return ("아무것도 바꾸지 않았습니다. 검사를 켜려면 아래 명령을 실행한 뒤 add를 다시 실행하세요.\n"
                f"  {COMMAND} on {shlex.quote(str(folder.repo.top))}")
    if folder.kind is Kind.INNER_CODE:
        return ("아무것도 바꾸지 않았습니다. 정본은 저장소에 하나만 둡니다. 저장소의 맨 위 폴더로 다시 실행하세요.\n"
                f"  {COMMAND} add {shlex.quote(str(folder.repo.top))}")
    return None


# ── git 과 파일 ────────────────────────────────────────────────

def run_git(*args: str) -> None:
    done = subprocess.run(["git", *args], stdin=subprocess.DEVNULL, capture_output=True, text=True, encoding="utf-8", errors="replace")
    if done.returncode:
        raise Stop(f"git {args[0]} 명령이 실패했습니다.\n{(done.stderr or done.stdout).strip()}")


def knows_author() -> bool:
    """git 이 이름과 메일을 짐작하지 않고도 커밋할 수 있는지. 짐작하게 두면 컴퓨터 이름으로 만든 메일이 커밋에 남는다."""
    return devkit.git("-c", "user.useConfigOnly=true", "var", "GIT_AUTHOR_IDENT") is not None


def exclude_file() -> Path:
    return Path(devkit.git("rev-parse", "--git-path", "info/exclude"))


def exclude_line(name: str) -> str:
    """지금 폴더 바로 아래의 name 폴더만 가리는 줄. 저장소의 맨 위 폴더에서는 /name/ 이다."""
    prefix = devkit.git("rev-parse", "--show-prefix")
    return "/" + re.sub(r"([\\*?\[])", r"\\\1", prefix) + name + "/"


def missing(path: Path, lines: list[str]) -> list[str]:
    now = {line.strip() for line in path.read_bytes().splitlines()} if path.exists() else set()
    return [line for line in lines if os.fsencode(line) not in now]


def add_lines(path: Path, lines: list[str]) -> None:
    """없는 줄만 끝에 더한다. 이미 있는 내용은 한 글자도 바꾸지 않는다."""
    more = [os.fsencode(line) + b"\n" for line in missing(path, lines)]
    if not more:
        return
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("ab+") as f:
        f.seek(0)
        now = f.read()
        f.write(b"".join([b"\n" if now and not now.endswith(b"\n") else b"", *more]))


def hide_handoff() -> None:
    """어느 깊이의 .handoff 폴더든 가리는 줄을 두고, 맨 위 폴더만 가리던 예전 줄은 뺀다."""
    path = exclude_file()
    add_lines(path, [HANDOFF_LINE])
    path.write_bytes(b"".join(line for line in path.read_bytes().splitlines(keepends=True) if line.strip() != os.fsencode(OLD_HANDOFF_LINE)))


def is_hidden(name: str) -> bool:
    """git 이 지금 폴더 바로 아래의 name 폴더를 정말 가리는지. .gitignore 가 다시 포함시키면 info/exclude 의 줄은 듣지 않는다."""
    path = Path(name)
    absent = not os.path.lexists(path)
    if absent:
        path.mkdir()   # git 은 없는 이름을 폴더로 보지 않고 답하므로 잠깐 만든다
    try:
        return devkit.git("check-ignore", "--no-index", "-q", "--", name) is not None
    finally:
        if absent:
            path.rmdir()


def shown_elsewhere(top: Path) -> dict[str, list[str]]:
    """저장소의 다른 폴더에 지금 있는 .handoff 가운데 가려지지 않는 것. {다시 포함시키는 파일: [폴더]} 이고 경로는 저장소의 맨 위 폴더부터 적는다."""
    files = (devkit.git("-C", str(top), "ls-files", "-z", "--others", "--exclude-standard", "--", f":(glob)**/{HANDOFF}/**") or "").split("\0")
    folders = {file[:f"/{file}".index(f"/{HANDOFF}/") + len(HANDOFF)] for file in files if file} - {devkit.git("rev-parse", "--show-prefix") + HANDOFF}
    done = subprocess.run(["git", "-C", str(top), "check-ignore", "-z", "-v", "--no-index", "--stdin"], input=os.fsencode("\0".join(sorted(folders))), capture_output=True)
    said, shown = os.fsdecode(done.stdout).split("\0"), {}   # 폴더마다 파일, 줄 번호, 무시 규칙, 폴더의 네 칸이다
    for source, folder in zip(said[0::4], said[3::4]):
        shown.setdefault(source, []).append(folder)
    return shown


def not_hidden(names: list[str], why: str, file: str, lines: list[str]) -> str:
    return (f"{', '.join(names)} 폴더가 git에서 가려지지 않습니다. {why} 때문입니다.\n"
            f"이대로 git add를 하면 커밋에 들어갑니다. 가리려면 {file}의 맨 끝에 아래 줄을 더하세요.\n"
            + "\n".join(f"  {line}" for line in lines))


def write_canon(plans: tuple[str, ...]) -> None:
    path = Path(BODY)
    path.parent.mkdir(exist_ok=True)
    with path.open("x", encoding="utf-8") as f:   # 이미 있으면 덮어쓰지 않고 실패한다
        f.write(canon_text(plans))


def write_pr(pr: devkit.Pr) -> None:
    said = io.StringIO()
    with contextlib.redirect_stdout(said):
        failed = devkit.set_pr(pr)
    if failed:
        raise Stop(said.getvalue().strip())


def commit(names: list[str]) -> None:
    run_git("add", "--", *names)
    run_git("commit", "-q", "-m", COMMIT_MESSAGE, "--", *names)   # 사용자가 스테이징해 둔 다른 파일은 넣지 않는다


# 파일 이름 → 그 안에 있으면 린트를 쓴다고 볼 글. 빈 글은 어느 파일에나 있다.
LINT = {
    "eslint.config.*": "", ".eslintrc*": "", ".oxlintrc.json": "", "oxlint.config.*": "", "biome.json*": "", "tslint.json": "",
    "ruff.toml": "", ".ruff.toml": "", ".flake8": "", ".pylintrc": "", "checkstyle*.xml": "", "detekt*.yml": "", ".golangci.*": "", ".rubocop.yml": "",
    "package.json": r'"lint[^"]*"\s*:|"(eslint|oxlint|@biomejs/biome)"\s*:',
    "pyproject.toml": r"\[tool\.(ruff|flake8|pylint)\b", "setup.cfg": r"\[(flake8|pylint)", "tox.ini": r"\[flake8",
    "build.gradle*": "checkstyle|spotless|detekt|ktlint|pmd", "pom.xml": "checkstyle|spotless|spotbugs|pmd",
}
LINT_SKIP = {"node_modules", "venv", "vendor", "dist", "build", "target"}


def has_lint(top: Path) -> bool:
    """맨 위 폴더와 두 단계 아래까지 본다. 화면과 서버를 폴더로 나눈 저장소를 위해서다."""
    for folder, dirs, files in os.walk(top):
        deep = len(Path(folder).relative_to(top).parts) >= 2
        dirs[:] = [] if deep else [d for d in dirs if not d.startswith(".") and d not in LINT_SKIP]
        if any(Path(name).match(pattern) and mentions(Path(folder) / name, mark) for name in files for pattern, mark in LINT.items()):
            return True
    return False


def mentions(path: Path, mark: str) -> bool:
    try:
        return re.search(mark, path.read_text(encoding="utf-8", errors="replace")) is not None
    except OSError:
        return False


# ── 답 ─────────────────────────────────────────────────────────

@dataclass(frozen=True)
class Given:
    """옵션으로 받은 답. 받지 않은 것은 None 이다."""
    plans: tuple[str | None, ...]
    public: bool | None
    pr: bool | None
    git_init: bool | None


@dataclass(frozen=True)
class Answers:
    plans: tuple[str, ...]   # SLOTS 와 차례가 같다. 사용할 예정을 적지 않는 폴더에서는 비어 있다
    git_init: bool
    public: bool
    pr: devkit.Pr


PR_OF = {True: devkit.Pr.ON, False: devkit.Pr.OFF, None: devkit.Pr.UNSET}
SHOWN = {True: YES, False: NO, devkit.Pr.ON: YES, devkit.Pr.OFF: NO, devkit.Pr.UNSET: UNDECIDED}


def choose(question: str, labels: tuple[str, ...], first: str | None = None) -> str:
    """번호나 이름으로 하나를 고르게 한다. first 는 Enter 만 눌렀을 때의 답이다."""
    print(f"\n{question}  " + "   ".join(f"{n}. {label}" for n, label in enumerate(labels, 1)))
    hint = f"번호를 입력하세요(Enter만 누르면 「{first}」): " if first else "번호를 입력하세요: "
    while True:
        text = input(hint).strip()
        if not text and first:
            return first
        if text.isdecimal() and 1 <= int(text) <= len(labels):
            return labels[int(text) - 1]
        label = by_name(text, labels)
        if label:
            return label
        print(f"1부터 {len(labels)}까지의 번호 가운데 하나를 입력하세요.")


def choose_plan(slot: Slot) -> str:
    picked = choose(f"{slot.title}에 사용할 예정:", (*slot.frameworks, NONE, OTHER))
    while picked == OTHER:
        try:
            picked = to_plan(slot, input("이름을 입력하세요: "))
        except argparse.ArgumentTypeError as e:
            print(e)
    return picked


def ask(folder: Folder, given: Given, talk: bool) -> Answers:
    """옵션, 이미 정해진 것, 물어서 받은 답의 차례로 정한다. talk 가 거짓이면 묻지 않고 기본값으로 둔다."""
    def yes(known: bool | None, question: str, first: str) -> bool | None:
        return choose(question, (YES, NO), first) == YES if known is None and talk else known

    plans = ()
    if folder.kind in NEW and not folder.has_canon:
        plans = tuple(plan or (choose_plan(slot) if talk else UNDECIDED) for slot, plan in zip(SLOTS, given.plans))
    git_init = folder.repo is None and (folder.kind is Kind.EMPTY or bool(yes(given.git_init, "git 저장소가 아닙니다. git 저장소로 만들까요(git init)?", NO)))
    if folder.repo is None and not git_init:
        return Answers(plans, git_init, False, devkit.Pr.UNSET)   # 공개 여부와 PR 은 적을 곳이 없다
    public = folder.public if folder.public is not None else bool(yes(given.public, "이 저장소를 공개하거나 공개할 예정인가요?", NO))
    pr = PR_OF[given.pr] if given.pr is not None or folder.repo is None else folder.repo.pr
    if pr is devkit.Pr.UNSET:
        pr = PR_OF[yes(None, "개발이 끝나면 Claude가 작업 가지를 올리고 PR까지 열까요?", YES)]
    return Answers(plans, git_init, public, pr)


def show_answers(folder: Folder, answers: Answers) -> None:
    print("\n고른 답")
    for slot, plan in zip(SLOTS, answers.plans):
        print(f"  {slot.title}에 사용할 예정: {plan}")
    if folder.kind is Kind.PLAIN_CODE:
        print(f"  git 저장소로 만들기: {SHOWN[answers.git_init]}")
    if folder.repo or answers.git_init:
        print(f"  공개 저장소: {SHOWN[answers.public]}")
        print(f"  개발이 끝나면 PR까지 열기: {SHOWN[answers.pr]}")


# ── 할 일 ──────────────────────────────────────────────────────

@dataclass(frozen=True)
class Step:
    what: str
    do: Callable[[], None]


@dataclass
class Plan:
    steps: list[Step] = field(default_factory=list)
    added: list[str] = field(default_factory=list)   # 폴더에 만들거나 고치는 파일
    notes: list[str] = field(default_factory=list)   # 마친 뒤에 알릴 것


def make_plan(folder: Folder, answers: Answers) -> Plan:
    plan = Plan()
    steps, path, repo = plan.steps, folder.path, folder.repo
    is_new_repo = repo is None or not path.is_dir()   # 가리는 줄이 아직 있을 수 없다

    if not path.is_dir():
        steps.append(Step(f"폴더를 만듭니다: {path}", lambda: (path.mkdir(parents=True, exist_ok=True), os.chdir(path))))
    if answers.git_init:
        steps.append(Step("git 저장소를 만듭니다(git init).", lambda: run_git("init", "-q")))
    if repo or answers.git_init:
        if is_new_repo or missing(exclude_file(), [HANDOFF_LINE]) or not missing(exclude_file(), [OLD_HANDOFF_LINE]):
            steps.append(Step(f"작업 기록을 두는 {HANDOFF} 폴더를 저장소 전체에서 가리는 줄을 git에 적습니다. 이 PC에만 적용됩니다.", hide_handoff))
        # 정본을 만들기 전에 가린다. 중간에 끊겨도 공개될 수 있는 상태로 남지 않는다
        if answers.public and (is_new_repo or missing(exclude_file(), [exclude_line(CANON)])):
            steps.append(Step(f"공개 저장소이므로 정본 폴더 {CANON}을 가리는 줄을 git에 적습니다.", lambda: add_lines(exclude_file(), [exclude_line(CANON)])))
    if folder.kind in NEW:
        lines, ignore = ignore_lines(answers.plans), path / IGNORE_FILE
        if missing(ignore, lines):
            steps.append(Step(f"{IGNORE_FILE}에 없는 줄을 더합니다." if ignore.exists() else f"{IGNORE_FILE}를 만듭니다.", lambda: add_lines(ignore, lines)))
            plan.added.append(IGNORE_FILE)
    if not folder.has_canon:
        steps.append(Step(f"설계를 적어 두는 정본을 만듭니다: {BODY}", lambda: write_canon(answers.plans)))
        plan.added.append(BODY)
    if answers.pr is not (repo.pr if repo else devkit.Pr.UNSET):
        where = f"바깥 저장소({repo.top}) 전체의" if folder.kind is Kind.INNER_EMPTY else "이 저장소의"
        steps.append(Step(f"개발이 끝나면 {'PR까지 열도록' if answers.pr is devkit.Pr.ON else '커밋까지만 하도록'} {where} git 설정에 적습니다.",
                          lambda: write_pr(answers.pr)))
    if folder.kind is Kind.EMPTY:
        names = [IGNORE_FILE] + ([] if answers.public else [BODY])
        if any(name in plan.added or devkit.git("cat-file", "-e", f"HEAD:./{name}") is None for name in names):
            if knows_author():
                steps.append(Step(f"커밋합니다: {', '.join(names)}", lambda: commit(names)))
            else:
                plan.notes.append("git 사용자 이름이나 메일이 없어 커밋하지 않습니다. 아래 명령으로 정한 뒤 add를 다시 실행하면 커밋합니다.\n"
                                  '  git config --global user.name "이름"\n  git config --global user.email "you@example.com"')
    return plan


def notes_for(folder: Folder, given: Given, answers: Answers) -> list[str]:
    """답을 그대로 따르지 못한 것과, 사람이 이어서 할 것. 할 일을 모두 실행한 뒤에 부른다. 가려졌는지는 가리는 줄을 적은 뒤에야 알 수 있다."""
    notes, path, in_git = [], folder.path, folder.repo is not None or answers.git_init
    lines = {HANDOFF: HANDOFF_LINE, **({CANON: f"/{CANON}/"} if answers.public else {})}
    seen = [name for name in lines if in_git and not is_hidden(name)]
    links = [name for name in seen if Path(name).is_symlink()]
    opened = [name for name in seen if name not in links]
    elsewhere = shown_elsewhere(folder.repo.top if folder.repo else path) if in_git else {}
    if any(given.plans) and not answers.plans:
        notes.append(f"이미 코드나 정본이 있는 폴더라서 사용할 예정은 적지 않습니다. 적거나 바꾸려면 {BODY}의 「결정 사항」을 고치세요.")
    if given.public is not None and given.public != answers.public and in_git:
        notes.append("정본이 이미 git에 들어 있어 가리지 않습니다. 공개하기 전에 정본과 커밋 기록에 공개하면 안 되는 내용이 있는지 확인하세요." if given.public else
                     f"이미 공개 저장소로 정해 둔 폴더라서 정본을 가리는 줄을 그대로 둡니다. 바꾸려면 {exclude_file().resolve()} 파일에서 {CANON} 줄을 지우세요.")
    elif answers.public and CANON not in seen:
        notes.append("공개 저장소라서 정본은 이 PC에만 있습니다. 커밋되지 않고 동료에게도 가지 않습니다.")
    if opened:
        notes.append(not_hidden(opened, f"이 저장소의 {IGNORE_FILE}가 다시 포함시키기", f"이 폴더에 있는 {IGNORE_FILE}", [lines[name] for name in opened]))
    if links:
        notes.append(not_hidden(links, "링크라서, 빗금(/)으로 끝나는 줄로는 가려지지 않기", f"이 폴더에 있는 {IGNORE_FILE}", [lines[name].rstrip("/") for name in links]))
    notes += [not_hidden(folders, f"이 저장소의 {source}가 다시 포함시키기", "그 파일", [HANDOFF_LINE]) for source, folders in elsewhere.items()]
    if folder.kind is Kind.INNER_EMPTY:
        notes.append(f"다른 git 저장소({folder.repo.top}) 안에 있는 폴더라서 git init과 커밋을 하지 않습니다.\n"
                     "따로 관리할 프로젝트이면 이 폴더에서 git init을 실행한 뒤 add를 다시 실행하세요.")
    if folder.kind is Kind.PLAIN_CODE and not answers.git_init:
        notes.append(f"git 저장소가 아니라서 {HANDOFF} 폴더를 가리지 않고, 공개 여부와 PR 설정도 적지 않습니다. git 저장소로 만들려면 --git-init을 붙여 다시 실행하세요.")
    elif answers.pr is devkit.Pr.UNSET:
        notes.append("PR까지 열지는 정하지 않았습니다. 개발이 끝나면 커밋까지만 합니다. PR까지 열려면 --pr을 붙여 다시 실행하세요.")
    if in_git and HANDOFF not in seen and not elsewhere and devkit.git("ls-files", "--", f":(top,glob)**/{HANDOFF}/**"):
        notes.append(f"{HANDOFF} 폴더의 파일이 이미 git에 들어 있습니다. 그 파일은 그대로 두지만, 앞으로 새로 만드는 파일은 git에 보이지 않습니다.")
    has_code = folder.kind in (Kind.CODE, Kind.PLAIN_CODE)
    if has_code and in_git and devkit.git("check-ignore", "-q", "--", ".env") is None:
        notes.append(f".env 파일이 git에서 가려지지 않습니다. 비밀값이 커밋되지 않게 {IGNORE_FILE}에 .env 줄을 더하세요.")
    if has_code and not has_lint(path):
        notes.append("린트가 없습니다. Claude에게 추가해 달라고 하세요.")
    return notes


def bullets(title: str, texts: list[str]) -> None:
    print(f"\n{title}")
    for text in texts:
        print("  - " + text.replace("\n", "\n    "))


# ── 명령 ───────────────────────────────────────────────────────

def parse(argv: list[str]) -> argparse.Namespace:
    ap = argparse.ArgumentParser(
        prog=f"{COMMAND} add", description="프로젝트 폴더를 준비합니다. 옵션으로 답하지 않은 것은 묻고, 터미널 입력이 없으면 기본값으로 진행합니다.")
    ap.add_argument("folder", metavar="폴더", help="준비할 폴더. 없으면 만듭니다")
    for option, slot in zip(("--web", "--server"), SLOTS):
        ap.add_argument(option, metavar="이름", type=partial(to_plan, slot),
                        help=f"{slot.title}에 사용할 예정. {', '.join(slot.frameworks)}, 없음(none) 가운데 하나이거나 다른 이름. 기본값: {UNDECIDED}")
    yes_no = argparse.BooleanOptionalAction
    ap.add_argument("--public", action=yes_no, help="공개하거나 공개할 예정인 저장소인지. 기본값: 비공개")
    ap.add_argument("--pr", action=yes_no, help=f"개발이 끝나면 Claude가 작업 가지를 올리고 PR까지 열지. 기본값: {UNDECIDED}")
    ap.add_argument("--git-init", action=yes_no, help="코드가 있지만 git 저장소가 아닌 폴더를 git 저장소로 만들지. 기본값: 만들지 않음")
    ap.add_argument("--yes", action="store_true", help="마지막에 진행할지 확인하지 않습니다")
    return ap.parse_args(argv)


def show_end(folder: Folder, plan: Plan) -> None:
    print("\n마쳤습니다." if plan.steps else "\n이미 준비되어 있어 바꿀 것이 없습니다.")
    if plan.added and folder.kind is not Kind.EMPTY:
        bullets("더한 파일(커밋하지 않았습니다)", plan.added)
    if plan.notes:
        bullets("알아 둘 것", plan.notes)
    if folder.kind in NEW:
        bullets("Claude에게 맡기기", [f"이 폴더에서 Claude Code를 엽니다: cd {shlex.quote(str(folder.path))} && claude", f"이렇게 말합니다: 「{REQUEST}」"])


def main(argv: list[str]) -> int:
    for stream in filter(None, (sys.stdin, sys.stdout, sys.stderr)):
        stream.reconfigure(encoding="utf-8", errors="surrogateescape" if stream is sys.stdin else "backslashreplace")
    args = parse(argv)
    given = Given((args.web, args.server), args.public, args.pr, args.git_init)
    talk = sys.stdin is not None and sys.stdin.isatty()
    changing = False
    try:
        folder = look(Path(os.path.realpath(args.folder)))
        print(f"{folder.path}\n{folder.kind.value}입니다.")
        left_alone = why_left_alone(folder)
        if left_alone:
            print(left_alone)
            return 0
        if not talk:
            print("터미널 입력이 없어 묻지 않습니다. 옵션으로 답하지 않은 것은 기본값으로 둡니다(옵션은 --help).")
        answers = ask(folder, given, talk)
        plan = make_plan(folder, answers)
        show_answers(folder, answers)
        if plan.steps:
            bullets("할 일", [step.what for step in plan.steps])
            if talk and not args.yes and choose("진행할까요?", (YES, NO), YES) == NO:
                print("아무것도 바꾸지 않았습니다.")
                return 0
        changing = True
        for step in plan.steps:
            step.do()
        plan.notes += notes_for(folder, given, answers)
        show_end(folder, plan)
        if not INSTALLED.is_file():
            print(f"\n이 PC에는 공통 설정이 설치되어 있지 않습니다. 터미널에서 한 번 실행하세요: {COMMAND}")
        return 0
    except Stop as e:
        said = str(e)
    except OSError as e:
        said = f"{e.filename or ''}: {e.strerror or e}"
    except (KeyboardInterrupt, EOFError):
        said = "사용자가 멈췄습니다."
    print(f"\n✘ {said}", file=sys.stderr)
    print("끝내지 못했습니다. 이유를 고친 뒤 같은 명령을 다시 실행하면 남은 일을 이어서 합니다." if changing else "아무것도 바꾸지 않았습니다.", file=sys.stderr)
    return 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
