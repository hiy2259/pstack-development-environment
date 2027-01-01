// 시험: node --test tests/hooks/ask-guard.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { QUESTION_MAX, DESCRIPTION_MAX } from "../../payload/claude/hooks/ask-guard.mjs";

const DIR = path.dirname(fileURLToPath(import.meta.url));
const HOOK = path.join(DIR, "../../payload/claude/hooks/ask-guard.mjs");
const FIX = path.join(DIR, "fixtures", "ask-guard");
const fixture = (name) => JSON.parse(fs.readFileSync(path.join(FIX, name), "utf8"));

function run(toolInput, { toolName = "AskUserQuestion", env = {}, raw } = {}) {
  const input = raw ?? JSON.stringify({ tool_name: toolName, tool_input: toolInput, tool_use_id: "toolu_x", transcript_path: "/없는/경로.jsonl" });
  // settings.json 등록의 timeout 10초와 같게 끊는다. 64KB 넘는 출력에서 훅이 드물게 끝나지 않아 시험이 2시간 넘게 멈춘 일이 있었다(2026-12-02).
  const r = spawnSync("node", [HOOK], { input, encoding: "utf8", env: { ...process.env, ...env }, timeout: 10000 });
  assert.equal(r.status, 0, r.error ? String(r.error) : r.stderr);
  if (!r.stdout.trim()) return { decision: "allow", reason: "" };
  const out = JSON.parse(r.stdout).hookSpecificOutput;
  return { decision: out.permissionDecision, reason: out.permissionDecisionReason };
}
const items = (reason) => reason.split("\n").filter((l) => l.startsWith("- "));

const Q = "회원이 책을 늦게 돌려준 날에도 새 책을 바로 빌려 갈 수 있게 도서관의 대출 규칙을 바꿀까요?";
const opt = (label, extra = {}) => ({ label, description: `${label}을 고릅니다.`, ...extra });
// 기호가 주제가 아닌 시험이 쓰는, 가나다 차례를 지킨 label
const L = ["가. 왼쪽", "나. 오른쪽", "다. 위쪽", "라. 아래쪽"];
const FREE = opt("직접 입력", { description: "선택지 밖의 답을 직접 씁니다." });
const one = (question, options, extra = {}) => ({ questions: [{ question, header: "방식", multiSelect: false, options, ...extra }] });
const GOOD = one(Q, [opt("가. 늦은 날에도 빌려 줌 (추천)"), opt("나. 지금 규칙을 지킴")]);
const NO_FIELD = (label) => `「${label}」 선택지는 고를 수만 있고 적을 칸이 없다. 선택지 밖의 답은 도구가 맨 끝에 붙이는 「기타」 칸에서 사용자가 질문 창 안에 바로 적으므로 이 선택지를 뺀다(interview.md 「규칙」 절).`;
const PV_NO_FREE = "마지막 선택지가 「직접 입력」이 아니다. preview 를 단 단일 선택 질문에는 도구가 「기타」 칸을 붙이지 않으므로, 고를 선택지 2~3개 뒤 맨 끝에 「직접 입력」 선택지를 둔다(interview.md 「규칙」 절). 사용자가 그것을 고르면 무엇을 적을지 대화 글로 묻는다.";
const PV_WRITE_IN = (label) => `「${label}」 선택지를 뺀다. preview 를 단 단일 선택 질문에서 선택지 밖의 답은 맨 끝의 「직접 입력」 선택지 하나로만 받는다.`;
const PV_MANY = (n) => `고를 선택지가 ${n}개다. preview 를 단 단일 선택 질문은 맨 끝 「직접 입력」까지 도구가 받는 4개 안에 들어야 하므로 고를 선택지를 2~3개로 줄인다.`;
const SYM = (label, id, fix) => `선택지 「${label}」의 label 이 「${id}. 」로 시작하지 않는다. 「${fix}」 모양으로 고쳐 쓴다. 선택지 label 은 나온 차례대로 「가. 」, 「나. 」, 「다. 」, 「라. 」로 시작한다(interview.md 「인터뷰 전 사전설명 규칙」 절).`;
const ONE = (most) => `고를 선택지가 1개다. 2~${most}개를 둔다.`;
const seq = (ids) => ids.map((x) => `「${x}.」`).join(", ");
const REORDER = (now, to) => `선택지 차례가 기호 차례와 다르다(지금 ${seq(now)}). label 의 기호와 이름은 사전 설명과 같게 그대로 두고 선택지를 ${seq(to)} 차례로 옮긴다. 추천한 선택지도 맨 앞으로 옮기지 않는다(interview.md 「인터뷰 전 사전설명 규칙」 절).`;
// 이유 글이 빼라고 한 선택지의 label 을 이유 글에서 읽어 그대로 뺀다.
const dropNamed = (input, reason) => {
  const named = items(reason).flatMap((l) => [...l.matchAll(/「([^」]+)」 선택지(?:는 고를 수만 있고|를 뺀다)/g)].map((m) => m[1]));
  const q = input.questions[0];
  return { ...input, questions: [{ ...q, options: q.options.filter((o) => !named.includes(o.label)) }] };
};
// 이유 글이 보인 고쳐 쓸 label 을 이유 글에서 읽어 그대로 바꾼다.
const relabel = (input, reason) => {
  const to = new Map(items(reason).flatMap((l) => [...l.matchAll(/선택지 「([^」]+)」의 label 이 「.\. 」로 시작하지 않는다\. 「([^」]+)」 모양으로 고쳐 쓴다/g)].map((m) => [m[1], m[2]])));
  const q = input.questions[0];
  return { ...input, questions: [{ ...q, options: q.options.map((o) => ({ ...o, label: to.get(o.label) ?? o.label })) }] };
};
// 이유 글이 보인 기호 차례를 읽어, 기호로 시작하는 선택지만 label 을 그대로 둔 채 그 차례로 옮긴다.
const reorder = (input, reason) => {
  const to = items(reason).map((l) => l.match(/선택지를 ((?:「[가-힣]\.」(?:, )?)+) 차례로 옮긴다/)?.[1]).find(Boolean)?.match(/[가-힣]/g) ?? [];
  const head = (o) => o.label.match(/^([가-힣])\. /)?.[1];
  const q = input.questions[0];
  const moved = q.options.filter((o) => to.includes(head(o))).sort((a, b) => to.indexOf(head(a)) - to.indexOf(head(b)));
  return { ...input, questions: [{ ...q, options: q.options.map((o) => (to.includes(head(o)) ? moved.shift() : o)) }] };
};
const NEXT_TAIL = "고친 뒤 AskUserQuestion 을 다시 부른다. 위 「고칠 것」이 대화 글로 묻게 하면 대화 글로 묻는다. 훅을 끄거나 피해 가지 않는다.";
// 대화 글에 쓴 사전 설명을 질문 칸에 한 번 더 쓴 질문
const REPEATED = [
  `질문: ${Q}`,
  "질문 의도: 늦게 돌려준 날마다 대출을 막으면 빈손으로 돌아가는 회원이 다시 생기므로 정하려고 묻습니다.",
  "",
  "늦은 날에도 빌려 줌 (추천)",
  "(추천): 처음 목표가 어느 회원이든 책을 자주 빌려 가게 하는 것입니다.",
  "선택지 근거: 도서관에 남는 책이 어느 요일에나 있기 때문입니다.",
  "장점: 대출 규칙이 하나로 맞춰집니다.",
  "리스크: 늦게 돌려주는 회원이 늘 수 있습니다.",
  "",
  "지금 규칙을 지킴",
  "선택지 근거: 회원마다 사정이 다릅니다.",
  "장점: 지금 안내문을 그대로 씁니다.",
  "리스크: 빈손으로 돌아가는 회원이 다시 생깁니다.",
].join("\n");

// ---------- 질문 창 전체(지어낸 질문) ----------

test("deny: 한 번에 두 질문을 묶은 질문", () => {
  const r = run(fixture("violation.json"));
  assert.equal(r.decision, "deny");
  assert.match(r.reason, /질문이 2개다/);
});

test("deny: 사전 설명을 preview 에 쓴 옛 양식의 질문은 막힘", () => {
  const r = run(fixture("dialog-compliant.json"));
  assert.equal(r.decision, "deny");
  assert.match(r.reason, /preview 에 .*이 있다/);
});

test("allow: 「가.~라.」 고를 선택지 넷만 둔 질문은 도구 상한 4칸 안이고 기호 차례도 맞아 통과", () => {
  const r = run(fixture("symbol-labels-no-free.json"));
  assert.equal(r.decision, "allow", r.reason);
});

test("deny: label 에 기호가 없는 질문은 그것만 막히고, 이유 글이 보인 label 로 고치면 통과(preview 의 질문 창 그림 자리표시 줄과 맨 끝 「직접 입력」은 그대로 받음)", () => {
  const input = fixture("mockup-preview.json");
  const r = run(input);
  assert.equal(r.decision, "deny");
  assert.deepEqual(items(r.reason), [
    `- ${SYM("질문 창 안에 쓰기 (추천)", "가", "가. 질문 창 안에 쓰기 (추천)")}`,
    `- ${SYM("대화에만, 개수만 검사", "나", "나. 대화에만, 개수만 검사")}`,
  ]);
  const again = run(relabel(input, r.reason));
  assert.equal(again.decision, "allow", again.reason);
});

test("deny: 사전 설명을 질문 칸에 되풀이한 질문", () => {
  const r = run(one(REPEATED, GOOD.questions[0].options));
  assert.equal(r.decision, "deny");
  assert.match(r.reason, /질문 칸에 「질문 의도:」, 「\(추천\):」, 「선택지 근거:」, 「장점:」, 「리스크:」 이 있다/);
  assert.match(r.reason, /질문 앞 대화 글에만 쓰고 질문 칸에는 질문만 쓴다/);
});

// ---------- 질문 칸 ----------

test("allow: 질문 칸에 질문만 쓰고 기호를 단 짧은 고를 선택지 둘만 둔 질문(「기타」 칸은 도구가 붙임)", () => {
  assert.equal(run(GOOD).decision, "allow");
});

test("allow: 질문 칸의 「질문:」 머리 하나는 받음", () => {
  assert.equal(run(one(`질문: ${Q}`, GOOD.questions[0].options)).decision, "allow");
});

