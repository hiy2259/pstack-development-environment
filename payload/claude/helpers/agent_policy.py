#!/usr/bin/env python3
"""서브에이전트 역할 정책을 보고, 규칙 파일을 만들고, 어긋남을 검사한다.

    agent_policy.py show  [--project 폴더] [--json]   # 지금 적용되는 역할별 값과 출처(전역/프로젝트)
    agent_policy.py check [--project 폴더]            # 규칙 파일이 전역 정책과 같은지, 프로젝트 설정에 문제가 없는지(문제가 있으면 exit 1)
    agent_policy.py render                            # 전역 정책에서 rules/agent-roles.md, guides/agent-roles.md, rules/pstack-models.md 를 다시 쓴다

값은 settings.json 처럼 두 겹이다. 전역 설정 ~/.claude/policy/agent-roles.json 위에 프로젝트 설정
<프로젝트>/.claude/agent-roles.json 을 겹친다. --project 를 주지 않으면 CLAUDE_PROJECT_DIR, 없으면 지금 폴더에서
홈 폴더 앞까지 올라가며 프로젝트 설정을 찾는다. 겹쳐 쓰는 규칙(merge)은 훅 hooks/agent-role-policy.mjs 의 merge 와 같고,
이 설치기 저장소의 tests/hooks/agent-role-policy.test.mjs 가 두 결과를 견준다(설치되지 않는다).
"""
from __future__ import annotations

import difflib
import json
import os
import sys
from pathlib import Path

HOME = Path(os.environ.get("CLAUDE_CONFIG_DIR", Path.home() / ".claude"))
POLICY = Path(os.environ.get("AGENT_ROLE_POLICY", HOME / "policy" / "agent-roles.json"))
RULE = HOME / "rules" / "agent-roles.md"
PSTACK = HOME / "rules" / "pstack-models.md"
GUIDE = HOME / "guides" / "agent-roles.md"
MODELS = ["haiku", "sonnet", "opus"]
EFFORTS = ["low", "medium", "high", "xhigh"]


def load(path: Path = POLICY) -> dict:
    return json.loads(path.read_text(encoding="utf-8"))


def effort_text(efforts: list[str]) -> str:
    return ", ".join(efforts) if efforts else "기본값"


# ---- 겹쳐 쓰기(훅의 merge 와 같은 규칙) ----

def effort_rank(efforts: list[str]) -> int:
    return min(EFFORTS.index(e) for e in efforts) if efforts else -1


def lower_than(a: dict, b: dict) -> bool:
    return MODELS.index(a["model"]) < MODELS.index(b["model"]) or effort_rank(a["effort"]) < effort_rank(b["effort"])


def merge(policy: dict, project: dict | None) -> tuple[list[dict], list[str]]:
    roles = [{**r, "source": "전역"} for r in policy["roles"]]
    notes: list[str] = []
    if project is None:
        return roles, notes
    if not isinstance(project.get("roles"), list):
        return roles, ["프로젝트 설정에 roles 목록이 없어 전역 값만 씀"]
    for pr in project["roles"]:
        name = str((pr.get("name") if isinstance(pr, dict) else None) or "").strip()
        if not name:
            notes.append("이름 없는 역할을 건너뜀")
            continue
        if "model" in pr and pr["model"] not in MODELS:
            notes.append(f"「{name}」의 모델 {pr['model'] if pr['model'] is not None else 'null'} 은 {'·'.join(MODELS)} 가 아니라서 건너뜀")
            continue
        if "effort" in pr and (not isinstance(pr["effort"], list) or any(e not in EFFORTS for e in pr["effort"])):
            notes.append(f"「{name}」의 effort 는 {'·'.join(EFFORTS)} 가운데에서 목록으로 적어야 해서 건너뜀(max 는 「max 지시:」 줄로만 씀)")
            continue
        idx = next((i for i, r in enumerate(roles) if r["name"] == name), -1)
        if idx < 0:
            if not pr.get("model"):
                notes.append(f"새 역할 「{name}」에 모델이 없어 건너뜀")
                continue
            roles.append({"name": name, "does": str(pr.get("does") or ""), "model": pr["model"],
                          "effort": pr.get("effort") or [], "source": "프로젝트"})
            continue
        g = roles[idx]
        nxt = {**g, "model": pr.get("model", g["model"]), "effort": pr.get("effort", g["effort"]), "source": "프로젝트"}
        if g.get("protected") and lower_than(nxt, g):
            notes.append(f"검증 역할 「{name}」은 프로젝트에서 낮출 수 없어 전역 값을 씀")
            continue
        roles[idx] = nxt
    return roles, notes


