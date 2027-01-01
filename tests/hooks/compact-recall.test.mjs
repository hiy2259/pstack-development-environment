// node --test tests/hooks/compact-recall.test.mjs
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HOOK = fileURLToPath(new URL("../../payload/claude/hooks/compact-recall.mjs", import.meta.url));
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "compact-recall-"));
after(() => fs.rmSync(TMP, { recursive: true, force: true }));

const LEAD =
  "압축 전에 받은 최근 질문과 답입니다(세션 기록에서 그대로 꺼냈습니다). 답이 작업목록이나 인터뷰 기록 파일에 아직 적혀 있지 않으면 다른 일보다 먼저 적습니다. 그다음 작업목록과 인터뷰 기록 파일을 다시 열고 이어 갑니다(interview.md 「인터뷰와 컨텍스트 압축」).";

let seq = 0;
const ask = (question, labels = ["가. 예 (추천)", "나. 아니요"], extra = {}) => {
  const id = `toolu_${++seq}`;
  const options = labels.map((label) => ({ label, description: "설명" }));
  return { id, line: { type: "assistant", isSidechain: false, message: { role: "assistant", content: [{ type: "tool_use", id, name: "AskUserQuestion", input: { questions: [{ question, header: "머리", multiSelect: false, options }] } }] }, ...extra } };
};
const answer = (call, text, extra = {}) => ({ type: "user", isSidechain: false, message: { role: "user", content: [{ type: "tool_result", tool_use_id: call.id, content: text }] }, ...extra });
const blocked = (call) => ({ type: "user", isSidechain: false, message: { role: "user", content: [{ type: "tool_result", tool_use_id: call.id, content: "PreToolUse:AskUserQuestion hook error: [ask-guard] 막았다", is_error: true }] } });
const rejected = (call) => ({ type: "user", isSidechain: false, toolUseResult: "User rejected tool use", message: { role: "user", content: [{ type: "tool_result", tool_use_id: call.id, content: "The user doesn't want to proceed with this tool use. The tool use was rejected (eg. if it was a file edit, the new_string was NOT written to the file). STOP what you are doing and wait for the user to tell you how to proceed.", is_error: true }] } });
// 실제 기록의 모양: 사용자가 친 메시지는 content 가 문자열, 하네스가 넣은 중단 표시는 text 블록 목록이다.
const typed = (text, extra = {}) => ({ type: "user", isSidechain: false, promptSource: "typed", origin: { kind: "human" }, message: { role: "user", content: text }, ...extra });
const interrupted = (text = "[Request interrupted by user]") => ({ type: "user", isSidechain: false, rowSource: "harness", message: { role: "user", content: [{ type: "text", text }] } });
// 일하는 도중 보낸 메시지는 user 줄이 아니라 queued_command 첨부로 남는다.
const queued = (prompt, commandMode = "prompt", origin = { kind: "human" }) => ({ type: "attachment", isSidechain: false, attachment: { type: "queued_command", prompt, commandMode, origin, humanTurn: true } });
const followUps = (text, question) => {
  const block = text.split("\n\n").find((b) => b.includes(`질문: ${question}\n`));
  assert.ok(block, `${question} 블록이 없다`);
  const at = block.indexOf("\n뒤이은 사용자 말:\n");
  return at < 0 ? [] : block.slice(at + "\n뒤이은 사용자 말:\n".length).split(/\n(?=\(\d+\) )/).map((w) => w.replace(/^\(\d+\) /, ""));
};

function transcript(...lines) {
  const file = path.join(TMP, `t${++seq}.jsonl`);
  fs.writeFileSync(file, lines.map((l) => (typeof l === "string" ? l : JSON.stringify(l))).join("\n") + "\n");
  return file;
}

// 진짜 설정 폴더의 pstack 버전에 기대지 않게, 설치 기록만 든 설정 폴더를 따로 쓴다.
const config = (installed) => {
  const dir = fs.mkdtempSync(path.join(TMP, "config-"));
  fs.mkdirSync(path.join(dir, "plugins"));
  if (installed !== undefined) fs.writeFileSync(path.join(dir, "plugins", "installed_plugins.json"), installed);
  return dir;
};
const pstackAt = (installPath) => config(JSON.stringify({ version: 2, plugins: { "다른@곳": [{ installPath: "/다른" }], "pstack@cursor-plugins": [{ scope: "user", installPath, version: "9.9.9" }] } }));
const pstackFolder = (dir) => {
  fs.mkdirSync(path.join(dir, "skills", "poteto-mode", "playbooks"), { recursive: true });
  for (const name of ["feature", "bug-fix", "opening-a-pr", "eval"]) fs.writeFileSync(path.join(dir, "skills", "poteto-mode", "playbooks", `${name}.md`), "");
  return dir;
};
const PSTACK = pstackFolder(path.join(TMP, "pstack", "9.9.9"));
const CONFIG = pstackAt(PSTACK);

