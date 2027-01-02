#!/usr/bin/env python3
"""add.py 를 임시 홈과 임시 폴더에서 실제 git 으로 시험한다. 인터넷을 쓰지 않는다.

사용법: python3 -B tests/test_add.py [unittest 인자]
물어보는 경우는 가짜 터미널(pty)에서 실행해, 물음이 나올 때마다 답을 한 줄씩 입력한다.
"""
from __future__ import annotations

import fcntl
import os
import pty
import re
import select
import shlex
import subprocess
import sys
import tempfile
import termios
import unittest
from pathlib import Path

sys.dont_write_bytecode = True
HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from common import clean_env, differ, put  # noqa: E402

ADD, DEVKIT = HERE.parent / "add.py", HERE.parent / "payload/claude/helpers/devkit.py"
INSTALL = "npx --allow-git=all github:hiy2259/pstack-development-environment"
CANON, IGNORE = "design-canon/README.md", ".gitignore"
NO_LINT = "린트가 없습니다. Claude에게 추가해 달라고 하세요"
CTRL_C, CTRL_D = "\x03", "\x04"
Done = subprocess.CompletedProcess


def dialog(command: list[str], cwd: Path, env: dict[str, str], answers: list[str]) -> Done[str]:
    """가짜 터미널에서 실행한다. 물음(「: 」로 끝나는 출력)이 나올 때마다 답을 하나씩 입력한다."""
    master, slave = pty.openpty()
    child = subprocess.Popen(command, cwd=cwd, env=env, stdin=slave, stdout=slave, stderr=slave, start_new_session=True,
                             preexec_fn=lambda: fcntl.ioctl(0, termios.TIOCSCTTY, 0))   # Ctrl-C 가 자식에게 가게 한다
    os.close(slave)
    out, left = b"", list(answers)
    try:
        while True:
            if not select.select([master], [], [], 60)[0]:
                raise AssertionError(f"60초 동안 출력이 없습니다:\n{out.decode(errors='replace')}")
            try:
                more = os.read(master, 65536)
            except OSError:   # 리눅스는 자식이 끝나면 EIO 를 낸다
                more = b""
            if not more:
                break
            out += more
            if out.endswith(b": "):
                if not left:
                    raise AssertionError(f"답을 주지 않은 물음이 나왔습니다:\n{out.decode(errors='replace')}")
                answer = left.pop(0)
                os.write(master, answer.encode() + (b"" if answer in (CTRL_C, CTRL_D) else b"\n"))
    finally:
        os.close(master)
        if left or sys.exc_info()[0]:
            child.kill()
        code = child.wait(60)
    if left:
        raise AssertionError(f"쓰지 않은 답이 남았습니다: {left}\n{out.decode(errors='replace')}")
    return Done(command, code, out.decode().replace("\r\n", "\n"), "")


def everything(top: Path) -> dict[str, str]:
    """폴더 안의 모든 파일과 내용. .git 안도 본다."""
    return {p.relative_to(top).as_posix(): p.read_bytes().hex() if p.is_file() else "폴더" for p in top.rglob("*")}


