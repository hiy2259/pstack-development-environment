#!/usr/bin/env python3
import os
import re
import shutil
import subprocess
import sys
import tempfile
import unicodedata
import unittest
from pathlib import Path

SCRIPT = Path(__file__).resolve().parents[2] / "payload/claude/helpers/handoff_tidy.py"
HEADER = "| 번호 | 할 일 | 상태 | 완료 조건 | 완료 근거 / 메모 |\n|---|---|---|---|---|\n"


def task_list(rows, next_item="", updated="2026-01-01 12:00", done=None):
    head = f"전체 완료: {done}\n" if done else ""
    body = "".join(f"| {num} | 일 {num} | {status} | 조건 | |\n" for num, status in rows)
    return (
        f"{head}# 작업목록: 시험\n- 최초 요청: 시험\n- 마지막 갱신: {updated}\n"
        f"- 다음 작업: {next_item}\n\n{HEADER}{body}"
    )


def with_head(text, line):
    return text.replace("- 최초 요청: 시험\n", f"- 최초 요청: 시험\n{line}\n", 1)


def goal_list(rows, inside, after, next_item, goal="새 책 꽂기를 끝낸다"):
    body = "".join(
        f"| {row[0]} | {row[2] if len(row) > 2 else f'일 {row[0]}'} | {row[1]} | 조건 | |\n" for row in rows
    )
    goal_line = f"- 지금 목표: {goal}. 기한: 2026-10-08 16:00. (2026-10-08 10:00, 사용자)\n" if goal else ""
    return (
        f"# 작업목록: 처음 목표\n- 최초 요청: 시험\n{goal_line}"
        f"- 목표까지 할 항목: {inside}\n- 목표 뒤 항목: {after}\n"
        f"- 마지막 갱신: 2026-01-01 12:00\n- 다음 작업: {next_item}\n\n{HEADER}{body}"
    )


def handoff_doc(*titles):
    if not titles:
        return "# 옛 핸드오프\n\n본문만 있다.\n"
    links = "".join(f"- 작업목록: .handoff/작업목록_{title}.md\n" for title in titles)
    return f"# 핸드오프\n\n## 작업목록 연결\n{links}- 다음 작업: 1\n"