function run(input, configDir = CONFIG) {
  const r = spawnSync("node", [HOOK], { input: typeof input === "string" ? input : JSON.stringify(input), encoding: "utf8", timeout: 5000, env: { ...process.env, CLAUDE_CONFIG_DIR: configDir } });
  assert.equal(r.status, 0, r.error ? String(r.error) : r.stderr);
  return r.stdout.trim() ? JSON.parse(r.stdout) : null;
}
const compact = (file, configDir) => run({ session_id: "s", hook_event_name: "SessionStart", source: "compact", transcript_path: file }, configDir);
const context = (out) => {
  assert.equal(out?.hookSpecificOutput?.hookEventName, "SessionStart");
  return out.hookSpecificOutput.additionalContext;
};

test("압축 직후에는 질문, 선택지, 답을 모델에게 다시 보이고 사용자에게 건수를 알린다", () => {
  const q = ask("책을 며칠 동안 빌려 줄까요?", ["가. 14일 (추천)", "나. 회원 투표에 맡김"]);
  const text = context(compact(transcript(q.line, answer(q, '"책을 며칠 동안 빌려 줄까요?"="나. 회원 투표에 맡김"'))));
  assert.ok(text.startsWith(LEAD + "\n"), text);
  assert.match(text, /질문: 책을 며칠 동안 빌려 줄까요\?/);
  assert.match(text, /선택지: 가\. 14일 \(추천\), 나\. 회원 투표에 맡김/);
  assert.match(text, /답: "책을 며칠 동안 빌려 줄까요\?"="나\. 회원 투표에 맡김"/);
  assert.equal(compact(transcript(q.line, answer(q, "답"))).systemMessage, "압축 뒤 최근 질문과 답 1건을 다시 보였습니다.");
});

test("압축이 아닌 세션 시작에는 아무것도 내지 않는다", () => {
  const q = ask("질문");
  const file = transcript(q.line, answer(q, "답"));
  for (const source of ["startup", "resume", "clear", undefined]) {
    assert.equal(run({ hook_event_name: "SessionStart", source, transcript_path: file }), null, String(source));
  }
});

test("훅이 막은 호출은 빼고 다시 낸 질문만 보인다", () => {
  const first = ask("막힌 질문");
  const retry = ask("고쳐 낸 질문");
  const out = compact(transcript(first.line, blocked(first), retry.line, answer(retry, "받은 답")));
  const text = context(out);
  assert.doesNotMatch(text, /막힌 질문|ask-guard/);
  assert.match(text, /질문: 고쳐 낸 질문\n선택지: .*\n답: 받은 답/);
  assert.equal(out.systemMessage, "압축 뒤 최근 질문과 답 1건을 다시 보였습니다.");
});

test("막힌 호출만 있으면 아무것도 내지 않는다", () => {
  const q = ask("막힌 질문");
  assert.equal(compact(transcript(q.line, blocked(q))), null);
});

test("사이드체인(하위 에이전트)의 질문과 답은 보이지 않는다", () => {
  const side = ask("담당이 낸 질문", undefined, { isSidechain: true });
  const main = ask("메인이 낸 질문");
  const text = context(compact(transcript(side.line, answer(side, "담당 답", { isSidechain: true }), main.line, answer(main, "메인 답"))));
  assert.doesNotMatch(text, /담당/);
  assert.match(text, /메인이 낸 질문/);
});

test("아직 답이 오지 않은 마지막 질문은 답 없음으로 보인다", () => {
  const done = ask("끝난 질문");
  const open = ask("열린 질문");
  const text = context(compact(transcript(done.line, answer(done, "끝난 답"), open.line)));
  assert.match(text, /질문: 열린 질문\n선택지: .*\n답: 답 없음/);
  assert.match(text, /질문: 끝난 질문\n선택지: .*\n답: 끝난 답/);
});

