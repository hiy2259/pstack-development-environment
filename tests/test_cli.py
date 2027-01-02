#!/usr/bin/env python3
"""입구(bin/cli.mjs)를 본다. 미리 필요한 프로그램의 확인과 설치, 터미널에서 묻는 화면, npx 로 받은 패키지다.

사용법: python3 -B tests/test_cli.py [unittest 인자]
설치 도구(brew, apt-get, sudo, curl)는 모두 가짜이고 가짜 홈에만 설치한다. 이 PC 에는 아무것도 설치하지 않으며 인터넷도 쓰지 않는다.
"""
from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
import unittest
from pathlib import Path

sys.dont_write_bytecode = True
HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from common import FLUENT, NODE, PSTACK, clean_env, older_package, put, run, snapshot, talk  # noqa: E402
from test_install import Base, git, make_repo  # noqa: E402


def git_version() -> tuple[int, ...]:
    said = subprocess.run(["git", "--version"], capture_output=True, text=True).stdout
    return tuple(int(n) for n in said.split()[2].split(".")[:2])


MAC = {"platform": "darwin", "release": "25.6.0"}
UBUNTU = {"platform": "linux", "release": "6.8.0", "osRelease": 'ID=ubuntu\nVERSION_ID="24.04"\n'}
ASK = "지금 설치할까요?"
GO = "이대로 설치할까요?"
UPDATE, BACK = "이대로 업데이트할까요?", "이대로 되돌릴까요?"

# 가짜 설치 도구. 부른 명령을 적고, 설치하라는 프로그램을 $SPARE 에서 $BIN 으로 옮긴다. FAIL 에 적힌 이름은 실패한다.
MANAGER = r'''#!/bin/sh
echo "$(basename "$0") $*" >> "$LOG"
[ "$1" = install ] || exit 0
for name in "$@"; do :; done
case " $FAIL " in *" $name "*) echo "가짜 설치 실패: $name" >&2; exit 1 ;; esac
for file in "$SPARE/$name"/*; do [ -e "$file" ] && cp -P "$file" "$BIN/"; done
exit 0
'''
SUDO = r'''#!/bin/sh
case "$1" in
  apt-get) shift; echo sudo >> "$LOG"; exec apt-get "$@" ;;
  tee) echo "sudo $*" >> "$LOG"; cat >/dev/null ;;
  *) echo "sudo $*" >> "$LOG" ;;
esac
'''
CURL = r'''#!/bin/sh
echo "curl $*" >> "$LOG"
case " $FAIL " in *" claude "*) exit 22 ;; esac
echo 'mkdir -p "$HOME/.local/bin" && cp "$SPARE/claude/claude" "$HOME/.local/bin/claude"'
'''