class Sandbox:
    def __init__(self):
        self.tmp = Path(os.path.realpath(tempfile.mkdtemp(prefix="handoff-tidy-")))
        self.env = dict(
            os.environ,
            GIT_CONFIG_GLOBAL=os.devnull,
            GIT_CONFIG_NOSYSTEM="1",
            GIT_CEILING_DIRECTORIES=str(self.tmp),
            GIT_AUTHOR_NAME="tester",
            GIT_AUTHOR_EMAIL="tester@example.invalid",
            GIT_COMMITTER_NAME="tester",
            GIT_COMMITTER_EMAIL="tester@example.invalid",
        )

    def close(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def project(self, name, git=True):
        root = self.tmp / name
        (root / ".handoff").mkdir(parents=True)
        if git:
            self.git(root, "init", "-q")
        return root

    def git(self, root, *args, date=None):
        env = dict(self.env)
        if date:
            env.update(GIT_AUTHOR_DATE=date, GIT_COMMITTER_DATE=date)
        subprocess.run(["git", "-C", str(root), *args], check=True, env=env, capture_output=True)

    def commit(self, root, rel_path, date):
        path = root / rel_path
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(date, encoding="utf-8")
        self.git(root, "add", "-f", rel_path)
        self.git(root, "commit", "-q", "-m", f"change {rel_path} {date}", date=date)

    def run(self, *args):
        return subprocess.run(
            [sys.executable, str(SCRIPT), *map(str, args)],
            capture_output=True, text=True, env=self.env,
        )


def write(path, text):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")


def tree(folder):
    return {
        str(p.relative_to(folder)): (p.read_bytes() if p.is_file() else None)
        for p in sorted(folder.rglob("*"))
    }


def line_for(output, name):
    return next(line for line in output.splitlines() if line.startswith(name))


class HandoffTidyTest(unittest.TestCase):
    def setUp(self):
        self.box = Sandbox()
        self.root = self.box.project("proj")
        self.h = self.root / ".handoff"

    def tearDown(self):
        self.box.close()

    def test_closed_lists_move_with_their_docs_and_data(self):
        write(self.h / "작업목록_끝남.md", task_list([(1, "완료"), (2, "취소")], done="2026-01-02 10:00"))
        write(self.h / "2026-01-01-1000-끝남-가.md", handoff_doc("끝남"))
        write(self.h / "20260101-1100-끝남-나.md", handoff_doc("끝남"))
        write(self.h / "자료" / "끝남" / "검증.txt", "증거")
        write(self.h / "작업목록_보류표시.md", task_list([(1, "완료"), (2, "보류")], done="2026-01-02 10:00"))
        write(self.h / "2026-01-01-0900-보류.md", handoff_doc("보류표시"))
        write(self.h / "작업목록_표시없음.md", task_list([(1, "완료"), (2, "취소")]))

        result = self.box.run("archive", self.h, "--apply")

        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        for title, names in {
            "끝남": ["작업목록_끝남.md", "2026-01-01-1000-끝남-가.md", "20260101-1100-끝남-나.md"],
            "보류표시": ["작업목록_보류표시.md", "2026-01-01-0900-보류.md"],
            "표시없음": ["작업목록_표시없음.md"],
        }.items():
            for name in names:
                self.assertTrue((self.h / "보관" / title / name).is_file(), f"{name} archived")
                self.assertFalse((self.h / name).exists(), f"{name} left the root")
        self.assertEqual((self.h / "보관" / "끝남" / "자료" / "검증.txt").read_text(encoding="utf-8"), "증거")
        self.assertFalse((self.h / "자료" / "끝남").exists())

    def test_open_list_stays_and_keeps_only_its_latest_doc(self):
        write(self.h / "작업목록_진행.md", task_list([(1, "완료"), (2, "대기")], next_item="2"))
        write(self.h / "2026-01-01-1000-가.md", handoff_doc("진행"))
        write(self.h / "20260102-0900-나.md", handoff_doc("진행"))
        write(self.h / "2026-01-03-0800-다.md", handoff_doc("진행"))
        write(self.h / "자료" / "진행" / "프롬프트.md", "프롬프트")

        result = self.box.run("archive", self.h, "--apply")

        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertTrue((self.h / "작업목록_진행.md").is_file())
        self.assertTrue((self.h / "2026-01-03-0800-다.md").is_file())
        self.assertTrue((self.h / "자료" / "진행" / "프롬프트.md").is_file())
        for name in ["2026-01-01-1000-가.md", "20260102-0900-나.md"]:
            self.assertTrue((self.h / "보관" / "진행" / name).is_file(), f"{name} archived")
            self.assertFalse((self.h / name).exists())

    def test_unlinked_docs_move_only_with_flag(self):
        write(self.h / "2026-01-01-1000-옛문서.md", handoff_doc())
        write(self.h / "2026-01-01-1100-사라진목록.md", handoff_doc("없는목록"))
        names = ["2026-01-01-1000-옛문서.md", "2026-01-01-1100-사라진목록.md"]

        without_flag = self.box.run("archive", self.h, "--apply")
        self.assertEqual(without_flag.returncode, 0, without_flag.stdout + without_flag.stderr)
        for name in names:
            self.assertTrue((self.h / name).is_file(), f"{name} stays without flag")
        self.assertIn("연결 없는 문서 2개", without_flag.stdout)

        with_flag = self.box.run("archive", self.h, "--apply", "--include-unlinked")
        self.assertEqual(with_flag.returncode, 0, with_flag.stdout + with_flag.stderr)
        for name in names:
            self.assertTrue((self.h / "보관" / "연결-없음" / name).is_file(), f"{name} archived with flag")
            self.assertFalse((self.h / name).exists())

    def test_preview_moves_nothing(self):
        write(self.h / "작업목록_끝남.md", task_list([(1, "완료")], done="2026-01-02 10:00"))
        write(self.h / "2026-01-01-1000-끝남.md", handoff_doc("끝남"))
        write(self.h / "자료" / "끝남" / "원자료.csv", "a,b")
        write(self.h / "작업목록_진행.md", task_list([(1, "대기")], next_item="1"))
        write(self.h / "2026-01-01-1000-진행-가.md", handoff_doc("진행"))
        write(self.h / "2026-01-02-1000-진행-나.md", handoff_doc("진행"))
        write(self.h / "2026-01-01-1200-옛문서.md", handoff_doc())
        before = tree(self.h)

        plain = self.box.run("archive", self.h)
        unlinked = self.box.run("archive", self.h, "--include-unlinked")

        self.assertEqual(tree(self.h), before)
        self.assertEqual(plain.returncode, 0, plain.stdout + plain.stderr)
        self.assertIn("작업목록_끝남.md → 보관/끝남/작업목록_끝남.md", plain.stdout)
        self.assertIn("자료/끝남 → 보관/끝남/자료", plain.stdout)
        self.assertIn("2026-01-01-1000-진행-가.md → 보관/진행/2026-01-01-1000-진행-가.md", plain.stdout)
        self.assertNotIn("옛문서.md →", plain.stdout)
        self.assertIn("2026-01-01-1200-옛문서.md → 보관/연결-없음/2026-01-01-1200-옛문서.md", unlinked.stdout)

    def test_existing_archive_name_is_not_overwritten(self):
        write(self.h / "작업목록_끝남.md", task_list([(1, "완료")], done="2026-01-02 10:00"))
        write(self.h / "보관" / "끝남" / "작업목록_끝남.md", "예전에 보관한 목록")

        result = self.box.run("archive", self.h, "--apply")

        self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
        self.assertIn("건너뜀", result.stdout)
        self.assertEqual((self.h / "보관" / "끝남" / "작업목록_끝남.md").read_text(encoding="utf-8"), "예전에 보관한 목록")
        self.assertIn("전체 완료", (self.h / "작업목록_끝남.md").read_text(encoding="utf-8"))

    def test_symlinks_are_left_alone(self):
        outside = self.box.tmp / "outside"
        write(outside / "secret.md", handoff_doc("끝남"))
        write(outside / "data" / "x.txt", "밖")
        write(self.h / "작업목록_끝남.md", task_list([(1, "완료")], done="2026-01-02 10:00"))
        os.symlink(outside / "secret.md", self.h / "2026-01-01-1000-링크.md")
        (self.h / "자료").mkdir()
        os.symlink(outside / "data", self.h / "자료" / "끝남")

        self.box.run("archive", self.h, "--apply")

        self.assertTrue((self.h / "2026-01-01-1000-링크.md").is_symlink())
        self.assertTrue((self.h / "자료" / "끝남").is_symlink())
        self.assertTrue((outside / "secret.md").is_file())
        self.assertTrue((outside / "data" / "x.txt").is_file())
        self.assertFalse((self.h / "보관" / "끝남" / "2026-01-01-1000-링크.md").exists())

    def test_check_counts_commits_after_last_update(self):
        write(self.h / "작업목록_진행.md", task_list([(1, "대기")], next_item="1", updated="2026-01-01 12:00"))
        self.box.commit(self.root, "src/a.txt", "2026-01-01 11:00:00")
        self.box.commit(self.root, "src/b.txt", "2026-01-01 12:00:30")
        self.box.commit(self.root, "src/c.txt", "2026-01-01 13:00:00")
        self.box.commit(self.root, "src/d.txt", "2026-01-01 14:00:00")
        self.box.commit(self.root, ".handoff/자료/진행/로그.txt", "2026-01-01 15:00:00")

        result = self.box.run("check", self.h)

        self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
        self.assertRegex(line_for(result.stdout, "작업목록_진행.md"), r"갱신 뒤 커밋 2개")

    def test_check_finds_wrong_next_item_and_unmarked_closed_list(self):
        write(self.h / "작업목록_어긋남.md", task_list([(1, "완료"), (2, "대기"), (3, "대기")], next_item="3"))
        write(self.h / "작업목록_완료만.md", task_list([(1, "완료"), (2, "취소")]))

        result = self.box.run("check", self.h)

        self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
        self.assertIn("규칙상 2", line_for(result.stdout, "작업목록_어긋남.md"))
        self.assertIn("끝남. 완료 1, 취소 1. 전체 완료 줄 없음", line_for(result.stdout, "작업목록_완료만.md"))

    def test_held_list_without_done_marker_stays_with_its_doc(self):
        write(self.h / "작업목록_보류만.md", task_list([(1, "완료"), (2, "보류")]))
        write(self.h / "2026-01-01-0900-보류.md", handoff_doc("보류만"))

        archived = self.box.run("archive", self.h, "--apply")
        checked = self.box.run("check", self.h)

        self.assertTrue((self.h / "작업목록_보류만.md").is_file(), archived.stdout)
        self.assertTrue((self.h / "2026-01-01-0900-보류.md").is_file(), archived.stdout)
        self.assertFalse((self.h / "보관").exists(), archived.stdout)
        self.assertIn("그대로 둠: 작업목록_보류만.md", archived.stdout)
        self.assertIn("보류만 남고 전체 완료 줄 없음", line_for(checked.stdout, "작업목록_보류만.md"))
        self.assertIn("고칠 것: 사용자가 보류에 동의했으면", checked.stdout)
        self.assertEqual(checked.returncode, 1)

    def test_check_passes_clean_folder_with_finished_children(self):
        self.box.commit(self.root, "src/a.txt", "2026-01-01 11:00:00")
        rows = [(1, "완료"), (2, "진행"), ("2-1", "완료"), ("2-2", "취소"), (3, "대기")]
        write(self.h / "작업목록_진행.md", task_list(rows, next_item="2", updated="2026-01-01 12:00"))
        write(self.h / "2026-01-01-1200-진행.md", handoff_doc("진행"))

        result = self.box.run("check", self.h)

        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertRegex(line_for(result.stdout, "작업목록_진행.md"), r"갱신 뒤 커밋 0개")

        write(self.h / "작업목록_진행.md", task_list(rows, next_item="3", updated="2026-01-01 12:00"))
        wrong = self.box.run("check", self.h)
        self.assertEqual(wrong.returncode, 1)
        self.assertIn("규칙상 2", line_for(wrong.stdout, "작업목록_진행.md"))

    def test_check_without_git_still_reports(self):
        root = self.box.project("plain", git=False)
        write(root / ".handoff" / "작업목록_진행.md", task_list([(1, "대기")], next_item="1"))

        result = self.box.run("check", root / ".handoff")

        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("git 저장소 아님", line_for(result.stdout, "작업목록_진행.md"))

    def test_nested_handoff_folder_uses_git_top(self):
        sub = self.h / "하위"
        write(sub / "작업목록_진행.md", task_list([(1, "대기")], next_item="1", updated="2026-01-01 12:00"))
        write(sub / "작업목록_끝남.md", task_list([(1, "완료")], done="2026-01-01 12:00"))
        self.box.commit(self.root, "src/a.txt", "2026-01-01 13:00:00")
        self.box.commit(self.root, ".handoff/하위/자료/진행/로그.txt", "2026-01-01 14:00:00")

        checked = self.box.run("check", sub)
        archived = self.box.run("archive", sub, "--apply")
        parent = self.box.run("check", self.h)

        self.assertRegex(line_for(checked.stdout, "작업목록_진행.md"), r"갱신 뒤 커밋 1개")
        self.assertEqual(archived.returncode, 0, archived.stdout + archived.stderr)
        self.assertTrue((sub / "보관" / "끝남" / "작업목록_끝남.md").is_file())
        self.assertTrue((sub / "작업목록_진행.md").is_file())
        self.assertIn("하위", parent.stdout)

    def test_decomposed_hangul_file_name_still_links(self):
        title = "끝남"
        name = unicodedata.normalize("NFD", f"작업목록_{title}.md")
        write(self.h / name, task_list([(1, "완료")], done="2026-01-02 10:00"))
        write(self.h / "2026-01-01-1000-문서.md", handoff_doc(unicodedata.normalize("NFC", title)))

        result = self.box.run("archive", self.h, "--apply")

        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertFalse((self.h / "2026-01-01-1000-문서.md").exists())
        archived = [unicodedata.normalize("NFC", p.name) for p in (self.h / "보관").iterdir()]
        self.assertEqual(archived, [title])

    def test_lettered_item_numbers_keep_the_list_open(self):
        for number in ["2a", "3.1", "A1", "M1", "5-1a", "10-2a-3"]:
            with self.subTest(number=number):
                h = self.box.project(f"num-{number}", git=False) / ".handoff"
                write(h / "작업목록_번호.md", task_list([(1, "완료"), (number, "대기")], next_item=number))

                archived = self.box.run("archive", h, "--apply")
                checked = self.box.run("check", h)

                self.assertTrue((h / "작업목록_번호.md").is_file(), archived.stdout)
                self.assertFalse((h / "보관").exists(), archived.stdout)
                self.assertIn(f"진행 중. 대기 1, 완료 1. 다음 작업 {number} (맞음)", line_for(checked.stdout, "작업목록_번호.md"))

    def test_lettered_child_keeps_its_open_parent_from_being_next(self):
        rows = [(1, "완료"), (2, "진행"), ("2a", "대기"), (3, "대기")]
        write(self.h / "작업목록_진행.md", task_list(rows, next_item="2a"))

        result = self.box.run("check", self.h)

        self.assertIn("다음 작업 2a (맞음)", line_for(result.stdout, "작업목록_진행.md"))

    def test_rows_after_a_note_inside_the_table_still_count(self):
        broken = task_list([(1, "완료")], next_item="3") + "> 메모 줄\n| 3 | 일 3 | 대기 | 조건 | |\n"
        write(self.h / "작업목록_끊긴표.md", broken)

        archived = self.box.run("archive", self.h, "--apply")
        checked = self.box.run("check", self.h)

        self.assertTrue((self.h / "작업목록_끊긴표.md").is_file(), archived.stdout)
        self.assertIn("진행 중. 대기 1, 완료 1. 다음 작업 3 (맞음)", line_for(checked.stdout, "작업목록_끊긴표.md"))

    def test_unread_status_cells_anywhere_keep_a_finished_list(self):
        def hidden_first(status):
            return (
                f"# 작업목록: 시험\n- 다음 작업: 2\n\n| # | 할 일 | 상태 |\n|---|---|---|\n| 1 | 일 | 완료 |\n| 2 | 일 | {status} |\n"
                "\n## 지난 단계 기록\n\n| 번호 | 단계 | 상태 |\n|---|---|---|\n| 1 | 설계 | 완료 |\n"
            )

        def pipe_in_code(status):
            return (
                "# 작업목록: 시험\n- 다음 작업: 2\n\n" + HEADER
                + f"| 1 | 일 | 완료 | c | |\n| 2 | 상태 칸 값을 `{status}|완료` | {status} | c | |\n"
            )

        other_after = task_list([(1, "완료")], done="2026-01-02 10:00") + "\n| 옛 기호 | 이름 | 상태 |\n|---|---|---|\n| ㄱ | 이름 | 대기 |\n"
        stage_after = task_list([(1, "완료")]) + "\n| 단계 | 상태 |\n|---|---|\n| 검토 | 보류 |\n"
        after_rule = task_list([(1, "완료"), (2, "완료")]) + "|---|---|---|---|---|\n| 3 | 일 3 | 보류 | 조건 | |\n"
        quoted_head = task_list([(1, "완료")]).replace("- 다음 작업: \n", "- 다음 작업: \n> | 3 | 일 3 | 대기 |\n")
        bare_head = task_list([(1, "완료")]).replace("- 다음 작업: \n", "- 다음 작업: \n\n번호 | 상태\n---|---\n3 | 진행\n")
        cases = {
            "앞표": (hidden_first("대기"), "| 2 | 일 | 대기 |"),
            "뒤표": (other_after, "| ㄱ | 이름 | 대기 |"),
            "세로선": (pipe_in_code("대기"), "| 2 | 상태 칸 값을 `대기|완료` | 대기 | c | |"),
            "보류앞표": (hidden_first("보류"), "| 2 | 일 | 보류 |"),
            "보류단계표": (stage_after, "| 검토 | 보류 |"),
            "보류세로선": (pipe_in_code("보류"), "| 2 | 상태 칸 값을 `보류|완료` | 보류 | c | |"),
            "보류구분선뒤": (after_rule, "| 3 | 일 3 | 보류 | 조건 | |"),
            "머리인용표": (quoted_head, "> | 3 | 일 3 | 대기 |"),
            "머리앞선없음": (bare_head, "3 | 진행"),
        }
        for name, (text, row) in cases.items():
            with self.subTest(case=name):
                h = self.box.project(f"stray-{name}", git=False) / ".handoff"
                write(h / f"작업목록_{name}.md", text)
                write(h / f"2026-01-01-0900-{name}.md", handoff_doc(name))
                row_no = text.splitlines().index(row) + 1

                archived = self.box.run("archive", h, "--apply")
                checked = self.box.run("check", h)

                self.assertTrue((h / f"작업목록_{name}.md").is_file(), archived.stdout)
                self.assertTrue((h / f"2026-01-01-0900-{name}.md").is_file(), archived.stdout)
                self.assertFalse((h / "보관").exists(), archived.stdout)
                self.assertIn(f"그대로 둠: 작업목록_{name}.md", archived.stdout)
                self.assertIn("상태로 읽지 못한 대기·진행·보류 칸 있음", line_for(checked.stdout, f"작업목록_{name}.md"))
                self.assertIn(f"고칠 것: {row_no}번째 줄의 대기·진행·보류 칸을 작업 항목의 상태로 읽지 못했다", checked.stdout)
                self.assertEqual(checked.returncode, 1)

    def test_done_marker_needs_a_date(self):
        rows = [(1, "완료"), (2, "보류")]
        write(self.h / "작업목록_날짜없음.md", task_list(rows, done="미정 (2번 보류 동의 대기)"))
        write(self.h / "2026-01-01-0900-날짜없음.md", handoff_doc("날짜없음"))
        write(self.h / "작업목록_날짜만.md", task_list(rows, done="2026-01-02"))

        archived = self.box.run("archive", self.h, "--apply")
        checked = self.box.run("check", self.h)

        self.assertTrue((self.h / "작업목록_날짜없음.md").is_file(), archived.stdout)
        self.assertTrue((self.h / "2026-01-01-0900-날짜없음.md").is_file(), archived.stdout)
        self.assertIn("그대로 둠: 작업목록_날짜없음.md (보류만 남고 전체 완료 줄 없음)", archived.stdout)
        self.assertIn("전체 완료 줄에 날짜 없음", line_for(checked.stdout, "작업목록_날짜없음.md"))
        self.assertIn("고칠 것: '전체 완료:' 줄에 날짜가 없어", checked.stdout)
        self.assertTrue((self.h / "보관" / "날짜만" / "작업목록_날짜만.md").is_file(), archived.stdout)

    def test_deferred_finished_list_keeps_its_docs_and_data_in_place(self):
        defer = "- 보관 미룸: 2026-10-05, 사용자. 다른 세션이 자료 경로를 쓰고 있다."
        write(self.h / "작업목록_미룸.md", with_head(task_list([(1, "완료"), (2, "취소")], done="2026-10-05 10:20"), defer))
        write(self.h / "2026-10-05-0100-미룸.md", handoff_doc("미룸"))
        write(self.h / "2026-10-05-0200-언급만.md", "# 메모\n\n작업목록_미룸.md 를 본다.\n")
        write(self.h / "자료" / "미룸" / "알림.md", "경로")
        write(self.h / "보관" / "미룸" / "옛.md", "옛 문서")
        before = tree(self.h)

        checked = self.box.run("check", self.h)
        archived = self.box.run("archive", self.h, "--apply", "--include-unlinked")

        self.assertEqual(checked.returncode, 0, checked.stdout)
        self.assertIn("보관 미룸(2026-10-05)", line_for(checked.stdout, "작업목록_미룸.md"))
        self.assertNotIn("고칠 것:", checked.stdout)
        self.assertIn("결과: 고칠 것 없음.", checked.stdout)
        self.assertNotIn("보관할 수 있는 항목", checked.stdout)
        self.assertIn("그대로 둠: 작업목록_미룸.md (보관 미룸)", archived.stdout)
        self.assertEqual(tree(self.h), before, archived.stdout)

    def test_deferral_needs_a_date_and_counts_anywhere_but_a_table_cell(self):
        rows = [(1, "완료")]
        write(self.h / "작업목록_날짜없음.md", with_head(task_list(rows, done="2026-10-05"), "- 보관 미룸: 사용자가 미루기로 함"))
        write(self.h / "작업목록_덜채움.md", with_head(task_list(rows, done="2026-10-05"), "- 보관 미룸: <정한 날짜>, 사용자. 다른 세션이 쓴다."))
        write(self.h / "작업목록_본문만.md", task_list(rows, done="2026-10-05") + "\n## 메모\n- 보관 미룸: 2026-10-05, 사용자.\n")
        write(self.h / "작업목록_표칸.md", task_list(rows, done="2026-10-05") + "| 2 | - 보관 미룸: 2026-10-05 줄을 단다 | 완료 | 조건 | |\n")
        write(self.h / "작업목록_표시없음.md", task_list(rows, done="2026-10-05"))

        checked = self.box.run("check", self.h)
        archived = self.box.run("archive", self.h, "--apply")

        for title in ("날짜없음", "덜채움"):
            self.assertIn("보관 미룸 줄에 날짜 없음", line_for(checked.stdout, f"작업목록_{title}.md"))
        self.assertIn("고칠 것: '보관 미룸:' 줄에", checked.stdout)
        self.assertIn("보관 미룸(2026-10-05)", line_for(checked.stdout, "작업목록_본문만.md"))
        self.assertIn("끝난 목록 2개", checked.stdout)
        for title in ("날짜없음", "덜채움", "본문만"):
            self.assertTrue((self.h / f"작업목록_{title}.md").is_file(), archived.stdout)
        for title in ("표칸", "표시없음"):
            self.assertTrue((self.h / "보관" / title / f"작업목록_{title}.md").is_file(), archived.stdout)

    def test_deferral_date_may_be_written_with_spaces_or_in_hangul(self):
        dates = {"점과빈칸": "2026. 10. 3.", "년월일": "2026년 10월 3일", "줄표": "2026-10-03", "점": "2026.10.3"}
        for title, date in dates.items():
            defer = f"- 보관 미룸: {date}, 사용자. 알림을 반영할 때까지 둔다."
            write(self.h / f"작업목록_{title}.md", with_head(task_list([(1, "완료")], done="2026-10-01 10:00"), defer))
            write(self.h / f"2026-10-01-1000-{title}.md", handoff_doc(title))
            write(self.h / "자료" / title / "x.txt", "x")
        before = tree(self.h)

        checked = self.box.run("check", self.h)
        archived = self.box.run("archive", self.h, "--apply")

        self.assertEqual(checked.returncode, 0, checked.stdout)
        for title, date in dates.items():
            self.assertIn(f"보관 미룸({date})", line_for(checked.stdout, f"작업목록_{title}.md"))
        self.assertNotIn("고칠 것:", checked.stdout)
        self.assertEqual(tree(self.h), before, archived.stdout)

    def test_template_example_alone_does_not_hold_the_list(self):
        example = "- 보관 미룸: <정한 날짜>, <정한 사람>. <까닭>"
        heads = {
            "백틱": f"- 최초 요청 원문 가운데 예시:\n\n```markdown\n{example}\n```\n",
            "물결": f"- 규칙 양식:\n\n~~~markdown\n```\n{example}\n```\n~~~\n",
            "목록안블록": f"- 양식 예시:\n- ```markdown\n  {example}\n  ```\n",
            "블록안소제목": f"```markdown\n{example}\n## 예시 소제목\n```\n",
            "울타리없음": example,
        }
        for title, head in heads.items():
            write(self.h / f"작업목록_{title}.md", with_head(task_list([(1, "완료")], done="2026-10-01 10:00"), head))
            write(self.h / f"2026-10-01-1000-{title}.md", handoff_doc(title))
            write(self.h / "자료" / title / "x.txt", "x")

        checked = self.box.run("check", self.h)
        archived = self.box.run("archive", self.h, "--apply")

        for title in heads:
            self.assertNotIn("보관 미룸", line_for(checked.stdout, f"작업목록_{title}.md"))
            for name in (f"작업목록_{title}.md", f"2026-10-01-1000-{title}.md", "자료/x.txt"):
                self.assertTrue((self.h / "보관" / title / name).is_file(), f"{title}: {name}\n{archived.stdout}")
        for kind in ("끝난 목록 5개", "끝난 목록의 자료 5개", "끝난 목록의 문서 5개"):
            self.assertIn(kind, checked.stdout)

    def test_real_deferral_line_holds_the_list_beside_examples_and_code(self):
        example = "- 보관 미룸: <정한 날짜>, <정한 사람>. <까닭>"
        real = "- 보관 미룸: 2026-10-03, 사용자. 다른 세션이 자료를 쓴다."
        fence = "```"
        heads = {
            "블록뒤": f"{fence}\n{example}\n{fence}\n{real}",
            "안닫음": f"{fence}\n{real}",
            "한줄백틱": f"{fence}shelf apply{fence} 를 돌린 뒤에 보관한다\n{real}\n{fence}\n예시\n{fence}",
            "블록안표줄": f"{fence}markdown\n| 번호 | 할 일 |\n{fence}\n{real}",
            "예시먼저": f"{example}\n{real}",
            "진짜먼저": f"{real}\n{example}",
        }
        for title, head in heads.items():
            write(self.h / f"작업목록_{title}.md", with_head(task_list([(1, "완료")], done="2026-10-01 10:00"), head))
            write(self.h / f"2026-10-01-1000-{title}.md", handoff_doc(title))
            write(self.h / "자료" / title / "x.txt", "x")
        before = tree(self.h)

        checked = self.box.run("check", self.h)
        archived = self.box.run("archive", self.h, "--apply")

        for title in heads:
            self.assertIn("보관 미룸(2026-10-03)", line_for(checked.stdout, f"작업목록_{title}.md"))
            self.assertIn(f"그대로 둠: 작업목록_{title}.md (보관 미룸)", archived.stdout)
        self.assertNotIn("고칠 것:", checked.stdout)
        self.assertNotIn("보관할 수 있는 항목", checked.stdout)
        self.assertEqual(tree(self.h), before, archived.stdout)

    def test_docs_named_by_an_unfinished_list_stay_whatever_their_links(self):
        old, evidence, newest = "2026-01-01-0800-옛.md", "2026-01-01-0900-근거.md", "2026-01-03-0900-새.md"
        closed_doc, held_doc = "2026-01-01-1000-A문서.md", "2026-01-01-1100-C근거.md"
        open_list = task_list([(1, "완료"), (2, "대기")], next_item="2").replace(
            "| 1 | 일 1 | 완료 | 조건 | |", f"| 1 | 일 1 | 완료 | 조건 | .handoff/{evidence}, {closed_doc}, {newest} |")
        write(self.h / "작업목록_B진행.md", open_list)
        write(self.h / "작업목록_A끝남.md", task_list([(1, "완료")], done="2026-01-02 10:00"))
        write(self.h / "작업목록_C보류.md", task_list([(1, "완료"), (2, "보류")]) + f"\n보류 근거: {held_doc}\n")
        for name in (old, evidence, newest):
            write(self.h / name, handoff_doc("B진행"))
        write(self.h / closed_doc, handoff_doc("A끝남"))
        write(self.h / held_doc, handoff_doc("A끝남"))

        checked = self.box.run("check", self.h)
        archived = self.box.run("archive", self.h, "--apply", "--include-unlinked")

        self.assertIn("끝나지 않은 목록이 파일 이름을 적어 둔 문서 3개", checked.stdout)
        self.assertEqual(archived.returncode, 0, archived.stdout + archived.stderr)
        for name in (evidence, newest, closed_doc, held_doc):
            self.assertTrue((self.h / name).is_file(), f"{name} stays\n{archived.stdout}")
        self.assertTrue((self.h / "보관" / "B진행" / old).is_file(), archived.stdout)
        self.assertTrue((self.h / "보관" / "A끝남" / "작업목록_A끝남.md").is_file(), archived.stdout)

    def test_done_marker_counts_only_in_the_list_head(self):
        rows = [(1, "완료"), (2, "보류")]
        proposal = "\n## 제안 (승인 대기)\n- 전체 완료: 처리는 보류 동의를 받은 뒤에 한다.\n"
        write(self.h / "작업목록_제안표시.md", task_list(rows) + proposal)
        write(self.h / "2026-01-01-0900-제안표시.md", handoff_doc("제안표시"))
        under_title = task_list(rows).replace("# 작업목록: 시험\n", "# 작업목록: 시험\n전체 완료: 2026-01-02 10:00\n")
        write(self.h / "작업목록_제목아래.md", under_title)

        archived = self.box.run("archive", self.h, "--apply")
        checked = self.box.run("check", self.h)

        self.assertTrue((self.h / "작업목록_제안표시.md").is_file(), archived.stdout)
        self.assertTrue((self.h / "2026-01-01-0900-제안표시.md").is_file(), archived.stdout)
        self.assertIn("그대로 둠: 작업목록_제안표시.md (보류만 남고 전체 완료 줄 없음)", archived.stdout)
        self.assertIn("보류만 남고 전체 완료 줄 없음", line_for(checked.stdout, "작업목록_제안표시.md"))
        self.assertTrue((self.h / "보관" / "제목아래" / "작업목록_제목아래.md").is_file(), archived.stdout)

    def test_dash_only_row_is_a_row_not_a_separator(self):
        text = task_list([(1, "완료"), (2, "대기")], next_item="2") + "| - | | | | |\n| 3 | 일 3 | 대기 | 조건 | |\n"
        write(self.h / "작업목록_대시행.md", text)
        write(self.h / "2026-01-01-0900-대시행.md", handoff_doc("대시행"))

        archived = self.box.run("archive", self.h, "--apply")
        checked = self.box.run("check", self.h)

        self.assertTrue((self.h / "작업목록_대시행.md").is_file(), archived.stdout)
        self.assertTrue((self.h / "2026-01-01-0900-대시행.md").is_file(), archived.stdout)
        self.assertIn("진행 중. 대기 2, 완료 1. 다음 작업 2 (맞음)", line_for(checked.stdout, "작업목록_대시행.md"))

    def test_row_without_leading_pipe_inside_a_table_counts(self):
        text = task_list([(1, "완료")], next_item="2") + "2 | 일 2 | 대기 | 조건 | |\n"
        write(self.h / "작업목록_앞선없음.md", text)

        archived = self.box.run("archive", self.h, "--apply")
        checked = self.box.run("check", self.h)

        self.assertTrue((self.h / "작업목록_앞선없음.md").is_file(), archived.stdout)
        self.assertFalse((self.h / "보관").exists(), archived.stdout)
        self.assertIn("진행 중. 대기 1, 완료 1. 다음 작업 2 (맞음)", line_for(checked.stdout, "작업목록_앞선없음.md"))

    def test_decomposed_hangul_list_body_is_read(self):
        nfd = lambda s: unicodedata.normalize("NFD", s)
        write(self.h / "작업목록_본문.md", nfd(task_list([(1, "완료"), (2, "대기")], next_item="2")))
        write(self.h / "작업목록_보류.md", task_list([(1, "완료"), (2, nfd("보류"))]))

        archived = self.box.run("archive", self.h, "--apply")
        checked = self.box.run("check", self.h)

        self.assertFalse((self.h / "보관").exists(), archived.stdout)
        self.assertIn("진행 중. 대기 1, 완료 1. 다음 작업 2 (맞음)", line_for(checked.stdout, "작업목록_본문.md"))
        self.assertIn("보류만 남고 전체 완료 줄 없음", line_for(checked.stdout, "작업목록_보류.md"))

    def test_title_with_a_space_links_its_docs(self):
        title = "공백 제목"
        write(self.h / f"작업목록_{title}.md", task_list([(1, "완료"), (2, "대기")], next_item="2"))
        write(self.h / "2026-01-01-0900-옛.md", handoff_doc(title))
        write(self.h / "2026-01-02-0900-새.md", handoff_doc(title))

        checked = self.box.run("check", self.h)
        archived = self.box.run("archive", self.h, "--apply", "--include-unlinked")

        self.assertIn("진행 중 목록의 지난 문서 1개", checked.stdout)
        self.assertNotIn("연결 없는 문서", checked.stdout)
        self.assertTrue((self.h / "2026-01-02-0900-새.md").is_file(), archived.stdout)
        self.assertTrue((self.h / "보관" / title / "2026-01-01-0900-옛.md").is_file(), archived.stdout)

    def test_unlinked_doc_tied_to_an_open_list_stays(self):
        plan_doc = "2026-01-01-0800-계획.md"
        head = f"# 작업목록: 시험\n- 계획 문서: .handoff/{plan_doc}\n"
        write(self.h / "작업목록_B진행.md", task_list([(1, "완료"), (2, "대기")], next_item="2").replace("# 작업목록: 시험\n", head))
        write(self.h / plan_doc, "# 계획\n\n단계마다 붙여 넣을 프롬프트.\n")
        write(self.h / "2026-01-02-0900-본문언급.md", "# 옛 핸드오프\n\n작업목록 /p/.handoff/작업목록_B진행.md 를 연다.\n")
        write(self.h / "2026-01-03-0900-옛문서.md", handoff_doc())

        checked = self.box.run("check", self.h)
        archived = self.box.run("archive", self.h, "--apply", "--include-unlinked")

        self.assertIn("연결 없는 문서 1개", checked.stdout)
        self.assertTrue((self.h / plan_doc).is_file(), archived.stdout)
        self.assertTrue((self.h / "2026-01-02-0900-본문언급.md").is_file(), archived.stdout)
        self.assertTrue((self.h / "보관" / "연결-없음" / "2026-01-03-0900-옛문서.md").is_file(), archived.stdout)

    def test_docs_sharing_the_newest_minute_all_stay(self):
        write(self.h / "작업목록_B진행.md", task_list([(1, "완료"), (2, "대기")], next_item="2"))
        write(self.h / "2026-01-02-0900-옛.md", handoff_doc("B진행"))
        write(self.h / "2026-01-03-1000-핸드오프.md", handoff_doc("B진행"))
        write(self.h / "2026-01-03-1000-핸드오프-2.md", handoff_doc("B진행"))

        archived = self.box.run("archive", self.h, "--apply")

        self.assertEqual(archived.returncode, 0, archived.stdout + archived.stderr)
        self.assertTrue((self.h / "2026-01-03-1000-핸드오프.md").is_file(), archived.stdout)
        self.assertTrue((self.h / "2026-01-03-1000-핸드오프-2.md").is_file(), archived.stdout)
        self.assertTrue((self.h / "보관" / "B진행" / "2026-01-02-0900-옛.md").is_file(), archived.stdout)

    def test_next_item_is_read_past_dates_and_none(self):
        cases = {
            "날짜": ([(1, "완료"), (2, "대기"), (11, "대기")], "2026-11-03 11:20 모임 뒤 2", "다음 작업 2 (맞음)"),
            "없음": ([(1, "완료"), (12, "대기")], "없음. PR #12 닫음", "다음 작업 없음 (규칙상 12)"),
        }
        for name, (rows, value, expected) in cases.items():
            with self.subTest(case=name):
                h = self.box.project(f"next-{name}", git=False) / ".handoff"
                write(h / "작업목록_다음.md", task_list(rows, next_item=value))

                checked = self.box.run("check", h)

                self.assertIn(expected, line_for(checked.stdout, "작업목록_다음.md"))

    def test_head_lines_win_over_copies_further_down(self):
        rows = [(1, "완료"), (2, "대기"), (3, "대기")]
        history = "\n## 머리 갱신 기록\n- 마지막 갱신: 2025-12-01 09:00\n- 다음 작업: 3\n"
        write(self.h / "작업목록_진행.md", task_list(rows, next_item="2", updated="2026-01-01 12:00") + history)
        self.box.commit(self.root, "src/a.txt", "2025-12-15 10:00:00")
        self.box.commit(self.root, "src/b.txt", "2026-01-01 13:00:00")

        checked = self.box.run("check", self.h)

        line = line_for(checked.stdout, "작업목록_진행.md")
        self.assertIn("다음 작업 2 (맞음)", line)
        self.assertIn("갱신 뒤 커밋 1개", line)

    def test_done_marker_with_open_rows_is_not_archived(self):
        rows = [(1, "완료"), (2, "완료"), (3, "대기")]
        write(self.h / "작업목록_다시엶.md", task_list(rows, next_item="3", done="2026-01-02 10:00"))

        archived = self.box.run("archive", self.h, "--apply")
        checked = self.box.run("check", self.h)

        self.assertTrue((self.h / "작업목록_다시엶.md").is_file(), archived.stdout)
        self.assertIn("그대로 둠: 작업목록_다시엶.md", archived.stdout)
        self.assertIn("전체 완료 줄이 있는데 대기·진행 항목이 남음", line_for(checked.stdout, "작업목록_다시엶.md"))
        self.assertIn("고칠 것: 다시 연 목록이면 '전체 완료:' 줄을 지우고", checked.stdout)
        self.assertEqual(checked.returncode, 1)

    def test_lists_that_cannot_be_read_are_not_archived(self):
        write(self.h / "작업목록_이상값.md", task_list([(1, "완료"), (2, "완료(재검토)")], done="2026-01-02 10:00"))
        write(self.h / "작업목록_표없음.md", "전체 완료: 2026-01-02 10:00\n# 작업목록: 표가 없다\n- 다음 작업: 없음\n")

        archived = self.box.run("archive", self.h, "--apply")
        checked = self.box.run("check", self.h)

        for name in ["작업목록_이상값.md", "작업목록_표없음.md"]:
            self.assertTrue((self.h / name).is_file(), archived.stdout)
            self.assertIn(f"그대로 둠: {name}", archived.stdout)
        self.assertIn("상태 값이 규칙 밖인 항목 있음", line_for(checked.stdout, "작업목록_이상값.md"))
        self.assertIn("고칠 것: 상태 값이 규칙 밖인 항목 1개(2)를", checked.stdout)
        self.assertIn("작업목록 표 없음", line_for(checked.stdout, "작업목록_표없음.md"))
        self.assertIn("고칠 것: '번호'와 '상태' 열이 있는 작업목록 표를 찾지 못했다", checked.stdout)

    def test_doc_linking_a_finished_and_an_open_list_stays_with_the_open_list(self):
        write(self.h / "작업목록_A끝남.md", task_list([(1, "완료")], done="2026-01-02 10:00"))
        write(self.h / "작업목록_B진행.md", task_list([(1, "완료"), (2, "대기")], next_item="2"))
        write(self.h / "2026-01-01-0900-B옛문서.md", handoff_doc("B진행"))
        write(self.h / "2026-01-03-1000-두목록.md", handoff_doc("A끝남", "B진행"))
        write(self.h / "2026-01-02-0900-밖목록.md", handoff_doc("A끝남", "다른폴더목록"))

        result = self.box.run("archive", self.h, "--apply")

        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertTrue((self.h / "보관" / "A끝남" / "작업목록_A끝남.md").is_file(), result.stdout)
        self.assertTrue((self.h / "2026-01-03-1000-두목록.md").is_file(), result.stdout)
        self.assertTrue((self.h / "2026-01-02-0900-밖목록.md").is_file(), result.stdout)
        self.assertTrue((self.h / "보관" / "B진행" / "2026-01-01-0900-B옛문서.md").is_file(), result.stdout)

    def test_links_are_read_from_the_link_section_whatever_the_line_label(self):
        write(self.h / "작업목록_B진행.md", task_list([(1, "완료"), (2, "대기")], next_item="2"))
        write(self.h / "2026-01-01-0900-B옛문서.md", handoff_doc("B진행"))
        write(self.h / "2026-01-02-0900-본문만.md", "# 옛 핸드오프\n\n- 작업목록: .handoff/작업목록_B진행.md\n")
        write(self.h / "2026-01-03-1000-괄호.md", "# 핸드오프\n\n## 작업목록 연결\n- 작업목록(먼저 진행): .handoff/작업목록_B진행.md\n")

        result = self.box.run("archive", self.h, "--apply", "--include-unlinked")

        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertTrue((self.h / "2026-01-03-1000-괄호.md").is_file(), result.stdout)
        self.assertTrue((self.h / "보관" / "B진행" / "2026-01-01-0900-B옛문서.md").is_file(), result.stdout)
        self.assertTrue((self.h / "2026-01-02-0900-본문만.md").is_file(), result.stdout)

    def test_bad_folder_is_rejected(self):
        result = self.box.run("check", self.box.tmp / "없음")
        self.assertEqual(result.returncode, 2)

    def goal_check(self, rows, inside, after, next_item, goal="새 책 꽂기를 끝낸다", tail=""):
        h = self.box.project(f"goal-{len(os.listdir(self.box.tmp))}", git=False) / ".handoff"
        write(h / "작업목록_목표.md", goal_list(rows, inside, after, next_item, goal) + tail)
        result = self.box.run("check", h)
        return result, line_for(result.stdout, "작업목록_목표.md")

    def test_goal_next_item_follows_the_goal_line_order(self):
        rows = [(1, "완료"), (2, "대기"), (3, "대기"), (4, "대기")]

        right, line = self.goal_check(rows, "4, 3", "2", "4")
        table_order, table_line = self.goal_check(rows, "4, 3", "2", "3")
        outside, outside_line = self.goal_check(rows, "4, 3", "2", "2")

        self.assertEqual(right.returncode, 0, right.stdout)
        self.assertIn("지금 목표 있음(목표까지 남은 항목 2, 목표 뒤 남은 항목 1)", line)
        self.assertIn("다음 작업 4 (맞음)", line)
        self.assertEqual(table_order.returncode, 1, table_order.stdout)
        self.assertIn("다음 작업 3 (규칙상 4)", table_line)
        self.assertIn("다음 작업 2 (규칙상 4)", outside_line)

    def test_goal_line_order_still_waits_for_open_children(self):
        rows = [(1, "대기"), (5, "진행"), ("5-1", "대기"), (6, "대기")]

        result, line = self.goal_check(rows, "5, 5-1, 6", "1", "5-1")

        self.assertEqual(result.returncode, 0, result.stdout)
        self.assertIn("다음 작업 5-1 (맞음)", line)

    def test_goal_with_finished_children_puts_open_parent_first(self):
        rows = [(1, "완료"), (2, "대기"), (3, "진행"), ("3-1", "완료"), (4, "대기")]

        result, line = self.goal_check(rows, "3, 3-1, 4", "2", "3")

        self.assertEqual(result.returncode, 0, result.stdout)
        self.assertIn("다음 작업 3 (맞음)", line)

    def test_goal_lines_must_cover_every_open_item_once(self):
        rows = [(1, "완료"), (2, "대기"), (3, "대기"), (4, "대기")]
        cases = {
            "빠짐": ("3", "2", "어느 번호 줄에도 없는 대기·진행 항목(4)을"),
            "겹침": ("3, 4", "2, 4", "두 번호 줄에 함께 적힌 항목(4)을"),
            "없는 번호": ("3, 4, 9", "2", "표에 없는 번호(9)를"),
            "빈 목표까지": ("", "2, 3, 4", "'목표까지 할 항목' 줄이 없거나 비었다"),
        }
        for name, (inside, after, expected) in cases.items():
            with self.subTest(case=name):
                result, _ = self.goal_check(rows, inside, after, "3")

                self.assertEqual(result.returncode, 1, result.stdout)
                self.assertIn(expected, result.stdout)
                self.assertNotIn("목표까지 할 항목이 모두 끝남", result.stdout)

    def test_goal_number_lines_without_goal_line_are_flagged(self):
        h = self.box.project("goal-no-line", git=False) / ".handoff"
        text = goal_list([(1, "대기"), (2, "대기")], "1", "2", "1", goal=None)
        write(h / "작업목록_목표.md", text)

        result = self.box.run("check", h)

        self.assertEqual(result.returncode, 1, result.stdout)
        self.assertIn("'지금 목표' 줄이 없다", result.stdout)

    def test_goal_parent_with_a_later_child_is_flagged(self):
        rows = [(1, "완료"), (2, "진행"), ("2-1", "완료"), ("2-2", "대기"), (3, "대기")]

        result, _ = self.goal_check(rows, "2, 3", "2-2", "3")

        self.assertEqual(result.returncode, 1, result.stdout)
        self.assertIn("부모 항목 2 아래에 '목표 뒤' 하위 항목(2-2)이 있다", result.stdout)

    def test_goal_gate_closing_a_later_item_is_flagged(self):
        cases = {
            "나열": ([(31, "진행"), (8, "진행"), ("8-2", "대기"), (35, "진행"),
                     (36, "대기", "관문: 31 · 8 · 35 를 가볍게 검증한다")], "31, 35, 36", "8, 8-2", "8, 8-2"),
            "범위": ([(1, "대기"), (2, "대기"), (3, "대기"), (4, "대기", "관문: 1~3번을 검증한다")], "1, 3, 4", "2", "2"),
            "하위": ([(3, "진행"), ("3-1", "완료"), ("3-2", "대기"), (4, "대기", "관문: 3번 전체를 검증한다"), (5, "대기")],
                     "4, 5", "3, 3-2", "3, 3-2"),
        }
        for name, (rows, inside, after, late) in cases.items():
            with self.subTest(case=name):
                result, _ = self.goal_check(rows, inside, after, inside.split(",")[0])

                self.assertEqual(result.returncode, 1, result.stdout)
                self.assertIn(f"범위에 '목표 뒤' 항목({late})이 들어 있다", result.stdout)

    def test_goal_gate_inside_its_goal_passes(self):
        rows = [(1, "대기"), (2, "대기"), (3, "대기", "관문: 1번 · 2번을 검증한다(2026-10-08 10:00 범위 줄임)"), (4, "대기")]

        result, line = self.goal_check(rows, "1, 2, 3", "4", "1")

        self.assertEqual(result.returncode, 0, result.stdout)
        self.assertNotIn("범위에 '목표 뒤'", result.stdout)
        self.assertIn("다음 작업 1 (맞음)", line)

    def test_goal_reached_asks_for_the_next_goal(self):
        rows = [(1, "완료"), (2, "대기"), (3, "완료"), (4, "취소")]

        result, line = self.goal_check(rows, "3, 4", "2", "없음. 다음 목표를 묻는 중")

        self.assertEqual(result.returncode, 1, result.stdout)
        self.assertIn("목표까지 할 항목이 모두 끝남", line)
        self.assertIn("다음 목표를 묻는다", result.stdout)
        self.assertNotIn("규칙상", line)

    def test_goal_record_table_is_not_read_as_items(self):
        rows = [(1, "완료"), (2, "대기"), (3, "대기")]
        record = (
            "\n## 목표 바뀐 기록\n| 때 | 새 목표 | 사용자 원문 | 그때까지 끝낸 것 | 목표 뒤로 미룬 것 | 목표에 닿은 때 |\n"
            "|---|---|---|---|---|---|\n| 2026-10-08 10:00 | 책 꽂기 | 「새 책만 먼저」 | 완료 1개 | 2 | |\n"
        )

        result, line = self.goal_check(rows, "3", "2", "3", tail=record)

        self.assertEqual(result.returncode, 0, result.stdout)
        self.assertIn("진행 중. 대기 2, 완료 1.", line)
        self.assertIn("다음 작업 3 (맞음)", line)

    def test_list_without_goal_lines_keeps_table_order(self):
        rows = [(1, "완료"), (2, "대기"), (3, "대기")]
        h = self.box.project("no-goal", git=False) / ".handoff"
        write(h / "작업목록_목표.md", task_list(rows, next_item="2"))

        result = self.box.run("check", h)

        self.assertEqual(result.returncode, 0, result.stdout)
        self.assertNotIn("지금 목표", result.stdout)
        self.assertIn("다음 작업 2 (맞음)", result.stdout)

    def test_long_memo_is_flagged(self):
        h = self.box.project("memo", git=False) / ".handoff"
        text = task_list([(1, "완료"), (2, "대기"), (3, "대기")], next_item="2")
        text = text.replace("| 1 | 일 1 | 완료 | 조건 | |", "| 1 | 일 1 | 완료 | 조건 | " + "가" * 301 + " |")
        text = text.replace("| 2 | 일 2 | 대기 | 조건 | |", "| 2 | 일 2 | 대기 | 조건 | " + "나" * 300 + " |")
        write(h / "작업목록_메모.md", text)

        result = self.box.run("check", h)

        self.assertEqual(result.returncode, 1, result.stdout)
        self.assertIn("300자 넘는 메모 1개", result.stdout)
        self.assertIn("항목 1개(1(301자))", result.stdout)
        self.assertNotIn("2(300자)", result.stdout)

    def test_memo_with_bare_pipe_counts_the_spilled_cells(self):
        h = self.box.project("memo-pipe", git=False) / ".handoff"
        text = task_list([(1, "대기")], next_item="1")
        text = text.replace("| 1 | 일 1 | 대기 | 조건 | |", "| 1 | 일 1 | 대기 | 조건 | " + "가" * 200 + " | " + "나" * 200 + " |")
        write(h / "작업목록_세로선.md", text)

        result = self.box.run("check", h)

        self.assertIn("300자 넘는 메모 1개", result.stdout)


if __name__ == "__main__":
    unittest.main(verbosity=2)
