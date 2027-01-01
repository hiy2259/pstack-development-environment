#!/usr/bin/env node
/**
 * 상태줄 합치기 래퍼 - 상태줄 본문(statusline-main.mjs)과 graft 상태줄을 한 번에 보여준다.
 *
 * Claude Code 는 statusLine 명령을 하나만 받는다. 그래서 graft 가 프로젝트
 * .claude/settings.json 에 자기 상태줄을 써 넣으면 전역 설정의 상태줄이 밀려난다.
 * 이 스크립트가 둘을 각각 실행해 같은 stdin 을 먹이고 출력을 이어 붙인다.
 *
 * 너비 처리가 이 래퍼의 두 번째 일이다.
 *  - 자식에게 COLUMNS 를 쓸 만한 값으로 못 박아 넘긴다. 본문은 너비를 보지 않고
 *    논리적인 줄로만 나눈다.
 *  - graft 상태줄은 너비를 아예 보지 않아 스스로 접지 않는다. 한글 파일명이 길면 잘린다.
 *  - 그래서 마지막에 래퍼가 모든 줄을 직접 접는다. 한글·이모지의 두 칸 폭과 ANSI 색상
 *    코드를 계산에서 빼고 세기 때문에, 자식이 무엇을 내보내든 터미널 안에 다 들어온다.
 *
 * 주의: 이 파일의 경로에 'graft-statusline.cjs' 가 들어가면 안 된다. graft init 이
 * 그 문자열로 "내가 쓴 상태줄"인지 판정해서 덮어쓰기 때문이다.
 */

import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

// graft 출력을 한 줄로 눌러 붙일지 여부. STATUSLINE_GRAFT_COMPACT=1 이면 켜진다.
const GRAFT_COMPACT = /^(1|true|yes)$/i.test(process.env.STATUSLINE_GRAFT_COMPACT ?? "");
const CHILD_TIMEOUT_MS = 4000;
const FALLBACK_WIDTH = 100; // 어디서도 너비를 못 읽었을 때
const MIN_WIDTH = 20;
const DEFAULT_MARGIN = 2;

const configDir = process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude");