class Base(unittest.TestCase):
    def setUp(self) -> None:
        temp = tempfile.TemporaryDirectory(prefix="add-test.")
        self.addCleanup(temp.cleanup)
        # 경로에 빈칸, 따옴표, 한글, git 의 무시 규칙에서 뜻이 있는 글자가 있어도 되는지를 모든 시험에서 함께 본다.
        self.base = Path(os.path.realpath(temp.name)) / "it's [1] 작업"
        self.home = self.base / "home"
        self.home.mkdir(parents=True)
        self.env = {**clean_env(self.home), "GIT_CONFIG_NOSYSTEM": "1", "GIT_TERMINAL_PROMPT": "0"}
        self.app = self.base / "app"
        for key, value in {"user.name": "tester", "user.email": "tester@example.com", "init.defaultBranch": "main"}.items():
            self.git(self.base, "config", "--global", key, value)

    def run_in(self, cwd: Path, *command: str) -> Done[str]:
        return subprocess.run(command, cwd=cwd, env=self.env, stdin=subprocess.DEVNULL, capture_output=True, text=True)

    def git(self, cwd: Path, *args: str) -> str:
        done = self.run_in(cwd, "git", *args)
        self.assertEqual(done.returncode, 0, f"git {args}: {done.stdout}{done.stderr}")
        return done.stdout.rstrip("\n")

    def add(self, *args: str, folder: Path | None = None, code: int = 0) -> str:
        """입력 없이 실행한 출력."""
        done = self.run_in(self.base, sys.executable, "-B", str(ADD), str(folder or self.app), *args)
        self.assertEqual(done.returncode, code, done.stdout + done.stderr)
        return done.stdout + done.stderr

    def talk(self, *answers: str, options: tuple[str, ...] = (), code: int = 0) -> str:
        done = dialog([sys.executable, "-B", str(ADD), str(self.app), *options], self.base, self.env, list(answers))
        self.assertEqual(done.returncode, code, done.stdout)
        return done.stdout

    def config(self, folder: Path, key: str) -> str | None:
        done = self.run_in(folder, "git", "config", "--local", "--get", key)
        return done.stdout.strip() if done.returncode == 0 else None

    def committed(self, folder: Path | None = None) -> set[str]:
        """지금까지의 모든 커밋에 든 파일. 커밋이 없으면 빈 집합."""
        out = self.git(folder or self.app, "-c", "core.quotePath=false", "log", "--all", "--format=", "--name-only")
        return set(out.split("\n")) - {""}

    def commits(self, folder: Path | None = None) -> int:
        return int(self.git(folder or self.app, "rev-list", "--all", "--count"))

    def status(self, folder: Path | None = None) -> str:
        return self.git(folder or self.app, "-c", "core.quotePath=false", "status", "--porcelain", "--untracked-files=all")

    def canon(self, folder: Path | None = None) -> str:
        return ((folder or self.app) / CANON).read_text(encoding="utf-8")

    def ignored(self, folder: Path | None = None) -> list[str]:
        return ((folder or self.app) / IGNORE).read_text(encoding="utf-8").splitlines()

    def code_repo(self, folder: Path | None = None) -> Path:
        """커밋이 하나 있고, 커밋하지 않은 변경과 스테이징한 변경이 하나씩 있는 저장소."""
        repo = folder or self.app
        put(repo / "main.py", "print(1)\n")
        put(repo / IGNORE, "*.tmp")   # 끝 줄바꿈이 없다
        self.git(self.base, "init", "-q", str(repo))
        self.git(repo, "add", "-A")
        self.git(repo, "commit", "-q", "-m", "처음")
        put(repo / "main.py", "print(2)\n")
        put(repo / "staged.py", "print(3)\n")
        self.git(repo, "add", "staged.py")
        return repo

    def assert_canon_passes(self, folder: Path) -> None:
        done = self.run_in(folder, sys.executable, "-B", str(DEVKIT), "canon")
        self.assertEqual(done.returncode, 0, done.stdout)
        self.assertIn("통과", done.stdout)

    def assert_unchanged(self, top: Path, run) -> str:
        before = everything(top)
        out = run()
        self.assertEqual([], differ(before, everything(top)))
        return out


