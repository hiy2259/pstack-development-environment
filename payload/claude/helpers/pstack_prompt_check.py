#!/usr/bin/env python3
"""pstack 스킬을 부르는 프롬프트가 guides/pstack-prompt.md 형식(rules/pstack-prompt.md 가 가리킴)을 지키는지 검사한다.

사용법:
  python3 pstack_prompt_check.py <파일>  핸드오프 문서나 계획 문서를 검사한다.
  python3 pstack_prompt_check.py -       표준 입력 전체를 프롬프트 하나로 검사한다.
종료 코드: 0 통과, 1 형식 실패, 2 인자 오류나 읽을 수 없는 입력.
"""
import re
import sys
import unicodedata
from collections import namedtuple
from pathlib import Path

PREFIX = "/pstack:"
HANDOVER = "이어받기:"
STOP = "멈출 곳:"
NONE = "없음."

FORMATS = {
    "/pstack:poteto-mode": ("이어받기:", "읽을 것:", "완료 조건:", "보여 줄 증거:", "제약:", "멈출 곳:"),
}

HEADING = "## 다음 세션 프롬프트"
OPEN_FENCE = "```text"
CLOSE_FENCE = "```"
FENCE = re.compile(r"^ {0,3}(`{3,}|~{3,})(.*)$")
PLACEHOLDER = re.compile(r"<[^\s<>]{1,30}>")
CONTEXT_SENTENCE = ("개발, 검증, 인터뷰는 컨텍스트 때문에 멈추지 않고, Claude Code 가 컨텍스트를 압축하면 작업목록과 인터뷰 기록을 다시 열고 이어 갑니다. 맡은 일을 마쳐 멈출 때는 작업목록을 고친 뒤 다음 명령을 실행합니다.")
STOP_ENDING = re.compile(re.escape(CONTEXT_SENTENCE) + r" /handoff(\s.*)?$")
PATH_LEAD = "`'\"(「『["
PATH_TRAIL = "`'\",.;:!?)」』]"

Block = namedtuple("Block", "start end")


def check_formats():
    for command, tags in FORMATS.items():
        if not tags or tags[-1] != STOP:
            raise ValueError(f"FORMATS[{command!r}]의 마지막 꼬리표가 `{STOP}`이 아닙니다. guides/pstack-prompt.md 1.1절을 어깁니다.")


check_formats()


def nfc(text):
    return unicodedata.normalize("NFC", text)


def find(path):
    """적힌 그대로의 이름, 자모를 합친 이름, 자모를 풀어 쓴 이름의 차례로 찾은 경로. 리눅스는 셋을 다른 파일로 본다. 없으면 None."""
    return next((Path(name) for name in (path, nfc(path), unicodedata.normalize("NFD", path)) if Path(name).exists()), None)


def line_is(line, expected):
    return nfc(line).rstrip() == expected


def fenced_blocks(lines):
    blocks, opened = [], None
    for i, line in enumerate(lines):
        match = FENCE.match(line)
        if opened is None:
            if match:
                opened = (i, match.group(1))
        elif match and match.group(1)[0] == opened[1][0] and len(match.group(1)) >= len(opened[1]) \
                and not match.group(2).strip():
            blocks.append(Block(opened[0], i))
            opened = None
    if opened is not None:
        blocks.append(Block(opened[0], None))
    return blocks


def body_of(lines, block):
    return lines[block.start + 1:len(lines) if block.end is None else block.end]


def file_problems(lines, doc_path):
    blocks = fenced_blocks(lines)
    inside = {i for block in blocks for i in range(block.start, len(lines) if block.end is None else block.end + 1)}
    headings = [i for i, line in enumerate(lines) if i not in inside and line.startswith("## ")]
    mine = [i for i in headings if line_is(lines[i], HEADING)]
    if mine:
        return handoff_problems(lines, blocks, inside, headings, mine, doc_path)
    return plan_problems(lines, blocks)


