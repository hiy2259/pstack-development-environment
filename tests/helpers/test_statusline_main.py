#!/usr/bin/env python3
import json
import os
import re
import shutil
import subprocess
import tempfile
import unicodedata
import unittest
from pathlib import Path

SCRIPT = Path(__file__).resolve().parents[2] / "payload/claude/helpers/statusline-main.mjs"
NODE = shutil.which("node") or "node"
NOW_MS = 1_800_000_000_000
ANSI = re.compile(r"\x1b\[[0-9;]*m")
HEADER = "| 번호 | 할 일 | 상태 | 완료 조건 | 완료 근거 / 메모 |\n|---|---|---|---|---|\n"


def plain(text):
    return ANSI.sub("", text)


def task_list(rows, next_item="1"):
    body = "".join(f"| {num} | 일 {num} | {status} | 조건 | |\n" for num, status in rows)
    return f"# 작업목록: 시험\n- 최초 요청: 시험\n- 다음 작업: {next_item}\n\n{HEADER}{body}"


def write(path, text, mtime=None):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")
    if mtime is not None:
        os.utime(path, (mtime, mtime))


def assistant(msg_id, blocks=(), usage=None, request="req_1", sidechain=False):
    entry = {
        "type": "assistant", "isSidechain": sidechain, "requestId": request,
        "message": {"id": msg_id, "role": "assistant", "content": list(blocks)},
    }
    if usage is not None:
        entry["message"]["usage"] = usage
    return json.dumps(entry, separators=(",", ":"), ensure_ascii=False) + "\n"


def tool(tool_id, name="Bash"):
    return {"type": "tool_use", "id": tool_id, "name": name, "input": {}}


def usage(inp=0, out=0, write_=0, read=0):
    return {"input_tokens": inp, "output_tokens": out, "cache_creation_input_tokens": write_, "cache_read_input_tokens": read}