class Empty(Base):
    """빈 폴더."""

    def test_화면과_서버를_고르면_폴더를_나눈다고_적고_첫_커밋을_한다(self) -> None:
        self.add("--web", "next", "--server", "fastapi")
        self.assertEqual({IGNORE, CANON}, self.committed())
        self.assertEqual((1, ""), (self.commits(), self.status()))
        for text in ("화면에 사용할 예정: Next", "서버에 사용할 예정: FastAPI", "`web`", "`api`", "| 결정 사항 | 결정 이유 |", INSTALL):
            self.assertIn(text, self.canon())
        for line in (".env", "node_modules/", ".next/", ".venv/", "__pycache__/"):
            self.assertIn(line, self.ignored())
        self.assertIsNone(self.config(self.app, "devkit.check"))
        self.assert_canon_passes(self.app)

    def test_한쪽만_고르면_폴더를_나누지_않고_그쪽의_무시_줄만_둔다(self) -> None:
        cases = {("--web", "Vue", "--server", "none"): ("화면에 사용할 예정: Vue", "서버에 사용할 예정: 없음", "node_modules/", ".gradle/"),
                 ("--web", "없음", "--server", "spring-boot"): ("서버에 사용할 예정: Spring Boot", "화면에 사용할 예정: 없음", ".gradle/", "node_modules/")}
        for n, (options, (picked, none, kept, left_out)) in enumerate(cases.items()):
            with self.subTest(options):
                app = self.base / f"app{n}"
                self.add(*options, folder=app)
                self.assertIn(picked, self.canon(app))
                self.assertIn(none, self.canon(app))
                self.assertNotIn("`web`", self.canon(app))
                self.assertIn(kept, self.ignored(app))
                self.assertNotIn(left_out, self.ignored(app))
                self.assert_canon_passes(app)

    def test_목록에_없는_이름은_적은_그대로_정본에_남는다(self) -> None:
        self.add("--web", "Svelte Kit", "--server", "Ruby on Rails")
        self.assertIn("화면에 사용할 예정: Svelte Kit", self.canon())
        self.assertIn("서버에 사용할 예정: Ruby on Rails", self.canon())
        self.assertNotIn("node_modules/", self.ignored())
        self.assert_canon_passes(self.app)

    def test_정본의_표를_깨뜨리는_이름은_받지_않는다(self) -> None:
        for name in ("a|b", "<!-- 목차 -->", " ", "가" * 41, "a\x1b[A"):
            with self.subTest(name):
                self.assertIn("이름은 40자 안의 한 줄로", self.add("--web", name, code=2))
        self.assertFalse(self.app.exists())

    def test_입력도_옵션도_없으면_정하지_않은_채로_준비한다(self) -> None:
        self.add()
        self.assertIn("화면에 사용할 예정: 정하지 않음", self.canon())
        self.assertIn("서버에 사용할 예정: 정하지 않음", self.canon())
        self.assertNotIn("`web`", self.canon())
        self.assertIsNone(self.config(self.app, "devkit.pr"))
        self.assertEqual({IGNORE, CANON}, self.committed())   # 비공개로 본다
        self.assert_canon_passes(self.app)

    def test_PR_답을_저장소의_git_설정에_적는다(self) -> None:
        for option, value in (("--pr", "true"), ("--no-pr", "false")):
            with self.subTest(option):
                app = self.base / option
                self.add(option, folder=app)
                self.assertEqual(value, self.config(app, "devkit.pr"))
        self.add("--no-pr", folder=self.base / "--pr")
        self.assertEqual("false", self.config(self.base / "--pr", "devkit.pr"))

    def test_공개_저장소이면_정본이_커밋에도_git_status_에도_없다(self) -> None:
        out = self.add("--web", "react", "--public")
        self.assertIn("화면에 사용할 예정: React", self.canon())
        self.assertEqual({IGNORE}, self.committed())
        self.assertEqual("", self.status())
        self.assertIn("커밋되지 않", out)

    def test_git_과_README_만_있으면_빈_폴더로_보고_있던_파일은_그대로_둔다(self) -> None:
        put(self.app / "README.md", "# 내 프로젝트\n")
        put(self.app / "LICENSE", "MIT\n")
        put(self.app / IGNORE, "*.pem\r\n.env")   # 끝 줄바꿈이 없다
        self.git(self.app, "init", "-q")
        self.git(self.app, "add", "README.md")
        self.add("--web", "nuxt")
        self.assertEqual("# 내 프로젝트\n", (self.app / "README.md").read_text())
        self.assertTrue((self.app / IGNORE).read_bytes().startswith(b"*.pem\r\n.env\n"))
        self.assertEqual(1, self.ignored().count(".env"))
        self.assertIn(".nuxt/", self.ignored())
        self.assertEqual({IGNORE, CANON}, self.committed())
        self.assertEqual("A  README.md\n?? LICENSE", self.status())

    def test_git_사용자_이름이나_메일이_없으면_커밋하지_않고_정한_뒤_다시_실행하면_커밋한다(self) -> None:
        for key, value in (("user.name", "tester"), ("user.email", "tester@example.com")):
            with self.subTest(key):
                app = self.base / key
                self.git(self.base, "config", "--global", "--unset", key)
                out = self.add("--web", "next", "--pr", folder=app)
                self.assertIn("git config --global user.name", out)
                self.assertIn("git config --global user.email", out)
                self.assertEqual(0, self.commits(app))
                self.assertIn("Next", self.canon(app))
                self.assertEqual("true", self.config(app, "devkit.pr"))
                self.git(self.base, "config", "--global", key, value)
                self.assertNotIn("git config --global", self.add(folder=app))
                self.assertEqual({IGNORE, CANON}, self.committed(app))

    def test_커밋이_실패하면_이유를_알리고_다시_실행하면_남은_커밋만_한다(self) -> None:
        put(self.base / "hooks/pre-commit", "#!/bin/sh\necho 커밋을 막음 >&2\nexit 1\n", 0o755)
        self.git(self.base, "config", "--global", "core.hooksPath", str(self.base / "hooks"))
        out = self.add("--web", "next", code=1)
        self.assertIn("커밋을 막음", out)
        self.assertIn("다시 실행하면", out)
        self.git(self.base, "config", "--global", "--unset", "core.hooksPath")
        text = self.canon()
        self.add()
        self.assertEqual((text, 1, ""), (self.canon(), self.commits(), self.status()))


