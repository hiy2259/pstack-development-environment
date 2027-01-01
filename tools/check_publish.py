#!/usr/bin/env python3
"""원격에 올리기 전에, 공개하면 안 되는 것이 저장소에 있는지 찾는다. 하나라도 있으면 종료 코드 1 로 끝난다.

사용법: python3 -B tools/check_publish.py [--no-names] [--remote 원격] [--ref 이름] [올릴 가지나 태그]
  올릴 가지나 태그   주지 않으면 지금 꺼내 놓은 가지를 본다. 주석 태그면 태그의 이름과 글, 태그를 단 사람도 본다.
  --remote 원격      올리려는 원격의 이름. 주지 않으면 origin 이다. 다른 원격에만 있는 커밋은 아직 올리지 않은 것으로 본다.
                     이미 올린 커밋은 그 원격의 올리는 주소에 물어서 안다. 물을 수 없으면 검사하지 못한 것이므로 종료 코드 2 로 끝난다.
  --ref 이름         원격에 생기는 가지나 태그의 이름. 주지 않으면 이름은 검사하지 않는다. pre-push 훅이 넘긴다.

보는 것은 git 이 추적하는 파일의 지금 내용과, 올리려는 원격에 아직 없는 커밋의 파일, 메시지, 이름, 메일이다. 나중에 지운 글도 커밋을 올리면 함께 공개되기 때문이다.
커밋의 작성자와 커미터, 주석 태그를 단 사람의 이름과 메일은 저장소의 지역 설정(git config --local user.name, user.email)과 같아야 한다.
찾는 것은 이름, 메일 주소, 홈 폴더 경로, 비밀값, 세션 기록과 자동 메모리, 정하지 않은 설정이다. 메일 주소와 비밀값은 자리만 알리고 값은 보이지 않는다.
releases.json 의 맨 앞 버전에 바뀐 내용을 적지 않았을 때도 멈춘다. 그대로 올리면 바뀐 내용이 없는 새 버전 알림이 나간다.
정하지 않은 설정과 releases.json 은 작업 폴더가 아니라 올릴 가지의 마지막 커밋에서 읽는다.

찾을 이름의 목록은 저장소에 두지 않는다. 자리는 ~/.config/pstack-development-environment/names.txt 이고 PSTACK_DEVENV_NAMES 로 바꾼다.
한 줄에 하나씩 적는다. 대소문자를 가리지 않고, 다른 낱말 안에 들어 있어도 찾는다. re: 로 시작하는 줄은 정규식이고 # 로 시작하는 줄은 설명이다.
목록이 없으면 검사하지 못한 것이므로 종료 코드 2 로 끝난다. --no-names 를 주면 이름과 이 PC 의 계정·컴퓨터 이름은 보지 않는다.
"""
from __future__ import annotations

import getopt
import json
import os
import platform
import pwd
import re
import subprocess
import sys
import unicodedata
from collections import Counter
from collections.abc import Iterator
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
NAMES_FILE = "~/.config/pstack-development-environment/names.txt"

# 예시로 쓰는 값. 메일은 예시용 도메인과 git 의 ssh 주소, 홈 폴더는 아래 이름, 세션 번호는 이 앞부분만 받는다.
EXAMPLE_MAIL = re.compile(r"git@github\.com|[^@]+@(?:[A-Za-z0-9-]+\.)*example\.(?:com|org|net|invalid)")
EXAMPLE_HOMES = frozenset({"you", "x"})
EXAMPLE_SESSION = "00000000-0000-4000-8000-"

