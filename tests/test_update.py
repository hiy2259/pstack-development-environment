#!/usr/bin/env python3
"""새 버전으로 바꾸는 일(update)과 앞 버전으로 되돌리는 일(rollback)을 가짜 claude 와 로컬 git 저장소로 본다. 인터넷도 모델도 쓰지 않는다.

사용법: python3 -B tests/test_update.py [unittest 인자]
끊었다가 이어서 하는 시험은 test_install.py 의 Crash 에 있다.
"""
from __future__ import annotations

import hashlib
import json
import os
import shutil
import subprocess
import sys
import unittest
import zipfile
from pathlib import Path

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))
from common import ADDED, CONTEXT7, FLUENT, MY_HOOK, PSTACK, RETIRED, clean_env, older_package, put, run, snapshot, used_home  # noqa: E402
from test_install import OLD_REF, TAKE, Base  # noqa: E402

RULE, OLD_RULE = "rules/interview.md", "옛 질문 규칙\n"   # 새 버전에서 바뀌는 규칙
DIR_GUARD = ("hooks/claude-dir-guard.mjs", "hooks/claude-dir-check.mjs", "hooks/shell-read.mjs")   # 설정 폴더를 지키는 훅 둘과, bash-guard.mjs 도 부르는 파일


class Versions(Base):
    def setUp(self) -> None:
        super().setUp()
        self.old = older_package(self.package, self.work / "old", OLD_REF)
        # 옛 버전은 다른 자리의 파이썬으로 설치해, 새 버전을 받을 때 올릴 때의 검사도 바꿔 등록하게 한다
        (self.work / "python").mkdir()
        (self.work / "python/python3").symlink_to(sys.executable)
        self.other_python = {"PATH": f"{self.work / 'python'}{os.pathsep}{self.env['PATH']}"}

    def install_old(self, *args: str) -> None:
        self.go("install", *args, package=self.old, **self.other_python)
        self.assertIn(str(self.work / "python/python3"), (self.home / ".gitconfig").read_text(encoding="utf-8"))

    def next_package(self, name: str) -> Path:
        """내용은 지금 버전과 같고 버전만 다른 그다음 버전."""
        folder = self.work / name
        shutil.copytree(self.package, folder)
        put(folder / "VERSION", f"날짜: 2027-02-01\n내용: {name}\n")
        return folder

    def drop_dir_guard(self) -> None:
        """옛 버전을 설정 폴더를 지키는 훅이 생기기 전으로 바꾼다. 그때의 bash-guard.mjs 는 혼자 동작했다."""
        files = {f["path"]: f for f in json.loads((self.old / "files.json").read_bytes()) if f["path"] not in DIR_GUARD}
        alone = put(self.old / "payload/claude/hooks/bash-guard.mjs", "// 혼자 동작하는 옛 가드\n")
        files["hooks/bash-guard.mjs"]["sha256"] = hashlib.sha256(alone.read_bytes()).hexdigest()
        put(self.old / "files.json", json.dumps(list(files.values()), ensure_ascii=False))
        settings = json.loads((self.old / "payload/settings.json").read_bytes())
        for event, groups in settings["hooks"].items():
            settings["hooks"][event] = [g for g in groups if "claude-dir-" not in g["hooks"][0]["command"]]
        settings["permissions"]["ask"] = [r for r in settings["permissions"]["ask"] if not r.startswith("Bash(npx ")]
        put(self.old / "payload/settings.json", json.dumps(settings, ensure_ascii=False))

    def guard_denies(self) -> bool:
        """변수가 든 폴더 삭제를 막는 훅이 지금 홈에서 막는지."""
        given = {"hook_event_name": "PreToolUse", "tool_name": "Bash", "tool_input": {"command": "rm -rf $S"}, "cwd": str(self.home)}
        done = subprocess.run(["sh", str(self.root / "hooks/bash-guard.sh")], input=json.dumps(given), env=self.env, capture_output=True, text=True)
        self.assertEqual((0, ""), (done.returncode, done.stderr))
        return '"deny"' in done.stdout

    def path_without_claude(self) -> str:
        bare = self.work / "bare"
        bare.mkdir()
        for name in ("sh", "git", "node", "python3"):
            (bare / name).symlink_to(sys.executable if name == "python3" else shutil.which(name))
        return str(bare)

    def read(self, rel: str) -> str:
        return (self.root / rel).read_text(encoding="utf-8")

    def edit_settings(self, change) -> None:
        now = self.settings()
        change(now)
        (self.root / "settings.json").write_text(json.dumps(now, ensure_ascii=False, indent=2), encoding="utf-8")


