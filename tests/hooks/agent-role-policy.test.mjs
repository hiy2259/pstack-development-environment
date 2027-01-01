// node --test tests/hooks/agent-role-policy.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { merge } from "../../payload/claude/hooks/agent-role-policy.mjs";

const DIR = path.dirname(fileURLToPath(import.meta.url));
const HOOK = path.join(DIR, "../../payload/claude/hooks/agent-role-policy.mjs");
const POLICY = path.join(DIR, "../../payload/claude", "policy", "agent-roles.json");
const HELPER = path.join(DIR, "../../payload/claude", "helpers", "agent_policy.py");
const EMPTY = fs.mkdtempSync(path.join(os.tmpdir(), "arp-empty-"));
/** 프로젝트 폴더를 만들고 .claude/agent-roles.json 에 글을 쓴다(글이 문자열이 아니면 JSON 으로). */
function project(content) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "arp-proj-"));
  fs.mkdirSync(path.join(d, ".claude"));
  fs.writeFileSync(path.join(d, ".claude", "agent-roles.json"), typeof content === "string" ? content : JSON.stringify(content));
  return d;
}

function run(input, env = {}) {
  const r = spawnSync("node", [HOOK], {
    input: typeof input === "string" ? input : JSON.stringify(input), encoding: "utf8", timeout: 5000,
    env: { ...process.env, CLAUDE_CODE_ENTRYPOINT: "cli", AGENT_ROLE_POLICY: POLICY, CLAUDE_PROJECT_DIR: EMPTY, ...env },
  });
  assert.equal(r.status, 0, r.stderr);
  if (!r.stdout.trim()) return { decision: "none" };
  const out = JSON.parse(r.stdout).hookSpecificOutput;
  assert.equal(out.hookEventName, "PreToolUse");
  return { decision: out.permissionDecision, reason: out.permissionDecisionReason, input: out.updatedInput };
}
const call = (prompt, ti = {}, extra = {}, env = {}) =>
  run({ tool_name: "Agent", tool_input: { description: "일", prompt, subagent_type: "general-purpose", ...ti }, ...extra }, env);
const inProject = (dir) => ({ CLAUDE_PROJECT_DIR: dir });

test("역할 줄이 없으면 막고 역할 목록을 보인다. 담당 안의 호출이면 밝힌다", () => {
  const r = call("파일을 읽어 표로 옮겨 주세요.", { model: "opus" }, { agent_id: "a1" });
  assert.equal(r.decision, "deny");
  assert.match(r.reason, /^담당\(서브에이전트\) 안에서 부른 /);
  assert.match(r.reason, /「역할:」 줄이 없다/);
  assert.match(r.reason, /기계적 정리/);
  assert.match(r.reason, /정해지지 않은 일/);
});

test("정책에 없는 역할 이름은 막는다", () => {
  const r = call("역할: 요약\n일");
  assert.equal(r.decision, "deny");
  assert.match(r.reason, /「역할: 요약」은 역할 정책에 없는 이름/);
});

test("기계적 정리는 Opus xhigh 로 불러도 Sonnet medium 으로 바뀐다. 다른 입력 칸은 그대로 둔다", () => {
  const r = call("역할: 기계적 정리\n표로 옮겨 주세요.", { model: "opus", effort: "xhigh", run_in_background: true });
  assert.equal(r.decision, "allow");
  assert.equal(r.input.model, "sonnet");
  assert.equal(r.input.effort, "medium");
  assert.equal(r.input.run_in_background, true);
  assert.equal(r.input.subagent_type, "general-purpose");
  assert.match(r.input.prompt, /^역할: 기계적 정리/);
  assert.match(r.reason, /「기계적 정리」 → sonnet medium/);
});

test("모델과 effort 를 적지 않아도 정책 값이 들어간다. 목록 기호와 끝의 마침표, 낫표는 떼고 읽는다", () => {
  for (const line of ["역할: 개발", "- 역할: 개발.", "역할 : 「개발」"]) {
    const r = call(`${line}\n고쳐 주세요.`);
    assert.equal(r.input.model, "opus", line);
    assert.equal(r.input.effort, "xhigh", line);
  }
});

test("허락한 effort 가운데 하나면 그대로 두고, 아니면 첫 값으로 바꾼다", () => {
  assert.equal(call("역할: 설계 겨루기\nx", { model: "opus", effort: "high" }).decision, "none");
  assert.equal(call("역할: 설계 겨루기\nx", { model: "opus", effort: "low" }).input.effort, "high");
});