class Code(Base):
    """코드가 있는 폴더."""

    def test_저장소에는_정본만_더하고_코드와_커밋은_그대로_둔다(self) -> None:
        repo = self.code_repo()
        before, state = everything(repo), self.status()
        head = self.git(repo, "rev-parse", "HEAD")
        out = self.add("--pr")
        changed = {line.split(":")[0] for line in differ(before, everything(repo))}
        self.assertEqual({".git/config", ".git/info/exclude", "design-canon", CANON}, changed)
        self.assertEqual(head, self.git(repo, "rev-parse", "HEAD"))
        self.assertEqual({*state.split("\n"), f"?? {CANON}"}, set(self.status().split("\n")))
        self.assertIn(CANON, out)
        self.assertEqual("true", self.config(repo, "devkit.pr"))
        self.assertNotIn("사용할 예정", self.canon())
        self.assert_canon_passes(repo)

    def test_공개_저장소이면_정본이_git_status_에_보이지_않는다(self) -> None:
        repo = self.code_repo()
        state = self.status()
        self.add("--public")
        self.assertTrue((repo / CANON).is_file())
        self.assertEqual(state, self.status())

    def test_린트_설정이_없을_때만_린트가_없다고_알린다(self) -> None:
        self.code_repo()
        self.assertIn(NO_LINT, self.add())
        put(self.app / "package.json", '{"scripts": {"test": "vitest"}}')
        put(self.app / "pyproject.toml", "[tool.pytest.ini_options]\n")
        self.assertIn(NO_LINT, self.add())
        for name, text in {"eslint.config.mjs": "", "web/.oxlintrc.json": "{}", "apps/web/package.json": '{"scripts": {"lint": "next lint"}}',
                           "api/pyproject.toml": "[tool.ruff.lint]\n", "build.gradle.kts": 'id("com.diffplug.spotless")\n'}.items():
            with self.subTest(name):
                path = put(self.app / name, text)
                self.assertNotIn(NO_LINT, self.add())
                path.unlink()

    def test_git_저장소가_아니면_시키지_않은_git_init_을_하지_않는다(self) -> None:
        put(self.app / "main.py", "print(1)\n")
        self.add("--public", "--pr")
        self.assertEqual({"main.py", "design-canon", CANON}, set(everything(self.app)))
        self.add("--git-init", "--pr")
        self.assertEqual((0, "true"), (self.commits(), self.config(self.app, "devkit.pr")))
        self.assertEqual({"?? main.py", f"?? {CANON}"}, set(self.status().split("\n")))

    def test_이미_git_에_든_handoff_는_그대로_두고_새_파일이_보이지_않는다고_알린다(self) -> None:
        repo = self.code_repo()
        self.assertNotIn(".handoff 폴더의 파일이 이미 git에", self.add())
        put(repo / ".handoff/옛것.md", "x\n")
        self.git(repo, "add", "-f", ".handoff")
        self.assertIn(".handoff 폴더의 파일이 이미 git에", self.add())
        self.assertIn("A  .handoff/옛것.md", self.status())

    def test_하위_폴더의_handoff_가_git_에_들어_있어도_알린다(self) -> None:
        repo = self.code_repo()
        put(repo / "web/.handoff/옛것.md", "x\n")
        self.git(repo, "add", "web")
        self.assertIn(".handoff 폴더의 파일이 이미 git에", self.add())

    def test_env_가_가려지지_않는_코드_저장소에서만_알린다(self) -> None:
        told = ".env 파일이 git에서 가려지지 않습니다"
        repo = self.code_repo()
        before = (repo / IGNORE).read_bytes()
        self.assertIn(told, self.add())
        self.assertEqual(before, (repo / IGNORE).read_bytes())
        put(repo / IGNORE, "*.tmp\n.env\n")
        self.assertNotIn(told, self.add())
        put(repo / ".env", "KEY=1\n")
        self.git(repo, "add", "-f", ".env")   # 무시하는 줄이 있어도 이미 git 에 들었으면 가려지지 않는다
        self.assertIn(told, self.add())

        plain = put(self.base / "plain/main.py", "print(1)\n").parent
        self.assertNotIn(told, self.add(folder=plain))
        self.assertIn(told, self.add("--git-init", folder=plain))
        self.assertNotIn(told, self.add(folder=self.base / "new"))

    def test_이미_커밋한_정본은_공개라고_답해도_가리지_않고_알린다(self) -> None:
        repo = self.code_repo()
        put(repo / CANON, "# 내 정본\n")
        self.git(repo, "add", CANON)
        self.git(repo, "commit", "-q", "-m", "정본", "--", CANON)
        out = self.add("--public")
        self.assertIn("이미 git에 들어 있어", out)
        put(repo / "design-canon/areas/ui.md", "화면\n")
        self.assertIn("?? design-canon/areas/ui.md", self.status())


