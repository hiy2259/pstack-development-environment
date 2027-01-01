#!/usr/bin/env python3
"""devkit.py 를 임시 홈과 임시 저장소에서 실제 git 으로 시험한다. 인터넷을 쓰지 않는다.

사용법: python3 -B tests/test_devkit.py [unittest 인자]
실제 ~/.gitconfig 와 ~/.claude 는 읽지도 쓰지도 않는다. 검사 명령이 실행된 횟수는 검사 명령이 파일에 더한 줄로 센다.
"""
from __future__ import annotations

import json
import os
import re
import shlex
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

sys.dont_write_bytecode = True
HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from common import clean_env, put  # noqa: E402

SOURCE = HERE.parent / "payload/claude/helpers/devkit.py"
Done = subprocess.CompletedProcess

CANON_INDEX = """# 설계
<!-- 목차 -->
| 절 | 영역 | 문서 | 함께 볼 영역 |
|---|---|---|---|
| 1 | 화면 | `areas/ui.md` | |
<!-- /목차 -->
"""


def git_version() -> tuple[int, ...]:
    return tuple(map(int, re.findall(r"\d+", subprocess.run(["git", "--version"], capture_output=True, text=True).stdout)[:2]))


class Base(unittest.TestCase):
    def setUp(self) -> None:
        temp = tempfile.TemporaryDirectory(prefix="devkit-test.")
        self.addCleanup(temp.cleanup)
        # 경로에 빈칸, 따옴표, 한글이 있어도 되는지를 모든 시험에서 함께 본다.
        self.base = Path(os.path.realpath(temp.name)) / "it's 작업"
        self.home = self.base / "home"
        self.tool = self.home / ".claude/helpers/devkit.py"
        self.tool.parent.mkdir(parents=True)
        shutil.copy(SOURCE, self.tool)
        self.env = {**clean_env(self.home), "GIT_CONFIG_NOSYSTEM": "1", "GIT_TERMINAL_PROMPT": "0"}
        self.runs = self.base / "runs"
        self.check_command = f"echo x >> {shlex.quote(str(self.runs))}; ! grep -q BUG app.txt"
        for key, value in {"user.name": "tester", "user.email": "tester@example.com", "init.defaultBranch": "main"}.items():
            self.git(self.base, "config", "--global", key, value)

    def run_in(self, cwd: Path, *command: str, env: dict[str, str] | None = None) -> Done[str]:
        return subprocess.run(command, cwd=cwd, env=env or self.env, stdin=subprocess.DEVNULL, capture_output=True, text=True)

    def git(self, cwd: Path, *args: str) -> str:
        done = self.run_in(cwd, "git", *args)
        self.assertEqual(done.returncode, 0, f"git {args}: {done.stdout}{done.stderr}")
        return done.stdout.strip()

    def devkit(self, repo: Path, *args: str, env: dict[str, str] | None = None) -> Done[str]:
        return self.run_in(repo, sys.executable, str(self.tool), *args, env=env)

    def commit(self, repo: Path, text: str = "ok\n", name: str = "app.txt") -> str:
        """파일 하나를 고쳐 커밋한다. 내용이 같아도 커밋이 생긴다."""
        put(repo / name, text)
        self.git(repo, "add", name)
        self.git(repo, "commit", "-q", "--allow-empty", "-m", "바꿈")
        return self.git(repo, "rev-parse", "HEAD")

    def make_repo(self, name: str = "app", registered: bool = True) -> Path:
        repo = self.base / name
        self.git(self.base, "init", "-q", str(repo))
        self.commit(repo)
        if registered:
            self.assertEqual(self.devkit(repo, "register", "--", self.check_command).returncode, 0)
        return repo

    def count(self) -> int:
        """검사 명령이 지금까지 실행된 횟수."""
        return len(self.runs.read_text().splitlines()) if self.runs.exists() else 0

    def passed(self, repo: Path) -> list[str]:
        """통과 기록의 줄. worktree 에서도 같은 파일이다."""
        path = repo / self.git(repo, "rev-parse", "--git-common-dir") / "devkit-passed"
        return path.read_text().splitlines() if path.exists() else []


@unittest.skipIf(git_version() < (2, 54), "git 2.54 부터 전역 설정에 등록한 훅을 실행한다")
class PushBase(Base):
    """훅을 임시 홈의 전역 설정에 hook-command 의 출력으로 등록하고, 실제 git push 로 본다."""

    def setUp(self) -> None:
        super().setUp()
        self.install_hook(sys.executable)

    def install_hook(self, python: str) -> None:
        text = self.run_in(self.base, python, str(self.tool), "hook-command").stdout.strip()
        self.assertTrue(text)
        self.git(self.base, "config", "--global", "hook.devkit.command", text)
        self.git(self.base, "config", "--global", "hook.devkit.event", "pre-push")

    def add_remote(self, repo: Path) -> None:
        self.git(self.base, "init", "-q", "--bare", f"{repo.name}.git")
        self.git(repo, "remote", "add", "origin", str(self.base / f"{repo.name}.git"))

    def make_repo(self, name: str = "app", registered: bool = True) -> Path:
        repo = super().make_repo(name, registered)
        self.add_remote(repo)
        return repo

    def push(self, repo: Path, *args: str, env: dict[str, str] | None = None) -> Done[str]:
        return self.run_in(repo, "git", "push", "-q", "origin", *(args or ("HEAD",)), env=env)

    def on_remote(self, repo: Path, ref: str = "refs/heads/main") -> str | None:
        """원격의 가지나 태그가 가리키는 해시. 없으면 None."""
        out = self.git(repo, "ls-remote", "origin", ref)
        return out.split()[0] if out else None

    def events(self) -> list[str]:
        path = self.home / ".claude/devkit/push-log.jsonl"
        return [json.loads(line)["event"] for line in path.read_text().splitlines()] if path.exists() else []

    def assert_pushed(self, done: Done[str], repo: Path, commit: str, ref: str = "refs/heads/main") -> None:
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual(self.on_remote(repo, ref), commit)