def project_file(policy: dict, explicit: str | None) -> Path | None:
    rel = policy.get("project_file", ".claude/agent-roles.json")
    if explicit:
        return Path(explicit).expanduser().resolve() / rel
    home = Path.home().resolve()
    if os.environ.get("CLAUDE_PROJECT_DIR"):
        dirs = [Path(os.environ["CLAUDE_PROJECT_DIR"]).resolve()]
    else:
        d, dirs = Path.cwd().resolve(), []
        while d != home and d != d.parent:
            dirs.append(d)
            d = d.parent
    for d in dirs:
        if d != home and (d / rel).is_file():
            return d / rel
    return None


def effective(policy: dict, explicit: str | None) -> tuple[Path | None, list[dict], list[str]]:
    path = project_file(policy, explicit)
    if path is None or not path.is_file():
        notes = [f"프로젝트 설정 {path} 이 없어 전역 값만 씀"] if explicit else []
        roles, _ = merge(policy, None)
        return None, roles, notes
    try:
        project = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as e:
        roles, _ = merge(policy, None)
        return path, roles, [f"프로젝트 설정 {path} 을 읽지 못해 전역 값만 씀({e})"]
    roles, notes = merge(policy, project if isinstance(project, dict) else {})
    return path, roles, notes


# ---- 규칙 파일 만들기(전역 정책만) ----

def render_rule(p: dict) -> str:
    """늘 실리는 규칙. 예외, 낮추는 조건, 프로젝트 설정은 render_guide 가 참고 문서로 쓴다."""
    L = [
        "# 서브에이전트 역할 정책",
        "",
        "이 파일은 `~/.claude/policy/agent-roles.json` 에서 만든다(`python3 ~/.claude/helpers/agent_policy.py render`). "
        "값을 바꾸려면 정책 파일을 고치고 다시 만든다. 예외, 검증 역할을 낮추는 조건, 프로젝트마다 값을 바꾸는 법은 "
        "`~/.claude/guides/agent-roles.md` 에 있다.",
        "",
        "- Agent 도구로 담당을 띄울 때는 지시문의 처음 15줄 안에 `역할: <이름>` 줄을 둔다. 스킬이 첫 줄을 정해 두었으면(pstack 의 `worker.md` 줄 등) 그 줄을 첫 줄로 두고 역할 줄은 그다음에 둔다. 이름은 아래 표나 프로젝트 설정에 있는 것을 그대로 쓴다.",
        "- 전역 훅 `~/.claude/hooks/agent-role-policy.mjs` 가 그 역할의 모델과 effort 를 정책 값으로 바꿔 넣는다. "
        "호출에 model 과 effort 를 적지 않아도 된다. 적은 effort 는 표의 그 역할 칸에 있는 값일 때만 그대로 돌고, 아니면 칸의 첫 값으로 바뀐다. "
        "역할 줄이 없거나 정책에 없는 이름이면 호출이 막힌다.",
        "- 「개발」의 기본은 xhigh 다. 한두 곳을 정해진 대로 고치는 단순한 일은 effort 에 medium 을, 그 밖에 판단이 적은 일은 high 를 적어 띄운다.",
        f"- 원칙: {p['principle']}",
        "",
        "| 역할 | 하는 일 | 모델 | effort |",
        "|---|---|---|---|",
    ]
    for r in p["roles"]:
        cand = f" (증명 뒤 {r['candidate'].capitalize()} 후보)" if r.get("candidate") else ""
        L.append(f"| {r['name']} | {r['does']} | {r['model'].capitalize()}{cand} | {effort_text(r['effort'])} |")
    L += [
        "",
        f"- 경계: {p['boundary']}",
        f"- 올림: {p['escalation']} 훅은 지시문에 `올림: <까닭>` 줄이 있으면 역할의 모델보다 한 단계 위(Haiku → Sonnet → Opus)로 띄운다.",
        f"- effort max 는 사용자가 지시했을 때만 쓴다. 지시문에 `{p['max_directive']} <사용자 원문>` 줄을 두어야 훅이 통과시킨다.",
        "- pstack 담당(`pstack:` 으로 시작하는 종류)은 역할 줄이 없으면 `pstack-models.md`(이 정책에서 만든 사본)의 값을 호출의 model 과 effort 에 적어 띄운다.",
        "",
    ]
    return "\n".join(L)