class Update(Versions):
    def test_더해지고_바뀌고_빠진_것을_한꺼번에_바꾸고_빠진_훅은_빈_훅으로_둔다(self) -> None:
        first = snapshot(self.home)
        self.install_old()
        hook = lambda: subprocess.run(["sh", str(self.root / "hooks/retired.sh")], input="{}", capture_output=True, text=True)
        self.assertEqual(2, hook().returncode)
        out = self.go("update")
        for word in ("업데이트: 날짜: 2026-12-01 / 내용: 옛것 → ", "세션을 모두 닫은 뒤", "빈 훅으로 바꿈: hooks/retired.sh", "업데이트를 마쳤습니다", "rollback"):
            self.assertIn(word, out)
        self.assertNotEqual(OLD_RULE, self.read(RULE))
        self.assertEqual([True, True], [(self.root / rel).is_file() for rel in ADDED])
        self.assertEqual([False, False], [(self.root / rel).exists() for rel in ("rules/retired.md", "skills/retired")])
        self.assertNotIn("Bash(옛것:*)", self.settings()["permissions"]["deny"])
        self.assertNotIn("retired.sh", self.read("settings.json"))
        self.assertEqual("0.15.51", self.plugins()[PSTACK])
        self.assertNotIn(str(self.work / "python"), (self.home / ".gitconfig").read_text(encoding="utf-8"))
        self.assertEqual((0, "", ""), (hook().returncode, hook().stdout, hook().stderr))   # 열려 있던 세션이 불러도 막히지 않는다
        self.assertIn("실패 0", self.go("verify"))
        self.go("remove")
        self.same(first, snapshot(self.home))

    def test_빈_훅은_그다음_업데이트에서_지운다(self) -> None:
        self.install_old()
        self.go("update")
        self.refuses("이미 최신 버전입니다", args=("update",), code=0)
        self.assertTrue((self.root / "hooks/retired.sh").is_file())
        self.go("update", package=self.next_package("다음"))
        self.assertFalse((self.root / "hooks/retired.sh").exists())

    def test_빠졌던_훅이_다시_들어오면_새_내용으로_바꾸고_또_빠지면_다시_한_버전_동안_둔다(self) -> None:
        self.install_old()
        self.go("update")
        self.go("update", package=self.old)
        self.assertEqual(RETIRED["hooks/retired.sh"], self.read("hooks/retired.sh"))
        self.go("update")
        self.assertIn("새 버전에서 빠진 훅입니다", self.read("hooks/retired.sh"))

    def test_고친_파일과_부딪치면_아무것도_바꾸지_않고_고른_뒤_다시_실행하면_바꾼다(self) -> None:
        mine = "내가 고친 질문 규칙. 빠지는 retired.md 를 글로 적음\n"
        for choice, text in (("--keep", mine), ("--replace", (self.package / "payload/claude" / RULE).read_text(encoding="utf-8"))):
            with self.subTest(choice):
                self.setUp()
                self.install_old()
                put(self.root / RULE, mine)
                self.refuses(f"{RULE}: 설치한 뒤 고친 파일입니다", f"--replace {RULE}", f"--keep {RULE}", args=("update",), code=2)
                self.assertEqual(("0.0.1", "cat >/dev/null\nexit 2\n"), (self.plugins()[PSTACK], self.read("hooks/retired.sh")))
                self.go("update", choice, RULE)
                self.assertEqual((text, "0.15.51"), (self.read(RULE), self.plugins()[PSTACK]))
                self.assertFalse((self.root / "rules/retired.md").exists())   # 규칙이 이름을 적은 것은 부르는 것이 아니다
                self.refuses("이미 최신 버전입니다", args=("update",), code=0)

    def test_설정_폴더를_지키는_훅이_없던_버전에서_받으면_놓이고_되돌리면_빠진다(self) -> None:
        self.drop_dir_guard()
        self.install_old()
        old = snapshot(self.home, own=True)
        self.assertEqual([False] * 3, [(self.root / rel).exists() for rel in DIR_GUARD])
        self.go("update")
        self.assertEqual([True] * 3, [(self.root / rel).is_file() for rel in DIR_GUARD])
        now, given = self.settings(), json.loads((self.package / "payload/settings.json").read_bytes())
        registered = lambda settings: {(event, h["command"]) for event, groups in settings["hooks"].items() for g in groups for h in g["hooks"]}
        self.assertEqual(registered(given), registered(now))
        self.assertEqual(sorted(given["permissions"]["ask"]), sorted(now["permissions"]["ask"]))
        self.assertIn("실패 0", self.go("verify"))
        check = subprocess.run(["node", str(self.root / DIR_GUARD[1])], input="{}", env=self.env, capture_output=True, text=True)
        self.assertEqual((0, "", ""), (check.returncode, check.stdout, check.stderr))   # 빈 훅으로 바꾼 파일도 설치 기록과 맞는다
        self.go("rollback")
        self.same(old, snapshot(self.home, own=True))

    def test_고친_훅을_남기면_새_버전에서_빠지는_파일이라도_그_훅이_부르는_것은_남긴다(self) -> None:
        self.go("install")
        guard = self.root / "hooks/bash-guard.mjs"
        put(guard, guard.read_text(encoding="utf-8") + "// 내가 고침\n")
        after = self.next_package("다음")
        files = [f for f in json.loads((after / "files.json").read_bytes()) if f["path"] != "hooks/shell-read.mjs"]
        put(after / "files.json", json.dumps(files, ensure_ascii=False))
        out = self.go("update", "--keep", "hooks/bash-guard.mjs", package=after)
        self.assertIn(f"고친 파일이 부르는 파일이라 남겼습니다: {self.root / 'hooks/shell-read.mjs'}", out)
        self.assertTrue(self.guard_denies())
        self.go("remove", package=after)
        self.assertEqual(["bash-guard.mjs", "shell-read.mjs"], sorted(p.name for p in (self.root / "hooks").iterdir()))

    def test_명령_없이_실행해도_update_와_결과가_같다(self) -> None:
        self.install_old()
        self.go("update")
        updated = snapshot(self.home, own=True)
        self.go("rollback")
        self.assertIn("업데이트를 마쳤습니다", self.go())
        self.same(updated, snapshot(self.home, own=True))

    def test_설치하지_않았으면_설치하는_명령을_알리고_멈춘다(self) -> None:
        self.refuses("설치하려면: npx --allow-git=all github:hiy2259/pstack-development-environment", args=("update",))

    def test_pstack_을_꺼_두었거나_다른_버전을_쓰면_바꾸지_않고_알린다(self) -> None:
        self.install_old()
        self.edit_settings(lambda now: now["enabledPlugins"].update({PSTACK: False}))
        self.assertIn(f"{PSTACK} 는 꺼 둔 그대로 두었습니다", self.go("update"))
        self.assertEqual((False, "0.0.1"), (self.settings()["enabledPlugins"][PSTACK], self.plugins()[PSTACK]))
        self.setUp()
        self.add("marketplace", "add", "https://github.com/cursor/plugins.git#" + "4" * 40)
        self.add("install", PSTACK, "-s", "user")
        self.install_old()
        self.assertIn(f"{PSTACK} 는 이미 깔려 있어 그대로 두었습니다", self.go("update"))
        self.assertEqual("0.0.1", self.plugins()[PSTACK])

    def test_도중에_멈추면_다시_실행해_끝내고_앞_버전도_남아_있다(self) -> None:
        self.install_old()
        before = snapshot(self.home)
        self.assertIn("같은 명령을 다시 실행하면", self.go("update", code=1, FAKE_CLAUDE_FAIL=f"update {PSTACK}"))
        out = self.go("update")
        self.assertIn("끝나지 않은 업데이트를 이어서 합니다", out)
        self.assertIn("업데이트를 마쳤습니다", out)
        self.assertIn("실패 0", self.go("verify"))
        self.go("rollback")
        self.same(before, snapshot(self.home))

    def test_바뀐_내용을_보인다(self) -> None:
        releases = [{"content": c, "date": d, "changes": [t], "required": False} for c, d, t in (("새것", "2027-01-01", "훅 하나를 뺌"), ("옛것", "2026-12-01", "옛 내용"))]
        put(self.package / "releases.json", json.dumps(releases))
        self.install_old()
        self.assertIn("바뀐 내용: 훅 하나를 뺌\n", self.go("update"))