class Shown(Base):
    """저장소의 .gitignore 가 다시 포함시켜, 가리는 줄을 적어도 가려지지 않는 저장소."""

    HIDDEN = "정본은 이 PC에만 있습니다"
    NOT_HIDDEN = "git에서 가려지지 않습니다. 이 저장소의 .gitignore가 다시 포함시키기 때문입니다"

    def test_가려지지_않으면_가렸다고_하지_않고_알려_준_줄을_더하면_가려진다(self) -> None:
        both, handoff, canon = [".handoff/", "/design-canon/"], [".handoff/"], ["/design-canon/"]
        cases = {"모두 무시하고 필요한 것만 엶": ("*\n!*/\n!*.md\n!*.py\n!.gitignore\n", both), "마크다운은 열지 않음": ("*\n!*/\n!*.py\n!.gitignore\n", both),
                 "점으로 시작하는 것을 엶": ("/*\n!/src/\n!/*.md\n!/.*\n", handoff), "정본만 엶": ("!design-canon/\n", canon)}
        for number, (name, (rules, lines)) in enumerate(cases.items()):
            with self.subTest(name):
                repo = self.base / f"repo{number}"
                put(repo / "app.py", "print(1)\n")
                put(repo / IGNORE, rules)
                self.git(self.base, "init", "-q", str(repo))
                out = self.add("--public", folder=repo)
                self.assertIn(self.NOT_HIDDEN, out)
                self.assertEqual(self.HIDDEN in out, lines == handoff)
                self.assertEqual(lines, [s.strip() for s in out.split(self.NOT_HIDDEN)[1].splitlines()[1:] if s.strip() in both])
                self.assertEqual((rules, False), ((repo / IGNORE).read_text(), (repo / ".handoff").exists()))

                put(repo / IGNORE, rules + "".join(f"{line}\n" for line in lines))
                out = self.add(folder=repo)
                self.assertNotIn(self.NOT_HIDDEN, out)
                self.assertIn(self.HIDDEN, out)
                for path in (".handoff/작업목록.md", ".handoff/자료/a.py", "design-canon/areas/a.py"):
                    put(repo / path, "x\n")
                self.git(repo, "add", "-A")
                self.assertEqual({IGNORE, "app.py"} & set(self.git(repo, "ls-files").split("\n")), set(self.git(repo, "ls-files").split("\n")))

    def test_공개하지_않는_저장소에서는_정본이_보인다고_알리지_않는다(self) -> None:
        repo = self.code_repo()
        put(repo / IGNORE, "!design-canon/\n")
        self.assertNotIn(self.NOT_HIDDEN, self.add())

    def test_바깥_저장소가_다시_포함시켜도_알리고_이_폴더의_파일로_가릴_수_있다(self) -> None:
        repo = self.code_repo()
        put(repo / IGNORE, "*\n!*/\n!*.md\n!*.py\n!.gitignore\n")
        inner = repo / "inner"
        out = self.add("--public", folder=inner)
        self.assertIn(self.NOT_HIDDEN, out)
        with (inner / IGNORE).open("a") as f:
            f.write(".handoff/\n/design-canon/\n")
        self.assertNotIn(self.NOT_HIDDEN, self.add(folder=inner))
        put(inner / ".handoff/a.md", "x\n")
        self.assertEqual([], [s for s in self.status(repo).split("\n") if ".handoff" in s or "design-canon" in s])

    def advice(self, out: str, names: str) -> tuple[str, str] | None:
        """names 폴더가 가려지지 않는다는 알림의 (이유, 더하라고 알려 준 줄). 알림이 없으면 None."""
        found = re.search(rf"- {re.escape(names)} 폴더가 git에서 가려지지 않습니다\. (.*) 때문입니다\.\n.*맨 끝에 아래 줄을 더하세요\.\n +(\S+)\n", out)
        return (found[1], found[2]) if found else None

    def test_handoff_가_링크이면_링크라서라고_알리고_알려_준_줄을_더하면_가려진다(self) -> None:
        for name, rules in (("평범한 저장소", "*.tmp\n"), ("점으로 시작하는 것을 엶", "/*\n!/*.py\n!/.*\n")):
            with self.subTest(name):
                repo = self.code_repo(self.base / name)
                put(repo / IGNORE, rules)
                (repo / ".handoff").symlink_to(put(self.base / "기록/a.md", "x\n").parent)
                why, line = self.advice(self.add(folder=repo), ".handoff")
                self.assertIn("링크", why)
                self.assertNotIn(IGNORE, why)
                put(repo / IGNORE, f"{rules}{line}\n")
                self.assertIsNone(self.advice(self.add(folder=repo), ".handoff"))
                self.assertNotIn(".handoff", self.status(repo))

    def test_하위_폴더의_handoff_가_가려지지_않으면_다시_포함시키는_파일과_더할_줄을_알린다(self) -> None:
        cases = {"일부 폴더만 엶": ({IGNORE: "/*\n!/packages/\n!/packages/**\n"}, {IGNORE: "packages/a/.handoff, packages/한글 이름/.handoff"}),
                 "하위 폴더의 파일": ({"packages/한글 이름/.gitignore": "!.handoff/\n"}, {"packages/한글 이름/.gitignore": "packages/한글 이름/.handoff"})}
        for name, (rules, told) in cases.items():
            for inner in ("", "packages/new"):   # 저장소 안의 빈 폴더를 준비해도 저장소 전체를 본다
                with self.subTest(name, inner=inner):
                    repo = self.code_repo(self.base / f"{name} {len(inner)}")
                    for path, text in rules.items():
                        put(repo / path, text)
                    for folder in ("packages/a", "packages/한글 이름"):
                        put(repo / folder / ".handoff/자료/a.md", "x\n")
                    out = self.add(folder=repo / inner)
                    for path, names in told.items():
                        why, line = self.advice(out, names)
                        self.assertIn(f"이 저장소의 {path}가", why)
                        put(repo / path, f"{rules[path]}{line}\n")
                    self.assertNotIn(".handoff 폴더가 git에서 가려지지 않습니다", self.add(folder=repo / inner))
                    self.assertNotIn(".handoff", self.status(repo))


