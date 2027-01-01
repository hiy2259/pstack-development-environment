#!/usr/bin/env node
/**
 * PreToolUse(Agent|SubagentHandback) — 담당(서브에이전트)이 하위 에이전트의 결과를 버리고 끝나는 두 길을 막는다.
 *
 * Agent: 이름을 붙인 하위 에이전트는 팀원이 되어, 띄운 담당이 결과를 기다리지 않고 곧바로 끝나며 결과는 메인으로 간다
 * (Claude Code 2.1.336 관찰, 2026-12-04). 이름 없이 띄우면 담당의 자식으로 세어져, 담당이 하위 보고를 받을 때까지 끝나지 않는다.
 * 한 메시지에서 SubagentHandback 뒤에 부른 Agent 는 보고가 전달된 뒤에 자식을 띄워, 그 결과를 받을 곳이 없다.
 * SubagentHandback 의 훅이 돌 때는 뒤의 Agent 호출 줄이 아직 기록에 없으므로 Agent 의 훅에서 막는다.
 * SubagentHandback: 자식의 결과가 오기 전에 handback 을 부르면 담당이 그 자리에서 끝나고, 뒤에 온 결과는 담당에 닿지 않는다.
 * 자식이 아직 결과를 낼지는 담당 자신의 기록(subagents/agent-<agent_id>.jsonl)을 차례대로 읽어 자식마다 마지막 사건으로 정한다.
 * meta.json 의 finished 는 자식이 손자나 셸을 기다리며 턴을 끝내도 붙고, 같은 메시지의 Agent 호출보다 늦게 생겨 쓰지 않는다.
 * 담당은 자식을 TaskStop 으로 멈출 수 없으므로(「agent … cannot stop it」), 끝내 보고하지 않는 자식은 표시를 달고 보고하게 한다.
 * 표시는 결과가 올 자식마다 마지막 소식이 QUIET_MS 이상 앞설 때만 받는다. 실시간 확인에서 haiku 담당 둘이 거절 뒤 약 40초 만에
 * 표시를 달았고, 한쪽은 자식의 결과가 4초 뒤에 와서 버려졌다.
 * 훅 입력의 agent_id 는 서브에이전트 안에서 부를 때만 붙으므로 메인 스레드의 호출은 막지 않는다.
 * 기록을 찾지 못하거나 어떤 오류가 나도 도구 흐름을 막지 않도록 아무것도 출력하지 않고 exit 0 으로 끝낸다.
 */
import fs from "node:fs";
import path from "node:path";

const NAMED_SPAWN_REASON = [
  "담당(서브에이전트) 안에서 name 을 붙여 띄운 하위 에이전트는 팀원이 된다.",
  "그러면 담당이 그 결과를 기다리지 못하고 먼저 끝나며, 하위 에이전트의 결과는 담당이 아니라 메인으로 간다.",
  "name 을 빼고 같은 Agent 호출을 다시 부른다.",
  "띄운 하위 에이전트에게 이어서 지시할 일이 있으면 Agent 결과에 나온 agentId 로 SendMessage 를 보낸다.",
].join(" ");

const AFTER_HANDBACK_REASON = [
  "이 Agent 호출은 같은 메시지에서 먼저 부른 SubagentHandback 뒤에 왔다.",
  "그 보고가 전달되었으면 담당은 이미 보고를 마쳐서, 지금 띄우는 하위 에이전트의 결과를 받을 곳이 없다.",
  "하위 에이전트가 필요하면 보고하기 전에 Agent 를 따로 부르고, 그 결과를 받은 뒤에 보고한다.",
  "SubagentHandback 이 거절되었으면 거절 글대로 처리하고, 이 Agent 호출은 SubagentHandback 이 없는 다음 메시지에서 다시 부른다.",
].join(" ");

const NO_CHILD_RESULT = "[하위 결과 없이 보고]";
const QUIET_MS = 30 * 60 * 1000;
const minutes = (ms) => Math.ceil(ms / 60000);

const isText = (v) => typeof v === "string" && v.trim() !== "";

function namedSpawn(input) {
  return isText(input.tool_input?.name) ? NAMED_SPAWN_REASON : null;
}

// 훅 입력의 transcript_path 는 메인 기록 <프로젝트>/<세션>.jsonl 이고, 담당의 기록은 <프로젝트>/<세션>/subagents/agent-<id>.jsonl 이다.
function agentTranscript(input) {
  const sid = String(input.session_id ?? "");
  const tp = String(input.transcript_path ?? "");
  if (!sid || !tp || !/^[\w-]+$/.test(input.agent_id)) return null;
  const marker = `${path.sep}${sid}${path.sep}subagents${path.sep}`;
  const sessionDir = tp.includes(marker) ? tp.slice(0, tp.indexOf(marker) + sid.length + 1) : path.join(path.dirname(tp), sid);
  return path.join(sessionDir, "subagents", `agent-${input.agent_id}.jsonl`);
}

const textOf = (content) =>
  typeof content === "string" ? content
    : Array.isArray(content) ? content.filter((b) => b?.type === "text").map((b) => String(b.text ?? "")).join("\n")
    : "";