def render_guide(p: dict) -> str:
    """rules/agent-roles.md 에서 옮긴 내용. 규칙 파일과 함께 render 가 만든다."""
    protected = ", ".join(r["name"] for r in p["roles"] if r.get("protected"))
    L = [
        "# agent-roles.md 참고 문서",
        "이 파일은 `~/.claude/rules/agent-roles.md` 에서 옮긴 내용이다. 규칙 파일과 함께 "
        "`~/.claude/policy/agent-roles.json` 에서 만든다(`python3 ~/.claude/helpers/agent_policy.py render`). "
        "사용자가 2026. 12. 21.에 정했다. 규칙 파일과 이 파일이 다르면 규칙 파일을 따른다.",
        "",
        "## 예외",
        "- pstack 담당(`pstack:` 으로 시작하는 종류)은 역할 줄이 없으면 `pstack-models.md`(이 정책에서 만든 사본)의 값으로 띄운다. "
        "다만 호출에 model 이 없거나 정책에 없는 모델과 effort 조합이면 막힌다. model 이 없으면 담당 정의의 model 줄이 쓰이는데, 그 줄은 Claude Code 가 모르는 Cursor 이름일 수 있기 때문이다. "
        f"{', '.join(p['passthrough_types'])} 담당은 각자 정의된 모델로 돈다. `claude -p` 세션에서는 훅이 아무것도 하지 않는다.",
        "- 검증 역할(관문 검증, interrogate)은 지난 관문에서 찾은 결함을 다시 심어, 바꾸기 전과 같은 수 이상을 잡는다고 증명한 뒤에만 낮춘다. 후보 표시가 있는 역할은 표본 대조로 증명한 뒤에 낮춘다. 대조와 사실 확인, 탐색과 조사, 한국어 점검은 2026. 12. 21. 견주기에서 Opus 와 같은 수를 찾아 Sonnet 으로 낮췄다.",
        "",
        "## 프로젝트 설정",
        f"- 프로젝트마다 다르게 둘 값은 `<프로젝트>/{p.get('project_file', '.claude/agent-roles.json')}` 에 적는다. "
        "적은 역할만 전역 값을 덮고, 전역에 없는 이름이면 그 프로젝트의 새 역할이 된다. 이 파일은 프로젝트 지침이므로 프로젝트 세션에서 고쳐도 된다.",
        "- 모델은 haiku, sonnet, opus 가운데 하나를 적고, effort 는 low, medium, high, xhigh 가운데에서 목록으로 적는다. max 는 적을 수 없다. "
        f"{protected} 는 프로젝트에서 낮출 수 없고 올리는 것만 된다.",
        "- pstack 담당은 역할 줄을 적었을 때만 프로젝트 값을 따른다. 역할 줄이 없으면 전역 `pstack-models.md` 대로 돈다.",
        "- 지금 적용되는 값과 출처는 `python3 ~/.claude/helpers/agent_policy.py show --project <프로젝트 폴더>` 로 보고, "
        "고친 뒤에는 `check --project <프로젝트 폴더>` 로 검사한다.",
        "",
        "```json",
        '{"roles": [',
        '  {"name": "탐색과 조사", "model": "sonnet", "effort": ["high"], "why": "이 프로젝트는 문서만 찾아 읽는다"},',
        '  {"name": "화면 캡처 정리", "does": "캡처를 정해진 표로 옮긴다", "model": "haiku"}',
        "]}",
        "```",
        "",
    ]
    return "\n".join(L)


