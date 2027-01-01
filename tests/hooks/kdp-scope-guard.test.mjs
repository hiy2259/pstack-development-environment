// node --test tests/hooks/kdp-scope-guard.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DIR = path.dirname(fileURLToPath(import.meta.url));
const HOOK = path.join(DIR, "../../payload/claude/hooks/kdp-scope-guard.mjs");
// 담당이 scratchpad 의 글을 점검하려고 띄우는 지시문의 모양. 글은 지어냈다
const PROMPT = fs.readFileSync(path.join(DIR, "fixtures", "kdp-scope-guard", "check-prompt.txt"), "utf8");
const template = (target, kind) => [
  kind === undefined ? null : `글 종류: ${kind}`,
  "아래 글을 처음 보는 독자의 눈으로 처음부터 끝까지 읽고 점검해 주세요.",
  "- 점검 기준 파일: /Users/you/.claude/skills/korean-draft-polish/references/점검-기준.md",
  `- 점검할 글: ${target}`,
].filter((x) => x !== null).join("\n");

function run(raw) {
  const r = spawnSync("node", [HOOK], { input: raw, encoding: "utf8", timeout: 5000 });
  assert.equal(r.status, 0, r.stderr);
  if (!r.stdout.trim()) return { decision: "allow", reason: "" };
  const out = JSON.parse(r.stdout).hookSpecificOutput;
  assert.equal(out.hookEventName, "PreToolUse");
  return { decision: out.permissionDecision, reason: out.permissionDecisionReason };
}
const agent = (prompt, extra = {}) => run(JSON.stringify({ tool_name: "Agent", tool_input: { prompt, description: "한국어 점검" }, ...extra }));
const DOC = "/Users/x/proj/docs/설치-가이드.md";

test("글 종류 줄이 없는 지시문은 막히고, 담당 안의 호출이면 그렇게 밝힌다", () => {
  const r = agent(PROMPT, { agent_id: "a1" });
  assert.equal(r.decision, "deny");
  assert.match(r.reason, /^담당\(서브에이전트\) 안에서 부른 /);
  assert.match(r.reason, /「글 종류:」 줄이 없다/);
  assert.match(r.reason, /kdp_check\.py 만 돌려/);
});

test("스킬이 정한 첫 줄 다음에 둔 글 종류 줄도 읽고, 줄이 없을 때 맨 앞에 두라고 하지 않는다", () => {
  const first = "Read /x/skills/poteto-mode/worker.md before anything else.\n";
  assert.equal(agent(first + template(DOC, "가이드")).decision, "allow");
  const r = agent(first + template(DOC));
  assert.equal(r.decision, "deny");
  assert.match(r.reason, /「글 종류: <종류>」 한 줄을 더해/);
  assert.doesNotMatch(r.reason, /맨 앞/);
});

test("작업 기록 종류는 막는다", () => {
  for (const k of ["담당 보고", "검증 기록", "결정 기록", "작업목록", "임시 파일"]) {
    const r = agent(template(DOC, k));
    assert.equal(r.decision, "deny", k);
    assert.match(r.reason, /작업 기록이라 점검 담당을 띄우지 않는다/);
  }
});

test("사람에게 내는 문서는 통과한다(목록 기호, 백틱, 낫표를 붙여도)", () => {
  for (const k of ["가이드", "README", "핸드오프 문서", "보고서"]) assert.equal(agent(template(DOC, k)).decision, "allow", k);
  assert.equal(agent(template(DOC, "x").replace("글 종류: x", "- 글 종류: `핸드오프 문서`")).decision, "allow");
  assert.equal(agent(template(DOC, "「회의록」")).decision, "allow");
});

test("목록에 없는 종류와 설명 없는 「그 밖에」는 막고, 설명을 단 「그 밖에」는 통과한다", () => {
  assert.equal(agent(template(DOC, "메모")).decision, "deny");
  assert.equal(agent(template(DOC, "그 밖에 사람에게 내는 문서")).decision, "deny");
  assert.equal(agent(template(DOC, "그 밖에 사람에게 내는 문서(동영상 대본)")).decision, "allow");
});

test("이름이나 자리로 작업 기록이 분명한 글은 사람용 종류를 적어도 막는다", () => {
  const temp = agent("글 종류: 보고서\n" + PROMPT);  // scratchpad 의 글
  assert.equal(temp.decision, "deny");
  assert.match(temp.reason, /「임시 파일」/);
  for (const p of ["/p/.handoff/작업목록_x.md", "/p/.handoff/자료/x/회신-3-관문-고침.md", "/p/.handoff/자료/x/4-관문-interrogate.md"]) {
    assert.equal(agent(template(p, "보고서")).decision, "deny", p);
  }
});

test("사용자가 점검을 요청한 글은 작업 기록이어도 통과한다", () => {
  assert.equal(agent(template("/p/.handoff/작업목록_x.md", "사용자가 점검을 요청한 글")).decision, "allow");
});

test("점검 호출이 아닌 것과 읽지 못한 입력은 건드리지 않는다", () => {
  assert.equal(agent("결함 목록을 표로 모아 주세요. 점검할 글: /x.md").decision, "allow");
  assert.equal(run(JSON.stringify({ tool_name: "Bash", tool_input: { command: "ls" } })).decision, "allow");
  assert.equal(run("{깨진").decision, "allow");
  assert.equal(run(JSON.stringify({ tool_name: "Agent" })).decision, "allow");
});
