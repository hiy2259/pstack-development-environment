#!/usr/bin/env node
/**
 * PreToolUse(Edit, Write, NotebookEdit, Bash, Monitor) 가드 — 개발 환경이 설치된 설정 폴더(~/.claude)를 Claude 가 스스로 바꾸지 못하게 막는다.
 *
 * 설정 폴더는 사람이 설치하거나 업데이트할 때만 바뀐다. 고칠 것이 있으면 Claude 는 사람에게 제안한다(instruction-scope.md).
 * 막을 대상은 아래 PROTECTED, 막지 않는 세션은 DEV_FOLDERS 표가 정한다. 설치기가 넣은 파일과 개인 설정을 가리지 않는다.
 *
 * 세션을 연 폴더는 CLAUDE_PROJECT_DIR 로 안다. Claude Code 가 훅에 넣어 주는 값이고 cd 나 worktree 로 바뀌지 않는다. 서브에이전트도
 * 그 세션의 값을 받는다. 훅 입력의 cwd 는 cd 로 바뀌므로 예외를 정하는 데 쓰지 않는다. 값이 없으면 예외로 보지 않는다.
 *
 * 편집 도구는 고칠 파일의 경로로 판정한다. 셸 명령은 글을 읽어 판정한다. 방향은 하나다. 막을 대상의 경로가 명령의 글에 보이는데 읽기만
 * 한다고 가릴 수 없으면 막는다. 읽는 일은 Read 도구나 cat, grep 으로 바꿔 할 수 있기 때문이다.
 * - 경로는 적힌 그대로와 링크를 따라간 것을 모두 본다. 대소문자는 가리지 않는다. 글로브와 값을 모르는 변수는 아무 이름으로나 본다.
 * - 어느 자리가 읽기뿐인지는 PROGRAMS 표에, 어느 옵션의 값이 읽기뿐인지는 OPTIONS 표에 있다. 표에 없는 프로그램이나 자리에 막을 대상의
 *   경로가 있으면 쓰는 것으로 본다. 환경 변수로 넘기는 값(이름=값 명령, env, export)에 있으면 어떤 프로그램이든 막는다.
 * - 명령에 함께 적은 파이썬이나 node 같은 코드는 막을 대상의 경로가 보이면 어떤 함수를 부르든 막는다. 셸이 실행할 글(sh -c, 파이프,
 *   <<<, eval, trap, npx -c)은 셸 명령으로 다시 읽는다. 설정 폴더에 설치된 도구를 실행하는 것은 막지 않는다.
 * - 변수와 실행 폴더는 가질 수 있는 값을 모두 본다(반복문의 목록, 조건문이나 && 와 || 뒤에서 바뀐 것, 실패할 수 있는 cd).
 * - 쓰는 자리의 값을 모르면(read, xargs, 명령 치환) 명령 전체의 글을 보고, 막을 대상의 경로나 설정 폴더가 보이면 막는다.
 * - 셸 문법을 다 읽지 못한 명령(함수, 배열, case 문, (( ))이나 판정이 오래 걸리는 명령도 명령 전체의 글을 보고 막는다. 토막으로 나누지 않는다.
 *
 * 잘못 막을 수 있는 것: 경로가 글에 보이지만 그 파일을 바꾸지 않는 명령.
 * - 경로를 검색어로 적어 프로젝트 문서를 찾아 고치는 것(for f in $(grep -rl '~/.claude/rules' docs); do sed -i … "$f"; done).
 * - 홈 폴더를 구하는 코드(Path.home(), os.environ['HOME'])가 프로젝트의 .claude/ 를 다루는 것과, 코드가 쓰는 글에 경로가 든 것.
 * - 컨테이너에 넘기는 것(docker run -v ~/.claude/…, docker exec … ~/.claude/…)과, 함수나 배열이 섞인 명령에서 읽기만 하는 것.
 * - 경로가 글에 없어도, 파이프로 받은 중괄호 묶음이 변수를 정하는 것으로 시작하고 그 변수에 /* 를 붙인 것(cat x | { D=dl; mv "$D"/* old/; }). 변수가 비었을 수도 있다고 본다.
 *
 * 알려진 한계: 명령의 글에 막을 대상의 경로가 보이지 않는 쓰기는 보지 못한다.
 * - 다른 파일에 적어 둔 스크립트와 Makefile, 앞의 호출에서 파일에 적어 둔 경로 목록. 같은 명령에서 heredoc 으로 적은 목록도 문서로 보아 놓친다(cat > list.txt <<E … E 뒤의 xargs rm -f < list.txt).
 * - 실행해야 값을 아는 변수(read, set --)로만 적은 경로와, 코드 안에서 잘라 붙이거나 폴더를 옮긴 뒤에 적은 상대 경로.
 * - 명령으로 구한 홈이나 계정 이름으로 적은 경로(h=$(echo ~); rm "$h/.claude/…", …/$(whoami)/.claude/…)와, 실행 중에 폴더를 돌며 고치는 코드(copytree).
 * - 원격 셸, 컨테이너, MCP 도구가 쓰는 것과, 설치기를 저장소에서 직접 부르는 것(node bin/cli.mjs, python3 install.py).
 * - 프로젝트 설정의 disableAllHooks 로 훅을 모두 끄면 이 훅도 돌지 않는다.
 * 경로가 글에 보여도 아래 형태는 놓친다.
 * - set -a 로 넘긴 환경 변수(set -a; PAGER='tee 경로'; git log).
 * - 막을 대상 안으로 옮긴 뒤 옵션이나 환경 변수에 낱말 하나로 적은 상대 경로(cd ~/.claude/rules && LESSHISTFILE=a.md less x).
 * - 인자 여러 개를 담은 변수(F="/tmp/a 경로"; cp $F)와 괄호로 적는 zsh 의 펼침(${(z)C}).
 * - awk 가 코드 안에서 쓰는 것(print > FILENAME, print > ARGV[1], awk -v h="$HOME" '… > (h "/.claude/…")')과 cpio -iu.
 * - 반복문의 앞 차례에서 쓰고 뒤에서 막을 대상으로 바꾸는 변수(while …; do echo x > "$T"; T=경로; done).
 * - & 로 다른 셸에서 바꾼 변수와 폴더(T=경로; T=out & echo x > "$T/a.md")와, 파이프에 넣은 묶음 안에서 바꾼 변수와 폴더(T=경로; { T=out; echo a; } | cat; …). 앞의 값이 남지만 바뀐 값으로 본다.
 * - 값이나 폴더를 바꾸는 명령이 실패해 앞의 것이 남는 것. 명령이 성공한다고 보고 읽는다. 짝 없는 popd(cd 경로; popd; rm -f "$PWD"/a.md)와 command D=x 가 그렇다.
 * - 쉼표나 중괄호가 든 값을 파이프에서 바꾸고 경로를 나눠 적은 것(cd; T='a,b'; echo a | T=.claude/rules/a.md; echo x > "$T"). 그런 값은 모르는 값으로 본다.
 * - 치환 안에서 파이프에 넣은 cd 뒤의 pwd 로 만든 경로(rm -f "$(cd ~/work | cat; pwd)"/a.md).
 * - 실행기와 이름이 같은 함수나 별칭을 먼저 정의한 명령(node() { rm -f "$1"; }; node 경로).
 * - 값이 여럿인 변수에 담은 agent_policy.py 의 경로와, 낱말 여러 개를 담은 하위 명령(V="render --json"; … agent_policy.py $V), 하위 명령 앞의 빈 변수(O=; … agent_policy.py $O render).
 * - 설치된 도구를 실행한 뒤 $_ 로 그 경로를 다시 쓰는 것(sh 경로 < /dev/null; rm -f $_).
 * - devFolders 를 적은 PC 에서 명령으로 구한 폴더로 옮겨 claude 를 여는 것(D=$(cat x); cd "$D"; claude)과, 다 읽지 못한 명령의 env -C, cd 를 담은 변수, 나눠 옮긴 상대 경로(cd ~ && cd dev).
 * - git remote add 로 이름을 붙인 저장소(git remote add x 경로; git push x).
 * - 프로그램마다 드물게 쓰는 옵션. curl -w '%output{경로}', claude --debug-file 경로, less '+s경로', sudo -D 폴더.
 * 그렇게 바뀐 설치 파일은 다음 세션을 열 때 설치 기록과 견주는 훅이 알린다. settings.json 은 그 훅이 견주지 않는다.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readShell } from "./shell-read.mjs";

const HOME = os.homedir();
const CONFIG = path.resolve(process.env.CLAUDE_CONFIG_DIR || path.join(HOME, ".claude"));

let until = Infinity; // 이때까지 판정하지 못하면 읽지 못한 명령으로 본다. settings.json 에 등록한 시간 제한(10초)보다 먼저 답해야 막을 수 있다
const inTime = () => { if (performance.now() > until) throw new Error("판정이 오래 걸림"); };

// ---------- 막을 대상과 예외 (정한 것을 바꿀 때는 이 두 표만 고친다) ----------

// 설정 폴더 아래의 이름. 폴더면 그 아래 전부다. 여기에 없는 것(세션 기록, 자동 메모리, 플러그인, 임시 파일)은 막지 않는다.
const PROTECTED = [
  "CLAUDE.md", "settings.json", "rules", "hooks", "guides", "policy", "helpers", "skills", "agents", "commands", "output-styles",
  "settings.local.json", // 홈 폴더에서 연 세션에는 프로젝트의 개인 설정으로 적용되어 권한과 훅을 바꾼다
  ".devkit-setup", // 설치 기록. install.py 의 STORE
];
// 이 폴더나 그 아래에서 연 세션은 개발 환경을 개발하는 작업이라 막지 않는다. 그 PC 에만 있는 예외는 훅 옆의 claude-dir-guard.local.json 에
// {"devFolders": ["/절대/경로", …]} 로 적는다. 설치기가 넣지 않는 파일이라 없는 것이 보통이고, 막을 대상 안에 있어 Claude 가 고치지 못한다.
const LOCAL = fileURLToPath(new URL("claude-dir-guard.local.json", import.meta.url));
const { folders: MY_FOLDERS, notice: LOCAL_NOTICE } = readLocal();
const DEV_FOLDERS = [CONFIG, ...MY_FOLDERS];

function readLocal() {
  try {
    const folders = JSON.parse(fs.readFileSync(LOCAL, "utf8"))?.devFolders;
    if (!Array.isArray(folders) || !folders.every((f) => typeof f === "string" && /^(?:\/|~(?:\/|$))/.test(f))) throw new Error('모양이 {"devFolders": ["/절대/경로", …]} 이 아닙니다');
    const wide = folders.filter((f) => isInside(HOME, f.replace(/^~/, HOME))); // 홈 폴더를 품은 폴더를 예외로 치면 모든 세션이 예외가 된다
    return { folders: folders.filter((f) => !wide.includes(f)).map((f) => path.resolve(f.replace(/^~/, HOME))),
      notice: wide.length ? `개인 설정 ${LOCAL} 에 적은 ${wide.join(", ")} 은 홈 폴더가 그 안에 있어 예외로 치지 않았습니다.` : "" };
  } catch (e) {
    return { folders: [], notice: e.code === "ENOENT" ? "" : `개인 설정 ${LOCAL} 을 읽지 못해 거기에 적은 예외 없이 판정했습니다(${e.message.replace(/\s+/g, " ")}).` };
  }
}

// ---------- 경로 ----------

const ANY = "\0"; // 값을 모르는 변수나 치환의 자리
const FROM = "\x02"; // 뒤에 적은 경로가 명령 치환에서 나왔다는 표시
const HANDED = ANY + ANY; // xargs 가 넘기는, 값을 모르는 인자
const quote = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const fold = (p) => p.normalize("NFC").toLowerCase().split("/").filter(Boolean);

/** 있는 데까지 링크를 따라간 경로. 아직 없는 파일은 윗 폴더까지만 따라간다. */
function real(p) {
  const known = (real.known ??= new Map());
  if (!known.has(p)) known.set(p, follow(p, 40));
  return known.get(p);
}
function follow(p, left) {
  inTime();
  for (let dir = p, rest = []; ; rest.unshift(path.basename(dir)), dir = path.dirname(dir)) {
    try { return path.join(fs.realpathSync.native(dir), ...rest); } catch { /* 없는 파일이거나 끊긴 링크 */ }
    try { if (left) return follow(path.resolve(path.dirname(dir), fs.readlinkSync(dir), ...rest), left - 1); } catch { /* 링크가 아님 */ }
    if (dir === path.dirname(dir)) return p;
  }
}