class Rollback(Versions):
    def test_쓰던_홈에서_설치_업데이트_되돌리기_지우기를_차례로_해도_글자까지_같다(self) -> None:
        used_home(self.home, self.package)
        put(self.root / "rules/retired.md", "이름이 같은 내 규칙\n", 0o600)
        first = snapshot(self.home)
        self.install_old(*TAKE, "--replace", "rules/retired.md")
        put(self.root / "rules/handoff.md", "내가 고치고 새 파일로 바꿀 규칙\n", 0o640)
        put(self.root / "guides/devkit.md", "내가 고치고 그대로 둘 가이드\n")
        put(self.root / "skills/retired/SKILL.md", "내가 고친 뒤 새 버전에서 빠지는 스킬\n")
        (self.root / "guides/handoff.md").unlink()
        old = snapshot(self.home)
        have, known = self.plugins(), self.known()
        self.go("update", "--replace", "rules/handoff.md", "--keep", "guides/devkit.md")
        self.assertEqual("이름이 같은 내 규칙\n", self.read("rules/retired.md"))
        self.assertTrue((self.root / "guides/handoff.md").is_file())
        mine = lambda snap: {k: v for k, v in snap.items() if k in first and k not in (".gitconfig", ".claude/settings.json", ".claude/rules/git-commit.md", ".claude/skills/handoff", ".claude/rules/retired.md")}
        self.same(mine(first), mine(snapshot(self.home)))
        out = self.go("rollback")
        for word in ("되돌릴 버전: 날짜: 2026-12-01 / 내용: 옛것", "세션을 모두 닫은 뒤", "앞 버전으로 되돌렸습니다"):
            self.assertIn(word, out)
        self.assertNotIn("알림: 업데이트한 뒤에 고친 파일", out)
        self.same(old, snapshot(self.home))
        self.assertEqual((have, known), (self.plugins(), self.known()))
        for rel in ("rules/handoff.md", "guides/devkit.md", "skills/retired/SKILL.md"):   # 고친 파일은 지워도 남으므로 설치한 내용으로 돌려놓고 지운다
            shutil.copy(self.old / "payload/claude" / rel, self.root / rel)
        self.go("remove")
        self.same(first, snapshot(self.home))

    def test_되돌린_뒤에_다시_업데이트하고_또_되돌릴_수_있다(self) -> None:
        self.install_old()
        old = snapshot(self.home, own=True)
        self.go("update")
        new = snapshot(self.home, own=True)
        for _ in range(2):
            self.go("rollback")
            self.same(old, snapshot(self.home, own=True))
            self.refuses("되돌릴 앞 버전이 없습니다", args=("rollback",), code=0)
            self.go("update")
            self.same(new, snapshot(self.home, own=True))

    def test_앞_버전이_없으면_알리고_끝낸다(self) -> None:
        self.refuses("설치한 기록이 없습니다", args=("rollback",), code=0)
        self.go("install")
        self.refuses("되돌릴 앞 버전이 없습니다", args=("rollback",), code=0)

    def test_업데이트한_뒤에_고친_것은_덮지_않고_알린다(self) -> None:
        self.install_old()
        self.go("update")
        for rel in (RULE, ADDED[0]):   # 바뀐 파일과 더해진 파일
            put(self.root / rel, f"업데이트 뒤에 고침 {rel}\n")
        self.edit_settings(lambda now: (now.update(model="opus"), now["permissions"]["deny"].insert(0, "Bash(내것:*)")))
        with (self.home / ".gitconfig").open("a", encoding="utf-8") as f:
            f.write("[user]\n\tname = 나\n")
        out = self.go("rollback")
        for rel in (RULE, ADDED[0]):
            self.assertEqual(f"업데이트 뒤에 고침 {rel}\n", self.read(rel))
            self.assertIn(f"업데이트한 뒤에 고친 파일이라 그대로 두었습니다: {self.root / rel}", out)
        self.assertEqual(RETIRED["rules/retired.md"], self.read("rules/retired.md"))
        self.assertFalse((self.root / ADDED[1]).exists())
        now = self.settings()
        self.assertEqual(("opus", "Bash(내것:*)", True), (now["model"], now["permissions"]["deny"][0], "Bash(옛것:*)" in now["permissions"]["deny"]))
        self.assertIn("retired.sh", self.read("settings.json"))
        config = (self.home / ".gitconfig").read_text(encoding="utf-8")
        self.assertIn(str(self.work / "python/python3"), config)
        self.assertIn("name = 나", config)
        self.assertIn("고친 파일이라 남겼습니다", self.go("remove"))
        self.assertEqual({"model": "opus", "permissions": {"deny": ["Bash(내것:*)"]}}, self.settings())
        self.assertEqual("[user]\n\tname = 나\n", (self.home / ".gitconfig").read_text(encoding="utf-8"))
        self.assertEqual(f"업데이트 뒤에 고침 {RULE}\n", self.read(RULE))

    def test_업데이트한_뒤에_고친_훅은_부르는_파일과_함께_남아_계속_막는다(self) -> None:
        self.drop_dir_guard()
        self.install_old()
        self.go("update")
        guard = self.root / "hooks/bash-guard.mjs"
        put(guard, guard.read_text(encoding="utf-8") + "// 내가 고침\n")
        out = self.go("rollback")
        self.assertIn(f"고친 파일이 부르는 파일이라 남겼습니다: {self.root / 'hooks/shell-read.mjs'}", out)
        self.assertEqual([False, False, True], [(self.root / rel).exists() for rel in DIR_GUARD])
        self.assertTrue(self.guard_denies())

    def test_업데이트할_때_폴더로_바꾼_링크도_되돌린다(self) -> None:
        used_home(self.home, self.package)
        shutil.copy(self.home / ".agents/skills/handoff/SKILL.md", self.work / "file.md")
        (self.root / "rules/handoff.md").symlink_to(self.work / "file.md")
        self.install_old("--replace", "rules/git-commit.md", "--keep", "skills/handoff", "--keep", "rules/handoff.md")
        old = snapshot(self.home)
        self.go("update", "--replace", "skills/handoff", "--replace", "rules/handoff.md")
        self.assertEqual((False, False), ((self.root / "skills/handoff").is_symlink(), (self.root / "rules/handoff.md").is_symlink()))
        self.go("rollback")
        self.same(old, snapshot(self.home))
        self.go("update", "--replace", "skills/handoff", "--replace", "rules/handoff.md")
        put(self.root / "skills/handoff/내글.md", "내 글\n")
        self.assertIn("skills/handoff 에 다른 파일이 있어 링크로 되돌리지 못했습니다", self.go("rollback"))
        self.assertEqual("내 글\n", self.read("skills/handoff/내글.md"))

    def test_새_버전에서_더해진_플러그인도_거둔다(self) -> None:
        plugins = json.loads((self.old / "payload/plugins.json").read_bytes())
        plugins["marketplaces"] = [m for m in plugins["marketplaces"] if m["name"] != "fluent-korean"]
        plugins["plugins"] = [p for p in plugins["plugins"] if p["id"] not in (FLUENT, CONTEXT7)]
        settings = json.loads((self.old / "payload/settings.json").read_bytes())
        settings.pop("outputStyle")
        put(self.old / "payload/plugins.json", json.dumps(plugins))
        put(self.old / "payload/settings.json", json.dumps(settings, ensure_ascii=False))
        self.install_old()
        old = snapshot(self.home)
        self.assertEqual([PSTACK], list(self.plugins()))
        self.go("update")
        self.assertEqual({PSTACK, FLUENT, CONTEXT7}, set(self.plugins()))
        self.go("rollback")
        self.assertEqual({PSTACK: "0.0.1"}, self.plugins())
        self.same(old, snapshot(self.home))

    def test_두_번_업데이트하면_바로_앞_버전으로만_되돌린다(self) -> None:
        self.install_old()
        self.go("update")
        middle = snapshot(self.home)
        self.go("update", package=self.next_package("다음"))
        self.go("rollback", package=self.next_package("그다음"))   # 되돌리는 설치기는 언제나 최신 버전이다
        after = snapshot(self.home)
        store = ".claude/.devkit-setup/previous.zip"
        self.assertNotIn(store, after)
        self.same({k: v for k, v in middle.items() if k != store}, after)
        self.assertIn("새 버전에서 빠진 훅입니다", self.read("hooks/retired.sh"))

    def test_업데이트가_도중에_멈췄으면_앞_버전으로_되돌릴_수_있다(self) -> None:
        self.install_old()
        old = snapshot(self.home, own=True)
        self.go("update", code=1, FAKE_CLAUDE_FAIL=f"update {PSTACK}")
        self.go("rollback")
        self.same(old, snapshot(self.home, own=True))

    def test_claude_없이_설치하고_업데이트했으면_claude_없이_되돌린다(self) -> None:
        path = self.path_without_claude()
        self.go("install", package=self.old, PATH=path)
        old = snapshot(self.home, own=True)
        self.go("update", PATH=path)
        out = self.go("rollback", PATH=path)
        self.assertNotIn("claude plugin", out)
        self.assertIn("설치한 플러그인이 없어", out)
        self.same(old, snapshot(self.home, own=True))

    def test_필요한_것이_없으면_아무것도_바꾸지_않는다(self) -> None:
        self.install_old()
        self.go("update")
        self.refuses("플러그인을 되돌리려면 claude 가 필요합니다", args=("rollback",), PATH=self.path_without_claude())
        packed = self.root / ".devkit-setup/previous.zip"
        self.assertEqual(0o600, packed.stat().st_mode & 0o777)
        packed.write_bytes(packed.read_bytes()[:-100])
        self.refuses("을 읽지 못했습니다", args=("rollback",))
        self.refuses("앞 버전: ", "을 읽지 못했습니다", args=("status",), code=0)