class Pc(Base):
    """정한 프로그램만 있는 PC. have 는 처음부터 있는 것이고, 나머지는 가짜 설치 도구가 설치할 수 있다."""
    GOOD = {"python": "3.13.1", "claude": "2.1.357", "git": "2.56.1", "gh": "2.96.0", "node": "22.22.2"}

    def script(self, name: str, version: str) -> tuple[str, str]:
        """(파일 이름, 내용)"""
        text = {"python": f"Python {version}", "claude": f"{version} (Claude Code)", "git": f"git version {version}", "gh": f"gh version {version}", "node": f"v{version}"}[name]
        real = {"python": f'"{sys.executable}"', "claude": f'"{self.bin / "claude"}"', "git": f'"{shutil.which("git")}"', "gh": '"{}"'.format(self.bin / "gh"), "node": f'"{NODE}"'}[name]
        file = "python3.13" if name == "python" and version == self.GOOD["python"] else "python3" if name == "python" else name
        return file, f'#!/bin/sh\n[ "$1" = --version ] && echo "{text}" && exit 0\nexec {real} "$@"\n'

    def pc(self, kind: dict, manager: bool = True, **have: str | None) -> None:
        """have 에 버전을 주면 그 버전이 있고, None 이면 없다. 주지 않으면 알맞은 버전이 있다."""
        self.path, self.log, spare = self.work / "path", self.work / "log", self.work / "spare"
        for folder in (self.path, spare):
            shutil.rmtree(folder, ignore_errors=True)
            folder.mkdir()
        self.log.unlink(missing_ok=True)
        for name in ("sh", "bash", "basename", "cp", "cat", "mkdir", "mktemp", "env"):
            (self.path / name).symlink_to(shutil.which(name))
        for name, version in {**self.GOOD, **have}.items():
            if version:
                file, text = self.script(name, version)
                put(self.path / file, text, 0o755)
        formula = {"python": "python@3.13" if kind is MAC else "python3"}
        for name, version in self.GOOD.items():
            file, text = self.script(name, version)
            put(spare / formula.get(name, name) / file, text, 0o755)
        tools = {"curl": CURL, "sudo": SUDO, "wget": '#!/bin/sh\necho "wget $*" >> "$LOG"\n', "dpkg": "#!/bin/sh\necho amd64\n"}
        for name, text in {**tools, **({"brew" if kind is MAC else "apt-get": MANAGER} if manager else {})}.items():
            put(self.path / name, text, 0o755)
        self.env = {**clean_env(self.home), "PATH": str(self.path), "FAKE_PC": json.dumps(kind), "NODE_OPTIONS": f"--import={HERE / 'fake_pc.mjs'}",
                    "LOG": str(self.log), "SPARE": str(spare), "BIN": str(self.path), "FAIL": ""}

    def called(self) -> list[str]:
        return self.log.read_text(encoding="utf-8").splitlines() if self.log.exists() else []

    def tty(self, *args: str, answers: list[tuple[str, str]], code: int = 0, **env: str) -> str:
        got, out = talk([NODE, str(self.package / "bin/cli.mjs"), *args], {**self.env, **env}, answers)
        self.assertEqual(code, got, out)
        self.assertNotIn("Traceback", out)
        return out

    def installed(self) -> bool:
        return (self.root / "rules/interview.md").is_file()