for (const [name, tag] of [
  ["질문 의도", "질문 의도: 정하려고 묻습니다."],
  ["(추천)", "(추천): 가가 낫습니다."],
  ["추천 이유", "추천 이유: 가가 낫습니다."],
  ["권장", "권장: 가"],
  ["선택지 근거", "선택지 근거: 근거입니다."],
  ["장점", "**장점:** 빠릅니다."],
  ["단점", "- 단점： 느립니다."],
  ["리스크", "가는 빠릅니다. 리스크: 큽니다."],
]) {
  test(`deny: 질문 칸에 사전 설명 꼬리표 ${name}`, () => {
    const r = run(one(`${Q}\n${tag}`, GOOD.questions[0].options));
    assert.equal(r.decision, "deny");
    assert.equal(items(r.reason).length, 1);
    assert.match(r.reason, new RegExp(`「${name.replace(/[()]/g, "\\$&")}:」`));
  });
}

test("deny: 꼬리표 없이 줄글로 설명을 되풀이해 질문 칸이 길어짐", () => {
  const prose = `${Q} 이 질문은 늦게 돌려준 날마다 대출을 막으면 빈손으로 돌아가는 회원이 다시 생기므로 묻습니다. `.repeat(4);
  const r = run(one(prose, GOOD.questions[0].options));
  assert.equal(r.decision, "deny");
  assert.match(r.reason, new RegExp(`질문 칸이 ${prose.length}자다`));
});

test(`allow: 질문 칸이 딱 ${QUESTION_MAX}자`, () => {
  assert.equal(run(one("가".repeat(QUESTION_MAX - 1) + "?", GOOD.questions[0].options)).decision, "allow");
});

test("deny: 질문 칸 하나에 질문 줄 둘(질문 2:, 추가 질문:, 질문: 두 번)", () => {
  for (const second of ["질문 2: 그리고 이름은?", "추가 질문: 그리고 이름은?", "질문: 그리고 이름은?"]) {
    const r = run(one(`질문: ${Q}\n${second}`, GOOD.questions[0].options));
    assert.equal(r.decision, "deny", second);
    assert.match(r.reason, /질문 칸에 질문 줄이 2개다\. 질문 칸에는 질문 하나만 쓴다\./);
  }
});

test("deny: 첫 질문은 꼬리표 없이 쓰고 둘째 질문만 「질문 2:」나 「추가 질문:」으로 씀", () => {
  for (const [second, head] of [["질문 2: 그리고 이름은?", "질문 2:"], ["**추가 질문:** 그리고 이름은?", "추가 질문:"], ["질문 10: 그리고 이름은?", "질문 10:"]]) {
    const r = run(one(`${Q}\n${second}`, GOOD.questions[0].options));
    assert.equal(r.decision, "deny", second);
    assert.ok(r.reason.includes(`질문 칸의 다른 글 뒤에 둘째 이상을 가리키는 질문 줄(「${head}」)이 있다. 질문 칸에는 질문 하나만 쓴다.`), r.reason);
  }
});

test("deny: 번호를 다르게 단 질문 줄 둘(첫째·둘째 질문, Q1·Q2, Q: 두 번, 첫 번째·두번째 질문)", () => {
  for (const [first, second] of [["첫째 질문:", "둘째 질문:"], ["Q1:", "Q2:"], ["Q:", "q:"], ["첫 번째 질문:", "**두번째 질문:**"]]) {
    const r = run(one(`${first} ${Q}\n${second} 그리고 이름은?`, GOOD.questions[0].options));
    assert.equal(r.decision, "deny", second);
    assert.match(r.reason, /질문 칸에 질문 줄이 2개다\./, second);
  }
});

test("deny: 둘째 이상을 가리키는 질문 줄은 다른 글 뒤에 하나만 있어도 막음", () => {
  for (const second of ["둘째 질문:", "셋째질문:", "두 번째 질문:", "두번째 질문:", "2번째 질문:", "2 번째 질문:", "Q2:", "Q 2:", "q2:", "추가질문:"]) {
    const r = run(one(`${Q}\n${second} 그리고 이름은?`, GOOD.questions[0].options));
    assert.equal(r.decision, "deny", second);
    assert.equal(items(r.reason).length, 1, second);
    assert.match(r.reason, /질문 칸의 다른 글 뒤에 둘째 이상을 가리키는 질문 줄/, second);
  }
});

test("allow: 한 번에 하나씩 물으며 질문 칸 첫 내용 줄에 둘째 이상을 가리키는 번호 머리를 단 질문", () => {
  for (const head of ["질문 2:", "Q2:", "두 번째 질문:", "둘째 질문:", "Q01:", "추가 질문:", "**Q3:**", "질문 10:", "\n  질문 2:"]) {
    const r = run(one(`${head} ${Q}`, GOOD.questions[0].options));
    assert.equal(r.decision, "allow", `${head} ${r.reason}`);
  }
});

test("deny: 첫 내용 줄의 번호 머리 뒤에 질문 줄이 또 있으면 질문 줄 개수로 막음", () => {
  for (const [first, second] of [["Q2:", "Q3:"], ["질문 2:", "질문:"], ["둘째 질문:", "셋째 질문:"]]) {
    const r = run(one(`${first} ${Q}\n${second} 그리고 이름은?`, GOOD.questions[0].options));
    assert.equal(r.decision, "deny", first);
    assert.equal(items(r.reason).length, 1, r.reason);
    assert.match(r.reason, /질문 칸에 질문 줄이 2개다\. 질문 칸에는 질문 하나만 쓴다\./, first);
  }
});

test("allow: 첫째를 가리키는 질문 줄 하나는 받음", () => {
  for (const head of ["첫째 질문:", "첫 번째 질문:", "1번째 질문:", "Q1:", "Q:", "질문 1:"]) {
    const r = run(one(`${head} ${Q}`, GOOD.questions[0].options));
    assert.equal(r.decision, "allow", `${head} ${r.reason}`);
  }
});

test("deny: header 에 사전 설명 꼬리표", () => {
  const r = run(one(Q, GOOD.questions[0].options, { header: "장점: 빠름" }));
  assert.equal(r.decision, "deny");
  assert.equal(items(r.reason).length, 1);
  assert.match(r.reason, /header 에 「장점:」 이 있다\. 사전 설명은 질문 앞 대화 글에만 쓰고, header 에는/);
});

test("deny: 꼬리표를 다 갖춰도 질문이 2개면 막음", () => {
  const q = GOOD.questions[0];
  const r = run({ questions: [q, { ...q, header: "둘째" }] });
  assert.equal(r.decision, "deny");
  assert.match(r.reason, /질문이 2개다/);
});

test("allow: 여러 개를 고르는 질문도 같은 검사", () => {
  assert.equal(run(one(Q, GOOD.questions[0].options, { multiSelect: true })).decision, "allow");
});

// ---------- 선택지 칸 ----------

test("deny: label 에 사전 설명 꼬리표", () => {
  const label = "가. 빌려 줌 (추천) 장점: 규칙 통일, 리스크: 늦은 반납 늘어남";
  const r = run(one(Q, [opt(label, { description: "빌려 줍니다." }), opt("나. 지킴")]));
  assert.equal(r.decision, "deny");
  assert.equal(items(r.reason).length, 1);
  assert.ok(r.reason.includes(`선택지 「${label}」의 label 에 「장점:」, 「리스크:」 이 있다. 사전 설명은 질문 앞 대화 글에만 쓰고, label 에는 고를 대상의 이름만 쓴다.`), r.reason);
});

test("deny: description 한 줄에 이어 쓴 사전 설명", () => {
  const r = run(one(Q, [opt(L[0], { description: "빠릅니다. 장점: 바로 씁니다. 리스크: 큽니다." }), opt(L[1])]));
  assert.equal(r.decision, "deny");
  assert.ok(r.reason.includes(`선택지 「${L[0]}」의 description 에 「장점:」, 「리스크:」 이 있다`), r.reason);
});

test("deny: description 이 여러 줄", () => {
  const r = run(one(Q, [opt(L[0], { description: "빠릅니다.\n그래서 고릅니다." }), opt(L[1])]));
  assert.equal(r.decision, "deny");
  assert.match(r.reason, /description 이 여러 줄이다/);
});

for (const [name, br] of [["\\r", "\r"], ["U+2028", " "], ["U+2029", " "]]) {
  test(`deny: description 의 줄바꿈을 ${name} 로 씀`, () => {
    const r = run(one(Q, [opt(L[0], { description: `빠릅니다.${br}그래서 고릅니다.` }), opt(L[1])]));
    assert.equal(r.decision, "deny");
    assert.match(r.reason, /description 이 여러 줄이다/);
  });
}

test(`deny: description 이 ${DESCRIPTION_MAX}자를 넘음`, () => {
  const r = run(one(Q, [opt(L[0], { description: "가".repeat(DESCRIPTION_MAX + 1) }), opt(L[1])]));
  assert.equal(r.decision, "deny");
  assert.match(r.reason, new RegExp(`description 이 ${DESCRIPTION_MAX + 1}자다`));
});

test("deny: preview 에 사전 설명 꼬리표(내용을 다음 줄에 둔 것 포함)", () => {
  const r = run(one(Q, [opt(L[0], { preview: "선택지 근거:\n  근거입니다.\n장점:\n  빠릅니다." }), opt(L[1])]));
  assert.equal(r.decision, "deny");
  assert.match(r.reason, /preview 에 「선택지 근거:」, 「장점:」 이 있다/);
});

test("allow: preview 에 화면 구조 그림과 데이터 형식(「질문:」 줄)을 둠", () => {
  const preview = "┌ 질문 창 ─────────┐\n│ 질문: 이름은?    │\n│ ○ 가  ○ 나       │\n└──────────────────┘\n{ \"질문\": \"이름은?\" }";
  const r = run(one(Q, [opt(L[0], { preview }), opt(L[1], { preview: "나 화면" }), FREE]));
  assert.equal(r.decision, "allow", r.reason);
});