class Sandbox:
    def __init__(self):
        self.tmp = Path(os.path.realpath(tempfile.mkdtemp(prefix="statusline-main-")))
        self.cache = self.tmp / "cache"
        self.config = self.tmp / "config"
        self.config.mkdir()
        self.env = dict(
            os.environ,
            STATUSLINE_MAIN_CACHE_DIR=str(self.cache),
            STATUSLINE_MAIN_NOW_MS=str(NOW_MS),
            CLAUDE_CONFIG_DIR=str(self.config),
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

    def git(self, root, *args):
        subprocess.run(["git", "-C", str(root), *args], check=True, env=self.env, capture_output=True)

    def render(self, payload, now_ms=NOW_MS, **env):
        stdin = payload if isinstance(payload, str) else json.dumps(payload, ensure_ascii=False)
        result = subprocess.run(
            [NODE, str(SCRIPT)], input=stdin, capture_output=True, text=True,
            env={**self.env, "STATUSLINE_MAIN_NOW_MS": str(now_ms), **env}, timeout=30,
        )
        return result.returncode, plain(result.stdout), result.stderr


class StatuslineMainTest(unittest.TestCase):
    def setUp(self):
        self.box = Sandbox()
        self.proj = self.box.tmp / "proj"
        self.proj.mkdir()

    def tearDown(self):
        self.box.close()

    def payload(self, **extra):
        base = {"cwd": str(self.proj), "workspace": {"current_dir": str(self.proj), "project_dir": str(self.proj)}}
        base.update(extra)
        return base

    def render_ok(self, payload, **kw):
        code, out, err = self.box.render(payload, **kw)
        self.assertEqual(code, 0, err)
        self.assertEqual(err, "")
        return out

    # ── 입력이 없거나 깨졌을 때 ──

    def test_missing_or_broken_input_draws_nothing_and_exits_zero(self):
        for stdin in ("", "{}", "not json", "[1, 2]", "null"):
            with self.subTest(stdin=stdin):
                self.assertEqual(self.render_ok(stdin), "")

    def test_broken_cache_files_and_unwritable_cache_dir_still_draw(self):
        transcript = self.box.tmp / "t.jsonl"
        write(transcript, assistant("m1", [tool("t1")], usage(1, 2)))
        write(self.proj / ".handoff" / "작업목록_가.md", task_list([(1, "대기")]))
        payload = self.payload(transcript_path=str(transcript), model={"display_name": "Opus 5.5"})
        first = self.render_ok(payload)
        for path in self.box.cache.iterdir():
            path.write_text("{not json", encoding="utf-8")
        self.assertEqual(self.render_ok(payload), first)
        blocker = self.box.tmp / "file-not-dir"
        blocker.write_text("x", encoding="utf-8")
        self.assertEqual(self.render_ok(payload, STATUSLINE_MAIN_CACHE_DIR=str(blocker / "cache")), first)

    # ── git 정보 ──

    def make_repo(self):
        origin = self.box.tmp / "my-repo.git"
        subprocess.run(["git", "init", "-q", "--bare", "-b", "main", str(origin)], check=True, env=self.box.env)
        self.box.git(self.proj, "init", "-q", "-b", "main")
        write(self.proj / "a.txt", "a\n")
        self.box.git(self.proj, "add", "a.txt")
        self.box.git(self.proj, "commit", "-q", "-m", "a")
        self.box.git(self.proj, "remote", "add", "origin", str(origin))
        self.box.git(self.proj, "push", "-q", "-u", "origin", "main")
        write(self.proj / "b.txt", "b\n")
        self.box.git(self.proj, "add", "b.txt")
        self.box.git(self.proj, "commit", "-q", "-m", "b")

    def test_git_line_shows_repo_branch_and_counts(self):
        self.make_repo()
        write(self.proj / "a.txt", "changed\n")
        write(self.proj / "new.txt", "n\n")
        write(self.proj / "staged.txt", "s\n")
        self.box.git(self.proj, "add", "staged.txt")
        out = self.render_ok(self.payload())
        self.assertEqual(out.splitlines()[0], "repo:[my-repo] | branch:[main] | +1 !1 ?1 ⇡1")

    def test_git_result_is_reused_within_ttl_then_refreshed(self):
        self.make_repo()
        write(self.proj / "new1.txt", "n\n")
        self.assertIn("?1", self.render_ok(self.payload()).splitlines()[0])
        write(self.proj / "new2.txt", "n\n")
        self.assertIn("?1", self.render_ok(self.payload(), now_ms=NOW_MS + 1000).splitlines()[0])
        self.assertIn("?2", self.render_ok(self.payload(), now_ms=NOW_MS + 6000).splitlines()[0])

    def test_no_git_line_outside_a_repo_or_without_git(self):
        self.assertNotIn("repo:", self.render_ok(self.payload(model={"display_name": "X"})))
        self.make_repo()
        no_git_path = str(Path(NODE).resolve().parent)
        out = self.render_ok(self.payload(model={"display_name": "X"}), PATH=no_git_path,
                             STATUSLINE_MAIN_CACHE_DIR=str(self.box.tmp / "cache-nogit"))
        if shutil.which("git", path=no_git_path) is None:
            self.assertEqual(out, "model:[X]")

    # ── 사용 한도 ──

    def test_rate_limits_draw_bars_and_time_to_reset(self):
        now = NOW_MS // 1000
        limits = {
            "five_hour": {"used_percentage": 41, "resets_at": now + 5 * 3600 + 31 * 60 + 30},
            "seven_day": {"used_percentage": 67, "resets_at": now + 4 * 86400 + 5 * 3600 + 10},
        }
        out = self.render_ok(self.payload(rate_limits=limits))
        self.assertEqual(out, "5h:[###-----]41%(5h31m) wk:[#####---]67%(4d5h)")

    def test_rate_limits_skip_missing_windows_and_past_resets(self):
        now = NOW_MS // 1000
        self.assertEqual(self.render_ok(self.payload(rate_limits={})), "")
        self.assertEqual(self.render_ok(self.payload()), "")
        limits = {
            "five_hour": {"used_percentage": None, "resets_at": None},
            "seven_day": {"used_percentage": 95, "resets_at": now - 10},
            "spend_limit": {"used_percentage": 10, "resets_at": now + 60},
        }
        self.assertEqual(self.render_ok(self.payload(rate_limits=limits)), "wk:[########]95%")

    def test_per_model_weekly_limit_is_drawn_only_when_input_has_it(self):
        now = NOW_MS // 1000
        limits = {"seven_day": {"used_percentage": 10}, "seven_day_opus": {"used_percentage": 0, "resets_at": now + 7200}}
        self.assertEqual(self.render_ok(self.payload(rate_limits=limits)), "wk:[#-------]10% opus:[--------]0%(2h0m)")

    # ── 모델과 컨텍스트 ──

    def test_model_thinking_and_context_from_input(self):
        payload = self.payload(
            model={"id": "claude-opus-5-5", "display_name": "Opus 5.5"},
            thinking={"enabled": True}, effort={"level": "xhigh"},
            context_window={"used_percentage": 62, "context_window_size": 400000, "total_input_tokens": 1},
        )
        self.assertEqual(self.render_ok(payload), "model:[Opus 5.5] | thinking:[on·xhigh] | ctx:[######----]62%")
        payload = self.payload(model={"id": "claude-x"}, thinking={"enabled": False})
        self.assertEqual(self.render_ok(payload), "model:[claude-x] | thinking:[off]")

    def test_context_is_computed_when_percentage_is_missing(self):
        payload = self.payload(context_window={"context_window_size": 200000, "total_input_tokens": 50000})
        self.assertEqual(self.render_ok(payload), "ctx:[###-------]25%")
        self.assertEqual(self.render_ok(self.payload(context_window={})), "")

    def test_thinking_falls_back_to_settings_only_without_input_fields(self):
        model = {"id": "claude-opus-5-5", "display_name": "Opus 5.5"}
        self.assertEqual(self.render_ok(self.payload(model=model)), "model:[Opus 5.5]")
        write(self.box.config / "settings.json", json.dumps(
            {"effortLevel": "low", "modelSettings": {"claude-opus-5-5": {"effortLevel": "high"}}}))
        self.assertEqual(self.render_ok(self.payload(model=model)), "model:[Opus 5.5] | thinking:[설정 high]")
        write(self.proj / ".claude" / "settings.local.json", json.dumps({"effortLevel": "max"}))
        self.assertEqual(self.render_ok(self.payload(model=model)), "model:[Opus 5.5] | thinking:[설정 max]")
        self.assertEqual(self.render_ok(self.payload(model=model, effort={"level": "medium"})),
                         "model:[Opus 5.5] | thinking:[medium]")

    # ── 세션 시간과 호출 수, 토큰 ──

    def test_session_length_from_cost(self):
        self.assertEqual(self.render_ok(self.payload(cost={"total_duration_ms": 5_400_000})), "session:[1h30m]")
        self.assertEqual(self.render_ok(self.payload(cost={"total_duration_ms": 2 * 86400e3 + 3 * 3600e3})),
                         "session:[2d3h]")
        self.assertEqual(self.render_ok(self.payload(cost={})), "")

    def test_calls_and_tokens_count_each_tool_id_and_response_once(self):
        transcript = self.box.tmp / "t.jsonl"
        u = usage(inp=2, out=50, write_=300, read=1000)
        write(transcript, "".join([
            assistant("m1", [tool("t1", "Bash")], u),
            assistant("m1", [tool("t2", "Agent")], u),
            '{"type":"user","message":{"role":"user","content":"hi"}}\n',
            assistant("m2", [tool("t1", "Bash")], usage(out=8, read=10), request="req_2"),
            assistant("s1", [tool("t9", "Bash")], usage(out=999), request="req_9", sidechain=True),
            "{broken json line\n",
        ]))
        out = self.render_ok(self.payload(transcript_path=str(transcript), cost={"total_duration_ms": 60_000}))
        self.assertEqual(out, "session:[1m] | 🔧2 🤖1 | 메인 세션 토큰:[1.4k · 출력 58]")

    def test_grown_transcript_reads_only_the_new_part(self):
        transcript = self.box.tmp / "t.jsonl"
        padding = '{"type":"user","message":{"content":"' + "x" * 400 + '"}}\n'
        write(transcript, padding + assistant("m1", [tool("t1", "Agent")], usage(out=1)))
        payload = self.payload(transcript_path=str(transcript))
        self.assertEqual(self.render_ok(payload), "🔧1 🤖1 | 메인 세션 토큰:[1 · 출력 1]")

        # 이미 읽은 부분을 같은 길이로 바꾼다. 처음부터 다시 읽으면 🤖 가 0 이 된다.
        text = transcript.read_text(encoding="utf-8").replace('"name":"Agent"', '"name":"Bash_"')
        transcript.write_text(text, encoding="utf-8")
        with transcript.open("a", encoding="utf-8") as f:
            f.write(assistant("m2", [tool("t2"), tool("t1", "Agent")], usage(out=2), request="req_2"))
            f.write(assistant("m3", [tool("t3")], usage(out=4), request="req_3")[:-20])
        self.assertEqual(self.render_ok(payload), "🔧2 🤖1 | 메인 세션 토큰:[3 · 출력 3]")

        with transcript.open("a", encoding="utf-8") as f:
            f.write(assistant("m3", [tool("t3")], usage(out=4), request="req_3")[-20:])
        self.assertEqual(self.render_ok(payload), "🔧3 🤖1 | 메인 세션 토큰:[7 · 출력 7]")
        state = json.loads(next(self.box.cache.glob("tx-*.json")).read_text(encoding="utf-8"))
        self.assertEqual(state["offset"], transcript.stat().st_size)

    def test_long_transcript_is_caught_up_over_several_renders(self):
        transcript = self.box.tmp / "t.jsonl"
        long_line = '{"type":"user","message":{"content":"' + "y" * 700 + '"}}\n'
        write(transcript, "".join(
            [assistant(f"m{i}", [tool(f"t{i}")], usage(out=1), request=f"r{i}") for i in range(6)]
            + [long_line]
            + [assistant(f"n{i}", [tool(f"u{i}")], usage(out=1), request=f"q{i}") for i in range(6)]
        ))
        payload = self.payload(transcript_path=str(transcript))
        outs = [self.render_ok(payload, STATUSLINE_MAIN_TX_BUDGET="300") for _ in range(40)]
        self.assertIn("…", outs[0])
        tools = [int(re.match(r"🔧(\d+)", out).group(1)) if out.startswith("🔧") else 0 for out in outs]
        self.assertEqual(tools, sorted(tools), outs)
        self.assertEqual(outs[-1], "🔧12 | 메인 세션 토큰:[12 · 출력 12]")
        first_done = next(i for i, out in enumerate(outs) if "…" not in out)
        self.assertTrue(all(out == outs[-1] for out in outs[first_done:]), outs[first_done:])

    def test_rewritten_transcript_is_counted_again(self):
        transcript = self.box.tmp / "t.jsonl"
        write(transcript, assistant("m1", [tool("t1"), tool("t2"), tool("t3")], usage(out=1)))
        payload = self.payload(transcript_path=str(transcript))
        self.assertIn("🔧3", self.render_ok(payload))
        write(transcript, assistant("n1", [tool("u1")], usage(out=5), request="req_new"))
        self.assertEqual(self.render_ok(payload), "🔧1 | 메인 세션 토큰:[5 · 출력 5]")

    def test_missing_or_unreadable_transcript_draws_no_counts(self):
        for path in (self.box.tmp / "none.jsonl", self.box.tmp):
            with self.subTest(path=path):
                payload = self.payload(transcript_path=str(path), cost={"total_duration_ms": 0})
                self.assertEqual(self.render_ok(payload), "session:[0m]")

    # ── 작업목록 진행 ──

    def test_no_task_list_draws_no_task_cell(self):
        self.assertEqual(self.render_ok(self.payload()), "")
        write(self.proj / ".handoff" / "작업목록_끝.md", task_list([(1, "완료"), (2, "취소"), (3, "보류")]))
        self.assertEqual(self.render_ok(self.payload()), "")

    def test_newest_open_list_wins_among_many(self):
        h = self.proj / ".handoff"
        write(h / "작업목록_오래됨.md", task_list([(1, "대기"), (2, "진행")], "1"), mtime=1000)
        write(h / "작업목록_최근.md", task_list([(1, "완료"), ("3-1", "**진행**")], "3-1(설명) 할 일"), mtime=2000)
        write(h / "작업목록_끝남.md", task_list([(1, "완료")]), mtime=3000)
        write(h / "보관" / "작업목록_보관됨.md", task_list([(1, "대기")]), mtime=4000)
        self.assertEqual(self.render_ok(self.payload()), "작업:[다음 3-1 · 남은 1]")

        nfd = unicodedata.normalize("NFD", "작업목록_하위.md")
        write(h / "project-x" / nfd, task_list([(1, "대기"), (2, "대기"), (3, "완료")], "없음"), mtime=5000)
        self.assertEqual(self.render_ok(self.payload()), "작업:[남은 2]")

        write(h / "a" / "b" / "작업목록_깊음.md", task_list([(1, "대기")], "7"), mtime=6000)
        self.assertEqual(self.render_ok(self.payload()), "작업:[남은 2]")

    def test_task_cell_follows_edits_and_ignores_other_tables(self):
        h = self.proj / ".handoff"
        text = task_list([(1, "진행"), (2, "대기")], "2") + "\n## 제안\n| 제안 | 상태 |\n|---|---|\n| 가 | 대기 |\n"
        write(h / "작업목록_가.md", text, mtime=1000)
        self.assertEqual(self.render_ok(self.payload()), "작업:[다음 2 · 남은 2]")
        write(h / "작업목록_가.md", text.replace("| 1 | 일 1 | 진행 |", "| 1 | 일 1 | 완료 |"), mtime=2000)
        self.assertEqual(self.render_ok(self.payload()), "작업:[다음 2 · 남은 1]")

    def test_project_dir_is_preferred_over_cwd(self):
        other = self.box.tmp / "other"
        write(other / ".handoff" / "작업목록_다른곳.md", task_list([(1, "대기")], "1"))
        write(self.proj / ".handoff" / "작업목록_여기.md", task_list([(5, "대기"), (6, "대기")], "5"))
        payload = {"cwd": str(other), "workspace": {"current_dir": str(other), "project_dir": str(self.proj)}}
        self.assertEqual(self.render_ok(payload), "작업:[다음 5 · 남은 2]")
        self.assertEqual(self.render_ok({"cwd": str(other)}), "작업:[다음 1 · 남은 1]")

    # ── 야간 모드 ──

    def test_night_cell_is_left_out_without_the_night_mode_tool(self):
        """상태 파일이 있어도 helpers/night-mode.mjs 가 없으면 그 칸만 빠지고 나머지는 그대로 나온다."""
        state = {"session": "s1", "folder": "/x", "until": "2027-01-16T07:00:00+09:00"}
        write(self.box.config / "state" / "night" / "s1.json", json.dumps(state))
        payload = self.payload(session_id="s1", cost={"total_duration_ms": 0})
        self.assertEqual(self.render_ok(payload, TZ="Asia/Seoul", NIGHT_MODE_STATE_DIR=""), "session:[0m]")

    # ── 줄 나누기 ──

    def test_full_payload_uses_three_lines(self):
        transcript = self.box.tmp / "t.jsonl"
        write(transcript, assistant("m1", [tool("t1")], usage(out=1)))
        write(self.proj / ".handoff" / "작업목록_가.md", task_list([(1, "대기")]))
        self.make_repo()
        payload = self.payload(
            transcript_path=str(transcript), model={"display_name": "Opus 5.5"},
            thinking={"enabled": True}, context_window={"used_percentage": 10},
            rate_limits={"five_hour": {"used_percentage": 1}}, cost={"total_duration_ms": 0},
        )
        self.assertEqual(self.render_ok(payload).splitlines(), [
            "repo:[my-repo] | branch:[main] | ?1 ⇡1",
            "model:[Opus 5.5] | thinking:[on] | 5h:[--------]1% | ctx:[#---------]10%",
            "session:[0m] | 🔧1 | 메인 세션 토큰:[1 · 출력 1] | 작업:[다음 1 · 남은 1]",
        ])


if __name__ == "__main__":
    unittest.main(verbosity=2)