class Programs(Pc):
    def test_모두_있으면_묻지_않고_설치로_넘어간다(self) -> None:
        for kind in (MAC, UBUNTU):
            with self.subTest(kind["platform"]):
                self.setUp()
                self.pc(kind)
                out = self.tty(answers=[(GO, "y")])
                self.assertNotIn(ASK, out)
                self.assertNotIn("직접 할 일이 남았습니다", out)
                self.assertEqual([], self.called())
                self.assertTrue(self.installed())

    def test_하나가_없으면_명령을_보이고_한_번_물은_뒤_설치한다(self) -> None:
        for kind, command, want in (
                (MAC, "brew install gh", ["brew install gh"]),
                (UBUNTU, "sudo apt-get install -y gh", ["sudo", "apt-get update", "sudo", "apt-get install -y wget", "sudo mkdir", "wget -nv", "sudo tee",
                                                        "sudo chmod", "sudo tee", "sudo", "apt-get update", "sudo", "apt-get install -y gh"])):
            with self.subTest(kind["platform"]):
                self.setUp()
                self.pc(kind, gh=None)
                out = self.tty(answers=[(ASK, "y"), (GO, "")])
                self.assertLess(out.index("없음  gh: PR 을 열 수 없습니다."), out.index(command))
                self.assertLess(out.index(command), out.index(ASK))
                self.assertIn("설치함: gh 2.96.0", out)
                self.assertNotIn("직접 할 일이 남았습니다", out)
                self.assertEqual(len(want), len(self.called()), self.called())
                self.assertTrue(all(got.startswith(w) for got, w in zip(self.called(), want)), self.called())
                self.assertTrue(self.installed())

    def test_여러_개가_없거나_낮아도_한_번만_묻는다(self) -> None:
        for kind, want in ((MAC, {"brew install python@3.13", "brew install git", "brew install gh"}),
                           (UBUNTU, {"apt-get install -y python3", "apt-get install -y software-properties-common", "sudo add-apt-repository -y ppa:git-core/ppa",
                                     "apt-get install -y git", "apt-get install -y gh"})):
            with self.subTest(kind["platform"]):
                self.setUp()
                self.pc(kind, python="3.10.12", claude=None, git="2.43.0", gh=None)
                out = self.tty(answers=[(ASK, "네"), (GO, "")])
                self.assertEqual(1, out.count(ASK))
                self.assertIn("낮음  Python 3.10.12 (3.11 이상이 필요합니다)", out)
                self.assertIn("낮음  git 2.43.0 (2.54 이상이 필요합니다): 올릴 때의 검사가 실행되지 않습니다.", out)
                self.assertLessEqual(want | {"curl -fsSL https://claude.ai/install.sh"}, set(self.called()))
                self.assertIn(PSTACK, self.plugins())   # 방금 설치한 claude 를 이어서 쓴다
                self.assertIn('export PATH="$HOME/.local/bin:$PATH"', out)

    def test_거절하면_설치하지_않고_나머지를_계속한다(self) -> None:
        for kind in (MAC, UBUNTU):
            with self.subTest(kind["platform"]):
                self.setUp()
                self.pc(kind, claude=None, gh=None)
                out = self.tty(answers=[(ASK, "n"), (GO, "y")])
                self.assertEqual([], self.called())
                self.assertTrue(self.installed())
                left = out[out.index("직접 할 일이 남았습니다"):]
                self.assertIn("없음  gh: PR 을 열 수 없습니다.", left)
                self.assertIn("curl -fsSL https://claude.ai/install.sh | bash", left)

    def test_설치가_실패하면_명령을_보이고_나머지를_계속한다(self) -> None:
        for kind in (MAC, UBUNTU):
            with self.subTest(kind["platform"]):
                self.setUp()
                self.pc(kind, git="2.43.0", gh=None)
                out = self.tty(answers=[(ASK, "y"), (GO, "y")], FAIL="git")
                self.assertIn("✘ 설치하지 못함: git", out)
                self.assertIn("설치함: gh", out)
                self.assertTrue(self.installed())
                self.assertIn("올릴 때의 검사가 실행되지 않습니다", out[out.index("직접 할 일이 남았습니다"):])
                self.assertIn('[hook "devkit"]', (self.home / ".gitconfig").read_text(encoding="utf-8"))   # git 을 올리면 바로 실행되게 등록은 해 둔다

    def test_git_이_없으면_등록만_남기고_git_을_설치한_뒤_다시_실행하면_등록한다(self) -> None:
        self.pc(MAC, git=None)
        first = snapshot(self.home)
        self.assertIn("올릴 때의 검사를 등록하지 않았습니다. git 이 없습니다", self.go())
        self.assertTrue(self.installed())
        file, text = self.script("git", self.GOOD["git"])
        put(self.path / file, text, 0o755)
        self.go()
        self.assertIn("올릴 때의 검사: 등록됨", self.go("status"))
        (self.path / file).unlink()
        self.refuses("git 전역 설정을 되돌리려면 git 이 필요합니다", "아무것도 바꾸지 않았습니다", args=("remove",))
        put(self.path / file, text, 0o755)
        self.go("remove")
        self.assertEqual(first, snapshot(self.home))

    def test_설치_명령이_성공해도_버전이_그대로면_설치하지_못했다고_한다(self) -> None:
        self.pc(MAC, git="2.43.0")
        shutil.rmtree(self.work / "spare/git")
        self.assertIn("✘ 설치하지 못함: git (종료 코드 0)", self.tty(answers=[(ASK, "y"), (GO, "y")]))

    def test_Homebrew_가_없으면_묻지도_설치하지도_않는다(self) -> None:
        self.pc(MAC, manager=False, claude=None, gh=None)
        for flags in ((), ("--install-programs",)):
            with self.subTest(flags):
                out = self.go(*flags)
                self.assertIn("Homebrew 가 없어 대신 설치하지 않습니다", out)
                self.assertIn("brew install gh", out)
                self.assertEqual([], self.called())
                self.assertTrue(self.installed())

    def test_터미널_입력이_없으면_옵션을_주었을_때만_설치한다(self) -> None:
        for kind in (MAC, UBUNTU):
            with self.subTest(kind["platform"]):
                self.setUp()
                self.pc(kind, gh=None)
                out = self.go()
                self.assertIn("--install-programs", out)
                self.assertIn("install -y gh" if kind is UBUNTU else "brew install gh", out)
                self.assertEqual([], self.called())
                self.assertTrue(self.installed())
                self.assertIn("설치함: gh", self.go("--install-programs"))
                self.assertTrue(self.called())

    def test_Python_이_없으면_설치_명령을_보이고_멈춘다(self) -> None:
        for python in (None, "3.10.12"):
            with self.subTest(python):
                self.setUp()
                self.pc(MAC, python=python)
                for args in ((), ("status",), ("remove",)):
                    self.refuses("Python 3.11 이상이 없어", "brew install python@3.13", args=args)
        self.pc({**UBUNTU, "osRelease": 'ID=ubuntu\nVERSION_ID="22.04"\n'}, python="3.10.12")
        self.refuses("apt-get install -y python3.11")

    def test_Claude_Code_가_없으면_플러그인만_남기고_설치한_뒤_다시_실행하면_끝낸다(self) -> None:
        first = snapshot(self.home)
        self.pc(MAC, claude=None)
        out = self.go()
        self.assertIn("플러그인은 설치하지 않습니다", out)
        self.assertTrue(self.installed())
        self.assertEqual({}, self.plugins())
        file, text = self.script("claude", self.GOOD["claude"])
        put(self.path / file, text, 0o755)
        self.go()
        self.assertLessEqual({PSTACK, FLUENT}, set(self.plugins()))
        self.assertIn("바꾼 것이 없습니다", self.go())
        self.go("remove")
        self.assertEqual(first, snapshot(self.home))

    def test_gh_에_로그인하지_않았으면_알린다(self) -> None:
        self.pc(MAC)
        put(self.path / "gh", '#!/bin/sh\n[ "$1" = --version ] && echo "gh version 2.96.0" && exit 0\nexit 1\n', 0o755)
        for args in ((), ("status",)):
            self.assertRegex(self.go(*args), r"있음  gh 2\.96\.0: 로그인하지 않아 PR 을 열 수 없습니다\. 로그인하려면: gh auth login")

    def test_Node_가_낮으면_알리기만_한다(self) -> None:
        self.pc(MAC, node="22.0.0")
        out = self.tty(answers=[(GO, "y")])
        self.assertIn("낮음  Node.js 22.0.0 (22.12 이상이 필요합니다)", out)
        self.assertNotIn(ASK, out)

    def test_root_면_sudo_를_붙이지_않고_apt_가_없으면_공식_문서를_알린다(self) -> None:
        self.pc({**UBUNTU, "uid": 0}, gh=None)
        self.assertNotIn("sudo", self.go("plan"))
        self.pc({**UBUNTU, "osRelease": "ID=fedora\n"}, manager=False, gh=None)
        self.assertIn("설치 방법: https://cli.github.com", self.go("--install-programs"))
        self.pc({**UBUNTU, "osRelease": 'ID=debian\nVERSION_ID="13"\n'}, git="2.47.3")   # PPA 는 Ubuntu 만 받는다
        self.assertIn("설치 방법: https://git-scm.com/install", self.go("--install-programs"))
        self.assertEqual([], self.called())

    def test_WSL_에서는_Windows_쪽_프로그램을_쓰지_않는다(self) -> None:
        self.pc({**UBUNTU, "release": "5.15.153.1-microsoft-standard-WSL2"})
        self.env["PATH"] = f"/mnt/c/tools{os.pathsep}{self.env['PATH']}"
        self.assertIn("있음  gh 2.96.0", self.go("status"))
        m = self.installer
        saved = m.platform.system, m.platform.release, m.shutil.which
        self.addCleanup(lambda: (setattr(m.platform, "system", saved[0]), setattr(m.platform, "release", saved[1]), setattr(m.shutil, "which", saved[2])))
        m.platform.system, m.platform.release = lambda: "Linux", lambda: "5.15.153.1-microsoft-standard-WSL2"
        m.shutil.which = lambda name, **_: f"/mnt/c/Program Files/{name}"
        self.assertIsNone(m.find_program("claude"))
        m.shutil.which = lambda name, **_: f"/usr/bin/{name}"
        self.assertEqual(m.find_program("claude"), "/usr/bin/claude")

    def test_Windows_에서는_WSL_을_안내한다(self) -> None:
        self.pc({"platform": "win32"}, manager=False)
        self.refuses("WSL 안에서 실행하세요")