test("allow: preview 에서 꼬리표 쌍점 뒤 같은 줄에 자리표시(…, ..., 「…」, 「...」)만 둔 줄은 세지 않음", () => {
  const preview = ["장점: …", "리스크:……  ", "(추천): ...", "선택지 근거: 「…」", "질문 의도:「....」", "단점: …\r", "권장: …"].join("\n");
  const r = run(one(Q, [opt(L[0], { preview }), opt(L[1]), FREE]));
  assert.equal(r.decision, "allow", r.reason);
});

test("deny: preview 에서 자리표시 뒤에 다른 글이 있거나 점이 둘뿐이면 꼬리표로 셈", () => {
  for (const [preview, tag] of [["장점: … 빠릅니다.", "장점"], ["리스크: ...큼", "리스크"], ["(추천): ..", "\\(추천\\)"], ["선택지 근거: 「…」 근거", "선택지 근거"]]) {
    const r = run(one(Q, [opt(L[0], { preview }), opt(L[1])]));
    assert.equal(r.decision, "deny", preview);
    assert.match(r.reason, new RegExp(`preview 에 「${tag}:」`), preview);
  }
});

test("allow: preview 자리표시 줄의 쌍점 뒤나 자리표시 뒤에 굵은 글씨 표시(**, __)가 붙은 줄은 세지 않음", () => {
  const preview = ["**장점:** …", "**리스크:** ...", "**(추천):** 「…」", "**선택지 근거: …**", "__단점:__ …", "**질문 의도:**…  "].join("\n");
  const r = run(one(Q, [opt(L[0], { preview }), opt(L[1]), FREE]));
  assert.equal(r.decision, "allow", r.reason);
});

for (const [name, br] of [["\\r", "\r"], ["U+2028", " "], ["U+2029", " "]]) {
  test(`deny: preview 질문 창 그림의 줄을 ${name} 로 나누면 화면이 한 줄로 그리므로 자리표시 줄로 보지 않고 꼬리표로 셈`, () => {
    const preview = ["질문 창", "장점: …", "**리스크:** ...", "(추천): 「…」"].join(br) + br;
    const r = run(one(Q, [opt(L[0], { preview }), opt(L[1])]));
    assert.equal(r.decision, "deny");
    const item = items(r.reason).find((l) => l.startsWith(`- 선택지 「${L[0]}」의 preview 에 `)) ?? "";
    for (const tag of ["장점", "리스크", "(추천)"]) assert.ok(item.includes(`「${tag}:」`), `${tag} ${r.reason}`);
  });
}

test("deny: 자리표시 뒤에 \\r, U+2028, U+2029 를 두고 설명을 이은 preview 는 화면에서 한 줄짜리 사전 설명이라 막음", () => {
  for (const [preview, tag] of [
    ["질문 창\n**장점:** …\r규칙이 하나로 맞춰져 빠릅니다.", "장점"],
    ["장점: … 규칙이 하나로 맞춰져 빠릅니다.", "장점"],
    ["리스크: ... 늦게 돌려주는 회원이 늘 수 있습니다.", "리스크"],
    ["(추천): 「…」\r처음 목표에 맞습니다.", "(추천)"],
  ]) {
    const r = run(one(Q, [opt(L[0], { preview }), opt(L[1])]));
    assert.equal(r.decision, "deny", JSON.stringify(preview));
    assert.ok(r.reason.includes(`선택지 「${L[0]}」의 preview 에 「${tag}:」 이 있다.`), r.reason);
  }
});

test("deny: preview 에서 굵은 글씨 표시나 \\r\\n 줄바꿈이 있어도 자리표시가 없거나 자리표시 뒤에 다른 글이 있는 줄의 꼬리표는 셈", () => {
  for (const preview of ["**장점:** 빠릅니다.", "**장점:** … 빠릅니다.", "**장점:** **", "**장점: …** 빠름", "장점: … 빠릅니다.\r\n리스크: …\r\n단점: …"]) {
    const r = run(one(Q, [opt(L[0], { preview }), opt(L[1])]));
    assert.equal(r.decision, "deny", preview);
    assert.ok(r.reason.includes(`선택지 「${L[0]}」의 preview 에 「장점:」 이 있다.`), `${preview} ${r.reason}`);
  }
});

test("deny: 자리표시 예외는 질문 칸과 description 에는 적용하지 않음", () => {
  const q = run(one(`${Q}\n장점: …`, GOOD.questions[0].options));
  assert.equal(q.decision, "deny");
  assert.match(q.reason, /질문 칸에 「장점:」 이 있다/);
  const d = run(one(Q, [opt(L[0], { description: "장점: …" }), opt(L[1])]));
  assert.equal(d.decision, "deny");
  assert.match(d.reason, /description 에 「장점:」 이 있다/);
});

for (const [name, options] of [["하나", [opt(L[0])]], ["0개", []]]) {
  test(`deny: 선택지가 ${name}`, () => {
    assert.equal(run(one(Q, options)).decision, "deny");
  });
}

test("deny: 고를 선택지가 없으면 값이나 경로는 대화 글로 물으라고 안내", () => {
  const r = run(one("저장할 경로를 알려 주세요.", [FREE]));
  assert.equal(r.decision, "deny");
  assert.ok(items(r.reason).includes("- 고를 선택지가 없다. 고를 것이 없는 질문이면 AskUserQuestion 대신 대화 글로 묻는다."), r.reason);
});

test("deny: 고를 선택지가 1개면 2~4개를 두라는 안내를 줌", () => {
  for (const options of [[opt(L[0])], [opt(L[0]), FREE]]) {
    const r = run(one(Q, options));
    assert.equal(r.decision, "deny");
    assert.ok(items(r.reason).includes(`- ${ONE(4)}`), r.reason);
  }
});

test("allow: 고를 선택지 4개는 통과(도구 상한)", () => {
  const r = run(one(Q, L.map((l) => opt(l))));
  assert.equal(r.decision, "allow", r.reason);
});

// ---------- 적을 칸 없는 선택지 ----------

test("deny: 답을 적게 하려는 이름만 있는 선택지는 적을 칸이 없어 막고, 이유 글대로 그 선택지를 빼면 통과", () => {
  for (const [options, label] of [
    [[opt(L[0]), opt(L[1]), FREE], "직접 입력"],
    [[opt(L[0]), FREE, opt(L[1])], "직접 입력"],
    [[opt(L[0]), opt(L[1]), opt("기타")], "기타"],
    [[opt(L[0]), opt(L[1]), opt("Other")], "Other"],
    [[opt(L[0]), opt(L[1]), opt("other (Recommended)")], "other (Recommended)"],
    [[opt(L[0]), opt(L[1]), opt("직접 작성")], "직접 작성"],
    [[opt(L[0]), opt(L[1]), opt("직접 쓰기 (추천)")], "직접 쓰기 (추천)"],
    [[opt(L[0]), opt(L[1]), opt(L[2]), opt("라. 직접 입력 (추천)")], "라. 직접 입력 (추천)"],
    [[opt(L[0]), opt(L[1]), opt("다. 기타 (기본값)")], "다. 기타 (기본값)"],
  ]) {
    const input = one(Q, options);
    const r = run(input);
    assert.equal(r.decision, "deny", label);
    assert.deepEqual(items(r.reason), [`- ${NO_FIELD(label)}`], label);
    const again = run(dropNamed(input, r.reason));
    assert.equal(again.decision, "allow", `${label} ${again.reason}`);
  }
});

test("allow: 이름 안에 「직접 입력」, 「기타」, 「Other」 같은 낱말이 든 고를 선택지는 막지 않음", () => {
  for (const input of [
    one(Q, [opt("가. 대출 공책에 직접 입력 칸 사용 (추천)"), opt("나. (가) 직접 입력·사서가 나눔"), opt("다. 기타 갈래로 옮김"), opt("라. (나) 두고 모두 Other로 꽂음")]),
    one(Q, [opt("가. 회원 카드 '다'(직접 입력)를 쓰려 했음 (추천)"), opt("나. 직접 입력 칸을 채움")]),
  ]) {
    const r = run(input);
    assert.equal(r.decision, "allow", r.reason);
  }
});

// ---------- preview 를 단 단일 선택 질문 ----------

const PV = (label) => opt(label, { preview: `${label} 화면` });

test("deny: preview 를 단 단일 선택 질문에 맨 끝 「직접 입력」이 없으면 막고, 이유 글대로 맨 끝에 「직접 입력」을 더하면 통과", () => {
  for (const [options, extra] of [
    [[PV(L[0]), opt(L[1])], {}],
    [[PV(L[0]), PV(L[1]), PV(L[2])], {}],
    [[opt(L[0]), opt(L[1], { preview: "나 화면" })], { multiSelect: undefined }],
    [[PV("가. 책 이름"), PV("나. 지은이 이름")], {}],
  ]) {
    const r = run(one(Q, options, extra));
    assert.equal(r.decision, "deny", JSON.stringify(options));
    assert.deepEqual(items(r.reason), [`- ${PV_NO_FREE}`]);
    const again = run(one(Q, [...options, FREE], extra));
    assert.equal(again.decision, "allow", again.reason);
  }
});

test("deny: preview 단일 선택 질문의 고를 선택지가 4개면 「직접 입력」이 있어도 막고, 3개로 줄이면 통과", () => {
  const four = [PV(L[0]), opt(L[1]), opt(L[2]), opt(L[3])];
  const r = run(one(Q, [...four, FREE]));
  assert.equal(r.decision, "deny");
  assert.deepEqual(items(r.reason), [`- ${PV_MANY(4)}`]);
  const again = run(one(Q, [...four.slice(0, 3), FREE]));
  assert.equal(again.decision, "allow", again.reason);
  const bare = run(one(Q, four));
  assert.deepEqual(items(bare.reason), [`- ${PV_NO_FREE}`, `- ${PV_MANY(4)}`]);
});

