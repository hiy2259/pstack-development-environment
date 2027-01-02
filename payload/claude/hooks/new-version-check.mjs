#!/usr/bin/env node
/**
 * SessionStart 훅. 개발 환경의 새 버전이 나왔으면 바뀐 내용을 한두 줄로 알린다. 바꾸지는 않는다.
 *
 * 원격 저장소의 releases.json 하나를 하루에 한 번 읽는다. 나간 버전의 목록이고 새 것이 맨 앞이다.
 *   [{"content": VERSION 의 내용, "date": "2026-12-31", "changes": ["바뀐 내용", …], "required": 꼭 받아야 하는지}, …]
 * 설치한 버전(.devkit-setup/installed.json)을 이 목록에서 찾아, 그 뒤에 나온 것이 있으면 새 버전이 있는 것이다.
 * 목록을 함께 보내므로 버전을 건너뛰어도 그 사이에 나온 「꼭 받아야 하는 업데이트」를 놓치지 않는다.
 *
 * - 확인한 때와 받은 목록은 설정 폴더의 devkit/update-check.json 에 둔다. 꼭 받아야 하는 업데이트는 이 목록을 보고 받을 때까지 세션을 열 때마다 알린다.
 * - 3초 안에 읽지 못하거나 모양이 다르면 아무것도 알리지 않고, 한 시간이 지난 뒤에 여는 세션에서 다시 읽는다.
 * - 보내는 것은 파일을 읽는 요청 하나다. PC 나 사용자를 알 수 있는 값은 보내지 않는다.
 * - 압축 직후(source 가 compact)에는 알리지 않는다.
 *
 * 설치기도 이 파일을 부른다. node new-version-check.mjs --since "<설치한 VERSION 의 글>" [목록의 자리]
 *   새 버전이 있으면 {"date", "required", "summary"} 를, 없으면 null 을 낸다. 목록을 읽지 못하면 종료 코드 1 이다.
 * DEVKIT_RELEASES 에 파일 경로나 주소를 주면 원격 대신 그것을 읽는다. 시험과 설치기의 verify 가 쓴다.
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REMOTE = "https://raw.githubusercontent.com/hiy2259/pstack-development-environment/HEAD/releases.json";
const UPDATE = "npx --allow-git=all github:hiy2259/pstack-development-environment update";
const LIMIT_MS = 3000;
const RETRY_MS = 60 * 60 * 1000;
const LONGEST = 200;   // 바뀐 내용 한 줄의 글자 수

const SELF = fileURLToPath(import.meta.url);
const HOME = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude");
const STATE = path.join(HOME, "devkit", "update-check.json");

// ── 나간 버전의 목록 ───────────────────────────────────────────

/** 목록의 모양을 확인한다. 다르면 오류를 낸다. 바뀐 내용은 화면과 모델에게 그대로 가므로 한 줄로 만들고 길이를 자른다. */
function check(releases) {
  if (!releases.length) throw new TypeError();
  return releases.map(({ content, date, changes, required }) => {
    if (typeof required !== "boolean") throw new TypeError();
    return { content: line(content), date: line(date), changes: changes.map(line), required };
  });
}

function line(text) {
  if (typeof text !== "string") throw new TypeError();
  return text.replace(/[\s\p{Cc}]+/gu, " ").trim().slice(0, LONGEST);
}

/** 목록을 읽는다. 읽지 못하거나 모양이 다르면 null 이다. 주소의 이름을 찾는 일이 멈추면 process.exit 도 그 일이 끝나기를 기다리므로,
 *  다른 프로세스에서 읽고 시간이 지나면 그 프로세스를 끝낸다. */
