#!/usr/bin/env node
/**
 * PreToolUse(Agent) — 서브에이전트의 모델과 effort 를 역할 정책대로 정한다.
 *
 * 사용자가 2026-12-21 에 정했다. 원칙은 「판단의 무게로 나눈다」, 값은 역할별 표, 역할 줄이 없으면 막는다.
 * 값은 settings.json 처럼 두 겹이다. 전역 설정 ~/.claude/policy/agent-roles.json 위에 프로젝트 설정
 * <프로젝트>/.claude/agent-roles.json(있으면)을 겹친다. 프로젝트 설정은 적은 역할만 덮고, 새 역할을 더할 수 있다.
 * 검증 역할(protected)은 프로젝트에서 낮출 수 없다. 겹쳐 쓰는 규칙은 helpers/agent_policy.py 의 merge 와 같다(시험으로 맞춤).
 * - 지시문 앞쪽(처음 15줄)의 `역할: <이름>` 줄을 읽어, 그 역할의 model·effort 를 updatedInput 으로 바꿔 넣는다.
 *   호출의 effort 가 역할이 허락한 값 가운데 하나면 그대로 두고, 아니면 첫 값으로 바꾼다. 역할에 effort 가 없으면 지운다.
 *   `올림: <까닭>` 줄이 있으면 모델을 한 단계 올린다(haiku → sonnet → opus). effort max 는 `max 지시:` 줄이 있을 때만 둔다.
 * - 역할 줄이 없거나 정책에 없는 이름이면 막고, 거절 글에 역할 목록을 보인다.
 * - pstack 담당(`pstack:` 종류)은 역할 줄이 없으면 pstack-models.md(전역 정책에서 만든 사본)대로 띄우므로 바꾸지 않고,
 *   전역 정책에 없는 조합과 model 이 없는 호출만 막는다. model 이 없으면 담당 정의의 model 줄이 쓰이는데, pstack 0.15.51 의
 *   poteto-agent 에는 Cursor 전용 이름이 적혀 있다. 어느 역할의 일인지 훅은 모르므로 값을 넣지 않고 부른 쪽이 고르게 한다.
 *   역할 줄을 적으면 다른 담당과 같이 그 역할의 값(프로젝트 설정 포함)으로 바꾼다.
 * - 도구형 담당(정책의 passthrough_types)과 claude -p 세션(CLAUDE_CODE_ENTRYPOINT 가 sdk 로 시작)은 건드리지 않는다.
 * 2026-12-21 시험에서 이 PC 의 Claude Code 2.1.353 이 updatedInput 의 model·effort 를 실제로 따랐다.
 * 전역 정책 파일이 없거나 입력을 읽지 못하는 등 오류가 나면 도구 흐름을 막지 않도록 아무것도 출력하지 않고 exit 0 으로 끝낸다.
 * 프로젝트 설정을 읽지 못하면 전역 값만 쓰고 그 사실을 까닭 글에 적는다.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const HOME = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude");
const POLICY = process.env.AGENT_ROLE_POLICY || path.join(HOME, "policy", "agent-roles.json");
const HEAD_LINES = 15;
export const MODELS = ["haiku", "sonnet", "opus"];
export const EFFORTS = ["low", "medium", "high", "xhigh"];
const RULE = "~/.claude/rules/agent-roles.md";

const lineOf = (label) => new RegExp(`^[ \\t]*(?:[-*][ \\t]*)?${label}[ \\t]*:[ \\t]*(.*?)[ \\t]*$`, "m");
const ROLE_LINE = lineOf("역할");

/** claude-opus-5-5 같은 전체 이름도 opus 로 읽는다. 모르는 이름은 그대로 돌려준다. */
export function family(model) {
  const m = String(model || "").toLowerCase();
  for (const f of ["opus", "sonnet", "haiku", "fable"]) if (m.includes(f)) return f;
  return m;
}

function head(prompt) {
  return String(prompt || "").split("\n").slice(0, HEAD_LINES).join("\n");
}

function hasLine(prompt, label) {
  const m = head(prompt).match(lineOf(label));
  return Boolean(m && m[1]);
}

/** effort 목록의 가장 낮은 단계. 비어 있으면(기본값) 가장 낮게 본다. */
const effortRank = (list) => (list && list.length ? Math.min(...list.map((e) => EFFORTS.indexOf(e))) : -1);
const lowerThan = (a, b) => MODELS.indexOf(a.model) < MODELS.indexOf(b.model) || effortRank(a.effort) < effortRank(b.effort);