test("마지막 세 짝만 가장 최근 것부터 보인다", () => {
  const calls = [1, 2, 3, 4, 5].map((n) => ask(`질문${n}번`));
  const out = compact(transcript(...calls.flatMap((c, i) => [c.line, answer(c, `답${i + 1}번`)])));
  const text = context(out);
  assert.doesNotMatch(text, /질문1번|질문2번|답1번|답2번/);
  const at = (s) => text.indexOf(s);
  assert.ok(at("질문5번") > 0 && at("질문5번") < at("질문4번") && at("질문4번") < at("질문3번"), text);
  assert.equal(out.systemMessage, "압축 뒤 최근 질문과 답 3건을 다시 보였습니다.");
});

test("긴 질문, 선택지, 답은 상한에서 자르고 잘림 표시를 붙인다", () => {
  const q = ask("가".repeat(401), ["나".repeat(250), "다".repeat(250)]);
  const text = context(compact(transcript(q.line, answer(q, "라".repeat(2001)))));
  assert.ok(text.includes(`질문: ${"가".repeat(400)}…(잘림)\n`), "질문 400자");
  assert.ok(text.includes(`선택지: ${"나".repeat(250)}, ${"다".repeat(148)}…(잘림)\n`), "선택지 400자");
  assert.ok(text.includes(`답: ${"라".repeat(2000)}…(잘림)`), "답 2,000자");
  assert.ok(!text.includes("가".repeat(401)) && !text.includes("라".repeat(2001)));
});

test("상한과 같은 길이는 자르지 않는다", () => {
  const q = ask("가".repeat(400));
  const text = context(compact(transcript(q.line, answer(q, "라".repeat(2000)))));
  assert.ok(text.includes(`질문: ${"가".repeat(400)}\n`));
  assert.ok(text.endsWith(`답: ${"라".repeat(2000)}`));
  assert.doesNotMatch(text, /잘림/);
});

test("전체가 8,000자를 넘으면 자르되 가장 최근 답은 온전히 남는다", () => {
  const calls = ["ㄱ", "ㄴ", "ㄷ"].map((c) => ask(c.repeat(400), [c.repeat(400)]));
  const text = context(compact(transcript(...calls.flatMap((c, i) => [c.line, answer(c, `${i}`.repeat(2000))]))));
  assert.equal([...text].length, 8000);
  assert.ok(text.endsWith("…(잘림)"));
  assert.ok(text.includes(`답: ${"2".repeat(2000)}\n`), "가장 최근 답");
});

test("깨진 줄과 다른 종류의 줄이 섞여도 질문과 답을 찾는다", () => {
  const q = ask("깨진 줄 뒤의 질문");
  const text = context(compact(transcript('{"type":"assistant","message":{"content":[{"type":"tool_use","name":"AskUserQuestion"', "", "아무 글", { type: "attachment" }, q.line, '{"type":"user", 깨짐 "tool_result"', 'null', answer(q, "찾은 답"))));
  assert.match(text, /질문: 깨진 줄 뒤의 질문\n선택지: .*\n답: 찾은 답/);
});

test("기록이 없거나 읽을 수 없거나 질문이 없으면 아무것도 내지 않는다", () => {
  assert.equal(compact(path.join(TMP, "없음.jsonl")), null);
  assert.equal(compact(TMP), null);
  assert.equal(run({ hook_event_name: "SessionStart", source: "compact" }), null);
  assert.equal(compact(transcript({ type: "user", message: { role: "user", content: "질문 없는 세션" } })), null);
  assert.equal(run("{깨진"), null);
  assert.equal(run(""), null);
});

test("기타 칸에 쓰다 끊긴 답 뒤에 사용자가 다시 쓴 메시지를 그 질문에 붙인다", () => {
  const q = ask("책을 며칠 동안 빌려 줄까요?");
  const text = context(compact(transcript(q.line, answer(q, '"책을 며칠 동안 빌려 줄까요?"="두꺼운 책은 14일로 모자랍니다. 소설은 괜찮으니 7"'), interrupted(), typed("두꺼운 책은 14일로 모자랍니다. 한 번 늘려 주는 편이 나을 것 같습니다."))));
  assert.match(text, /답: "책을 며칠 동안 빌려 줄까요\?"="두꺼운 책은 14일로 모자랍니다\. 소설은 괜찮으니 7"\n뒤이은 사용자 말:\n\(1\) 두꺼운 책은 14일로 모자랍니다\. 한 번 늘려 주는 편이 나을 것 같습니다\.$/);
});

