#!/usr/bin/env python3
import importlib.util
import os
import re
import shutil
import subprocess
import sys
import tempfile
import unicodedata
import unittest
from pathlib import Path

SCRIPT = Path(__file__).resolve().parents[2] / "payload/claude/helpers/pstack_prompt_check.py"
# 형식(2절)과 예시(3절)는 rules/pstack-prompt.md 에서 guides/pstack-prompt.md 로 옮겼다.
RULE = Path(__file__).resolve().parents[2] / "payload/claude/guides/pstack-prompt.md"
HEADING = "## 다음 세션 프롬프트"
BODY = (
    "# 핸드오프\n\n## 작업목록 연결\n- 작업목록: .handoff/작업목록_시험.md\n- 다음 작업: 1\n\n"
    "## 이 세션에서 한 일\n1. 시험 문서를 만들었다.\n\n"
)
PLAN = "# 진행 방식\n\n## 1단계\n\n"


def fenced(lines, opener="```text"):
    return f"{opener}\n" + "\n".join(lines) + "\n```\n"


def section(lines, lead="", trail=""):
    return f"{HEADING}\n\n{lead}{fenced(lines)}{trail}"


def rule_section(title):
    rule = RULE.read_text(encoding="utf-8")
    level = len(title.split()[0])
    match = re.search(rf"^{re.escape(title)}.*?\n(.*?)(?=^#{{1,{level}}} |\Z)", rule, re.S | re.M)
    if match is None:
        raise AssertionError(f"rule has no {title} section")
    return match.group(1)


def rule_example(title):
    block = re.search(r"^```text\n(.*?)\n```$", rule_section(title), re.S | re.M)
    if block is None:
        raise AssertionError(f"{title} has no text block")
    return block.group(1)