class Screen(Pc):
    """터미널에서 묻는 것."""

    def test_바뀔_것을_보이고_거절하면_아무것도_바꾸지_않는다(self) -> None:
        self.pc(MAC)
        before = snapshot(self.home, own=True)
        out = self.tty(answers=[(GO, "n")], code=1)
        self.assertLess(out.index("새로 놓음: rules/ 11개"), out.index(GO))
        self.assertEqual(before, snapshot(self.home, own=True))
        self.assertIn("설치를 마쳤습니다", self.tty(answers=[(GO, "")]))
        self.assertNotIn(GO, self.tty(answers=[]))   # 바꿀 것이 없으면 묻지 않는다

    def test_설치가_끝나면_다음에_할_일을_보인다(self) -> None:
        self.pc(MAC)
        out = self.tty(answers=[(GO, "y")])
        self.assertIn("npx --allow-git=all github:hiy2259/pstack-development-environment add <폴더>", out)
        self.assertIn("「로그인 화면을 만들어 줘」", out)

    def test_업데이트와_되돌리기는_바뀔_것과_세션을_닫으라는_안내를_보인_뒤_묻는다(self) -> None:
        self.pc(MAC)
        old = older_package(self.package, self.work / "old", "1" * 40)
        self.assertEqual(0, run(old, self.env, "install").returncode)
        put(self.root / "rules/interview.md", "내가 고친 질문 규칙\n")
        for command, question, answers in (("update", UPDATE, [("번호: ", "1")]), ("rollback", BACK, [])):
            with self.subTest(command):
                before = snapshot(self.home, own=True)
                out = self.tty(command, answers=[*answers, (question, "n")], code=1)
                self.assertLess(out.index("세션을 모두 닫은 뒤"), out.index(question))
                self.assertLess(out.index("hooks/retired.sh"), out.index(question))
                self.assertEqual(before, snapshot(self.home, own=True))
                self.tty(command, answers=[*answers, (question, "")])
        self.assertEqual("내가 고친 질문 규칙\n", (self.root / "rules/interview.md").read_text(encoding="utf-8"))

    def test_겹친_파일마다_묻고_고른_대로_한다(self) -> None:
        self.pc(MAC)
        for name in ("git-commit", "handoff", "interview", "devkit"):
            put(self.root / f"rules/{name}.md", f"내 {name}\n")
        first = snapshot(self.home)
        out = self.tty(answers=[("[1/4] rules/devkit.md", ""), ("번호: ", "7"), ("번호: ", "2"), ("[2/4] rules/git-commit.md", "1"), ("[3/4]", "4"), (GO, "y")])
        self.assertNotIn("[4/4]", out)
        mine = {n for n in ("git-commit", "handoff", "interview", "devkit") if (self.root / f"rules/{n}.md").read_text() == f"내 {n}\n"}
        self.assertEqual({"devkit", "handoff", "interview"}, mine)
        self.go("remove")
        self.assertEqual(first, snapshot(self.home))

    def test_겹친_파일을_고르다_멈추거나_입력이_끝나면_아무것도_바꾸지_않는다(self) -> None:
        self.pc(MAC)
        put(self.root / "rules/handoff.md", "내 규칙\n")
        before = snapshot(self.home, own=True)
        for answer in ("0", "\x04"):   # 멈춤을 고름, Ctrl-D
            with self.subTest(answer):
                self.assertIn("아무것도 바꾸지 않았습니다", self.tty(answers=[("번호: ", answer)], code=1))
                self.assertEqual(before, snapshot(self.home, own=True))
        self.refuses("--replace rules/handoff.md", "--keep rules/handoff.md", args=(), code=2)   # 터미널 입력이 없으면 옵션을 알린다

    def test_폴더가_있는_자리는_새_파일로_바꾸게_하지_않는다(self) -> None:
        self.pc(MAC)
        put(self.root / "rules/handoff.md/내 글.md", "내 글\n")
        out = self.tty(answers=[("번호: ", "1"), ("번호: ", "2"), (GO, "y")])
        self.assertNotIn("1. 새 파일로", out)
        self.assertEqual("내 글\n", (self.root / "rules/handoff.md/내 글.md").read_text())