/** 전역 역할 위에 프로젝트 역할을 겹친다. 돌려주는 값: { roles, notes }. roles 의 source 는 「전역」 또는 「프로젝트」. */
export function merge(policy, project) {
  const roles = policy.roles.map((r) => ({ ...r, source: "전역" }));
  const notes = [];
  if (!project) return { roles, notes };
  if (!Array.isArray(project.roles)) return { roles, notes: ["프로젝트 설정에 roles 목록이 없어 전역 값만 씀"] };
  for (const pr of project.roles) {
    const name = String((pr && pr.name) || "").trim();
    if (!name) { notes.push("이름 없는 역할을 건너뜀"); continue; }
    if (pr.model !== undefined && !MODELS.includes(pr.model)) {
      notes.push(`「${name}」의 모델 ${pr.model} 은 ${MODELS.join("·")} 가 아니라서 건너뜀`); continue;
    }
    if (pr.effort !== undefined && (!Array.isArray(pr.effort) || pr.effort.some((e) => !EFFORTS.includes(e)))) {
      notes.push(`「${name}」의 effort 는 ${EFFORTS.join("·")} 가운데에서 목록으로 적어야 해서 건너뜀(max 는 「max 지시:」 줄로만 씀)`); continue;
    }
    const i = roles.findIndex((r) => r.name === name);
    if (i < 0) {
      if (!pr.model) { notes.push(`새 역할 「${name}」에 모델이 없어 건너뜀`); continue; }
      roles.push({ name, does: String(pr.does || ""), model: pr.model, effort: pr.effort || [], source: "프로젝트" });
      continue;
    }
    const g = roles[i];
    const next = { ...g, model: pr.model ?? g.model, effort: pr.effort ?? g.effort, source: "프로젝트" };
    if (g.protected && lowerThan(next, g)) { notes.push(`검증 역할 「${name}」은 프로젝트에서 낮출 수 없어 전역 값을 씀`); continue; }
    roles[i] = next;
  }
  return { roles, notes };
}

/** 프로젝트 설정 파일 경로. CLAUDE_PROJECT_DIR 이 있으면 그 폴더만, 없으면 cwd 에서 홈 폴더 앞까지 올라가며 찾는다. */
export function projectFile(input, env, policy) {
  const rel = policy.project_file || ".claude/agent-roles.json";
  const home = path.resolve(env.HOME || os.homedir());
  const dirs = [];
  if (env.CLAUDE_PROJECT_DIR) dirs.push(path.resolve(env.CLAUDE_PROJECT_DIR));
  else {
    let d = input && input.cwd ? path.resolve(input.cwd) : "";
    while (d && d !== home && d !== path.dirname(d)) { dirs.push(d); d = path.dirname(d); }
  }
  for (const d of dirs) {
    if (d === home) continue;
    const p = path.join(d, rel);
    if (fs.existsSync(p)) return p;
  }
  return "";
}

function loadProject(input, env, policy) {
  const file = projectFile(input, env, policy);
  if (!file) return { file: "", project: null, error: "" };
  try { return { file, project: JSON.parse(fs.readFileSync(file, "utf8")), error: "" }; }
  catch (e) { return { file, project: null, error: `프로젝트 설정 ${file} 을 읽지 못해 전역 값만 씀(${e.message})` }; }
}

/** pstack 담당에 허락한 (모델, effort) 조합. pstack-models.md 가 전역 정책에서 나오므로 전역 역할만 본다. */
function pstackCombos(policy) {
  const combos = new Set();
  for (const r of policy.roles) {
    for (const efforts of Object.values(r.pstack || {})) {
      const list = efforts || r.effort;
      if (!list.length) combos.add(`${r.model} `);
      for (const e of list) combos.add(`${r.model} ${e}`);
    }
  }
  return combos;
}

/**
 * 돌려주는 값: null(손대지 않음), { deny: 까닭 }, { update: 새 tool_input, reason }.
 */