class CheckTest(Base):
    def test_pass_records_head_once(self) -> None:
        repo = self.make_repo()
        head = self.git(repo, "rev-parse", "HEAD")
        for _ in range(2):
            self.assertEqual(self.devkit(repo, "check").returncode, 0)
        self.assertEqual((self.count(), self.passed(repo)), (2, [head]))

    def test_failure_is_not_recorded(self) -> None:
        repo = self.make_repo()
        self.commit(repo, "BUG\n")
        done = self.devkit(repo, "check")
        self.assertEqual((done.returncode, self.passed(repo)), (1, []))
        self.assertIn(self.check_command, done.stdout)

    def test_uncommitted_change_is_not_recorded(self) -> None:
        repo = self.make_repo()
        put(repo / "app.txt", "draft\n")
        done = self.devkit(repo, "check")
        self.assertEqual((done.returncode, self.count(), self.passed(repo)), (0, 1, []))
        self.assertIn("커밋하지 않은 변경", done.stdout)

    def test_commit_made_during_check_is_not_recorded(self) -> None:
        repo = self.make_repo(registered=False)
        self.devkit(repo, "register", "--", "git commit -q --allow-empty -m 도중")
        self.assertEqual((self.devkit(repo, "check").returncode, self.passed(repo)), (0, []))

    def test_runs_at_top_with_empty_stdin(self) -> None:
        repo = self.make_repo(registered=False)
        put(repo / "sub/a.txt", "a")
        self.devkit(repo, "register", "--", 'test -f app.txt && test -z "$(cat)"')
        self.assertEqual(self.devkit(repo / "sub", "check").returncode, 0)

    def test_old_git_is_told(self) -> None:
        """버전을 물으면 정한 글을 답하고 나머지는 진짜 git 으로 넘기는 가짜 git 으로 본다.

        git 2.31 에서 생긴 rev-parse --path-format 은 더 낮은 git 처럼 그대로 되돌려 준다.
        """
        good, bad = self.make_repo("good"), self.make_repo("bad")
        self.commit(bad, "BUG\n")
        env = {**self.env, "PATH": f"{self.base / 'fake'}{os.pathsep}{self.env['PATH']}"}
        real = shlex.quote(shutil.which("git", path=self.env["PATH"]))
        for answer, told in (("git version 2.43.0", 1), ("git version 2.53.9", 1), ("git version 1.99.0", 1), ("git version 2.54.0", 0),
                             ("git version 3.0.1", 0), ("알 수 없음", 0)):
            put(self.base / "fake/git", f'''#!/bin/sh
case "$*" in
version|--version) echo "{answer}"; exit;;
"rev-parse --path-format="*) echo "$2"; shift 2; set -- rev-parse "$@";;
esac
exec {real} "$@"
''', 0o755)
            for repo, verb, code in ((good, "check", 0), (bad, "check", 1), (good, "status", 0)):
                with self.subTest(answer, repo=repo.name, verb=verb):
                    done = self.devkit(repo, verb, env=env)
                    lines = [s for s in done.stdout.splitlines() if "올릴 때의 검사가 실행되지 않습니다" in s and "2.54 이상" in s]
                    self.assertEqual((done.returncode, len(lines)), (code, told), done.stdout)

    def test_command_that_cannot_run(self) -> None:
        repo = self.make_repo(registered=False)
        put(repo / "plain.sh", "exit 0\n")
        for command in ("devkit-no-such-tool --all", "./plain.sh"):
            with self.subTest(command):
                self.devkit(repo, "register", "--", command)
                done = self.devkit(repo, "check")
                self.assertEqual((done.returncode, self.passed(repo)), (4, []))
                self.assertIn("실행하지 못했습니다", done.stdout)


