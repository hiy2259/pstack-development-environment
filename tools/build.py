#!/usr/bin/env python3
"""payload/ 에서 files.json, VERSION, releases.json, package.json 의 version 을 다시 만든다. payload/ 의 파일을 고쳤으면 커밋하기 전에 실행한다.

사용법: python3 -B tools/build.py          다시 만든다. 내용이 그대로면 VERSION 의 날짜도 그대로 둔다.
        python3 -B tools/build.py --check  쓰지 않고, payload/ 와 어긋났으면 종료 코드 1 로 끝난다.

files.json 은 설치기가 파일을 견줄 때 쓰는 해시 목록이고, VERSION 은 설치한 버전을 알아보는 글이다.
package.json 의 version 은 VERSION 의 날짜다. npm 이 받는 모양(0 으로 시작하지 않는 수 셋)으로 바꾸어 적는다.
releases.json 은 나간 버전의 목록이고 새 것이 맨 앞이다. 설치한 PC 의 새 버전 알림이 원격에서 이 파일 하나만 읽는다.
  content, date   VERSION 의 내용과 날짜. 여기서 적는다. payload/ 가 바뀌면 changes 가 빈 줄을 맨 앞에 더한다.
  changes         바뀐 내용 한두 줄. 올리기 전에 사람이 적는다. 비어 있으면 tools/check_publish.py 가 멈춘다.
  required        꼭 받아야 하는 업데이트인지. 사람이 정한다. 이보다 앞 버전을 쓰는 PC 는 받을 때까지 세션을 열 때마다 알린다.
이미 나간 줄은 지우거나 고치지 않는다. 설치한 버전을 이 목록에서 찾아 그 뒤에 나온 것만 알리기 때문이다.
"""
from __future__ import annotations

import hashlib
import json
import sys
import time
import unicodedata
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PAYLOAD, CLAUDE = ROOT / "payload", "payload/claude/"


def digests() -> dict[str, str]:
    """payload/ 아래 파일의 경로(저장소 기준)와 sha256. git 이 빼는 파일은 세지 않는다."""
    files = (p for p in PAYLOAD.rglob("*") if p.is_file() and p.name != ".DS_Store" and "__pycache__" not in p.parts and p.suffix != ".pyc")
    found = {unicodedata.normalize("NFC", p.relative_to(ROOT).as_posix()): hashlib.sha256(p.read_bytes()).hexdigest() for p in files}
    return dict(sorted(found.items()))


def make() -> dict[str, str]:
    found = digests()
    files = [{"path": p.removeprefix(CLAUDE), "sha256": d} for p, d in found.items() if p.startswith(CLAUDE)]
    content = hashlib.sha256("\n".join(f"{p} {d}" for p, d in found.items()).encode()).hexdigest()[:12]
    plugin = json.loads((PAYLOAD / "plugins.json").read_bytes())["plugins"][0]
    rest = f"내용: {content}\n{plugin['id']}: {plugin['pin']['version']} {plugin['pin']['commit']}\n"
    path = ROOT / "VERSION"
    now = path.read_text(encoding="utf-8") if path.exists() else ""
    version = now if now.startswith("날짜: ") and now.partition("\n")[2] == rest else f"날짜: {time.strftime('%Y-%m-%d')}\n{rest}"
    date = version.splitlines()[0].removeprefix("날짜: ")
    package = json.loads((ROOT / "package.json").read_bytes())
    package["version"] = ".".join(str(int(n)) for n in date.split("-"))
    releases = json.loads((ROOT / "releases.json").read_bytes())
    if releases[0]["content"] != content:
        if releases[0]["changes"]:
            releases.insert(0, {"content": "", "date": "", "changes": [], "required": False})
        releases[0] |= {"content": content, "date": date}   # 바뀐 내용을 아직 적지 않은 맨 앞 줄은 나간 적이 없으므로 고쳐 쓴다
    return {"files.json": dump(files), "VERSION": version, "releases.json": dump(releases), "package.json": dump(package)}


def dump(value: list | dict) -> str:
    return json.dumps(value, ensure_ascii=False, indent=2) + "\n"


def main(args: list[str]) -> int:
    if args not in ([], ["--check"]):
        print(__doc__, file=sys.stderr)
        return 2
    made = make()
    stale = [n for n, text in made.items() if not (ROOT / n).exists() or (ROOT / n).read_text(encoding="utf-8") != text]
    if args:
        if stale:
            print(f"✘ payload/ 와 어긋난 파일: {', '.join(stale)}. python3 -B tools/build.py 로 다시 만드세요.", file=sys.stderr)
        return 1 if stale else 0
    for name in stale:
        (ROOT / name).write_text(made[name], encoding="utf-8")
    print(f"다시 만든 파일: {', '.join(stale) or '없음(이미 payload/ 와 같음)'}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