test("deny: preview 단일 선택 질문에서 맨 끝 「직접 입력」 말고 적을 칸 없는 이름의 선택지는 막고, 이유 글대로 고치면 통과", () => {
  for (const [options, label, noFree] of [
    [[PV(L[0]), opt(L[1]), opt("기타")], "기타", true],
    [[PV(L[0]), opt(L[1]), opt("Other"), FREE], "Other", false],
    [[PV(L[0]), FREE, opt(L[1]), FREE], "직접 입력", false],
    [[PV(L[0]), opt(L[1]), opt("직접 입력 (추천)")], "직접 입력 (추천)", true],
    [[opt(L[0]), PV(L[1]), opt("다. 직접 입력")], "다. 직접 입력", true],
  ]) {
    const input = one(Q, options);
    const r = run(input);
    assert.equal(r.decision, "deny", label);
    assert.deepEqual(items(r.reason), [`- ${PV_WRITE_IN(label)}`, ...(noFree ? [`- ${PV_NO_FREE}`] : [])], label);
    const fixed = dropNamed(input, r.reason);
    if (fixed.questions[0].options.at(-1)?.label !== "직접 입력") fixed.questions[0].options.push(FREE);
    const again = run(fixed);
    assert.equal(again.decision, "allow", `${label} ${again.reason}`);
  }
});

test("deny: preview 단일 선택 질문의 고를 선택지가 1개면 2~3개를 두라고 안내", () => {
  const r = run(one(Q, [PV(L[0]), FREE]));
  assert.equal(r.decision, "deny");
  assert.deepEqual(items(r.reason), [`- ${ONE(3)}`]);
  assert.equal(run(one(Q, [PV(L[0]), opt(L[1]), FREE])).decision, "allow");
});

test("preview 를 단 여러 개 고르기 질문은 도구가 「기타」를 붙이므로 「직접 입력」 없이 통과하고, 「직접 입력」이 있으면 지금처럼 막음", () => {
  const options = [PV(L[0]), PV(L[1]), opt(L[2])];
  const r = run(one(Q, options, { multiSelect: true }));
  assert.equal(r.decision, "allow", r.reason);
  const d = run(one(Q, [...options, FREE], { multiSelect: true }));
  assert.equal(d.decision, "deny");
  assert.deepEqual(items(d.reason), [`- ${NO_FIELD("직접 입력")}`]);
});

test("preview 가 없거나 빈칸뿐인 단일 선택 질문의 「직접 입력」은 지금처럼 막고, 없으면 통과", () => {
  for (const extra of [{}, { preview: "" }, { preview: " \n\t" }]) {
    const options = [opt(L[0], extra), opt(L[1])];
    const r = run(one(Q, options));
    assert.equal(r.decision, "allow", r.reason);
    const d = run(one(Q, [...options, FREE]));
    assert.equal(d.decision, "deny");
    assert.deepEqual(items(d.reason), [`- ${NO_FIELD("직접 입력")}`]);
  }
});

// ---------- 이유 글대로 고치기 ----------

test("deny: 이유 글 끝줄은 「고칠 것」이 대화 글로 묻게 한 경우에 대화 글로 묻는 길을 열어 두고, 다른 경우에도 같은 한 문장임", () => {
  for (const [name, input, dialog] of [
    ["고를 선택지가 없음", one("저장할 경로를 알려 주세요.", [FREE]), "AskUserQuestion 대신 대화 글로 묻는다"],
    ["고를 선택지 1개", one(Q, [opt(L[0])]), null],
    ["질문 칸의 꼬리표", one(`${Q}\n장점: 빠릅니다.`, GOOD.questions[0].options), null],
  ]) {
    const r = run(input);
    assert.equal(r.decision, "deny", name);
    if (dialog) assert.ok(items(r.reason).some((l) => l.includes(dialog)), `${name} ${r.reason}`);
    assert.ok(r.reason.includes("\n고칠 것:\n"), r.reason);
    const end = r.reason.split("\n").at(-1);
    assert.ok(end.startsWith("다음 차례: ") && end.endsWith(NEXT_TAIL), `${name} ${end}`);
    assert.ok(end.includes("「기타」 칸에서 받으므로 「직접 입력」 같은 선택지를 따로 두지 않는다. 다만 preview 를 단 단일 선택 질문에는"), `${name} ${end}`);
    assert.ok(end.includes("선택지 label 은 나온 차례대로 「가. 」, 「나. 」, 「다. 」, 「라. 」 기호로 시작하고"), `${name} ${end}`);
  }
});

// ---------- 크기와 시간 ----------

test("시간: 빈칸이 아주 긴 질문 칸도 1초 안에 판정", () => {
  const pad = " ".repeat(40000);
  const t = Date.now();
  const r = run(one(`질문${pad}장점${pad}x`, [opt(L[0], { preview: `장점${pad}x` }), opt(L[1])]));
  assert.equal(r.decision, "deny");
  assert.ok(Date.now() - t < 1000, `${Date.now() - t}ms`);
});

// 매치마다 indexOf 로 줄 끝을 찾는 방식은 5만 번에서 0.2초라 1초 상한에 걸리지 않고, 20만 번에서 2.9초였다(2026-11-27).
test("시간: 줄바꿈 없이 「장점:」을 20만 번 이은 preview 도 1초 안에 판정", () => {
  const t = Date.now();
  const r = run(one(Q, [opt(L[0], { preview: `${"장점:".repeat(200000)} …` }), opt(L[1])]));
  assert.equal(r.decision, "deny");
  assert.ok(Date.now() - t < 1000, `${Date.now() - t}ms`);
});

test("deny: label 이 아주 길면 메시지에는 80자까지만 옮김", () => {
  const r = run(one(Q, [opt("가".repeat(40000), { description: "장점: 빠름" }), opt(L[1])]));
  assert.equal(r.decision, "deny");
  assert.match(r.reason, /…」의 description 에/);
});

test("deny: 막는 이유가 64KB 를 넘어도 JSON 이 잘리지 않음", () => {
  const many = Array.from({ length: 2000 }, (_, i) => opt(`선택지 ${i}`, { preview: "장점: 장점" }));
  const r = run(one(Q, many));
  assert.equal(r.decision, "deny");
  assert.ok(Buffer.byteLength(r.reason) > 65536, `${Buffer.byteLength(r.reason)}`);
});

// ---------- 그 밖 ----------

test("none: AskUserQuestion 이 아닌 도구는 검사하지 않음", () => {
  assert.equal(run({}, { toolName: "Bash" }).decision, "allow");
});

test("none: 사용자가 ASK_GUARD_OFF=1 로 띄우면 검사하지 않음", () => {
  assert.equal(run({ questions: [] }, { env: { ASK_GUARD_OFF: "1" } }).decision, "allow");
});

for (const raw of ["[]", "{}", "5", JSON.stringify({ tool_input: GOOD }), JSON.stringify({ tool_name: null, tool_input: GOOD })]) {
  test(`deny: 훅 입력에 tool_name 이 없음 ${raw.slice(0, 30)}`, () => {
    const r = run(null, { raw });
    assert.equal(r.decision, "deny");
    assert.match(r.reason, /tool_name 이 없어/);
  });
}

test("deny: 훅 입력이 JSON 이 아니면 막음", () => {
  assert.equal(run(null, { raw: "not json" }).decision, "deny");
});

test("deny: questions 가 비어 있으면 막음", () => {
  assert.equal(run({ questions: [] }).decision, "deny");
});

test("allow: 끝에 「(추천) (기본값)」처럼 표시를 둘 단 label 은 통과하고, 그 뒤의 「다. 직접 입력」은 적을 칸 없는 선택지로 막음", () => {
  const options = [opt("가. 새로 꽂기"), opt("나. ③부터 이어 꽂기 (추천) (기본값)")];
  const r = run(one(Q, options));
  assert.equal(r.decision, "allow", r.reason);
  const d = run(one(Q, [...options, opt("다. 직접 입력")]));
  assert.equal(d.decision, "deny");
  assert.deepEqual(items(d.reason), [`- ${NO_FIELD("다. 직접 입력")}`]);
});

test("deny: preview 를 단 단일 선택 질문에서 「직접 입력」이 맨 끝이 아닌 자리에만 있으면 막고, 맨 끝으로 옮기면 통과", () => {
  const pv = (label) => opt(label, { preview: `[ ${label} 그림 ]` });
  const r = run(one(Q, [pv("가. 왼쪽 메뉴"), FREE, pv("나. 위쪽 메뉴")]));
  assert.equal(r.decision, "deny");
  assert.deepEqual(items(r.reason), [`- ${PV_WRITE_IN("직접 입력")}`, `- ${PV_NO_FREE}`]);
  const moved = run(one(Q, [pv("가. 왼쪽 메뉴"), pv("나. 위쪽 메뉴"), FREE]));
  assert.equal(moved.decision, "allow", moved.reason);
});

// ---------- 선택지 기호(interview.md 「인터뷰 전 사전설명 규칙」 절) ----------

test("기호1 deny: 기호 없는 label 은 나온 차례의 기호를 붙인 label 을 보이며 막고, 그대로 고치면 통과", () => {
  const input = one(Q, [opt("왼쪽"), opt("오른쪽 (추천)")]);
  const r = run(input);
  assert.equal(r.decision, "deny");
  assert.deepEqual(items(r.reason), [`- ${SYM("왼쪽", "가", "가. 왼쪽")}`, `- ${SYM("오른쪽 (추천)", "나", "나. 오른쪽 (추천)")}`]);
  const again = run(relabel(input, r.reason));
  assert.equal(again.decision, "allow", again.reason);
});

test("기호2 deny: 차례가 틀린 기호는 그 자리의 기호를 보이며 막고, 그대로 고치면 통과", () => {
  for (const [labels, wrong] of [
    [["가. 왼쪽", "다. 오른쪽"], [["다. 오른쪽", "나", "나. 오른쪽"]]],
    [["나. 왼쪽", "다. 오른쪽"], [["나. 왼쪽", "가", "가. 왼쪽"], ["다. 오른쪽", "나", "나. 오른쪽"]]],
    [["가. 왼쪽", "나. 오른쪽", "라. 위쪽"], [["라. 위쪽", "다", "다. 위쪽"]]],
  ]) {
    const input = one(Q, labels.map((l) => opt(l)));
    const r = run(input);
    assert.equal(r.decision, "deny", labels.join());
    assert.deepEqual(items(r.reason), wrong.map((w) => `- ${SYM(...w)}`), labels.join());
    const again = run(relabel(input, r.reason));
    assert.equal(again.decision, "allow", again.reason);
  }
});