class OldRecord(Versions):
    """앞선 버전의 설치기가 남긴 기록을 지금 설치기가 읽는지 본다."""
    RECORD = ".claude/.devkit-setup/installed.json"

    def drop_pins(self) -> None:
        """pins 칸이 생기기 전의 설치기가 남긴 기록으로 바꾼다."""
        path = self.home / self.RECORD
        record = json.loads(path.read_bytes())
        del record["pins"]
        path.write_text(json.dumps(record), encoding="utf-8")

    def drop_previous_pins(self) -> None:
        """앞 버전에 담긴 기록에서도 pins 칸을 뺀다."""
        path = self.root / ".devkit-setup/previous.zip"
        with zipfile.ZipFile(path) as z:
            data = {name: z.read(name) for name in z.namelist()}
        state = json.loads(data["state.json"])
        del state["record"]["pins"]
        data["state.json"] = json.dumps(state).encode()
        with zipfile.ZipFile(path, "w") as z:
            for name, value in data.items():
                z.writestr(name, value)

    def test_칸이_모자란_기록에서도_네_명령이_동작한다(self) -> None:
        first = snapshot(self.home)
        for rel in ("payload/plugins.json", "payload/settings.json"):   # 플러그인은 두 버전이 같다
            shutil.copy(self.package / rel, self.old / rel)
        self.install_old()
        self.drop_pins()
        old, plugins = snapshot(self.home), self.plugins()
        self.refuses("버전: 날짜: 2026-12-01 / 내용: 옛것", "앞 버전: 없습니다", args=("status",), code=0)
        self.refuses("되돌릴 앞 버전이 없습니다", args=("rollback",), code=0)
        self.assertIn("업데이트를 마쳤습니다", self.go("update"))
        self.assertIn("실패 0", self.go("verify"))
        self.drop_previous_pins()
        self.assertIn("앞 버전: 날짜: 2026-12-01 / 내용: 옛것", self.go("status"))
        self.edit_settings(lambda now: now.update(model="opus"))   # 설정을 고쳤으면 되돌릴 설정을 플러그인 목록에서 다시 만든다
        enabled = self.settings()["enabledPlugins"]
        self.go("rollback")
        self.assertEqual((plugins, enabled), (self.plugins(), self.settings()["enabledPlugins"]))
        self.same(*({k: v for k, v in snap.items() if k not in (self.RECORD, ".claude/settings.json")} for snap in (old, snapshot(self.home))))
        self.edit_settings(lambda now: now.pop("model"))
        self.drop_pins()
        self.go("remove")
        self.same(first, snapshot(self.home))
        self.assertEqual({}, self.plugins())

    def test_앞_버전의_플러그인_버전을_모르고_업데이트가_플러그인을_바꿨으면_되돌리지_않는다(self) -> None:
        first = snapshot(self.home)
        self.install_old()
        self.drop_pins()
        self.go("update")
        self.assertEqual("0.15.51", self.plugins()[PSTACK])
        why = "어느 버전의 플러그인을 썼는지 적혀 있지 않아 되돌릴 수 없습니다"
        self.refuses(why, args=("rollback",))
        self.refuses("앞 버전: ", why, args=("status",), code=0)
        self.go("remove")
        self.same(first, snapshot(self.home))
        self.assertEqual({}, self.plugins())