MAIL = re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}")
HOME = re.compile(r"/(?:Users|home)/([\w.-]+)|-Users-([A-Za-z0-9]+)|[A-Za-z]:\\+(?i:Users)\\+([\w.-]+)")
SESSION = re.compile(r"\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b|세션 [0-9a-f]{8}\b(?!-)")
SECRET = re.compile(
    r"sk-ant-[A-Za-z0-9_-]{20,}|sk-(?:proj-)?[A-Za-z0-9_-]{32,}|gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{40,}|A[KS]IA[0-9A-Z]{16}"
    r"|AIza[0-9A-Za-z_-]{35}|xox[abceprs]-[A-Za-z0-9-]{10,}|gsk_[A-Za-z0-9]{40,}|hf_[A-Za-z0-9]{30,}|[0-9]{8,10}:AA[A-Za-z0-9_-]{33}"
    r"|hooks\.slack\.com/services/|discord(?:app)?\.com/api/webhooks/|-----BEGIN [A-Z ]*PRIVATE KEY(?: BLOCK)?-----"
    r"|npm_[A-Za-z0-9]{36,}|gl(?:pat|dt|rt)-[A-Za-z0-9_-]{20,}|sk_(?:live|test)_[A-Za-z0-9]{16,}|GOCSPX-[A-Za-z0-9_-]{20,}|xapp-[0-9]-[A-Za-z0-9-]{10,}"
    r"|eyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{20,}|AccountKey=[A-Za-z0-9+/]{86}=="
    r"|(?i:secret_?access_?key)[\"']?\s*[:=]\s*[\"']?[A-Za-z0-9+/]{40}(?![A-Za-z0-9+/])"
    # DB 암호. 예시로 쓰는 값과 ${변수}, <설명> 처럼 값이 아닌 것은 받는다
    r"|(?:postgres(?:ql)?|mysql|mariadb|mongodb|rediss?|mssql|sqlserver)(?:\+\w+)?://[^\s:/@\"'`]*:(?!(?:you|x+|example)@|[$<{*])[^\s/@\"'`]+@"
    r"|(?i:db_password)(?:=|[\"']?\s*[:=]\s*[\"'])[\"']?(?!example|x{8}|[$<{*])[^\s\"'`]{8,}")

# 설치하기로 정한 범위. 넓히거나 줄이기로 정했을 때만 고친다.
DECIDED = {
    "스킬": {"handoff", "grilling", "grill-me", "korean-draft-polish"},
    "에이전트": set(),
    "플러그인": {"pstack@cursor-plugins", "fluent-korean@fluent-korean", "context7@claude-plugins-official"},   # 마켓플레이스는 @ 뒤의 이름만 허락한다
    "설정 칸": {"hooks", "statusLine", "outputStyle", "includeGitInstructions", "permissions"},
    "권한 칸": {"allow", "ask", "deny"},
    "폴더나 파일": {"rules", "guides", "hooks", "helpers", "policy", "skills"},   # payload/claude/ 바로 아래
}


class Stop(Exception):
    """검사하지 못한 까닭."""


def git(*args: str) -> bytes:
    """바꿔치기(git replace)를 끈다. 원격에는 바꿔치기 전의 객체가 올라간다. 입력을 비운다. pre-push 훅의 입력에는 올리는 가지의 목록이 남아 있다."""
    done = subprocess.run(["git", "--no-replace-objects", "-C", str(ROOT), *args], stdin=subprocess.DEVNULL, capture_output=True)
    if done.returncode:
        raise Stop(f"git {args[0]} 이 실패했습니다: {done.stderr.decode('utf-8', 'replace').strip()}")
    return done.stdout


# ── 볼 것 ──────────────────────────────────────────────────────

def unpushed(branch: str, remote: str) -> list[str]:
    """올리는 주소에 아직 없는 커밋. 주소가 여럿이면 하나에라도 없는 커밋을 모두 낸다.
    이 PC 의 원격 추적 가지는 주소를 바꾸기 전의 원격을 본 것일 수 있어 믿지 않는다. 원격의 이름이 아니면 이미 올린 커밋을 가리지 않고 모두 낸다."""
    places = [[]]
    if remote in git("remote").decode().splitlines():
        places = [git("ls-remote", "--", url).decode("utf-8", "replace").split()[::2] for url in git("remote", "get-url", "--push", "--all", remote).decode().splitlines()]
    # 원격에만 있는 커밋은 이 PC 의 git 이 모르므로 --ignore-missing 으로 건너뛴다
    return list(dict.fromkeys(commit for there in places for commit in git("rev-list", branch, "--ignore-missing", "--not", *there).decode().split()))