class Inside(Base):
    """다른 git 저장소 안의 폴더."""

    def test_빈_폴더에는_저장소를_만들지_않고_바깥_저장소에_커밋하지_않는다(self) -> None:
        repo = self.code_repo()
        for name in ("새 폴더 [a]", "있던 폴더"):
            with self.subTest(name):
                inner = repo / name
                if name == "있던 폴더":
                    inner.mkdir()
                before = self.commits(repo)
                self.add("--web", "vue", "--server", "fastapi", folder=inner)
                self.assertFalse((inner / ".git").exists())
                self.assertEqual(before, self.commits(repo))
                self.assertIn("Vue", self.canon(inner))
                self.assertIn(f"{name}/{CANON}", self.status(repo))   # 바깥 저장소를 받는 동료에게 파일로 간다
                put(inner / ".handoff/메모.md", "x\n")
                self.assertNotIn(".handoff", self.status(repo))

    def test_공개로_정해_둔_저장소_안에서는_묻지_않아도_정본을_가린다(self) -> None:
        repo = self.code_repo()
        self.add("--public")
        self.add("--web", "vue", folder=repo / "inner")
        self.assertTrue((repo / "inner" / CANON).is_file())
        self.assertNotIn("design-canon", self.status(repo))

    def test_PR_답이_바깥_저장소_전체에_적용된다고_진행하기_전에_알린다(self) -> None:
        repo = self.code_repo(self.base / "outer")
        self.app = repo / "inner"
        out = self.talk("1", "1", "", "", "2")
        self.assertIn(f"바깥 저장소({repo}) 전체", out)
        self.assertIsNone(self.config(repo, "devkit.pr"))

    def test_코드가_있는_하위_폴더는_바꾸지_않고_맨_위_폴더를_알린다(self) -> None:
        repo = self.code_repo()
        put(repo / "src/a.py", "x = 1\n")
        out = self.assert_unchanged(repo, lambda: self.add("--pr", folder=repo / "src"))
        self.assertIn(f"{INSTALL} add ", out)