test("effort max 는 max 지시 줄이 있을 때만 둔다", () => {
  assert.equal(call("역할: 관문 검증\nx", { effort: "max" }).input.effort, "xhigh");
  const r = call("역할: 관문 검증\nmax 지시: 「이번 관문은 max 로 돌려 주세요」\nx", { model: "opus", effort: "max" });
  assert.equal(r.decision, "none");
});

test("개발은 호출에 적은 high 와 medium 을 그대로 두고, 적지 않았거나 허락하지 않은 값이면 xhigh 로 띄운다", () => {
  for (const subagent_type of ["general-purpose", "pstack:poteto-agent"]) {
    for (const effort of ["high", "medium"]) {
      assert.equal(call("역할: 개발\nx", { subagent_type, effort }).input.effort, effort);
      assert.equal(call("역할: 개발\nx", { subagent_type, model: "opus", effort }).decision, "none");
    }
    assert.equal(call("역할: 개발\nx", { subagent_type }).input.effort, "xhigh");
    assert.equal(call("역할: 개발\nx", { subagent_type, effort: "low" }).input.effort, "xhigh");
  }
  assert.equal(call("역할: 관문 검증\nx", { effort: "medium" }).input.effort, "xhigh");
});

test("개발의 effort 를 여럿 허락해도 pstack-models.md 의 코드 역할은 값이 하나다(여럿이면 pstack 이 담당 여럿으로 읽는다)", () => {
  const lines = fs.readFileSync(path.join(DIR, "../../payload/claude", "rules", "pstack-models.md"), "utf8").split("\n");
  for (const name of ["feature, refactoring", "bug-fix", "perf-issue", "hillclimb", "swarm workers"])
    assert.deepEqual(lines.filter((l) => l.startsWith(`${name}: `)), [`${name}: opus xhigh`]);
});

test("시험용 담당은 Haiku 로 띄우고 effort 를 지운다", () => {
  const r = call("역할: 시험용 담당\nx", { model: "opus", effort: "high" });
  assert.equal(r.input.model, "haiku");
  assert.equal("effort" in r.input, false);
});

test("올림 줄이 있으면 모델을 한 단계 올린다. Opus 는 그대로다", () => {
  const r = call("역할: 기계적 정리\n올림: Sonnet 이 표의 열을 두 번 빠뜨림\nx");
  assert.equal(r.input.model, "opus");
  assert.equal(r.input.effort, "medium");
  assert.match(r.reason, /\(올림\)/);
  assert.equal(call("역할: 시험용 담당\n올림: 까닭\nx").input.model, "sonnet");
  assert.equal(call("역할: 개발\n올림: 까닭\nx").input.model, "opus");
});

test("지시문 15줄 뒤에 있는 역할 줄은 읽지 않는다(옮겨 붙인 글 속의 줄과 헷갈리지 않게)", () => {
  const body = Array.from({ length: 15 }, (_, i) => `줄 ${i}`).join("\n");
  assert.equal(call(`${body}\n역할: 개발`).decision, "deny");
});

test("도구형 담당과 claude -p 세션, Agent 가 아닌 도구는 건드리지 않는다", () => {
  for (const t of ["web-fetch", "claude-code-guide", "statusline-setup", "fork"]) {
    assert.equal(call("페이지를 읽어 주세요", { subagent_type: t }).decision, "none", t);
  }
  const sdk = run({ tool_name: "Agent", tool_input: { prompt: "x", subagent_type: "general-purpose" } }, { CLAUDE_CODE_ENTRYPOINT: "sdk-cli" });
  assert.equal(sdk.decision, "none");
  assert.equal(run({ tool_name: "Bash", tool_input: { command: "ls" } }).decision, "none");
});

test("pstack 담당은 정책에 있는 조합이면 손대지 않고, 없는 조합이면 막는다", () => {
  const ps = (model, effort, prompt = "일") => call(prompt, { subagent_type: "pstack:poteto-agent", model, effort });
  assert.equal(ps("opus", "xhigh").decision, "none");
  assert.equal(ps("claude-opus-5-5", "high").decision, "none");
  assert.equal(ps("fable", "xhigh").decision, "deny");
  // Sonnet 값을 쓰던 pstack 역할(how explorer, reflect tooling 등)은 0.15.51 에서 없어졌다
  assert.equal(ps("sonnet", "high").decision, "deny");
  assert.equal(ps("sonnet", "medium").decision, "deny");
  const max = ps("opus", "max");
  assert.equal(max.decision, "deny");
  assert.match(max.reason, /max 지시:/);
  assert.equal(ps("opus", "max", "max 지시: 「max 로」\n일").decision, "none");
  // 역할 줄을 적은 pstack 담당은 역할 정책대로 바꾼다
  assert.equal(ps("opus", "xhigh", "역할: 기계적 정리\n일").input.model, "sonnet");
});