class FirstRelease(Versions):
    """처음 공개한 버전을 설치한 PC 에서 지금 설치기가 동작하는지 본다. 이 시험이 실패하면 시험 자료가 아니라 설치기를 고친다. 그 PC 의 기록은 바꿀 수 없다.
    first-release/ 는 그 버전을 빈 홈에 설치하고 남은 installed.json 과 settings.json 이다. 홈 폴더와 파이썬의 경로만 <home>, <python> 으로 바꾸었다."""

    def setUp(self) -> None:
        Base.setUp(self)
        self.first = snapshot(self.home)
        saved = {p.name: p.read_text(encoding="utf-8").replace("<home>", str(self.home)).replace("<python>", sys.executable)
                 for p in (Path(__file__).resolve().parent / "first-release").iterdir()}
        self.record = json.loads(saved["installed.json"])
        for market in self.record["pins"]["marketplaces"]:
            self.add("marketplace", "add", f"{market['url']}#{market['ref']}")
        for plugin in self.record["pins"]["plugins"]:
            self.add("install", plugin["id"], "-s", "user")
        for rel, entry in self.record["files"].items():   # 그 뒤로 바뀐 파일은 저장소에 옛 내용이 없어 사용자가 지운 모습이 된다
            now = self.package / "payload/claude" / rel
            if now.is_file() and hashlib.sha256(now.read_bytes()).hexdigest() == entry["sha256"]:
                put(self.root / rel, now.read_text(encoding="utf-8"))
        for name, (value,) in self.record["git"]["set"].items():
            subprocess.run(["git", "config", "--file", str(self.home / ".gitconfig"), name, value], check=True)
        put(self.root / "settings.json", saved["settings.json"], 0o600)
        put(self.root / ".devkit-setup/installed.json", saved["installed.json"], 0o600)

    def test_상태를_보고_업데이트하고_되돌린다(self) -> None:
        before, plugins = snapshot(self.home), self.plugins()
        version = " / ".join(self.record["version"].splitlines()[:2])
        self.refuses(f"버전: {version}", "앞 버전: 없습니다", args=("status",), code=0)
        out = self.go("update", package=self.next_package("다음"))
        self.assertIn("업데이트를 마쳤습니다", out)
        self.assertNotIn("그대로 두었습니다", out)
        self.assertIn("실패 0", self.go("verify"))
        self.assertIn(f"앞 버전: {version}", self.go("status"))
        self.go("rollback")
        self.same(before, snapshot(self.home))
        self.assertEqual(plugins, self.plugins())

    def test_지우면_설치하기_전과_같다(self) -> None:
        for update in (False, True):
            with self.subTest(update=update):
                self.setUp()
                if update:
                    self.go("update", package=self.next_package("다음"))
                self.go("remove")
                self.same(self.first, snapshot(self.home))
                self.assertEqual({}, self.plugins())