class Commands(Base):
    """설치한 뒤에 쓰는 명령."""

    def at(self, folder: Path, *args: str, code: int = 0) -> str:
        done = subprocess.run([NODE, str(self.package / "bin/cli.mjs"), *args], env=self.env, cwd=folder, stdin=subprocess.DEVNULL, capture_output=True, text=True)
        self.assertEqual(code, done.returncode, done.stdout + done.stderr)
        self.assertNotIn("Traceback", done.stderr)
        return done.stdout + done.stderr

    def test_status_는_설치하기_전과_뒤에_할_일을_알린다(self) -> None:
        before = snapshot(self.home, own=True)
        out = self.go("status")
        for word in ("있음  Python", "있음  gh 2.96.0", "설치하지 않았습니다. 설치하려면: npx --allow-git=all github:"):
            self.assertIn(word, out)
        self.assertNotIn("저장소 ", out)   # 지금 폴더가 저장소가 아니면 저장소의 상태는 보이지 않는다
        self.same(before, snapshot(self.home, own=True))
        self.go()
        installed = snapshot(self.home, own=True)
        out = self.go("status")
        for word in ("버전: 날짜: ", "올릴 때의 검사: 등록됨", "이 설치기가 설치하는 것과 같습니다"):
            self.assertIn(word, out)
        self.same(installed, snapshot(self.home, own=True))

    def test_status_는_준_폴더나_지금_폴더의_저장소도_보인다(self) -> None:
        repo = self.work / "내 저장소"
        make_repo(repo, {"src/a.txt": "a\n"})
        for installed in (False, True):   # 설치하기 전에는 패키지에 든 devkit.py 를 쓴다
            with self.subTest(installed):
                if installed:
                    self.go()
                self.assertIn("[devkit] 종류: 등록하지 않음", self.at(repo / "src", "status"))
                self.assertIn("[devkit] 종류: 등록하지 않음", self.at(self.work, "status", "내 저장소"))
        self.assertIn("git 저장소의 작업 폴더 안에서", self.at(self.work, "status", str(self.home), code=2))
        self.assertIn("없는곳 폴더가 없습니다", self.at(self.work, "status", "없는곳", code=1))

    def test_off_와_on_은_준_폴더에만_듣는다(self) -> None:
        self.go()
        for name in ("a", "b"):
            make_repo(self.work / name, {"a.txt": "a\n"})
        off = lambda name: git(self.work / name, "config", "--type=bool", "--default=false", "devkit.off")
        self.assertIn("껐습니다", self.at(self.work, "off", "a"))
        self.assertEqual(("true", "false"), (off("a"), off("b")))
        self.assertIn("켰습니다", self.at(self.work, "on", "a"))
        self.assertEqual("false", off("a"))
        for args in (("--all", "a"), ("a", "--all")):
            self.assertIn("모두 껐습니다", self.at(self.work, "off", *args))
            self.assertIn("검사를 껐는지: 예. 다른 검사도 모두", self.at(self.work, "status", "a"))
            self.assertIn("검사를 껐는지: 아니오", self.at(self.work, "status", "b"))
            self.at(self.work, "on", "a")
        self.assertEqual("false", off("a"))
        self.at(self.work, "off", "--all", code=2)
        self.at(self.work, "off", code=2)   # 폴더를 적지 않으면 끄지 않는다
        self.assertIn("폴더가 없습니다", self.at(self.work, "off", "없는곳", code=1))

    def test_add_는_뒤의_인자와_종료_코드를_그대로_넘긴다(self) -> None:
        package = self.work / "package"
        shutil.copytree(self.package, package)
        put(package / "add.py", "import sys\ndef main(argv):\n    print(argv, sys.stdin.isatty())\n    return 7\n")
        out = self.go("add", "새 폴더", "--pr", "--help", "-x", code=7, package=package)
        self.assertEqual("['새 폴더', '--pr', '--help', '-x'] False\n", out)

    def test_모르는_명령이면_할_수_있는_명령을_알린다(self) -> None:
        out = self.refuses("'apply'", "install", "remove", args=("apply",), code=2)
        for name in ("update", "rollback", "status"):
            self.assertIn(name, out)
        for args in (("--help",), ("install", "--help"), ("remove", "-h")):
            self.refuses("npx --allow-git=all github:hiy2259/pstack-development-environment", args=args, code=0)