def handoff_problems(lines, blocks, inside, headings, mine, doc_path):
    problems = []
    if len(mine) > 1:
        problems.append(f"`{HEADING}` 제목이 {len(mine)}개 있습니다. 하나만 두어야 합니다.")
    at = mine[-1]
    if headings[-1] != at:
        problems.append(
            f"`{HEADING}` 뒤에 `{lines[headings[-1]].rstrip()}` 제목({headings[-1] + 1}째 줄)이 있습니다. "
            "프롬프트 절이 마지막 절이어야 합니다."
        )
    own = [block for block in blocks if block.start > at]
    stray = [i + 1 for i in range(at + 1, len(lines)) if i not in inside and lines[i].strip()]
    if stray:
        problems.append(
            f"프롬프트 절의 코드 블록 밖에 글이 있습니다({', '.join(map(str, stray))}째 줄). 빈 줄만 둘 수 있습니다."
        )
    if not own:
        return problems + ["프롬프트 절에 코드 블록이 없습니다."]
    if len(own) > 1:
        problems.append(f"프롬프트 절에 코드 블록이 {len(own)}개 있습니다. 하나만 두어야 합니다.")
    return problems + block_problems(lines, own[0], doc_path)


def plan_problems(lines, blocks):
    prompts = [block for block in blocks if body_of(lines, block)[:1] and body_of(lines, block)[0].startswith(PREFIX)]
    if not prompts:
        return [
            f"검사할 프롬프트가 없습니다. 코드 블록 밖에 `{HEADING}` 제목이 없고, "
            f"첫 줄이 `{PREFIX}`으로 시작하는 코드 블록도 없습니다."
        ]
    return [f"{block.start + 1}째 줄 블록: {problem}" for block in prompts for problem in block_problems(lines, block)]


def block_problems(lines, block, own_path=None):
    problems = []
    if not line_is(lines[block.start], OPEN_FENCE):
        problems.append(f"코드 블록을 `{OPEN_FENCE}`로 열어야 합니다. 지금은 `{lines[block.start].strip()}`입니다.")
    if block.end is None:
        problems.append("프롬프트 코드 블록이 닫히지 않았습니다.")
    elif not line_is(lines[block.end], CLOSE_FENCE):
        problems.append(f"코드 블록을 `{CLOSE_FENCE}`로 닫아야 합니다. 지금은 `{lines[block.end].strip()}`입니다.")
    return problems + prompt_problems(body_of(lines, block), own_path)


def stdin_problems(text):
    lines = text.splitlines()
    while lines and not lines[0].strip():
        lines.pop(0)
    while lines and not lines[-1].strip():
        lines.pop()
    if len(lines) >= 2 and line_is(lines[0], OPEN_FENCE) and line_is(lines[-1], CLOSE_FENCE):
        lines = lines[1:-1]
    return prompt_problems(lines)


def prompt_problems(written, own_path=None):
    problems, body = [], [nfc(line) for line in written]
    blank = [n for n, line in enumerate(body, 1) if not line.strip()]
    if blank:
        problems.append(f"프롬프트에 빈 줄이 있습니다(블록 안 {', '.join(map(str, blank))}째 줄).")
    filled = [(n, line) for n, line in enumerate(body, 1) if line.strip()]
    if not filled:
        return problems + ["프롬프트가 비어 있습니다."]
    tilde = [n for n, line in filled if "~/" in line]
    if tilde:
        problems.append(f"프롬프트에 `~/`가 있습니다(블록 안 {', '.join(map(str, tilde))}째 줄). `/`로 시작하는 절대 경로로 씁니다.")
    holes = [m.group(0) for _, line in filled for m in PLACEHOLDER.finditer(line)]
    if holes:
        problems.append(f"프롬프트에 바꿔 넣을 자리가 남아 있습니다: {', '.join(holes)}")

    first = filled[0][1].rstrip()
    if not first.startswith(PREFIX):
        return problems + [f"첫 줄이 `{PREFIX}`로 시작하지 않습니다."]
    command = first.split()[0]
    tags = FORMATS.get(command)
    if tags is None:
        return problems + [
            f"`{command}`는 guides/pstack-prompt.md 2절에 형식이 없는 스킬입니다. 형식이 있는 스킬은 {', '.join(FORMATS)} 입니다."
        ]
    if first == command:
        problems.append(f"첫 줄의 `{command}` 뒤에 목표 글이 없습니다.")
    if len(body) != 1 + len(tags):
        problems.append(f"프롬프트가 {len(body)}줄입니다. {1 + len(tags)}줄이어야 합니다.")
    return problems + tag_problems(filled, tags, own_path, written)