class Status(Versions):
    def test_새_버전과_앞_버전을_보인다(self) -> None:
        self.go("install")
        content = json.loads((self.package / "releases.json").read_bytes())[0]
        newer = {"content": "새것", "date": "2999-01-01", "changes": ["훅 하나를 뺌"], "required": False}
        lines = (([content], "새 버전: 없습니다. 지금 버전이 최신입니다."),
                 ([newer, content], "새 버전: 2999-01-01\n    바뀐 내용: 훅 하나를 뺌\n    받으려면: npx --allow-git=all github:hiy2259/pstack-development-environment update"),
                 ([{**newer, "required": True}, content], "새 버전: 2999-01-01 (꼭 받아야 하는 업데이트)\n    바뀐 내용"),
                 ("깨짐", "새 버전: 확인하지 못했습니다"))
        for releases, line in lines:
            with self.subTest(line):
                remote = put(self.work / "releases.json", json.dumps(releases))
                self.refuses(line, "앞 버전: 없습니다", args=("status",), code=0, DEVKIT_RELEASES=str(remote))
        self.refuses("새 버전: 확인하지 못했습니다", args=("status",), code=0, DEVKIT_RELEASES="http://127.0.0.1:1/releases.json")
        self.go("remove")
        self.install_old()
        self.go("update")
        self.refuses("앞 버전: 날짜: 2026-12-01 / 내용: 옛것\n    되돌리려면: npx", args=("status",), code=0)

    def test_새_버전_알림이_적은_것도_지운다(self) -> None:
        first = snapshot(self.home)
        self.go("install")
        hook = self.root / "hooks/new-version-check.mjs"
        subprocess.run(["node", str(hook)], input='{"source": "startup"}', env=self.env, check=True, text=True, capture_output=True)
        self.assertTrue((self.root / "devkit/update-check.json").is_file())
        self.go("remove")
        self.same(first, snapshot(self.home))