def annotated_tags(rev: str) -> list[bytes]:
    """올리는 것이 주석 태그면 그 태그 객체의 내용. 태그가 태그를 가리키면 안쪽 태그도 함께 올라간다."""
    tags = []
    while git("cat-file", "-t", rev).strip() == b"tag":
        tags.append(git("cat-file", "tag", rev))
        rev = tags[-1].split(b"\n", 1)[0].removeprefix(b"object ").decode()
    return tags


def published(commits: list[str], tags: list[bytes], ref: str) -> Iterator[tuple[str, str, bytes]]:
    """(보일 자리, 저장소 기준 경로, 내용). 커밋 메시지와 태그는 경로가 빈 글이다. 추적하는 파일과 내용이 같은 지난 커밋의 파일은 다시 내지 않는다."""
    seen = set()
    for path in filter(None, git("ls-files", "-z").decode().split("\0")):
        file = ROOT / path
        if file.is_symlink() or file.is_file():   # 지웠지만 아직 git rm 하지 않은 파일은 지난 커밋에서 본다
            data = os.readlink(file).encode() if file.is_symlink() else file.read_bytes()
            seen.add((path, data))
            yield path, path, data
    for commit in commits:
        at = f"커밋 {commit[:7]}"
        yield f"{at} 의 메시지", "", git("log", "-1", "--format=%B", commit)
        for path in filter(None, git("diff-tree", "-r", "-m", "--root", "--no-commit-id", "--name-only", "--diff-filter=d", "-z", commit).decode().split("\0")):
            data = git("cat-file", "blob", f"{commit}:{path}")
            if (path, data) not in seen:
                seen.add((path, data))
                yield f"{at} 의 {path}", path, data
    for tag in tags:
        head, _, message = tag.partition(b"\n\n")
        yield "주석 태그의 이름", "", b"".join(re.findall(rb"^tag (.*)", head, re.M))
        yield "주석 태그의 글", "", message
    yield "원격에 생기는 이름", "", re.sub(r"^refs/(heads|tags)/", "", ref).encode(errors="surrogateescape")


# ── 찾기 ───────────────────────────────────────────────────────

def listed_names() -> list[tuple[str, re.Pattern[str]]]:
    path = Path(os.environ.get("PSTACK_DEVENV_NAMES") or NAMES_FILE).expanduser()
    if not path.is_file():
        raise Stop(f"찾을 이름의 목록이 없습니다: {path}. 만들거나 PSTACK_DEVENV_NAMES 로 자리를 알려 주세요. 이름을 뺀 나머지만 보려면 --no-names 를 줍니다.")
    lines = [unicodedata.normalize("NFC", line.strip()) for line in path.read_text(encoding="utf-8").splitlines()]
    names = [(line, re.compile(line[3:] if line.startswith("re:") else re.escape(line), re.I)) for line in lines if line and not line.startswith("#")]
    if not names:
        raise Stop(f"찾을 이름의 목록이 비어 있습니다: {path}")
    return names


def this_pc() -> list[tuple[str, re.Pattern[str]]]:
    """이 PC 의 계정과 컴퓨터 이름. HOME 을 바꿔 실행해도 진짜 값을 보게 계정 정보에서 읽는다."""
    account = pwd.getpwuid(os.getuid()).pw_name
    hosts = {platform.node(), platform.node().split(".")[0]}
    if platform.system() == "Darwin":
        for key in ("ComputerName", "LocalHostName"):
            hosts.add(subprocess.run(["scutil", "--get", key], capture_output=True, text=True).stdout.strip())
    found = [("이 PC 의 계정 이름", re.compile(rf"(?<![A-Za-z0-9]){re.escape(account)}(?![A-Za-z0-9])", re.I))]
    return found + [("이 PC 의 컴퓨터 이름", re.compile(re.escape(unicodedata.normalize("NFC", h)), re.I)) for h in sorted(hosts) if len(h) > 1]