// 「is waiting on its own background work」 같은 다른 알림은 자식의 상태를 바꾸지 않는다.
// hand-back 뒤에 이 알림이 와도 hand-back 으로 받은 결과는 이미 담당에게 있다.
// summary 는 「Agent "<설명>" <끝맺음>」이고 설명 안의 큰따옴표는 그대로 오므로, 끝맺음은 글의 끝에서만 읽는다.
// Claude Code 도 끝난 알림을 「" finished」로 끝나는지로 가린다. 실패와 강제 종료는 status 로 온다.
const noticeEndsChild = (status, summary) =>
  status === "failed" || status === "killed" || summary.endsWith('" finished');

const NOTICE = /<task-notification>\s*<task-id>([^<]+)<\/task-id>([\s\S]*?)<\/task-notification>/g;
// Claude Code 는 hand-back 틀 위에 들여 쓴 안내 줄(다른 사람이 쓴 Artifact 를 읽은 자식 등)을 붙이기도 한다.
// 틀은 맨 앞 칸에 있을 때만 받는다. 보고 본문은 줄마다 들여 쓰이므로 본문 안의 틀은 맨 앞 칸에 올 수 없다.
const MESSAGE = /<agent-message from="([^"]+)">\n(?: [^\n]*\n)*(\[Subagent hand-back\])?/g;

// 담당이 띄운 자식 가운데 아직 결과가 올 것과 그 마지막 소식의 시각(last).
// 결과를 기다리는 Agent 호출은 자식 id 가 없어도 세고, 표시를 받지 않도록 last 를 끝없이 뒤로 둔다.
function pendingChildren(lines) {
  const calls = new Map();
  const children = new Map();
  // 자식 id 에 대한 소식. 시각은 줄 차례가 아니라 가장 늦은 것을 남기고, 읽지 못한 시각(NaN)은 버린다.
  // pending 을 주면 상태도 바꾼다.
  const hear = (id, t, pending) => {
    const c = children.get(id);
    if (!c) return;
    if (t > c.last) c.last = t;
    if (pending !== undefined) c.pending = pending;
  };
  for (const line of lines) {
    let e;
    try { e = JSON.parse(line); } catch { continue; }
    const t = Date.parse(e?.timestamp);
    const content = e?.message?.content;
    if (e?.type === "assistant" && Array.isArray(content)) {
      for (const b of content) if (b?.type === "tool_use" && (b.name === "Agent" || b.name === "SendMessage")) calls.set(b.id, { name: b.name, input: b.input, t });
      continue;
    }
    if (e?.type === "user" && Array.isArray(content)) {
      for (const b of content) {
        const call = b?.type === "tool_result" && calls.get(b.tool_use_id);
        if (!call) continue;
        calls.delete(b.tool_use_id);
        const text = textOf(b.content);
        // 갈래(fork) 기록은 띄운 쪽의 기록을 물려받아 시작하므로, 갈래가 시작된 줄 앞의 자식은 갈래의 자식이 아니다.
        if (call.name === "Agent" && text.startsWith("Fork started")) { calls.clear(); children.clear(); continue; }
        if (b.is_error === true) continue;
        const id = /^Async agent launched successfully[\s\S]*?\bagentId: ([\w-]+)/.exec(text)?.[1];
        if (call.name === "Agent" && id) {
          children.set(id, { id, description: call.input?.description, pending: true, last: -Infinity });
          hear(id, t);
        }
        if (call.name === "SendMessage" && /"success"\s*:\s*true/.test(text)) hear(call.input?.to, t, true);
      }
    }
    const text = e?.type === "user" ? textOf(content)
      : e?.type === "attachment" && e.attachment?.type === "queued_command" ? textOf(e.attachment.prompt)
      : "";
    for (const [, id, body] of text.matchAll(NOTICE)) {
      const ends = noticeEndsChild(/<status>([^<]*)<\/status>/.exec(body)?.[1], /<summary>([^<]*)<\/summary>/.exec(body)?.[1] ?? "");
      hear(id.trim(), t, ends ? false : undefined);
    }
    for (const [, id, handback] of text.matchAll(MESSAGE)) hear(id, t, handback ? false : undefined);
  }
  // 같은 메시지에서 SendMessage 뒤에 부른 handback 의 훅이 돌 때는 SendMessage 의 결과가 아직 기록에 없을 수 있다.
  // 결과가 없는 SendMessage 는 받는 자식을 다시 깨운 것으로 센다. 실패했다면 다음 handback 에서 그 결과로 바로잡힌다.
  for (const c of calls.values()) if (c.name === "SendMessage") hear(c.input?.to, c.t, true);
  const waiting = [...calls.values()].filter((c) => c.name === "Agent").map((c) => ({ id: null, description: c.input?.description, last: Infinity }));
  return [...[...children.values()].filter((c) => c.pending), ...waiting];
}