const TARGETS = [...new Set(PROTECTED.flatMap((name) => [path.join(CONFIG, name), path.join(real(CONFIG), name), real(path.join(CONFIG, name))]))].map(fold);

// 글로브의 [글자들] 은 아무 글자 하나로 본다
const WILD = /(\[[^\]]+\]|[*?\0])/;
const matches = (part, name) => part === name || (WILD.test(part) && !(name[0] === "." && /^[*?[]/.test(part))
  && new RegExp(`^${part.replace(/[*\0]{2,}/g, "*").split(WILD).map((t, i) => (i % 2 ? (/^[*\0]$/.test(t) ? "[^]*" : "[^]") : quote(t))).join("")}$`).test(name));

const matchesFolder = (part, name) => !part.includes(ANY) && matches(part, name); // 모르는 이름을 설정 폴더로 보지는 않는다

/** 막을 대상이거나 그 안의 경로인지. deep 이면 막을 대상을 품은 윗 폴더도 맞다. links 가 false 면 링크를 따라가지 않는다. 번호로 적은 /.vol 은 어느 파일인지 글로 알 수 없어 막을 대상으로 본다. */
function isProtected(p, deep = false, links = true) {
  return [...new Set(links ? [p, real(p)] : [p])].map(fold).some((at) => at[0] === ".vol" || TARGETS.some((target) => {
    const last = target.length - 1;
    return at.length > last ? target.every((name, i) => (i < last ? matchesFolder : matches)(at[i], name)) : deep && at.every((part, i) => matchesFolder(part, target[i]));
  }));
}

function isInside(p, folder) { const rel = path.relative(real(folder), real(p)); return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel)); }
const isDev = (folder) => DEV_FOLDERS.some((dev) => isInside(folder, dev));

// ---------- 셸의 낱말 ----------
// state 는 { cwd, vars, shows } 다. vars 는 같은 명령에서 정한 변수다. cwd 와 변수는 모르면 ANY 고, 값이 여럿일 수 있으면 {a,b} 로 묶은 글이다. shows 는 명령 전체의 글에 막을 대상이 보인다는 뜻이다.
const fork = (state) => ({ ...state, vars: new Map(state.vars) });

const BRACE = "\x01"; // 따옴표 밖의 여는 중괄호. 셸이 펼치는 것은 이것뿐이다
const GROUP = /^([^]*?)\x01([^\x01}]*,[^\x01}]*)\}([^]*)$/, GROUPS = /\x01[^\x01}]*,[^\x01}]*\}/g;

/** {a,b} 를 펼친다. 가짓수가 많으면 남은 묶음은 아무 이름으로 본다. */
function braces(text) {
  const out = [text];
  for (let k; (k = out.findIndex((t) => GROUP.test(t))) >= 0;) {
    if (out.length > 100) { for (let was; was !== out[k];) { was = out[k]; out[k] = was.replace(GROUPS, ANY); } continue; }
    const [, before, inside, after] = GROUP.exec(out[k]);
    out.splice(k, 1, ...inside.split(",").map((x) => before + x + after));
  }
  return out.map((t) => t.replaceAll(BRACE, "{"));
}

/** 이 값들 가운데 하나인 글. 경로를 볼 때 braces 가 모두 펼친다. */
function either(...values) {
  const all = [...new Set(values.flatMap(braces))];
  return all.length === 1 ? all[0] : !all.length || all.length > 100 || all.some((v) => /[,{}]/.test(v)) ? ANY : `${BRACE}${all.join(",")}}`;
}

const DATA = /^\/System\/Volumes\/Data(?=\/)/i; // macOS 에서 이 아래의 경로는 이 앞머리를 뗀 경로와 같은 파일이다
const MY_HOME = new RegExp(`^~${quote(os.userInfo().username)}(?=/|$)`);

/** 글이 가리킬 수 있는 절대 경로들. 어디인지 모르는 것은 ANY 다. 명령 치환이 낸 경로는 그 경로 그대로인지도 모른다. */
function places(text, { cwd, vars }) {
  if (text.length > 4096) return []; // 경로보다 긴 글
  return braces(text).flatMap((t) => braces(t.replace(/^~(?=\/|$)/, () => vars.get("HOME")).replace(MY_HOME, HOME))).flatMap((t) => {
    const p = t.replaceAll(FROM, "");
    const at = !p ? [] : p.startsWith(ANY) || path.isAbsolute(p) ? [p] : braces(cwd).map((dir) => (dir.startsWith(ANY) ? ANY : path.resolve(dir, p)));
    return [...(t.startsWith(FROM) ? [ANY] : []), ...at.map((x) => (x.startsWith(ANY) ? ANY : path.resolve(x).replace(DATA, "")))];
  });
}
const locate = (text, state) => places(text, state).filter((p) => p !== ANY);

