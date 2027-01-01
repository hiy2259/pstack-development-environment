// node --test tests/hooks/subagent-reply-size.test.mjs
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DIR = path.dirname(fileURLToPath(import.meta.url));
const HOOK = path.join(DIR, "../../payload/claude/hooks/subagent-reply-size.mjs");
const FIX = path.join(DIR, "fixtures", "subagent-reply-size");
const fixture = (name) => JSON.parse(fs.readFileSync(path.join(FIX, name), "utf8"));
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "subagent-reply-size-"));
after(() => fs.rmSync(TMP, { recursive: true, force: true }));

const WRITER = fixture("handback-writer.json");
const CHECKER = fixture("handback-checker.json");
const SHORT = fixture("reply-short.json");
const LONG = fixture("reply-long.json");
const BASE = { session_id: "s", transcript_path: "/없는/세션.jsonl", cwd: "/", agent_id: "a1b2c3" };

function run(input) {
  const r = spawnSync("node", [HOOK], { input: typeof input === "string" ? input : JSON.stringify(input), encoding: "utf8", timeout: 5000 });
  assert.equal(r.status, 0, r.error ? String(r.error) : r.stderr);
  return r.stdout.trim() ? JSON.parse(r.stdout) : null;
}
const handback = (fx, extra = {}) => run({ ...BASE, hook_event_name: "PreToolUse", tool_name: "SubagentHandback", tool_input: fx.tool_input, agent_type: fx.agent_type, ...extra });
const stop = (fx, extra = {}) => run({ ...BASE, hook_event_name: "SubagentStop", stop_hook_active: false, agent_transcript_path: "/없는/agent.jsonl", agent_type: fx.agent_type, last_assistant_message: fx.last_assistant_message, ...extra });

function assertDenied(out, length) {
  const h = out?.hookSpecificOutput;
  assert.equal(h?.hookEventName, "PreToolUse");
  assert.equal(h.permissionDecision, "deny");
  assert.match(h.permissionDecisionReason, new RegExp(`${length.toLocaleString("en-US")}자`));
  assert.match(h.permissionDecisionReason, /2,000자/);
  assert.match(h.permissionDecisionReason, /절대 경로/);
}

function transcript(name, ...contents) {
  const file = path.join(TMP, name);
  const lines = [{ type: "user", message: { role: "user", content: "지시문" } }, ...contents.map((content) => ({ type: "assistant", message: { role: "assistant", content } }))];
  fs.writeFileSync(file, lines.concat([{ type: "attachment", attachment: { type: "hook_success" } }]).map((l) => JSON.stringify(l)).join("\n") + "\n");
  return file;
}

test("글쓰기 담당의 11,778자 handback 을 막는다", () => {
  assertDenied(handback(WRITER), 11778);
});

test("점검 담당의 17,010자 handback 을 막는다", () => {
  assertDenied(handback(CHECKER), 17010);
});

test("판정 담당의 808자 회신은 handback 으로 보내도 통과한다", () => {
  assert.equal(handback(SHORT, { tool_input: { message: SHORT.last_assistant_message } }), null);
});

test("한도와 같은 길이는 통과하고 한 글자 넘으면 막는다", () => {
  assert.equal(handback(WRITER, { tool_input: { message: "가".repeat(2000) } }), null);
  assertDenied(handback(WRITER, { tool_input: { message: "가".repeat(2001) } }), 2001);
});

test("SubagentStop 에서 3,261자 마지막 글을 막는다", () => {
  const out = stop(LONG);
  assert.equal(out?.decision, "block");
  assert.match(out.reason, /3,261자/);
  assert.match(out.reason, /절대 경로/);
});

test("Stop 훅에 이미 막혀 이어 가는 담당은 같은 글이라도 통과한다", () => {
  assert.equal(stop(LONG, { stop_hook_active: true }), null);
});

test("SubagentStop 의 808자 회신은 통과한다", () => {
  assert.equal(stop(SHORT), null);
});

test("last_assistant_message 가 없으면 기록의 마지막 assistant 글을 본다", () => {
  const file = transcript("long.jsonl", [{ type: "text", text: LONG.last_assistant_message }]);
  assert.equal(stop(LONG, { last_assistant_message: undefined, agent_transcript_path: file })?.decision, "block");
});

test("기록이 handback 호출로 끝났으면 그 앞의 긴 글을 회신으로 보지 않는다", () => {
  const file = transcript(
    "handback.jsonl",
    [{ type: "text", text: LONG.last_assistant_message }],
    [{ type: "tool_use", id: "toolu_x", name: "SubagentHandback", input: { message: "요약과 경로" } }],
  );
  assert.equal(stop(LONG, { last_assistant_message: undefined, agent_transcript_path: file }), null);
});

test("워크플로 담당의 긴 마지막 글은 통과한다", () => {
  const file = path.join(TMP, "s", "subagents", "workflows", "wf_1", "agent-a1b2c3.jsonl");
  assert.equal(stop(LONG, { agent_transcript_path: file }), null);
});

test("빼낸 종류의 긴 회신은 두 길 모두 통과한다", () => {
  for (const agent_type of ["Explore", "web-fetch", "claude-code-guide"]) {
    assert.equal(handback(CHECKER, { agent_type }), null, agent_type);
    assert.equal(stop(LONG, { agent_type }), null, agent_type);
  }
});

test("메인 스레드 호출(agent_id 없음)은 아무것도 하지 않는다", () => {
  assert.equal(handback(CHECKER, { agent_id: undefined }), null);
  assert.equal(run({ ...BASE, agent_id: undefined, hook_event_name: "Stop", stop_hook_active: false, last_assistant_message: LONG.last_assistant_message }), null);
});

test("다른 도구 호출은 통과한다", () => {
  assert.equal(handback(CHECKER, { tool_name: "SendMessage" }), null);
});

test("깨진 입력과 읽을 수 없는 기록은 통과한다", () => {
  assert.equal(run("{깨진"), null);
  assert.equal(run(""), null);
  assert.equal(stop(LONG, { last_assistant_message: undefined, agent_transcript_path: path.join(TMP, "없음.jsonl") }), null);
});