test("기호3 deny: 기호 뒤 빈칸이 없거나(「가.왼쪽」) 괄호(「가) 왼쪽」)나 탭을 쓴 기호는 「가. 」 모양으로 고친 label 을 보이며 막음", () => {
  for (const [labels, wrong] of [
    [["가.왼쪽", "나. 오른쪽"], [["가.왼쪽", "가", "가. 왼쪽"]]],
    [["가) 왼쪽", "나)오른쪽"], [["가) 왼쪽", "가", "가. 왼쪽"], ["나)오른쪽", "나", "나. 오른쪽"]]],
    [["가.\t왼쪽", "나. 오른쪽"], [["가.\t왼쪽", "가", "가. 왼쪽"]]],
  ]) {
    const input = one(Q, labels.map((l) => opt(l)));
    const r = run(input);
    assert.equal(r.decision, "deny", labels.join());
    assert.deepEqual(items(r.reason), wrong.map((w) => `- ${SYM(...w)}`), labels.join());
    const again = run(relabel(input, r.reason));
    assert.equal(again.decision, "allow", again.reason);
  }
});

test("기호4 deny: 고쳐 쓸 label 은 기호 머리를 떼고 그 자리의 기호를 붙이며, 기호 모양이 아닌 머리는 이름으로 남김", () => {
  const input = one(Q, [opt("다) 왼쪽"), opt("가.오른쪽"), opt("1.5배 확대")]);
  const r = run(input);
  assert.deepEqual(items(r.reason), [
    `- ${SYM("다) 왼쪽", "가", "가. 왼쪽")}`,
    `- ${SYM("가.오른쪽", "나", "나. 오른쪽")}`,
    `- ${SYM("1.5배 확대", "다", "다. 1.5배 확대")}`,
  ]);
  const again = run(relabel(input, r.reason));
  assert.equal(again.decision, "allow", again.reason);
});

test("기호5 allow: preview 단일 선택 질문 맨 끝 「직접 입력」은 기호 없이 받고, 기호를 붙이면 적을 칸 없는 선택지로 막음", () => {
  const options = [PV(L[0]), PV(L[1])];
  const r = run(one(Q, [...options, FREE]));
  assert.equal(r.decision, "allow", r.reason);
  const d = run(one(Q, [...options, opt("다. 직접 입력")]));
  assert.equal(d.decision, "deny");
  assert.deepEqual(items(d.reason), [`- ${PV_WRITE_IN("다. 직접 입력")}`, `- ${PV_NO_FREE}`]);
});

test("기호6 deny: 「질문」, 「중단」처럼 낱말 하나인 label 도 다른 label 과 같게 기호를 요구하고, 그대로 고치면 통과", () => {
  for (const [labels, wrong] of [
    [["질문", "중단"], [["질문", "가", "가. 질문"], ["중단", "나", "나. 중단"]]],
    [["가. 왼쪽", "나. 오른쪽", "처음부터"], [["처음부터", "다", "다. 처음부터"]]],
    [["가. 왼쪽", "남은 책은 원래 자리로"], [["남은 책은 원래 자리로", "나", "나. 남은 책은 원래 자리로"]]],
  ]) {
    const input = one(Q, labels.map((l) => opt(l)));
    const r = run(input);
    assert.equal(r.decision, "deny", labels.join());
    assert.deepEqual(items(r.reason), wrong.map((w) => `- ${SYM(...w)}`), labels.join());
    const again = run(relabel(input, r.reason));
    assert.equal(again.decision, "allow", again.reason);
  }
});

test("기호8 deny: 「다.기타」, 「라)직접 입력」처럼 빈칸 없는 기호 머리를 단 적을 칸 없는 이름도 적을 칸 없는 선택지로 막고, 빼면 통과", () => {
  for (const [options, label] of [
    [[opt(L[0]), opt(L[1]), opt("다.기타")], "다.기타"],
    [[opt(L[0]), opt(L[1]), opt(L[2]), opt("라)직접 입력")], "라)직접 입력"],
  ]) {
    const input = one(Q, options);
    const r = run(input);
    assert.equal(r.decision, "deny", label);
    assert.deepEqual(items(r.reason), [`- ${NO_FIELD(label)}`], label);
    const again = run(dropNamed(input, r.reason));
    assert.equal(again.decision, "allow", `${label} ${again.reason}`);
  }
});

test("기호9 deny: 적을 칸 없는 선택지가 중간에 있으면 그 선택지만 막고 기호 차례에서 빼므로, 빼면 다른 label 을 고치지 않고 통과", () => {
  for (const [options, label] of [
    [[opt(L[0]), opt("기타"), opt(L[1])], "기타"],
    [[opt(L[0]), opt("직접 작성"), opt(L[1]), opt(L[2])], "직접 작성"],
  ]) {
    const input = one(Q, options);
    const r = run(input);
    assert.deepEqual(items(r.reason), [`- ${NO_FIELD(label)}`], label);
    const again = run(dropNamed(input, r.reason));
    assert.equal(again.decision, "allow", `${label} ${again.reason}`);
  }
});

test("기호10 deny: 기호를 지킨 고를 선택지가 1개뿐이면 선택지를 더 두라는 안내 하나만 줌(preview 질문은 2~3개)", () => {
  for (const [options, most] of [[[opt(L[0])], 4], [[PV(L[0]), FREE], 3]]) {
    const r = run(one(Q, options));
    assert.deepEqual(items(r.reason), [`- ${ONE(most)}`], JSON.stringify(options));
  }
});

test("기호11 deny: 여러 개 고르는 질문도 기호 차례를 같게 검사하고, 이유 글대로 고치면 통과", () => {
  for (const options of [[opt("왼쪽"), opt(L[1]), opt(L[2])], [PV("왼쪽"), PV(L[1])]]) {
    const input = one(Q, options, { multiSelect: true });
    const r = run(input);
    assert.deepEqual(items(r.reason), [`- ${SYM("왼쪽", "가", "가. 왼쪽")}`]);
    const again = run(relabel(input, r.reason));
    assert.equal(again.decision, "allow", again.reason);
  }
});

test("기호12 deny: label 이 모두 「가. 」 모양이고 기호 모음도 맞는데 차례만 섞였으면 label 은 그대로 두고 선택지를 옮기라는 안내 하나만 주고, 이유 글대로 옮기면 통과", () => {
  for (const [options, now, to, extra] of [
    [[opt("나. 같은 책이면 모으고 다르면 나눔 (추천)"), opt("가. 모두 모으고 공책에 적음"), opt("다. 적기만 하고 나눔")], ["나", "가", "다"], ["가", "나", "다"]],
    [[opt(L[3]), opt(L[0]), opt(L[1]), opt(L[2])], ["라", "가", "나", "다"], ["가", "나", "다", "라"]],
    [[opt(L[1]), opt(L[0])], ["나", "가"], ["가", "나"], { multiSelect: true }],
  ]) {
    const input = one(Q, options, extra);
    const r = run(input);
    assert.equal(r.decision, "deny", JSON.stringify(options));
    assert.deepEqual(items(r.reason), [`- ${REORDER(now, to)}`]);
    const again = run(reorder(input, r.reason));
    assert.equal(again.decision, "allow", again.reason);
  }
  const input = one(Q, [opt(L[1]), opt("기타"), opt(L[0])]);
  const r = run(input);
  assert.deepEqual(items(r.reason), [`- ${NO_FIELD("기타")}`, `- ${REORDER(["나", "가"], ["가", "나"])}`]);
  const again = run(reorder(dropNamed(input, r.reason), r.reason));
  assert.equal(again.decision, "allow", again.reason);
});

test("기호13 deny: 기호가 겹치거나 빠졌거나 「가. 」 모양이 아닌 label 이 있으면 차례 안내 대신 label 마다 고쳐 쓸 label 을 보이고, 그대로 고치면 통과", () => {
  for (const [labels, wrong] of [
    [["가. 왼쪽", "가. 오른쪽"], [["가. 오른쪽", "나", "나. 오른쪽"]]],
    [["나. 왼쪽", "가. 오른쪽", "나. 위쪽"], [["나. 왼쪽", "가", "가. 왼쪽"], ["가. 오른쪽", "나", "나. 오른쪽"], ["나. 위쪽", "다", "다. 위쪽"]]],
    [["다. 왼쪽", "나. 오른쪽"], [["다. 왼쪽", "가", "가. 왼쪽"]]],
    [["나. 왼쪽", "가.오른쪽"], [["나. 왼쪽", "가", "가. 왼쪽"], ["가.오른쪽", "나", "나. 오른쪽"]]],
  ]) {
    const input = one(Q, labels.map((l) => opt(l)));
    const r = run(input);
    assert.equal(r.decision, "deny", labels.join());
    assert.deepEqual(items(r.reason), wrong.map((w) => `- ${SYM(...w)}`), labels.join());
    const again = run(relabel(input, r.reason));
    assert.equal(again.decision, "allow", again.reason);
  }
});

test("기호14 deny: 「(가) 왼쪽」처럼 괄호로 싼 기호 머리는 떼고 그 자리의 기호를 붙인 label 을 보이며(「(가)(나)만」처럼 괄호 글자가 이어진 이름은 떼지 않음), 그대로 고치면 통과", () => {
  for (const [labels, wrong] of [
    [["(가) 왼쪽", "(나)오른쪽 (추천)"], [["(가) 왼쪽", "가", "가. 왼쪽"], ["(나)오른쪽 (추천)", "나", "나. 오른쪽 (추천)"]]],
    [["(나) 왼쪽", "(가) 오른쪽"], [["(나) 왼쪽", "가", "가. 왼쪽"], ["(가) 오른쪽", "나", "나. 오른쪽"]]],
    [["(다) (가) + 그림 칸", "(가)(나)만"], [["(다) (가) + 그림 칸", "가", "가. (가) + 그림 칸"], ["(가)(나)만", "나", "나. (가)(나)만"]]],
  ]) {
    const input = one(Q, labels.map((l) => opt(l)));
    const r = run(input);
    assert.equal(r.decision, "deny", labels.join());
    assert.deepEqual(items(r.reason), wrong.map((w) => `- ${SYM(...w)}`), labels.join());
    const again = run(relabel(input, r.reason));
    assert.equal(again.decision, "allow", again.reason);
  }
});