export function decide(input, policy, env = process.env) {
  if (!input || input.tool_name !== "Agent" || !policy) return null;
  if (String(env.CLAUDE_CODE_ENTRYPOINT || "").startsWith(policy.skip_entrypoint_prefix || "sdk")) return null;
  const ti = input.tool_input || {};
  const type = String(ti.subagent_type || "");
  if ((policy.passthrough_types || []).includes(type)) return null;
  const who = input.agent_id ? "담당(서브에이전트) 안에서 부른 " : "";
  const maxOk = hasLine(ti.prompt, (policy.max_directive || "max 지시:").replace(/:$/, ""));
  const roleMatch = head(ti.prompt).match(ROLE_LINE);
  const roleName = roleMatch ? roleMatch[1].replace(/^[`「"']+|[`」"'.。]+$/g, "").trim() : "";

  if (!roleName && type.startsWith(policy.pstack_type_prefix || "pstack:")) {
    if (ti.effort === "max" && !maxOk) {
      return { deny: `${who}pstack 담당을 effort max 로 띄우려 했다. max 는 사용자가 지시했을 때만 쓴다(${RULE}). ` +
        "사용자 지시가 있으면 지시문에 「max 지시: <사용자 원문>」 줄을 더해 다시 부르고, 없으면 pstack-models.md 의 값으로 부른다." };
    }
    const combos = pstackCombos(policy);
    const allowed = `허락한 조합: ${[...combos].map((c) => c.trim()).join(", ")}.`;
    if (!ti.model) {
      return { deny: `${who}pstack 담당을 model 없이 띄우려 했다. 이대로면 담당 정의에 적힌 이름이나 세션의 모델로 돌아 역할 정책을 벗어난다(${RULE}). ` +
        `~/.claude/rules/pstack-models.md 에서 맡길 일의 값을 골라 model 과 effort 를 적어 다시 부른다. 지시문에 「역할: <이름>」 줄을 더해도 된다. ${allowed}` };
    }
    if (ti.effort === "max") return null;
    const combo = `${family(ti.model)} ${ti.effort || ""}`;
    if (combos.has(combo) || (!ti.effort && [...combos].some((c) => c.startsWith(`${family(ti.model)} `)))) return null;
    return { deny: `${who}pstack 담당의 모델과 effort(${combo.trim()})가 역할 정책에 없다(${RULE}). ` +
      `~/.claude/rules/pstack-models.md 의 값으로 다시 부른다. ${allowed}` };
  }

  const { file, project, error } = loadProject(input, env, policy);
  const { roles, notes } = merge(policy, project);
  if (error) notes.unshift(error);
  const list = roles.map((r) => r.name).join(", ");
  const noteText = notes.length ? ` 프로젝트 설정 알림: ${notes.join("; ")}.` : "";

  if (!roleName) {
    return { deny: `${who}담당을 띄우는 지시문에 「역할:」 줄이 없다. 지시문의 처음 15줄 안에 「역할: <이름>」 줄을 더해 다시 부른다(스킬이 정한 첫 줄이 있으면 그다음 줄에). ` +
      `모델과 effort 는 훅이 역할 정책대로 넣으므로 적지 않아도 된다(${RULE}). 역할: ${list}. ` +
      `어디에도 맞지 않으면 「역할: 정해지지 않은 일」로 띄우고, 정책에 역할을 더하자고 사용자에게 제안한다.${noteText}` };
  }
  const role = roles.find((r) => r.name === roleName);
  if (!role) {
    return { deny: `${who}「역할: ${roleName}」은 역할 정책에 없는 이름이다(${RULE}). 아래 이름 하나를 그대로 적어 다시 부른다. ` +
      `역할: ${list}.${noteText}` };
  }

  let model = role.model;
  const bumped = hasLine(ti.prompt, "올림");
  if (bumped) {
    const i = MODELS.indexOf(model);
    if (i >= 0 && i < MODELS.length - 1) model = MODELS[i + 1];
  }
  let effort;
  if (ti.effort === "max" && maxOk) effort = "max";
  else if (role.effort.length) effort = role.effort.includes(ti.effort) ? ti.effort : role.effort[0];

  const next = { ...ti, model };
  if (effort) next.effort = effort; else delete next.effort;
  if (next.model === ti.model && next.effort === ti.effort) return null;
  const from = role.source === "프로젝트" ? ` (프로젝트 설정 ${file})` : "";
  const reason = `역할 정책(${RULE}): 「${role.name}」${bumped ? "(올림)" : ""} → ${model}${effort ? ` ${effort}` : ""}${from}${noteText}`;
  return { update: next, reason };
}

function main() {
  let input;
  let policy;
  try { input = JSON.parse(fs.readFileSync(0, "utf8")); } catch { return; }
  try { policy = JSON.parse(fs.readFileSync(POLICY, "utf8")); } catch { return; }
  let out = null;
  try { out = decide(input, policy); } catch { return; }
  if (!out) return;
  const h = { hookEventName: "PreToolUse" };
  if (out.deny) Object.assign(h, { permissionDecision: "deny", permissionDecisionReason: out.deny });
  else Object.assign(h, { permissionDecision: "allow", permissionDecisionReason: out.reason, updatedInput: out.update });
  process.stdout.write(JSON.stringify({ hookSpecificOutput: h }));
}

// 시험이 merge 를 가져다 쓸 때는 돌리지 않는다.
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) main();