function read(source) {
  try {
    if (!/^https?:/.test(source)) return check(readJson(source));
    const done = spawnSync(process.execPath, [SELF, "--get", source], { encoding: "utf8", timeout: LIMIT_MS, killSignal: "SIGKILL", stdio: ["ignore", "pipe", "ignore"] });
    return check(JSON.parse(done.stdout));
  } catch { return null; }
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

async function get(url) {
  const answer = await fetch(url);
  if (!answer.ok) throw new Error(String(answer.status));
  process.stdout.write(await answer.text());
}

/** 설치한 버전 뒤에 나온 것을 모아 알릴 것 하나로 만든다. 없으면 null 이다. installed 는 VERSION 의 글이다. */
function news(releases, installed) {
  const [content, date] = ["내용", "날짜"].map((name) => new RegExp(`^${name}: (.+)$`, "m").exec(installed)?.[1] ?? "");
  const at = releases.findIndex((r) => r.content === content);
  // 목록에 없으면 올리기 전의 버전을 설치한 PC 다. 그 날짜부터 나온 것만 새 것으로 본다
  const fresh = at >= 0 ? releases.slice(0, at) : releases.filter((r) => r.date >= date);
  if (!fresh.length) return null;
  const changes = [...fresh.filter((r) => r.required), ...fresh.filter((r) => !r.required)].flatMap((r) => r.changes);
  const rest = changes.length > 2 ? [`그 밖에 ${changes.length - 2}가지`] : [];
  return { date: fresh[0].date, required: fresh.some((r) => r.required), summary: [...changes.slice(0, 2), ...rest].join(" / ") };
}

// ── 세션을 열 때 ───────────────────────────────────────────────

/** {"checked": 마지막으로 확인한 때, "ok": 그때 읽었는지, "releases": 마지막으로 읽은 목록}. 없거나 깨졌으면 확인한 적이 없는 것이다. */
function lastCheck() {
  try {
    const { checked, ok, releases } = readJson(STATE);
    return { checked: Number(checked), ok: ok === true, releases: releases.length ? check(releases) : [] };
  } catch { return { checked: 0, ok: false, releases: [] }; }
}

function isDue(state, now) {
  if (state.ok) return new Date(state.checked).toDateString() !== new Date(now).toDateString();
  return Math.abs(now - state.checked) >= RETRY_MS;
}

function save(state) {
  const temp = `${STATE}.${process.pid}`;
  try {
    fs.mkdirSync(path.dirname(STATE), { recursive: true });
    fs.writeFileSync(temp, JSON.stringify(state));
    fs.renameSync(temp, STATE);
  } catch { /* 적지 못하면 다음 세션에서 다시 확인한다 */ }
}

function onSessionStart() {
  let input = {};
  try { input = JSON.parse(fs.readFileSync(0, "utf8") || "{}"); } catch { /* 입력이 없어도 확인한다 */ }
  if (input.source === "compact") return;
  let installed;
  try { installed = readJson(path.join(HOME, ".devkit-setup", "installed.json")).version; } catch { return; }   // 이 설치기로 설치하지 않았다
  const now = Date.now();
  let state = lastCheck();
  const due = isDue(state, now);
  if (due) {
    const releases = read(process.env.DEVKIT_RELEASES || REMOTE);
    state = { checked: now, ok: releases !== null, releases: releases ?? state.releases };
    save(state);
  }
  const found = news(state.releases, installed);
  if (!found || !(found.required || (due && state.ok))) return;
  const what = found.required ? "꼭 받아야 하는 업데이트가" : "새 버전이";
  const text = `개발 환경의 ${what} 있습니다(${found.date}).${found.summary && ` 바뀐 내용: ${found.summary}`}`;
  process.stdout.write(JSON.stringify({
    systemMessage: `${text}\n받으려면 열려 있는 Claude Code 세션을 닫고 터미널에서 실행하세요: ${UPDATE}`,
    hookSpecificOutput: {
      hookEventName: "SessionStart",
      additionalContext: `[new-version-check] ${text}\n받는 명령은 ${UPDATE} 이다. 사용자에게 알리기만 하고 스스로 실행하지 않는다.`,
    },
  }));
}

// ── 부르는 방법 ────────────────────────────────────────────────

const [mode, given, source] = process.argv.slice(2);
if (mode === "--get") {
  await get(given);
} else if (mode === "--since") {
  const releases = read(source || process.env.DEVKIT_RELEASES || REMOTE);
  if (releases) process.stdout.write(JSON.stringify(news(releases, given)));
  else process.exitCode = 1;
} else {
  onSessionStart();
}