@unittest.skipUnless(git_version() >= (2, 54), "git 2.54 보다 낮으면 전역 설정의 훅을 실행하지 않는다")
class Push(Base):
    def test_검사를_건너뛴_틀린_커밋은_막고_되돌린_뒤에는_막지_않는다(self) -> None:
        remote, repo = self.work / "remote.git", self.work / "repo"
        subprocess.run(["git", "init", "-q", "--bare", str(remote)], check=True, env=self.env)
        make_repo(repo, {"ok.txt": "맞음\n"})
        git(repo, "remote", "add", "origin", str(remote))

        def push(ref: str = "HEAD:main") -> tuple[int, str]:
            done = subprocess.run(["git", "push", "origin", ref], cwd=repo, env=self.env, capture_output=True, text=True)
            return done.returncode, done.stderr

        def commit(text: str) -> str:
            put(repo / "ok.txt", text)
            git(repo, "commit", "-qam", "고침")
            return git(repo, "rev-parse", "HEAD")

        there = lambda: subprocess.run(["git", "--git-dir", str(remote), "rev-parse", "-q", "--verify", "main"], capture_output=True, text=True).stdout.strip()
        self.go()
        tool = str(self.root / "helpers/devkit.py")
        subprocess.run([sys.executable, tool, "register", "--", "grep -q 맞음 ok.txt"], cwd=repo, env=self.env, check=True, capture_output=True)

        good = there(), push()[0], there()
        self.assertEqual(("", 0, git(repo, "rev-parse", "HEAD")), good)
        bad = commit("틀림\n")
        code, said = push()
        self.assertEqual((1, good[2]), (code, there()), said)
        self.assertIn("원격에 올리지 않았습니다", said)

        self.go("off", str(repo))
        self.assertEqual((0, bad), (push()[0], there()))
        self.go("on", str(repo))
        worse = commit("더 틀림\n")
        self.assertEqual((1, bad), (push()[0], there()))
        out = self.go("remove")
        self.assertIn("올릴 때 검사한 횟수의 기록은 남겼습니다", out)
        code, said = push()
        self.assertEqual((0, worse), (code, there()), said)
        self.assertNotIn("[devkit]", said)
        self.assertFalse((self.home / ".gitconfig").exists())   # 훅이 부를 파일이 없으면 등록이 남아 있어도 막지 않으므로 따로 본다


