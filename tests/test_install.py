#!/usr/bin/env python3
"""설치기의 갈래를 가짜 claude 와 로컬 git 저장소로 본다. 인터넷도 모델도 쓰지 않는다.

사용법: python3 -B tests/test_install.py [unittest 인자]
이 저장소를 임시 폴더에 복사해 가짜 홈에만 설치한다. 실제 ~/.claude 는 읽지도 쓰지도 않는다. DEVKIT_PACKAGE 를 주면 그 폴더의 저장소를 대신 쓴다.
"""
from __future__ import annotations

import importlib.util
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

sys.dont_write_bytecode = True
HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from common import CONTEXT7, FLUENT, MY_GIT, MY_HOOK, MY_SETTINGS, OFFICIAL, PSTACK, clean_env, differ, older_package, put, run, snapshot, used_home  # noqa: E402

PACKAGE = Path(os.environ.get("DEVKIT_PACKAGE") or HERE.parent)
TAKE = ("--replace", "rules/git-commit.md", "--replace", "skills/handoff")
OLD_REF = "1" * 40
HEAD = "3" * 12   # 가짜 claude 가 공식 마켓플레이스에서 까는 버전


def git(repo: Path, *args: str) -> str:
    return subprocess.run(["git", "-C", str(repo), "-c", "user.name=t", "-c", "user.email=t@example.com", *args],
                          check=True, capture_output=True, text=True).stdout.strip()


def make_repo(path: Path, files: dict[str, str]) -> str:
    for rel, text in files.items():
        put(path / rel, text)
    git(path, "init", "-q", "-b", "main")
    git(path, "add", "-A")
    git(path, "commit", "-qm", "첫 커밋")
    return git(path, "rev-parse", "HEAD")


