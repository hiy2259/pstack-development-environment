// node --test tests/hooks/taskstop-finish.test.mjs
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HOOK = fileURLToPath(new URL("../../payload/claude/hooks/taskstop-finish.mjs", import.meta.url));
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "taskstop-finish-"));
const SID = "00000000-0000-4000-8000-000000000003";
const SUB = path.join(ROOT, "proj", SID, "subagents");
fs.mkdirSync(SUB, { recursive: true });
after(() => fs.rmSync(ROOT, { recursive: true, force: true }));

function meta(file, data) {
  fs.writeFileSync(path.join(SUB, file), JSON.stringify(data));
  return () => JSON.parse(fs.readFileSync(path.join(SUB, file), "utf8"));
}

function stop(taskId, { message = `Successfully stopped task: ${taskId}`, transcript = path.join(ROOT, "proj", `${SID}.jsonl`) } = {}) {
  const input = JSON.stringify({
    tool_name: "TaskStop",
    tool_input: { task_id: taskId },
    tool_response: { message, task_id: taskId },
    session_id: SID,
    transcript_path: transcript,
  });
  const r = spawnSync("node", [HOOK], { input, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
}

test("이름 없이 띄운 에이전트에 finished 를 적는다", () => {
  const read = meta("agent-a1b2c3d4e5f6a7b8c.meta.json", { description: "x" });
  stop("a1b2c3d4e5f6a7b8c");
  assert.equal(read().finished, true);
});

test("이름 붙여 띄운 에이전트를 이름으로 멈추면 finished 를 적는다", () => {
  const read = meta("agent-abook3-shelf2-0123456789abcdef.meta.json", { name: "book3-shelf2", teamName: "t" });
  stop("book3-shelf2");
  assert.equal(read().finished, true);
});

test("서브에이전트가 멈춘 경우에도 같은 세션 폴더를 찾는다", () => {
  const read = meta("agent-anested-1234.meta.json", { name: "nested" });
  stop("nested", { transcript: path.join(SUB, "agent-aparent-9999.jsonl") });
  assert.equal(read().finished, true);
});

test("멈추기에 실패한 호출은 건드리지 않는다", () => {
  const read = meta("agent-afail-5555.meta.json", { name: "fail" });
  stop("fail", { message: "No task found with ID: fail" });
  assert.equal(read().finished, undefined);
});

test("맞는 meta 가 없는 셸 작업은 아무것도 바꾸지 않는다", () => {
  const read = meta("agent-aother-7777.meta.json", { name: "other" });
  stop("bshelf0a1");
  assert.equal(read().finished, undefined);
});