test("역할 줄도 model 도 없는 pstack 담당은 막고 적을 값을 알린다(담당 정의의 model 줄은 Claude Code 가 모르는 이름이다)", () => {
  for (const type of ["pstack:poteto-agent", "pstack:comment-sicko"]) {
    for (const [ti, prompt] of [[{}, "일"], [{ effort: "xhigh" }, "일"], [{ effort: "max" }, "max 지시: 「max 로」\n일"]]) {
      const r = call(prompt, { subagent_type: type, ...ti });
      assert.equal(r.decision, "deny", `${type} ${JSON.stringify(ti)}`);
      assert.match(r.reason, /pstack-models\.md/);
      assert.match(r.reason, /opus xhigh/);
    }
    const r = call("역할: 개발\n일", { subagent_type: type });
    assert.deepEqual([r.input.model, r.input.effort], ["opus", "xhigh"], type);
  }
});

test("스킬이 정한 첫 줄 다음에 둔 역할 줄도 읽고, 역할 줄이 없을 때 첫 줄에 두라고 하지 않는다", () => {
  const first = "Read /x/skills/poteto-mode/worker.md before anything else.";
  assert.equal(call(`${first}\n역할: 기계적 정리\n일`).input.model, "sonnet");
  const r = call(`${first}\n일`);
  assert.equal(r.decision, "deny");
  assert.match(r.reason, /처음 15줄 안에 「역할: <이름>」/);
  assert.doesNotMatch(r.reason, /지시문 첫 줄에/);
});