class PushTest(PushBase):
    def test_checked_commit_is_not_checked_again(self) -> None:
        repo = self.make_repo()
        self.devkit(repo, "check")
        done = self.push(repo)
        self.assert_pushed(done, repo, self.git(repo, "rev-parse", "HEAD"))
        self.assertEqual((self.count(), self.events()), (1, ["reused"]))

    def test_unchecked_broken_commit_is_blocked_until_fixed(self) -> None:
        repo = self.make_repo()
        good = self.git(repo, "rev-parse", "HEAD")
        self.push(repo)
        self.commit(repo, "BUG\n")
        done = self.push(repo)
        self.assertNotEqual(done.returncode, 0)
        self.assertEqual((self.on_remote(repo), self.passed(repo)), (good, [good]))
        self.assertIn(self.check_command, done.stderr)
        self.assertRegex(done.stderr, r"(?m)^\[devkit\] 올리기 전 검사가 실패했어\. .* check 를 실행해서 .*다시 올려 줘\.$")
        fixed = self.commit(repo, "ok\n")
        self.assert_pushed(self.push(repo), repo, fixed)
        self.assertEqual((self.count(), self.events()), (3, ["passed", "failed", "passed"]))

    def test_commit_passed_by_another_command_is_checked_again(self) -> None:
        repo = self.make_repo(registered=False)
        self.commit(repo, "BUG\n")
        self.devkit(repo, "register", "--no-checks")
        self.devkit(repo, "check")
        self.devkit(repo, "register", "--", self.check_command)
        self.assertNotEqual(self.push(repo).returncode, 0)
        self.assertEqual((self.on_remote(repo), self.events()), (None, ["failed"]))

    def test_uncommitted_change_is_checked_again_at_push(self) -> None:
        repo = self.make_repo()
        put(repo / "app.txt", "draft\n")
        self.devkit(repo, "check")
        self.git(repo, "checkout", "-q", "app.txt")
        self.assert_pushed(self.push(repo), repo, self.git(repo, "rev-parse", "HEAD"))
        self.assertEqual((self.count(), self.events()), (2, ["passed"]))

    def test_uncommitted_change_stops_the_push_without_checking(self) -> None:
        """검사 명령은 작업 폴더에서 실행되므로, 커밋과 폴더가 다르면 그 결과는 올리는 커밋의 결과가 아니다."""
        cases = {"폴더에서만 고침": ("BUG\n", "ok\n", False), "고치고 git add 까지 함": ("BUG\n", "ok\n", True), "커밋은 맞고 폴더만 틀림": ("ok\n", "BUG\n", False)}
        for number, (name, (committed, in_folder, staged)) in enumerate(cases.items()):
            with self.subTest(name):
                repo = self.make_repo(f"dirty{number}")
                self.push(repo)
                before, count, logged = self.on_remote(repo), self.count(), len(self.events())
                self.commit(repo, committed)
                put(repo / "app.txt", in_folder)
                if staged:
                    self.git(repo, "add", "app.txt")
                done = self.push(repo)
                self.assertEqual((done.returncode, self.on_remote(repo), self.count()), (1, before, count), done.stderr)
                self.assertEqual(self.events()[logged:], ["uncommitted"])
                for text in ("커밋하지 않은 변경이 있어", "git stash", "다시 올리"):
                    self.assertIn(text, done.stderr)
                self.assertNotIn("검사가 실패했어", done.stderr)
                self.git(repo, "stash", "-q")
                self.assertEqual(self.push(repo).returncode == 0, committed == "ok\n")
                self.assertEqual(self.count(), count + 1)

    def test_uncommitted_change_does_not_stop_a_checked_commit_or_a_new_file(self) -> None:
        checked, new_file = self.make_repo("checked"), self.make_repo("new-file")
        self.devkit(checked, "check")
        put(checked / "app.txt", "BUG\n")
        put(new_file / "memo.txt", "아직 git add 하지 않은 새 파일\n")
        for repo in (checked, new_file):
            with self.subTest(repo.name):
                self.assert_pushed(self.push(repo), repo, self.git(repo, "rev-parse", "HEAD"))
        self.assertEqual((self.count(), self.events()), (2, ["reused", "passed"]))

    def test_change_made_by_the_check_command_stops_the_push(self) -> None:
        """검사를 통과한 것은 바뀐 폴더이고, 올라가는 것은 바뀌기 전의 커밋이다."""
        fix = "sed s/BUG/ok/ app.txt > fixed.tmp; cat fixed.tmp > app.txt; ! grep -q BUG app.txt"
        for name, command in {"파일을 고침": fix, "고치고 git add 까지 함": f"{fix} && git add app.txt", "고치고 커밋까지 함": f"{fix} && (git diff --quiet || git commit -qam 고침)"}.items():
            with self.subTest(name):
                repo = self.make_repo(name, registered=False)
                self.push(repo)
                before, logged = self.on_remote(repo), len(self.events())
                self.devkit(repo, "register", "--", command)
                self.commit(repo, "BUG\n")
                done = self.push(repo)
                self.assertEqual((done.returncode, self.on_remote(repo), self.passed(repo)), (1, before, []), done.stderr)
                self.assertEqual(self.events()[logged:], ["changed"])
                self.assertIn("검사하는 동안 파일이나 커밋이 바뀌어", done.stderr)
                self.assertRegex(done.stderr, r"(?m)^\[devkit\] 올리기 전 검사를 하는 동안 .* check 를 실행해서 .*다시 올려 줘\.$")
                self.assertNotIn("검사가 실패했어", done.stderr)
                self.git(repo, "commit", "-q", "--allow-empty", "-am", "고쳐진 것")
                self.assert_pushed(self.push(repo), repo, self.git(repo, "rev-parse", "HEAD"))
                self.assertEqual(self.git(repo, "show", "origin/main:app.txt"), "ok")
        self.assertIn("검사함 6번, 막음 3번", self.devkit(repo, "status").stdout)

    def test_same_commit_to_two_branches_is_checked_once(self) -> None:
        repo = self.make_repo()
        self.assertEqual(self.push(repo, "HEAD:refs/heads/a", "HEAD:refs/heads/b").returncode, 0)
        self.assertEqual((self.count(), self.events()), (1, ["passed"]))

    def test_repo_without_registration_runs_nothing(self) -> None:
        plain, canon, all_off = (self.make_repo(n, registered=n == "all-off") for n in ("plain", "canon", "all-off"))
        put(canon / "design-canon/README.md", "목차 없음\n")
        self.assertEqual(self.devkit(all_off, "off", "--all").returncode, 0)
        for repo in (plain, canon, all_off):
            with self.subTest(repo.name):
                done = self.push(repo)
                self.assert_pushed(done, repo, self.git(repo, "rev-parse", "HEAD"))
                self.assertEqual(done.stderr, "")
        self.assertEqual((self.count(), self.events()), (0, []))

    def test_off_and_on(self) -> None:
        repo = self.make_repo()
        for _ in range(2):
            self.assertEqual(self.devkit(repo, "off").returncode, 0)
        head = self.commit(repo, "BUG\n")
        done = self.push(repo)
        self.assert_pushed(done, repo, head)
        self.assertEqual((done.stderr, self.count(), self.events()), ("", 0, []))
        self.assertEqual((self.devkit(repo, "check").returncode, self.count()), (1, 1))
        for _ in range(2):
            self.assertEqual(self.devkit(repo, "on").returncode, 0)
        self.commit(repo, "BUG 2\n")
        self.assertNotEqual(self.push(repo).returncode, 0)

    def test_pr_setting_does_not_change_push(self) -> None:
        for value in ("on", "off"):
            with self.subTest(value):
                repo = self.make_repo(value)
                self.devkit(repo, "pr", value)
                done = self.push(repo)
                self.assert_pushed(done, repo, self.git(repo, "rev-parse", "HEAD"))
                self.assertNotIn("끝내는 방법", done.stderr)
                head = self.on_remote(repo)
                self.commit(repo, "BUG\n")
                self.assertNotEqual(self.push(repo).returncode, 0)
                self.assertEqual(self.on_remote(repo), head)

    def test_status_counts_what_happened(self) -> None:
        def seen(repo: Path) -> list[int]:
            return [int(n) for n in re.findall(r"(\d+)[번개]", self.devkit(repo, "status").stdout)]

        one, two = self.make_repo("one"), self.make_repo("two")
        self.assertEqual(seen(one), [0, 0, 0, 0])
        self.push(one)                                      # 검사하고 통과
        self.commit(one, "BUG\n")
        self.push(one)                                      # 막음
        self.commit(one, "ok\n")
        self.devkit(one, "check")
        self.push(one)                                      # 다시 검사하지 않음
        self.push(one, "HEAD~1:refs/heads/broken")          # 검사하지 못함
        self.push(two)                                      # 다른 저장소에서 검사하고 통과
        self.assertEqual(seen(one), [2, 3, 1, 1])
        self.assertEqual(seen(two), [1, 3, 1, 1])
        self.commit(two, "새 커밋\n")
        put(two / "app.txt", "커밋하지 않음\n")
        self.push(two)                                      # 커밋하지 않은 변경이 있어 검사하지 않고 막음
        self.assertEqual(seen(one), [2, 3, 2, 1])
        with (self.home / ".claude/devkit/push-log.jsonl").open("a") as f:
            f.write('{"time": "20')                         # 쓰다가 끊긴 줄
        self.assertEqual(seen(one), [2, 3, 2, 1])

    def test_status_shows_kind_command_and_switch(self) -> None:
        repo = self.make_repo(registered=False)
        self.assertIn("등록하지 않음", self.devkit(repo, "status").stdout)
        self.devkit(repo, "register", "--", "true --lint")
        self.devkit(repo, "off")
        out = self.devkit(repo, "status").stdout
        for expected in ("종류: 등록됨", "검사 명령: true --lint", "올릴 때의 검사를 껐는지: 예"):
            self.assertIn(f"[devkit] {expected}\n", out)

    def test_switch_moves_between_three_states(self) -> None:
        repo = self.make_repo()
        runs = 0
        for args, shown, checks in ((("off", "--all"), "예. 다른 검사도 모두 껐습니다", False), (("off",), "예", True),
                                    (("off", "--all"), "예. 다른 검사도 모두 껐습니다", False), (("on",), "아니오", True)):
            with self.subTest(args):
                self.assertEqual(self.devkit(repo, *args).returncode, 0)
                self.assertIn(f"[devkit] 올릴 때의 검사를 껐는지: {shown}\n", self.devkit(repo, "status").stdout)
                self.devkit(repo, "check")
                runs += checks
                self.assertEqual(self.count(), runs)

    def test_check_command_in_repo_files_is_ignored(self) -> None:
        """받은 저장소에 든 설정은 검사 명령이 되지 않는다. include 로 불러와도 같다."""
        repo = self.make_repo(registered=False)
        put(repo / ".gitconfig", f"[devkit]\n\tcheck = echo x >> '{self.base}/ran'\n")
        self.git(repo, "config", "include.path", "../.gitconfig")
        self.assertEqual(self.push(repo).stderr, "")
        self.assertFalse((self.base / "ran").exists())

    def test_commit_never_runs_anything(self) -> None:
        for registered in (True, False):
            with self.subTest(registered=registered):
                repo = self.base / f"commit-{registered}"
                self.git(self.base, "init", "-q", str(repo))
                if registered:
                    self.devkit(repo, "register", "--", self.check_command)
                self.commit(repo, "BUG\n")
                self.git(repo, "switch", "-qc", "other")
                self.commit(repo, "BUG 1\n")
                self.git(repo, "switch", "-q", "main")
                self.commit(repo, "BUG 2\n")
                self.assertNotEqual(self.run_in(repo, "git", "merge", "other").returncode, 0)
                put(repo / "app.txt", "BUG 3\n")
                self.git(repo, "add", "app.txt")
                done = self.run_in(repo, "git", "commit", "-q", "--no-edit")
                self.assertEqual((done.returncode, done.stdout + done.stderr), (0, ""))
                self.assertEqual(len(self.git(repo, "rev-parse", "HEAD^@").split()), 2)
        self.assertEqual(self.count(), 0)

    def test_worktree_shares_the_record(self) -> None:
        repo = self.make_repo()
        tree = self.base / "tree"
        self.git(repo, "worktree", "add", "-q", str(tree), "-b", "feature")
        head = self.commit(tree, "feature\n")
        self.devkit(tree, "check")
        self.assert_pushed(self.push(tree), repo, head, "refs/heads/feature")
        self.assertEqual((self.count(), self.passed(repo), self.events()), (1, [head], ["reused"]))

    def test_first_push_to_a_remote_made_later(self) -> None:
        for name, checked, text, pushed in (("a", True, "ok\n", True), ("b", False, "BUG\n", False)):
            with self.subTest(name):
                repo = Base.make_repo(self, name)
                head = self.commit(repo, text)
                if checked:
                    self.devkit(repo, "check")
                before = self.count()
                self.add_remote(repo)
                self.assertEqual(self.push(repo).returncode == 0, pushed)
                self.assertEqual(self.on_remote(repo), head if pushed else None)
                self.assertEqual(self.count() - before, 0 if checked else 1)

    def test_other_branch_is_told_and_tags_and_deletes_are_skipped(self) -> None:
        repo = self.make_repo()
        self.git(repo, "switch", "-qc", "other")
        other = self.commit(repo, "BUG\n")
        self.git(repo, "switch", "-q", "main")
        self.git(repo, "tag", "v1", "other")
        done = self.push(repo, "other")
        self.assert_pushed(done, repo, other, "refs/heads/other")
        self.assertIn("검사하지 못했습니다", done.stderr)
        for args, ref, left in ((["v1"], "refs/tags/v1", other), ([":other"], "refs/heads/other", None)):
            done = self.push(repo, *args)
            self.assertEqual((done.returncode, done.stderr, self.on_remote(repo, ref)), (0, "", left))
        self.assertEqual((self.count(), self.events()), (0, ["not-head"]))

    def test_project_hooks_still_run(self) -> None:
        for name, folder in (("plain", ".git/hooks"), ("husky", ".husky")):
            with self.subTest(folder):
                repo = self.make_repo(name)
                if folder == ".husky":
                    self.git(repo, "config", "core.hooksPath", folder)
                put(repo / folder / "pre-push", '#!/bin/sh\necho "project $(wc -l | tr -d " ")" >&2\n', 0o755)
                before = self.count()
                done = self.push(repo)
                self.assert_pushed(done, repo, self.git(repo, "rev-parse", "HEAD"))
                self.assertIn("project 1", done.stderr)
                self.assertEqual(self.count() - before, 1)

    def test_deleted_tool_blocks_nothing(self) -> None:
        repo = self.make_repo()
        shutil.rmtree(self.home / ".claude")
        head = self.commit(repo, "BUG\n")
        done = self.push(repo)
        self.assert_pushed(done, repo, head)
        self.assertEqual((done.stderr, self.count()), ("", 0))

    def test_deleted_python_falls_back_then_gives_up(self) -> None:
        python = self.base / "py/python3"
        python.parent.mkdir()
        python.symlink_to(sys.executable)
        self.install_hook(str(python))
        repo = self.make_repo()
        python.unlink()
        self.assert_pushed(self.push(repo), repo, self.git(repo, "rev-parse", "HEAD"))
        self.assertEqual(self.count(), 1)

        bare_path = self.base / "bin"
        bare_path.mkdir()
        (bare_path / "sh").symlink_to("/bin/sh")
        real_git = Path(self.git(self.base, "--exec-path")) / "git"
        head = self.commit(repo, "BUG\n")
        done = self.run_in(repo, str(real_git), "push", "-q", "origin", "HEAD", env={**self.env, "PATH": str(bare_path)})
        self.assert_pushed(done, repo, head)
        self.assertIn("파이썬을 찾지 못해", done.stderr)
        self.assertEqual(self.count(), 1)

    def test_short_path_is_told_and_not_blocked(self) -> None:
        repo = self.make_repo(registered=False)
        put(self.base / "tools/mylint", f"#!/bin/sh\n{self.check_command}\n", 0o755)
        self.devkit(repo, "register", "--", "mylint")
        long_env = {**self.env, "PATH": f"{self.base / 'tools'}{os.pathsep}{self.env['PATH']}"}
        self.assert_pushed(self.push(repo, env=long_env), repo, self.git(repo, "rev-parse", "HEAD"))
        self.assertEqual(self.count(), 1)
        head = self.commit(repo, "BUG\n")
        done = self.push(repo, env={**self.env, "PATH": "/usr/bin:/bin"})
        self.assert_pushed(done, repo, head)
        self.assertIn("실행하지 못했습니다", done.stderr)
        self.assertNotIn(head, self.passed(repo))
        self.assertEqual(self.events(), ["passed", "not-run"])

    def test_check_command_can_use_its_own_git_repo(self) -> None:
        """시험이 임시 저장소를 만드는 프로젝트. worktree 에서 올리면 git 이 GIT_DIR 을 훅에 넘긴다."""
        repo = self.make_repo(registered=False)
        put(repo / "test.sh", 'set -e; d=$(mktemp -d "$1/inner.XXXXXX"); cd "$d"; git init -q; echo 1 > a; git add a\n'
                              'git commit -qm inner; test "$(git rev-list --count HEAD)" = 1; test "$(git rev-parse --show-toplevel)" = "$PWD"\n')
        self.git(repo, "add", "test.sh")
        self.git(repo, "commit", "-qm", "시험")
        self.devkit(repo, "register", "--", f"sh ./test.sh {shlex.quote(str(self.base))}")
        tree = self.base / "tree"
        self.git(repo, "worktree", "add", "-q", str(tree), "-b", "feature")
        for folder, branch in ((repo, "main"), (tree, "feature")):
            with self.subTest(branch):
                head = self.commit(folder, f"{branch}\n")
                self.assert_pushed(self.push(folder), repo, head, f"refs/heads/{branch}")
                self.assertEqual(self.git(folder, "rev-parse", "HEAD"), head)
        self.assertEqual(self.events(), ["passed", "passed"])

    def test_push_output_for_programs_stays_clean(self) -> None:
        repo = self.make_repo(registered=False)
        self.devkit(repo, "register", "--", "echo 검사 출력")
        done = self.push(repo, "--porcelain", "HEAD")
        self.assertIn("검사 출력", done.stderr)
        self.assertNotIn("검사", done.stdout)

    def test_log_that_cannot_be_written_does_not_block(self) -> None:
        repo = self.make_repo()
        (self.home / ".claude/devkit/push-log.jsonl").mkdir(parents=True)
        self.assert_pushed(self.push(repo), repo, self.git(repo, "rev-parse", "HEAD"))

    def test_log_has_no_names_or_addresses(self) -> None:
        repo = self.make_repo()
        self.push(repo)
        text = (self.home / ".claude/devkit/push-log.jsonl").read_text()
        self.assertEqual(set(json.loads(text)), {"time", "repo", "event"})
        for private in ("app", "tester", "origin", "home", "echo"):
            self.assertNotIn(private, text)


