#!/usr/bin/env python3
"""올리기 전 검사가 공개하면 안 되는 것을 만났을 때 멈추는지 본다.

사용법: python3 -B tests/test_check_publish.py [unittest 인자]
임시 저장소에 검사 도구와 설정을 복사해 하나씩 일부러 섞는다. 홈 폴더와 이름 목록도 임시로 만든 것을 쓴다.
"""
from __future__ import annotations

import json
import os
import platform
import re
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

sys.dont_write_bytecode = True
ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "tests"))
from common import clean_env, put  # noqa: E402

# 이 파일이 검사에 걸리지 않게 이어 붙여 만든다
SECRET = "sk-ant-" + "api03-" + "Zz9" * 12
MAIL = "someone" + "@" + "corp.example.co.kr"
HOME = "/Users/" + "gildong"
PASSWORD = "Zz9" * 5
SECRETS = {
    "npm 토큰": "npm_" + "Zz9" * 12,
    "GitLab 토큰": "glpat-" + "Zz9_-" * 4,
    "GitLab 배포 토큰": "gldt-" + "Zz9_-" * 4,
    "GitLab 실행기 토큰": "glrt-" + "Zz9_-" * 4,
    "AWS 임시 액세스 키": "ASIA" + "ZZ99" * 4,
    "Slack 갱신 토큰": "xoxe-1-" + "Zz9" * 12,
    "Slack 브라우저 토큰": "xoxc-" + "1234567890-" + "Zz9" * 8,
    "Stripe 비밀 키": "sk_live_" + "Zz9" * 8,
    "Stripe 시험용 비밀 키": "sk_test_" + "Zz9" * 8,
    "AWS 비밀 키(설정 파일)": "aws_secret_access_key = " + "Zz9+/" * 8,
    "AWS 비밀 키(JSON)": '"SecretAccessKey": "' + "Zz9+/" * 8 + '"',
    "JWT": "eyJhbGciOiJIUzI1NiJ9" + ".eyJzdWIiOiIxIn0." + "Zz9_-" * 8,
    "주소에 든 DB 암호": "postgres://admin:" + PASSWORD + "@localhost:5432/app",
    "주소에 든 DB 암호(드라이버를 적은 주소)": "mysql+pymysql://admin:" + PASSWORD + "@localhost/app",
    "주소에 든 DB 암호(사용자 이름이 없는 주소)": "redis://:" + PASSWORD + "@localhost",
    "DB 암호를 넣은 변수": 'DB_PASSWORD="' + PASSWORD + '"',
    "DB 암호를 넣은 변수(띄어 쓴 것)": "db_password: '" + PASSWORD + "'",
    "Google OAuth": "GOCSPX-" + "Zz9_-aB" * 4,
    "Slack 앱 토큰": "xapp-1-" + "A0Zz9Zz9-1234567890-" + "Zz9" * 12,
    "PGP 개인 키": "-----BEGIN PGP " + "PRIVATE KEY BLOCK-----",
    "Azure 저장소 키": "AccountKey=" + "Zz" * 43 + "==",
}
SESSION = "01234567-89ab-" + "cdef-0123-456789abcdef"