test("기호15 deny: 「(다) 기타」처럼 괄호로 싼 기호 머리를 단 적을 칸 없는 이름도 적을 칸 없는 선택지로 막고, 빼면 통과", () => {
  for (const [options, label] of [
    [[opt(L[0]), opt(L[1]), opt("(다) 기타")], "(다) 기타"],
    [[opt(L[0]), opt("(나)Other"), opt(L[1])], "(나)Other"],
  ]) {
    const input = one(Q, options);
    const r = run(input);
    assert.deepEqual(items(r.reason), [`- ${NO_FIELD(label)}`], label);
    const again = run(dropNamed(input, r.reason));
    assert.equal(again.decision, "allow", `${label} ${again.reason}`);
  }
});

test("기호17 deny: 기호를 단 적을 칸 없는 선택지가 가운데 있으면 빼라는 줄과 뒤 label 의 기호를 당기라는 줄을 함께 주고, 둘 다 고치면 통과", () => {
  const input = one(Q, [opt("가. 왼쪽"), opt("나. 기타"), opt("다. 오른쪽")]);
  const r = run(input);
  assert.deepEqual(items(r.reason), [`- ${NO_FIELD("나. 기타")}`, `- ${SYM("다. 오른쪽", "나", "나. 오른쪽")}`]);
  const again = run(relabel(dropNamed(input, r.reason), r.reason));
  assert.equal(again.decision, "allow", again.reason);
});

test("기호19 deny: 낫표나 따옴표로 싼 이름(「「질문」」, 「“질문”」, 「「질문」 칸 고치기」)도 다른 label 과 같게 기호를 요구함", () => {
  for (const label of ["「질문」", "“질문”", "「질문」 칸 고치기"]) {
    const r = run(one(Q, [opt("가. 왼쪽"), opt(label)]));
    assert.deepEqual(items(r.reason), [`- ${SYM(label, "나", `나. ${label}`)}`], label);
    const again = run(one(Q, [opt("가. 왼쪽"), opt(`나. ${label}`)]));
    assert.equal(again.decision, "allow", `${label} ${again.reason}`);
  }
});

// ---------- 뜻풀이 없는 코드 ----------

const ALPHA_FIX = "코드 바로 뒤 괄호에 뜻을 적거나(「D14(흐름은 앱이 돌림)」) 뜻을 먼저 쓰고 코드는 이름 바로 뒤 괄호에 둔다(「흐름을 앱이 돌리는 결정(D14)」). 이름 뒤 괄호에는 코드를 두고, 함께 적는 낱말은 한글 네 자까지로 한다.";
const JAMO_FIX = "자음 기호는 기호 뒤에 붙인 풀이를 받지 않으므로, 뜻을 먼저 쓰고 이름 바로 뒤 괄호에 기호만 둔다(「질문 형식 커밋(ㅈ)」, 괄호에 다른 낱말을 함께 적지 않는다).";
const codeFix = (...fixes) => `사용자는 질문 창만 보고 그 뜻을 알 수 없다. ${fixes.join(" ")} 코드 없이 뜻이 통하면 코드를 지운다.`;
const CODE_FIX = codeFix(ALPHA_FIX);
const CODE_LINE = /^- (?:\d+번째 질문의 )?(질문 칸|선택지 「.+」의 (?:label|description)) ?에 뜻풀이 없는 코드 ((?:「[^」]+」(?:, )?)+) 이 있다(?:\(모두 \d+개\))?\. /;
// 코드 문제 줄마다 [칸, 줄에 보인 코드들]
const codeLines = (reason) => items(reason).flatMap((l) => {
  const m = l.match(CODE_LINE);
  return m ? [[m[1], [...m[2].matchAll(/「([^」]+)」/g)].map((x) => x[1])]] : [];
});
// 자료의 질문을 바꿔 쓴다. 바꿀 글이 없으면 고친 질문이 시험되지 않으므로 바로 실패한다.
const rewrite = (input, pairs) => {
  let json = JSON.stringify(input);
  for (const [from, to] of pairs) {
    assert.ok(json.includes(from), from);
    json = json.split(from).join(to);
  }
  return JSON.parse(json);
};

// [시험 자료, 설명, 막힐 때의 [칸, 코드], 뜻을 붙이거나 코드를 지운 고침]
const FILE_CODES = [
  ["g1-g8-jamo.json", "괄호 설명 속 자음 기호와 description 의 번호. label 에 기호가 없어 label 도 막힘",
    [["질문 칸", ["ㅇ"]], ["선택지 「(가) 여덟 곳 모두 추천대로 (추천)」의 description", ["R214"]]],
    [["ㅇ 반납함 표시", "반납함 표시(ㅇ)"], ["R214 이름표", "지난해 이름표(R214)"]]],
  ["range-codes.json", "범위 코드 S1~S11 과 묶음 A1·A2(질문 칸과 description)",
    [["질문 칸", ["S1", "S11", "A1", "A2"]], ["선택지 「가. 목록대로 진행 (추천)」의 description", ["S1", "S11", "A1", "A2"]], ["선택지 「나. 책장을 그대로 둔다」의 description", ["S1", "S10"]]],
    [["옮길 자리 S1~S11 과 창고 정리 일 A1·A2 를", "옮길 자리 열한 곳(S1~S11)과 창고 정리 일 두 가지(A1·A2)를"]]],
  ["label-codes.json", "label 안 이름표 번호",
    [["선택지 「가. SHF-01~08 과 BOX-20·21 (추천)」의 label", ["SHF-01", "SHF-08", "BOX-20", "BOX-21"]], ["선택지 「가. SHF-01~08 과 BOX-20·21 (추천)」의 description", ["BOX-20", "BOX-21"]],
      ["선택지 「나. 모두 SHF, 수레에 싣는 책은 SHF-09·10」의 label", ["SHF-09", "SHF-10"]], ["선택지 「다. 색 이름표 묶음의 번호 C-20~」의 label", ["C-20"]], ["선택지 「다. 색 이름표 묶음의 번호 C-20~」의 description", ["TAG-01"]]],
    [["가. SHF-01~08 과 BOX-20·21", "가. 새 책장 이름표(SHF-01~08)와 그림책 보관 상자(BOX-20·21)"], ["싣는 책은 SHF-09·10", "싣는 책은 새 번호(SHF-09·10)"],
      ["묶음의 번호 C-20~", "묶음의 번호(C-20~)"], ["TAG-01 로 적음", "색 이름표 번호(TAG-01)로 적음"]]],
  ["description-code.json", "description 안 점검표 번호",
    [["선택지 「나. 요리 카드 설명의 [재료] 구간에만」의 description", ["RCP-22"]]],
    [["점검표 RCP-22 가", "점검표의 재료 누락 항목(RCP-22)이"]]],
  ["range-in-long-paren.json", "긴 설명 괄호 속 범위 코드(다른 선택지의 낫표 글 안 BK-01 은 그 자리만 받으므로 질문 칸의 BK-01 도 막힘)",
    [["질문 칸", ["BK-01", "BK-07"]]],
    [["BK-01 ~ BK-07)", "책 1~7번)"]]],
];

for (const [file, about, lines, fixes] of FILE_CODES) {
  test(`deny: ${about}(${file}). 코드 문제 줄에 그 코드가 나오고, 뜻을 붙이거나 코드를 지우면 통과`, () => {
    const input = fixture(file);
    const r = run(input);
    assert.equal(r.decision, "deny");
    assert.deepEqual(codeLines(r.reason), lines, r.reason);
    const fixed = rewrite(input, fixes);
    const again = run(relabel(fixed, r.reason));
    assert.equal(again.decision, "allow", again.reason);
  });
}

test("deny: 코드 말고는 규칙에 맞는 질문은 코드 문제 줄로만 막힘", () => {
  for (const [file] of FILE_CODES.slice(1)) {
    const r = run(fixture(file));
    assert.equal(r.decision, "deny", file);
    assert.equal(codeLines(r.reason).length, items(r.reason).length, `${file} ${r.reason}`);
  }
});

test("deny: 코드 문제 줄은 칸 이름, 코드, 고치는 방법을 담고, 다음 차례 안내에도 코드 규칙이 있음", () => {
  const r = run(one(Q, [opt("가. B14 지킴", { description: "B14 를 지킵니다." }), opt(L[1])]));
  assert.deepEqual(items(r.reason), [
    `- 선택지 「가. B14 지킴」의 label 에 뜻풀이 없는 코드 「B14」 이 있다. ${CODE_FIX}`,
    `- 선택지 「가. B14 지킴」의 description 에 뜻풀이 없는 코드 「B14」 이 있다. ${CODE_FIX}`,
  ]);
  const q = run(one("B14 와 ㅂ 책장을 지킬까요?", GOOD.questions[0].options));
  assert.deepEqual(items(q.reason), [`- 질문 칸에 뜻풀이 없는 코드 「B14」, 「ㅂ」 이 있다. ${codeFix(ALPHA_FIX, JAMO_FIX)}`]);
  assert.ok(q.reason.split("\n").at(-1).includes("질문 칸과 선택지에 번호나 코드(D14, N1 같은 것)를 쓰면 코드 바로 뒤 괄호에 뜻을 적거나 뜻을 먼저 쓰고 코드는 이름 바로 뒤 괄호에 두며(괄호에 함께 적는 낱말은 한글 네 자까지), 자음 기호(ㅈ 같은 것)는 뜻을 먼저 쓰고 이름 바로 뒤 괄호에 기호만 둔다. 코드 없이 뜻이 통하면 코드를 쓰지 않는다. 고친 뒤"), q.reason);
  const j = run(one("ㅂ 책장을 먼저 채울까요?", GOOD.questions[0].options));
  assert.deepEqual(items(j.reason), [`- 질문 칸에 뜻풀이 없는 코드 「ㅂ」 이 있다. ${codeFix(JAMO_FIX)}`]);
});

test("deny: 한 칸에 코드가 다섯 개를 넘으면 앞에서 다섯 개만 보이고 모두 몇 개인지 적음", () => {
  const r = run(one("A1, B2, C3, D4, E5, F6 을 고칠까요?", GOOD.questions[0].options));
  assert.deepEqual(codeLines(r.reason), [["질문 칸", ["A1", "B2", "C3", "D4", "E5"]]]);
  assert.match(r.reason, /「E5」 이 있다\(모두 6개\)\. /);
});