class RegisterTest(Base):
    def test_words_keep_their_boundaries(self) -> None:
        repo = self.make_repo(registered=False)
        self.assertEqual(self.devkit(repo, "register", "--", "test", "a b", "=", "a b").returncode, 0)
        self.assertEqual(self.devkit(repo, "check").returncode, 0)

    def test_register_again_replaces(self) -> None:
        repo = self.make_repo()
        for _ in range(2):
            self.devkit(repo, "register", "--", "true")
        self.assertEqual(self.git(repo, "config", "--local", "--get-all", "devkit.check"), "true")

    def test_changed_command_forgets_passed_commits(self) -> None:
        repo = self.make_repo(registered=False)
        head = self.git(repo, "rev-parse", "HEAD")
        for args in (["--", "true"], ["--no-checks"], ["--", "true"], ["--", "true", "a b"]):
            with self.subTest(args):
                self.assertEqual(self.devkit(repo, "register", *args).returncode, 0)
                self.assertEqual(self.passed(repo), [])
                self.devkit(repo, "check")
                self.assertEqual(self.passed(repo), [head])
                self.assertEqual(self.devkit(repo, "register", *args).returncode, 0)
                self.assertEqual(self.passed(repo), [head])

    def test_first_registration_forgets_passed_commits(self) -> None:
        for name, args in (("command", ["--", "true"]), ("none", ["--no-checks"])):
            with self.subTest(name):
                repo = self.make_repo(name, registered=False)
                put(repo / ".git/devkit-passed", self.git(repo, "rev-parse", "HEAD") + "\n")
                self.assertEqual((self.devkit(repo, "register", *args).returncode, self.passed(repo)), (0, []))

    def test_record_that_cannot_be_emptied_keeps_the_old_command(self) -> None:
        repo = self.make_repo()
        (repo / ".git/devkit-passed").mkdir()
        self.assertEqual(self.devkit(repo, "register", "--", "true").returncode, 1)
        self.assertEqual(self.git(repo, "config", "--local", "devkit.check"), self.check_command)

    def test_wrong_usage_changes_nothing(self) -> None:
        repo = self.make_repo(registered=False)
        for args in (["register"], ["register", "--"], ["register", "--", " "], ["register", "--no-checks", "--", "true"]):
            with self.subTest(args):
                self.assertEqual(self.devkit(repo, *args).returncode, 2)
        self.assertNotIn("devkit", (repo / ".git/config").read_text())

    def test_outside_a_work_tree(self) -> None:
        self.git(self.base, "init", "-q", "--bare", "bare.git")
        for folder in (self.base, self.base / "bare.git"):
            self.assertEqual(self.devkit(folder, "check").returncode, 2)

    def test_all_off_refuses_or_does_nothing_until_on(self) -> None:
        repo, worktree = self.make_repo(), self.base / "worktree"
        self.git(repo, "worktree", "add", "-q", str(worktree))
        put(repo / "design-canon/README.md", "목차 없음\n")
        put(repo / ".git/devkit-passed", "기록\n")
        self.assertEqual(self.devkit(repo, "off", "--all").returncode, 0)
        for folder in (repo, worktree):
            for args, code in ((("register", "--", "true"), 1), (("pr", "on"), 1), (("check",), 0), (("canon",), 0)):
                with self.subTest(folder=folder.name, args=args):
                    done = self.devkit(folder, *args)
                    self.assertEqual(done.returncode, code)
                    self.assertIn("검사를 모두 꺼 둔 저장소", done.stdout)
        self.assertEqual(self.git(repo, "config", "--local", "devkit.check"), self.check_command)
        self.assertEqual((self.passed(repo), self.count()), (["기록"], 0))
        self.assertEqual(self.run_in(repo, "sh", "-c", done.stdout.split("다시 켜는 명령: ")[1]).returncode, 0)   # 알려 준 명령을 그대로 실행한다
        for args, code in ((("check",), 1), (("canon",), 1), (("pr", "on"), 0), (("register", "--", "true"), 0)):
            with self.subTest("켠 뒤", args=args):
                self.assertEqual(self.devkit(repo, *args).returncode, code)

    def test_files_of_another_tool_do_not_change_anything(self) -> None:
        """검사를 끄는 것은 git 설정뿐이다. 다른 도구의 설정 파일이나 커밋 전 훅이 있어도 보통 저장소로 다룬다."""
        repo = self.make_repo(registered=False)
        for name in (".other-tool.toml", ".githooks/pre-commit", ".git/hooks/pre-commit"):
            put(repo / name, "# other-tool: pre-commit\n")
        self.assertEqual(self.devkit(repo, "register", "--", self.check_command).returncode, 0)
        self.assertEqual(self.devkit(repo, "pr", "on").returncode, 0)
        self.assertEqual((self.devkit(repo, "check").returncode, self.count()), (0, 1))

    def test_unregistered_check_does_nothing(self) -> None:
        repo = self.make_repo(registered=False)
        self.assertEqual((self.devkit(repo, "check").returncode, self.passed(repo)), (0, []))


