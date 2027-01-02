#!/usr/bin/env python3
"""저장소에 담은 내용이 서로 맞는지 본다. 만들어지는 파일, 저장소의 주소, pstack 의 커밋, 규칙의 글자 수, 글이 가리키는 파일을 견준다.

사용법: python3 -B tests/test_package.py [unittest 인자]. 이 저장소의 파일만 읽는다.
"""
from __future__ import annotations

import json
import re
import shutil
import subprocess
import sys
import tempfile
import unittest
from fnmatch import fnmatchcase
from pathlib import Path

sys.dont_write_bytecode = True
ROOT = Path(__file__).resolve().parent.parent
CLAUDE = ROOT / "payload/claude"
RULES_MAX = 20_000   # 규칙은 모든 세션에 실린다. 늘 지킬 것만 규칙에 두고 자세한 것은 guides/ 로 옮긴다


class Generated(unittest.TestCase):
    def setUp(self) -> None:
        folder = tempfile.TemporaryDirectory(prefix="package-test.")
        self.addCleanup(folder.cleanup)
        self.copy = Path(folder.name) / "repo"
        shutil.copytree(ROOT, self.copy, ignore=shutil.ignore_patterns(".git", "__pycache__", "tests"))

    def build(self, *args: str, root: Path | None = None) -> int:
        return subprocess.run([sys.executable, "-B", str((root or self.copy) / "tools/build.py"), *args], capture_output=True).returncode

    def made(self) -> tuple[bytes, bytes]:
        return (self.copy / "files.json").read_bytes(), (self.copy / "VERSION").read_bytes()

    def test_files_json_과_VERSION_이_payload_와_맞는다(self) -> None:
        self.assertEqual(0, self.build("--check", root=ROOT), "payload/ 를 고쳤으면 python3 -B tools/build.py 를 실행한다")

    def releases(self) -> list[dict]:
        return json.loads((self.copy / "releases.json").read_bytes())

    def test_payload_가_바뀌면_바뀐_내용을_적을_줄을_더하고_적은_줄은_남긴다(self) -> None:
        def change(text: str) -> None:
            (self.copy / "payload/claude/guides/new.md").write_text(text, encoding="utf-8")
            self.assertEqual((1, 0, 0), (self.build("--check"), self.build(), self.build("--check")))

        def content() -> str:
            return re.search(r"내용: (\w+)", (self.copy / "VERSION").read_text(encoding="utf-8"))[1]
        first = [{**self.releases()[0], "changes": ["첫 버전"]}]
        (self.copy / "releases.json").write_text(json.dumps(first), encoding="utf-8")
        change("하나\n")
        draft = {"content": content(), "date": self.releases()[0]["date"], "changes": [], "required": False}
        self.assertEqual([draft, *first], self.releases())
        change("둘\n")   # 바뀐 내용을 적기 전에 또 바꾸면 줄이 늘지 않는다
        self.assertEqual([{**draft, "content": content()}, *first], self.releases())
        written = [{**self.releases()[0], "changes": ["새 가이드를 더함"], "required": True}, *first]
        (self.copy / "releases.json").write_text(json.dumps(written, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        self.assertEqual((0, written), (self.build(), self.releases()))
        change("셋\n")
        self.assertEqual([{**draft, "content": content()}, *written], self.releases())

    def test_payload_를_바꾸면_어긋났다고_하고_다시_만들면_맞는다(self) -> None:
        def edit() -> None:
            path = self.copy / "payload/claude/rules/interview.md"
            path.write_text(path.read_text(encoding="utf-8") + "더한 줄\n", encoding="utf-8")

        def add() -> None:
            (self.copy / "payload/claude/guides/new.md").write_text("새 가이드\n", encoding="utf-8")

        def remove() -> None:
            (self.copy / "payload/claude/guides/new.md").unlink()

        def deny() -> None:   # 설치 목록에는 없지만 설치 결과를 바꾸는 파일
            path = self.copy / "payload/settings.json"
            path.write_text(path.read_text(encoding="utf-8").replace('"deny": [', '"deny": [\n      "Bash(새것:*)",'), encoding="utf-8")
        for change in (edit, add, remove, deny):
            with self.subTest(change.__name__):
                before = self.made()
                change()
                self.assertEqual(1, self.build("--check"))
                self.assertEqual(before, self.made())
                self.assertEqual((0, 0), (self.build(), self.build("--check")))
                after = self.made()
                self.assertNotEqual(before[1], after[1])
                self.assertEqual(0, self.build())
                self.assertEqual(after, self.made())


    def test_package_json_의_버전은_VERSION_의_날짜다(self) -> None:
        version, package = self.copy / "VERSION", self.copy / "package.json"
        version.write_text(re.sub(r"(?<=날짜: )[\d-]+", "2027-01-05", version.read_text(encoding="utf-8")), encoding="utf-8")
        self.assertEqual(1, self.build("--check"))
        self.assertEqual((0, 0), (self.build(), self.build("--check")))
        self.assertEqual("2027.1.5", json.loads(package.read_bytes())["version"])
        package.write_text(package.read_text(encoding="utf-8").replace("2027.1.5", "2027.1.6"), encoding="utf-8")
        self.assertEqual(1, self.build("--check"))


class Content(unittest.TestCase):
    def test_저장소의_주소가_package_json_과_같다(self) -> None:
        """설치 명령에 적힌 주소와 새 버전 알림이 읽는 주소. 저장소를 옮기면 모두 함께 바꿔야 한다.

        npm 12 부터는 git 주소의 패키지를 기본으로 받지 않아, 명령마다 --allow-git=all 이 붙어 있어야 한다."""
        address = json.loads((ROOT / "package.json").read_bytes())["repository"]
        command, read = f"npx --allow-git=all {address}", f"https://raw.githubusercontent.com/{address.removeprefix('github:')}/HEAD/releases.json"
        uses = {"install.py": {command}, "add.py": {command}, "bin/cli.mjs": {command}, "README.md": {command}, "docs/install.md": {command},
                "docs/guide.md": {command}, "docs/maintain.md": {command, read},
                "payload/claude/hooks/pstack-version-check.mjs": {command}, "payload/claude/hooks/new-version-check.mjs": {command, read},
                "payload/claude/hooks/claude-dir-check.mjs": {command}, "payload/claude/hooks/claude-dir-guard.mjs": {command}}
        found = {}
        for path in ROOT.rglob("*"):
            name = path.relative_to(ROOT).as_posix()
            if path.is_file() and path.suffix in (".py", ".mjs", ".md", ".sh", ".json") and not name.startswith("tests/"):
                here = set(re.findall(r"npx (?:--allow-git=all )?github:[\w.-]+/[\w.-]+|https://raw\.githubusercontent\.com/(?!nvm-sh/|Homebrew/)[\w./-]+", path.read_text(encoding="utf-8")))
                found |= {name: here} if here else {}
        self.assertEqual(uses, found)

    def test_나간_버전의_목록이_알림이_읽는_모양이고_맨_앞이_지금_버전이다(self) -> None:
        releases = json.loads((ROOT / "releases.json").read_bytes())
        version = (ROOT / "VERSION").read_text(encoding="utf-8")
        self.assertTrue(version.startswith(f"날짜: {releases[0]['date']}\n내용: {releases[0]['content']}\n"), version)
        for i, r in enumerate(releases):
            self.assertEqual({"content": str, "date": str, "changes": list, "required": bool}, {k: type(v) for k, v in r.items()})
            self.assertLessEqual(0 if i == 0 else 1, len(r["changes"]), "맨 앞 줄이 아니면 바뀐 내용이 있어야 한다")
            self.assertLessEqual(len(r["changes"]), 2)
            for line in r["changes"]:
                self.assertRegex(line, r"^\S.{0,98}\S$")

    def test_설정_폴더를_바꾸는_설치기_명령만_확인을_받는다(self) -> None:
        """권한 규칙의 별표는 아무 글이나 뜻한다. add 와 status 까지 물으면 평소 일이 멈춘다."""
        rules = [rule[5:-1] for rule in json.loads((ROOT / "payload/settings.json").read_bytes())["permissions"]["ask"] if "pstack-development-environment" in rule]
        name = "github:hiy2259/pstack-development-environment"
        starts = [f"npx --allow-git=all {name}", f"npx {name}", f"npx -y {name}", f"npx {name}#main", "npx git+https://github.com/hiy2259/pstack-development-environment.git",
                  "npx git+https://github.com/hiy2259/pstack-development-environment.git#main", f"npm exec {name}", f"npm exec --yes {name} --", f"npm exec -- {name}#main",
                  f"npm exec --allow-git=all {name}"]
        changes = ["install", "update", "rollback", "remove", "--replace rules/a.md", "--keep rules/a.md", "--install-programs", "install --keep rules/a.md"]
        keeps = ["add .", "add ~/my-app --web React --pr --yes", "status", "status ~/my-app", "verify", "plan", "on ~/my-app", "off ~/my-app", "--help"]
        for asked, commands in ((True, [*(s.removesuffix(" --") for s in starts), *(f"{s} {w}" for s in starts for w in changes)]), (False, [f"{s} {w}" for s in starts[:3] for w in keeps])):
            for command in commands:
                with self.subTest(command):
                    self.assertEqual(asked, any(fnmatchcase(command, rule) for rule in rules))

    def test_pstack_의_커밋이_두_파일에서_같다(self) -> None:
        plugins = json.loads((ROOT / "payload/plugins.json").read_bytes())
        base = json.loads((CLAUDE / "policy/pstack-baseline.json").read_bytes())
        [plugin] = [p for p in plugins["plugins"] if p["id"] == base["plugin"]]
        [market] = [m for m in plugins["marketplaces"] if m["name"] == base["plugin"].split("@")[1]]
        commits = {"policy/pstack-baseline.json": base["commit"], "plugins.json 의 plugins": plugin["pin"]["commit"], "plugins.json 의 marketplaces": market["ref"]}
        self.assertEqual(1, len(set(commits.values())), commits)
        self.assertEqual(base["version"], plugin["pin"]["version"])

    def test_규칙의_글자_수가_상한을_넘지_않는다(self) -> None:
        sizes = {p.name: len(p.read_text(encoding="utf-8")) for p in (CLAUDE / "rules").glob("*.md")}
        self.assertTrue(sizes)
        self.assertLessEqual(sum(sizes.values()), RULES_MAX, sizes)

    def test_글이_가리키는_파일이_있다(self) -> None:
        """규칙, 훅, 스킬의 글에 나오는 ~/.claude/… 경로. 설치하지 않는 시험 파일과 PC 마다 두는 개인 설정(.local.)은 뺀다."""
        lost = set()
        for path in CLAUDE.rglob("*"):
            if path.is_file() and "__pycache__" not in path.parts:
                for rel in re.findall(r"~/\.claude/((?:rules|guides|hooks|helpers|skills|policy|agents)/[^\s`'\"()<>,*{}|]*[A-Za-z0-9])", path.read_text(encoding="utf-8")):
                    if not (CLAUDE / rel).exists() and ".test." not in rel and ".local." not in rel:
                        lost.add(f"{path.relative_to(CLAUDE)} → {rel}")
        self.assertEqual([], sorted(lost))

    def test_개인_설정은_담지_않는다(self) -> None:
        """담으면 설치기가 그 PC 의 개인 설정을 덮고, 되돌릴 때 지운다. 개인 규칙 파일(rules/personal.md)도 같다."""
        personal = [*CLAUDE.rglob("*.local.*"), *(CLAUDE / "rules").glob("personal.md")]
        self.assertEqual([], [str(p.relative_to(CLAUDE)) for p in personal])


if __name__ == "__main__":
    unittest.main(verbosity=2)
