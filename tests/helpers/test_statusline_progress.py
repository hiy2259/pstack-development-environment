#!/usr/bin/env python3
import json
import os
import re
import shutil
import subprocess
import tempfile
import time
import unittest
from pathlib import Path

SCRIPT = Path(__file__).resolve().parents[2] / "payload/claude/helpers/statusline-progress.mjs"
NODE = shutil.which("node") or "node"
ANSI = re.compile(r"\x1b\[[0-9;]*m")


def said(role, stop=None, text="글"):
    message = {"role": role, "content": [{"type": "text", "text": text}]}
    if role == "assistant":
        message["stop_reason"] = stop
    return {"isSidechain": True, "message": message, "type": role, "uuid": "u"}


ASKED = said("user")
WORKING = said("assistant", "tool_use")
ANSWERED = said("assistant", "end_turn")
STOP_NOTICE = {"type": "attachment", "attachment": {"type": "hook_success", "hookEvent": "SubagentStop"}}


class ProgressTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.folder = self.root / "session" / "subagents"
        self.folder.mkdir(parents=True)

    def agent(self, name, lines, minutes_ago, **meta):
        log = self.folder / f"agent-{name}.jsonl"
        log.write_text("".join(json.dumps(x, separators=(",", ":"), ensure_ascii=False) + "\n" for x in lines), encoding="utf-8")
        log.with_name(f"agent-{name}.meta.json").write_text(json.dumps({"description": name, **meta}), encoding="utf-8")
        when = time.time() - minutes_ago * 60
        os.utime(log, (when, when))

    def shown(self):
        out = subprocess.run(
            [NODE, str(SCRIPT)], input=json.dumps({"cwd": "/x", "session_id": "session"}), text=True, capture_output=True,
            check=True, env={**os.environ, "STATUSLINE_PROGRESS_PROJECTS_DIR": str(self.root)},
        ).stdout
        return ANSI.sub("", out)

    def test_agent_that_answered_is_not_suspected(self):
        self.agent("마침", [ASKED, WORKING, ANSWERED], 30)
        self.assertEqual(self.shown(), "")

    def test_agent_whose_long_answer_overflows_the_tail_is_not_suspected(self):
        self.agent("긴 답", [ASKED, said("assistant", "end_turn", "가" * 20000)], 30)
        self.assertEqual(self.shown(), "")

    def test_agent_that_just_answered_counts_as_done(self):
        self.agent("방금 마침", [ASKED, ANSWERED], 1)
        self.assertIn("에이전트 모두 끝남", self.shown())

    def test_agent_silent_in_the_middle_of_work_is_suspected(self):
        self.agent("멈춤", [ASKED, WORKING], 30)
        self.assertIn("멈춤 의심 「멈춤」", self.shown())

    def test_agent_waiting_for_a_reply_that_never_came_is_suspected(self):
        self.agent("답 없음", [ASKED, ANSWERED, ASKED], 30)
        self.assertIn("멈춤 의심 「답 없음」", self.shown())

    def test_agent_woken_after_its_answer_is_running(self):
        self.agent("깨움", [ASKED, ANSWERED, ASKED], 1)
        self.assertIn("에이전트 동작 1개 · 「깨움」", self.shown())

    def test_child_keeps_running_while_its_parent_rests(self):
        self.agent("부모", [ASKED, ANSWERED], 3)
        self.agent("하위", [ASKED, WORKING], 1, parentAgentId="부모")
        self.assertIn("에이전트 동작 1개 · 「하위」", self.shown())

    def test_child_of_a_stopped_parent_is_not_suspected(self):
        self.agent("부모", [ASKED], 30, finished=True)
        self.agent("하위", [ASKED, WORKING], 30, parentAgentId="부모")
        self.assertEqual(self.shown(), "")

    def test_stop_notice_still_marks_the_end(self):
        self.agent("알림", [ASKED, WORKING, STOP_NOTICE], 30)
        self.assertEqual(self.shown(), "")


if __name__ == "__main__":
    unittest.main()