class CheckPublish(unittest.TestCase):
    def setUp(self) -> None:
        folder = tempfile.TemporaryDirectory(prefix="check-publish.")
        self.addCleanup(folder.cleanup)
        work = Path(os.path.realpath(folder.name))
        self.repo, self.home = work / "repo", work / "home"
        self.names = put(self.home / ".config/pstack-development-environment/names.txt", "# 설명\n\nAcme\nre:(?<![가-힣])별빛\n")
        self.env = clean_env(self.home)
        self.env.pop("PSTACK_DEVENV_NAMES", None)
        for rel in ("tools/check_publish.py", "payload/settings.json", "payload/plugins.json"):
            (self.repo / rel).parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(ROOT / rel, self.repo / rel)
        for rel in {"rules/a.md", *re.findall(r"/((?:hooks|helpers)/[\w.-]+)", (ROOT / "payload/settings.json").read_text(encoding="utf-8"))}:
            put(self.repo / "payload/claude" / rel, "규칙\n")
        self.release("첫 버전")
        self.git("init", "-q", "-b", "main")
        self.git("config", "--local", "user.name", "t")
        self.git("config", "--local", "user.email", "t@example.com")
        self.commit()

    def release(self, *changes: str) -> None:
        put(self.repo / "releases.json", json.dumps([{"content": "a", "date": "2027-01-01", "changes": changes, "required": False}]))

    def git(self, *args: str) -> str:
        return subprocess.run(["git", "-C", str(self.repo), "-c", "user.name=t", "-c", "user.email=t@example.com", *args],
                              env=self.env, check=True, capture_output=True, text=True).stdout.strip()

    def commit(self, message: str = "커밋") -> str:
        self.git("add", "-A")
        self.git("commit", "-qm", message)
        return self.git("rev-parse", "--short=7", "HEAD")

    def check(self, code: int, *args: str) -> str:
        done = subprocess.run([sys.executable, "-B", str(self.repo / "tools/check_publish.py"), *args], env=self.env, capture_output=True, text=True)
        out = done.stdout + done.stderr
        self.assertEqual(code, done.returncode, out)
        self.assertNotIn("Traceback", out)
        return out

    def remote(self, name: str) -> None:
        self.git("init", "-q", "--bare", str(self.home / f"{name}.git"))
        self.git("remote", "add", name, str(self.home / f"{name}.git"))

    def push(self, code: int, *args: str) -> str:
        """docs/maintain.md 에 적힌 pre-push 훅을 그대로 걸고 올린다. 올라가면 0, 훅이 멈추면 1 이다."""
        text = (ROOT / "docs/maintain.md").read_text(encoding="utf-8")
        put(self.repo / ".git/hooks/pre-push", re.search(r"```sh\n(#!/bin/sh\n.*?)```", text, re.S)[1], 0o755)
        done = subprocess.run(["git", "-C", str(self.repo), "push", *args], env=self.env, capture_output=True, text=True)
        out = done.stdout + done.stderr
        self.assertEqual(code, done.returncode, out)
        self.assertNotIn("Traceback", out)
        return out

    def finds(self, rel: str, text: str, *words: str) -> str:
        """이 글을 넣고 추적하게 하면 멈추고, 어디에 무엇이 있는지 말한다."""
        put(self.repo / rel, text)
        self.git("add", "-A")
        out = self.check(1)
        for word in words:
            self.assertIn(word, out)
        return out

    def test_깨끗하면_통과한다(self) -> None:
        put(self.repo / "docs/a.md", "예시: /Users/you/app, /home/you, C:\\Users\\you\\app, C:\\\\Users\\\\x, C:\\Users\\<이름>, git@github.com:a/b.git, t@example.com, 은하별빛 마을\n")
        self.commit()
        self.assertIn("찾지 못했습니다", self.check(0))

    def test_목록의_이름을_파일과_경로에서_찾는다(self) -> None:
        self.finds("docs/a.md", "첫 줄\n여기는 ACME-app 이다\n별빛의 것\n", "[이름] docs/a.md:2: Acme", "[이름] docs/a.md:3: re:")
        self.finds("docs/acme.md", "내용\n", "[이름] docs/acme.md(경로): Acme")

    def test_이름_목록이_없거나_비었으면_통과라고_하지_않는다(self) -> None:
        self.names.write_text("# 설명뿐\n", encoding="utf-8")
        self.assertIn("비어 있습니다", self.check(2))
        self.names.unlink()
        self.assertIn("찾을 이름의 목록이 없습니다", self.check(2))
        self.assertIn("이름은 보지 않았습니다", self.check(0, "--no-names"))
        self.env["PSTACK_DEVENV_NAMES"] = str(put(self.home / "다른-목록.txt", "규칙\n"))
        self.assertIn("[이름] payload/claude/rules/a.md:1: 규칙", self.check(1))

    def test_이름을_빼고_보아도_나머지는_찾는다(self) -> None:
        put(self.repo / "a.md", f"Acme {MAIL}\n")
        self.commit()
        out = self.check(1, "--no-names")
        self.assertIn("[메일 주소] a.md:1", out)
        self.assertNotIn("[이름]", out)

    def test_메일_주소와_비밀값은_자리만_알린다(self) -> None:
        self.assertNotIn(MAIL, self.finds("a.md", f"문의: {MAIL}\n", "[메일 주소] a.md:1"))
        out = self.finds("b.md", f"첫 줄\nkey = {SECRET}\n", "[비밀값] b.md:2")
        self.assertNotIn(SECRET[:16], out)
        self.assertNotIn(SECRET[:16], self.finds(f"docs/{SECRET}.md", "이름에 든 비밀값\n", "<가림>"))

    def test_흔한_비밀값의_형식을_찾고_예시는_통과시킨다(self) -> None:
        out = self.finds("a.md", "".join(f"{kind}: {value} 이다\n" for kind, value in SECRETS.items()))
        missed = [kind for n, kind in enumerate(SECRETS, 1) if f"[비밀값] a.md:{n}:" not in out]
        self.assertEqual([], missed)
        self.assertNotIn("Zz9", out)
        put(self.repo / "a.md", "\n".join([
            "postgres://you:x@localhost:5432/app", "postgres://you:example@localhost/app", "postgres://app:${DB_PASSWORD}@localhost/app", "postgres://app:<암호>@localhost/app",
            "postgres://localhost:5432/app", "DB_PASSWORD=${DB_PASSWORD}", "DB_PASSWORD=<암호>", 'DB_PASSWORD="example"', "DB_PASSWORD = os.environ['DB_PASSWORD']",
            "aws_secret_access_key = example", "npm_config_cache", "sk_live_", "AccountKey=example", "-----BEGIN PUBLIC KEY-----"]))
        self.git("add", "-A")
        self.check(0)

    def test_홈_폴더_경로와_이_PC_의_이름(self) -> None:
        self.finds("a.md", f"도구는 {HOME}/bin 에 있다\n", "[홈 폴더 경로] a.md:1")
        self.finds("b.md", f"{HOME.replace('/', '-')}-workspace-app\n", "[홈 폴더 경로] b.md:1")
        for n, path in enumerate(("C:\\Users\\" + "gildong\\work", '"c:\\\\users\\\\' + 'gildong\\\\work"', "D:\\Users\\" + "길동")):
            self.finds(f"win{n}.md", f"{path}\n", f"[홈 폴더 경로] win{n}.md:1")
        self.finds("c.md", f"{platform.node()} 에서 만듦\n", "[이름] c.md:1: 이 PC 의 컴퓨터 이름")

    def test_세션_기록과_자동_메모리(self) -> None:
        rule = "배포 뒤에는 반드시 한 시간 동안 지켜보고 나서 다음 일을 시작하기로 두 번 약속했다"
        put(self.home / ".claude/projects/-p/memory/습관.md", f"---\nname: 습관\n---\n짧은 줄\n\n- {rule}\n")
        put(self.repo / "ok.md", "짧은 줄\n세션 00000000-0000-4000-8000-000000000001\n")   # 짧은 줄은 우연히 같을 수 있고, 예시 번호는 받는다
        self.commit()
        self.check(0)
        self.assertNotIn(rule[:12], self.finds("a.md", f"첫 줄\n참고로 {rule}고 한다.\n", "a.md:2: 자동 메모리에 있는 줄입니다"))
        self.finds("b.md", f"세션 {SESSION} 에서 정했다\n", "b.md:1: 세션 번호입니다")
        self.finds("log.jsonl", "{}\n", "log.jsonl: 이름이 세션 기록이나 자동 메모리의 자리입니다")

    def test_안을_볼_수_없는_파일이면_멈춘다(self) -> None:
        (self.repo / "a.gz").write_bytes(b"\x1f\x8b\x08\x00\xff\xfe")
        self.git("add", "-A")
        self.assertIn("[볼 수 없는 파일] a.gz", self.check(1))

    def test_지웠어도_아직_올리지_않은_커밋에_있으면_찾는다(self) -> None:
        put(self.repo / "a.md", "Acme\n")
        first = self.commit()
        put(self.repo / "a.md", "지움\n")
        second = self.commit("Acme 를 지움")
        out = self.check(1)
        self.assertIn(f"[이름] 커밋 {first} 의 a.md:1: Acme", out)
        self.assertIn(f"[이름] 커밋 {second} 의 메시지:1: Acme", out)
        remote = self.home / "remote.git"
        self.git("init", "-q", "--bare", str(remote))
        self.git("remote", "add", "origin", str(remote))
        self.git("push", "-q", "origin", "main")
        self.check(0)   # 이미 올린 커밋은 다시 말하지 않는다

    def test_바꿔치기로_가린_커밋의_실제_내용을_본다(self) -> None:
        put(self.repo / "a.md", "Acme\n")
        hidden = self.commit()
        put(self.repo / "a.md", "내용\n")
        self.git("add", "-A")
        self.git("commit", "-q", "--amend", "--no-edit")
        self.git("replace", hidden, "HEAD")
        self.git("reset", "-q", "--hard", hidden)
        self.assertEqual("내용\n", (self.repo / "a.md").read_text(encoding="utf-8"))   # git 은 바꿔치기한 내용을 보인다
        self.assertIn(f"[이름] 커밋 {hidden} 의 a.md:1: Acme", self.check(1))

    def test_주석_태그의_글과_이름과_단_사람을_본다(self) -> None:
        self.remote("origin")
        self.push(0, "origin", "main")
        self.git("tag", "-a", "v1", "-m", "첫 버전")
        self.push(0, "origin", "v1")
        self.git("tag", "-a", "v2", "-m", f"둘째 버전\n\nACME 용\n{SECRET}")
        out = self.push(1, "origin", "v2")
        self.assertIn("[이름] 주석 태그의 글:3: Acme", out)
        self.assertIn("[비밀값] 주석 태그의 글:4", out)
        self.assertNotIn(SECRET[:16], out)
        self.git("-c", "user.name=홍길동", "-c", "user.email=other@example.com", "tag", "-a", "v3", "-m", "셋째 버전")
        out = self.push(1, "origin", "v3")
        self.assertIn("[태그의 이름] 주석 태그: 태그를 단 사람의 이름이 저장소의 지역 설정과 다릅니다", out)
        self.assertIn("[태그의 메일] 주석 태그: 태그를 단 사람의 메일이 저장소의 지역 설정과 다릅니다", out)
        self.assertNotIn("홍길동", out)
        self.assertNotIn("other@example.com", out)
        self.git("tag", "-a", "acme-4", "-m", "넷째 버전")
        self.git("tag", "-a", "v4", "-m", "태그를 가리키는 태그", "acme-4")   # 안쪽 태그도 함께 올라간다
        self.assertIn("[이름] 주석 태그의 이름:1: Acme", self.push(1, "origin", "v4"))

    def test_원격에_생기는_가지와_태그의_이름을_본다(self) -> None:
        self.remote("origin")
        self.git("branch", "acme-local")
        self.push(0, "origin", "acme-local:refs/heads/clean")   # PC 에만 있는 가지 이름은 올라가지 않는다
        self.assertIn("[이름] 원격에 생기는 이름:1: Acme", self.push(1, "origin", "main:refs/heads/feature/acme-billing"))
        self.assertIn("[이름] 원격에 생기는 이름:1: Acme", self.push(1, "origin", "main:refs/tags/acme-1"))
        self.assertIn("[비밀값] 원격에 생기는 이름:1", self.push(1, "origin", f"main:refs/heads/{SECRET}"))

    def test_다른_원격에만_있는_커밋은_올릴_때_본다(self) -> None:
        self.remote("origin")
        self.push(0, "origin", "main")
        put(self.repo / "a.md", "Acme\n")
        commit = self.commit()
        self.git("rm", "-q", "a.md")
        self.commit()
        self.remote("inner")
        self.git("push", "-q", "--no-verify", "inner", "main")
        found = f"[이름] 커밋 {commit} 의 a.md:1: Acme"
        self.assertIn(found, self.push(1, "origin", "main"))
        self.assertIn(found, self.check(1))   # 원격을 주지 않으면 origin 으로 본다
        self.check(0, "--remote", "inner")
        self.push(0, "inner", "main:refs/heads/copy")   # 그 원격에 이미 있는 커밋은 다시 말하지 않는다
        self.assertIn("사용법:", self.check(2, "--remote", ""))

    def test_원격의_주소를_바꾸면_새_주소에_없는_커밋을_모두_본다(self) -> None:
        self.remote("origin")
        put(self.repo / "a.md", "Acme\n")
        found = f"[이름] 커밋 {self.commit()} 의 a.md:1: Acme"
        self.git("rm", "-q", "a.md")
        self.commit()
        self.git("push", "-q", "--no-verify", "origin", "main")
        other = self.git("commit-tree", "-m", "다른 PC 에서 올린 커밋", "HEAD^{tree}")
        self.git("push", "-q", "--no-verify", "origin", f"{other}:refs/heads/other")
        (self.repo / ".git/objects" / other[:2] / other[2:]).unlink()   # 원격에만 있고 이 PC 에는 없는 커밋
        self.push(0, "origin", "main:refs/heads/copy")   # 주소가 그대로면 이미 올린 커밋을 다시 말하지 않는다
        first, public = (str(self.home / f"{name}.git") for name in ("origin", "public"))
        self.git("init", "-q", "--bare", public)
        for what, args in {"주소": ("origin", public), "올리는 주소": ("--push", "origin", public), "올리는 주소를 더함": ("--push", "--add", "origin", public)}.items():
            with self.subTest(what):
                self.git("remote", "remove", "origin")
                self.git("remote", "add", "origin", first)
                self.git("fetch", "-q", "origin")   # 이 PC 에는 앞 주소에서 본 가지가 남는다
                if what == "올리는 주소를 더함":
                    self.git("remote", "set-url", "--push", "origin", first)
                self.git("remote", "set-url", *args)
                self.assertIn(found, self.push(1, "origin", "main:refs/heads/next"))
                self.assertIn(found, self.check(1))
                self.assertEqual("", self.git("ls-remote", public))
        self.assertIn(found, self.push(1, first, "main:refs/heads/next"))   # 이름 대신 주소로 올리면 모든 커밋을 본다

    def test_원격에_물을_수_없으면_통과라고_하지_않는다(self) -> None:
        self.git("remote", "add", "origin", str(self.home / "없는-원격.git"))
        self.git("update-ref", "refs/remotes/origin/main", "HEAD")
        self.assertIn("검사하지 못했습니다", self.check(2))

    def test_다른_가지를_올리려_하면_그_가지의_커밋을_본다(self) -> None:
        self.git("switch", "-qc", "import")
        put(self.repo / "a.md", "Acme\n")
        commit = self.commit()
        self.assertIn("[이름] a.md:1: Acme", self.check(1))
        self.git("switch", "-q", "main")
        self.check(0)
        self.assertIn(f"[이름] 커밋 {commit} 의 a.md:1: Acme", self.check(1, "import"))
        self.assertIn("검사하지 못했습니다", self.check(2, "없는-가지"))

    def test_커밋의_메일이_지역_설정과_다르거나_지역_설정이_없으면_멈춘다(self) -> None:
        put(self.repo / "a.md", "내용\n")
        self.git("add", "-A")
        self.git("-c", "user.email=other@example.com", "commit", "-qm", "커밋")
        out = self.check(1)
        self.assertIn("작성자 메일이 저장소의 지역 설정과 다릅니다", out)
        self.assertIn("커미터 메일이 저장소의 지역 설정과 다릅니다", out)
        self.assertNotIn("other@example.com", out)
        self.git("commit", "-q", "--amend", "--no-edit")   # 작성자 메일은 그대로 남는다
        out = self.check(1)
        self.assertIn("작성자 메일", out)
        self.assertNotIn("커미터 메일", out)
        self.git("commit", "-q", "--amend", "--no-edit", "--reset-author")
        self.check(0)
        self.git("config", "--global", "user.email", "t@example.com")
        self.git("config", "--local", "--unset", "user.email")
        self.assertIn("user.email 이 없어", self.check(1))
        self.remote("origin")
        self.git("push", "-q", "origin", "main")   # 올릴 커밋이 없을 때
        self.assertIn("user.email 이 없어", self.check(1))

    def test_커밋의_이름이_지역_설정과_다르거나_지역_설정이_없으면_멈춘다(self) -> None:
        put(self.repo / "a.md", "내용\n")
        self.git("add", "-A")
        self.git("-c", "user.name=홍길동", "commit", "-qm", "커밋")
        out = self.check(1)
        self.assertIn("작성자 이름이 저장소의 지역 설정과 다릅니다", out)
        self.assertIn("커미터 이름이 저장소의 지역 설정과 다릅니다", out)
        self.assertNotIn("홍길동", out)
        self.git("commit", "-q", "--amend", "--no-edit")   # 작성자 이름은 그대로 남는다
        out = self.check(1)
        self.assertIn("작성자 이름", out)
        self.assertNotIn("커미터 이름", out)
        self.git("commit", "-q", "--amend", "--no-edit", "--reset-author")
        self.check(0)
        self.git("config", "--global", "user.name", "t")
        self.git("config", "--local", "--unset", "user.name")
        out = self.check(1)   # 지역 설정에 메일만 있으면 전역 설정의 실명이 커밋에 들어간다
        self.assertIn("user.name 이 없어", out)
        self.assertNotIn("user.email 이 없어", out)
        self.remote("origin")
        self.git("push", "-q", "origin", "main")   # 올릴 커밋이 없을 때
        self.assertIn("user.name 이 없어", self.check(1))

    def test_새_버전에_바뀐_내용을_적지_않았으면_멈춘다(self) -> None:
        self.release()
        self.check(0)   # 커밋하지 않은 고침은 올라가지 않는다
        self.commit()
        self.assertIn("releases.json: 맨 앞 버전의 changes 에 바뀐 내용", self.check(1))
        self.release("작업 폴더에서만 적음")
        self.assertIn("releases.json: 맨 앞 버전의 changes 에 바뀐 내용", self.check(1))

    def test_사용법을_물으면_보이고_0_으로_끝난다(self) -> None:
        self.assertIn("사용법:", self.check(0, "--help"))
        self.assertIn("사용법:", self.check(2, "--없는-옵션"))
        self.assertIn("사용법:", self.check(2, "main", "main"))

    def test_추적하지_않는_파일은_보지_않는다(self) -> None:
        put(self.repo / "메모.md", "Acme\n")
        self.check(0)

    def test_정하지_않은_설정과_스킬과_플러그인(self) -> None:
        settings, plugins = (json.loads((self.repo / f"payload/{n}.json").read_bytes()) for n in ("settings", "plugins"))
        settings["model"] = "opus"
        plugins["plugins"].append({"id": "other@market", "pin": None})
        settings["hooks"].setdefault("Stop", []).append({"hooks": [{"type": "command", "command": "sh $HOME/.claude/hooks/new.sh"}, {"type": "command", "command": "say hi"}]})
        put(self.repo / "payload/settings.json", json.dumps(settings))
        put(self.repo / "payload/plugins.json", json.dumps(plugins))
        put(self.repo / "payload/claude/CLAUDE.md", "내 것\n")
        put(self.repo / "payload/claude/skills/other/SKILL.md", "다른 스킬\n")
        self.commit()
        for restored in (False, True):   # 작업 폴더에서만 되돌려도 커밋에 든 것은 올라간다
            if restored:
                self.git("rm", "-rq", "--cached", "payload")
                self.git("checkout", "-q", "HEAD~1", "--", "payload")
            out = self.check(1)
            for word in ("스킬: other", "설정 칸: model", "플러그인: other@market", "폴더나 파일: CLAUDE.md", "sh $HOME/.claude/hooks/new.sh", "담은 파일을 부르지 않음): say hi"):
                self.assertIn(word, out)


if __name__ == "__main__":
    unittest.main(verbosity=2)