def load_checker():
    spec = importlib.util.spec_from_file_location("pstack_prompt_check", SCRIPT)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class PstackPromptCheckTest(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(os.path.realpath(tempfile.mkdtemp(prefix="pstack-prompt-")))
        self.handoff = self.tmp / "proj" / ".handoff"
        self.handoff.mkdir(parents=True)
        self.doc = self.handoff / "2026-11-14-1300-시험-문서.md"
        self.plan = self.tmp / "proj" / "진행-방식.md"
        self.task_list = self.handoff / "작업목록_시험.md"
        self.task_list.write_text("# 작업목록: 시험\n", encoding="utf-8")

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def lines(self, **replace):
        lines = {
            "command": "/pstack:poteto-mode 시험 목표를 이룹니다. 지금은 검사기가 없습니다.",
            "handover": f"이어받기: 핸드오프 문서 {self.doc}, 작업목록 {self.task_list} 의 1번 「검사기」만 진행합니다.",
            "read": "읽을 것: 없음.",
            "done": "완료 조건: (1) 시험이 모두 통과합니다.",
            "evidence": "보여 줄 증거: 실행한 명령과 출력, 커밋 해시.",
            "limits": "제약: 원격에 올리지 않습니다.",
            "stop": "멈출 곳: 1번을 끝내면 멈춥니다. 개발, 검증, 인터뷰는 컨텍스트 때문에 멈추지 않고, Claude Code 가 컨텍스트를 압축하면 "
                    "작업목록과 인터뷰 기록을 다시 열고 이어 갑니다. 맡은 일을 마쳐 멈출 때는 "
                    "작업목록을 고친 뒤 다음 명령을 실행합니다. /handoff 지금까지 작업한 모든 내용을 저장해 주세요.",
        }
        lines.update(replace)
        return [line for line in lines.values() if line is not None]

    def run_check(self, *args, stdin=None):
        return subprocess.run(
            [sys.executable, str(SCRIPT), *map(str, args)],
            input=stdin, capture_output=True,
            env=dict(os.environ, PYTHONIOENCODING="utf-8"),
        )

    def check(self, text, path=None):
        path = path or self.doc
        path.write_text(text, encoding="utf-8")
        return self.run_check(path)

    def check_stdin(self, text):
        return self.run_check("-", stdin=text.encode("utf-8"))

    def assert_passed(self, result):
        out = result.stdout.decode("utf-8")
        self.assertEqual((result.returncode, out), (0, "통과\n"), out + result.stderr.decode("utf-8"))

    def assert_failed(self, result, *needles):
        out = result.stdout.decode("utf-8")
        self.assertEqual(result.returncode, 1, out + result.stderr.decode("utf-8"))
        failures = out.splitlines()
        self.assertTrue(failures and all(line.startswith("실패: ") for line in failures), out)
        for needle in needles:
            self.assertTrue(any(needle in line for line in failures), f"{needle!r} not in:\n{out}")
        return out

    def assert_passes(self, text, path=None):
        self.assert_passed(self.check(text, path))

    def assert_fails(self, text, *needles, path=None):
        return self.assert_failed(self.check(text, path), *needles)


    def test_rule_handoff_example_passes(self):
        prompt = rule_example("### 3.1")
        paths = re.findall(r"/\S+?\.md(?=[\s,.]|$)", prompt)
        self.assertEqual(len(paths), 2, paths)
        for path in paths:
            prompt = prompt.replace(path, str(self.task_list if "/작업목록_" in path else self.doc))
        self.assert_passes(BODY + f"{HEADING}\n\n```text\n{prompt}\n```\n")

    def test_rule_conversation_example_passes_on_stdin(self):
        self.assert_passed(self.check_stdin(rule_example("### 3.2") + "\n"))

    def test_rule_conversation_example_passes_in_plan_document(self):
        self.assert_passes(PLAN + fenced([rule_example("### 3.2")]), path=self.plan)

    def test_formats_match_rule_section_2(self):
        rule_formats = {}
        for command, table in re.findall(r"^### 2\.\d+ `(/pstack:[^`]+)`\n(.*?)(?=^##+ |\Z)",
                                         rule_section("## 2."), re.S | re.M):
            rule_formats[command] = tuple(re.findall(r"^\| `([^`]+)` \|", table, re.M))
        self.assertTrue(rule_formats)
        self.assertEqual(load_checker().FORMATS, rule_formats)

    def test_format_not_ending_with_stop_fails_on_load(self):
        broken = self.tmp / "pstack_prompt_check.py"
        source = SCRIPT.read_text(encoding="utf-8")
        broken.write_text(
            source.replace("FORMATS = {\n", 'FORMATS = {\n    "/pstack:why": ("이어받기:", "제약:"),\n', 1),
            encoding="utf-8",
        )
        result = subprocess.run([sys.executable, str(broken), "-"], input=b"", capture_output=True)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("/pstack:why", result.stderr.decode("utf-8"))


    def test_minimal_document_passes(self):
        self.assert_passes(BODY + section(self.lines()))

    def test_headings_inside_code_blocks_do_not_count(self):
        quoted = "````markdown\n## 다음 세션 프롬프트\n\n```text\n옛 프롬프트\n```\n## 부록\n````\n\n"
        self.assert_passes(BODY + quoted + section(self.lines()))

    def test_quoted_old_prompt_before_section_is_not_checked(self):
        quoted = "옛 형식은 아래와 같았다.\n\n```text\n/pstack:poteto-mode 옛 형식\n단계 N 을 진행합니다.\n```\n\n"
        self.assert_passes(BODY + quoted + section(self.lines()))

    def test_heading_only_inside_code_block_leaves_nothing_to_check(self):
        self.assert_fails(BODY + "```markdown\n" + section(self.lines()) + "```\n", "검사할 프롬프트가 없습니다")

    def test_misspelled_heading_is_checked_as_plan_document(self):
        text = BODY + section(self.lines(handover="이어받기: 없음.")).replace(HEADING, "## 다음 세션 시작 프롬프트")
        self.assert_passes(text)

    def test_two_headings(self):
        self.assert_fails(BODY + section(self.lines()) + "\n" + section(self.lines()), "제목이 2개")

    def test_heading_is_not_last(self):
        self.assert_fails(BODY + section(self.lines()) + "\n## 부록\n", "`## 부록` 제목")

    def test_prose_before_block(self):
        self.assert_fails(BODY + section(self.lines(), lead="아래를 붙여 넣으세요.\n\n"), "코드 블록 밖에 글")

    def test_prose_after_block(self):
        self.assert_fails(BODY + section(self.lines(), trail="\n다른 후보도 있습니다.\n"), "코드 블록 밖에 글")

    def test_block_must_open_with_text(self):
        text = BODY + f"{HEADING}\n\n" + fenced(self.lines(), opener="```markdown")
        self.assert_fails(text, "```text`로 열어야")

    def test_no_block(self):
        self.assert_fails(BODY + f"{HEADING}\n\n" + "\n".join(self.lines()) + "\n", "코드 블록이 없습니다")

    def test_two_blocks(self):
        text = BODY + section(self.lines(), trail="\n" + fenced(self.lines()))
        self.assert_fails(text, "코드 블록이 2개")

    def test_unclosed_block(self):
        text = BODY + f"{HEADING}\n\n```text\n" + "\n".join(self.lines()) + "\n"
        self.assert_fails(text, "닫히지 않았습니다")

    def test_handover_none_fails_in_handoff_document(self):
        self.assert_fails(BODY + section(self.lines(handover="이어받기: 없음.")), "`없음.`일 수 없습니다")

    def test_handover_without_own_path(self):
        other = self.handoff / "2026-11-13-0900-지난-문서.md"
        other.write_text("# 지난 문서\n", encoding="utf-8")
        handover = f"이어받기: 핸드오프 문서 {other}, 작업목록 {self.task_list} 의 1번만 진행합니다."
        self.assert_fails(BODY + section(self.lines(handover=handover)), "이 문서의 절대 경로")

    def test_handover_without_task_list_passes(self):
        handover = f"이어받기: 핸드오프 문서 {self.doc} 의 1번만 진행합니다."
        self.assert_passes(BODY + section(self.lines(handover=handover)))

    def test_handover_path_missing_on_disk(self):
        gone = self.handoff / "작업목록_없는-목록.md"
        handover = f"이어받기: 핸드오프 문서 {self.doc}, 작업목록 {gone} 의 1번만 진행합니다."
        self.assert_fails(BODY + section(self.lines(handover=handover)), f"경로가 없습니다: {gone}")

    def test_decomposed_hangul_paths_match(self):
        nfd = Path(unicodedata.normalize("NFD", str(self.doc)))
        self.assert_passes(BODY + section(self.lines()), path=nfd)

    def test_path_with_mixed_hangul_forms_is_found_as_written(self):
        """폴더는 자모를 합친 이름이고 파일은 풀어 쓴 이름이다. 모두 합치거나 모두 풀면 리눅스에서 찾지 못한다."""
        folder = self.handoff / "자료"
        folder.mkdir()
        mixed = folder / unicodedata.normalize("NFD", "계획-문서.md")
        mixed.write_text("# 계획\n", encoding="utf-8")
        self.assertNotIn(str(mixed), [unicodedata.normalize(form, str(mixed)) for form in ("NFC", "NFD")])
        handover = f"이어받기: 핸드오프 문서 {self.doc}, 계획 {mixed} 의 1번만 진행합니다."
        self.assert_passes(BODY + section(self.lines(handover=handover)))
        self.assert_passed(self.check_stdin("\n".join(self.lines(handover=f"이어받기: 계획 {mixed} 의 1번."))))

    def test_document_in_decomposed_hangul_passes(self):
        text = unicodedata.normalize("NFD", BODY + section(self.lines()))
        self.assert_passes(text)
        self.assert_fails(text.replace(unicodedata.normalize("NFD", "제약:"), "없는 꼬리표:"), "꼬리표 `제약:` 줄이 없습니다")

    def test_plan_with_two_valid_blocks_passes(self):
        lines = self.lines(handover=f"이어받기: 작업목록 {self.task_list} 의 1번만 진행합니다.")
        text = PLAN + fenced(lines) + "\n## 2단계\n\n" + fenced(self.lines(handover="이어받기: 없음."))
        self.assert_passes(text, path=self.plan)

    def test_plan_reports_line_of_broken_block(self):
        head = PLAN + fenced(self.lines(handover="이어받기: 없음.")) + "\n## 2단계\n\n"
        broken_line = head.count("\n") + 1
        first_line = PLAN.count("\n") + 1
        text = head + fenced(self.lines(handover="이어받기: 없음.", limits=None))
        output = self.assert_fails(text, f"{broken_line}째 줄 블록: 꼬리표 `제약:` 줄이 없습니다", path=self.plan)
        self.assertNotIn(f"{first_line}째 줄 블록", output)

    def test_plan_block_must_open_with_text(self):
        text = PLAN + fenced(self.lines(handover="이어받기: 없음."), opener="```markdown")
        self.assert_fails(text, f"{PLAN.count(chr(10)) + 1}째 줄 블록: 코드 블록을 ````text`로 열어야", path=self.plan)

    def test_plan_handover_none_passes(self):
        self.assert_passes(PLAN + fenced(self.lines(handover="이어받기: 없음.")), path=self.plan)

    def test_file_without_prompt_or_heading(self):
        text = PLAN + "```python\nprint('hello')\n```\n"
        self.assert_fails(text, "검사할 프롬프트가 없습니다", path=self.plan)


    def test_stdin_prompt_passes(self):
        self.assert_passed(self.check_stdin("\n".join(self.lines(handover="이어받기: 없음.")) + "\n"))

    def test_stdin_fenced_with_surrounding_blank_lines_passes(self):
        self.assert_passed(self.check_stdin("\n\n" + fenced(self.lines(handover="이어받기: 없음.")) + "\n\n"))

    def test_stdin_blank_line_fails(self):
        lines = self.lines(handover="이어받기: 없음.")
        lines.insert(2, "")
        self.assert_failed(self.check_stdin("\n".join(lines)), "빈 줄이 있습니다")

    def test_stdin_handover_none_passes_but_missing_path_fails(self):
        gone = self.tmp / "없는-계획.md"
        self.assert_failed(self.check_stdin("\n".join(self.lines(handover=f"이어받기: 계획 {gone} 의 1단계."))),
                           f"경로가 없습니다: {gone}")

    def test_stdin_handover_folder_passes(self):
        self.assert_passed(self.check_stdin("\n".join(self.lines(handover=f"이어받기: 폴더 {self.handoff} 의 문서."))))

    def test_stdin_empty_fails(self):
        self.assert_failed(self.check_stdin("\n\n"), "비어 있습니다")

    def test_stdin_not_utf8_exits_2(self):
        self.assertEqual(self.run_check("-", stdin=b"\xff\xfe\x00").returncode, 2)


    def test_unknown_skill_fails_without_tag_checks(self):
        prompt = ["/pstack:interrogate 이 설계를 공격해 주세요.", "대상: 없음."]
        output = self.assert_failed(self.check_stdin("\n".join(prompt)), "guides/pstack-prompt.md 2절에 형식이 없는 스킬")
        self.assertNotIn("꼬리표", output)

    def test_eight_lines(self):
        lines = self.lines()
        lines.insert(4, "(2) 검사기가 통과를 출력합니다.")
        output = self.assert_fails(BODY + section(lines), "8줄입니다", "5째 줄이 꼬리표로 시작하지 않습니다")
        self.assertNotIn("없습니다. 적을 것이", output)

    def test_blank_line_inside_block(self):
        lines = self.lines()
        lines.insert(1, "")
        self.assert_fails(BODY + section(lines), "빈 줄이 있습니다")

    def test_command_without_goal(self):
        self.assert_fails(BODY + section(self.lines(command="/pstack:poteto-mode")), "목표 글이 없습니다")

    def test_wrong_command(self):
        self.assert_fails(BODY + section(self.lines(command="/poteto-mode 시험 목표를 이룹니다.")), "로 시작하지 않습니다")

    def test_swapped_tags_report_order_not_missing(self):
        lines = self.lines()
        lines[2], lines[3] = lines[3], lines[2]
        output = self.assert_fails(BODY + section(lines), "차례가 바뀌었습니다")
        self.assertNotIn("줄이 없습니다", output)

    def test_missing_tag_reports_missing_not_order(self):
        output = self.assert_fails(BODY + section(self.lines(limits=None)), "`제약:` 줄이 없습니다", "6줄입니다")
        self.assertNotIn("차례", output)

    def test_duplicated_tag(self):
        self.assert_fails(
            BODY + section(self.lines(evidence="제약: 진짜 모델을 부르지 않습니다.")),
            "`제약:` 줄이 2번", "`보여 줄 증거:` 줄이 없습니다",
        )

    def test_empty_tag(self):
        self.assert_fails(BODY + section(self.lines(limits="제약:")), "`제약:` 뒤에 내용이 없습니다")

    def test_home_shorthand(self):
        self.assert_fails(BODY + section(self.lines(read="읽을 것: ~/.claude/rules/handoff.md 5절.")), "`~/`")

    def test_placeholder(self):
        self.assert_fails(BODY + section(self.lines(done="완료 조건: (1) <계획> 의 단계가 끝납니다.")), "<계획>")

    def test_stop_none_fails(self):
        self.assert_failed(self.check_stdin("\n".join(self.lines(handover="이어받기: 없음.", stop="멈출 곳: 없음."))),
                           "`멈출 곳:`은 `없음.`으로 비울 수 없습니다")

    def test_stop_without_handoff_command(self):
        self.assert_fails(BODY + section(self.lines(stop="멈출 곳: 1번을 끝내면 멈춥니다.")), "로 끝나지 않습니다")

    def test_stop_with_other_context_threshold(self):
        stop = ("멈출 곳: 1번을 끝내면 멈춥니다. 컨텍스트가 70%를 넘으면 작업목록을 최신으로 맞추고 "
                "/handoff 지금까지 작업한 모든 내용을 저장해 주세요. 를 실행합니다.")
        self.assert_fails(BODY + section(self.lines(stop=stop)), "로 끝나지 않습니다")

    def test_stop_with_bare_handoff_command_passes(self):
        stop = ("멈출 곳: 1번을 끝내면 멈춥니다. 개발, 검증, 인터뷰는 컨텍스트 때문에 멈추지 않고, Claude Code 가 컨텍스트를 압축하면 "
                "작업목록과 인터뷰 기록을 다시 열고 이어 갑니다. 맡은 일을 마쳐 멈출 때는 "
                "작업목록을 고친 뒤 다음 명령을 실행합니다. /handoff")
        self.assert_passes(BODY + section(self.lines(stop=stop)))

    def test_stop_with_old_interview_40_percent_sentence_fails(self):
        stop = ("멈출 곳: 1번을 끝내면 멈춥니다. 개발과 검증은 컨텍스트 때문에 멈추지 않고, Claude Code 가 컨텍스트를 압축하면 "
                "작업목록을 다시 열고 이어 갑니다. 인터뷰 중에 컨텍스트가 40%를 넘을 것 같으면 하던 차례를 마무리하고 "
                "작업목록을 고친 뒤 다음 명령을 실행합니다. /handoff 지금까지 작업한 모든 내용을 저장해 주세요.")
        self.assert_fails(BODY + section(self.lines(stop=stop)), "로 끝나지 않습니다")


    def test_no_argument_exits_2(self):
        self.assertEqual(self.run_check().returncode, 2)

    def test_two_arguments_exit_2(self):
        self.assertEqual(self.run_check(self.doc, "-").returncode, 2)

    def test_missing_file_exits_2(self):
        self.assertEqual(self.run_check(self.handoff / "없는-문서.md").returncode, 2)


if __name__ == "__main__":
    unittest.main()