def load_module(name: str, path: Path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


class Base(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.shared = tempfile.TemporaryDirectory(prefix="devkit-install-test.")
        base = Path(os.path.realpath(cls.shared.name))
        cls.package = base / "package"
        shutil.copytree(PACKAGE, cls.package, ignore=shutil.ignore_patterns(".git", "__pycache__"))
        cls.bin = base / "bin"
        cls.bin.mkdir()
        put(cls.bin / "claude", f'#!/bin/sh\nexec "{sys.executable}" -B "{HERE / "fake_claude.py"}" "$@"\n', 0o755)
        put(cls.bin / "gh", "#!/bin/sh\necho gh version 2.96.0\n", 0o755)
        cls.installer = load_module("devkit_install", cls.package / "install.py")

    @classmethod
    def tearDownClass(cls) -> None:
        cls.shared.cleanup()

    def setUp(self) -> None:
        folder = tempfile.TemporaryDirectory(prefix="devkit-home.")
        self.addCleanup(folder.cleanup)
        self.work = Path(os.path.realpath(folder.name))
        self.home = self.work / "home"
        self.home.mkdir()
        self.env = clean_env(self.home, self.bin)
        self.root = self.home / ".claude"

    def go(self, *args: str, code: int = 0, package: Path | None = None, **env: str) -> str:
        done = run(package or self.package, {**self.env, **env}, *args)
        out = done.stdout + done.stderr
        self.assertEqual(done.returncode, code, out)
        self.assertNotIn("Traceback", out)
        return out

    def settings(self) -> dict:
        return json.loads((self.root / "settings.json").read_bytes())

    def plugins(self) -> dict[str, str]:
        path = self.root / "plugins/installed_plugins.json"
        return {k: v[0]["version"] for k, v in json.loads(path.read_bytes())["plugins"].items()} if path.exists() else {}

    def known(self) -> list[str]:
        """등록된 마켓플레이스의 이름."""
        path = self.root / "plugins/known_marketplaces.json"
        return list(json.loads(path.read_bytes())) if path.exists() else []

    def add(self, *args: str, **env: str) -> None:
        """사용자가 claude plugin 명령을 직접 실행한 모습."""
        subprocess.run([str(self.bin / "claude"), "plugin", *args], env={**self.env, **env}, check=True)

    def same(self, a: dict[str, str], b: dict[str, str]) -> None:
        self.assertEqual([], differ(a, b))

    def refuses(self, *words: str, args: tuple[str, ...] = ("install",), code: int = 1, **env: str) -> str:
        """멈추고, 까닭을 말하고, 홈 폴더를 하나도 바꾸지 않는다."""
        before = snapshot(self.home, own=True)
        out = self.go(*args, code=code, **env)
        self.same(before, snapshot(self.home, own=True))
        for word in words:
            self.assertIn(word, out)
        return out


class Flow(Base):
    def test_빈_홈에_설치하고_다시_설치하고_되돌린다(self) -> None:
        first = snapshot(self.home, own=True)
        self.refuses("새로 놓음: rules/interview.md", args=("plan",), code=0)
        self.go("install")
        self.assertEqual(self.plugins(), {PSTACK: "0.15.51", FLUENT: "1.0.0", CONTEXT7: HEAD})
        self.assertIn("실패 0", self.go("verify"))
        before = snapshot(self.home, own=True)
        self.assertIn("바꾼 것이 없습니다", self.go("install"))
        self.assertIn("이 설치기가 설치하는 것과 같습니다", self.go("status"))
        self.same(before, snapshot(self.home, own=True))
        self.go("remove")
        self.same(first, snapshot(self.home))
        self.assertEqual(self.plugins(), {})
        self.assertIn("설치한 기록이 없습니다", self.go("remove"))

    def test_쓰던_홈의_설정을_남기고_되돌리면_글자까지_같다(self) -> None:
        used_home(self.home, self.package)
        first = snapshot(self.home)
        self.refuses("rules/git-commit.md", "skills/handoff", "--replace", "--keep", code=2)
        self.go("install", *TAKE)
        ours = {".claude/settings.json", ".gitconfig", ".claude/skills/handoff", ".claude/rules/git-commit.md"}   # 설정 둘과 새 파일로 바꾸기로 고른 둘
        after = snapshot(self.home)
        self.same({k: v for k, v in first.items() if k not in ours}, {k: after.get(k, "없음") for k in first if k not in ours})
        now = self.settings()
        self.assertEqual((now["model"], now["language"], now["includeGitInstructions"]), ("sonnet", "한국어", True))
        self.assertEqual(now["permissions"]["allow"][:2], MY_SETTINGS["permissions"]["allow"])
        self.assertEqual(now["permissions"]["deny"].count("Bash(sudo:*)"), 1)
        self.assertIn(MY_HOOK, now["hooks"]["Stop"][0]["hooks"])
        self.assertIs(now["enabledPlugins"][FLUENT], False)
        self.assertNotIn("outputStyle", now)
        self.assertNotIn(FLUENT, self.plugins())
        self.assertIn("실패 0", self.go("verify"))
        before = snapshot(self.home, own=True)
        self.go("install")
        self.same(before, snapshot(self.home, own=True))
        self.go("remove")
        self.same(first, snapshot(self.home))

    def test_그대로_두면_그_뒤에도_묻지_않고_새_파일로_바꿀_수_있다(self) -> None:
        used_home(self.home, self.package)
        first = snapshot(self.home)
        self.go("install", "--keep", "rules/git-commit.md", "--keep", "skills/handoff")
        self.assertEqual((self.root / "rules/git-commit.md").read_text(), "내 커밋 규칙\n")
        self.assertTrue((self.root / "skills/handoff").is_symlink())
        self.assertIn("바꾼 것이 없습니다", self.go("install"))
        self.go("install", *TAKE)
        self.assertNotEqual((self.root / "rules/git-commit.md").read_text(), "내 커밋 규칙\n")
        self.assertFalse((self.root / "skills/handoff").is_symlink())
        self.go("remove")
        self.same(first, snapshot(self.home))

    def test_설정_폴더를_지키는_훅은_되돌리면_빠지고_개인_설정은_남는다(self) -> None:
        def calls() -> list[str]:
            return [h["command"].split("/hooks/")[1] for groups in self.settings()["hooks"].values() for g in groups for h in g["hooks"] if "claude-dir-" in h["command"]]

        def edit_rule(session: Path) -> str:
            given = {"tool_name": "Edit", "tool_input": {"file_path": str(self.root / "rules/mine.md")}, "cwd": str(self.home)}
            return subprocess.run(["node", str(self.root / "hooks/claude-dir-guard.mjs")], input=json.dumps(given), env={**self.env, "CLAUDE_PROJECT_DIR": str(session)},
                                  capture_output=True, text=True, check=True).stdout
        used_home(self.home, self.package)
        local = self.root / "hooks/claude-dir-guard.local.json"
        mine = local.read_bytes()
        for _ in range(2):
            self.go("install", *TAKE)
            self.assertEqual(['claude-dir-guard.mjs"', 'claude-dir-check.mjs"'], calls())
            self.assertEqual(mine, local.read_bytes())
        self.assertIn('"deny"', edit_rule(self.home / "project"))
        self.assertEqual("", edit_rule(self.home / "dev-env"))   # 개인 설정에 적은 폴더에서 연 세션
        self.go("remove")
        self.assertEqual([], calls())
        self.assertNotIn("pstack-development-environment", (self.root / "settings.json").read_text())   # 확인을 받는 권한 규칙
        self.assertEqual([local], list((self.root / "hooks").glob("claude-dir-*")))
        self.assertEqual(mine, local.read_bytes())

    def test_설정_폴더를_따로_정한_사용자(self) -> None:
        config = self.home / "conf dir"
        env = {"CLAUDE_CONFIG_DIR": str(config)}
        self.go("install", **env)
        self.assertFalse(self.root.exists())
        self.assertTrue((config / "rules/interview.md").is_file())
        self.assertIn("실패 0", self.go("verify", **env))
        self.go("remove", **env)
        self.assertFalse((config / "rules").exists())


class Change(Base):
    def old(self) -> Path:
        return older_package(self.package, self.work / "old", OLD_REF)

    def test_새_버전을_받을_때_고친_파일이_있으면_묻고_내_것으로_두면_그대로다(self) -> None:
        old = self.old()
        self.go("install", package=old)
        self.assertIn("Bash(옛것:*)", self.settings()["permissions"]["deny"])
        put(self.root / "rules/handoff.md", "내가 고친 규칙\n")
        self.refuses("rules/handoff.md", "설치한 뒤 고친 파일", code=2, args=("plan",))
        self.refuses("다릅니다", code=0, args=("status",))
        self.refuses("rules/handoff.md", code=2)
        self.go("install", "--keep", "rules/handoff.md")
        self.assertIn("바꾼 것이 없습니다", self.go("install"))
        self.assertEqual((self.root / "rules/handoff.md").read_text(), "내가 고친 규칙\n")
        self.assertFalse((self.root / "rules/retired.md").exists())

    def test_새_버전에서_바뀐_것을_모두_반영한다(self) -> None:
        old = self.old()
        first = snapshot(self.home)
        self.go("install", package=old)
        self.go("install")
        self.assertNotEqual((self.root / "rules/interview.md").read_text(), "옛 질문 규칙\n")
        self.assertFalse((self.root / "rules/retired.md").exists())
        self.assertNotIn("Bash(옛것:*)", self.settings()["permissions"]["deny"])
        self.assertEqual(self.plugins()[PSTACK], "0.15.51")
        before = snapshot(self.home, own=True)
        self.assertIn("바꾼 것이 없습니다", self.go("install"))
        self.same(before, snapshot(self.home, own=True))
        self.go("remove")
        self.same(first, snapshot(self.home))

    def test_고친_파일이_새_버전에서도_바뀌면_묻고_고른_대로_한다(self) -> None:
        old = self.old()
        self.go("install", package=old)
        put(self.root / "rules/interview.md", "내가 고친 질문 규칙\n")
        self.refuses("rules/interview.md", "설치한 뒤 고친 파일", code=2)
        self.go("install", "--replace", "rules/interview.md")
        out = self.go("remove")
        self.assertIn("덮기 전에 남긴 사본", out)
        saved = [p for p in (self.root / ".devkit-setup").rglob("*") if p.is_file()]
        self.assertEqual([p.read_text() for p in saved], ["내가 고친 질문 규칙\n"])

    def test_빠진_파일을_고쳐_두었으면_남긴다(self) -> None:
        old = self.old()
        self.go("install", package=old)
        put(self.root / "rules/retired.md", "내가 고친 옛 규칙\n")
        self.assertIn("그대로 두고 관리만 멈춤: rules/retired.md", self.go("install"))
        self.assertEqual((self.root / "rules/retired.md").read_text(), "내가 고친 옛 규칙\n")
        self.go("remove")
        self.assertEqual((self.root / "rules/retired.md").read_text(), "내가 고친 옛 규칙\n")

    def test_고친_파일과_설정은_되돌릴_때_남긴다(self) -> None:
        self.go("install")
        put(self.root / "rules/handoff.md", "내가 고친 규칙\n")
        now = self.settings()
        now["model"] = "opus"
        now["outputStyle"] = "Explanatory"
        now["permissions"]["allow"].insert(0, "Bash(make:*)")
        now["hooks"]["PreToolUse"].append({"matcher": "Bash", "hooks": [MY_HOOK]})
        put(self.root / "settings.json", json.dumps(now, ensure_ascii=False))
        out = self.go("remove")
        self.assertIn("고친 파일이라 남겼습니다", out)
        self.assertEqual((self.root / "rules/handoff.md").read_text(), "내가 고친 규칙\n")
        self.assertEqual(self.settings(), {"model": "opus", "outputStyle": "Explanatory", "permissions": {"allow": ["Bash(make:*)"]},
                                          "hooks": {"PreToolUse": [{"matcher": "Bash", "hooks": [MY_HOOK]}]}})

    def edit_settings(self, change) -> None:
        now = self.settings()
        change(now)
        (self.root / "settings.json").write_text(json.dumps(now, ensure_ascii=False, indent=2))

    def loosen(self, now: dict) -> None:
        """사용자가 등록을 조금씩 고친 모습. 훅마다 timeout 을 바꾸고, Bash 훅은 matcher 를 넓히고, 상태줄에는 여백을 준다."""
        for groups in now["hooks"].values():
            for group in groups:
                group["matcher"] = "Bash|Write" if group.get("matcher") == "Bash" else group.get("matcher", "")
                for hook in group["hooks"]:
                    if hook != MY_HOOK:
                        hook["timeout"] = 20
        now["statusLine"]["padding"] = 1

    def lost_scripts(self) -> list[str]:
        """settings.json 에 등록된 명령이 부르는 파일 가운데 설정 폴더에 없는 것."""
        text = (self.root / "settings.json").read_text() if (self.root / "settings.json").exists() else ""
        return sorted({rel for rel in re.findall(r"\.claude\}?/((?:hooks|helpers)/[\w.-]+)", text) if not (self.root / rel).exists() and rel != "hooks/mine.sh"})

    def ask_guard(self, command: str) -> str:
        """설정에 등록된 Bash 훅에 이 명령을 넣었을 때의 답."""
        [hook] = [h for g in self.settings()["hooks"]["PreToolUse"] for h in g["hooks"] if "bash-guard" in h["command"]]
        given = json.dumps({"tool_name": "Bash", "tool_input": {"command": command}, "cwd": str(self.home)})
        done = subprocess.run(["sh", "-c", hook["command"]], input=given, env=self.env, capture_output=True, text=True)
        self.assertEqual((done.returncode, done.stderr), (0, ""))
        return done.stdout

    def test_등록을_고쳤어도_되돌리면_지운_파일을_부르는_등록이_남지_않는다(self) -> None:
        for again in (False, True):
            for start in ("빈 홈", "쓰던 홈"):
                with self.subTest(start, 고친_뒤_다시_설치=again):
                    self.setUp()
                    if start == "쓰던 홈":
                        used_home(self.home, self.package)
                        put(self.root / "settings.json", json.dumps({**MY_SETTINGS, "hooks": {}}, ensure_ascii=False), 0o600)
                    first = snapshot(self.home)
                    self.go("install", *(TAKE if start == "쓰던 홈" else ()))
                    self.edit_settings(self.loosen)
                    if again:
                        self.go("install")
                    self.go("remove")
                    self.assertEqual([], self.lost_scripts())
                    self.same(first, snapshot(self.home))

    def test_등록을_고친_훅이_새_버전에서_빠지면_등록도_빠진다(self) -> None:
        self.go("install", package=self.old())
        self.edit_settings(self.loosen)
        self.assertIn("retired.sh", (self.root / "settings.json").read_text())
        self.go("install")
        self.assertNotIn("retired.sh", (self.root / "settings.json").read_text())
        self.assertEqual([], self.lost_scripts())

    def test_고친_훅과_상태줄은_되돌려도_등록째_남아_움직인다(self) -> None:
        for name in ("hooks/bash-guard.sh", "hooks/bash-guard.mjs"):
            with self.subTest(name):
                self.setUp()
                self.go("install")
                for rel, mark in ((name, "#" if name.endswith(".sh") else "//"), ("helpers/statusline-combo.mjs", "//")):
                    path = self.root / rel
                    path.write_text(path.read_text() + f"\n{mark} 내가 고침\n")
                out = self.go("remove")
                self.assertRegex(out, rf"고친 파일이라 남겼습니다: \S+/{name}")
                self.assertIn("등록도 그대로", out)
                self.assertEqual([], self.lost_scripts())
                self.assertIn('"deny"', self.ask_guard("rm -rf $S"))
                self.assertEqual("", self.ask_guard("ls"))
                given = json.dumps({"model": {"display_name": "확인용 모델"}, "cwd": str(self.home)})
                line = subprocess.run(["sh", "-c", self.settings()["statusLine"]["command"]], input=given, env=self.env, capture_output=True, text=True)
                self.assertIn("확인용 모델", line.stdout, line.stderr)
                self.assertEqual({"hooks", "statusLine"}, set(self.settings()))
                self.assertEqual(["PreToolUse"], list(self.settings()["hooks"]))
                self.assertFalse((self.root / "hooks/ask-guard.mjs").exists())

    def test_명령까지_고쳐_쓴_등록은_부르는_파일과_함께_남아_움직인다(self) -> None:
        self.go("install")
        put(self.home / "mine.sh", "exit 0\n")
        mine = 'sh "${CLAUDE_CONFIG_DIR:-$HOME/.claude}/hooks/bash-guard.sh" && sh $HOME/mine.sh'

        def change(now: dict) -> None:
            for group in now["hooks"]["PreToolUse"]:
                for hook in group["hooks"]:
                    if "bash-guard" in hook["command"]:
                        hook["command"] = mine
        self.edit_settings(change)
        out = self.go("remove")
        self.assertIn(mine, [h["command"] for g in self.settings()["hooks"]["PreToolUse"] for h in g["hooks"]])
        self.assertRegex(out, r"알림: .*고쳐 쓴 등록이 부르는 파일이라 남겼습니다: \S+/hooks/bash-guard\.sh")
        self.assertEqual([], self.lost_scripts())
        self.assertIn('"deny"', self.ask_guard("rm -rf $S"))
        self.assertEqual("", self.ask_guard("ls"))
        self.assertFalse((self.root / "hooks/ask-guard.mjs").exists())

    def test_남긴_훅이_읽는_정책_파일도_남아_계속_막는다(self) -> None:
        def answer() -> str:
            [command] = [h["command"] for g in self.settings()["hooks"]["PreToolUse"] for h in g["hooks"] if "agent-role-policy" in h["command"]]
            given = json.dumps({"tool_name": "Agent", "tool_input": {"prompt": "그냥 해 줘", "description": "d"}, "cwd": str(self.home)})
            return subprocess.run(["sh", "-c", command], input=given, env=self.env, capture_output=True, text=True).stdout

        def join(now: dict) -> None:
            for group in now["hooks"]["PreToolUse"]:
                for hook in group["hooks"]:
                    if "agent-role-policy" in hook["command"]:
                        hook["command"] += " ; true"
        for how in ("훅을 고침", "등록에 이어 씀", "고친 훅을 내 것으로 두고 등록에 이어 씀"):
            with self.subTest(how):
                self.setUp()
                self.go("install")
                first = answer()
                self.assertIn('"deny"', first)
                if how != "등록에 이어 씀":
                    path = self.root / "hooks/agent-role-policy.mjs"
                    path.write_text(path.read_text() + "\n// 내가 고침\n")
                if "내 것" in how:
                    self.go("install", "--keep", "hooks/agent-role-policy.mjs")
                if "이어 씀" in how:
                    self.edit_settings(join)
                out = self.go("remove")
                self.assertEqual(first, answer())
                self.assertRegex(out, r"남긴 파일과 함께 움직이는 파일이라 남겼습니다: \S+/policy/agent-roles\.json")
                left = {p.relative_to(self.root).as_posix() for p in self.root.rglob("*") if p.is_file() and "plugins" not in p.parts}
                self.assertEqual({"settings.json", "hooks/agent-role-policy.mjs", "policy/agent-roles.json"}, left)

    def test_정책_파일만_고쳤으면_되돌릴_때_그_파일만_남는다(self) -> None:
        self.go("install")
        path = self.root / "policy/agent-roles.json"
        path.write_text(path.read_text() + "\n")
        self.go("remove")
        self.assertTrue(path.exists())
        self.assertFalse((self.root / "hooks/agent-role-policy.mjs").exists())
        self.assertFalse((self.root / "settings.json").exists())

    def test_지운_파일은_다시_놓는다(self) -> None:
        self.go("install")
        (self.root / "hooks/ask-guard.mjs").unlink()
        out = self.go("verify", code=1)
        self.assertIn("hooks/ask-guard.mjs", out)
        self.go("install")
        self.assertIn("실패 0", self.go("verify"))

    def test_사용자가_import_로_쓴_js_훅이_설치한_뒤에도_막는다(self) -> None:
        hook = put(self.root / "hooks/mine.js", 'import fs from "node:fs";\nif (fs.readFileSync(0, "utf8").includes("비밀")) process.exit(2);\n')
        code = lambda text: subprocess.run(["node", str(hook)], input=text, capture_output=True, text=True).returncode
        self.assertEqual((code("비밀"), code("ls")), (2, 0))
        self.go("install")
        self.assertEqual((code("비밀"), code("ls")), (2, 0))
        self.assertIn("실패 0", self.go("verify"))

    def test_홈_폴더의_이름에_작은따옴표가_있어도_verify_가_통과한다(self) -> None:
        home = self.work / "it's me"
        home.mkdir()
        self.env["HOME"] = str(home)
        self.go("install")
        self.assertIn("실패 0", self.go("verify"))

    def test_움직이지_않는_훅을_verify_가_찾는다(self) -> None:
        self.go("install")
        for hook in sorted((self.package / "payload/claude/hooks").glob("*")):
            if hook.suffix not in (".mjs", ".sh") or hook.name in ("bash-guard.mjs", "shell-read.mjs"):   # 등록한 훅이 부르는 파일
                continue
            with self.subTest(hook.name):
                target = self.root / "hooks" / hook.name
                target.write_text("" if hook.suffix == ".mjs" else "exit 0\n")
                self.assertRegex(self.go("verify", code=1), rf"실패 {hook.name}: ")
                shutil.copyfile(hook, target)


class PushCheck(Base):
    """git 전역 설정에 올릴 때의 검사를 등록하고 되돌린다."""

    def config(self, *args: str) -> str:
        return subprocess.run(["git", "config", "--global", *args], env=self.env, capture_output=True, text=True).stdout.strip()

    def test_쓰던_설정이_어떤_모양이어도_되돌리면_글자까지_같다(self) -> None:
        kinds = {"없음": None, "빈 파일": "", "끝 줄바꿈 없음": "[user]\n\tname = 나", "윈도 줄바꿈": "[user]\r\n\tname = 나\r\n", "다른 훅": MY_GIT,
                 "같은 이름의 훅": '# 앞\n[hook "devkit"]\n\tcommand = 옛 명령\n\tevent = post-commit\n\tevent = pre-push\n[user]\n\tname = 나\n',
                 "설명만 있음": "# 설명\n\n"}
        for kind, text in kinds.items():
            for where in (".gitconfig", ".config/git/config", "링크"):
                if text is None and where != ".gitconfig":
                    continue
                with self.subTest(kind, where=where):
                    self.setUp()
                    if where == "링크":
                        put(self.home / "dotfiles/gitconfig", text, 0o600)
                        (self.home / ".gitconfig").symlink_to("dotfiles/gitconfig")
                    elif text is not None:
                        put(self.home / where, text, 0o600)
                    first, name = snapshot(self.home, own=True), self.config("user.name")
                    self.go()
                    tool = subprocess.run([sys.executable, str(self.root / "helpers/devkit.py"), "hook-command"], env=self.env, capture_output=True, text=True)
                    self.assertEqual((tool.stdout.strip(), "pre-push", name),
                                     (self.config("--get-all", "hook.devkit.command"), self.config("--get-all", "hook.devkit.event"), self.config("user.name")))
                    self.assertIn("바꾼 것이 없습니다", self.go())
                    self.assertIn("등록됨", self.go("status"))
                    self.go("remove")
                    now = snapshot(self.home, own=True)
                    self.same(first, {k: v for k, v in now.items() if k in first or not k.startswith(".claude")})

    def test_등록한_뒤_다른_곳을_고쳤으면_우리_두_칸만_뺀다(self) -> None:
        for start in (None, MY_GIT):
            with self.subTest(start):
                self.setUp()
                if start:
                    put(self.home / ".gitconfig", start)
                self.go()
                self.config("alias.st", "status")
                self.go()
                self.go("remove")
                self.assertEqual("status", self.config("alias.st"))
                self.assertEqual("", self.config("--get-regexp", "^hook.devkit"))
                self.assertEqual("sh ~/check.sh" if start else "", self.config("hook.mine.command"))

    def test_등록을_고쳤으면_되돌릴_때_남기고_알린다(self) -> None:
        self.go()
        self.config("hook.devkit.command", "내 명령")
        self.assertIn("등록되지 않음", self.go("status"))
        self.assertIn("실패 git 전역 설정에 올릴 때의 검사가 등록됨", self.go("verify", code=1))
        self.assertRegex(self.go("remove"), r"알림: \S+/\.gitconfig 의 hook\.devkit 등록은 설치한 뒤 고친 것이라 남겼습니다")
        self.assertEqual("내 명령", self.config("hook.devkit.command"))

    def test_등록을_지웠으면_다시_등록한다(self) -> None:
        self.go()
        self.config("--unset-all", "hook.devkit.command")
        self.go()
        self.assertIn("등록됨", self.go("status"))

    def test_넣을_글이_비어_있으면_등록하지_않고_알린다(self) -> None:
        package = self.work / "empty-command"
        shutil.copytree(self.package, package)
        tool = package / "payload/claude/helpers/devkit.py"
        tool.write_text(tool.read_text(encoding="utf-8").replace('    return f"sh -c {shlex.quote(script)} devkit"', '    return ""'), encoding="utf-8")
        subprocess.run([sys.executable, "-B", str(package / "tools/build.py")], check=True, capture_output=True)
        put(self.home / ".gitconfig", MY_GIT)
        out = self.go(package=package)
        self.assertIn("올릴 때의 검사를 등록하지 않았습니다. 등록할 명령이 비어 있습니다", out)
        self.assertEqual(MY_GIT, (self.home / ".gitconfig").read_text(encoding="utf-8"))
        self.go("remove", package=package)

    def test_고칠_수_없는_설정이면_나머지만_설치한다(self) -> None:
        if os.getuid() == 0:
            self.skipTest("root 는 권한 검사를 받지 않는다")
        put(self.home / "locked/gitconfig", MY_GIT)
        (self.home / ".gitconfig").symlink_to("locked/gitconfig")
        (self.home / "locked").chmod(0o555)
        self.addCleanup((self.home / "locked").chmod, 0o755)
        self.assertIn("고칠 수 없습니다", self.go())
        self.assertTrue((self.root / "rules/interview.md").is_file())
        self.go("remove")

    def test_깨진_git_설정이면_아무것도_바꾸지_않는다(self) -> None:
        put(self.home / ".gitconfig", "[user\n")
        self.refuses("git 전역 설정을 읽지 못했습니다", "아무것도 바꾸지 않았습니다")


class Safety(Base):
    def test_망가진_설정이면_아무것도_바꾸지_않는다(self) -> None:
        for name, text in {"깨진 JSON": '{"model": ', "칸이 두 번": '{"model": 1, "model": 2}', "목록": "[]", "hooks 가 null": '{"hooks": null}',
                           "훅이 글자": '{"hooks": {"Stop": [{"hooks": ["x"]}]}}', "allow 가 글자": '{"permissions": {"allow": "Bash"}}'}.items():
            with self.subTest(name):
                put(self.root / "settings.json", text)
                self.refuses("settings.json", "아무것도 바꾸지 않았습니다")

    def test_훅을_모두_꺼_둔_사용자에게_알리고_verify_가_통과라고_하지_않는다(self) -> None:
        put(self.root / "settings.json", '{"disableAllHooks": true}\n')
        for command in ("plan", "install"):
            self.assertRegex(self.go(command), r"(?m)^알림: .*disableAllHooks.*훅과 상태줄이 돌지 않습니다")
        self.assertIs(self.settings()["disableAllHooks"], True)
        self.assertRegex(self.go("verify", code=1), r"실패 훅이 켜져 있음: .*disableAllHooks[\s\S]*, 실패 1$")
        put(self.root / "settings.json", json.dumps({**self.settings(), "disableAllHooks": False}))
        self.assertNotIn("disableAllHooks", self.go("plan"))
        self.assertIn("실패 0", self.go("verify"))

    def test_허용해_둔_줄이_금지하는_줄과_같으면_개수와_줄을_알린다(self) -> None:
        told, same = "permissions.allow 에 허용해 둔 줄", ["Bash(sudo:*)", "Bash(chmod 777:*)"]
        put(self.root / "settings.json", json.dumps({"permissions": {"allow": ["Bash(npm:*)", "Bash(sudo ls:*)"], "deny": ["Bash(curl:*)"]}}))
        self.assertNotIn(told, self.go("plan"))
        put(self.root / "settings.json", json.dumps({"permissions": {"allow": ["Bash(npm:*)", *same]}}))
        for command in ("plan", "install", "install"):
            with self.subTest(command):
                line, = (s for s in self.go(command).splitlines() if told in s)
                self.assertIn("2개", line)
                self.assertIn("막힙니다", line)
                self.assertTrue(line.endswith(": " + ", ".join(same)), line)
        self.assertEqual({"Bash(npm:*)", *same}, {"Bash(npm:*)", *same} & set(self.settings()["permissions"]["allow"]))   # 알리기만 하고 빼지 않는다

    def test_설치한_뒤_망가진_설정이면_되돌리기도_멈춘다(self) -> None:
        self.go("install")
        put(self.root / "settings.json", "{")
        self.refuses("settings.json", args=("remove",))

    def test_빈_설정_파일은_되돌리면_빈_파일이다(self) -> None:
        put(self.root / "settings.json", "")
        first = snapshot(self.home)
        self.go("install")
        self.go("remove")
        self.same(first, snapshot(self.home))

    def test_설정이_링크면_링크를_남기고_가리키는_파일을_고친다(self) -> None:
        put(self.home / "dotfiles/claude.json", '{"model":"opus","긴":"\\ud55c"}', 0o640)
        self.root.mkdir()
        (self.root / "settings.json").symlink_to("../dotfiles/claude.json")
        first = snapshot(self.home)
        self.go("install")
        self.assertTrue((self.root / "settings.json").is_symlink())
        self.assertEqual(self.settings()["model"], "opus")
        self.assertIn("실패 0", self.go("verify"))
        self.go("remove")
        self.same(first, snapshot(self.home))

    def test_끊긴_링크와_폴더를_알아본다(self) -> None:
        self.root.mkdir()
        (self.root / "settings.json").symlink_to("nowhere.json")
        self.refuses("심볼릭 링크")
        (self.root / "settings.json").unlink()
        (self.root / "rules/interview.md").mkdir(parents=True)
        self.refuses("rules/interview.md", "파일이 아닌 것", code=2)
        self.refuses("rules/interview.md", args=("install", "--replace", "rules/interview.md"), code=2)
        self.go("install", "--keep", "rules/interview.md")

    def test_파일_링크를_새_파일로_바꾸고_되돌린다(self) -> None:
        put(self.home / "dotfiles/git-commit.md", "내 규칙\n")
        put(self.root / "rules/x.md", "x\n")
        (self.root / "rules/git-commit.md").symlink_to(self.home / "dotfiles/git-commit.md")
        first = snapshot(self.home)
        self.go("install", "--replace", "rules/git-commit.md")
        self.assertEqual((self.home / "dotfiles/git-commit.md").read_text(), "내 규칙\n")
        self.go("remove")
        self.same(first, snapshot(self.home))

    def test_설정_폴더_전체가_링크여도_된다(self) -> None:
        put(self.home / "dotfiles/claude/CLAUDE.md", "내 지침\n")
        self.root.symlink_to("dotfiles/claude")
        first = snapshot(self.home)
        self.assertIn("심볼릭 링크가 있습니다", self.go("install"))
        self.go("remove")
        now = snapshot(self.home)
        self.same(first, {k: v for k, v in now.items() if not k.startswith("dotfiles/claude/plugins")})

    def test_쓸_권한이_없으면_아무것도_바꾸지_않는다(self) -> None:
        if os.getuid() == 0:
            self.skipTest("root 는 권한 검사를 받지 않는다")
        (self.root / "rules").mkdir(parents=True)
        for folder in (self.root / "rules", self.root):
            with self.subTest(folder.name):
                folder.chmod(0o555)
                try:
                    self.refuses("쓸 권한이 없습니다")
                finally:
                    folder.chmod(0o755)

    def test_망가진_기록과_패키지를_알아본다(self) -> None:
        self.go("install")
        record = self.root / ".devkit-setup/installed.json"
        good = record.read_bytes()
        newer = json.dumps({**json.loads(good), "schema": 99, "새 칸": {}})
        for text, why in (("{", "깨져 있어"), ("[]", "깨져 있어"), ("{}", "깨져 있어"), (newer, "형식이 99 인데")):
            for command in ("install", "status", "update", "rollback", "remove"):
                with self.subTest(text[:20], command=command):
                    put(record, text)
                    self.refuses(why, args=(command,))
        record.write_bytes(good)
        broken = self.work / "broken"
        shutil.copytree(self.package, broken)
        path = broken / "payload/claude/rules/interview.md"
        path.write_bytes(path.read_bytes().replace(b"\n", b"\r\n"))
        before = snapshot(self.home, own=True)
        self.assertIn("만든 때와 다릅니다", self.go("install", code=1, package=broken))
        self.same(before, snapshot(self.home, own=True))

    def test_잘못_적은_고르기를_막는다(self) -> None:
        self.refuses("패키지에 없는 경로", args=("install", "--replace", "rules/없음.md"))
        self.refuses("함께 적었습니다", args=("install", "--replace", "rules", "--keep", "rules"))
        self.refuses("아래의 경로가 아닙니다", args=("install", "--keep", "/etc/hosts"))


class Plugins(Base):
    def test_먼저_깔아_둔_플러그인은_버전도_등록도_그대로다(self) -> None:
        self.add("marketplace", "add", "https://github.com/cursor/plugins.git#" + OLD_REF)
        self.add("install", PSTACK, "-s", "user", "-y")
        first = snapshot(self.home, own=True)
        out = self.go("install")
        self.assertIn("이미 깔려 있어 그대로 두었습니다", out)
        self.assertEqual(self.plugins()[PSTACK], "0.0.1")
        self.assertEqual(self.settings()["extraKnownMarketplaces"]["cursor-plugins"]["source"]["ref"], OLD_REF)
        self.assertIn("먼저 깔아 둔 0.0.1", self.go("verify"))
        self.go("remove")
        self.assertEqual(self.plugins(), {PSTACK: "0.0.1"})
        self.assertEqual(["cursor-plugins", OFFICIAL], self.known())
        registered = ".claude/plugins/known_marketplaces.json"
        self.same({**first, registered: ""}, {**snapshot(self.home, own=True), registered: ""})

    def test_프로젝트나_로컬_범위로_깐_플러그인은_되돌려도_남는다(self) -> None:
        for scope, plugin in (("project", "origin-apps@cursor-plugins"), ("local", "origin-apps@cursor-plugins"), ("project", PSTACK)):
            with self.subTest(scope, plugin=plugin):
                self.setUp()
                self.go("install")
                project = self.work / "project"
                project.mkdir()
                subprocess.run([str(self.bin / "claude"), "plugin", "install", plugin, "-s", scope, "-y"], env=self.env, cwd=project, check=True)
                self.assertIn(f"cursor-plugins 마켓플레이스는 다른 플러그인({plugin})이 쓰고 있어 남겼습니다", self.go("remove"))
                left = json.loads((self.root / "plugins/installed_plugins.json").read_bytes())["plugins"]
                self.assertEqual({plugin: [(scope, str(project))]}, {k: [(r["scope"], r.get("projectPath")) for r in v] for k, v in left.items()})
                self.assertEqual(["cursor-plugins", OFFICIAL], self.known())

    def test_다른_주소로_등록된_마켓플레이스는_건드리지_않는다(self) -> None:
        self.add("marketplace", "add", "https://github.com/snflkd/fluent-korean.git#" + OLD_REF)
        out = self.go("install")
        self.assertIn("fluent-korean 마켓플레이스가 다른 주소나 커밋으로", out)
        self.assertNotIn(FLUENT, self.plugins())
        self.assertNotIn("outputStyle", self.settings())
        self.assertNotIn(FLUENT, self.settings()["enabledPlugins"])
        self.go("remove")
        self.assertEqual(["fluent-korean", OFFICIAL], self.known())

    def test_플러그인_설치가_실패하면_다시_불러_끝낸다(self) -> None:
        first = snapshot(self.home)
        out = self.go("install", code=1, FAKE_CLAUDE_FAIL="install fluent")
        self.assertIn("같은 명령을 다시 실행하면", out)
        self.assertIn("지난번 설치가 끝나지 않았습니다", self.go("plan"))
        self.go("install")
        self.assertEqual(self.plugins(), {PSTACK: "0.15.51", FLUENT: "1.0.0", CONTEXT7: HEAD})
        self.assertIn("실패 0", self.go("verify"))
        self.go("remove", code=1, FAKE_CLAUDE_FAIL="uninstall pstack")
        self.go("remove")
        self.same(first, snapshot(self.home))


class Unpinned(Base):
    """버전을 고정하지 않는 공식 마켓플레이스의 플러그인."""
    MINE = "2" * 40   # 사용자가 먼저 깔았을 때의 커밋

    def edit_plugins(self, change) -> None:
        now = json.loads((self.root / "settings.json").read_bytes()) if (self.root / "settings.json").exists() else {}
        change(now.setdefault("enabledPlugins", {}))
        put(self.root / "settings.json", json.dumps(now, ensure_ascii=False, indent=2) + "\n")

    def test_처음이면_깔고_켜며_공식_마켓플레이스를_설정에_적지_않는다(self) -> None:
        self.assertIn(f"플러그인: claude plugin install {CONTEXT7} -s user -y", self.go("plan"))
        self.go("install")
        self.assertEqual(HEAD, self.plugins()[CONTEXT7])
        self.assertIs(True, self.settings()["enabledPlugins"][CONTEXT7])
        self.assertEqual({"cursor-plugins", "fluent-korean"}, set(self.settings()["extraKnownMarketplaces"]))
        self.assertRegex(self.go("verify"), rf"통과 {CONTEXT7}[\s\S]*, 실패 0")

    def test_다시_실행하면_새_커밋이_나왔어도_바꾸지_않는다(self) -> None:
        self.go("install")
        before = snapshot(self.home, own=True)
        self.assertIn("바꾼 것이 없습니다", self.go("install", FAKE_CLAUDE_OFFICIAL="4" * 40))
        self.same(before, snapshot(self.home, own=True))
        self.assertEqual(HEAD, self.plugins()[CONTEXT7])

    def test_설치기가_깔았으면_되돌릴_때_지우고_공식_마켓플레이스는_남긴다(self) -> None:
        first = snapshot(self.home)
        self.go("install")
        self.add("update", CONTEXT7, "-s", "user", FAKE_CLAUDE_OFFICIAL="4" * 40)   # claude 가 세션을 열 때 스스로 올린 모습
        self.go("remove")
        self.assertEqual({}, self.plugins())
        self.assertEqual([OFFICIAL], self.known())
        self.same(first, snapshot(self.home))

    def test_먼저_깔아_두었으면_버전은_그대로_두고_켜며_되돌려도_남긴다(self) -> None:
        for start in ("켜 둠", "켜지도 끄지도 않음"):
            with self.subTest(start):
                self.setUp()
                self.add("install", CONTEXT7, "-s", "user", "-y", FAKE_CLAUDE_OFFICIAL=self.MINE)
                self.edit_plugins(lambda now: now.update({CONTEXT7: True}) if start == "켜 둠" else now.pop(CONTEXT7))
                first = snapshot(self.home, own=True)
                self.assertNotIn(f"install {CONTEXT7}", self.go("plan"))
                self.go("install")
                self.assertEqual(self.MINE[:12], self.plugins()[CONTEXT7])
                self.assertIs(True, self.settings()["enabledPlugins"][CONTEXT7])
                self.assertRegex(self.go("verify"), rf"통과 {CONTEXT7}[\s\S]*, 실패 0")
                self.go("remove")
                self.assertEqual({CONTEXT7: self.MINE[:12]}, self.plugins())
                self.same(first, snapshot(self.home, own=True))

    def test_꺼_두었으면_깔지도_켜지도_않고_알린다(self) -> None:
        for start in ("깔지 않음", "깔아 둠"):
            with self.subTest(start):
                self.setUp()
                if start == "깔아 둠":
                    self.add("install", CONTEXT7, "-s", "user", "-y", FAKE_CLAUDE_OFFICIAL=self.MINE)
                self.edit_plugins(lambda now: now.update({CONTEXT7: False}))
                mine = {k: v for k, v in self.plugins().items() if k == CONTEXT7}
                self.assertRegex(self.go("install"), rf"알림: {CONTEXT7} 는 꺼 둔 그대로")
                self.assertEqual(mine, {k: v for k, v in self.plugins().items() if k == CONTEXT7})
                self.assertIs(False, self.settings()["enabledPlugins"][CONTEXT7])
                self.assertRegex(self.go("verify"), rf"건너뜀 {CONTEXT7}[\s\S]*, 실패 0")
                self.go("remove")
                self.assertEqual(mine, self.plugins())
                self.assertEqual({"enabledPlugins": {CONTEXT7: False}}, self.settings())

    def test_깔리지_않았으면_install_과_verify_가_끝났다고_하지_않는다(self) -> None:
        self.assertRegex(self.go("install", code=1, FAKE_CLAUDE_SKIP=f"install {CONTEXT7}"), rf"✘ .*{CONTEXT7}")
        self.go("install")
        self.add("uninstall", CONTEXT7, "-s", "user", "-y")
        self.assertRegex(self.go("verify", code=1), rf"실패 {CONTEXT7}")


class Package(Base):
    def test_훅마다_확인할_입력이_있다(self) -> None:
        m = self.installer
        pkg = m.Package.load()
        with tempfile.TemporaryDirectory() as folder:
            cases = m.hook_cases(m.Place(self.root, self.home), Path(folder), pkg)
        for item in m.hooks_in(pkg.settings):
            name = item["hook"]["command"].split("/hooks/")[1].rstrip('"')
            with self.subTest(f"{item['event']} {name}"):
                self.assertGreaterEqual(len(cases[item["event"], name]), 2)

    def test_설정을_합쳤다_빼면_처음과_같다(self) -> None:
        m = self.installer
        fragment = json.loads((self.package / "payload/settings.json").read_bytes())
        for start in ({}, {"hooks": {}}, {"permissions": {"allow": []}}, {"enabledPlugins": {}}, MY_SETTINGS, fragment):
            with self.subTest(str(start)[:40]):
                new, added = m.merge(start, fragment, [])
                self.assertEqual(m.merge(new, fragment, [added])[0], new)
                self.assertEqual(m.strip(new, [added]), start)


class Crash(Base):
    """디스크를 바꾸는 순간마다 하나씩 끊어 보고, 다시 불러 끝낸 결과와 되돌린 결과가 끊기지 않은 것과 같은지 본다."""

    def one(self, folder: Path, prepare, command: tuple[str, ...], n: int) -> tuple[bool, list[str]]:
        """끊은 뒤 다시 부르면 command 가 remove 일 때 self.first, 아니면 self.last 가 되어야 한다. remove 말고는 끊은 자리에서 바로 remove 해도 self.first 가 되어야 하고,
        rollback 은 끊은 자리에서 다시 새 버전을 받으면 self.newer 가 되어야 한다."""
        home = folder / f"home-{n}"
        home.mkdir()
        used_home(home, self.package)
        env = {**clean_env(home, self.bin), "TMPDIR": str(folder)}   # 끊긴 설치기가 남긴 임시 파일도 시험이 끝나면 지워지게 한다
        prepare(home, env)
        crashed = subprocess.run([sys.executable, "-B", str(HERE / "crash.py"), str(self.package / "install.py"), str(n), *command],
                                 env=env, cwd=home, capture_output=True, text=True)
        if crashed.returncode != 9:
            return False, [] if crashed.returncode == 0 else [f"{n}: {crashed.stderr}"]
        wrong = []
        settings = home / ".claude/settings.json"
        if settings.exists():
            json.loads(settings.read_bytes())
        kept = home / ".claude/rules/interview.md"
        if command[0] != "remove" and self.edited and "내가 고친 질문 규칙" not in kept.read_text() + "".join(
                p.read_text() for p in (home / ".claude/.devkit-setup").rglob("interview.md")):
            wrong.append(f"{n}: 고친 규칙을 잃었다")
        others = [] if command[0] == "remove" else [("remove",)] if command[0] == "install" else [("remove",), ("update", *self.take)]
        for other in others:
            spare = folder / f"spare-{n}"   # 홈 폴더의 경로가 설정에 적혀 있으므로 같은 자리에서 해 보고 끊긴 모습으로 돌려놓는다
            shutil.copytree(home, spare, symlinks=True)
            mine = lambda: kept.is_file() and kept.read_text() == "내가 고친 질문 규칙\n"
            had = mine()
            done = run(self.package, env, *other)
            now = snapshot(home)
            if other[0] == "remove" and had and not mine():
                wrong.append(f"{n}: 끊긴 뒤 remove 가 제자리에 있던 고친 규칙을 지웠다")
            if other[0] == "remove":
                now = {k: v for k, v in now.items() if not self.edited or (k != ".claude/rules/interview.md" and ".devkit-setup" not in k)}
            wrong += [f"{n}: 끊긴 뒤 {other[0]}: {x}" for x in differ(self.first if other[0] == "remove" else self.newer, now)]
            wrong += [f"{n}: {done.stdout[-300:]}{done.stderr}"] if done.returncode else []
            shutil.rmtree(home)
            spare.rename(home)
        done = run(self.package, env, *command)
        wrong += [f"{n}: 다시 {command[0]}: {x}" for x in differ(self.first if command[0] == "remove" else self.last, snapshot(home))]
        wrong += [f"{n}: {done.stdout[-300:]}{done.stderr}"] if done.returncode else []
        return True, wrong

    def every_step(self, prepare, command: tuple[str, ...]) -> int:
        folder = Path(tempfile.mkdtemp(dir=self.work))
        wrong: list[str] = []
        n = 0
        with ThreadPoolExecutor(8) as pool:
            while True:
                found = list(pool.map(lambda k: self.one(folder, prepare, command, k), range(n + 1, n + 17)))
                wrong += [w for _, ws in found for w in ws]
                n += sum(hit for hit, _ in found)
                if not all(hit for hit, _ in found):
                    break
        self.assertEqual("", "\n".join(wrong[:40]))
        return n

    def test_모든_순간에_끊어_본다(self) -> None:
        self.edited = False
        used_home(self.home, self.package)
        self.first = snapshot(self.home)
        self.go("install", *TAKE)
        self.last = snapshot(self.home)
        steps = self.every_step(lambda home, env: None, ("install", *TAKE))
        back = self.every_step(lambda home, env: run(self.package, env, "install", *TAKE), ("remove",))
        print(f"\n  끊어 본 순간: 설치 {steps}곳, 되돌리기 {back}곳")
        self.assertGreater(steps, 60)
        self.assertGreater(back, 60)

    def test_고친_파일이_있는_새_버전_받기와_앞_버전으로_되돌리기를_끊어_본다(self) -> None:
        self.edited = True
        old = older_package(self.package, self.work / "old", OLD_REF)
        self.take = take = ("--replace", "rules/interview.md")

        # 옛 버전은 다른 자리의 파이썬으로 설치해, 새 버전을 받을 때 올릴 때의 검사도 바꿔 등록하게 한다
        (self.work / "python").mkdir()
        (self.work / "python/python3").symlink_to(sys.executable)

        def prepare(home: Path, env: dict[str, str]) -> None:
            run(old, {**env, "PATH": f"{self.work / 'python'}{os.pathsep}{env['PATH']}"}, "install", *TAKE)
            self.assertIn(str(self.work / "python/python3"), (home / ".gitconfig").read_text(encoding="utf-8"))
            put(home / ".claude/rules/interview.md", "내가 고친 질문 규칙\n")
        used_home(self.home, self.package)
        self.first = snapshot(self.home)
        prepare(self.home, self.env)
        before = snapshot(self.home)
        self.go("install", *take)
        self.last = self.newer = snapshot(self.home)
        steps = self.every_step(prepare, ("install", *take))

        def update(home: Path, env: dict[str, str]) -> None:
            prepare(home, env)
            run(self.package, env, "update", *take)
        self.go("rollback")
        self.last = snapshot(self.home)
        self.same(before, self.last)
        back = self.every_step(update, ("rollback",))
        print(f"\n  끊어 본 순간: 새 버전 받기 {steps}곳, 앞 버전으로 되돌리기 {back}곳")
        self.assertGreater(steps, 15)
        self.assertGreater(back, 15)


if __name__ == "__main__":
    unittest.main(verbosity=2)
