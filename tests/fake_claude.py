#!/usr/bin/env python3
"""시험용 가짜 claude. 설치기가 부르는 plugin 명령만 흉내 낸다. 내려받지 않고 기록 파일과 settings.json 만 진짜처럼 고친다.

진짜 claude 2.1.357 에서 본 것을 따른다. 등록과 설치는 settings.json 의 두 칸을 함께 고쳐 자기 서식으로 다시 쓰고,
설정에 적힌 주소와 다른 주소로 등록하면 거절한다. 마켓플레이스를 지우면 거기서 깐 플러그인이 범위와 상관없이 함께 지워진다.
공식 마켓플레이스는 등록되어 있지 않으면 install 이 스스로 등록하고 settings.json 에는 적지 않는다(2.1.353 과 2.1.358 에서 봄). 거기서 깐 플러그인의 버전은 커밋의 앞 12자다.
FAKE_CLAUDE_FAIL 에 명령의 일부를 넣으면 그 명령이 실패하고, FAKE_CLAUDE_SKIP 에 넣으면 아무것도 하지 않고 성공한다. FAKE_CLAUDE_OFFICIAL 은 공식 마켓플레이스의 지금 커밋이다.
"""
import json
import os
import sys
from pathlib import Path

ROOT = Path(os.environ.get("CLAUDE_CONFIG_DIR") or Path(os.environ["HOME"]) / ".claude")
KNOWN, INSTALLED, SETTINGS = ROOT / "plugins/known_marketplaces.json", ROOT / "plugins/installed_plugins.json", ROOT / "settings.json"
VERSIONS = {"559923e0c8236ab1ca43d0ccf56a634248053548": "0.15.51", "ce8683f0eba8cddb91de4dcd151425ff73e60498": "1.0.0"}
OFFICIAL, OFFICIAL_HEAD = "claude-plugins-official", os.environ.get("FAKE_CLAUDE_OFFICIAL", "3" * 40)
NAMES = {"cursor/plugins": "cursor-plugins", "snflkd/fluent-korean": "fluent-korean"}


def load(path, empty):
    text = path.read_text(encoding="utf-8") if path.exists() else ""
    return json.loads(text) if text else empty


def save(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def main(args):
    text = " ".join(args)
    if args == ["--version"]:
        print(os.environ.get("FAKE_CLAUDE_VERSION", "2.1.357") + " (Claude Code)")
        return 0
    if os.environ.get("FAKE_CLAUDE_FAIL") and os.environ["FAKE_CLAUDE_FAIL"] in text:
        print("가짜 실패", file=sys.stderr)
        return 1
    if os.environ.get("FAKE_CLAUDE_SKIP") and os.environ["FAKE_CLAUDE_SKIP"] in text:
        return 0
    known, installed, settings = load(KNOWN, {}), load(INSTALLED, {"version": 2, "plugins": {}}), load(SETTINGS, {})
    before = json.dumps(settings)
    scope = args[args.index("-s") + 1] if "-s" in args else "user"
    spot = {"scope": scope, **({} if scope == "user" else {"projectPath": os.getcwd()})}
    others = lambda name: [r for r in installed["plugins"].get(name, []) if {k: r.get(k) for k in spot} != spot]
    if args[:3] == ["plugin", "marketplace", "add"]:
        url, _, ref = args[3].partition("#")
        name, source = NAMES[url.removeprefix("https://github.com/").removesuffix(".git")], {"source": "git", "url": url, "ref": ref}
        declared = settings.get("extraKnownMarketplaces", {}).get(name)
        if declared and declared["source"] != source:
            print("설정에 적힌 주소와 다릅니다", file=sys.stderr)
            return 1
        known[name] = {"source": source}
        settings.setdefault("extraKnownMarketplaces", {})[name] = {"source": source}
        save(KNOWN, known)
    elif args[:3] == ["plugin", "marketplace", "remove"]:
        known.pop(args[3])
        settings.get("extraKnownMarketplaces", {}).pop(args[3], None)
        installed["plugins"] = {k: v for k, v in installed["plugins"].items() if not k.endswith("@" + args[3])}
        save(KNOWN, known)
        save(INSTALLED, installed)
    elif args[:2] in (["plugin", "install"], ["plugin", "update"]):
        market = args[2].split("@")[1]
        if market == OFFICIAL:
            known.setdefault(market, {"source": {"source": "github", "repo": "anthropics/claude-plugins-official"}})
            save(KNOWN, known)
            ref, version = OFFICIAL_HEAD, OFFICIAL_HEAD[:12]
        else:
            ref = known[market]["source"].get("ref", "0" * 40)
            version = VERSIONS.get(ref, "0.0.1")
        installed["plugins"][args[2]] = [*others(args[2]), {**spot, "version": version, "gitCommitSha": ref, "installPath": "/없음"}]
        if scope == "user":
            settings.setdefault("enabledPlugins", {})[args[2]] = True
        save(INSTALLED, installed)
    elif args[:2] == ["plugin", "uninstall"]:
        installed["plugins"][args[2]] = others(args[2])
        if not installed["plugins"][args[2]]:
            del installed["plugins"][args[2]]
        settings.get("enabledPlugins", {}).pop(args[2], None)
        save(INSTALLED, installed)
    elif args[:3] == ["plugin", "list", "--json"]:
        on = settings.get("enabledPlugins", {})
        print(json.dumps([{"id": k, "version": v[0]["version"], "enabled": on.get(k) is True} for k, v in installed["plugins"].items()]))
    else:
        print("모르는 명령: " + text, file=sys.stderr)
        return 1
    if json.dumps(settings) != before:
        save(SETTINGS, settings)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