def tag_problems(filled, tags, own_path, written):
    """filled 는 자모를 합친 줄이고, written 은 적힌 그대로의 줄이다. 경로는 적힌 그대로 찾아야 해서 함께 받는다."""
    problems, handover = [], None
    found = {tag: [] for tag in tags}
    order = []
    for index, (n, line) in enumerate(filled):
        tag = next((t for t in tags if line.startswith(t)), None)
        if tag is None:
            if index > 0:
                problems.append(f"블록 안 {n}째 줄이 꼬리표로 시작하지 않습니다: 「{line.strip()[:40].rstrip()}」")
            continue
        found[tag].append(line[len(tag):].strip())
        if tag == HANDOVER and handover is None:
            handover = written[n - 1].partition(":")[2].strip()
        if tag not in order:
            order.append(tag)
    for tag in tags:
        if not found[tag]:
            problems.append(f"꼬리표 `{tag}` 줄이 없습니다.")
        elif len(found[tag]) > 1:
            problems.append(f"꼬리표 `{tag}` 줄이 {len(found[tag])}번 나옵니다.")
        elif not found[tag][0]:
            hint = "비울 수 없습니다." if tag == STOP else f"적을 것이 없으면 `{NONE}`으로 적습니다."
            problems.append(f"꼬리표 `{tag}` 뒤에 내용이 없습니다. {hint}")
    if order != [tag for tag in tags if tag in order]:
        problems.append(
            f"꼬리표 차례가 바뀌었습니다. 지금은 {' '.join(order)} 차례이고, 정해진 차례는 {' '.join(tags)} 입니다."
        )

    stop = found[STOP][0] if found[STOP] else ""
    if stop == NONE:
        problems.append(f"`{STOP}`은 `{NONE}`으로 비울 수 없습니다. guides/pstack-prompt.md 1.1절의 컨텍스트 문장으로 끝냅니다.")
    elif stop and not STOP_ENDING.search(stop):
        problems.append(f"`{STOP}` 줄이 「{CONTEXT_SENTENCE} /handoff …」로 끝나지 않습니다.")
    if handover:
        problems += handover_problems(handover, own_path)
    return problems


def absolute_paths(text):
    for word in text.split():
        word = word.lstrip(PATH_LEAD).rstrip(PATH_TRAIL)
        if word.startswith("/"):
            yield word


def handover_problems(text, own_path):
    me = None if own_path is None else nfc(str(own_path.resolve()))
    if nfc(text) == NONE:
        if me is None:
            return []
        return [f"핸드오프 문서의 `{HANDOVER}`는 `{NONE}`일 수 없습니다. 이 문서의 절대 경로 {me} 를 적습니다."]
    paths = [(nfc(path), find(path)) for path in absolute_paths(text)]
    problems = [f"`{HANDOVER}` 줄의 경로가 없습니다: {path}" for path, file in paths if file is None]
    if me is not None and not any(me == path or file and me == nfc(str(file.resolve())) for path, file in paths):
        problems.append(f"`{HANDOVER}` 줄에 이 문서의 절대 경로 {me} 가 없습니다.")
    return problems


def main(argv):
    if len(argv) != 1:
        print("사용법: python3 pstack_prompt_check.py <파일 경로 또는 ->", file=sys.stderr)
        return 2
    if argv[0] == "-":
        try:
            text = sys.stdin.buffer.read().decode("utf-8")
        except UnicodeDecodeError as error:
            print(f"표준 입력을 읽을 수 없습니다: {error}", file=sys.stderr)
            return 2
        problems = stdin_problems(text)
    else:
        path = Path(argv[0])
        if not path.is_file():
            print(f"파일이 없습니다: {path}", file=sys.stderr)
            return 2
        try:
            text = path.read_text(encoding="utf-8")
        except (OSError, UnicodeDecodeError) as error:
            print(f"파일을 읽을 수 없습니다: {path}: {error}", file=sys.stderr)
            return 2
        problems = file_problems(text.splitlines(), path)
    for problem in problems:
        print(f"실패: {problem}")
    if problems:
        return 1
    print("통과")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