function handbackWithPendingChildren(input) {
  const file = agentTranscript(input);
  if (!file) return null;
  const pending = pendingChildren(fs.readFileSync(file, "utf8").split("\n"));
  if (pending.length === 0) return null;
  const waitMs = Math.max(...pending.map((c) => c.last + QUIET_MS - Date.now()));
  const marked = String(input.tool_input?.message ?? "").includes(NO_CHILD_RESULT);
  if (marked && waitMs <= 0) return null;
  const list = pending
    .map((c) => `「${isText(c.description) ? c.description.trim() : "설명 없음"}」(${c.id ?? "띄우는 중"})`)
    .join(", ");
  const when = waitMs === Infinity ? "띄우는 중인 하위 에이전트는 띄운 결과가 온 때부터 센다."
    : waitMs > 0 ? `지금부터 ${minutes(waitMs)}분 뒤에 받아들인다.`
    : "지금은 받아들인다.";
  return [
    marked ? `보고에 ${NO_CHILD_RESULT} 가 있지만 아래 (3)의 조건을 채우지 못해 받아들이지 않는다.` : "",
    `아직 결과가 오지 않은 하위 에이전트가 ${pending.length}개 있다(${list}).`,
    "지금 SubagentHandback 으로 보고하면 담당이 그 자리에서 끝나고, 뒤에 오는 하위 에이전트의 결과는 담당에게 닿지 않는다.",
    "다음 차례로 처리한다.",
    "(1) 보고하지 말고 글로 턴을 끝내 기다린다. 하위 에이전트가 보고하면 Claude Code 가 담당을 다시 깨운다.",
    "(2) Claude Code 가 곧바로 다시 보고하라고 재촉하면 Bash 의 run_in_background 를 true 로 두고 sleep 120 을 돌린 뒤 글로 턴을 끝낸다.",
    "포그라운드 sleep 은 Claude Code 가 막는다.",
    "자기 백그라운드 작업이 돌고 있는 담당은 재촉받지 않고 기다리다가, 하위 에이전트가 보고하면 깨어난다.",
    "깨어났는데 결과가 아직 없으면 (2)를 되풀이한다.",
    "보고한 뒤에 남은 sleep 알림으로 깨어나도 다시 보고하지 않는다.",
    "하위 에이전트에게 결과를 서둘러 보고하라고 보내지 않는다.",
    "그런 메시지를 받은 하위 에이전트는 미완성 보고로 먼저 끝나고, 진짜 결과는 나중에 담당이 아니라 메인으로 샌다.",
    `(3) 하위 에이전트가 실패했거나 끝내 보고하지 않으면 보고 맨 앞에 ${NO_CHILD_RESULT} 와 빠진 하위 에이전트의 설명을 적어 SubagentHandback 을 부른다.`,
    `이 표시는 남은 하위 에이전트마다 마지막 소식(띄운 결과, 주고받은 메시지, 알림)이 ${minutes(QUIET_MS)}분 이상 없을 때만 받아들인다.`,
    when,
  ].filter(Boolean).join(" ");
}

// 지금 Agent 호출(tool_use_id)과 같은 메시지(message.id)에서 앞서 부른 SubagentHandback 이 있으면 막는다.
// 그 handback 의 결과 줄은 이 훅이 돌 때 아직 기록에 없을 수 있어서, 거절되었다는 결과가 보일 때만 통과시킨다.
function agentAfterHandback(input) {
  const file = agentTranscript(input);
  if (!file || !isText(input.tool_use_id)) return null;
  const handbacks = new Map();
  const refused = new Set();
  let before = null;
  for (const line of fs.readFileSync(file, "utf8").split("\n")) {
    let e;
    try { e = JSON.parse(line); } catch { continue; }
    const content = e?.message?.content;
    if (!Array.isArray(content)) continue;
    if (e.type === "assistant" && isText(e.message.id)) {
      const seen = handbacks.get(e.message.id) ?? [];
      for (const b of content) {
        if (b?.type !== "tool_use") continue;
        if (b.id === input.tool_use_id) before ??= [...seen];
        else if (b.name === "SubagentHandback") seen.push(b.id);
      }
      handbacks.set(e.message.id, seen);
    }
    if (e.type === "user") for (const b of content) if (b?.type === "tool_result" && b.is_error === true) refused.add(b.tool_use_id);
  }
  return before?.some((id) => !refused.has(id)) ? AFTER_HANDBACK_REASON : null;
}

const CHECKS = new Map([
  ["Agent", (input) => namedSpawn(input) ?? agentAfterHandback(input)],
  ["SubagentHandback", handbackWithPendingChildren],
]);

let reason = null;
try {
  const input = JSON.parse(fs.readFileSync(0, "utf8"));
  const check = CHECKS.get(input?.tool_name);
  if (check && isText(input.agent_id)) reason = check(input);
} catch { process.exit(0); }
if (!reason) process.exit(0);

// 파이프로 가는 stdout 은 비동기라, 다 쓴 뒤에 끝내야 JSON 이 잘리지 않는다.
process.stdout.write(JSON.stringify({
  hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason },
}), () => process.exit(0));