const ANSI_RE = /\x1b\[[0-9;]*[A-Za-z]/g;
const SGR_RE = /\x1b\[[0-9;]*m/;

/** 터미널이 한 글자에 몇 칸을 쓰는가. 한글·한자·이모지는 두 칸이다. */
function charWidth(cp) {
  // 결합 문자, 영-폭 접합자, 이형 선택자는 앞 글자에 붙으므로 폭이 없다.
  if (cp === 0x200d || (cp >= 0xfe00 && cp <= 0xfe0f) || (cp >= 0x0300 && cp <= 0x036f)) return 0;
  if (cp < 0x1100) return 1;
  if (
    (cp >= 0x1100 && cp <= 0x115f) || // 한글 자모
    (cp >= 0x2e80 && cp <= 0x303e) || // CJK 부수·기호
    (cp >= 0x3041 && cp <= 0x33ff) || // 가나·호환 한글·CJK 기호
    (cp >= 0x3400 && cp <= 0x4dbf) ||
    (cp >= 0x4e00 && cp <= 0x9fff) || // CJK 통합 한자
    (cp >= 0xa000 && cp <= 0xa4cf) ||
    (cp >= 0xac00 && cp <= 0xd7a3) || // 한글 음절
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xfe30 && cp <= 0xfe6f) ||
    (cp >= 0xff00 && cp <= 0xff60) || // 전각 영숫자
    (cp >= 0xffe0 && cp <= 0xffe6) ||
    (cp >= 0x1f300 && cp <= 0x1f64f) || // 그림 기호·얼굴
    (cp >= 0x1f680 && cp <= 0x1f6ff) ||
    (cp >= 0x1f900 && cp <= 0x1f9ff) ||
    (cp >= 0x20000 && cp <= 0x3fffd)
  ) return 2;
  // 기본이 그림 표시인 기호들(⚡ ✅ ❌ 등). 나머지 기호는 한 칸이다.
  if (
    (cp >= 0x231a && cp <= 0x231b) || (cp >= 0x23e9 && cp <= 0x23ec) || cp === 0x23f0 || cp === 0x23f3 ||
    (cp >= 0x25fd && cp <= 0x25fe) || (cp >= 0x2614 && cp <= 0x2615) || (cp >= 0x2648 && cp <= 0x2653) ||
    cp === 0x267f || cp === 0x2693 || cp === 0x26a1 || (cp >= 0x26aa && cp <= 0x26ab) ||
    (cp >= 0x26bd && cp <= 0x26be) || (cp >= 0x26c4 && cp <= 0x26c5) || cp === 0x26ce || cp === 0x26d4 ||
    cp === 0x26ea || (cp >= 0x26f2 && cp <= 0x26f3) || cp === 0x26f5 || cp === 0x26fa || cp === 0x26fd ||
    cp === 0x2705 || (cp >= 0x270a && cp <= 0x270b) || cp === 0x2728 || cp === 0x274c || cp === 0x274e ||
    (cp >= 0x2753 && cp <= 0x2755) || cp === 0x2757 || (cp >= 0x2795 && cp <= 0x2797) ||
    cp === 0x27b0 || cp === 0x27bf
  ) return 2;
  return 1;
}

/** ANSI 코드를 뺀 실제 표시 폭. */
function displayWidth(text) {
  let w = 0;
  for (const ch of text.replace(ANSI_RE, "")) w += charWidth(ch.codePointAt(0));
  return w;
}

/** 한 줄을 ANSI 코드와 글자 폭을 지켜 가며 토막으로 나눈다. */
function splitLine(line, width) {
  // ANSI 코드와 글자를 순서대로 늘어놓는다. 코드는 폭 0으로 취급한다.
  const cells = [];
  let i = 0;
  while (i < line.length) {
    ANSI_RE.lastIndex = i;
    const m = ANSI_RE.exec(line);
    if (m && m.index === i) {
      cells.push({ text: m[0], w: 0, sgr: SGR_RE.test(m[0]) });
      i += m[0].length;
      continue;
    }
    const ch = String.fromCodePoint(line.codePointAt(i));
    cells.push({ text: ch, w: charWidth(ch.codePointAt(0)), sgr: false });
    i += ch.length;
  }

  const out = [];
  let buf = "";
  let bufW = 0;
  let style = "";       // 줄을 넘길 때 이어 줄 색상 상태
  let lineStyle = "";   // 지금 토막을 열 때의 색상 상태
  let breakAt = -1;     // 마지막 공백 위치(단어 단위로 끊으려고)
  let breakW = 0;

  const flush = (upto) => {
    let head, tail;
    if (upto >= 0) {
      head = buf.slice(0, upto);
      tail = buf.slice(upto).replace(/^\s+/, "");
    } else {
      head = buf;
      tail = "";
    }
    out.push(lineStyle + head + (style ? "\x1b[0m" : ""));
    lineStyle = style;
    buf = tail;
    bufW = displayWidth(tail);
    breakAt = -1;
  };

  for (const cell of cells) {
    if (cell.w === 0) {
      if (cell.sgr) style = cell.text === "\x1b[0m" ? "" : style + cell.text;
      buf += cell.text;
      continue;
    }
    if (bufW + cell.w > width && bufW > 0) {
      // 최근 공백이 너무 앞쪽이 아니면 거기서 끊는다. 아니면 그냥 자른다.
      if (breakAt > 0 && breakW > width * 0.5) flush(breakAt);
      else flush(-1);
    }
    if (/\s/.test(cell.text)) { breakAt = buf.length; breakW = bufW; }
    buf += cell.text;
    bufW += cell.w;
  }
  if (buf.replace(ANSI_RE, "").length > 0) out.push(lineStyle + buf + (style ? "\x1b[0m" : ""));
  return out.length ? out : [""];
}

/** 블록 전체를 너비에 맞춰 접는다. 이미 들어오는 줄은 그대로 둔다. */
function fold(block, width) {
  return block
    .split("\n")
    .flatMap((line) => (displayWidth(line) <= width ? [line] : splitLine(line, width)))
    .join("\n");
}

/**
 * 상태줄에 쓸 수 있는 칸 수.
 * STATUSLINE_WIDTH 로 못 박을 수 있고, STATUSLINE_MARGIN 으로 오른쪽을 비울 수 있다.
 */
function termWidth() {
  const forced = Number.parseInt(process.env.STATUSLINE_WIDTH ?? "", 10);
  if (Number.isFinite(forced) && forced > 0) return Math.max(MIN_WIDTH, forced);

  const cols =
    Number.parseInt(process.env.COLUMNS ?? "", 10) ||
    process.stderr.columns ||
    process.stdout.columns ||
    0;

  // 오른쪽 여백. 줄이 폭을 꽉 채우면 테두리에 걸려 잘리는 터미널이 있어 두 칸을 비워 둔다.
  const margin = Number.parseInt(process.env.STATUSLINE_MARGIN ?? "", 10);
  const reserve = Number.isFinite(margin) && margin >= 0 ? margin : DEFAULT_MARGIN;
  return Math.max(MIN_WIDTH, (cols > 0 ? cols : FALLBACK_WIDTH) - reserve);
}

function readStdin() {
  return new Promise((resolve) => {
    let buf = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (chunk) => { buf += chunk; });
    process.stdin.on("end", () => resolve(buf));
    process.stdin.on("error", () => resolve(buf));
  });
}

