#!/usr/bin/env python3
"""진짜 claude 로 설치, 확인, 다시 설치, 업데이트, 앞 버전으로 되돌리기, 지우기를 끝까지 돌린다. macOS 와 Docker 의 Ubuntu 에서 같은 파일을 쓴다.

사용법: python3 e2e.py <결과 저장소> <비어 있는 작업 폴더>
작업 폴더 아래의 가짜 홈만 쓰고 실제 홈 폴더는 건드리지 않는다. 플러그인을 내려받으므로 인터넷이 필요하다. 모델은 부르지 않는다.
"""
from __future__ import annotations

import json
import os
import sys
from pathlib import Path

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))
from common import CONTEXT7, FLUENT, MY_HOOK, OFFICIAL, PSTACK, clean_env, differ, older_package, run, snapshot, used_home  # noqa: E402

OLD_PSTACK = "2776ddd2355d6d6c8747d3964600f28daf62f049"   # 0.15.36
results: list[bool] = []


def check(name: str, ok: bool, why: object = "") -> None:
    results.append(ok)
    print(f"  {'PASS' if ok else 'FAIL'} {name}" + (f"\n       {why}" if not ok else ""), flush=True)


def show(done) -> None:
    text = (done.stdout + done.stderr).rstrip()
    print("    | " + text.replace("\n", "\n    | ") + f"\n    | 종료 코드 {done.returncode}", flush=True)


def installed(home: Path) -> dict[str, str]:
    path = home / ".claude/plugins/installed_plugins.json"
    found = json.loads(path.read_bytes())["plugins"] if path.exists() else {}
    return {k: v[0]["version"] for k, v in found.items()}


def settings(home: Path) -> dict:
    return json.loads((home / ".claude/settings.json").read_bytes())


def install_twice(package: Path, home: Path, env: dict[str, str], *flags: str) -> None:
    done = run(package, env, "install", *flags)
    show(done)
    check("설치가 끝남", done.returncode == 0)
    done = run(package, env, "verify")
    show(done)
    check("verify 가 모두 통과", done.returncode == 0 and "실패 0" in done.stdout)
    before = snapshot(home, own=True)
    done = run(package, env, "install")
    show(done)
    after = snapshot(home, own=True)
    check("두 번째 설치는 바꿀 것이 없다고 말함", done.returncode == 0 and "바꾼 것이 없습니다" in done.stdout)
    check("두 번 설치해도 홈 폴더가 글자까지 같음(claude 가 쓰는 파일까지)", before == after, differ(before, after))


def revert(package: Path, home: Path, env: dict[str, str], first: dict[str, str]) -> None:
    done = run(package, env, "remove")
    show(done)
    last = snapshot(home)
    check("되돌리면 설치 전과 글자까지 같음", done.returncode == 0 and first == last, differ(first, last))
    own = sorted(set(snapshot(home, own=True)) - set(last))
    print(f"    claude 가 스스로 쓴 파일(비교에서 뺀 것) {len(own)}개: " + ", ".join(p for p in own if p.count("/") < 3))
    check("우리가 깐 플러그인이 남지 않음", not {PSTACK, FLUENT, CONTEXT7} & set(installed(home)), installed(home))
    known = list(json.loads((home / ".claude/plugins/known_marketplaces.json").read_bytes()))
    check("claude 가 스스로 등록한 공식 마켓플레이스만 남음", known == [OFFICIAL], known)


def empty(package: Path, work: Path) -> None:
    print("== 빈 홈 폴더")
    home = work / "empty"
    home.mkdir()
    env, first = clean_env(home), snapshot(home)
    install_twice(package, home, env)
    root, now = home / ".claude", settings(home)
    check("규칙, 훅, 스킬이 놓임", all((root / p).is_file() for p in ("rules/interview.md", "hooks/ask-guard.mjs", "skills/korean-draft-polish/references/점검-기준.md")))
    check("설정에 정한 칸만 있음", set(now) == {"hooks", "statusLine", "outputStyle", "enabledPlugins", "extraKnownMarketplaces", "includeGitInstructions", "permissions"}, set(now))
    have = installed(home)
    check("고정한 플러그인 둘은 맞춰 둔 버전으로, 고정하지 않은 하나는 지금 버전으로 깔림",
          set(have) == {PSTACK, FLUENT, CONTEXT7} and (have[PSTACK], have[FLUENT]) == ("0.15.51", "1.0.0"), have)
    check("공식 마켓플레이스를 설정에 적지 않음", OFFICIAL not in now["extraKnownMarketplaces"], now["extraKnownMarketplaces"])
    revert(package, home, env, first)


