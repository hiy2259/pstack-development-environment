"""설치기 시험이 함께 쓰는 것. 모두 임시 폴더 안의 가짜 홈에서만 돈다."""
from __future__ import annotations

import hashlib
import json
import os
import pty
import select
import shutil
import subprocess
import time
import zipfile
from pathlib import Path

NODE = shutil.which("node") or "node"   # 시험이 PATH 를 좁혀도 입구를 실행할 node
PSTACK, FLUENT, CONTEXT7 = "pstack@cursor-plugins", "fluent-korean@fluent-korean", "context7@claude-plugins-official"
OFFICIAL = "claude-plugins-official"   # claude 가 스스로 등록하는 마켓플레이스. 되돌려도 남는다
# claude 가 스스로 쓰는 파일. 되돌린 뒤에도 남을 수 있어 비교에서 따로 센다.
CLAUDE_OWN = (".claude.json", ".claude/plugins", ".claude/backups", ".local", ".cache", ".config")


def snapshot(home: Path, own: bool = False) -> dict[str, str]:
    """홈 폴더의 모든 파일, 폴더, 링크. own 이 거짓이면 claude 가 스스로 쓰는 파일을 뺀다.
    파일에 적힌 홈 폴더의 경로는 같은 글자로 바꾸어, 다른 홈 폴더끼리도 견줄 수 있게 한다."""
    out = {}
    for folder, dirs, files in os.walk(home):
        for name in [*dirs, *files]:
            path = Path(folder) / name
            rel = path.relative_to(home).as_posix()
            if not own and any(rel == o or rel.startswith((o + "/", o + ".")) for o in CLAUDE_OWN):
                continue
            if path.is_symlink():
                out[rel] = "링크 " + os.readlink(path)
            elif path.is_dir():
                out[rel] = "폴더"
            else:
                data = path.read_bytes()
                if zipfile.is_zipfile(path):   # 압축된 채로는 그 안의 경로를 바꿀 수 없다
                    with zipfile.ZipFile(path) as z:
                        data = b"\0".join(part for item in z.namelist() for part in (item.encode(), z.read(item)))
                data = data.replace(bytes(home), b"<home>")
                out[rel] = f"{path.stat().st_mode & 0o777:o} {hashlib.sha256(data).hexdigest()}"
    if out.get(".claude") == "폴더" and not own and (home / ".claude/plugins").exists() and not any(rel.startswith(".claude/") for rel in out):
        out.pop(".claude", None)   # claude 가 쓴 파일만 들어 있어 남은 폴더
    return out


def differ(a: dict[str, str], b: dict[str, str]) -> list[str]:
    return sorted(f"{k}: {a.get(k, '없음')[:24]} → {b.get(k, '없음')[:24]}" for k in set(a) | set(b) if a.get(k) != b.get(k))


def put(path: Path, text: str, mode: int = 0o644) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")
    path.chmod(mode)
    return path


MY_HOOK = {"type": "command", "command": "sh $HOME/.claude/hooks/mine.sh"}
MY_SETTINGS = {
    "model": "sonnet",
    "language": "한국어",
    "permissions": {"allow": ["Bash(npm:*)", "Bash(ls:*)"], "deny": ["Bash(curl:*)", "Bash(sudo:*)"], "defaultMode": "plan"},
    "hooks": {"PreToolUse": [{"matcher": "Bash", "hooks": [MY_HOOK]}], "Stop": [{"hooks": [MY_HOOK]}]},
    "enabledPlugins": {FLUENT: False},
    "includeGitInstructions": True,
}


MY_GIT = '[user]\n\tname = 나\n[hook "mine"]\n\tcommand = sh ~/check.sh\n\tevent = pre-push\n# 끝 줄바꿈이 없는 파일'


def used_home(home: Path, package: Path) -> None:
    """이미 쓰던 홈: 자기 규칙과 훅, 자기 모델과 권한 목록, 꺼 둔 플러그인, 이름은 같고 내용이 다른 규칙, 질문 훅과 설정 폴더를 지키는 훅의 개인 설정, 링크로 건 스킬,
    자기 훅이 등록된 git 전역 설정, 자동 메모리."""
    root = home / ".claude"
    put(home / ".gitconfig", MY_GIT, 0o600)
    put(root / "agents/mine.md", "내 에이전트\n")
    put(root / "projects/p/memory/MEMORY.md", "내 메모리\n")
    put(root / "settings.json", json.dumps(MY_SETTINGS, ensure_ascii=False, indent=4), 0o600)   # 들여쓰기 4칸, 끝 줄바꿈 없음
    put(root / "CLAUDE.md", "내 지침\n")
    put(root / "rules/mine.md", "내 규칙\n")
    put(root / "rules/git-commit.md", "내 커밋 규칙\n", 0o600)
    shutil.copy(package / "payload/claude/rules/instruction-scope.md", root / "rules/instruction-scope.md")
    put(root / "hooks/mine.sh", "exit 0\n", 0o755)
    put(root / "hooks/ask-guard.local.json", '{"wordLabels": ["질문", "중단"]}\n')
    put(root / "hooks/claude-dir-guard.local.json", '{"devFolders": ["~/dev-env"]}\n')
    put(root / "skills/mine/SKILL.md", "내 스킬\n")
    put(home / ".agents/skills/handoff/SKILL.md", "내가 받은 handoff\n")
    (root / "skills/handoff").symlink_to("../../.agents/skills/handoff")