test("일하는 도중 보낸 메시지도 뒤이은 사용자 말로 붙인다", () => {
  const q = ask("어느 방식으로 풀까요?");
  const text = context(compact(transcript(q.line, answer(q, "가"), queued("반납일을 알려 주는 쪽지도 있으면 좋겠습니다"), queued([{ type: "text", text: "[Image #2] 사진처럼 꽂아 주세요" }, { type: "image", source: { type: "base64", media_type: "image/png", data: "AAAA" } }]))));
  assert.deepEqual(followUps(text, "어느 방식으로 풀까요?"), ["반납일을 알려 주는 쪽지도 있으면 좋겠습니다", "[Image #2] 사진처럼 꽂아 주세요"]);
});

test("질문 창을 거절하고 일반 메시지로 쓴 답은 거절한 질문에 붙는다", () => {
  const before = ask("앞 질문");
  const q = ask("거절한 질문");
  const out = compact(transcript(before.line, answer(before, "앞 답"), q.line, rejected(q), interrupted("[Request interrupted by user for tool use]"), typed("선택지가 모두 틀렸습니다. 이렇게 해 주세요.")));
  const text = context(out);
  assert.match(text, /\[1\] 가장 최근\n질문: 거절한 질문\n선택지: .*\n답: 사용자가 질문 창을 거절했습니다\.\n뒤이은 사용자 말:\n\(1\) 선택지가 모두 틀렸습니다\. 이렇게 해 주세요\./);
  assert.deepEqual(followUps(text, "앞 질문"), []);
  assert.doesNotMatch(text, /doesn't want/);
  assert.equal(out.systemMessage, "압축 뒤 최근 질문과 답 2건을 다시 보였습니다.");
});

test("시스템이 넣은 글은 뒤이은 사용자 말에 넣지 않고, 붙여 넣은 글은 넣는다", () => {
  const q = ask("질문");
  const text = context(compact(transcript(
    q.line, answer(q, "답"),
    interrupted(),
    interrupted("[Request interrupted by user for tool use]"),
    typed("스킬 본문", { isMeta: true }),
    typed("Another Claude session sent a message:\n<agent-message from=\"a1\">담당 보고</agent-message>", { isMeta: true, origin: { kind: "peer" } }),
    typed("Another Claude session sent a message:\n<teammate-message teammate_id=\"p1\">유휴 알림</teammate-message>", { origin: undefined, promptSource: undefined }),
    typed("This session is being continued from a previous conversation that ran out of context.", { isCompactSummary: true, isVisibleInTranscriptOnly: true }),
    typed("<command-message>handoff</command-message>\n<command-name>/handoff</command-name>"),
    typed("<task-notification>\n<task-id>b1</task-id>\n</task-notification>", { origin: { kind: "task-notification" } }),
    typed("<system-reminder>\n세션 안내\n</system-reminder>"),
    typed("담당이 쓴 말", { isSidechain: true }),
    typed("   "),
    queued("<agent-message from=\"a2\">다른 세션</agent-message>", "prompt", { kind: "peer" }),
    queued("<task-notification>\n<task-id>a3</task-id>\n</task-notification>", "task-notification", { kind: "task-notification" }),
    typed("\n\n<pasted_content id=\"b001\">\n붙여 넣은 답\n</pasted_content>"),
  )));
  assert.deepEqual(followUps(text, "질문"), ['<pasted_content id="b001">\n붙여 넣은 답\n</pasted_content>']);
});

test("다음 질문의 결과 뒤에 쓴 말은 앞 질문에 붙지 않고, 막힌 호출은 경계가 되지 않는다", () => {
  const first = ask("첫 질문");
  const stopped = ask("막힌 질문");
  const second = ask("둘째 질문");
  const text = context(compact(transcript(
    first.line, answer(first, "첫 답"), typed("첫 답 보충"),
    stopped.line, blocked(stopped), queued("막힌 뒤 보낸 말"),
    second.line, answer(second, "둘째 답"), typed("둘째 답 보충"),
  )));
  assert.deepEqual(followUps(text, "첫 질문"), ["첫 답 보충", "막힌 뒤 보낸 말"]);
  assert.deepEqual(followUps(text, "둘째 질문"), ["둘째 답 보충"]);
});

test("뒤이은 사용자 말은 결과 바로 뒤의 3개까지, 하나에 2,000자까지 보인다", () => {
  const q = ask("질문");
  const text = context(compact(transcript(q.line, answer(q, "답"), typed("가".repeat(2001)), typed("나".repeat(2000)), typed("셋째"), typed("넷째"))));
  assert.deepEqual(followUps(text, "질문"), [`${"가".repeat(2000)}…(잘림)`, "나".repeat(2000), "셋째"]);
});

test("결과가 오기 전이나 질문이 없는 세션의 사용자 말은 어느 짝에도 붙지 않는다", () => {
  const q = ask("질문");
  const text = context(compact(transcript(typed("첫 요청"), q.line, answer(q, "답"))));
  assert.doesNotMatch(text, /첫 요청|뒤이은 사용자 말/);
  assert.equal(compact(transcript(typed("질문 없는 세션"), queued("일하는 도중"))), null);
});

const command = (name = "pstack:poteto-mode", args = "훅을 고칩니다") => typed(`<command-message>${name}</command-message>\n<command-name>/${name}</command-name>\n<command-args>${args}</command-args>`);
const PROMPT = "아래 프롬프트로 진행해 주세요.\n\n/pstack:poteto-mode 훅을 고칩니다.\n이어받기: 작업목록";
const fromSession = (text) => typed(`Another Claude session sent a message:\n<cross-session-message from="uds:/tmp/a.sock" from-name="도서관">\n${text}\n</cross-session-message>`, { isMeta: true, origin: { kind: "peer" }, promptSource: "system" });
const tool = (name, input, extra = {}) => ({ type: "assistant", isSidechain: false, message: { role: "assistant", content: [{ type: "tool_use", id: `toolu_${++seq}`, name, input }] }, ...extra });
const read = (rel, extra) => tool("Read", { file_path: `/옛/pstack/0.1/skills/poteto-mode/${rel}` }, extra);
const bash = (cmd) => tool("Bash", { command: cmd });
const BODY = `${PSTACK}/skills/poteto-mode/SKILL.md`;
const playbook = (name) => `${PSTACK}/skills/poteto-mode/playbooks/${name}.md`;
const pathsIn = (text) => text.match(/\/\S*poteto-mode\S*/g) ?? [];

test("명령으로 시작한 세션에는 연 절차 파일만 질문과 답보다 앞에 알린다", () => {
  const q = ask("질문");
  const lines = [q.line, answer(q, "답")];
  const plain = context(compact(transcript(...lines)));
  const out = compact(transcript(command(), read("playbooks/feature.md"), ...lines));
  const text = context(out);
  assert.deepEqual(pathsIn(text), [playbook("feature")]);
  assert.match(text, /^이 세션은 poteto-mode 로 일해 왔습니다\..*일이 끝났으면 열지 않습니다\.\n/);
  assert.match(text, /본문\(SKILL\.md\)은 Claude Code 가 다시 실어 줍니다/);
  assert.ok(text.endsWith(`\n\n${plain}`), "질문과 답은 그대로 뒤에 온다");
  assert.equal(out.systemMessage, "압축 뒤 최근 질문과 답 1건을 다시 보였습니다. poteto-mode 에서 다시 열 파일을 알렸습니다.");
});

test("프롬프트를 받은 세션에는 질문과 답이 없어도 본문과 절차 파일을 알린다", () => {
  const starts = {
    "다른 세션이 보낸 글": fromSession(PROMPT),
    "일하는 도중 온 다른 세션의 글": queued(`<cross-session-message from="uds:/tmp/a.sock">\n${PROMPT}\n</cross-session-message>`, "prompt", { kind: "peer" }),
    "사용자가 붙여 넣은 글": typed('\n\n<pasted_content id="b002">\n/pstack:poteto-mode 훅을 고칩니다\n</pasted_content>'),
  };
  for (const [name, start] of Object.entries(starts)) {
    const out = compact(transcript(start, read("playbooks/bug-fix.md")));
    assert.deepEqual(pathsIn(context(out)), [BODY, playbook("bug-fix")], name);
    assert.equal(out.systemMessage, "poteto-mode 에서 다시 열 파일을 알렸습니다.", name);
  }
});

test("프롬프트를 받고 본문만 연 세션에는 본문과 절차 파일을 고를 폴더를 알린다", () => {
  for (const open of [read("SKILL.md"), bash('P=$(python3 -c "import json; print(1)" | head -1); echo "$P"; cat "$P/skills/poteto-mode/SKILL.md"'), bash("P=/옛/skills/poteto-mode; cat ${P}/SKILL.md; ls $P/playbooks")]) {
    const text = context(compact(transcript(fromSession(PROMPT), open)));
    assert.deepEqual(pathsIn(text), [BODY, `${PSTACK}/skills/poteto-mode/playbooks`]);
    assert.match(text, /연 절차 파일이 기록에 없거나/);
  }
});

test("명령만 받은 세션과 프롬프트 없이 본문과 절차 파일을 모두 연 세션에도 알린다", () => {
  const paths = (...lines) => pathsIn(context(compact(transcript(...lines))));
  assert.deepEqual(paths(command()), [`${PSTACK}/skills/poteto-mode/playbooks`]);
  assert.deepEqual(paths(typed("이 일을 해 주세요"), read("SKILL.md"), read("playbooks/feature.md")), [BODY, playbook("feature")]);
});

test("프롬프트를 받기만 했거나 본문이나 절차 파일 하나만 열어 본 세션에는 아무것도 내지 않는다", () => {
  const sessions = {
    "실행하지 않은 다른 세션의 프롬프트": [fromSession(PROMPT), bash("ls")],
    "검토만 부탁한 프롬프트": [typed("아래 프롬프트의 맞춤법만 봐 주세요. 실행하지는 마세요.\n\n/pstack:poteto-mode 훅을 고칩니다.")],
    "붙여 넣고 물은 핸드오프 문서": [typed('남은 항목이 몇 개인가요?\n<pasted_content id="b002">\n/pstack:poteto-mode 훅을 고칩니다\n</pasted_content>')],
    "설명하려고 연 본문": [typed("poteto-mode 문서를 설명해 주세요"), read("SKILL.md")],
    "설명 줄만 본 본문": [typed("poteto-mode 의 설명 줄이 무엇인가요?"), bash("head -5 /옛/skills/poteto-mode/SKILL.md")],
    "규칙과 대조하려고 본 절차 파일": [typed("규칙이 절차와 맞는지 봐 주세요"), bash("sed -n 55,72p /옛/skills/poteto-mode/playbooks/multi-phase-plan.md; cat rules/pstack-verification.md")],
  };
  for (const [name, lines] of Object.entries(sessions)) assert.equal(compact(transcript(...lines)), null, name);
});

test("프롬프트가 아닌 글은 본문을 연 세션에서도 프롬프트로 보지 않는다", () => {
  const call = tool("Bash", { command: "ls" });
  const others = {
    "압축 요약": typed(`This session is being continued.\n${PROMPT}`, { isCompactSummary: true }),
    "도구 결과": answer({ id: call.message.content[0].id }, PROMPT),
    "규칙 파일": { type: "attachment", isSidechain: false, attachment: { type: "instructions", files: [{ path: "/규칙.md", content: PROMPT }] } },
    "문장 안에서 한 말": typed("책 목록을 만들 때 `/pstack:poteto-mode`를 쓰면 되나요?"),
    "담당의 보고": typed(`Another Claude session sent a message:\n<agent-message from="a1">\n${PROMPT}\n</agent-message>`, { isMeta: true, origin: { kind: "peer" } }),
    "스킬 본문": typed(PROMPT, { isMeta: true }),
    "다른 명령": command("handoff", "다음 프롬프트를 써 주세요.\n/pstack:poteto-mode 다음 일"),
  };
  for (const [name, line] of Object.entries(others)) assert.equal(compact(transcript(call, line, read("SKILL.md"))), null, name);
});

test("연 것이 아닌 흔적은 프롬프트를 받은 세션에서도 연 것으로 보지 않는다", () => {
  const others = {
    "담당이 연 본문": read("SKILL.md", { isSidechain: true }),
    "찾아보기만 한 명령": bash("P=/옛/skills/poteto-mode; ls $P/SKILL.md; wc -c $P/SKILL.md | head -3; grep -n ask $P/SKILL.md"),
    "담당 지시문을 적은 명령": bash("cat > 지시문.md <<'EOF'\n본문은 /옛/skills/poteto-mode/SKILL.md 다\nEOF"),
    "담당에게 준 지시": tool("Agent", { prompt: "/옛/skills/poteto-mode/SKILL.md 와 /옛/skills/poteto-mode/playbooks/feature.md 를 읽는다" }),
  };
  for (const [name, line] of Object.entries(others)) assert.equal(compact(transcript(fromSession(PROMPT), line)), null, name);
});

test("압축이 아닌 세션 시작에는 poteto-mode 안내도 내지 않는다", () => {
  const file = transcript(command(), read("playbooks/feature.md"));
  for (const source of ["startup", "resume", "clear"]) assert.equal(run({ hook_event_name: "SessionStart", source, transcript_path: file }), null, source);
});

// 압축한 뒤 Claude Code 가 명령으로 부른 스킬의 본문을 다시 싣는 줄
const reloaded = (...names) => ({ type: "attachment", isSidechain: false, attachment: { type: "invoked_skills", skills: names.map((name) => ({ name, path: `plugin:${name}`, content: "Base directory for this skill: /옛/skills/poteto-mode" })) } });

test("명령 줄 없이 본문이 다시 실린 기록(압축된 뒤에 갈라 만든 세션)에도 알린다", () => {
  const text = context(compact(transcript(reloaded("다른:스킬", "pstack:poteto-mode"))));
  assert.deepEqual(pathsIn(text), [`${PSTACK}/skills/poteto-mode/playbooks`]);
  assert.match(text, /본문\(SKILL\.md\)은 Claude Code 가 다시 실어 줍니다/);
  assert.deepEqual(pathsIn(context(compact(transcript(reloaded("pstack:poteto-mode"), read("playbooks/feature.md"))))), [playbook("feature")]);
  assert.equal(compact(transcript(reloaded("다른:스킬"))), null);
  assert.equal(compact(transcript({ ...reloaded("pstack:poteto-mode"), isSidechain: true })), null);
});

test("본문이 다시 실린 것은 새 명령이 아니므로 그 앞에 연 절차 파일을 앞선 일의 것이라고 하지 않는다", () => {
  const text = context(compact(transcript(command(), read("playbooks/feature.md"), reloaded("pstack:poteto-mode"))));
  assert.deepEqual(pathsIn(text), [playbook("feature")]);
  assert.doesNotMatch(text, CARRIED);
});

test("담당이 압축될 때는 메인의 poteto-mode 안내를 내지 않고, 질문과 답은 그대로 낸다", () => {
  const q = ask("질문");
  const input = (file) => ({ hook_event_name: "SessionStart", source: "compact", transcript_path: file, agent_id: "a1b2", agent_type: "general-purpose" });
  assert.equal(run(input(transcript(command(), read("playbooks/feature.md")))), null);
  const lines = [q.line, answer(q, "답")];
  assert.deepEqual(run(input(transcript(command(), read("playbooks/feature.md"), ...lines))), compact(transcript(...lines)));
});

const CARRIED = /앞선 일에서 연 것이니, 지금 일과 맞지 않으면 본문의 Playbooks 목록에서/;

test("새 명령이나 새 프롬프트 뒤에 절차 파일을 열었으면 그것만 알리고, 명령으로 부른 적이 있으면 본문은 알리지 않는다", () => {
  const cases = [
    [[command(), read("playbooks/feature.md"), command(), read("playbooks/bug-fix.md")], ["bug-fix"]],
    [[command(), read("playbooks/feature.md"), fromSession(PROMPT), read("SKILL.md"), read("playbooks/bug-fix.md")], ["bug-fix"]],
    [[command(), read("playbooks/feature.md"), command(), read("playbooks/bug-fix.md"), read("playbooks/opening-a-pr.md")], ["opening-a-pr", "bug-fix"]],
    [[command(), read("playbooks/eval.md"), read("playbooks/feature.md"), command(), read("playbooks/feature.md")], ["feature"]],
  ];
  for (const [lines, names] of cases) {
    const text = context(compact(transcript(...lines)));
    assert.deepEqual(pathsIn(text), names.map(playbook));
    assert.doesNotMatch(text, CARRIED);
  }
});

test("새 명령이나 새 프롬프트 뒤에 연 절차 파일이 아직 없으면 앞서 연 것을 앞선 일의 것이라고 덧붙여 알린다", () => {
  const cases = [
    [[command(), read("playbooks/eval.md"), read("playbooks/feature.md"), command()], [playbook("feature"), playbook("eval")]],
    [[fromSession(PROMPT), read("playbooks/feature.md"), fromSession(PROMPT), read("SKILL.md")], [BODY, playbook("feature")]],
    [[command(), read("playbooks/eval.md"), command(), read("playbooks/feature.md"), command(), command()], [playbook("feature")]],
  ];
  for (const [lines, paths] of cases) {
    const text = context(compact(transcript(...lines)));
    assert.deepEqual(pathsIn(text), paths);
    assert.match(text, CARRIED);
    assert.doesNotMatch(text, /기록에 없거나/);
  }
});

test("절차 파일은 나중에 연 것부터 셋까지 알린다", () => {
  const text = context(compact(transcript(command(), ...["eval", "feature", "bug-fix", "opening-a-pr", "feature"].map((name) => read(`playbooks/${name}.md`)))));
  assert.deepEqual(pathsIn(text), ["feature", "opening-a-pr", "bug-fix"].map(playbook));
});

test("셸 변수와 for 목록으로 연 절차 파일도 알린다", () => {
  const cases = {
    'P="/옛/skills/poteto-mode/playbooks"\ncat $P/bug-fix.md && head -c 1500 "$P/opening-a-pr.md"': ["opening-a-pr", "bug-fix"],
    "P=/옛/skills; for f in unslop/SKILL.md poteto-mode/playbooks/feature.md; do echo $f; sed -n '1,30p' $P/$f; done": ["feature"],
    "for f in /옛/skills/poteto-mode/playbooks/eval.md; do cat $f; done": ["eval"],
  };
  for (const [cmd, names] of Object.entries(cases)) assert.deepEqual(pathsIn(context(compact(transcript(command(), bash(cmd))))), names.map(playbook), cmd);
});

test("지금 깔린 pstack 에 없는 절차 파일은 알리지 않는다", () => {
  const paths = (...names) => pathsIn(context(compact(transcript(command(), ...names.map((name) => read(`playbooks/${name}.md`))))));
  assert.deepEqual(paths("feature", "orchestrate"), [playbook("feature")]);
  assert.deepEqual(paths("eval", "feature", "bug-fix", "orchestrate"), ["bug-fix", "feature", "eval"].map(playbook));
  assert.deepEqual(paths("orchestrate"), [`${PSTACK}/skills/poteto-mode/playbooks`]);
  const gone = context(compact(transcript(command(), read("playbooks/orchestrate.md"), command())));
  assert.deepEqual(pathsIn(gone), [`${PSTACK}/skills/poteto-mode/playbooks`]);
  assert.doesNotMatch(gone, CARRIED);
});

test("설치 기록을 읽지 못하거나 설치 폴더가 없으면 설치 폴더의 상대 경로로 알린다", () => {
  const file = transcript(fromSession(PROMPT), read("playbooks/feature.md"));
  for (const dir of [config(), config("{깨진"), config('{"plugins":{}}'), config('{"plugins":{"pstack@cursor-plugins":[]}}'), pstackAt(path.join(TMP, "없는-폴더"))]) {
    const text = context(compact(file, dir));
    assert.match(text, /본문: pstack 설치 폴더의 skills\/poteto-mode\/SKILL\.md\n/);
    assert.match(text, /절차 파일: pstack 설치 폴더의 skills\/poteto-mode\/playbooks\/feature\.md$/);
  }
});

test("poteto-mode 흔적을 읽다 오류가 나도 질문과 답은 그대로 나온다", () => {
  const q = ask("질문");
  const lines = [q.line, answer(q, "답")];
  const broken = tool("Bash", { command: { toString: 1, valueOf: 1 }, description: "poteto-mode" });
  assert.deepEqual(compact(transcript(command(), broken, ...lines)), compact(transcript(...lines)));
});

test("두 글을 합쳐도 10,000자를 넘지 않는다", () => {
  const calls = ["ㄱ", "ㄴ", "ㄷ"].map((c) => ask(c.repeat(400), [c.repeat(400)]));
  const file = transcript(fromSession(PROMPT), ...["eval", "bug-fix", "feature"].map((name) => read(`playbooks/${name}.md`)), ...calls.flatMap((c, i) => [c.line, answer(c, `${i}`.repeat(2000))]));
  const text = context(compact(file, pstackAt(pstackFolder(path.join(TMP, ...["a", "b", "c"].map((c) => c.repeat(200)))))));
  assert.ok([...text].length <= 10000, String([...text].length));
  assert.ok(text.includes(`답: ${"2".repeat(2000)}\n`), "가장 최근 답");
});