test("규칙 파일은 정책에서 만든 것과 같고, pstack-models.md 에 새 버전 표시 줄이 있다", () => {
  const home = path.join(DIR, "../../payload/claude");
  const r = spawnSync("python3", [HELPER, "check"], { encoding: "utf8", cwd: EMPTY, env: { ...process.env, CLAUDE_CONFIG_DIR: home, AGENT_ROLE_POLICY: POLICY, CLAUDE_PROJECT_DIR: EMPTY } });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  // 이 줄이 없으면 pstack 0.15.51 의 poteto-mode 가 옛 설정으로 보고 /setup-pstack 을 다시 돌리라고 알린다
  assert.match(fs.readFileSync(path.join(home, "rules", "pstack-models.md"), "utf8"), /^# defaults: 3$/m);
});

test("정책 파일이 없거나 입력이 깨져도 흐름을 막지 않는다", () => {
  assert.equal(call("x", {}, {}).decision, "deny");
  assert.equal(run({ tool_name: "Agent", tool_input: { prompt: "x" } }, { AGENT_ROLE_POLICY: path.join(os.tmpdir(), "없는-정책.json") }).decision, "none");
  assert.equal(run("{깨진 입력").decision, "none");
});

test("정책 파일의 역할 이름은 겹치지 않고, 모델은 아는 이름이며, max 를 기본값으로 둔 역할이 없다", () => {
  const p = JSON.parse(fs.readFileSync(POLICY, "utf8"));
  const names = p.roles.map((r) => r.name);
  assert.equal(new Set(names).size, names.length);
  for (const r of p.roles) {
    assert.ok(["opus", "sonnet", "haiku"].includes(r.model), r.name);
    assert.equal(r.effort.includes("max"), false, r.name);
  }
});

test("프로젝트 설정은 적은 역할만 덮고, 까닭 글에 프로젝트 설정 경로를 적는다", () => {
  const d = project({ roles: [{ name: "탐색과 조사", model: "sonnet", effort: ["high"], why: "문서만 읽음" }] });
  const r = call("역할: 탐색과 조사\nx", {}, {}, inProject(d));
  assert.equal(r.input.model, "sonnet");
  assert.equal(r.input.effort, "high");
  assert.match(r.reason, /프로젝트 설정 .*agent-roles\.json/);
  assert.equal(call("역할: 개발\nx", {}, {}, inProject(d)).input.model, "opus");
});

test("프로젝트 설정에서 새 역할을 더하면 그 프로젝트에서만 쓸 수 있다", () => {
  const d = project({ roles: [{ name: "화면 캡처 정리", does: "캡처를 표로", model: "haiku" }] });
  assert.equal(call("역할: 화면 캡처 정리\nx", { model: "opus" }, {}, inProject(d)).input.model, "haiku");
  assert.match(call("x", {}, {}, inProject(d)).reason, /화면 캡처 정리/);
  assert.equal(call("역할: 화면 캡처 정리\nx").decision, "deny");
});

test("검증 역할은 프로젝트에서 낮출 수 없고 올리는 것은 된다", () => {
  const d = project({ roles: [{ name: "관문 검증", model: "sonnet" }, { name: "interrogate", effort: ["xhigh"] }] });
  const low = call("역할: 관문 검증\nx", { model: "sonnet", effort: "medium" }, {}, inProject(d));
  assert.equal(low.input.model, "opus");
  assert.equal(low.input.effort, "xhigh");
  assert.match(low.reason, /검증 역할 「관문 검증」은 프로젝트에서 낮출 수 없어/);
  assert.equal(call("역할: interrogate\nx", { model: "opus", effort: "high" }, {}, inProject(d)).input.effort, "xhigh");
  const d2 = project({ roles: [{ name: "관문 검증", effort: [] }] });
  assert.equal(call("역할: 관문 검증\nx", {}, {}, inProject(d2)).input.effort, "xhigh");
});

test("프로젝트 설정의 잘못된 값은 건너뛰고 알린다. 깨진 파일이면 전역 값만 쓴다", () => {
  const d = project({ roles: [{ name: "개발", model: "fable" }, { name: "기계적 정리", effort: ["max"] }, { name: "새 일" }] });
  const r = call("역할: 기계적 정리\nx", { model: "opus" }, {}, inProject(d));
  assert.equal(r.input.model, "sonnet");
  assert.equal(r.input.effort, "medium");
  assert.match(r.reason, /모델 fable/);
  assert.match(r.reason, /max 는 「max 지시:」 줄로만/);
  assert.match(r.reason, /새 역할 「새 일」에 모델이 없어/);
  const broken = call("역할: 개발\nx", { model: "sonnet" }, {}, inProject(project("{깨짐")));
  assert.equal(broken.input.model, "opus");
  assert.match(broken.reason, /읽지 못해 전역 값만 씀/);
});

test("CLAUDE_PROJECT_DIR 이 없으면 cwd 에서 위로 올라가며 프로젝트 설정을 찾는다", () => {
  const d = project({ roles: [{ name: "탐색과 조사", model: "sonnet" }] });
  const sub = path.join(d, "a", "b");
  fs.mkdirSync(sub, { recursive: true });
  const r = call("역할: 탐색과 조사\nx", {}, { cwd: sub }, { CLAUDE_PROJECT_DIR: "" });
  assert.equal(r.input.model, "sonnet");
});

test("역할 줄 없는 pstack 담당은 프로젝트 설정과 상관없이 전역 조합으로 본다", () => {
  const d = project({ roles: [{ name: "탐색과 조사", model: "sonnet", effort: ["high"] }] });
  const r = call("일", { subagent_type: "pstack:poteto-agent", model: "opus", effort: "high" }, {}, inProject(d));
  assert.equal(r.decision, "none");
});

test("훅의 merge 와 agent_policy.py show 가 같은 결과를 낸다", () => {
  const policy = JSON.parse(fs.readFileSync(POLICY, "utf8"));
  const cases = [
    { roles: [{ name: "탐색과 조사", model: "sonnet", effort: ["high"] }, { name: "화면 캡처 정리", model: "haiku" }] },
    { roles: [{ name: "관문 검증", model: "sonnet" }, { name: "interrogate", effort: ["xhigh"] }, { name: "개발", model: null }] },
    { roles: [{ name: "개발", model: "fable" }, { name: "기계적 정리", effort: ["max"] }, { name: "" }, "문자열", { name: "새 일" }] },
    { roles: "목록 아님" },
  ];
  for (const c of cases) {
    const d = project(c);
    const r = spawnSync("python3", [HELPER, "show", "--project", d, "--json"], { encoding: "utf8", env: { ...process.env, AGENT_ROLE_POLICY: POLICY } });
    assert.equal(r.status, 0, r.stderr);
    const py = JSON.parse(r.stdout);
    const js = merge(policy, c);
    assert.deepEqual(py.roles, js.roles.map((x) => ({ name: x.name, model: x.model, effort: x.effort, source: x.source })), JSON.stringify(c));
    assert.deepEqual(py.notes, js.notes, JSON.stringify(c));
  }
});