class LeftAlone(Base):
    """아무것도 바꾸지 않는 폴더."""

    def test_검사를_꺼_둔_저장소의_폴더는_그대로_둔다(self) -> None:
        for off, said in ((("off",), "검사를 꺼 둔 폴더입니다"), (("off", "--all"), "검사를 모두 꺼 둔 저장소의 폴더입니다")):
            for has_code in (True, False):
                with self.subTest(off, has_code=has_code):
                    repo = self.base / f"{' '.join(off)} {has_code}"
                    self.git(self.base, "init", "-q", str(repo))
                    if has_code:
                        put(repo / "main.py", "print(1)\n")
                    self.assertEqual(0, self.run_in(repo, sys.executable, "-B", str(DEVKIT), *off).returncode)
                    for folder in (repo, repo / "새 폴더"):
                        out = self.assert_unchanged(repo, lambda: self.add("--web", "next", "--public", "--pr", "--git-init", folder=folder))
                        self.assertIn(said, out)
                        self.assertIn(f"{INSTALL} on {shlex.quote(str(repo))}\n", out)

    def test_git_이_읽지_못하는_저장소에서는_멈춘다(self) -> None:
        put(self.app / ".git", "gitdir: /없는/곳\n")
        out = self.assert_unchanged(self.app, lambda: self.add(code=1))
        self.assertIn("아무것도 바꾸지 않았습니다", out)

    def test_폴더가_아니면_멈춘다(self) -> None:
        put(self.app, "파일\n")
        self.assertIn("폴더가 아닙니다", self.add(code=1))


class Again(Base):
    def test_다시_실행하면_바뀌는_것이_없다(self) -> None:
        def plain() -> None:
            put(self.app / "main.py", "print(1)\n")
        cases = {
            "빈 폴더": (lambda: None, ("--web", "next", "--server", "fastapi", "--pr")),
            "빈 폴더, 공개": (lambda: None, ("--web", "next", "--public", "--no-pr")),
            "빈 폴더, 옵션 없음": (lambda: None, ()),
            "코드 저장소": (self.code_repo, ("--pr",)),
            "코드 저장소, 공개": (self.code_repo, ("--public",)),
            "git 이 아닌 폴더": (plain, ()),
            "git 이 아닌 폴더, git init": (plain, ("--git-init", "--pr")),
            "저장소 안의 빈 폴더": (lambda: self.code_repo(self.app.parent), ("--web", "react", "--public")),
        }
        for n, (name, (prepare, options)) in enumerate(cases.items()):
            with self.subTest(name):
                top = self.base / str(n)
                self.app = top / "app"
                prepare()
                self.add(*options)
                for again in (options, ()):
                    self.assertIn("바꿀 것이 없습니다", self.assert_unchanged(top, lambda: self.add(*again)))

    def test_고친_정본을_덮어쓰거나_커밋하지_않는다(self) -> None:
        self.add("--web", "next")
        put(self.app / CANON, self.canon() + "\n내가 고친 글\n")
        out = self.assert_unchanged(self.app, lambda: self.add("--web", "vue"))
        self.assertIn("결정 사항", out)

    def test_새_handoff_파일이_git_status_에_보이지_않는다(self) -> None:
        self.add()
        repo = self.code_repo(self.base / "code")
        self.add(folder=repo)
        for folder in (self.app, repo):
            before = self.status(folder)
            for place in (".handoff", "web/.handoff", "apps/api/.handoff"):
                put(folder / place / "작업목록.md", "x\n")
            self.assertEqual(before, self.status(folder))

    def test_맨_위_폴더만_가리던_예전_줄은_어느_깊이든_가리는_줄로_바뀐다(self) -> None:
        for number, mine in enumerate(("/.handoff/\n", "# 내 줄\n*.log\n/.handoff/\n!keep.log", "/.handoff/\r\n.handoff/\n")):
            with self.subTest(mine):
                repo = self.code_repo(self.base / f"old{number}")
                put(repo / ".git/info/exclude", mine)
                self.add(folder=repo)
                lines = (repo / ".git/info/exclude").read_text().splitlines()
                self.assertEqual([".handoff/"], [s for s in lines if "handoff" in s])
                self.assertEqual([s for s in mine.splitlines() if "handoff" not in s], [s for s in lines if "handoff" not in s])
                put(repo / "web/.handoff/a.md", "x\n")
                self.assertNotIn(".handoff", self.status(repo))
                self.assertIn("바꿀 것이 없습니다", self.assert_unchanged(repo, lambda: self.add(folder=repo)))