class Verify(Versions):
    def setUp(self) -> None:
        super().setUp()
        self.new = self.next_package("새것")
        releases = [{"content": c, "date": d, "changes": ["바뀐 내용"], "required": False} for c, d in (("새것", "2027-02-01"), ("옛것", "2026-12-01"))]
        put(self.new / "releases.json", json.dumps(releases))

    def files_line(self) -> str:
        """새 버전의 설치기로 확인했을 때 「설치한 파일」이 실패한 줄."""
        out = self.go("verify", code=1, package=self.new)
        [line] = [one for one in out.splitlines() if one.startswith("  실패 설치한 파일")]
        self.assertIn(RULE, line)
        return line

    def test_앞_버전을_설치한_PC_에서는_새_버전과_받는_명령을_알린다(self) -> None:
        self.install_old()
        self.assertTrue(self.files_line().endswith(". 새 버전(2027-02-01)이 나왔습니다. 받으려면: npx --allow-git=all github:hiy2259/pstack-development-environment update"))
        put(self.new / "releases.json", "깨짐")
        self.assertNotIn("새 버전", self.files_line())

    def test_같은_버전에서_파일만_달라졌으면_새_버전을_알리지_않는다(self) -> None:
        self.go("install", package=self.new)
        put(self.root / RULE, "내가 고친 규칙\n")
        self.assertNotIn("새 버전", self.files_line())


if __name__ == "__main__":
    unittest.main(verbosity=2)
