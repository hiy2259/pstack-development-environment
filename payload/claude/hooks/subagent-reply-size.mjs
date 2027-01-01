#!/usr/bin/env node
/**
 * PreToolUse(SubagentHandback), SubagentStop — 서브에이전트의 긴 회신을 막아 부른 쪽 컨텍스트를 지킨다.
 *
 * 담당의 회신은 부른 쪽 컨텍스트에 그대로 들어가서, 2026-12-04 한 세션의 메인은 압축 뒤에도 57%까지 찼다.
 * 규칙(rules/pstack-prompt.md, 자세한 형식은 guides/pstack-prompt.md 1.1절)은 전체 보고를 파일로 쓰고 회신은 요약과 경로만 보내게 정했고, 이 훅이 그 약속을 강제한다.
 * 회신은 두 길로 온다. auto 권한 모드의 담당은 SubagentHandback 호출로만 보고가 전달되고, 그 밖의 담당은 마지막 글이 전달된다.
 * 어떤 오류에서도 막지 않는다. 훅이 깨져 담당이 보고를 못 내는 것이 긴 회신보다 더 나쁘다.
 * 시험: 이 설치기의 저장소에서 node --test tests/hooks/subagent-reply-size.test.mjs (설치되지 않는다)
 */
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

// 10줄 안의 요약과 경로 몇 개. 한국어 10줄은 1,000~1,500자 안팎이다.
export const LIMIT = 2000;

// 파일을 쓸 수 없거나(Write 도구가 없다) 회신 자체가 결과물인 종류.
export const EXEMPT_TYPES = new Set([
  "Explore",
  "Plan",
  "claude-code-guide",
  "web-fetch",
  "statusline-setup",
]);

// 워크플로 담당의 회신은 모델 컨텍스트가 아니라 워크플로 스크립트가 받는다. Claude Code 는 그 기록을 subagents/workflows/ 아래에 둔다.
const WORKFLOW_DIR = `${path.sep}subagents${path.sep}workflows${path.sep}`;

// Claude Code 가 last_assistant_message 를 만드는 방식과 같게, 마지막 assistant 줄의 text 만 잇는다.
// 그 줄이 SubagentHandback 같은 도구 호출이면 text 가 없으므로, 앞의 오래된 글을 회신으로 잘못 읽지 않는다.
function lastAssistantText(transcriptPath) {
  if (!transcriptPath) return undefined;
  const lines = fs.readFileSync(transcriptPath, "utf8").split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i].includes('"assistant"')) continue;
    const entry = JSON.parse(lines[i]);
    if (entry.type !== "assistant") continue;
    const content = entry.message?.content;
    if (!Array.isArray(content)) return undefined;
    return content.filter((b) => b.type === "text").map((b) => b.text).join(" ").trim() || undefined;
  }
  return undefined;
}

const EVENTS = {
  PreToolUse: {
    reply: (input) => (input.tool_name === "SubagentHandback" ? input.tool_input?.message : undefined),
    block: (reason) => ({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason } }),
  },
  SubagentStop: {
    // stop_hook_active 는 이미 Stop 훅에 막혀 이어 가는 중이라는 뜻이다. 다시 막으면 같은 담당이 끝나지 못한다.
    reply: (input) => {
      if (input.stop_hook_active === true || String(input.agent_transcript_path ?? "").includes(WORKFLOW_DIR)) return undefined;
      return input.last_assistant_message ?? lastAssistantText(input.agent_transcript_path);
    },
    block: (reason) => ({ decision: "block", reason }),
  },
};

export function blockReason(length) {
  return [
    `[subagent-reply-size] 회신이 ${length.toLocaleString("en-US")}자로 한도 ${LIMIT.toLocaleString("en-US")}자를 넘어 막았다. 회신은 부른 쪽의 컨텍스트에 그대로 들어간다.`,
    "전체 보고를 파일로 쓴다. 지시문이 정한 보고 파일이 있으면 그 경로에, 없으면 세션 스크래치 폴더에 쓴다.",
    "그 뒤 10줄 안의 요약과 그 파일의 절대 경로만 담아 다시 보낸다.",
    "파일을 쓸 도구가 없거나 쓰기가 거절되면 요점만 골라 한도 안으로 줄여 보낸다.",
  ].join(" ");
}

export function decide(input) {
  const event = EVENTS[input?.hook_event_name];
  if (!event || !input.agent_id || EXEMPT_TYPES.has(input.agent_type)) return undefined;
  const reply = event.reply(input);
  if (typeof reply !== "string") return undefined;
  const length = [...reply].length;
  return length > LIMIT ? event.block(blockReason(length)) : undefined;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const out = decide(JSON.parse(fs.readFileSync(0, "utf8")));
    if (out) process.stdout.write(JSON.stringify(out));
  } catch {
    // 입력이 깨졌거나 기록을 읽지 못하면 통과시킨다.
  }
}