class Dialog(Base):
    """터미널에서 물어보는 경우."""

    def test_설계의_차례대로_묻고_고른_답을_보인_뒤_진행한다(self) -> None:
        out = self.talk("2", "2", "", "", "")
        asked = ["화면에 사용할 예정:  1. React   2. Next   3. Vue   4. Nuxt   5. 없음   6. 기타(직접 입력)",
                 "서버에 사용할 예정:  1. Spring Boot   2. FastAPI   3. 없음   4. 기타(직접 입력)",
                 "이 저장소를 공개하거나 공개할 예정인가요?", "개발이 끝나면 Claude가 작업 가지를 올리고 PR까지 열까요?",
                 "화면에 사용할 예정: Next", "서버에 사용할 예정: FastAPI", "공개 저장소: 아니오", "PR까지 열기: 예", "진행할까요?", "정본에 적힌 대로"]
        places = [out.find(text) for text in asked]
        self.assertNotIn(-1, places)
        self.assertEqual(sorted(places), places)
        self.assertEqual({IGNORE, CANON}, self.committed())
        self.assertEqual("true", self.config(self.app, "devkit.pr"))
        self.assertIn("Next", self.canon())

    def test_기타를_고르면_이름을_입력받고_잘못_입력하면_다시_묻는다(self) -> None:
        self.talk("9", "", "6", "a|b", "Svelte", "없음", "예", "2", "y")
        self.assertIn("화면에 사용할 예정: Svelte", self.canon())
        self.assertIn("서버에 사용할 예정: 없음", self.canon())
        self.assertEqual({IGNORE}, self.committed())
        self.assertEqual("false", self.config(self.app, "devkit.pr"))

    def test_진행하지_않겠다고_하거나_도중에_멈추면_아무것도_만들지_않는다(self) -> None:
        for answers, code in ((("1", "1", "", "", "2"), 0), (("1", CTRL_C), 1), (("1", "1", CTRL_D), 1)):
            with self.subTest(answers):
                self.assertIn("아무것도 바꾸지 않았습니다", self.talk(*answers, code=code))
                self.assertFalse(self.app.exists())

    def test_옵션으로_답한_것은_묻지_않는다(self) -> None:
        self.talk(options=("--web", "next", "--server", "none", "--no-public", "--pr", "--yes"))
        self.assertEqual({IGNORE, CANON}, self.committed())

    def test_코드가_있으면_사용할_예정은_묻지_않고_이미_정한_것은_다시_묻지_않는다(self) -> None:
        self.code_repo()
        self.assertNotIn("사용할 예정", self.talk("1", "", ""))
        self.assertEqual("true", self.config(self.app, "devkit.pr"))
        self.talk()

    def test_git_저장소가_아니면_git_init_을_할지_먼저_묻는다(self) -> None:
        put(self.app / "main.py", "print(1)\n")
        self.assertNotIn("공개할 예정", self.talk("", ""))
        self.assertFalse((self.app / ".git").exists())
        self.talk("1", "", "", "")
        self.assertEqual(0, self.commits())


class Installed(Base):
    def test_공통_설정이_없을_때만_설치_명령을_알리고_준비는_그대로_한다(self) -> None:
        self.assertIn(INSTALL, self.add("--web", "next"))
        self.assertEqual({IGNORE, CANON}, self.committed())
        put(self.home / ".claude/helpers/devkit.py", "")
        self.assertNotIn(INSTALL, self.add("--web", "next", folder=self.base / "둘째"))

    def test_설정_폴더를_따로_정했으면_그_폴더에서_찾는다(self) -> None:
        told = "공통 설정이 설치되어 있지 않습니다"
        for name, where in (("절대 경로", str(self.base / "cfg")), ("상대 경로", "cfg2"), ("홈 폴더부터", "~/cfg3")):
            with self.subTest(name):
                self.env["CLAUDE_CONFIG_DIR"] = where
                put(self.home / ".claude/helpers/devkit.py", "")
                self.assertIn(told, self.add(folder=self.base / name))
                put((self.base / where if name != "홈 폴더부터" else self.home / "cfg3") / "helpers/devkit.py", "")
                self.assertNotIn(told, self.add(folder=self.base / name))


if __name__ == "__main__":
    unittest.main(verbosity=2)