// graft 상태줄 헬퍼 경로. graft init 을 돌린 프로젝트에만 이 파일이 깔린다.
// 전역 사본은 일부러 쓰지 않는다 - 그러면 graft 를 안 쓰는 프로젝트마다
// "graft · not built" 잔소리가 한 줄 붙는다.
function graftHelper(projectDir) {
  if (!projectDir) return null;
  const helper = join(projectDir, ".claude", "helpers", "graft-statusline.cjs");
  return existsSync(helper) ? helper : null;
}

// 자식 스크립트 하나를 돌려 stdout 을 받는다. 실패하거나 늦으면 빈 문자열.
// stderr 는 버린다 - 자식이 여기에 경고를 쓰면 화면이 깨진다.
function run(script, payload, cwd, width) {
  return new Promise((resolve) => {
    if (!script || !existsSync(script)) return resolve("");
    let out = "";
    let done = false;
    const finish = (value) => { if (!done) { done = true; resolve(value); } };

    const child = spawn(process.execPath, [script], {
      cwd: cwd && existsSync(cwd) ? cwd : process.cwd(),
      // COLUMNS 를 못 박아 넘긴다. 너비를 보는 자식이 비거나 0 인 값을 받지 않게 한다.
      env: { ...process.env, COLUMNS: String(width) },
      stdio: ["pipe", "pipe", "ignore"],
    });

    const timer = setTimeout(() => { child.kill("SIGKILL"); finish(out); }, CHILD_TIMEOUT_MS);
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => { out += chunk; });
    child.on("error", () => { clearTimeout(timer); finish(""); });
    child.on("close", () => { clearTimeout(timer); finish(out); });
    child.stdin.on("error", () => { /* 자식이 stdin 을 안 읽고 끝나는 경우 */ });
    child.stdin.end(payload);
  });
}

const payload = await readStdin();
const width = termWidth();

let projectDir = process.env.CLAUDE_PROJECT_DIR || "";
let cwd = "";
try {
  const input = JSON.parse(payload);
  cwd = input?.cwd || input?.workspace?.current_dir || "";
  projectDir = projectDir || input?.workspace?.project_dir || cwd;
} catch { /* 입력이 JSON 이 아니면 환경변수만 쓴다 */ }

const [main, graft, progress] = await Promise.all([
  run(join(configDir, "helpers", "statusline-main.mjs"), payload, cwd, width),
  run(graftHelper(projectDir), payload, cwd, width),
  run(join(configDir, "helpers", "statusline-progress.mjs"), payload, cwd, width),
]);

// 뒤쪽 빈 줄만 걷어내고, 내용이 있는 블록만 너비에 맞춰 접어 이어 붙인다.
const blocks = [];
const push = (text, compact) => {
  const trimmed = String(text).replace(/\s+$/, "");
  if (!trimmed) return;
  const joined = compact
    ? trimmed.split("\n").map((l) => l.trim()).filter(Boolean).join("  ")
    : trimmed;
  blocks.push(fold(joined, width));
};
push(main, false);
push(graft, GRAFT_COMPACT);
push(progress, false);

process.stdout.write(blocks.join("\n"));