def used(package: Path, work: Path) -> None:
    print("== 이미 쓰던 홈 폴더")
    home = work / "used"
    used_home(home, package)
    env, first = clean_env(home), snapshot(home)
    done = run(package, env, "install")
    show(done)
    now = snapshot(home, own=True)
    check("충돌이 있으면 아무것도 쓰지 않고 멈춤", done.returncode == 2 and first == now, differ(first, now))
    check("충돌한 규칙과 링크인 스킬을 말함", "rules/git-commit.md" in done.stdout and "skills/handoff" in done.stdout)
    install_twice(package, home, env, "--replace", "rules/git-commit.md", "--replace", "skills/handoff")
    now = settings(home)
    check("내 모델, 언어, 권한 모드가 남음", (now["model"], now["language"], now["permissions"]["defaultMode"]) == ("sonnet", "한국어", "plan"))
    check("내 권한 목록이 앞에 남고 설치기의 것이 더해짐", now["permissions"]["deny"][:2] == ["Bash(curl:*)", "Bash(sudo:*)"] and len(now["permissions"]["deny"]) == 122
          and now["permissions"]["allow"][:2] == ["Bash(npm:*)", "Bash(ls:*)"], now["permissions"])
    check("내 훅이 남음", MY_HOOK in now["hooks"]["PreToolUse"][0]["hooks"] and MY_HOOK in now["hooks"]["Stop"][0]["hooks"])
    check("꺼 둔 플러그인을 켜지도 깔지도 않음", now["enabledPlugins"][FLUENT] is False and set(installed(home)) == {PSTACK, CONTEXT7}, installed(home))
    check("정해 둔 값(includeGitInstructions)을 덮지 않음", now["includeGitInstructions"] is True)
    check("내 규칙과 스킬이 남음", (home / ".claude/rules/mine.md").read_text() == "내 규칙\n" and (home / ".claude/skills/mine/SKILL.md").is_file())
    check("링크가 가리키던 파일은 그대로임", (home / ".agents/skills/handoff/SKILL.md").read_text() == "내가 받은 handoff\n")
    check("설정 파일의 들여쓰기와 권한이 그대로임", (home / ".claude/settings.json").read_text().startswith('{\n    "model"')
          and (home / ".claude/settings.json").stat().st_mode & 0o777 == 0o600)
    revert(package, home, env, first)


def upgrade(package: Path, work: Path) -> None:
    print("== 새 버전 받기와 앞 버전으로 되돌리기")
    home = work / "upgrade"
    home.mkdir()
    env, first = clean_env(home), snapshot(home)
    old = older_package(package, work / "old-package", OLD_PSTACK)
    done = run(old, env, "install")
    show(done)
    check("옛 버전 설치", done.returncode == 0 and installed(home).get(PSTACK) == "0.15.36", installed(home))
    before = snapshot(home)
    done = run(package, env, "update")
    show(done)
    check("새 버전으로 바꿈", done.returncode == 0 and installed(home).get(PSTACK) == "0.15.51", installed(home))
    root = home / ".claude"
    check("바뀐 규칙은 새 내용이고 빠진 규칙은 지워짐", (root / "rules/interview.md").read_text() != "옛 질문 규칙\n" and not (root / "rules/retired.md").exists())
    check("빠진 deny 를 거둠", "Bash(옛것:*)" not in settings(home)["permissions"]["deny"])
    check("빠진 훅은 빈 훅으로 남음", (root / "hooks/retired.sh").read_text().startswith("# 새 버전에서 빠진 훅"))
    done = run(package, env, "verify")
    check("verify 가 모두 통과", done.returncode == 0, done.stdout + done.stderr)
    after = snapshot(home)
    done = run(package, env, "rollback")
    show(done)
    now = snapshot(home)
    check("앞 버전으로 되돌리면 업데이트 전과 글자까지 같음", done.returncode == 0 and before == now, differ(before, now))
    check("pstack 도 앞 버전으로 되돌아감", installed(home).get(PSTACK) == "0.15.36", installed(home))
    done = run(old, env, "status")
    check("앞 버전의 설치기가 보기에 설치한 것과 같음", "이 설치기가 설치하는 것과 같습니다" in done.stdout, done.stdout + done.stderr)
    done = run(package, env, "update")
    now = snapshot(home)
    check("다시 업데이트하면 처음 업데이트한 것과 글자까지 같음", done.returncode == 0 and after == now, differ(after, now))
    revert(package, home, env, first)


def main() -> int:
    package, work = Path(sys.argv[1]).resolve(), Path(os.path.realpath(sys.argv[2]))
    for case in (empty, used, upgrade):
        case(package, work)
    print(f"\n통과 {sum(results)}, 실패 {len(results) - sum(results)}")
    return 0 if all(results) else 1


if __name__ == "__main__":
    sys.exit(main())