const P = (question, options = GOOD.questions[0].options, extra) => one(question, options, extra);
const AT_LABEL = (description) => P(Q, [opt("가. B14 지킴", { description }), opt(L[1])]);
const DESC = (description) => P(Q, [opt(L[0], { description }), opt(L[1])]);
// [규칙, 통과하는 질문 창들, [막히는 질문 창, 막힐 때의 [칸, 코드]]들]
const CODE_CASES = [
  ["코드 바로 뒤 괄호에 한글 두 자 이상", [P("B14(책은 입구에서 받음)대로 둘까요?"), P("B14 (책은 입구)대로 둘까요?")],
    [[P("B14 대로 둘까요?"), [["질문 칸", ["B14"]]]], [P("B14(책)대로 둘까요?"), [["질문 칸", ["B14"]]]], [P("B4(완료) 와 B5(대기) 다음에 무엇을 할까요?"), [["질문 칸", ["B4", "B5"]]]]]],
  // 자음 기호는 기호 뒤의 풀이를 받지 않는다.
  ["자음 기호는 뜻을 먼저 쓴 이름 바로 뒤 괄호에 둔 것", [P("바다 그림 책장(ㅂ)을 먼저 채울까요?"), P("첫 바다 책장(ㅂ-1)을 먼저 채울까요?"),
    P(Q, [opt("가. 바다 그림 책장(ㅂ)", { description: "ㅂ 을 먼저 채웁니다." }), opt(L[1])])],
    [[P("ㅂ 책장과 ㅂ-1 을 먼저 채울까요?"), [["질문 칸", ["ㅂ", "ㅂ-1"]]]], [P("입구 책장 ㅂ(바다 그림 책장)을 먼저 채울까요?"), [["질문 칸", ["ㅂ"]]]],
      [P("ㅂ-1(첫 바다 책장)을 먼저 채울까요?"), [["질문 칸", ["ㅂ-1"]]]], [P("입구 책장 ㅂ: 바다 그림을 붙인 책장을 먼저 채울까요?"), [["질문 칸", ["ㅂ"]]]],
      [P("「ㅂ 책장」을 먼저 채울까요?"), [["질문 칸", ["ㅂ"]]]], [P("「ㄹ」 칸의 책 이름표를 ㄱ~ㅎ 순서로 붙일까요?"), [["질문 칸", ["ㄹ", "ㄱ", "ㅎ"]]]]]],
  ["뜻을 먼저 쓰고 코드는 괄호(근거 괄호, 괄호 안 한글 네 자 이하)", [P("책을 입구에서 받는 결정(B14)대로 둘까요?"), P("이름 규칙을 바꿀까요(결정 K215 참고)?"),
    P("책을 입구에서 받는 결정(B14 참고)을 유지할까요?")],
    [[P("이름 규칙을 바꿀까요(지난번 결정 K215 를 그대로 따름)?"), [["질문 칸", ["K215"]]]], [P("책을 입구에서 받는 결정(결정 기록 B14 참고)을 유지할까요?"), [["질문 칸", ["B14"]]]]]],
  ["코드 바로 뒤 쌍점이나 「=」 뒤 같은 줄에서 다음 쉼표나 문장 끝까지 한글 네 자 이상이고 물음표로 끝나지 않는 조각",
    [P("규칙 N1: 이름을 먼저 쓴다. 이 규칙을 지킬까요?"), P("N1 = 이름을 먼저 쓰는 규칙, 이 규칙을 지킬까요?"), P("(B14: 책은 입구에서 받음)을 지킬까요?")],
    [[P("규칙 N1: v2\n이 규칙을 지킬까요?"), [["질문 칸", ["N1"]]]], [P("N1 = 이름 먼저 규칙을 지킬까요?"), [["질문 칸", ["N1"]]]],
      [P("이번 결정 B14: 지킬까요?"), [["질문 칸", ["B14"]]]], [DESC("B14: 유지, B15: 삭제"), [["선택지 「가. 왼쪽」의 description", ["B14", "B15"]]]]]],
  ["코드 바로 뒤 낫표 글", [P("C3-1「이름 먼저」 규칙을 지킬까요?")],
    [[P("C3-1「v2」 규칙을 지킬까요?"), [["질문 칸", ["C3-1"]]]]]],
  ["코드 바로 뒤 「, 곧」·「즉」", [P("P-03, 곧 이름표 붙이기 단계를 건너뛸까요?"), P("P-03 즉 이름표 붙이기 단계를 건너뛸까요?")],
    [[P("P-03 곧바로 건너뛸까요?"), [["질문 칸", ["P-03"]]]]]],
  ["「·」, 「와」로 이은 코드 묶음 끝의 풀이", [P("B1·B2(두 결정 모두 반납 쪽)를 함께 바꿀까요?"), P("B1와 B2(두 결정 모두 반납 쪽)를 함께 바꿀까요?")],
    [[P("B1·B2 를 함께 바꿀까요?"), [["질문 칸", ["B1", "B2"]]]], [P("B1·B2(두 결정 모두 반납 쪽)와 B3 를 바꿀까요?"), [["질문 칸", ["B3"]]]], [P("B14(책은 입구에서 받음)·B15 를 바꿀까요?"), [["질문 칸", ["B15"]]]]]],
  ["숫자만 쓴 묶음 끝은 앞 코드와 같은 접두의 코드로 읽음", [P("S1~8(책장 여덟 칸) 가운데 S3 를 먼저 채울까요?"),
    P("새 이름표 번호를 정할까요?", [opt("가. 새 책장 이름표(SHF-01~08)와 BOX-20·21(그림책 보관 상자) (추천)", { description: "BOX-21 부터 붙입니다." }), opt(L[1])])],
    [[P(Q, [opt("가. SHF-01~08 과 BOX-20·21 (추천)", { description: "이름표 번호를 나눕니다." }), opt(L[1])]),
      [["선택지 「가. SHF-01~08 과 BOX-20·21 (추천)」의 label", ["SHF-01", "SHF-08", "BOX-20", "BOX-21"]]]],
      [P("B14, 15번 항목과 K7, 2026-01-30 기록을 고칠까요?"), [["질문 칸", ["B14", "K7"]]]]]],
  ["물결로 이은 범위가 풀리면 범위 안 코드도 풀림", [P("S1~S8(책장 여덟 칸) 가운데 S3 를 먼저 채울까요?"), P("N01~N12(이름 규칙 열두 개) 가운데 N07 을 바꿀까요?")],
    [[P("S1~S8(책장 여덟 칸) 가운데 S9 를 먼저 채울까요?"), [["질문 칸", ["S9"]]]], [P("S1~S8 가운데 S3 를 먼저 채울까요?"), [["질문 칸", ["S1", "S8", "S3"]]]]]],
  ["같은 질문 창의 다른 칸에서 한 번 풀린 코드", [AT_LABEL("B14(책은 입구에서 받음)를 지킵니다."), P("B14(책은 입구에서 받음)를 지킬까요?", [opt("가. B14 지킴"), opt(L[1])]),
    AT_LABEL("책을 입구에서 받는 결정(B14)을 지킵니다."), P("빠진 책 15권(N1~N15) 가운데 무엇부터 찾을까요?", [opt("가. N5 먼저"), opt("나. N15 먼저")]),
    P(Q, [opt("가. N3(이름 먼저 규칙) 빼기"), opt("나. N3 유지 (기본값)")])],
    [[AT_LABEL("B14 를 지킵니다."), [["선택지 「가. B14 지킴」의 label", ["B14"]], ["선택지 「가. B14 지킴」의 description", ["B14"]]]]]],
  // 뜻을 보이지 않고 그 자리만 받은 코드는 다른 자리의 같은 코드를 풀지 않는다.
  ["뜻을 보이지 않은 자리(근거 괄호, 꾸밈 글자를 단 것을 포함한 맨 앞 번호, 낫표 글 안, 백틱 안, 물음표 앞 괄호)는 그 자리만", [],
    [[P("B14 를 바꿀까요?", [opt("가. 바꾼다", { description: "반납함을 옮김(B14 수정)" }), opt(L[1])]), [["질문 칸", ["B14"]]]],
      [P("지난 답 K215 를 이번에도 그대로 따를까요?", [opt("가. 따름", { description: "지난번과 같게 둡니다(K215 참고)." }), opt(L[1])]), [["질문 칸", ["K215"]]]],
      [P("N3. 이 항목을 어떻게 할까요?", [opt("가. N3 지금 고침", { description: "지금 고칩니다." }), opt(L[1])]), [["선택지 「가. N3 지금 고침」의 label", ["N3"]]]],
      [P("**Q2:** 이름 규칙을 바꿀까요?", [opt("가. Q2 먼저", { description: "먼저 바꿉니다." }), opt(L[1])]), [["선택지 「가. Q2 먼저」의 label", ["Q2"]]]],
      [P("B14 를 이번에도 지킬까요?", [opt("가. 지킴", { description: "「B14 를 지킨다」 줄을 그대로 둡니다." }), opt(L[1])]), [["질문 칸", ["B14"]]]],
      [P("`B14` 함수를 고칠까요?", [opt("가. B14 고침", { description: "고칩니다." }), opt(L[1])]), [["선택지 「가. B14 고침」의 label", ["B14"]]]],
      [P("B14 를 이번에도 지킬까요(B14)?"), [["질문 칸", ["B14"]]]]]],
  // interview.md 「인터뷰 전 사전설명 규칙」 절이 추천 선택지 label 끝에 「(추천)」을 붙이게 하므로, 코드끼리 고르는 질문에서 표시를 풀이로 받으면 코드가 모두 빠진다.
  ["코드 바로 뒤 괄호가 「(추천)」, 「(기본값)」, 「(recommended)」 표시뿐이면 풀이가 아님",
    [P("어느 결정을 남길까요?", [opt("가. B14(책은 입구에서 받음) (추천)", { description: "앞 결정을 남깁니다." }), opt(L[1])])],
    [[P("B14 와 B15 가운데 무엇을 남길까요?", [opt("가. B14 (추천)", { description: "앞 결정을 남깁니다." }), opt("나. B15 (기본값)", { description: "뒤 결정을 남깁니다." })]),
      [["질문 칸", ["B14", "B15"]], ["선택지 「가. B14 (추천)」의 label", ["B14"]], ["선택지 「나. B15 (기본값)」의 label", ["B15"]]]],
      [P(Q, [opt("가. N3 (Recommended)", { description: "앞 규칙입니다." }), opt(L[1])]), [["선택지 「가. N3 (Recommended)」의 label", ["N3"]]]]]],
  ["널리 쓰는 표기(소문자 v2·x2·o3·h2·p95·e2e·i18n·l10n·a11y 포함)", [P("utf-8, gpt-4, h2, p95, iso-8601, v2, x2, o3 가운데 무엇을 쓸까요?"),
    P("e2e, i18n, l10n, a11y, x86-64, amd64, node18, Node20, Vue3, Log4j, CO2, PM2.5 가운데 무엇을 먼저 볼까요?")],
    [[P("V2 와 X1 가운데 무엇을 쓸까요?"), [["질문 칸", ["V2", "X1"]]]], [P("utf-8·D7 가운데 무엇을 쓸까요?"), [["질문 칸", ["D7"]]]],
      [P("가설 H2 가 맞는지 먼저 확인하고 원칙 P12 를 적용할까요?"), [["질문 칸", ["H2", "P12"]]]], [P("I18n 작업을 이번에 할까요?"), [["질문 칸", ["I18n"]]]],
      [P("S3, M1, Q1, H100, F12 가운데 무엇을 먼저 볼까요?"), [["질문 칸", ["S3", "M1", "Q1", "H100", "F12"]]]]]],
  ["질문 칸 맨 앞 번호", [P("N34. 이름 규칙을 바꿀까요?"), P("C3-1: 이름 규칙을 바꿀까요?"), P("  Q3) 이름 규칙을 바꿀까요?")],
    [[P("N34 이름 규칙을 바꿀까요?"), [["질문 칸", ["N34"]]]], [DESC("N34. 이름을 바꿉니다."), [["선택지 「가. 왼쪽」의 description", ["N34"]]]]]],
  ["한글 두 자 이상을 옮긴 낫표 글 안", [P("「B14 를 지킨다」는 문장을 고칠까요?")],
    [[P("「B14」 를 고칠까요?"), [["질문 칸", ["B14"]]]]]],
  ["백틱 안", [P("`B14` 함수를 고칠까요?")],
    [[P("B14 함수를 고칠까요?"), [["질문 칸", ["B14"]]]]]],
  ["뒤에 「.영문」이 붙은 파일 이름", [P("이번에는 K215.md 파일을 고칠까요?")],
    [[P("이번에는 K215 파일을 고칠까요?"), [["질문 칸", ["K215"]]]]]],
];