def memory_lines() -> set[str]:
    """이 PC 의 자동 메모리에 있는 40자 이상인 줄. 짧은 줄은 우연히 같을 수 있어 세지 않는다."""
    root = Path(os.environ.get("CLAUDE_CONFIG_DIR") or "~/.claude").expanduser()
    text = "\n".join(p.read_text(encoding="utf-8", errors="replace") for p in root.glob("projects/*/memory/**/*") if p.is_file())
    lines = (re.sub(r"^(?:[A-Za-z_]+:\s|[-*>#\s])+", "", line).strip("\"' ") for line in unicodedata.normalize("NFC", text).splitlines())
    return {line for line in lines if len(line) >= 40}


def look(where: str, path: str, data: bytes, names: list[tuple[str, re.Pattern[str]]], memory: set[str]) -> Iterator[tuple[str, str, str]]:
    """(종류, 자리, 설명). 경로 자체도 한 줄로 보고 찾는다."""
    parts = path.split("/")
    if {"projects", "memory"} & set(parts[:-1]) or path.endswith(".jsonl"):
        yield "세션 기록이나 자동 메모리", where, "이름이 세션 기록이나 자동 메모리의 자리입니다"
    try:
        body = unicodedata.normalize("NFC", data.decode())
    except UnicodeDecodeError:
        yield "볼 수 없는 파일", where, "글이 아니라서 안에 무엇이 있는지 검사하지 못합니다"
        return
    for line in memory:
        if line in body:
            yield "세션 기록이나 자동 메모리", f"{where}:{body[:body.index(line)].count(chr(10)) + 1}", "자동 메모리에 있는 줄입니다"
    for n, text in enumerate([unicodedata.normalize("NFC", path), *body.split("\n")]):
        at = f"{where}:{n}" if n else f"{where}(경로)"
        for label, pattern in names:
            if pattern.search(text):
                yield "이름", at, label
        if any(not EXAMPLE_MAIL.fullmatch(m[0]) for m in MAIL.finditer(text)):
            yield "메일 주소", at, "예시가 아닌 메일 주소입니다"
        if any(m[m.lastindex].rstrip(".") not in EXAMPLE_HOMES for m in HOME.finditer(text)):
            yield "홈 폴더 경로", at, "예시가 아닌 홈 폴더입니다"
        if SECRET.search(text):
            yield "비밀값", at, "비밀값처럼 보이는 글자입니다"
        if any(not m[0].startswith(EXAMPLE_SESSION) for m in SESSION.finditer(text)):
            yield "세션 기록이나 자동 메모리", at, "세션 번호입니다"


def wrong_identity(commits: list[str], tags: list[bytes]) -> Iterator[tuple[str, str, str]]:
    """공개해도 된다고 정한 이름과 주소는 저장소의 지역 설정에만 있다. 전역 설정의 실명이나 주소로 만든 커밋을 올리지 않게 한다."""
    for what, key, form in (("메일", "user.email", "%ae%n%ce"), ("이름", "user.name", "%an%n%cn")):
        done = subprocess.run(["git", "-C", str(ROOT), "config", "--local", key], capture_output=True, text=True)
        mine = done.stdout.strip()
        if not mine:   # 올릴 커밋이 아직 없어도 멈춘다. 첫 커밋을 만들기 전에 알 수 있다
            yield f"커밋의 {what}", "저장소의 지역 설정", f"{key} 이 없어 커밋의 {what}이 맞는지 알 수 없습니다"
            continue
        for commit in commits:
            author, committer = git("log", "-1", f"--format={form}", commit).decode().split("\n")[:2]
            for who, value in (("작성자", author), ("커미터", committer)):
                if value != mine:
                    yield f"커밋의 {what}", f"커밋 {commit[:7]}", f"{who} {what}이 저장소의 지역 설정과 다릅니다"
        for tag in tags:
            tagger = re.search(rb"^tagger (?P<name>.*?) ?<(?P<email>.*?)>", tag.partition(b"\n\n")[0], re.M)
            if tagger and tagger[key.removeprefix("user.")].decode("utf-8", "replace") != mine:
                yield f"태그의 {what}", "주석 태그", f"태그를 단 사람의 {what}이 저장소의 지역 설정과 다릅니다"