const PIECE = /'([^']*)'|\$'((?:[^'\\]|\\[^])*)'|\\([^])|\$(\w+|[@*#?$!-])|([^])/y;
const PARAMETER = /^\$\{(\w+)(?:(:?[-=+?]|##?|%%?|[:/^,])((?:[^{}]|\$\{\w+\})*))?\}$/;

/** 적힌 그대로의 낱말(raw)을 셸이 펼친 글로 바꾼다. 값을 모르는 자리는 ANY 다. */
function expand(raw, state) {
  inTime();
  let out = "", quoted = false;
  for (let i = 0; i < raw.length;) {
    if (raw[i] === '"') { quoted = !quoted; i++; continue; }
    if (quoted && raw[i] === "'") { out += raw[i++]; continue; }
    if (raw[i] === "`" || /^\$[({]/.test(raw.slice(i, i + 2))) {
      const from = i;
      i = closing(raw, i);
      out += raw[from + 1] === "{" ? parameter(raw.slice(from, i), state) : raw.startsWith("$((", from) ? ANY : substituted(raw.slice(from + (raw[from] === "`" ? 1 : 2), i - 1), state);
      continue;
    }
    if (!quoted && raw[i] === "{" && raw[i + 1] !== "}") { out += BRACE; i++; continue; }
    PIECE.lastIndex = i;
    const [whole, single, ansi, escaped, name, plain] = PIECE.exec(raw);
    out += single ?? ansi ?? (escaped === undefined ? (name === undefined ? plain : valueOf(name, state)) : escaped === "\n" ? "" : quoted && !/[$`"\\]/.test(escaped) ? whole : escaped);
    i += whole.length;
  }
  return out;
}

const valueOf = (name, { vars }) => vars.get(name) ?? process.env[name] ?? ANY;

/** ${이름}, ${이름:-값}, ${이름%글} 의 값. 글자 그대로 자르는 것과 폴더나 이름만 남기는 것 밖의 바꾸기는 모르는 값이고, 설정 폴더 안의 경로를 바꾼 것이면 그 안의 모르는 이름이다. */
function parameter(raw, state) {
  const [, name, op = "", word = ""] = PARAMETER.exec(raw) ?? [], value = name ? valueOf(name, state) : ANY;
  if (!op || op.endsWith("?")) return value;
  const given = expand(word, state);
  if (/[-=+]$/.test(op)) return op.endsWith("+") || value === ANY ? given : value.startsWith(BRACE) ? either(value, given) : value;
  const cut = op + word === "##*/" ? path.basename : op + word === "%/*" ? path.dirname : !/^[#%]/.test(op) || WILD.test(given) ? (v) => (/^[/~]/.test(v) && locate(v, state).some((p) => isInside(p, CONFIG)) ? under(CONFIG) : ANY)
    : op[0] === "%" ? (v) => (v.endsWith(given) ? v.slice(0, v.length - given.length) : v) : (v) => (v.startsWith(given) ? v.slice(given.length) : v);
  return either(...braces(value).map((v) => cut(v)));
}

// 경로를 내는 프로그램. 이 밖의 읽는 프로그램은 파일의 내용을 낸다
const PRINTS_PATHS = /^(?:ls|find|fd|tree|echo|printf|print|realpath|readlink|dirname|basename|pwd|rg|grep)$/;

/** 명령 치환이 내는 글. 안에 막을 대상이 보이고 그 경로를 낼 수 있는 명령이면 그 경로고, 아니면 모르는 값이다. */
function substituted(text, outer) {
  let commands;
  try { ({ commands } = readShell(text)); } catch { const p = shown(text, outer); return p ? FROM + p : ANY; }
  const state = fork(outer);
  for (const c of commands.filter((each) => !each.host)) { // 안에 겹친 치환은 낱말을 펼칠 때 읽는다
    const [name, ...args] = c.words.map((w) => expand(w.raw, state)), given = name === "cat" ? c.strings.map((w) => expand(w.raw, state)) : args;
    if (/^(?:cd|pushd)$/.test(name)) goTo(state, remember([name, ...args], [], state));
    if (name === "pwd") return state.cwd;
    if (name === "mktemp") return operandsOf(args)[0] ?? `/tmp/tmp.${ANY}`;
    if (!PRINTS_PATHS.test(name) && !(name === "cat" && given.length)) continue;
    if (/^(?:rg|grep)$/.test(name) && !args.some((a) => /^-[a-zA-Z]*[lL]|^--files/.test(a))) continue;
    const here = (/^(?:ls|find|fd|tree|rg)$/.test(name) && locate(".", state).find((p) => isNamed(p, state))) || ""; // 인자가 없으면 실행 폴더의 것을 낸다
    const p = given.map((a) => named(a, state)).find(Boolean) || here;
    if (p) return name === "basename" ? path.basename(p) : FROM + (name === "dirname" ? path.dirname(p) : p);
  }
  return ANY;
}

/** i 에서 시작한 백틱, $( 또는 ${ 가 끝나는 자리의 다음. */
function closing(raw, i) {
  if (raw[i] === "`") return raw.indexOf("`", i + 1) + 1 || raw.length;
  const [open, close] = raw[i + 1] === "(" ? "()" : "{}";
  for (let depth = 0, k = i + 1; k < raw.length; k++) {
    if (raw[k] === open) depth++;
    else if (raw[k] === close && --depth === 0) return k + 1;
  }
  return raw.length;
}

// ---------- 글에 보이는 막을 대상 ----------

/** 값을 다 알지 못하는 경로가 막을 대상일 수 있는지. 앞부분부터 모르거나, 모르는 자리까지가 막을 대상의 경로와 맞으면 그렇다. */
const isVague = (text, state) => places(text, state).flatMap((p) => (p === ANY ? p : [p, real(p)])).map(fold).some((at) => {
  const unknown = at.findIndex((part) => part.includes(ANY));
  return unknown >= 0 && TARGETS.some((target) => at.slice(0, unknown + 1).every((part, i) => i < target.length && matches(part, target[i])));
});
const isNamed = (text, state) => locate(text, state).some((p) => isProtected(p) || isProtected(`${p}/${ANY}`));
const isIn = (state) => locate(".", state).some((p) => isProtected(p)); // 실행 폴더가 막을 대상 안이라 상대 경로가 모두 막을 대상이다
/** 값을 모르는 자리가 막을 대상일 수 있는지. 명령의 글 어딘가에 막을 대상이 보이거나 실행 폴더에 막을 대상이 있으면 그렇게 본다. */
const suspects = (state) => state.shows || isNamed(".", state);
const BASE = path.basename(CONFIG).toLowerCase();

/** 글 어디엔가 적힌 막을 대상이나 설정 폴더의 경로. 없으면 "". 빈칸, 따옴표, 이음 글자로 나눈 토막마다 본다. */
function shown(text, state) {
  const inside = locate(".", state).some((p) => isInside(p, CONFIG)); // 설정 폴더 안에서는 상대 경로에 그 이름이 없다
  const mayName = (t) => t.toLowerCase().includes(BASE) || (inside && PROTECTED_WORD.test(t)) || /(?:^|[^\w.*])[~/].*[*?]/.test(t); // 글로브도 설정 폴더를 가리킬 수 있다
  if (!mayName(text)) return "";
  for (const piece of text.replace(/\$\{?HOME\}?/g, HOME).split(/[\s"'`=:,;|&<>()[\]{}@+!\\\0\x01\x02]+/)) {
    if (!piece || piece.length > 4096 || !mayName(piece)) continue;
    for (const p of locate(piece.replace(/^-+\w*(?=[~/.])/, "").replace(/\.+$/, ""), state)) if ([p, `${p}/${ANY}`].some((x) => isProtected(x, false, false))) return p;
  }
  return "";
}

/** 인자 하나가 가리키거나 그 안에 보이는 막을 대상. 없으면 "". 옵션이면 붙여 적은 값을 본다. */
function named(arg, state) {
  for (const text of braces(arg.replace(/^-[^=/~]*=?/, ""))) {
    const at = text && isNamed(text, state) ? locate(text, state)[0] : shown(text, state);
    if (at) return at;
  }
  return "";
}

/** 환경 변수나 옵션으로 넘긴 값에 막을 대상이 보이는지. 막을 대상 안으로 옮긴 뒤에는 여러 낱말로 적은 값을 상대 경로에 쓰는 명령으로 본다. */
const passed = (values, state) => values.some((v) => shown(v, state) || (isIn(state) && /\S\s+\S/.test(v)));

const NAMES = PROTECTED.map(quote).join("|");
const PROTECTED_WORD = new RegExp(`(?<![\\w.-])(?:${NAMES})(?![\\w-]|\\.\\w)`);
// 코드에서는 따옴표 안의 글이나 경로의 한 토막으로 적은 것만 이름으로 센다. 변수 이름 commands 는 아니다
const inQuotes = (names) => new RegExp(`(?<=["'\`])(?:${names})(?=["'\`/\\s])|(?<=/)(?:${names})(?![\\w-]|\\.\\w)|(?<![\\w.-])(?:${names})(?=/)`);
const PROTECTED_IN_CODE = inQuotes(NAMES), OPEN_IN_CODE = inQuotes("projects|plugins|plans|todos|tasks|sessions|history\\.jsonl|\\.handoff"); // 뒤는 설정 폴더에서 막지 않는 이름
const WRITES_IN_CODE = /\b(?:write\w*|append\w*File\w*|unlink\w*|rm(?:tree|dir|Sync)?|remove\w*|rename\w*|move|copy\w*|cp(?:Sync)?|symlink\w*|touch|mkdir\w*|truncate\w*)\s*\(|\bopen\([^()\n]*(?:\([^()\n]*\)[^()\n]*)*["'](?:[wax]|r\+)[bt+]*["']/;
const HOMES = [...new Set([HOME, real(HOME)])].map(quote).join("|");
const HOME_IN_CODE = new RegExp(`Path\\.home|cwd\\(\\)\\.parent|Dir\\.home|homedir|expanduser|expand_path|getpwuid|\\bHOME\\b|["'](?:~|${HOMES})/?["']|\\b(?:cd|pushd|find)\\s+(?:~|${HOMES})/?(?=[\\s;&|]|$)`);
const SEAM = "\x03"; // 따옴표나 괄호 바로 뒤에서 시작하는 설정 폴더 이름의 앞
const ROOT_IN_CODE = (() => {
  const name = quote(path.basename(CONFIG)), underHome = path.dirname(CONFIG) === HOME;
  const root = [quote(CONFIG), quote(real(CONFIG)), "CLAUDE_CONFIG_DIR(?!=)\\}?", ...(underHome ? [`(?:~|Path\\.home|Dir\\.home|homedir|HOME\\}?|${HOMES})/?${SEAM}?${name}`] : [])].join("|");
  // 앞이 이름 하나(변수, %s)이거나 비었으면 홈 폴더일 수 있다. 앞에 다른 폴더의 경로가 있으면 그 폴더의 것이다
  const loose = underHome ? `|(?:^|[^\\w/.~}$%])(?:[\\w.~{}$%]*/)?${SEAM}?${name}` : "";
  return [root, root + loose].map((r) => new RegExp(`(?:${r})(?:/([\\w.-]+)|(?![\\w-]|\\.\\w))`, "g"));
})();

/** 코드나 읽지 못한 셸 명령이 막을 대상을 바꿀 수 있는지. 실행 폴더가 막을 대상 안이면 어떤 코드든 그렇다. */
const inCode = (code, state, language) => isIn(state) || codeNames(code, state, language);

/** 코드일 수 있는 글에 막을 대상의 경로가 있는지. 따옴표, 더하기, 쉼표로 나눠 적은 경로는 이어 붙여 본다. */
function codeNames(code, state, language = "") {
  const text = language === "python" ? code.replace(/`[^`\s]*`/g, " ") : code; // 파이썬의 글 속에서 백틱으로 싼 낱말 하나는 설명으로 본다. 빈칸이 있으면 셸이 실행할 명령일 수 있다
  const flat = text.replace(new RegExp(`(["'\`({}]/?)(?=${quote(path.basename(CONFIG))})`, "g"), `$1${SEAM}`)
    .replace(/\(\)/g, "").replace(/([,(+/])\s*\n\s*/g, "$1").replace(/["'` \t)+[\]]/g, "").replace(/\(/g, " ").replace(/,/g, "/").replace(/\/{2,}/g, "/");
  const whole = PROTECTED_IN_CODE.test(text) || !OPEN_IN_CODE.test(text) || WRITES_IN_CODE.test(text); // 설정 폴더 자체를 가리키는 코드. 막지 않는 이름만 적고 읽기만 하면 세션 기록을 다루는 것으로 본다
  for (const [, child] of flat.matchAll(ROOT_IN_CODE[HOME_IN_CODE.test(text) ? 1 : 0])) if (child ? PROTECTED_WORD.test(child) : whole) return true;
  const at = shown(text, state);
  return at !== "" && (whole || isProtected(at, false, false));
}

// ---------- 프로그램마다 쓰는 자리 ----------
// 표의 함수는 한 명령 { name, args, operands, state, stdin, fed, given } 을 받아 쓰는 자리를 [경로, deep] 의 목록으로 낸다. operands 는 옵션이 아닌 인자,
// stdin 은 명령에 함께 적은 입력, fed 는 파이프로 앞에서 온 막을 대상, given 은 명령 앞에서 정한 변수의 값이다. 표에는 읽기만 한다고 가릴 수 있는
// 자리를 적는다. 가릴 수 없는 자리에 막을 대상이 보이면 쓰는 것으로 본다. 표에 없는 프로그램이면 UNKNOWN 을, 코드가 막을 대상을 적었으면 CODE 를,
// 환경 변수로 막을 대상을 넘기면 VARIABLE 을, 예외 폴더에서 새 세션을 열면 SESSION 을 낸다.

const UNKNOWN = "unknown", VAGUE = "vague", CODE = "code", SESSION = "session", MOVED = "moved", UNREAD = "unread", VARIABLE = "variable";
const under = (folder) => `${folder}/${ANY}`; // 그 폴더에 생기는, 이름을 모르는 파일
const each = (names, use) => Object.fromEntries(names.split(" ").map((n) => [n, use]));
const reads = () => [];
const has = ({ args }, re) => args.some((a) => re.test(a));
/** 인자에 보이는 막을 대상. 어느 옵션의 값인지 가리지 않는다. */
const mentions = ({ state }, args) => args.map((a) => named(a, state)).filter(Boolean).map((p) => [p, false]);
const all = (deep) => (c) => [...c.operands.map((p) => [p, deep]), ...mentions(c, c.args)];
/** 옵션의 값. 「-o 값」, 「-fo 값」, 「-o값」, 「--output 값」, 「--output=값」 */
const valuesOf = ({ args }, short, long = " ") => args.flatMap((a, i) => {
  const [, glued] = new RegExp(`^(?:-[a-zA-Z0-9]*?${short}|--${long}(?:=|$))([^]*)$`).exec(a) ?? [];
  return glued ? [glued] : glued === "" ? [args[i + 1] ?? ""] : [];
});
/** 값을 받는 옵션(re)과 그 값을 뺀 인자. */
const without = (args, re) => args.filter((a, i) => !re.test(a.replace(/=[^]*$/, "")) && !re.test(args[i - 1] ?? ""));
const operandsOf = (args) => args.filter((a) => !a.startsWith("-") || a === "-");
/** 글을 받는 옵션. 값을 바로 뒤에 적는 모양(next)과 옵션에 붙이는 모양(glued)이다. 묶은 옵션에서는 값을 받는 첫 글자(-XGET 의 X)까지만 옵션이다. */
const texts = (short, long) => ({ next: new RegExp(`^-[^-o${short}]*[${short}]$|^--(?:${long})$`), glued: new RegExp(`^-[^-o${short}]*[${short}][^]|^--(?:${long})=`) });
const withoutTexts = (args, { next, glued }) => args.filter((a, i) => !next.test(a) && !glued.test(a) && !next.test(args[i - 1] ?? ""));
/** 옵션의 이름들. flags 는 값이 없는 글자, values 는 값을 바로 붙여 적을 수 있는 글자, long 은 -- 뒤의 이름이다. plus 는 + 로 시작하는 옵션의 글자다. */
const optionNames = (flags, values, long = "", plus = "[^]") => new RegExp(`^-[${flags}]*(?:[${values}][^]*)?$|^--(?:${long})$|^\\+${plus}*$`);
/** known 에 없는 옵션과 그 바로 뒤의 인자. 값을 받는 옵션인지 모르므로 뒤의 인자가 파일이어도 낸다. */
const otherOptions = (args, known) => args.slice(0, args.indexOf("--") >>> 0).filter((a, i) => {
  const option = [a, args[i - 1] ?? ""].find((x) => /^[-+][^]/.test(x)) ?? "";
  return option && (option === a || !option.includes("=")) && !known.test(option.replace(/[=/~\s][^]*$/, ""));
});
/** 스크립트에 넘기는 인자. 옵션은 막을 대상이 보이는 것만 낸다. */
const handed = ({ args, state }, from) => args.slice(from).filter((a) => !a.startsWith("-") || shown(a, state));
const whenRecursive = (c) => all(has(c, /^-[a-zA-Z]*R|^--recursive$/))(c);

const COPY_OPTIONS = /^-[StmogBf]$|^--(?:suffix|target-directory|mode|owner|group)$/;
function copies(c, { deep = has(c, /^-[a-zA-Z]*[rRa]|^--(?:recursive|archive)$/), moves = false } = {}) {
  const [folder] = valuesOf(c, "t", "target-directory"), given = operandsOf(without(c.args, c.name === "install" ? COPY_OPTIONS : /^-[St]$|^--(?:suffix|target-directory)$/));
  const dest = folder ?? given.at(-1) ?? "", from = folder ? given : given.slice(0, -1);
  const links = c.name === "cp" && has(c, /^-[a-zA-Z]*[ls]|^--(?:link|symbolic-link)$/); // 사본이 아니라 원본을 가리키는 이름을 만든다
  return [[dest, false], ...from.flatMap((p) => [[deep && /\/\.?$/.test(p) ? under(dest) : `${dest}/${path.basename(p)}`, deep], ...(moves || links ? [[p, true]] : [])])];
}
/** 원본 폴더의 내용을 대상 폴더에 합친다. 값을 받는 옵션이 뒤에 올 수 있어 첫 인자 뒤는 모두 대상으로 본다. */
const merges = (values) => (c) => {
  const given = operandsOf(without(c.args, values)), to = has(c, /^--remove-source-files$/) ? given : given.slice(1);
  return to.flatMap((p) => [[p, true], [under(p), true]]);
};
const RSYNC_VALUES = /^-[eTBMf]$|^--(?:exclude|include|filter|exclude-from|include-from|files-from|rsh|rsync-path|bwlimit|timeout|max-size|min-size|max-delete|suffix|out-format|chmod|chown|port|info|debug|compare-dest|password-file)$/;

/** 찾은 파일마다 명령을 실행한다. 설정 폴더를 품은 폴더에서 찾으면 막을 대상도 받는다고 본다. */
function runsOnFound(c, starts, inner) {
  for (const start of starts) {
    const found = locate(start, c.state).some((p) => isInside(CONFIG, p)) ? under(CONFIG) : under(start);
    const wrote = writes(inner.some((a) => a.includes("{}")) ? inner.map((a) => a.replaceAll("{}", found)) : [...inner, found], c);
    if (typeof wrote === "string" || wrote.some(([p, deep]) => locate(p, c.state).some((x) => isProtected(x, deep)))) return wrote;
  }
  return [];
}

function finds(c) {
  let first = 0; // 찾을 폴더 앞에 오는 옵션을 지난다. BSD 의 -f 는 찾을 폴더를 받는다
  while (/^-(?:[HLPEXdsx]+|O\d|[Df])$/.test(c.args[first])) first += c.args[first] === "-D" ? 2 : 1;
  const args = c.args.slice(first), k = args.findIndex((a) => /^[-(!]/.test(a)), starts = k < 0 ? args : args.slice(0, k);
  const from = starts.length ? starts : ["."], run = args.findIndex((a) => /^-(?:exec|execdir|ok|okdir)$/.test(a));
  const wrote = args.flatMap((a, i) => (/^-f(?:print0?|printf|ls)$/.test(a) ? [[args[i + 1] ?? "", false]] : []));
  const inner = run < 0 ? [] : runsOnFound(c, from, args.slice(run + 1, args.findIndex((a, i) => i > run && /^[;+]$/.test(a)) >>> 0));
  return typeof inner === "string" ? inner : [...inner, ...wrote, ...(has(c, /^-delete$/) ? from.map((p) => [p, true]) : [])];
}
function fds(c) {
  const run = c.args.findIndex((a) => /^(?:-[xX]|--exec|--exec-batch)$/.test(a)), before = c.args.slice(0, Math.max(run, 0));
  const starts = [...operandsOf(before).slice(1), ...valuesOf({ args: before }, " ", "(?:base-directory|search-path)")];
  return run < 0 ? [] : runsOnFound(c, starts.length ? starts : ["."], c.args.slice(run + 1));
}

// 작업 폴더의 파일을 바꾸는 하위 명령과, 파일을 바꾸지 않는 하위 명령
const CHANGES_FILES = /^(?:checkout|switch|restore|reset|clean|stash|pull|merge|rebase|cherry-pick|revert|apply|am|rm|mv|submodule|worktree|clone|init|read-tree|checkout-index)$/;
const KEEPS_FILES = /^(?:log|show|diff|status|blame|grep|ls-files|ls-tree|ls-remote|cat-file|hash-object|rev-parse|rev-list|shortlog|describe|for-each-ref|check-ignore|merge-base|name-rev|branch|tag|remote|fetch|push|add|commit|notes|archive|)$/;
// 막을 대상이 보여도 읽기뿐인 옵션. 앞은 하위 명령 앞에, 뒤는 그 뒤에 적는 것이다
const GIT_FOLDERS = optionNames("", "C", "work-tree");
const GIT_READS = optionNames("a-zA-NP-Z\\d", "mFSGLe", "message|file|template|trailer|author|date|format|pretty|grep|since|until|pathspec-from-file|ignore-revs-file|contents|git-path"
  + "|stat|name-only|name-status|oneline|patch|quiet|cached|staged|others|follow|all|short|porcelain|no-[\\w-]+|get[\\w-]*");
const MESSAGES = texts("mF", "message|file");
/** 저장소를 받으면 생기는 폴더의 이름. 어느 인자가 저장소인지 모르므로 인자마다 본다. */
const cloned = (args) => args.map((p) => path.basename(p, ".git"));
function gits(c) {
  const { args, state } = c;
  let k = 0, folder = ".";
  for (; args[k]?.startsWith("-"); k += /^(?:-[Cc]|--(?:work-tree|git-dir|namespace))$/.test(args[k]) ? 2 : 1) if (args[k] === "-C") folder = args[k + 1] ?? ".";
  const verb = args[k] ?? "", after = /^(?:merge|stash)$/.test(verb) ? withoutTexts(args.slice(k + 1), MESSAGES) : args.slice(k + 1), rest = operandsOf(after);
  if (passed([...otherOptions(args.slice(0, k), GIT_FOLDERS), ...otherOptions(after, GIT_READS), ...(verb === "push" ? rest : [])], state)) return UNKNOWN; // push 는 적은 저장소에 쓴다
  if (verb === "config" && rest.slice(1).some((v) => shown(v, state) && !isNamed(v, state))) return UNKNOWN; // 경로 하나가 아니라 명령을 적으면 뒤의 git 이 실행한다
  if (verb === "config") return has(c, /^(?:--get\S*|--list|-l|get|list)$/) ? [] : valuesOf({ args: after }, "f", "file").map((p) => [p, false]);
  if (KEEPS_FILES.test(verb)) return (verb === "grep" ? [] : valuesOf({ args: after }, verb === "archive" ? "o" : " ", "output")).map((p) => [p, false]);
  if (!CHANGES_FILES.test(verb)) return takes(c, after);
  if (/^(?:stash|worktree|submodule)$/.test(verb) && /^(?:list|show|status|create)$/.test(rest[0])) return [];
  const dest = verb === "clone" ? [...rest, ...cloned(rest)] : rest;
  const trees = [folder, ...valuesOf({ args: args.slice(0, k) }, " ", "work-tree"), state.vars.get("GIT_WORK_TREE") ?? "", state.vars.get("GIT_DIR") ?? ""].filter(Boolean);
  const inside = (p) => (/^[/~]/.test(p) ? p : `${folder}/${p}`);
  return [...(/^(?:clone|init|worktree)$/.test(verb) ? [] : trees.flatMap((p) => [[p, false], [under(p), false]])), ...dest.map((p) => [inside(p), false]), ...mentions({ state: { ...state, cwd: either(...places(folder, state)) } }, after)];
}

// 보내는 글이나 읽을 파일을 받는 옵션. 이 밖의 자리에 막을 대상이 보이면 거기에 쓰는 것으로 본다
const SENDS = {
  curl: texts("dHuATFbeKEXw", "data(?:-\\w+)*|json|header|user|user-agent|upload-file|form|form-string|cookie|referer|config|cert|key|cacert|url|request|write-out"),
  wget: texts("iU", "header|post-data|post-file|body-data|body-file|input-file|user-agent"),
  gh: texts("tbnFfmRHqS", "title|body|body-file|notes|notes-file|message|subject|field|raw-field|input|repo|header|jq|template|comment|description|search"),
};
const downloads = (c) => c.name === "gh" && c.operands[0] === "search" ? [] : [...mentions(c, withoutTexts(c.args, SENDS[c.name])),
  ...(c.name === "gh" && /^repo clone /.test(c.operands.join(" ")) ? cloned(c.operands.slice(2)).map((p) => [p, false]) : []),
  ...((c.name === "curl" ? has(c, /^-[a-zA-Z]*O|^--remote-name/) : c.name === "wget" && !has(c, /^-[a-zA-Z]*[OP]|^--(?:output-document|directory-prefix)/)) ? [[under("."), false]] : [])];

/** 묶음 파일을 푸는 폴더나 만드는 묶음 파일. 목록만 보거나 막을 대상을 묶는 것은 읽는 것이다. */
function archives(c) {
  const { args } = c, zip = c.name === "unzip";
  const mode = zip ? (has(c, /^-[a-zA-Z]*[lvtpZ]/) ? "t" : "x") : (args.find((a) => /^--(?:extract|get|create|list|append|update)$|^-[a-zA-Z]*[xctru]/.test(a)) ?? args[0] ?? "").replace(/^--(?:extract|get)$/, "x").replace(/^--list$/, "t");
  const files = zip ? operandsOf(without(args, /^-[a-zA-Z]*d$/)) : valuesOf(c, "f", "file").concat(/^[a-zA-Z]*f$/.test(args[0]) ? [args[1] ?? ""] : []);
  if (/^-?[a-zA-Z]*x/.test(mode)) return [...mentions(c, args.filter((a) => a !== files[0])), ...(has(c, zip ? /^-[a-zA-Z]*d/ : /^-[a-zA-Z]*C|^--directory/) ? [] : [[under("."), false]])];
  return /^-?[a-zA-Z]*t/.test(mode) ? [] : [...files.map((p) => [p, false]), ...(has(c, /^--remove-files$/) ? mentions(c, args) : [])];
}

const SED_WRITES = /(?:^|[;{}\n\d$/|#,!])\s*[wWe](?:\s|$)/; // sed 의 글이 파일에 쓰거나 명령을 실행하는 자리
const AWK_WRITES = /\bprintf?\b[^;}\n]*>|(?<!\|)\|(?!\|)|\bsystem\b/;
function seds(c) {
  const given = valuesOf(c, "e", "expression"), rest = operandsOf(without(c.args, /^-[a-zA-Z]*[efl]$|^--(?:expression|file)$/)).filter(Boolean);
  const apart = given.length || has(c, /^-[a-zA-Z]*f|^--file/), scripts = apart ? given : rest.slice(0, 1), files = apart ? rest : rest.slice(1); // -f 는 글을 파일에서 읽는다
  if (scripts.some((s) => SED_WRITES.test(s) && (isIn(c.state) || shown(s, c.state)))) return CODE;
  return has(c, /^-[a-zA-Z]*i|^--in-place/) ? files.map((p) => [p, false]) : [];
}
function awks(c) {
  if (has(c, /^inplace$/)) return all(false)(c);
  const script = has(c, /^-f/) ? [] : operandsOf(without(c.args, /^-[Fv]$/)).slice(0, 1);
  if (isIn(c.state) && !script.some((t) => AWK_WRITES.test(t))) return [];
  return [...script, ...valuesOf(c, "v"), ...c.operands.filter((a) => /^\w+=/.test(a))].some((t) => inCode(t, c.state)) ? CODE : [];
}

// 코드를 인자로 받는 프로그램과 그 옵션
const LANGUAGES = { python: /^-[a-zA-Z]*c$/, node: /^(?:-[a-z]*[ep]|--eval|--print)$/, bun: /^(?:-e|--eval)$/, deno: /^eval$/, ruby: /^-[a-zA-Z]*e$/, perl: /^-[a-zA-Z0-9]*[eE]$/, osascript: /^-e$/, php: /^-r$/ };
const LANGUAGE_OPTIONS = optionNames("a-ce-zA-VYZ\\d", "W", "check|test|test-name-pattern|watch|require|import|no-[\\w-]+|experimental-[\\w-]+"); // 그 프로그램들의 옵션 가운데 읽기뿐인 것

function runsCode(c) {
  const { args, operands, state } = c, language = c.name.replace(/[\d.]+$/, "");
  if (/^(?:perl|ruby)$/.test(language) && has(c, /^-[a-df-hj-zA-DF-HJ-LN-Z\d]*i/)) return all(false)(c);
  const isCode = (a, i) => i > 0 && LANGUAGES[language].test(args[i - 1]), codes = args.filter(isCode), others = args.filter((a, i) => !isCode(a, i));
  codes.push(...others.filter((a) => /^-[^]*[\s'"(]/.test(a) && !(a.startsWith("--") && LANGUAGE_OPTIONS.test(a.replace(/=[^]*$/, ""))))); // 옵션에 붙여 적은 코드
  if (isPiped(operands[0] ?? "")) codes.push(operands[0]);
  if (!codes.length && (args.find((a) => a === "-" || !a.startsWith("-")) ?? "-") === "-") codes.push(...c.stdin);
  if (codes.length) {
    const fromEnv = [...state.vars].filter(([name, value]) => !/^(?:HOME|PWD|OLDPWD|CLAUDE_CONFIG_DIR)$/.test(name) && isNamed(value, state)).map(([name]) => new RegExp(`(?:environ|getenv|ENV|env)\\b[^\\n]{0,4}\\b${name}\\b`));
    return codes.some((t) => inCode(t, state, language) || (t.startsWith(ANY) && suspects(state)) || fromEnv.some((re) => re.test(t))) || mentions(c, others).length ? CODE : [];
  }
  const before = args.slice(0, args.indexOf(operands[0]) + 1);
  if (passed(otherOptions(before, LANGUAGE_OPTIONS), state)) return UNKNOWN;
  if (language === "python" && args[0] === "-m") return args[1] === "json.tool" && operands.length <= 2 ? [] : takes(c, handed(c, 2));
  return runsTool(operands[0] ?? "", args.slice(args.indexOf(operands[0]) + 1), c);
}

const isPiped = (text) => /^<\(/.test(text); // <(명령). 낱말은 경로가 아니라 그 명령의 출력을 가리킨다
function runsShell(c) {
  let k = 0, isText = false;
  for (; /^[-+]/.test(c.args[k] ?? ""); k++) { // -c 는 다른 옵션과 묶여 있거나 앞뒤에 다른 옵션이 있을 수 있다
    isText ||= /^-[a-zA-Z]*c/.test(c.args[k]);
    if (/^[-+][a-zA-Z]*[oO]$/.test(c.args[k])) k++; // 뒤에 값을 받는다
  }
  if (isText) return runsText(c, [c.args[k] ?? ""], c.args.slice(k + 1));
  return c.operands.length && !has(c, /^-[a-z]*s$/) ? runsFile(c) : runsText(c, c.stdin.length ? c.stdin : [ANY]);
}
function runsFile(c) {
  const [file = ""] = c.operands;
  return isPiped(file) ? (codeNames(file, c.state) ? UNKNOWN : []) : runsTool(file, handed(c, c.args.indexOf(file) + 1), c);
}
/** 셸이 명령으로 읽는 글. given 은 $0 부터 채우는 인자다. */
function runsText(c, texts, given = []) {
  const state = fork(c.state);
  given.forEach((value, i) => state.vars.set(String(i), value));
  if (given.length > 1) state.vars.set("@", either(...given.slice(1)));
  for (const text of texts.flatMap(braces)) {
    if (text.includes(FROM) || (text.startsWith(ANY) && suspects(state))) return UNKNOWN; // 명령 치환이 낸 글이나 모르는 글을 명령으로 실행한다
    const found = inspect(text, state);
    if (found) return found.at ? [[found.at, true]] : found.why;
  }
  return [];
}

// 설정 폴더에 설치된 도구 가운데 막을 대상을 쓰는 것과 그 하위 명령. render 는 정책 파일로 규칙 파일을 다시 만든다
const TOOLS_THAT_WRITE = { "agent_policy.py": /^render$/ };

/** 파일로 있는 스크립트를 실행한다. 설정 폴더에 설치된 도구는 무엇을 쓰는지 알고, 다른 스크립트에 막을 대상을 주면 알 수 없다. 하위 명령의 값을 모르면 쓰는 것으로 본다. */
function runsTool(script, rest, c) {
  if (!isNamed(script, c.state)) return takes(c, [script, ...rest]);
  const writing = TOOLS_THAT_WRITE[path.basename(script)];
  return writing && braces(rest[0] ?? "").some((verb) => verb.includes(ANY) || verb.includes(FROM) || writing.test(verb)) ? [[`${CONFIG}/rules`, false]] : [];
}

const RUNS_TOOL = /^(?:python3?|node|sh|bash|zsh)\s[^\n]*\s/;
/** 무엇을 하는지 모르는 프로그램에 막을 대상을 주었는지. 「run.sh 이름 python3 <설치된 도구> 글.md」 처럼 뒤에 다른 명령이 붙었으면 그것을 따로 본다. */
function takes(c, args = c.args) {
  const at = args.findIndex((a, i) => /^(?:python3?|node|sh|bash|zsh)$/.test(a) && isNamed(args[i + 1] ?? "", c.state));
  // 설치된 도구를 부르는 명령을 인자 하나로 적은 것도 명령으로 본다
  const plain = args.slice(0, at < 0 ? undefined : at).filter((a) => !isPiped(a) && !(RUNS_TOOL.test(a) && !runsText(c, [a]).length));
  if (plain.includes(HANDED) && suspects(c.state)) return VAGUE;
  if (mentions(c, [...c.given, ...plain]).length || plain.some((a) => codeNames(a, c.state)) || c.stdin.some((t) => t !== ANY && inCode(t, c.state))) return UNKNOWN;
  return at < 0 ? [] : writes(args.slice(at), c);
}

const USER_SCOPE = (c) => !valuesOf(c, "s", "scope").some((s) => /^(?:project|local)$/.test(s));
function runsClaude(c) {
  if (!braces(c.state.vars.get("HOME")).includes(HOME)) return []; // 다른 설정 폴더를 쓴다
  const [verb, sub, act] = c.operands.slice(Math.max(c.operands.findIndex((a) => /^plugins?$/.test(a)), 0)); // 하위 명령 앞에 전역 옵션의 값이 올 수 있다
  if (/^plugins?$/.test(verb)) {
    const changes = /^(?:install|i|uninstall|remove|enable|disable)$/.test(sub) || (sub === "marketplace" && /^(?:add|remove|rm)$/.test(act));
    return /^(?:init|new)$/.test(sub) ? [[`${CONFIG}/skills`, false]] : changes && USER_SCOPE(c) ? [[`${CONFIG}/settings.json`, false]] : [];
  }
  const opens = !/^(?:accept-program|auth|auto-mode|doctor|gateway|install|logs|mcp|purge|rm|setup-token|stop|kill|ultrareview|update|upgrade)$/.test(verb) && !has(c, /^(?:-v|--version|-h|--help)$/);
  return opens && locate(".", c.state).some(isDev) ? SESSION : [];
}

/** npx, npm exec 처럼 패키지를 받아 실행하는 것. 설치기는 막지 않는다. 사람에게 확인을 받는 일은 settings.json 의 permissions.ask 가 한다. */
function runsPackage(c) {
  const text = valuesOf(c, "c", "call");
  if (text.length) return runsText(c, text);
  const [program = "", ...rest] = operandsOf(c.args).slice(/^(?:npm|pnpm|yarn|bun)$/.test(c.name) ? 1 : 0);
  if (/(?:^|[/:])pstack-development-environment(?:\.git)?(?:#|$)/.test(program)) return [];
  // skills 는 -g 를 주면 설정 폴더의 skills/ 에 쓴다
  return /^skills(?:@|$)/.test(program) && has(c, /^(?:-g|--global)$/) && !/^(?:list|ls|find)$/.test(rest[0]) ? [[`${CONFIG}/skills`, false]] : takes(c);
}

/** 뒤에 오는 프로그램에 환경 변수로 넘긴다. */
const exportsValues = (c) => ((c.name === "export" || has(c, /^-[a-zA-Z]*x/)) && passed(c.args.map((a) => c.state.vars.get(a) ?? a), c.state) ? VARIABLE : []);

const PROGRAMS = {
  ...each("cat ls grep egrep fgrep rg ag head tail wc diff cmp comm stat file md5 md5sum shasum sha1sum sha256sum cksum du jq cut tr column nl tac rev paste join fold od "
    + "strings bat open realpath readlink basename dirname test [ [[ echo printf print true false : cd pushd popd pwd which type whereis man ssh "
    + "set unset readonly return exit wait sleep date seq pbcopy mdls mdfind lsof if for while until case done fi } ) ]] } break continue shift let", reads),
  ...each("export local declare typeset", exportsValues),
  ...each("rm rmdir unlink trash shred ln", all(true)),
  ...each("touch mkdir tee truncate vi vim nvim nano pico emacs ed ex code cursor subl gzip gunzip bzip2 bunzip2 xz unxz", all(false)),
  ...each("chmod chown chgrp chflags", whenRecursive),
  ...each("cp scp", copies),
  mv: (c) => copies(c, { deep: true, moves: true }),
  rsync: (c) => (has(c, /^-[a-zA-Z]*n|^--dry-run$/) ? [] : merges(RSYNC_VALUES)(c)),
  ditto: merges(/^--arch$/),
  patch: (c) => has(c, /^--dry-run$/) ? [] : [[under(valuesOf(c, "d", "directory")[0] ?? "."), false], ...all(false)(c)],
  install: (c) => (has(c, /^-d$/) ? all(false)(c) : copies(c)),
  ...each("sed gsed", seds),
  ...each("awk gawk mawk", awks),
  xattr: (c) => (has(c, /^-[a-z]*[wdc]/) ? whenRecursive(c) : []),
  sort: (c) => valuesOf(c, "o", "output").map((p) => [p, false]),
  uniq: ({ operands }) => operands.slice(1).map((p) => [p, false]),
  xxd: ({ args }) => operandsOf(without(args, /^-[cglos]$/)).slice(1).map((p) => [p, false]),
  yq: (c) => (has(c, /^-[a-zA-Z]*i|^--in-?place$/) ? all(false)(c) : []),
  ...each("less more", (c) => valuesOf(c, "[oO]", "(?:log-file|LOG-FILE)").map((p) => [p, false])),
  tree: (c) => valuesOf(c, "o").map((p) => [p, false]),
  dd: ({ args }) => args.filter((a) => a.startsWith("of=")).map((a) => [a.slice(3), false]),
  ...each("curl wget gh", downloads),
  ...each("tar bsdtar unzip", archives),
  zip: (c) => (has(c, /^-[a-zA-Z]*m/) ? all(true)(c) : c.operands.slice(0, 1).map((p) => [p, false])),
  find: finds,
  fd: fds,
  git: gits,
  ...each("sh bash zsh dash ksh", runsShell),
  eval: (c) => runsText(c, [c.args.join(" ")]),
  trap: (c) => runsText(c, c.operands.slice(0, 1)),
  ...each("source .", runsFile),
  ...each("python node bun deno ruby perl osascript php", runsCode),
  claude: runsClaude,
  ...each("npx npm pnpm pnpx yarn bunx", runsPackage),
};

// 위에서 읽기만 한다고 본 자리가 있지만 쓰거나 다른 명령을 실행하는 옵션도 있는 프로그램. 값은 막을 대상이 보여도 읽기뿐이거나 위의 함수가 따로
// 보는 옵션이다. 여기에 없는 옵션에 붙이거나 그 바로 뒤에 적은 글에 막을 대상이 보이면 막는다. 이 표에 없는 읽기 프로그램은 옵션도 모두 읽기뿐이다.
const OPTIONS = {
  ...each("rg ag bat", optionNames("", "a-zA-Z\\d", "regexp|files?(?:-with-matches|-without-match)?|i?glob|ignore(?:-file|-case)?|smart-case|fixed-strings|line-number|word-regexp|only-matching"
    + "|replace|type|sort|count|context|hidden|follow|multiline|pcre2|stats|trim|json|text|plain|number|language|style|color|no-?\\w[\\w-]*")),
  ...each("less more", optionNames("a-jl-zA-Z\\d", "bhjpxyzDPtT", "log-file|LOG-FILE|line-numbers|LINE-NUMBERS|raw-control-chars|RAW-CONTROL-CHARS|quit-if-one-screen|chop-long-lines|ignore-case|no-init|pattern", "[\\dgGF]")),
  man: optionNames("acdfhikltuvwKVW\\d", "sSmMLI"),
  ssh: optionNames("afgknqstvxyACGKMNTVXY\\d", "bceilmpwBDFJLRW"),
  open: optionNames("efghjntFRW", "abs"),
  mdls: optionNames("", "nr"),
  lsof: optionNames("", "a-zA-CE-Z\\d"),
  sort: optionNames("bcdfghimnorsuzCMRV", "ktS", "output|key|field-separator|unique|reverse|files0-from|random-source"),
  yq: optionNames("a-rt-zA-Z\\d", "opI", "in-?place|from-file|output-format|input-format|indent|null-input|prettyPrint|no-[\\w-]+"),
  zip: optionNames("ac-su-zACDFJLRSUVX@\\d", "inxtP", "exclude|include|recurse-paths|junk-paths|quiet"),
  ...each("tar bsdtar", optionNames("a-eh-zAHJOPSUWZ\\d", "bfsCLNTVX", "file|directory|files-from|exclude|exclude-from|exclude-vcs|create|list|extract|get|append|update|gzip|verbose|remove-files|no-[\\w-]+")),
  ...each("awk gawk mawk", optionNames("bcghknrstCILMNOPSV", "efilvEF", "file|assign|field-separator|source|include")),
  rsync: optionNames("a-dg-zACDEHIJKLNOPRSUVWX\\d", "fB", "exclude|include|filter|exclude-from|include-from|files-from|compare-dest|password-file|archive|recursive|verbose|compress|checksum|dry-run"
    + "|delete[\\w-]*|existing|ignore-existing|update|partial|progress|stats|remove-source-files|no-[\\w-]+"),
};

// 뒤에 오는 명령을 실행하는 프로그램과, 그 프로그램에서 값을 따로 받는 옵션
const WRAPPERS = {
  env: /^-[uCSP]$|^--(?:unset|chdir|split-string)$/, sudo: /^-[ugpCDRTh]$/, nice: /^-n$/, ...each("timeout gtimeout", /^-[sk]$|^--(?:signal|kill-after)$/), xargs: /^-[InPLdEsaRJS]$/,
  stdbuf: /^-[ioe]$/, caffeinate: /^-[tw]$/, time: /^-[fo]$/, exec: /^-a$/, ...each("nohup command builtin noglob", /^$/),
};

/** 프로그램 자리의 낱말이 「명령 인자 …」를 담은 변수면 bash 처럼 빈칸에서 나눈다. */
const unpacked = ([program = "", ...args], state) => (/\s/.test(program) && passed([program], state) ? [...program.trim().split(/\s+/), ...args] : [program, ...args]);

/** 펼친 낱말들로 적은 명령 하나가 쓰는 자리. */
function writes(words, { state, stdin = [], fed = "", given = [] }) {
  const outer = state;
  let [program = "", ...args] = words, name = path.basename(program);
  while (Object.hasOwn(WRAPPERS, name)) {
    const here = fork(state);
    let k = 0;
    for (; k < args.length; k++) {
      const [, variable, value] = /^(\w+)=([^]*)$/.exec(args[k]) ?? [];
      if (variable) {
        if (passed([value], here)) return VARIABLE;
        here.vars.set(variable, value);
        given = [...given, value];
      } else if (WRAPPERS[name].test(args[k])) k++;
      else if (!/^-|^[\d.]+[smhd]?$/.test(args[k])) break;
    }
    const options = { args: args.slice(0, k) }, rest = args.slice(k);
    if (name === "env") {
      const [folder] = valuesOf(options, "C", "chdir"), text = valuesOf(options, "S", "split-string");
      if (text.length) return runsText({ state: here }, [[...text, ...rest].join(" ")]);
      if (folder) here.cwd = either(...places(folder, state));
    }
    const log = name === "time" ? valuesOf(options, "o", "output").map((p) => [p, false]) : [];
    if (!rest.length || log.some(([p]) => isNamed(p, state))) return log;
    const slot = name === "xargs" && valuesOf(options, "[IJ]")[0], item = fed ? under(fed) : HANDED;
    [program, ...args] = unpacked(name !== "xargs" ? rest : slot ? rest.map((a) => a.replaceAll(slot, item)) : [...rest, item], here);
    name = path.basename(program);
    state = here;
  }
  const c = { name, args, operands: operandsOf(args), state, stdin, fed, given };
  if (program.includes("/") && isNamed(program, state)) return program.startsWith(FROM) || program.endsWith(`/${ANY}`) ? UNKNOWN : runsTool(program, args, c); // 명령 치환이 낸 글이나 xargs 가 받은 글을 실행한다
  if (Object.hasOwn(OPTIONS, name) && passed(otherOptions(args, OPTIONS[name]), state)) return UNKNOWN;
  const use = Object.hasOwn(PROGRAMS, name) ? PROGRAMS[name] : PROGRAMS[name.replace(/^(python|ruby|perl|php)[\d.]+$/, "$1")] ?? takes;
  const found = use(c);
  return typeof found === "string" || state.cwd === outer.cwd ? found : found.flatMap(([p, deep]) => places(p, state).map((at) => [at, deep])); // env -C 로 옮긴 폴더의 상대 경로
}

// ---------- 셸 명령 ----------

const ASSIGN = /^(\w+)\+?=/;

/** 명령의 글이 막을 대상을 바꾸는지. 바꾸면 { why, path, at } 을, 아니면 null 을 낸다. path 는 적힌 경로, at 은 절대 경로다. */
function inspect(text, start) {
  // 파서가 읽지 않는 세 가지를 같은 뜻의 짧은 모양으로 바꾼다. 배열의 칸은 값을 모르는 변수로 보고, 값을 낱말로 나누는 zsh 의 ${=이름} 은 ${이름} 으로, 번호로 적은 글자는 그 글자로 바꾼다.
  const src = text.replace(/\$\{#?(\w+)\[[^\]{}]*\]\}/g, "${$1}").replace(/\$(\{?)=(?=\w)/g, "$$$1").replace(/\$'(?:[^'\\]|\\[^])*'/g, (q) => q.replace(/\\(?:x([\da-fA-F]{1,2})|u([\da-fA-F]{1,4})|([0-7]{1,3}))/g,
    (whole, x, u, o) => String.fromCharCode(parseInt(x ?? u ?? o, o ? 8 : 16)).replace(/^['\\\0]$/, " ")));
  let commands, grouped;
  try { ({ commands, grouped } = readShell(src)); } catch { return unread(src, start); }
  start.shows ??= showsTarget(src, commands, start);
  const stays = !grouped && !/(?<![&<>|])&(?![&>])/.test(src); // 파이프나 & 에 이어진 묶음은 다른 셸에서 실행되어 안에서 정한 변수가 밖에 남지 않는다
  const states = new Map(), fedBy = new Map(), moved = new Map();
  const receivers = new Set(commands.filter((c) => c.into?.scope === c.scope).map((c) => c.into)); // 괄호로 받으면 괄호 안의 뒤 명령도 같은 셸이라 뺀다
  const open = []; // 들어와 있는, 실행되지 않을 수 있는 묶음
  const stateOf = (scope) => {
    if (!scope.up) return start;
    if (!states.has(scope)) {
      states.set(scope, fork(stateOf(scope.up)));
      if (scope.maybe) open.push(scope);
    }
    return states.get(scope);
  };
  const isWithin = (scope, outer) => { while (scope && scope !== outer) scope = scope.up; return scope === outer; };
  for (const c of commands) {
    while (open.length && !isWithin(c.scope, open.at(-1))) {
      const left = open.pop();
      mayKeep(stateOf(left.up), states.get(left));
      if (left.others && stays) keepsOne(stateOf(left.up), [...left.others, left].map((scope) => states.get(scope)));
    }
    const state = stateOf(c.scope), apart = c.piped || receivers.has(c); // 파이프의 한 자리에서 정한 변수와 옮긴 폴더는 다른 셸에만 남았을 수 있다
    if (moved.has(c.after)) goTo(state, moved.get(c.after));
    for (const word of c.targets) {
      const to = expand(word.raw, state), at = locate(to, state).find((p) => isProtected(p));
      if (at) return { why: "write", path: to, at };
      if (suspects(state) && isVague(to, state)) return { why: VAGUE };
    }
    for (const tick of c.ticks) { const found = inspect(tick, fork(state)); if (found) return found; }
    const first = c.words.findIndex((w) => !ASSIGN.test(w.raw)), leading = first < 0 ? c.words : c.words.slice(0, first);
    const here = first < 0 || !leading.length ? state : fork(state);
    const assign = (raw, into) => {
      const [head, name] = ASSIGN.exec(raw), was = into.vars.get(name) ?? process.env[name] ?? "", value = (head.endsWith("+=") ? was : "") + expand(raw.slice(head.length), into);
      into.vars.set(name, into === state && apart ? either(was, value) : value);
    };
    for (const w of leading) assign(w.raw, here);
    const values = leading.map((w) => [ASSIGN.exec(w.raw)[1], expand(w.raw.replace(ASSIGN, ""), here)]);
    if (passed(values.filter(([name]) => first >= 0 || name in process.env).map(([, value]) => value), here)) return { why: VARIABLE }; // 이미 환경 변수면 값만 정해도 뒤의 프로그램이 받는다
    if (first < 0) continue;
    const words = unpacked(c.words.slice(first).map((w) => expand(w.raw, here)), here), fed = fedBy.get(c) ?? { path: "", text: "" };
    const own = [...c.stdin.map((d) => (d.literal ? d.value : d.value.replace(/\$\{?(\w+)\}?/g, (whole, name) => here.vars.get(name) ?? whole))), ...c.strings.map((w) => expand(w.raw, here))];
    const stdin = own.length || !fed.text ? own : [fed.text];
    const inOwn = own.map((t) => named(t, here)).find(Boolean) ?? "";
    const found = writes(words, { state: here, fed: fed.path || inOwn, stdin, given: values.map(([, value]) => value) });
    if (typeof found === "string") return { why: found };
    for (const [to, deep] of found) {
      const at = to && locate(to, here).find((p) => isProtected(p, deep) || isProtected(under(p), deep && p !== CONFIG));
      if (at) return { why: "write", path: to, at };
      if (suspects(here) && isVague(to, here)) return { why: VAGUE };
    }
    const says = /^(?:echo|printf|print)$/.test(words[0]); // 글을 그대로 낸다
    const passes = words.slice(1).map((w) => (says || isNamed(w, here) ? named(w, here) : "")).find(Boolean) || inOwn || fed.path;
    const after = apart && /^(?:cd|pushd|popd)$/.test(words[0]) ? fork(state) : state, next = remember(words, c.words.slice(first), after, passes, assign);
    if (after !== state) mayKeep(state, after);
    else if (next) moved.set(c, next);
    if (c.into) fedBy.set(c.into, { path: passes, text: says ? words.slice(1).join(" ") : stdin.join("\n") || ANY });
  }
  return null;
}

/** 명령 전체의 글에 막을 대상이 보이는지. 문서를 적는 heredoc 과 설치된 도구의 실행은 빼고 본다. */
function showsTarget(src, commands, state) {
  const docs = commands.filter((c) => /^(?:cat|tee)$/.test(c.words[0]?.raw) && (c.targets.length || c.words[1]) && !c.into && !c.host).flatMap((c) => c.stdin.flatMap((d) => d.spans));
  const rest = docs.sort(([a], [b]) => b - a).reduce((text, [from, to]) => text.slice(0, from) + text.slice(to), src);
  return codeNames(withoutTools(rest, state), state);
}
const INSTALLED_TOOL = /(?:python3?|node|sh|bash|zsh)(?:\s+-[a-zA-Z]+)*\s+(["']?)([^\s"'`;|&<>()]+\.(?:py|m?js|sh))\1(?=[\s;|&)]|$)/y;
// 글의 조각. 이스케이프, 백틱과 따옴표로 싼 글, heredoc 의 표시, 여는 묶음, 이어 주는 글자, 빈칸, 낱말, 그 밖의 한 글자다. 뒤는 큰따옴표 안의 것이다
const PART = /\\[^]?|`(?:[^`\\]|\\[^])*`?|\$'(?:[^'\\]|\\[^])*'?|'[^']*'?|<<<|<<-?[ \t]*(?:'[^'\n]+'|"[^"\n]+"|[\w.-]+)?|[$<>]\(|\$\{|>\||&&|[ \t]+|[^\s\\"'`$()<>;|&#{}]+|[^]/y;
const PART_IN_QUOTES = /\\[^]?|`(?:[^`\\]|\\[^])*`?|\$[({]|[^"\\`$]+|[^]/y;
const BEFORE_COMMAND = /(?:if|elif|then|else|while|until|do|!|\{|(?:function\s+)?[^\s()"'`\\$;|&<>]+\s*\(\)\s*\{|function\s+[^\s()"'`\\$;|&<>]+\s*\{|\w+=[\w\/.:~$@%+-]*)(?=\s)/y; // 뒤에 다시 명령이 오는 말
/**
 * 실행기 뒤에 온 설치된 도구의 경로만 뗀 글. 도구에 넘긴 인자와 방향 바꾸기의 대상은 남고, 막을 대상을 쓰는 도구는 떼지 않는다.
 * 실행기가 명령 자리에 있을 때만 뗀다. 명령 자리인지 확실하지 않은 곳(다른 낱말의 뒤, 따옴표와 배열과 heredoc 과 주석의 안)에서는 지우거나 고칠 파일의 이름일 수 있다.
 */
function withoutTools(src, state) {
  const open = [], docs = []; // 닫히지 않은 묶음("(" 와 "case" 는 명령의 묶음, "[" 는 배열처럼 명령이 아닌 괄호)과, 줄이 끝나면 시작하는 heredoc
  let out = "", from = 0, ready = true; // ready 는 명령 자리라는 뜻이다
  for (let i = 0, part; i < src.length; i += part.length) {
    const at = (re) => { re.lastIndex = i; return re.exec(src); };
    const top = open.at(-1), was = ready;
    [part] = at(top === '"' ? PART_IN_QUOTES : PART);
    ready = false;
    if (part === '"') { if (top === '"') open.pop(); else open.push('"'); }
    else if (/^[$<>]\($/.test(part)) { open.push("("); ready = true; }
    else if (part === "${") open.push("{");
    else if (top === '"') continue;
    else if (part === "\\\n" || /^[ \t]/.test(part)) ready = was;
    else if (part === "(") { open.push(was ? "(" : "["); ready = was; }
    else if (part === ")") { if (top === "case") ready = true; else if (top === "(" || top === "[") open.pop(); } // case 문의 괄호는 짝이 없다
    else if (part === "}") { if (top === "{") open.pop(); }
    else if (part === "#" && /^$|[\s;|&()]/.test(src.slice(Math.max(i - 1, 0), i))) [part] = at(/[^\n]*/y);
    else if (/^<<(?!<)/.test(part)) {
      const [, tabs, until] = /^<<(-?)\s*["']?([^"']*)/.exec(part);
      if (!until) break; // 어디까지가 본문인지 모른다
      docs.push(new RegExp(`\\n${tabs && "\\t*"}${quote(until)}(?=\\n|$)`, "g"));
    } else if (/^(?:[;\n|]|&&)$/.test(part)) {
      ready = !top || top === "(" || top === "case";
      let end = i;
      for (const doc of part === "\n" ? docs.splice(0) : []) { doc.lastIndex = end; if (!doc.test(src)) return out + src.slice(from); end = doc.lastIndex; }
      if (end > i) { part = src.slice(i, end); ready = false; }
    } else if (was) {
      const run = at(INSTALLED_TOOL), before = at(BEFORE_COMMAND);
      if (run) {
        [part] = run;
        if (isNamed(run[2], state) && !TOOLS_THAT_WRITE[path.basename(run[2])]) { out += src.slice(from, i) + part.replace(run[2], ""); from = i + part.length; }
      } else if (before) { [part] = before; ready = true; }
      else if (part === "case") open.push("case");
      else if (part === "esac" && top === "case") open.pop();
    }
  }
  return out + src.slice(from);
}
/** 다 읽지 못한 명령(함수, 배열, case 문). 토막으로 나눠 믿지 않고 명령 전체의 글을 본다. */
const unread = (src, state) => (inCode(withoutTools(src, state), state) || WITHOUT_PATH.test(src) ? { why: UNREAD } : opensSession(src, state));
// cd 뒤에 글자 그대로의 폴더 하나가 아닌 것(변수, 치환, 글로브, 옵션)이 왔다. cd - 는 앞에 적힌 폴더로 돌아가는 것이라 뺀다
const MOVES_UNKNOWN = /\b(?:cd|pushd)[ \t]+(?!(?:-|(["']?)(?!-)[^\s"'`$\\;|&<>(){*?[]+\1)?(?:[\s;|&)]|$))/;
/** 예외 폴더에 있거나 그리로 옮기면서 claude 를 여는지. 그러면 이유(why)를 낸다. 예외 폴더를 적어 둔 PC 에서는 어디로 옮기는지 모르면 그리로 옮긴다고 본다. */
function opensSession(src, state) {
  if (!/(?<![\w./-])claude(?![\w./-]|\s+(?:-v|--version|-h|--help|auth|doctor|mcp|plugins?|update)\b)/.test(src)) return null;
  const text = src.replace(/\$\{?HOME\}?/g, HOME), folders = [...text.matchAll(/\b(?:cd|pushd)\s+["']?([^\s"';|&<>()]+)/g)].map(([, to]) => to);
  if ([".", ...folders].some((to) => locate(to, state).some(isDev))) return { why: SESSION };
  return MY_FOLDERS.length > 0 && MOVES_UNKNOWN.test(text) ? { why: MOVED } : null;
}
const WITHOUT_PATH = /(?<![\w./-])claude\s[^\n;|&]*\bplugins?\s+(?:install|i|uninstall|remove|enable|disable|marketplace|init|new)\b|(?<![\w./-])skills(?:@\S+)?\s+(?!list\b|ls\b|find\b)[^\n;|&]*\s(?:-g|--global)\b/; // 경로를 적지 않아도 설정 폴더를 바꾸는 명령

/** 판정하다가 오류가 나거나 오래 걸리면 읽지 못한 명령으로 본다. */
function judge(command, state) {
  until = performance.now() + 3000;
  try { return inspect(command, state); } catch { until = Infinity; return unread(command, state); } finally { until = Infinity; }
}

const goTo = (state, cwd) => { state.cwd = cwd; state.vars.set("PWD", cwd); };
/** 실행되지 않았을 수 있는 묶음에서 나온다. 바뀐 폴더와 변수는 앞의 값일 수도, 묶음 안의 값일 수도 있다. */
function mayKeep(state, inner) {
  state.cwd = either(state.cwd, inner.cwd);
  for (const [name, value] of inner.vars) if (value !== state.vars.get(name)) state.vars.set(name, either(state.vars.get(name) ?? process.env[name] ?? "", value));
}
/** else 가 있는 조건문에서 나온다. 가지 하나는 반드시 실행되므로, 변수는 가지가 끝날 때의 값 가운데 하나다. 모든 가지에서 정했으면 앞의 값은 남지 않는다. */
function keepsOne(state, branches) {
  for (const name of new Set(branches.flatMap(({ vars }) => [...vars.keys()]))) state.vars.set(name, either(...branches.map(({ vars }) => vars.get(name) ?? process.env[name] ?? "")));
}

/** 뒤의 명령에 남는 것: 폴더를 옮긴 것과 정한 변수. 옮긴 폴더를 돌려준다. */
function remember([name, ...args], raws, state, passes, assign) {
  if (/^(?:cd|pushd|popd)$/.test(name)) {
    const [to = "~"] = operandsOf(args), from = state.cwd, next = to === "-" || name === "popd" ? state.vars.get("OLDPWD") ?? ANY : either(...places(to, state));
    state.vars.set("OLDPWD", from);
    goTo(state, fs.existsSync(next) ? next : either(from, next)); // 없는 폴더면 옮기지 못했을 수 있다
    return next;
  }
  if (/^(?:export|local|declare|readonly|typeset)$/.test(name)) for (const w of raws.slice(1)) { if (ASSIGN.test(w.raw)) assign(w.raw, state); }
  else if (name === "for") state.vars.set(args[0], args[1] === "in" ? either(...args.slice(2).flatMap((a) => a.split(/\s+/))) : state.vars.get("@") ?? ANY);
  else if (name === "read") for (const v of args.filter((a) => /^\w+$/.test(a))) state.vars.set(v, passes ? FROM + passes : ANY);
}

// ---------- 알림 ----------

const UPDATE = "npx --allow-git=all github:hiy2259/pstack-development-environment";
const CAUSES = {
  write: ({ path: p }) => `${p.replaceAll(ANY, "…").replaceAll(BRACE, "{").replaceAll(FROM, "")} 는 설치한 개발 환경이라 Claude 가 바꾸지 않습니다.`,
  [CODE]: () => `명령에 적은 코드에 설정 폴더(${CONFIG})의 개발 환경 경로가 있어 막았습니다. 읽기만 하는 코드인지 훅이 가릴 수 없습니다.`,
  [UNKNOWN]: () => `설정 폴더(${CONFIG})의 개발 환경 경로를 받은 프로그램이 그 파일을 고치는지 훅이 알 수 없어 막았습니다.`,
  [VAGUE]: () => `설정 폴더(${CONFIG})의 개발 환경 경로가 든 명령이 어디인지 훅이 알 수 없는 자리에 써서 막았습니다. 쓸 경로를 글자 그대로 적거나 명령을 나누면 다시 판정합니다.`,
  [UNREAD]: () => `설정 폴더(${CONFIG})의 개발 환경을 적은 명령을 훅이 읽지 못해 막았습니다. 명령을 나누어 단순하게 적으면 다시 판정합니다.`,
  [VARIABLE]: () => `환경 변수의 값에 설정 폴더(${CONFIG})의 개발 환경 경로가 있어 막았습니다. 프로그램이 그 값으로 무엇을 하는지 훅이 알 수 없습니다.`,
  [SESSION]: () => "개발 환경을 개발하는 폴더에서 새 Claude 세션을 여는 일은 사람이 합니다.",
  [MOVED]: () => "명령에 claude 라는 낱말이 있는데 cd 로 어디로 옮기는지 훅이 확인하지 못해, 예외 폴더에서 새 Claude 세션을 여는 것일 수 있다고 보고 막았습니다. 폴더를 옮기는 명령과 나머지를 나눠 실행하면 다시 판정합니다.",
};

function denyReason(found) {
  return [
    `[claude-dir-guard] ${CAUSES[found.why](found)}`,
    ...([CODE, UNKNOWN, VAGUE, UNREAD, VARIABLE].includes(found.why) ? ["- 읽으려던 것이면 Read 도구나 cat, grep 으로 읽습니다. 프로그램에 넘겨야 하면 cat 으로 읽어 파이프로 넘깁니다."] : []),
    "- 바꾸려던 것이면 다른 도구, 스크립트, 서브에이전트로 다시 하지 않습니다. 어느 파일을 왜, 어떻게 바꿀지 사람에게 제안합니다.",
    `- 사람이 검토한 뒤 원본 저장소에서 고치고 업데이트로 반영합니다(${UPDATE}). 설치기가 넣지 않은 개인 설정은 사람이 직접 고칩니다.`,
    ...(LOCAL_NOTICE ? [`- ${LOCAL_NOTICE} 사람에게 알립니다.`] : []),
  ].join("\n");
}

function main() {
  let input;
  try { input = JSON.parse(fs.readFileSync(0, "utf8")); } catch { return; }
  const session = process.env.CLAUDE_PROJECT_DIR;
  if (session && isDev(session)) return;
  const { file_path: file, notebook_path: notebook, command } = input.tool_input ?? {};
  const state = { cwd: input.cwd || process.cwd(), vars: new Map([["HOME", HOME], ["PWD", input.cwd || process.cwd()], ["CLAUDE_CONFIG_DIR", CONFIG]]) };
  const edited = file ?? notebook;
  const found = typeof command === "string" ? judge(command, state)
    : typeof edited === "string" && locate(edited, state).some((p) => isProtected(p)) ? { why: "write", path: edited } : null;
  if (!found) return;
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: denyReason(found) } }));
}

main();