class Npx(Base):
    """저장소를 원격에 올리지 않고, npm 이 묶은 것을 npx 로 실행한다. 임시 홈과 임시 npm 캐시만 쓴다."""

    def test_묶은_파일과_git_주소로_설치하고_되돌린다(self) -> None:
        env = {**self.env, "npm_config_cache": str(self.work / "npm"), "npm_config_update_notifier": "false", "npm_config_offline": "true"}
        make_repo(self.package, {})
        packed = subprocess.run(["npm", "pack", "--json", "--pack-destination", str(self.work)], cwd=self.package, env=env, check=True, capture_output=True, text=True)
        info = json.loads(packed.stdout)[0]
        names = {f["path"] for f in info["files"]}
        self.assertEqual(set(), {n for n in names if n.startswith(("tests/", "tools/", "docs/")) or "__pycache__" in n})
        self.assertLessEqual({f"payload/claude/{f['path']}" for f in json.loads((self.package / "files.json").read_bytes())}, names)
        repo = self.work / "repo"
        make_repo(repo, {"a.txt": "a\n"})
        first = snapshot(self.home, own=True)
        for spec in (f"file:{self.work / info['filename']}", f"git+file://{self.package}"):
            def npx(*args: str, cwd: Path = self.home) -> str:
                done = subprocess.run(["npx", "--yes", spec, *args], env=env, cwd=cwd, stdin=subprocess.DEVNULL, capture_output=True, text=True)
                self.assertEqual(0, done.returncode, done.stdout + done.stderr)
                return done.stdout
            with self.subTest(spec):
                self.assertIn("설치를 마쳤습니다", npx())
                self.assertIn("바꾼 것이 없습니다", npx())
                self.assertIn(f"저장소 {repo}", npx("status", cwd=repo))
                self.assertIn("껐습니다", npx("off", "repo", cwd=self.work))
                self.assertIn("실패 0", npx("verify"))
                npx("remove")
                self.same(first, {k: v for k, v in snapshot(self.home, own=True).items() if not k.startswith(".claude")})

    def test_원격에_커밋이_더해지면_다음_실행이_그_내용을_쓴다(self) -> None:
        """업데이트는 npx 가 언제나 원격의 맨 앞 커밋을 실행한다는 것에 기댄다. package.json 의 버전이 같아도 그래야 한다."""
        env = {**self.env, "npm_config_cache": str(self.work / "npm"), "npm_config_update_notifier": "false", "npm_config_offline": "true"}
        remote = older_package(self.package, self.work / "remote", "1" * 40)
        make_repo(remote, {})
        same_version = (remote / "package.json").read_bytes()

        def npx(*args: str) -> str:
            done = subprocess.run(["npx", "--yes", f"git+file://{remote}", *args], env=env, cwd=self.home, stdin=subprocess.DEVNULL, capture_output=True, text=True)
            self.assertEqual(0, done.returncode, done.stdout + done.stderr)
            return done.stdout
        npx()
        old = snapshot(self.home, own=True)
        self.assertIn("이미 최신 버전입니다", npx("update"))
        shutil.copytree(self.package, remote, dirs_exist_ok=True, ignore=shutil.ignore_patterns(".git"))
        (remote / "package.json").write_bytes(same_version)
        git(remote, "add", "-A")
        git(remote, "commit", "-qm", "새 버전")
        self.assertIn("업데이트를 마쳤습니다", npx("update"))
        self.assertNotEqual("옛 질문 규칙\n", (self.root / "rules/interview.md").read_text(encoding="utf-8"))
        npx("rollback")
        self.same(old, snapshot(self.home, own=True))


if __name__ == "__main__":
    unittest.main(verbosity=2)
