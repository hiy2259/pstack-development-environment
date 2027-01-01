#!/usr/bin/env node
/**
 * SessionStart(compact) — 압축 직후 세션 기록에서 최근 질문과 답을 꺼내 모델에게 다시 보이고, poteto-mode 로 일하던 세션이면 다시 열 파일을 알린다.
 *
 * 2026-12-07 사용자는 인터뷰도 컨텍스트 기준으로 멈추지 않고 자동 압축에 맡기기로 했다. 압축 요약이 받은 답을 빠뜨리면
 * 그 답은 사라진다. 세션 기록 파일에는 압축 뒤에도 원래 질문과 답이 남아 있으므로, 그것을 그대로 꺼내 다시 넣는다.
 * 훅이 막은 호출(is_error)은 사용자가 본 적 없는 질문이라 뺀다. 사용자가 거절한 질문은 사용자가 본 것이라 남긴다.
 * 사용자는 「기타」 칸에 쓰다 멈추거나 질문 창을 거절한 뒤 온전한 답을 일반 메시지나 일하는 도중 보내는 메시지로 다시 쓴다.
 * 그래서 결과가 온 짝 뒤에 사용자가 직접 쓴 말을 다음 질문의 결과가 올 때까지 그 짝에 붙인다. 막힌 호출은 결과가 와도 경계가 되지 않는다.
 *
 * 2026-12-22 사용자는 압축 뒤에도 poteto-mode 절차가 이어지게 해 달라고 했다. Claude Code 는 명령으로 부른 스킬의 본문만 다시 싣고,
 * 절차 파일(playbooks/*.md)과 모델이 스스로 연 본문은 싣지 않는다. 그래서 poteto-mode 로 일한 흔적과 연 절차 파일을 기록에서 찾아 경로를 알린다.
 * 일한 흔적은 셋이다. 명령으로 불렀거나, 프롬프트를 받고 본문이나 절차 파일을 연 적이 있거나, 프롬프트 없이 본문과 절차 파일을 모두 연 적이 있다.
 * 프롬프트를 받기만 했거나 본문이나 절차 파일 하나만 열어 본 세션은 검토나 설명, 대조를 맡은 것일 수 있어 알리지 않는다.
 * 압축된 뒤에 갈라 만든 세션에는 명령 줄이 없으므로, Claude Code 가 본문을 다시 실은 첨부도 명령으로 부른 흔적으로 본다.
 * 담당(하위 에이전트)이 압축될 때는 메인의 안내를 내지 않는다.
 * 새 명령이나 새 프롬프트를 받은 뒤 절차 파일을 아직 열지 않았으면, 앞서 연 것을 앞선 일에서 연 것이라고 덧붙여 알린다.
 * 명령으로 부른 본문도 압축 전에 세션을 다시 열어 빠지거나 옛 버전에서 20,000자에서 잘린 기록이 있다. 그래서 그런 때만 열라고 적는다.
 *
 * 어떤 오류에서도 아무것도 내지 않고 끝낸다. 훅이 깨져 세션이 막히는 것이 답을 다시 보이지 못하는 것보다 나쁘다.
 * 알려진 한계: 기록을 한 번에 문자열로 읽으므로 약 500MB 를 넘는 기록에서는 아무것도 내지 않는다.
 * 알려진 한계: `<` 로 시작하는 글은 붙여 넣은 글(<pasted_content>)만 사용자 말로 본다. 슬래시 명령 뒤에 적은 말(<command-args>)은 빠진다.
 * 알려진 한계: 한 짝에 붙는 말은 결과 바로 뒤의 3개까지라, 그 뒤에 보낸 말은 보이지 않는다.
 * 알려진 한계: Bash 로 연 파일은 cat, sed, head, tail, awk, less 가 받은 경로만 본다. `cd` 로 옮긴 뒤 상대 경로로 연 절차 파일은 빠진다.
 * 알려진 한계: 연 까닭은 가리지 못한다. 프롬프트를 검토하려고 본문을 열었거나 설명하려고 본문과 절차 파일을 모두 연 세션에도 알린다.
 * 알려진 한계: 프롬프트를 받고 아무것도 열지 않았거나 프롬프트 없이 본문이나 절차 파일 하나만 열고 poteto-mode 로 일한 세션에는 알리지 않는다.
 * 알려진 한계: `for f in feature bug-fix; do cat …/$f.md` 나 `{feature,bug-fix}.md` 처럼 이름만 바꾸어 연 절차 파일은 찾지 못한다.
 * 알려진 한계: 프롬프트로 시작했거나, 명령으로 시작했어도 본문이 다시 실리지 않은 세션을 압축된 뒤에 갈라 만들면, 새 기록에 흔적이 없어 알리지 않는다.
 * 시험: 이 설치기의 저장소에서 node --test tests/hooks/compact-recall.test.mjs (설치되지 않는다)
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const RECENT = 3;
export const FOLLOW_UPS = 3;
export const PLAYBOOKS = 3;
// 훅이 내는 글은 10,000자를 넘으면 안 된다. total 은 질문과 답, mode 는 poteto-mode 안내의 몫이다.
export const LIMITS = { question: 400, options: 400, answer: 2000, followUp: 2000, total: 8000, mode: 1900 };
export const REJECTED_ANSWER = "사용자가 질문 창을 거절했습니다.";
const REJECTED = "The user doesn't want to proceed with this tool use.";
export const CUT_MARK = "…(잘림)";
export const LEAD =
  "압축 전에 받은 최근 질문과 답입니다(세션 기록에서 그대로 꺼냈습니다). 답이 작업목록이나 인터뷰 기록 파일에 아직 적혀 있지 않으면 다른 일보다 먼저 적습니다. 그다음 작업목록과 인터뷰 기록 파일을 다시 열고 이어 갑니다(interview.md 「인터뷰와 컨텍스트 압축」).";

const cut = (text, limit) => {
  const chars = [...text];
  return chars.length > limit ? chars.slice(0, limit).join("") + CUT_MARK : text;
};

const textOf = (content) =>
  typeof content === "string" ? content : Array.isArray(content) ? content.filter((b) => b?.type === "text").map((b) => b.text).join("\n") : "";

const questionsOf = (input) =>
  (Array.isArray(input?.questions) ? input.questions : []).map((q) => ({
    question: String(q?.question ?? ""),
    options: (Array.isArray(q?.options) ? q.options : []).map((o) => String(o?.label ?? "")),
  }));

// 시스템이 넣은 글(명령 기록, 다른 세션 메시지, 작업 알림, system-reminder)은 `<` 태그로 시작한다.
// 다른 세션 메시지는 isMeta 없이 태그 앞에 안내 문장을 붙여 남기기도 한다.
const ownWords = (text) => {
  const t = text.trim();
  if (!t || t.startsWith("[Request interrupted by user") || t.startsWith("Another Claude session sent a message")) return undefined;
  return t.startsWith("<") && !t.startsWith("<pasted_content") ? undefined : t;
};

// 세션에 들어온 글. 도구 결과와 압축 요약은 뺀다. 일하는 도중 보낸 메시지는 user 줄이 아니라 queued_command 첨부로 남는다.
const messageOf = (entry) => {
  if (entry.isCompactSummary === true) return undefined;
  const content =
    entry.type === "user" ? entry.message?.content
    : entry.type === "attachment" && entry.attachment?.type === "queued_command" ? entry.attachment.prompt
    : undefined;
  if (content === undefined || (Array.isArray(content) && content.some((b) => b?.type === "tool_result"))) return undefined;
  return textOf(content);
};

// 사용자가 직접 쓴 말.
const userWordsOf = (entry) => {
  const text = entry.isMeta === true ? undefined : messageOf(entry);
  return text === undefined ? undefined : ownWords(text);
};

// 호출 id → { questions, answer, followUps }. Map 은 넣은 차례를 지키므로 질문이 나온 차례가 그대로 남는다.
export function collectPairs(lines) {
  const pairs = new Map();
  let answered;
  for (const line of lines) {
    if (!line.includes('"AskUserQuestion"') && !line.includes('"tool_result"') && !line.includes('"type":"user"') && !line.includes('"queued_command"')) continue;
    let entry;
    try { entry = JSON.parse(line); } catch { continue; }
    if (typeof entry !== "object" || entry === null || entry.isSidechain === true) continue;
    const said = userWordsOf(entry);
    if (said !== undefined) {
      answered?.followUps.push(said);
      continue;
    }
    const content = entry.message?.content;
    if (!Array.isArray(content)) continue;
    for (const block of content) {
      if (entry.type === "assistant" && block?.type === "tool_use" && block.name === "AskUserQuestion" && !pairs.has(block.id)) {
        pairs.set(block.id, { questions: questionsOf(block.input), answer: undefined, followUps: [] });
      } else if (entry.type === "user" && block?.type === "tool_result" && pairs.has(block.tool_use_id)) {
        const text = textOf(block.content);
        const rejected = block.is_error === true && text.startsWith(REJECTED);
        if (block.is_error === true && !rejected) {
          pairs.delete(block.tool_use_id);
          continue;
        }
        answered = pairs.get(block.tool_use_id);
        answered.answer = rejected ? REJECTED_ANSWER : text;
      }
    }
  }
  return [...pairs.values()];
}

// 가장 최근 것부터 적는다. 전체 상한에 걸려 뒤가 잘려도 아직 적지 않았을 가능성이 가장 큰 마지막 답은 남는다.
export function render(pairs) {
  const blocks = pairs.toReversed().map((pair, i) => [
    `[${i + 1}]${i === 0 ? " 가장 최근" : ""}`,
    ...pair.questions.flatMap((q) => [`질문: ${cut(q.question, LIMITS.question)}`, `선택지: ${cut(q.options.join(", "), LIMITS.options)}`]),
    `답: ${pair.answer === undefined ? "답 없음" : cut(pair.answer, LIMITS.answer)}`,
    ...(pair.followUps.length ? ["뒤이은 사용자 말:", ...pair.followUps.slice(0, FOLLOW_UPS).map((w, n) => `(${n + 1}) ${cut(w, LIMITS.followUp)}`)] : []),
  ].join("\n"));
  const text = [LEAD, "가장 최근 것부터 적었습니다.", ...blocks].join("\n\n");
  return [...text].length > LIMITS.total ? cut(text, LIMITS.total - [...CUT_MARK].length) : text;
}

// 담당의 보고(agent-message, teammate-message)에도 프롬프트 초안이 들어 있을 수 있어, 다른 세션이 보낸 글만 본다.
const FROM_SESSION = /^(?:Another Claude session sent a message:\s*)?<cross-session-message/;

const startOf = (entry) => {
  const text = messageOf(entry)?.trim();
  if (!text) return undefined;
  if (text.startsWith("<command-") && text.includes("<command-name>/pstack:poteto-mode</command-name>")) return "명령";
  const said = FROM_SESSION.test(text) ? text : userWordsOf(entry);
  return said !== undefined && /^\/pstack:poteto-mode(?=\s|$)/m.test(said) ? "프롬프트" : undefined;
};

// Claude Code 는 압축할 때마다 명령으로 부른 스킬의 본문을 이 첨부로 다시 싣는다. 압축된 뒤에 갈라 만든(fork) 세션의 기록에는
// 명령 줄이 없고 이 첨부만 있다. 새 명령이 아니므로 앞서 연 절차 파일을 앞선 일의 것으로 돌리지 않는다.
const isReloaded = (entry) => entry.type === "attachment" && entry.attachment?.type === "invoked_skills"
  && Array.isArray(entry.attachment.skills) && entry.attachment.skills.some((s) => s?.name === "pstack:poteto-mode");

// 도구 호출이 읽은 경로. 세션은 `P=…/poteto-mode; cat $P/SKILL.md` 처럼 자주 열어서, 앞에 정한 변수와 for 목록을 풀어 본다.
// ls, wc, grep 과 파일에 적는 명령은 경로가 나와도 연 것이 아니다.
const READS = /^(?:do\s+)?(?:cat|sed|head|tail|awk|less)\s/;
const openedBy = (call) => {
  if (call.name === "Read") return String(call.input?.file_path ?? "");
  if (call.name !== "Bash") return "";
  const vars = new Map();
  return String(call.input?.command ?? "").replace(/["']/g, "").split(/[;\n|&]+/).map((part) => {
    const words = part.trim().replace(/\$\{?(\w+)\}?/g, (all, name) => vars.get(name) ?? all);
    const set = /^(?:for\s+(\w+)\s+in\s+|(\w+)=)(.*)$/.exec(words);
    if (set) vars.set(set[1] ?? set[2], set[3]);
    return READS.test(words) ? words : "";
  }).join("\n");
};

// { startedBy: "명령" | "프롬프트" | "파일을 엶" | undefined(일한 흔적이 없음), playbooks: 연 절차 파일 이름(마지막이 가장 최근),
//   carried: 새 명령이나 새 프롬프트를 받은 뒤 아직 연 것이 없어 playbooks 가 앞선 일의 것인지 }
// 명령으로 부른 적이 있으면 Claude Code 가 본문을 다시 실으므로 "명령" 이 다른 흔적보다 앞선다.
export function collectMode(lines) {
  const starts = new Set();
  let openedBody = false;
  let playbooks = [];
  let carried = false;
  for (const line of lines) {
    if (!line.includes("poteto-mode")) continue;
    let entry;
    try { entry = JSON.parse(line); } catch { continue; }
    if (typeof entry !== "object" || entry === null || entry.isSidechain === true) continue;
    const start = startOf(entry);
    if (start) {
      starts.add(start);
      carried = playbooks.length > 0;
    }
    if (isReloaded(entry)) starts.add("명령");
    if (entry.type !== "assistant" || !Array.isArray(entry.message?.content)) continue;
    for (const block of entry.message.content) {
      if (block?.type !== "tool_use") continue;
      const opened = openedBy(block);
      openedBody ||= opened.includes("poteto-mode/SKILL.md");
      for (const [, name] of opened.matchAll(/poteto-mode\/playbooks\/([a-z0-9-]+)\.md/g)) {
        playbooks = [...(carried ? [] : playbooks.filter((p) => p !== name)), name];
        carried = false;
      }
    }
  }
  const startedBy =
    starts.has("명령") ? "명령"
    : starts.has("프롬프트") && (openedBody || playbooks.length) ? "프롬프트"
    : openedBody && playbooks.length ? "파일을 엶"
    : undefined;
  return { startedBy, playbooks, carried };
}

// 깔린 pstack 의 poteto-mode 폴더. 설치 기록을 읽지 못하거나 폴더가 없으면 undefined.
function modeDir() {
  try {
    const home = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude");
    const { plugins } = JSON.parse(fs.readFileSync(path.join(home, "plugins", "installed_plugins.json"), "utf8"));
    const dir = path.join(Object.entries(plugins).find(([name]) => name.startsWith("pstack@"))[1].find((r) => r.installPath).installPath, "skills", "poteto-mode");
    return fs.existsSync(dir) ? dir : undefined;
  } catch {
    return undefined;
  }
}

export function renderMode({ startedBy, playbooks, carried }) {
  const dir = modeDir();
  const folder = dir ?? "pstack 설치 폴더의 skills/poteto-mode";
  // 연 뒤에 pstack 이 바뀌어 없어진 절차 파일은 뺀다(0.15.51 에는 orchestrate.md 가 없다)
  const recent = playbooks.filter((name) => !dir || fs.existsSync(path.join(dir, "playbooks", `${name}.md`))).slice(-PLAYBOOKS).toReversed();
  return cut([
    "이 세션은 poteto-mode 로 일해 왔습니다. 하던 일이 남아 있으면 이어 가기 전에 아래 파일을 다시 열고, 할 일 목록을 그 절차의 단계로 다시 세웁니다. 일이 끝났으면 열지 않습니다.",
    startedBy === "명령"
      ? "- 본문(SKILL.md)은 Claude Code 가 다시 실어 줍니다. 보이지 않거나 끝이 잘렸을 때만 절차 파일 폴더의 위 폴더에서 다시 엽니다."
      : `- 본문: ${path.join(folder, "SKILL.md")}`,
    ...(recent.length
      ? [
          ...(carried ? ["- 새 명령이나 새 프롬프트를 받은 뒤에 연 절차 파일은 아직 기록에 없습니다. 아래는 앞선 일에서 연 것이니, 지금 일과 맞지 않으면 본문의 Playbooks 목록에서 맞는 절차를 고르고 같은 폴더에서 엽니다."] : []),
          ...recent.map((name) => `- 절차 파일: ${path.join(folder, "playbooks", `${name}.md`)}`),
        ]
      : [`- 연 절차 파일이 기록에 없거나 지금 깔린 pstack 에 없습니다. 본문의 Playbooks 목록에서 맞는 절차를 고르고 이 폴더에서 엽니다: ${path.join(folder, "playbooks")}`]),
  ].join("\n"), LIMITS.mode);
}

// 여기서 난 오류는 질문과 답을 다시 보이는 일을 막지 않는다.
function modeNote(lines) {
  try {
    const mode = collectMode(lines);
    return mode.startedBy ? renderMode(mode) : undefined;
  } catch {
    return undefined;
  }
}

export function decide(input) {
  if (input?.source !== "compact" || typeof input.transcript_path !== "string") return undefined;
  const lines = fs.readFileSync(input.transcript_path, "utf8").split("\n");
  const pairs = collectPairs(lines).slice(-RECENT);
  // 담당(하위 에이전트)이 압축될 때도 이 훅이 돌고, 그때 받는 기록은 메인 세션의 것이다. 메인의 절차는 담당의 일이 아니다.
  const mode = input.agent_id ? undefined : modeNote(lines);
  if (!pairs.length && !mode) return undefined;
  return {
    systemMessage: [
      pairs.length && `압축 뒤 최근 질문과 답 ${pairs.length}건을 다시 보였습니다.`,
      mode && "poteto-mode 에서 다시 열 파일을 알렸습니다.",
    ].filter(Boolean).join(" "),
    hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: [mode, pairs.length && render(pairs)].filter(Boolean).join("\n\n") },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const out = decide(JSON.parse(fs.readFileSync(0, "utf8")));
    if (out) process.stdout.write(JSON.stringify(out));
  } catch {
    // 입력이 깨졌거나 기록을 읽지 못하면 아무것도 내지 않는다.
  }
}