def render_pstack(p: dict, existing: str | None = None) -> str:
    lines: dict[str, str] = {}
    for r in p["roles"]:
        for name, efforts in (r.get("pstack") or {}).items():
            efforts = efforts or r["effort"]
            lines[name] = ", ".join(f"{r['model']} {e}" for e in efforts) if efforts else r["model"]
    order = []
    if existing:  # 지금 파일의 줄 차례를 지켜 diff 를 작게 한다
        for ln in existing.splitlines():
            if ln and not ln.startswith("#") and ":" in ln:
                name = ln.split(":", 1)[0].strip()
                if name in lines and name not in order:
                    order.append(name)
    order += [n for n in lines if n not in order]
    return "\n".join(p["pstack_header"] + [f"{n}: {lines[n]}" for n in order]) + "\n"


def targets(p: dict) -> dict[Path, str]:
    existing = PSTACK.read_text(encoding="utf-8") if PSTACK.exists() else None
    return {RULE: render_rule(p), GUIDE: render_guide(p), PSTACK: render_pstack(p, existing)}


def global_problems(p: dict) -> list[str]:
    out = []
    names = [r["name"] for r in p["roles"]]
    if len(names) != len(set(names)):
        out.append("전역 정책의 역할 이름이 겹칩니다")
    for r in p["roles"]:
        if r["model"] not in MODELS:
            out.append(f"전역 역할 「{r['name']}」의 모델 {r['model']} 은 {'·'.join(MODELS)} 가 아닙니다")
        if any(e not in EFFORTS for e in r["effort"]):
            out.append(f"전역 역할 「{r['name']}」의 effort {r['effort']} 에 쓸 수 없는 값이 있습니다(max 는 기본값으로 두지 않음)")
    return out


def main(argv: list[str]) -> int:
    args = list(argv)
    cmd = args.pop(0) if args and not args[0].startswith("-") else "show"
    explicit = None
    if "--project" in args:
        i = args.index("--project")
        explicit = args[i + 1] if i + 1 < len(args) else "."
    as_json = "--json" in args
    p = load()
    problems = global_problems(p)

    if cmd == "show":
        path, roles, notes = effective(p, explicit)
        if as_json:
            print(json.dumps({"project_file": str(path) if path else None, "notes": notes,
                              "roles": [{k: r[k] for k in ("name", "model", "effort", "source")} for r in roles]},
                             ensure_ascii=False, indent=1))
            return 0
        print(f"전역 설정: {POLICY}")
        print(f"프로젝트 설정: {path if path else '없음'}")
        print("| 역할 | 모델 | effort | 출처 |\n|---|---|---|---|")
        for r in roles:
            print(f"| {r['name']} | {r['model']} | {effort_text(r['effort'])} | {r['source']} |")
        for n in problems + notes:
            print(f"알림: {n}")
        return 0

    if cmd not in ("render", "check"):
        print(__doc__)
        return 2
    if problems:
        for n in problems:
            print(f"문제: {n}", file=sys.stderr)
        return 2
    status = 0
    for path, text in targets(p).items():
        old = path.read_text(encoding="utf-8") if path.exists() else ""
        if old == text:
            print(f"{path}: 정책과 같음")
            continue
        if cmd == "render":
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(text, encoding="utf-8")
            print(f"{path}: 다시 씀")
        else:
            print(f"{path}: 정책과 다름")
            sys.stdout.writelines(difflib.unified_diff(old.splitlines(True), text.splitlines(True), "지금 파일", "정책에서 만든 것"))
            status = 1
    if cmd == "check":
        path, _, notes = effective(p, explicit)
        if path:
            print(f"{path}: " + ("문제 없음" if not notes else "문제 있음"))
        for n in notes:
            print(f"문제: {n}")
        if notes:
            status = 1
    return status


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