def clean_env(home: Path, extra_path: Path | None = None) -> dict[str, str]:
    env = {k: v for k, v in os.environ.items() if not k.startswith(("CLAUDE", "ANTHROPIC", "GIT_", "XDG_"))}
    path = env["PATH"]
    # 새 버전을 확인할 때 원격을 읽지 않게 한다. 새 버전을 보는 시험은 이 자리에 자기 목록을 준다
    return {**env, "HOME": str(home), "PATH": f"{extra_path}{os.pathsep}{path}" if extra_path else path, "DEVKIT_RELEASES": str(home / "없는-목록.json")}


def run(package: Path, env: dict[str, str], *args: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run([NODE, str(package / "bin/cli.mjs"), *args], env=env, cwd=env["HOME"], stdin=subprocess.DEVNULL,
                          capture_output=True, text=True)


def talk(command: list[str], env: dict[str, str], answers: list[tuple[str, str]], cwd: Path | None = None, limit: float = 300) -> tuple[int, str]:
    """터미널에서 실행한 것처럼 돌린다. answers 의 (화면에 나올 글, 칠 답)을 차례대로 치고 (종료 코드, 화면)을 낸다."""
    ours, theirs = pty.openpty()
    child = subprocess.Popen(command, env=env, cwd=cwd or env["HOME"], stdin=theirs, stdout=theirs, stderr=theirs, start_new_session=True)
    os.close(theirs)
    screen, seen, left, end = b"", 0, list(answers), time.monotonic() + limit
    try:
        while time.monotonic() < end:
            if select.select([ours], [], [], 0.2)[0]:
                try:
                    data = os.read(ours, 65536)
                except OSError:   # Linux 는 상대가 닫으면 오류로 알린다
                    break
                if not data:
                    break
                screen += data
            elif child.poll() is not None:
                break
            if left and (at := screen.find(left[0][0].encode(), seen)) >= 0:
                seen = at + len(left[0][0].encode())
                os.write(ours, (left.pop(0)[1] + "\n").encode())
    finally:
        os.close(ours)
        if child.poll() is None and time.monotonic() >= end:
            child.kill()
    out = screen.decode(errors="replace").replace("\r\n", "\n")
    assert not left, f"나오지 않은 물음: {left[0][0]}\n{out}"
    return child.wait(), out


ADDED = ("guides/pstack-prompt.md", "skills/grill-me/SKILL.md")
RETIRED = {"rules/retired.md": "새 버전에서 빠지는 규칙\n", "skills/retired/SKILL.md": "새 버전에서 빠지는 스킬\n", "hooks/retired.sh": "cat >/dev/null\nexit 2\n"}
RETIRED_HOOK = 'sh "${CLAUDE_CONFIG_DIR:-$HOME/.claude}/hooks/retired.sh"'


def older_package(package: Path, dest: Path, old_ref: str) -> Path:
    """한 버전 앞선 패키지. 규칙 하나가 옛 내용이고, 지금은 빠진 규칙, 훅, 스킬, deny 가 하나씩 더 있고, 지금 있는 가이드와 스킬이 하나씩 없고, pstack 이 옛 커밋이다."""
    shutil.copytree(package, dest, ignore=shutil.ignore_patterns(".git"))
    root = dest / "payload/claude"
    files = {f["path"]: f for f in json.loads((dest / "files.json").read_bytes()) if f["path"] not in ADDED}
    for rel, text in {"rules/interview.md": "옛 질문 규칙\n", **RETIRED}.items():
        put(root / rel, text)
        files[rel] = {"path": rel, "sha256": hashlib.sha256((root / rel).read_bytes()).hexdigest()}
    put(dest / "files.json", json.dumps(list(files.values()), ensure_ascii=False))
    settings, plugins = (json.loads((dest / f"payload/{n}.json").read_bytes()) for n in ("settings", "plugins"))
    settings["permissions"]["deny"].insert(3, "Bash(옛것:*)")
    settings["hooks"]["PreToolUse"].insert(1, {"matcher": "Bash", "hooks": [{"type": "command", "command": RETIRED_HOOK, "timeout": 5}]})
    plugins["marketplaces"][0]["ref"] = plugins["plugins"][0]["pin"]["commit"] = old_ref
    put(dest / "payload/settings.json", json.dumps(settings, ensure_ascii=False))
    put(dest / "payload/plugins.json", json.dumps(plugins, ensure_ascii=False))
    put(dest / "VERSION", "날짜: 2026-12-01\n내용: 옛것\n")
    return dest