class EndingTest(Base):
    """원격과 gh 가 있고 없는 PC 를 PATH 로 만든다. gh 는 실행되면 파일을 남기는 가짜다."""

    def setUp(self) -> None:
        super().setUp()
        self.gh_ran = self.base / "gh-ran"
        put(self.base / "gh/gh", f"#!/bin/sh\ntouch {shlex.quote(str(self.gh_ran))}\n", 0o755)
        (self.base / "bin").mkdir()
        (self.base / "bin/sh").symlink_to(shutil.which("sh"))
        (self.base / "bin/grep").symlink_to(shutil.which("grep"))
        path = f"{self.base / 'bin'}{os.pathsep}{self.git(self.base, '--exec-path')}"
        self.without_gh = {**self.env, "PATH": path}
        self.with_gh = {**self.env, "PATH": f"{path}{os.pathsep}{self.base / 'gh'}"}
        self.assertIsNone(shutil.which("gh", path=path))

    def ending(self, repo: Path, verb: str, env: dict[str, str], code: int = 0) -> str | None:
        """「끝내는 방법:」 줄. 없으면 None 이고, 있으면 하나뿐이며 마지막 줄이다."""
        done = self.devkit(repo, verb, env=env)
        self.assertEqual(done.returncode, code, done.stdout + done.stderr)
        lines = done.stdout.splitlines()
        found = [line for line in lines if "끝내는 방법:" in line]
        if not found:
            return None
        self.assertEqual(found, lines[-1:])
        self.assertTrue(found[0].startswith("[devkit] 끝내는 방법: "))
        return found[0]

    def test_every_row_of_the_table(self) -> None:
        # 줄마다 (pr 명령, 원격, gh, 꼭 있을 글, 없어야 할 글). gh 의 None 은 있을 때와 없을 때가 같다는 뜻이다.
        no_push = ("작업 가지", "gh")
        rows = (
            ("on", True, True, ("작업 가지를 올리고 PR 을 엽니다", "기본 가지에는 직접 올리지 않습니다"), ("커밋까지만", "gh")),
            ("on", True, False, ("작업 가지만 올립니다", "기본 가지에는 직접 올리지 않습니다", "PR 을 여는 주소", "gh 를 설치"), ("PR 을 엽니다", "커밋까지만")),
            ("on", False, None, ("원격 저장소가 없으므로", "커밋하고 결과를 보고합니다"), no_push),
            ("off", None, None, ("커밋까지만 하고 결과를 보고합니다", "원격에 올리지 않습니다"), (*no_push, "정해 두지 않은", "pr on")),
            (None, None, None, ("정해 두지 않은", "커밋까지만 하고 결과를 보고합니다", "원격에 올리지 않습니다", "사용자가 PR 까지 열기를 원하면", "devkit.py' pr on"), no_push),
        )
        both = (True, False)
        for number, (pr, remote, gh, wanted, unwanted) in enumerate(rows, 1):
            for has_remote in both if remote is None else (remote,):
                repo = self.make_repo(f"row{number}-{has_remote}")
                if has_remote:
                    self.git(repo, "remote", "add", "origin", str(self.base / "none.git"))
                if pr:
                    self.assertEqual(self.devkit(repo, "pr", pr).returncode, 0)
                for has_gh in both if gh is None else (gh,):
                    for verb in ("check", "status"):
                        with self.subTest(row=number, remote=has_remote, gh=has_gh, verb=verb):
                            line = self.ending(repo, verb, self.with_gh if has_gh else self.without_gh) or ""
                            self.assertEqual(([t for t in wanted if t not in line], [t for t in unwanted if t in line]), ([], []), line)
        self.assertFalse(self.gh_ran.exists())

    def test_shown_command_can_be_run_as_is(self) -> None:
        repo = self.make_repo()
        line = self.ending(repo, "status", self.without_gh)
        self.assertEqual(self.run_in(repo, "sh", "-c", line.split("실행합니다: ")[1]).returncode, 0)
        self.assertEqual(self.git(repo, "config", "--local", "devkit.pr"), "true")

    def test_check_that_does_not_pass_says_nothing(self) -> None:
        failed, canon, not_run = (self.make_repo(n, registered=n == "failed") for n in ("failed", "canon", "not-run"))
        self.commit(failed, "BUG\n")
        put(canon / "design-canon/README.md", CANON_INDEX)
        put(canon / "design-canon/areas/ui.md", "화면\n")
        self.devkit(not_run, "register", "--", "devkit-no-such-tool")
        for repo, code in ((failed, 1), (canon, 3), (not_run, 4)):
            with self.subTest(repo.name):
                self.assertEqual(self.devkit(repo, "pr", "on").returncode, 0)
                self.assertIsNone(self.ending(repo, "check", self.with_gh, code))
                self.assertIsNotNone(self.ending(repo, "status", self.with_gh))

    def test_ending_comes_after_the_old_git_notice(self) -> None:
        repo = self.make_repo()
        real = shlex.quote(str(Path(self.git(self.base, "--exec-path")) / "git"))
        put(self.base / "bin/git", f'#!/bin/sh\n[ "$1" = version ] && echo "git version 2.43.0" && exit\nexec {real} "$@"\n', 0o755)
        self.assertIn("올릴 때의 검사가 실행되지 않습니다", self.devkit(repo, "check", env=self.without_gh).stdout)
        self.assertIsNotNone(self.ending(repo, "check", self.without_gh))

    def test_pr_works_before_registration_and_does_not_register(self) -> None:
        repo = self.make_repo(registered=False)
        for value, stored in (("on", "true"), ("on", "true"), ("off", "false")):
            done = self.devkit(repo, "pr", value)
            self.assertEqual((done.returncode, len(done.stdout.splitlines())), (0, 1))
            self.assertEqual(self.git(repo, "config", "--local", "--get-all", "devkit.pr"), stored)
        self.assertIn("등록하지 않음", self.devkit(repo, "status").stdout)
        self.assertIn("커밋까지만", self.ending(repo, "check", self.with_gh))
        for args in ((), ("yes",)):
            self.assertEqual(self.devkit(repo, "pr", *args).returncode, 2)

    def test_all_off_refuses_pr_and_is_told_no_ending(self) -> None:
        repo = self.make_repo()
        self.devkit(repo, "pr", "off")
        self.devkit(repo, "off", "--all")
        self.assertEqual(self.devkit(repo, "pr", "on").returncode, 1)
        self.assertEqual(self.git(repo, "config", "--local", "devkit.pr"), "false")
        self.assertIsNone(self.ending(repo, "check", self.with_gh))
        self.assertIsNone(self.ending(repo, "status", self.with_gh))

    def test_setting_outside_the_repo_is_ignored(self) -> None:
        repo = self.make_repo()
        self.git(self.base, "config", "--global", "devkit.pr", "true")
        self.assertIn("정해 두지 않은", self.ending(repo, "check", self.with_gh))