for (const [rule, passes, blocks] of CODE_CASES) {
  test(`코드: ${rule}는 통과하고, 그 모양을 벗어나면 막음`, () => {
    for (const input of passes) {
      const r = run(input);
      assert.equal(r.decision, "allow", `${JSON.stringify(input)} ${r.reason}`);
    }
    for (const [input, lines] of blocks) {
      const r = run(input);
      assert.deepEqual(codeLines(r.reason), lines, r.reason);
      assert.equal(items(r.reason).length, lines.length, r.reason);
    }
  });
}

test("allow: header 와 preview 의 코드는 보지 않음", () => {
  const r = run(P(Q, [opt(L[0], { preview: "B14 구조\n└ N1 · ㅂ" }), opt(L[1])], { header: "B14 고침", multiSelect: true }));
  assert.equal(r.decision, "allow", r.reason);
});

// 코드마다 괄호와 낫표의 짝을 앞뒤로 다시 찾거나 묶음 끝까지 다시 훑으면 5만 개에서 수십 초가 걸린다.
test("시간: 코드 5만 개를 이은 묶음, 닫히지 않은 괄호와 낫표 안의 코드, 풀이 없는 쌍점과 낫표 뒤 코드도 1초 안에 판정", () => {
  const n = 50000;
  const t = Date.now();
  const r = run(one(`${"A1·".repeat(n)}A1${" ".repeat(n)}끝`, [
    opt(L[0], { description: `(괄호 안의 긴 설명 ${"B1 ".repeat(n)}` }),
    opt(L[1], { description: `「${"C1 ".repeat(n)}` }),
    opt(L[2], { description: "D1 : ".repeat(n) }),
    opt(L[3], { description: "E1「".repeat(n) }),
  ]));
  assert.equal(r.decision, "deny");
  assert.equal(codeLines(r.reason).length, 5, r.reason);
  assert.ok(Date.now() - t < 1000, `${Date.now() - t}ms`);
});

test("시간: 숫자만 쓴 묶음 끝 5만 개, 쌍점 조각, 이름 뒤 괄호, 줄 머리 질문 번호도 1초 안에 판정", () => {
  const n = 50000;
  const t = Date.now();
  const r = run(one(`${"**Q1:** 가\n".repeat(n)}끝`, [
    opt(L[0], { description: `A1${"·2".repeat(n)} 끝` }),
    opt(L[1], { description: "D1: 가나다라?".repeat(n) }),
    opt(L[2], { description: `결정(B1${" B1".repeat(n)}` }),
    opt(L[3], { description: "결정(C1)?".repeat(n) }),
  ]));
  assert.equal(r.decision, "deny");
  assert.ok(Date.now() - t < 1000, `${Date.now() - t}ms`);
});

// ---------- 그 PC 의 개인 설정(훅 옆의 ask-guard.local.json) ----------

// 훅을 새 임시 폴더에 옮기고 그 옆에 개인 설정을 둔다. local 이 null 이면 파일을 두지 않는다.
function withLocal(t, local) {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "ask-guard-local."));
  t.after(() => fs.rmSync(dir, { recursive: true }));
  const hook = path.join(dir, "ask-guard.mjs");
  fs.copyFileSync(HOOK, hook);
  if (local !== null) fs.writeFileSync(path.join(dir, "ask-guard.local.json"), local);
  const ask = (toolInput) => {
    const r = spawnSync("node", [hook], { input: JSON.stringify({ tool_name: "AskUserQuestion", tool_input: toolInput }), encoding: "utf8", timeout: 10000 });
    assert.equal(r.status, 0, r.error ? String(r.error) : r.stderr);
    const out = r.stdout ? JSON.parse(r.stdout) : {};
    return { stdout: r.stdout, reason: out.hookSpecificOutput?.permissionDecisionReason ?? "", decision: out.hookSpecificOutput?.permissionDecision ?? "allow", message: out.systemMessage ?? "" };
  };
  return Object.assign(ask, { dir });
}
const WORDS = JSON.stringify({ wordLabels: ["질문", "중단"] });
const labeled = (...labels) => one(Q, labels.map((l) => opt(l)));

test("개인1: 개인 설정 파일이 없으면 기호 없는 낱말 답을 막고, 규칙에 맞는 질문에는 아무것도 내지 않음", (t) => {
  const ask = withLocal(t, null);
  const r = ask(labeled(L[0], L[1], "중단"));
  assert.deepEqual(items(r.reason), [`- ${SYM("중단", "다", "다. 중단")}`]);
  assert.equal(r.message, "");
  assert.equal(ask(GOOD).stdout, "");
});

test("개인2 allow: 개인 설정에 적은 낱말 답은 어느 자리에서나 기호 없이 받고, 기호 차례에서 빼고, 고를 선택지 수에는 넣음", (t) => {
  const ask = withLocal(t, WORDS);
  for (const labels of [[L[0], L[1], "질문", "중단"], [L[0], "질문", L[1]], [L[0], "중단 (추천)"], ["질문", "중단"]]) {
    assert.equal(ask(labeled(...labels)).stdout, "", labels.join());
  }
  assert.deepEqual(items(ask(labeled("중단")).reason), [`- ${ONE(4)}`]);
});

test("개인3 deny: 개인 설정에 적지 않은 기호 없는 label 과 틀린 기호 차례는 그대로 막고, 이유 글이 낱말 답에 기호를 붙이라고 하지 않음", (t) => {
  const ask = withLocal(t, WORDS);
  const r = ask(labeled(L[0], "멈춤", "중단"));
  assert.deepEqual(items(r.reason), [`- ${SYM("멈춤", "나", "나. 멈춤")}`]);
  assert.match(r.reason, /맨 끝 「직접 입력」과 이 PC 의 개인 설정에 적은 낱말 답\(「질문」, 「중단」\)에만 기호를 붙이지 않는다/);
  assert.deepEqual(items(ask(labeled(L[0], "질문", "다. 위쪽")).reason), [`- ${SYM("다. 위쪽", "나", "나. 위쪽")}`]);
});

for (const [name, local] of [
  ["JSON 이 아님", '{\n  "wordLabels": ["중단",\n'],
  ["빈 파일", ""],
  ["null", "null"],
  ["wordLabels 가 없음", '{"wordLabel": ["중단"]}'],
  ["wordLabels 가 글임", '{"wordLabels": "중단"}'],
  ["낱말 하나가 글이 아님", '{"wordLabels": ["중단", 1]}'],
  ["낱말 하나가 빈칸뿐임", '{"wordLabels": ["중단", " "]}'],
]) {
  test(`개인4: 개인 설정이 깨졌으면(${name}) 예외 없이 검사하고, 막든 지나 보내든 한 줄로 알림`, (t) => {
    const ask = withLocal(t, local);
    const NOTICE = /^\[ask-guard\] 개인 설정 .*ask-guard\.local\.json 을 쓰지 못해 낱말 답 예외 없이 검사했다\(.+\)\.$/;
    const r = ask(labeled(L[0], L[1], "중단"));
    assert.equal(r.decision, "deny");
    assert.deepEqual(items(r.reason), [`- ${SYM("중단", "다", "다. 중단")}`]);
    assert.match(r.message, NOTICE);
    assert.ok(r.reason.split("\n").includes(`${r.message} 사용자에게 이 오류를 알린다.`), r.reason);
    const pass = ask(GOOD);
    assert.equal(pass.decision, "allow");
    assert.match(pass.message, NOTICE);
  });
}

test("개인5: 개인 설정 자리를 읽지 못하면(폴더임) 예외 없이 검사하고 알림", (t) => {
  const ask = withLocal(t, null);
  fs.mkdirSync(path.join(ask.dir, "ask-guard.local.json"));
  const r = ask(labeled(L[0], L[1], "중단"));
  assert.equal(r.decision, "deny");
  assert.match(r.message, /개인 설정 .* 을 쓰지 못해/);
});