def out_of_scope(rev: str) -> Iterator[tuple[str, str, str]]:
    settings, plugins = (json.loads(git("cat-file", "blob", f"{rev}:payload/{n}.json")) for n in ("settings", "plugins"))
    files = [p.split("/")[2:] for p in git("ls-tree", "-r", "--name-only", "-z", rev, "payload/claude/").decode().split("\0") if p]
    markets = {i.split("@")[1] for i in DECIDED["플러그인"]}
    ours = {"/".join(p) for p in files}
    commands = [h.get("command", str(h)) for groups in settings.get("hooks", {}).values() for g in groups for h in g["hooks"]]
    commands += [settings["statusLine"].get("command", "")] if "statusLine" in settings else []
    calls = {c: re.search(r"/\.claude\}?/([^\s\"']+)", c) for c in commands}
    found = [
        ("스킬", {p[1] for p in files if p[0] == "skills"} - DECIDED["스킬"]),
        ("에이전트", {p[1] for p in files if p[0] == "agents"} - DECIDED["에이전트"]),
        ("플러그인", {p["id"] for p in plugins["plugins"]} - DECIDED["플러그인"]),
        ("마켓플레이스", {m["name"] for m in plugins["marketplaces"]} - markets),
        ("설정 칸", set(settings) - DECIDED["설정 칸"]),
        ("권한 칸", set(settings.get("permissions", {})) - DECIDED["권한 칸"]),
        ("훅이나 상태줄(담은 파일을 부르지 않음)", {c for c, m in calls.items() if not m or m[1] not in ours}),
        ("폴더나 파일", {p[0] for p in files} - DECIDED["폴더나 파일"]),
    ]
    for kind, extra in found:
        for name in sorted(extra):
            yield "정하지 않은 설정", "payload", f"{kind}: {name}"


def unwritten_release(rev: str) -> Iterator[tuple[str, str, str]]:
    if not json.loads(git("cat-file", "blob", f"{rev}:releases.json"))[0]["changes"]:
        yield "빠진 글", "releases.json", "맨 앞 버전의 changes 에 바뀐 내용 한두 줄을 적으세요. 새 버전 알림에 그대로 나옵니다"


def main(args: list[str]) -> int:
    try:
        pairs, branches = getopt.gnu_getopt(args, "h", ["help", "no-names", "remote=", "ref="])
    except getopt.GetoptError:
        pairs, branches = [], ["-"]
    given = {"--remote": "origin", "--ref": "", **dict(pairs)}
    if {"-h", "--help"} & set(given):
        print(__doc__)
        return 0
    if len(branches) > 1 or any(b.startswith("-") for b in branches) or not given["--remote"]:
        print(__doc__, file=sys.stderr)
        return 2
    no_names = "--no-names" in given
    try:
        names = [] if no_names else [*listed_names(), *this_pc()]
        rev = branches[0] if branches else "HEAD"
        memory, commits, tags = memory_lines(), unpushed(rev, given["--remote"]), annotated_tags(rev)
        hits = [*(hit for item in published(commits, tags, given["--ref"]) for hit in look(*item, names, memory)), *wrong_identity(commits, tags), *out_of_scope(rev), *unwritten_release(rev)]
    except Stop as e:
        print(f"✘ 검사하지 못했습니다. {e}", file=sys.stderr)
        return 2
    for kind, where, what in hits:
        print(SECRET.sub("<가림>", f"[{kind}] {where}: {what}"))
    skipped = " 이름은 보지 않았습니다." if no_names else ""
    if hits:
        print(f"✘ 고친 뒤에 올려야 하는 것이 {len(hits)}곳 있습니다: " + ", ".join(f"{k} {n}" for k, n in Counter(h[0] for h in hits).items()) + "." + skipped)
        return 1
    print("공개하면 안 되는 것을 찾지 못했습니다." + skipped)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