class CanonTest(Base):
    def make_canon(self, repo: Path, index: str = CANON_INDEX, area: str = "화면\n") -> None:
        put(repo / "design-canon/README.md", index)
        put(repo / "design-canon/areas/ui.md", area)
        self.git(repo, "add", "design-canon")
        self.git(repo, "commit", "-q", "-m", "정본")

    def test_canon_without_command_asks_to_register(self) -> None:
        repo = self.make_repo(registered=False)
        self.make_canon(repo)
        done = self.devkit(repo, "check")
        self.assertEqual((done.returncode, self.passed(repo)), (3, []))
        self.assertIn("등록하세요", done.stdout)
        self.assertIn("--no-checks", done.stdout)

    def test_no_checks_runs_canon_only_and_records(self) -> None:
        repo = self.make_repo(registered=False)
        self.make_canon(repo)
        self.assertEqual(self.devkit(repo, "register", "--no-checks").returncode, 0)
        self.assertEqual(self.devkit(repo, "check").returncode, 0)
        self.assertEqual(self.passed(repo), [self.git(repo, "rev-parse", "HEAD")])
        put(repo / "design-canon/areas/extra.md", "목차에 없음\n")
        self.assertEqual(self.devkit(repo, "check").returncode, 1)

    def test_broken_canon_fails_and_is_not_recorded(self) -> None:
        long_see = CANON_INDEX.replace("| |\n<!--", "| 2, 3, 4, 5, 6 |\n" + "".join(
            f"| {n} | 영역 | `areas/{n}.md` | |\n" for n in range(2, 7)) + "<!--")
        cases = {
            "영역 문서가 상한을 넘음": (CANON_INDEX, "가" * 6_001, "6,001자"),
            "본문이 상한을 넘음": (CANON_INDEX + "가" * 20_000, "화면\n", "20,000자"),
            "함께 읽는 합이 상한을 넘음": (long_see + "가" * 5_000, "가" * 6_000, "함께 읽는 합"),
            "목차의 파일이 없음": (CANON_INDEX.replace("ui.md", "api.md"), "화면\n", "areas/ui.md"),
            "목차 표지가 없음": ("# 설계\n", "화면\n", "목차"),
        }
        for i, (name, (index, area, expected)) in enumerate(cases.items()):
            with self.subTest(name):
                repo = self.make_repo(f"canon{i}")
                if index.startswith(long_see):
                    for n in range(2, 7):
                        put(repo / f"design-canon/areas/{n}.md", "가" * 6_000)
                self.make_canon(repo, index, area)
                done = self.devkit(repo, "check")
                self.assertEqual((done.returncode, self.passed(repo)), (1, []), done.stdout)
                self.assertIn(expected, done.stdout)
                self.assertEqual(self.devkit(repo, "canon").returncode, 1)

    def test_canon_at_the_limits_passes(self) -> None:
        repo = self.make_repo()
        self.make_canon(repo, CANON_INDEX + "가" * (20_000 - len(CANON_INDEX)), "가" * 6_000)
        self.assertEqual(self.devkit(repo, "check").returncode, 0)
        self.assertEqual(self.devkit(repo, "canon").returncode, 0)


if __name__ == "__main__":
    unittest.main()
