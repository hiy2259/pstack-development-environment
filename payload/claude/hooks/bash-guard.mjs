#!/usr/bin/env node
/**
 * PreToolUse(Bash, Monitor) 가드 — settings.json 의 ask 규칙(rm 재귀 / git 파괴 명령) 대체.
 *
 *  - rm 재귀 삭제: 변수·치환이 든 대상은 안내와 함께 deny, cwd 밖이거나 위험한 대상은 ask, 모두 cwd 내부면 무응답
 *  - git reset --hard / restore / 파일이나 -f 를 준 checkout / -f 나 --discard-changes 를 준 switch : `git stash create` 백업 후 무응답. 만들지 못하면 ask
 *  - git clean : 삭제 대상 untracked 를 tar 백업 후 무응답. 한도를 넘어 담지 못하면 사용자에게 알린다
 *  - git branch -D / tag -d : 대상 SHA 로깅 후 무응답
 *  - 그 외 명령: 무응답
 *
 * 무응답이면 Claude Code 의 권한 설정대로 된다. 이 훅은 어떤 명령도 승인하지 않는다.
 *
 * 판정은 셸이 실행하는 부분만 본다(2026-12-29). 파일에 쓰는 heredoc, 설명, 커밋 메시지, 검색어, 주석, 셸을 부르지 않는
 * 파이썬·node 코드에 든 이름에는 판정을 내지 않는다. 실행되는지 확실하지 않으면 예전처럼 명령 전체를 본다.
 * 알려진 한계: 셸이 글을 실행하는 방법이 많아, 쓴 글을 드문 방법으로 돌리는 삭제는 묻지 않는다(경로로 부른 git 의 커밋 메시지를 셸에
 * 넘김, zsh 의 `>!`, 프로그램을 부르는 git 옵션 등 25가지). 실제 명령 139,734건에는 없었다. 하나라도 나오면 글을 가리지 않던 앞의 훅으로 되돌린다.
 * `find -delete` 와 파이썬의 `rmtree` 처럼 rm 이 아닌 삭제와, 먼저 만들어 둔 링크를 거쳐 지우는 것은 보지 않는다.
 * 실수로 지우는 것을 막는 장치이고, 일부러 돌려 적은 명령을 막는 경계가 아니다. 다음은 알고 남긴 것이다(2027-01-01).
 *  - 사본을 남기지 않는 버리는 명령: `git rm -f`, `git merge --abort`, `git reset --merge`, `git read-tree -u --reset`, `git checkout-index -f`,
 *    `git submodule foreach` 로 실행한 것, 추적하지 않는 파일을 덮어쓰는 checkout 과 reset, `git clean` 이 지우는 `-` 로 시작하는 이름
 *  - 알아보지 못하는 표기: 명령이나 옵션을 변수, 배열, 함수에 담음(`OPT=-rf; rm $OPT x`, `RM="rm -rf"; $RM x`, `up() { cd ..; }; up`), `env -C`, zsh 의 `chdir`,
 *    `GIT_DIR=`, 글로브나 중괄호로 적은 이름(`/bin/r?`, `r{m,}`, `git checkout HEAD {a,b}.txt`), 줄인 옵션(`--recurs`, `--har`), 줄 이음으로 나눈 `rm`,
 *    탭이나 줄 이음 바로 뒤에 적은 git 의 하위 명령, `$'...'` 안의 `\n`, 대소문자를 바꾸거나 글로브로 적은 `.git`
 * 따라가는 한도는 두 가지다. 넘기면 지나가게 두지 않고, 이유와 피하는 방법을 적어 거절한다.
 *  - 폴더 500개(MOST): `cd web && npm test && cd ..` 같은 줄로 서로 다른 폴더 여덟 곳을 오가면 넘는다. 같은 폴더를 거듭 오가는 것은 넘지 않는다.
 *    그 뒤에 상대 경로로 적은 rm 재귀 삭제를 거절한다. 다만 넘긴 뒤의 `popd &&` 에서는 모르는 폴더가 판정에서 빠진다.
 *  - 3초(until): cd 가 수천 번 든 명령처럼 끝까지 따라가지 못한 것은 무엇을 지우는지 모르므로 거절한다. 글을 낱말로 나누는 시간은 도중에 끊지 못한다.
 *
 * 백업 로그: ~/.claude-trash/logs/discard-backups.log. 프로젝트 폴더에는 아무 파일도 만들지 않는다. 여러 저장소의 기록이 섞이므로 줄마다 명령을 실행한 폴더를 적는다.
 * git clean 백업 tar: ~/.claude-trash/ (~/.claude 에는 설정만 둔다, 2026-11-16)
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { plainText, readShell, unsure } from "./shell-read.mjs";

let input;
try { input = JSON.parse(fs.readFileSync(0, "utf8")); } catch { process.exit(0); }
if (!/^(?:Bash|Monitor)$/.test(input.tool_name)) process.exit(0);
const cmd = String(input.tool_input?.command ?? "");
const cwd = input.cwd || process.cwd();
if (!cmd.trim()) process.exit(0);

function decide(decision, reason) {
  process.stdout.write(JSON.stringify({
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: decision,
      ...(reason ? { permissionDecisionReason: reason } : {}),
    },
  }));
  process.exit(0);
}

function run(program, args, opts = {}) {
  return execFileSync(program, args, {
    encoding: "utf8", stdio: ["ignore", "pipe", "ignore"],
    timeout: 30000, env: { ...process.env, LC_ALL: "C" }, ...opts,
  }).trim();
}

const stamp = () => new Date().toISOString().replace(/[:.]/g, "-");

function appendLog(lines) {
  const dir = path.join(os.homedir(), ".claude-trash", "logs");
  try {
    fs.mkdirSync(dir, { recursive: true });
    const ts = new Date().toISOString();
    fs.appendFileSync(path.join(dir, "discard-backups.log"),
      lines.map((l) => `${ts} ${l}`).join("\n") + "\n");
  } catch {}
}

// ---------- 실행되는 부분과 글인 부분 가르기 ----------
//
// 명령을 Command 목록으로 읽고, 셸이 실행하지 않는 것이 확실한 따옴표 안의 글, heredoc 본문, 주석을 뺀다.
// 남은 글(live)을 rm 판정과 git 판정이 함께 쓴다. 읽지 못하거나 확실하지 않으면 원래 글을 그대로 판정한다.
// 명령을 읽는 일은 shell-read.mjs 가 하고, Text 와 Command 의 모양도 거기에 있다.

const isGit = (c) => c.words.some((w) => w.value === "git");

// 명령이 다른 글을 실행할 수 있는 정도. 모르는 프로그램은 RUNS 로 본다.
const CALM = 0; // 파일이나 표준 입력의 글을 실행하지 않는다
const HOOKS = 1; // git 훅이 저장소의 파일을 돌릴 수 있다
const RUNS = 2;

// 받은 글을 화면에만 내는 프로그램. 파일에도 쓸 수 있는 것은 inspect 에서 하나씩 본다.
const CALM_PROGRAMS = new Set(("head tail wc cut tr diff cmp comm ls stat basename dirname realpath readlink pwd date mkdir mktemp touch rm rmdir "
  + "chmod cd true false : sleep wait which du df ps lsof uptime shasum md5 od jq column paste for do done fi } )").split(" "));
// 이 PC 의 글 검사 도구. 글을 읽기만 한다.
const CALM_SCRIPT = /(?:^|\/)(?:kdp_check|pstack_prompt_check|handoff_tidy)\.py$/;
const CALM_SED = /^(?:[\d,$]*p|\/[^\/]*\/(?:,(?:\/[^\/]*\/|\$|\d+))?p|s([\/|#,])(?:(?!\1)[^\\\n]|\\.)*\1(?:(?!\1)[^\\\n]|\\.)*\1g?)$/;
const CALM_GIT = /^(?:add|status|diff|show|log|grep|rev-parse|rev-list|merge-base|ls-files|cat-file|branch|tag|stash|notes)$/;
const HOOK_GIT = /^(?:init|clone|fetch|remote|commit|merge|push|pull|checkout|switch|restore|reset|clean|rm|mv|worktree)$/;
// 뒤에 오는 명령의 뜻을 바꿀 수 있어 글을 가를 수 없게 하는 것
const REDEFINES = /^(?:-.*|alias|unalias|function|functions|typeset|declare|eval|source|\.|exec|trap|builtin|enable|disable|hash|setopt|unsetopt|shopt|emulate|autoload|zmodload|coproc|select|repeat|foreach|case)$/;
const SHELL_TABLES = /\b(?:functions|[gs]?aliases|commands|builtins)(?:\[|\+?=)/; // zsh 가 명령을 찾는 표
const REDIRECTS_TOOLS = /^(?:PATH|path|fpath|PYTHON(?:PATH|HOME|STARTUP)|NODE_(?:OPTIONS|PATH)|EDITOR|VISUAL|GIT_(?:\w*EDITOR|CONFIG\w*|EXEC_PATH))\+?=/;
// git, 파이썬, rg, 셸이 스스로 부르는 프로그램이나 읽는 설정을 바꾸는 환경 변수
const RETARGETS = /^(?:HOME|XDG_CONFIG_HOME|BASH_ENV|\w*PAGER|RIPGREP_CONFIG_PATH|PERL5\w+|PYENV_\w+|(?:LD|DYLD)_\w+|PYTHON(?!DONTWRITEBYTECODE|UNBUFFERED|IOENCODING|UTF8|HASHSEED)\w+|GIT_(?!INDEX_FILE|AUTHOR_|COMMITTER_|TERMINAL_PROMPT|OPTIONAL_LOCKS)\w+)(?:\+?=|$)/;
// 이름만 보고 스스로 불러오는 파일. git 은 설정과 훅, 파이썬은 표준 모듈과 이름이 같은 파일이다.
const GIT_LOADS = /^(?:config(?:\.worktree)?|\.git(?:config|attributes)?|attributes|(?:pre|post|p4|commit|applypatch|prepare|reference|proc|push|sendemail|fsmonitor)-[a-z0-9-]+|update)$/i;
// PYTHON 의 known 과 CALM_SCRIPT 에서 import 로 닿는 표준 모듈(3.9, 3.11, 3.15 에서 모음)
const STANDARD_MODULES = new Set(("abc annotationlib argparse array ast asyncio atexit base64 bdb binascii bisect builtins bz2 calendar cmd code codecs codeop collections compression "
  + "concurrent configparser contextlib contextvars copy copyreg csv ctypes dataclasses datetime decimal difflib dis distutils doctest email encodings enum "
  + "errno faulthandler fcntl fnmatch fractions ftplib functools gc genericpath getopt getpass gettext glob grp gzip hashlib heapq hmac html http importlib "
  + "inspect io ipaddress itertools json keyword lib2to3 linecache locale logging lzma marshal math mimetypes mmap msvcrt multiprocessing netrc nt ntpath "
  + "nturl2path numbers opcode operator optparse os pathlib pdb pickle pkgutil platform plistlib posix posixpath pprint pwd py_compile pydoc pydoc_data "
  + "pyexpat queue quopri random re readline reprlib resource rlcompleter runpy secrets select selectors shlex shutil signal site socket socketserver "
  + "sre_compile sre_constants sre_parse ssl stat statistics string struct subprocess sys sysconfig tarfile tempfile termios textwrap threading time "
  + "tkinter token tokenize traceback tracemalloc tty types typing unicodedata unittest urllib uu uuid warnings weakref webbrowser winreg xml xmlrpc "
  + "zipfile zipimport zlib").split(" "));
const pythonLoads = (n) => /^_\w*\.py$|^\w*[$`*?[{(].*\.py$|\.pth$/.test(n) || CALM_SCRIPT.test(n) || (n.endsWith(".py") && STANDARD_MODULES.has(n.slice(0, -3)));

// 명령 하나가 글을 어떻게 쓰는지 본다. data 는 글로만 쓰는 낱말과 표준 입력, writes 는 그 글이나 파이프로 받은 글을 파일에 쓸 수 있다는 뜻이다.
// files 는 방향 바꾸기 말고 스스로 쓰는 파일, code 는 파일에 쓸 수 있는 파이썬이나 node 코드다.
function inspect({ words, stdin }) {
  const first = words.findIndex((w) => !/^\w+\+?=/.test(w.raw));
  const [program, ...args] = first < 0 ? [] : words.slice(first);
  if (words.slice(0, first < 0 ? undefined : first).some((w) => REDIRECTS_TOOLS.test(w.raw))) unsure("도구를 찾는 길을 바꿈");
  if (words.slice(0, first < 0 ? undefined : first).some((w) => RETARGETS.test(w.raw))) return { risk: RUNS, data: [] };
  if (!program) return { risk: CALM, data: [] };
  const name = program.value.replace(/^\/(?:usr\/)?bin\//, "");
  if (program.expands || !/^(?:[\p{L}\p{N}_.\/~+@%:-]+|\[\[?|[)}])$/u.test(name) || REDEFINES.test(name)) unsure("뒤의 명령을 바꿀 수 있음");

  const has = (re) => args.some((a) => re.test(a.value));
  const plain = args.filter((a) => !/^-./.test(a.value));
  const hides = args.some((a) => a.expands && /^"?[$`]/.test(a.raw)); // 옵션이나 파일이 변수에 들었을 수 있음
  switch (name) {
    case "echo": return { risk: CALM, data: args };
    case "printf": return { risk: /%[^s%b]/.test(args[0]?.value) ? RUNS : CALM, data: args[0]?.value.startsWith("-") ? [] : args };
    case "grep": case "egrep": case "fgrep": return { risk: CALM, data: plain };
    case "rg": return has(/^--(?:pre|hostname)/) ? { risk: RUNS, data: [] } : { risk: CALM, data: plain };
    case "cat": return { risk: CALM, data: stdin };
    case "tee": return { risk: CALM, data: stdin, writes: true, files: plain.map(plainText) };
    case "cp": case "mv": return { risk: CALM, data: [], writes: true, files: plain.slice(-1).map(plainText) };
    case "uniq": case "xxd": return { risk: CALM, data: [], writes: hides || plain.length > 1, files: plain.slice(1).map(plainText) };
    case "sort": {
      const out = has(/^-[^-]*o|^--o/);
      return { risk: has(/^--c/) ? RUNS : CALM, data: [], writes: hides || out, files: out ? args.map((a) => plainText(a).replace(/^-(?:-\w+=|\w*?o)/, "")) : [] };
    }
    case "awk": {
      // print 뒤의 > 는 파일에 쓴다. 다른 문장에서 수와 견주는 > 는 뺀다
      const prints = (t, re) => { const at = t.search(/\bprintf?\b/); return at >= 0 && re.test(t.slice(at)); };
      const out = args.some((a) => prints(a.value, />(?!=|\s*\d)/) || a.value.replace(/"[^"\\/]*"/g, "").split(/[;}]/).some((t) => prints(t, />/)));
      return { risk: has(/system|getline|\||^-[^F]/) ? RUNS : CALM, data: [], writes: hides || out, files: out ? ["$"] : [] };
    }
    case "sed": return { risk: CALM_SED.test(args.find((a) => a.expands || !/^(?:-[nE]+|-i|)$/.test(a.value))?.value) ? CALM : RUNS, data: [] };
    case "export": return has(REDIRECTS_TOOLS) ? unsure("도구를 찾는 길을 바꿈") : { risk: has(RETARGETS) ? RUNS : CALM, data: [] };
    case "set": return args.every((a) => /^(?:[-+][euxo]+|pipefail)$/.test(a.raw)) ? { risk: CALM, data: [] } : unsure("셸 설정을 바꿈");
    case "git": return inspectGit(args, stdin);
    case "python": case "python3": case "node": return inspectCode(name, args, stdin);
    default: return { risk: CALM_PROGRAMS.has(name) ? CALM : RUNS, data: [] };
  }
}

function inspectGit(args, stdin) {
  let k = 0;
  while (args[k]?.value.startsWith("-")) {
    const pair = args[k].value === "-C" || (args[k].value === "-c" && /^(?:user\.|core\.quotepath=)/i.test(args[k + 1]?.value));
    if (!pair && args[k].value !== "--no-pager") return { risk: RUNS, data: [] };
    k += pair ? 2 : 1;
  }
  const sub = args[k]?.value ?? "", rest = args.slice(k + 1);
  if (rest.some((a) => /^(?:-O|--o[^n]|--ext|--te)/.test(a.value))) return { risk: RUNS, data: [] }; // 프로그램을 부르거나 파일에 쓰는 옵션
  const risk = CALM_GIT.test(sub) ? CALM : HOOK_GIT.test(sub) ? HOOKS : RUNS;
  const before = (n) => rest[n - 1]?.value ?? "";
  if (/^(?:commit|merge|tag|stash|notes)$/.test(sub)) {
    const data = rest.filter((a, n) => /^(?:-[a-zA-Z]*m|--message)$/.test(before(n)) || /^(?:-m|--message=)/.test(a.value));
    if (rest.some((a, n) => /^(?:-F-|--file=-)$/.test(a.value) || (a.value === "-" && /^(?:-[a-zA-Z]*F|--file)$/.test(before(n))))) data.push(...stdin);
    return { risk, data };
  }
  if (sub === "log" || sub === "grep") return { risk, data: rest.filter((a) => /^(?!-)|^(?:--grep=|-[SG])/.test(a.value)) };
  return { risk, data: [] };
}

// 명령에 바로 적은 파이썬이나 node 코드. 아는 모듈만 쓰고 셸을 부르거나 이름을 숨기는 낱말이 없어야 글로 본다.
const PYTHON = {
  shell: /\b(?:system|popen\w*|subprocess|(?:posix_)?spawn\w*|exec\w*|eval|getattr|globals|locals|vars|fork\w*|breakpoint|sys\.modules)\b|(?<!\bre\.)\bcompile\b|__(?!name__|file__|pycache__)\w+__/i,
  imports: /\bfrom\s+([\w.]+)\s+import\b|\bimport\s+([\w.]+(?:\s+as\s+\w+)?(?:\s*,\s*[\w.]+(?:\s+as\s+\w+)?)*)/g,
  keyword: /\bimport\b/g,
  known: /^(?:argparse|ast|base64|collections|csv|dataclasses|datetime|difflib|functools|glob|hashlib|html|io|itertools|json|math|os|os\.path|pathlib|random|re|shutil|statistics|string|sys|tempfile|textwrap|time|typing|unicodedata|urllib\.parse|uuid|zipfile)$/,
};
const NODE = {
  shell: /\b(?:eval|Function|constructor|global|globalThis|this|self|Reflect|module|child_process|dlopen|createRequire|getBuiltinModule)\b|\bprocess\b(?!\.(?:argv|stdout|stderr|stdin|env|exit|exitCode|cwd)\b)|\\[ux]/,
  imports: /\brequire\(\s*["']([^"']+)["']\s*\)|\bimport\b[\w\s{},*]*?\bfrom\s*["']([^"']+)["']/g,
  keyword: /\b(?:require|import)\b/g,
  known: /^(?:node:)?(?:fs|fs\/promises|path|os|url|util|assert|crypto)$/,
};

function inspectCode(name, args, stdin) {
  const { shell, imports, keyword, known } = name === "node" ? NODE : PYTHON;
  const k = args.findIndex((a) => !/^-(?:[IBuSE]+|-input-type=module)$/.test(a.value));
  const head = args[k]?.value;
  const text = /^(?:-c|-e|-p|--eval)$/.test(head) ? args[k + 1] : (head === undefined || head === "-") && stdin.length === 1 ? stdin[0] : null;
  if (!text) return { risk: name !== "node" && CALM_SCRIPT.test(head) ? CALM : RUNS, data: [] };
  const code = text.value.normalize("NFKC");
  const names = [...code.matchAll(imports)].map((m) => m[1] ?? m[2]);
  const quiet = !text.expands && !shell.test(code) && names.length === (code.match(keyword) ?? []).length
    && names.flatMap((n) => n.split(",")).every((n) => known.test(n.trim().split(/\s/)[0]));
  return quiet ? { risk: CALM, data: [text], writes: true, code: text.value } : { risk: RUNS, data: [] };
}

// 명령들이 쓰는 파일의 이름(경로의 끝). 같은 명령에서 정한 변수는 그 값으로 보고, 그래도 모르면 "?" 로 둔다.
function writtenNames(commands) {
  const words = commands.flatMap(({ words: [head, name, , ...list], words }) => (head?.raw === "for" ? list.map((w) => ({ raw: `${name?.raw}=${w.raw}` })) : words));
  const known = new Map();
  const valuesOf = (v) => {
    if (known.has(v)) return known.get(v);
    known.set(v, ["?"]);
    const elsewhere = words.some((w) => plainText(w) === v || w.raw.startsWith(`${v}+=`) || w.raw.includes(`{${v}:=`) || w.raw.includes(`{${v}=`)); // read F, F+=, ${F:=}
    const set = elsewhere ? [] : words.filter((w) => w.raw.startsWith(`${v}=`)).flatMap((w) => namesOf(w.raw.slice(v.length + 1)));
    if (set.length) known.set(v, [...new Set(set)]);
    return known.get(v);
  };
  const namesOf = (raw) => {
    if (raw.length > 1000) return ["?"];
    const made = /^"?\$\(mktemp\b([^()<>|;&]*)\)"?$/.exec(raw); // mktemp 는 틀에 적은 이름으로 만든다
    const name = (made ? made[1].trim().split(/\s+/).pop() : raw).replace(/["'\\]/g, "").replace(/\$\((?:[^()]|\([^()]*\))*\)|`[^`]*`/g, "$?").replace(/^[^]*\/(?![^{]*\})/, "");
    const variable = /^\$\{?(\w+)\}?$/.exec(name);
    return variable ? valuesOf(variable[1]) : [/[$`*?[{(]/.test(name) && !/\.\w+$/.test(name) ? "?" : name];
  };
  return [...new Set(commands.flatMap((c) => [...c.targets.map(plainText), ...(c.use.files ?? [])]).flatMap(namesOf))].filter(Boolean);
}

// 같은 명령에서 쓴 파일을 스스로 불러올 수 있는 프로그램은 글을 실행한다고 본다.
function raiseLoaders(commands, written) {
  const inCode = [...new Set(commands.flatMap((c) => [...(c.use.code ?? "").matchAll(/(["'])([^"'\n]*)\1/g)].map((m) => m[2])))];
  const textFile = commands.some((c) => c.use.data.length && !c.use.code && (c.targets.length || c.use.writes));
  const seen = new Map();
  const loader = (name, git) => {
    const module = (n) => /^python3?$/.test(name) && pythonLoads(n);
    const loads = (n) => n === "?" || n.toLowerCase() === name || (git && GIT_LOADS.test(n)) || module(n);
    // 코드 안의 이름은 고칠 파일을 적은 것일 때가 많아, 글을 받은 파일을 옮길 수 있을 때만 모듈로 본다
    const loadsInCode = (at) => at.endsWith(`/${name}`) || (git && GIT_LOADS.test(at.replace(/^.*\//, ""))) || (textFile && module(at.replace(/^.*\//, "")));
    return written.some(loads) || inCode.some(loadsInCode);
  };
  for (const c of commands) {
    const name = c.words.find((w) => !/^\w+\+?=/.test(w.raw))?.value.replace(/^.*\//, "");
    if (!name) continue;
    const git = isGit(c) || c.words.some((w) => CALM_SCRIPT.test(w.value)); // handoff_tidy.py 는 git 을 부른다
    const key = `${name} ${git}`;
    if (!seen.has(key)) seen.set(key, loader(name, git));
    if (seen.get(key)) c.use.risk = RUNS;
  }
}

// 실행되지 않는 것이 확실한 글을 뺀 명령. 읽지 못하면(너무 깊어 멈춘 때도) 원래 글 그대로다.
function liveText(src) {
  try { return cutText(src); } catch { return src; }
}

function cutText(src) {
  if (SHELL_TABLES.test(src)) unsure("명령을 찾는 표를 바꿈");
  const shell = readShell(src), { commands, comments, grouped } = shell;
  for (const c of commands) c.use = inspect(c);
  const written = writtenNames(commands);
  raiseLoaders(commands, written);
  // git 이 스스로 부르는 파일을 고치면 git 도 글을 실행할 수 있다
  const makesHook = (c) => [...c.targets.map(plainText), ...(/^(?:cp|mv|tee)$/.test(c.words[0]?.value) ? c.words.map((w) => w.value) : [])].some((t) => /\.git(?:\/|config|attributes)|hooks\//.test(t));
  const risk = shell.opaque || (commands.some(makesHook) && commands.some(isGit)) ? RUNS : Math.max(CALM, ...commands.map((c) => c.use.risk));

  // 치환 안의 명령이면, 그 출력을 받는 낱말도 글로만 쓰이고 rule 을 지켜야 한다
  const received = (c, rule) => !c.host || (c.host.text && c.host.cmd.use.data.includes(c.host.text) && rule(c.host.cmd));
  // 출력이 파일이나 다른 프로그램으로 가지 않는다
  const ends = (c) => !grouped && !c.targets.length && !c.use.writes && (!c.piped || (c.into?.use.risk === CALM && !isGit(c.into) && ends(c.into)));
  const shown = (c) => ends(c) && received(c, shown);
  // 커밋 메시지는 git 으로 다시 꺼내 실행할 수 있으므로, git 을 부르는 명령의 출력이 모두 화면으로 가야 한다
  const namesGit = (c) => [...c.words, ...c.stdin].some((t) => /\bgit\b|COMMIT_EDITMSG/.test(t.value));
  const keptInGit = commands.filter(namesGit).every((c) => shown(c) && c.use.risk < RUNS);
  // git 훅은 문서 파일에 쓴 글을 돌리지 않는다. 같은 명령에서 코드 파일로 옮길 수 있으면 문서로 보지 않는다
  const documents = written.every((n) => /\.(?:md|txt)$/.test(n)) && commands.every((c) => !c.use.code);
  const intoDocument = (c) => risk === HOOKS && documents && c.targets.length && !c.piped && !c.use.writes;
  const settled = (c) => (risk === CALM || intoDocument(c) || (ends(c) && (!isGit(c) || keptInGit))) && received(c, settled);
  const dead = [...comments, ...commands.filter(settled).flatMap((c) => c.use.data.flatMap((t) => t.spans))].sort((a, b) => a[0] - b[0]);
  let live = "", from = 0;
  for (const [a, b] of dead) { live += src.slice(from, a); from = b; }
  return live + src.slice(from);
}

// ---------- 차례로 실행되는 명령 ----------
//
// 글을 Token 으로 나누고, 셸처럼 차례로 따라가며 명령마다 Step 을 만든다.
//
//   Token { raw, value, op, subst, scripts }  raw 는 적힌 그대로, value 는 따옴표와 역슬래시를 벗긴 글이다. op 는 `;` 나 `(` 같은 기호라는 뜻이다.
//         scripts 는 따옴표, 치환, heredoc 안의 글을 다시 나눈 Token[] 들이다. 셸에 넘긴 글인지 알 수 없으므로 모두 명령으로 본다.
//         subst 는 `$(` 나 백틱의 첫 낱말이라는 뜻이다.
//   Step  { words, places, calls, subst }  words 는 낱말의 value, places 는 명령이 실행될 수 있는 폴더, calls 는 부르는 git 이다(gitCalls).
//   Place { dir, sure, lost, prev, stack }  알 수 없는 폴더는 dir 이 null 이다. 변수로 옮긴 폴더는 값을 알아도 sure 가 false 이고, rm 은 sure 인 폴더만 믿는다.
//         lost 는 변수 때문이 아니라 폴더가 MOST 보다 많아져 알 수 없다는 뜻이다. prev 는 `cd -` 로, stack 은 popd 로 돌아갈 폴더다.
//   After { ok, fail }  명령이 성공했을 때와 실패했을 때, 뒤의 명령이 실행되는 Place[]. exit 는 둘 다 비어 있다.

const REDIRECT = /\d*(&>>?|<<<|<<-?|<>|>>|>\||>&|<&|<(?!\()|>(?!\())/y;
const OPERATOR = /&&|\|[|&]?|;[;&]?|[&()\n]/y;
const ANSI_QUOTE = /\$'((?:[^'\\]|\\[^])*)'/y;
const PARAMETER = /\$\{[^{}$`()]*\}/y;
const LEADING = /^(?:\w+\+?=|(?:then|do|else|elif|time|command|builtin|export)$)/;
/** 낱말이 부르는 프로그램의 이름. 경로로 불러도 같다. */
const program = (word = "") => (/\s/.test(word) ? "" : word.replace(/^.*\//, ""));

function readTokens(src) {
  const endless = new Set(); // 여기부터 끝까지 나오지 않는 heredoc 의 끝 표시
  let i = 0;
  const take = (re) => { re.lastIndex = i; const found = re.exec(src); if (found) i = re.lastIndex; return found; };
  const ahead = (re) => re.test(src.slice(i, i + 2));

  // 명령의 나열. nested 면 닫는 괄호까지 읽는다
  function read(nested) {
    const tokens = [], heredocs = [];
    for (let depth = 0; ;) {
      take(/(?:[ \t\r]|\\\n)+/y);
      let found;
      if (i >= src.length) return tokens;
      if (src[i] === "#") take(/[^\n]*/y);
      else if ((found = take(REDIRECT))) {
        take(/[ \t]*/y);
        const { value: until, scripts } = readWord();
        tokens.push({ raw: "", value: "", scripts }); // 쓰거나 읽는 파일은 인자가 아니다. 안의 치환과 <<< 의 글만 본다
        if (/^<<-?$/.test(found[1])) heredocs.push({ until, scripts, tabs: found[1] === "<<-" });
      } else if ((found = take(OPERATOR))) {
        const [raw] = found;
        if (raw === ")" && nested && !depth) return tokens;
        if (raw === "(") depth++;
        if (raw === ")" && depth) depth--;
        if (raw !== "\n") tokens.push({ raw, op: true });
        else {
          if (!tokens.at(-1)?.op || tokens.at(-1).raw === ")") tokens.push({ raw: ";", op: true });
          heredocs.splice(0).forEach(readHeredoc);
        }
      } else tokens.push(readWord());
    }
  }

  function readWord() {
    const word = { raw: "", value: "", scripts: [] }, from = i;
    while (i < src.length && (ahead(/^[^ \t\r\n;|&<>()]/) || ahead(/^[<>]\(/))) {
      let found;
      if (src[i] === "\\") { if (src[i + 1] !== "\n") word.value += src[i + 1] ?? ""; i += 2; }
      else if (src[i] === '"') readDouble(word);
      else if (src[i] === "'") { i++; quote(word, take(/[^']*/y)[0]); i++; }
      else if ((found = take(ANSI_QUOTE))) { const text = found[1].replace(/\\([^])/g, "$1"); quote(word, text, `$${text}`); }
      else if ((found = take(PARAMETER))) word.value += found[0];
      else if (ahead(/^(?:`|[$<>]\()/)) word.value += readSubstitution(word);
      else word.value += src[i++];
    }
    word.raw = src.slice(from, i);
    return word;
  }

  // 따옴표로 감싼 글. 낱말 중간에서 시작했으면(`"clean":"rm -rf dist"`) 첫 낱말은 앞에 붙은 글까지다
  function quote(word, text, shown = text) {
    if (/\s/.test(text)) {
      const script = readTokens(text);
      if (script[0]?.value) script[0].value = word.value.slice(-99).replace(/^[^]*\s/, "") + script[0].value;
      word.scripts.push(script);
    }
    word.value += shown;
  }

  function readDouble(word) {
    let text = "", shown = ""; // 치환은 readSubstitution 이 읽으므로 text 에는 자리만 남긴다
    for (i++; i < src.length && src[i] !== '"';) {
      const escaped = take(/\\([^])/y);
      if (ahead(/^(?:`|\$\()/) && !escaped) { shown += readSubstitution(word); text += "$()"; continue; }
      const piece = !escaped ? src[i++] ?? "" : escaped[1] === "\n" ? "" : /[$`"\\]/.test(escaped[1]) ? escaped[1] : escaped[0];
      text += piece;
      shown += piece;
    }
    i++;
    quote(word, text, shown);
  }

  // $( ), 백틱, <( ), >( )
  function readSubstitution(word) {
    const from = i, tick = src[i] === "`";
    i += tick ? 1 : 2;
    const tokens = tick ? readTokens(take(/(?:[^`\\]|\\[^])*/y)[0].replace(/\\([$`\\])/g, "$1")) : read(true);
    if (tick) i++;
    if (tokens[0]) tokens[0].subst = /[$`]/.test(src[from]);
    word.scripts.push(tokens);
    return src.slice(from, i);
  }

  // 끝 표시가 없으면 본문을 뒤에 이어지는 명령으로 읽는다
  function readHeredoc({ until, scripts, tabs }) {
    if (endless.has(until)) return;
    for (let row = i; row < src.length;) {
      const end = src.indexOf("\n", row) < 0 ? src.length : src.indexOf("\n", row), text = src.slice(row, end);
      if ((tabs ? text.replace(/^\t+/, "") : text) === until) { scripts.push(readTokens(src.slice(i, row))); i = end; return; }
      row = end + 1;
    }
    endless.add(until);
  }

  return read(false);
}

const MOST = 500; // 폴더가 이보다 많아지면 나머지는 알 수 없는 폴더 하나로 친다. 상대 경로의 cd 를 거듭하면 배로 늘어난다
const LOST = { dir: null, sure: false, lost: true, prev: null, stack: [] };
function union(...lists) {
  const all = [...new Set(lists.flat())]; // steps 는 값이 같은 Place 를 하나만 둔다
  return all.length > MOST ? [...all.slice(0, MOST), LOST] : all;
}
// 이때까지 따라가지 못하면 거절한다. settings.json 에 등록한 시간 제한(60초)을 넘기면 판정 없이 끝난다
const until = performance.now() + 3000;
function inTime() {
  if (performance.now() > until) decide("deny", "명령이 길어 끝까지 따라가지 못했습니다. 무엇을 지우는지 확인할 수 없어 거절합니다. 명령을 나눠 실행하세요. 긴 글을 넘기는 명령이면 글을 파일에 먼저 적고, 지우는 명령은 따로 실행하세요.");
}
const some = (places, otherwise) => (places.length ? places : otherwise); // 끝난 뒤에 적힌 명령도 판정하도록 places 를 비워 두지 않는다

function steps(text) {
  const out = [], vars = new Map([["HOME", os.homedir()]]);
  // 폴더가 수백 개면 명령마다 긴 경로를 다시 만들고 견주는 데 시간이 다 든다. 그래서 옮긴 결과를 적어 두고 다시 쓴다
  const known = new Map(), trips = new Map();
  const one = (place) => {
    const key = createHash("sha1").update(JSON.stringify(place)).digest("base64"); // 긴 글을 그대로 두면 메모리가 모자라 훅이 죽는다
    if (!known.has(key)) known.set(key, place);
    return known.get(key);
  };

  /** tokens 를 places 에서 실행한다고 보고 따라간다. 다 실행한 뒤의 폴더를 낸다. */
  function follow(tokens, places) {
    let k = 0;
    const next = (re) => k < tokens.length && re.test(tokens[k].raw);

    function list(from, closer) {
      let after = { ok: from, fail: [] };
      while (k < tokens.length && !next(closer)) {
        if (tokens[k].op && !next(/^\($/)) k++; // 짝이 없는 닫는 괄호도 지나간다
        else after = chain(from = some(union(after.ok, after.fail), from));
      }
      return after;
    }

    function chain(from) { // && 와 || 로 이은 것
      let after = pipeline(from);
      while (next(/^(?:&&|\|\|)$/)) {
        const and = tokens[k++].raw === "&&", then = pipeline(some(and ? after.ok : after.fail, from));
        after = and ? { ok: then.ok, fail: union(after.fail, then.fail) } : { ok: union(after.ok, then.ok), fail: then.fail };
      }
      return next(/^&$/) ? { ok: from, fail: from } : after;
    }

    function pipeline(from) { // 파이프로 이은 명령은 하위 셸에서 실행된다. zsh 는 마지막 것만 지금 셸에서 실행한다
      let after = command(from);
      if (!next(/^\|&?$/)) return after;
      while (next(/^\|&?$/)) { k++; after = command(from); }
      return { ok: union(from, after.ok), fail: union(from, after.fail) };
    }

    function command(from) {
      if (next(/^!$/)) { k++; const { ok, fail } = command(from); return { ok: fail, fail: ok }; }
      const compound = next(/^(?:[({]|if|case|for|select|while|until)$/) && tokens[k++].raw;
      if (!compound) return simple(from);
      let after = { ok: from, fail: from };
      if (compound === "(") list(from, /^\)$/);
      else if (compound === "{") after = list(from, /^\}$/);
      else if (compound === "if") after = branches(from);
      else if (compound === "case") {
        for (;; k++) {
          const { ok, fail } = list(from, /^(?:;[;&]|esac)$/);
          after = { ok: union(after.ok, ok, fail), fail: [] };
          if (!next(/^;/)) break;
        }
      } else {
        const test = list(from, /^do$/);
        k++;
        const body = list(some(compound === "until" ? test.fail : test.ok, from), /^done$/);
        after = { ok: union(test.ok, test.fail, body.ok, body.fail), fail: [] };
      }
      for (k++; k < tokens.length && !tokens[k].op; k++) inside(tokens[k], from); // 묶음 뒤의 방향 바꾸기
      return after;
    }

    function branches(from) {
      let done = [], rest = from; // rest 는 앞의 조건이 모두 거짓일 때의 폴더
      do {
        const test = list(rest, /^then$/);
        k++;
        const { ok, fail } = list(some(test.ok, rest), /^(?:elif|else|fi)$/);
        done = union(done, ok, fail);
        rest = some(test.fail, rest);
      } while (next(/^elif$/) && ++k);
      if (next(/^else$/)) { k++; const { ok, fail } = list(rest, /^fi$/); rest = union(ok, fail); }
      return { ok: union(done, rest), fail: [] };
    }

    function simple(from) {
      inTime();
      const words = [];
      while (k < tokens.length && (!tokens[k].op || next(/^\($/))) {
        if (!tokens[k].op) words.push(tokens[k++]);
        else { k++; list(from, /^\)$/); k++; } // 배열, 함수, 코드의 괄호
      }
      const named = words.filter((w) => w.raw).map((w) => w.value), at = named.findIndex((w) => !LEADING.test(w)), name = program(named[at]);
      if (named.length) out.push({ words: named, places: from, calls: gitCalls(named, from, vars), subst: words[0].subst });
      const passed = words.flatMap((w) => inside(w, from));
      for (const w of named) { const set = /^(\w+)=(.*)$/.exec(w); if (!set) break; vars.set(set[1], valueOf(set[2], vars)); }
      if (name === "exit") return { ok: [], fail: [] };
      if (name === "eval") return { ok: union(from, passed), fail: [] };
      if (!/^(?:cd|pushd|popd)$/.test(name)) return { ok: from, fail: from };
      const to = named.slice(at + 1).find((w) => w === "-" || !w.startsWith("-"));
      const trip = JSON.stringify([name, to, to && valueOf(to, vars)]);
      if (!trips.has(trip)) trips.set(trip, new Map());
      const seen = trips.get(trip);
      for (const place of from) if (!seen.has(place)) seen.set(place, moved(place, name, to, vars).map(one));
      const went = from.map((place) => seen.get(place));
      // 위 폴더, 홈, 되돌아가기는 돌아갈 곳이 없을 때만 실패한다
      return { ok: union(went.flat()), fail: to === undefined || /^(?:[\/~-]|(?:\.\.\/?)+)$/.test(to) ? from.filter((_, n) => !went[n].length) : from };
    }

    const inside = ({ scripts }, from) => scripts.flatMap((script) => follow(script, from));

    const { ok, fail } = list(places, /^(?!)/);
    return some(union(ok, fail), places);
  }

  follow(readTokens(text), [{ dir: path.resolve(cwd), sure: true, lost: false, prev: null, stack: [] }]);
  return out;
}

/** 변수를 같은 명령에서 정한 값이나 환경 변수로, 맨 앞의 ~ 를 홈 폴더로 바꾼 글. 모르는 값이나 치환이 있으면 null 이다. */
function valueOf(text, vars) {
  let known = true;
  const value = text.replace(/^~(?=\/|$)/, os.homedir()).replace(/\$(?:(\w+)|\{(\w+)\})/g, (_, a, b) => vars.get(a ?? b) ?? process.env[a ?? b] ?? ((known = false), ""));
  return known && !/[$`]/.test(value) ? value : null;
}

/** dir 에서 to 로 옮긴 폴더. */
function resolve({ dir, sure, lost }, to, vars) {
  const value = valueOf(to, vars), absolute = path.isAbsolute(value ?? ""), literal = to !== "" && !/[$`]|^~[^/]/.test(to);
  return { dir: value === null || (dir === null && !absolute) ? null : path.resolve(dir ?? "/", value), sure: literal && (sure || absolute), lost: literal && lost && !absolute };
}

/** place 에서 cd, pushd, popd 가 성공했을 때의 Place. 돌아갈 폴더가 없으면 성공하지 못하므로 비어 있다. */
function moved(place, name, to, vars) {
  const here = { dir: place.dir, sure: place.sure, lost: place.lost }, [top, ...rest] = place.stack, back = name === "popd" || (name === "pushd" && to === undefined);
  const spot = back ? top : name === "cd" && to === "-" ? place.prev : resolve(here, to ?? "~", vars);
  const stack = name === "cd" ? place.stack : name === "popd" ? rest : [here, ...(back ? rest : place.stack)];
  return spot ? [{ ...spot, prev: here, stack }] : [];
}

/**
 * 명령이 부르는 git 의 { verb, args, dir, repo, listed }. 실행될 수 있는 폴더마다 하나다. 하위 명령 앞의 전역 옵션은 몇 개든 건너뛴다.
 * repo 는 저장소를 고르는 옵션, listed 는 인자를 xargs 로도 받는다는 뜻이다.
 */
function gitCalls(words, places, vars) {
  const i = words.findIndex((w) => program(w) === "git"), repo = [], into = [];
  if (i < 0) return [];
  let k = i + 1;
  for (; words[k]?.startsWith("-"); k++) {
    const [option, value = words[k + 1] ?? ""] = words[k].split(/=(.*)/s);
    if (option === "-C") into.push(value);
    else if (/^--(?:git-dir|work-tree)$/.test(option)) repo.push(`${option}=${valueOf(value, vars)}`);
    if (/^(?:-[Cc]|--(?:git-dir|work-tree|namespace|config-env|attr-source))$/.test(words[k])) k++;
  }
  const dirs = new Set(places.map((place) => into.reduce((at, to) => resolve(at, to, vars), place).dir));
  return [...dirs].map((dir) => ({ verb: program(words[k]), args: words.slice(k + 1), dir, repo, listed: words.slice(0, i).some((w) => program(w) === "xargs") }));
}

// ---------- rm 재귀 삭제 ----------

// 변수가 든 대상은 정적으로 확인할 수 없다. 예전에는 ask 했는데, 검증 서브에이전트의
// `S=<scratchpad>/x; rm -rf $S` 가 사용자가 자리를 비운 동안 몇 시간씩 멈췄다(2026-11-16 조사).
// 변수를 펼쳐 허용하는 방식은 관문 검증에서 세 번 뚫렸으므로, 즉시 거절하고 돌아갈 길을 알려 준다.
const VAR_DENY = "변수나 명령 치환이 든 rm 재귀 삭제는 대상을 확인할 수 없어 거절합니다. "
  + "임시 폴더를 비워 다시 쓰려는 것이면 지우지 말고 `S=$(mktemp -d <scratchpad>/이름.XXXXXX)` 처럼 새 폴더를 만들어 쓰세요. "
  + "꼭 지워야 하면 변수 대신 경로를 글자 그대로 적어 다시 실행하세요. 작업 디렉터리 안이면 권한 설정을 따르고, 밖이면 사용자 승인을 묻습니다.";

const MANY_DENY = "앞에서 cd 를 거듭해 따라갈 폴더가 너무 많아져, 어느 폴더에서 지우는지 알 수 없습니다. "
  + "옮겨서 하는 일을 `(cd web && npm test)` 처럼 괄호로 묶거나, 옮길 폴더나 지울 대상을 절대 경로로 적거나, 명령을 나눠 실행하세요.";

function rmPathProblem(p, dir) {
  if (/[$`]/.test(p)) return `'${p}' 에 셸 변수/치환이 포함되어 정적 확인이 불가합니다.`;
  if (p.startsWith("~")) return `'${p}' 가 홈 디렉터리를 가리킵니다.`;
  // 셸이 글자와 다르게 펼치는 경로는 정적으로 확인할 수 없다(2026-11-16 관문 검증에서 찾음).
  if (p.startsWith("=")) return `'${p}' 를 zsh 가 명령 경로로 펼칠 수 있습니다.`;
  if (/[{}\\'"]/.test(p)) return `'${p}' 에 셸이 펼치는 글자(중괄호, 역슬래시, 따옴표)가 있습니다.`;
  if (/[*?[]/.test(p) && p.split("/").includes("..")) return `'${p}' 의 글로브 뒤 .. 를 정적으로 확인할 수 없습니다.`;
  const root = path.resolve(cwd);
  if (root === os.homedir()) return "cwd 가 홈 디렉터리라 프로젝트 내부 판정을 적용할 수 없습니다.";
  let q = p;
  const g = q.search(/[*?[]/);
  if (g >= 0) q = q.slice(0, g);
  const abs = path.resolve(dir ?? "/", q || "."); // dir 을 모를 때는 절대 경로만 여기까지 온다
  if (abs === root) return `'${p}' 가 작업 디렉터리 전체를 대상으로 합니다.`;
  if (!abs.startsWith(root + path.sep)) return `'${p}' 가 작업 디렉터리(${root}) 밖입니다.`;
  const gitDir = path.join(root, ".git");
  if (abs === gitDir || abs.startsWith(gitDir + path.sep)) return `'${p}' 가 .git 저장소를 대상으로 합니다.`;
  return null;
}

function analyzeRm(all) {
  const links = new Set(); // 같은 명령에서 만든 링크. 뒤에 / 를 붙여 지우면 링크가 가리키는 폴더의 내용이 지워진다
  for (const step of all) {
    inTime();
    const { words, places } = step;
    const ln = words.findIndex((w) => program(w) === "ln");
    if (ln >= 0 && words.slice(ln).some((w) => /^-\w*s/.test(w))) {
      const names = words.slice(ln + 1).filter((w) => !w.startsWith("-"));
      if (names.length) for (const { dir } of places) if (dir) links.add(path.resolve(dir, names.length > 1 ? names.at(-1) : path.basename(names[0])));
    }
    const i = words.findIndex((w) => program(w) === "rm");
    if (i < 0 || /^(?:git|npm|pnpm|yarn)$/.test(program(words[i - 1])) || step.calls[0]?.verb === "rm") continue; // git rm / npm rm 등
    const rest = words.slice(i + 1);
    if (!rest.some((t) => /^-[A-Za-z]*[rR]/.test(t) || t === "--recursive")) continue;
    if (i === 0 && step.subst)
      return { ask: "명령 치환($()/백틱) 내부의 rm 재귀 삭제는 대상 경로를 정적으로 확인할 수 없습니다. git rm 을 우선 시도하거나 사용자 승인을 받으세요." };
    if (words.slice(0, i).some((w) => /^(?:xargs|-(?:exec|ok)(?:dir)?)$/.test(w)))
      return { ask: "xargs 나 find 경유 rm 재귀 삭제는 대상 경로를 정적으로 확인할 수 없습니다. 경로를 명시한 rm 또는 git rm 으로 바꾸거나 사용자 승인을 받으세요." };
    const targets = rest.filter((t) => t && !t.startsWith("-"));
    if (targets.length === 0)
      return { ask: "rm 재귀 삭제의 대상 경로를 확인할 수 없습니다." };
    for (const p of targets) {
      inTime();
      if (/[$`]/.test(p)) return { deny: `rm 재귀 삭제 거절: '${p}'. ${VAR_DENY}` };
      const unknown = /^[~\/]/.test(p) ? [] : places.filter(({ sure }) => !sure);
      if (unknown.length && unknown.every(({ lost }) => lost)) return { deny: `rm 재귀 삭제 거절: '${p}'. ${MANY_DENY}` };
      if (unknown.length) return { deny: `rm 재귀 삭제 거절: 앞의 cd 에 변수나 명령 치환이 있어 '${p}' 가 어느 폴더의 것인지 알 수 없습니다. ${VAR_DENY}` };
      const problems = places.map(({ dir }) => rmPathProblem(p, dir)
        ?? ([...links].some((l) => `${path.resolve(dir ?? "/", p)}${p.endsWith("/") ? "/" : ""}`.startsWith(`${l}/`)) ? `'${p}' 는 같은 명령에서 만든 링크를 거칩니다.` : null));
      const problem = problems.find(Boolean);
      if (problem)
        return { ask: `rm 재귀 삭제 보류: ${problem} ${problems.includes(null) ? "앞의 cd 가 실패하거나 실행되지 않으면 그렇습니다. " : ""}git rm 을 우선 시도하거나 사용자 승인을 받으세요.` };
    }
  }
  return {};
}

// ---------- git 파괴 명령 백업 ----------

const operands = (args) => args.filter((a) => !a.startsWith("-"));
const flags = (args) => args.filter((a) => /^-[a-zA-Z]/.test(a)).join("");

/**
 * 추적하는 파일의 커밋하지 않은 변경을 버리는지. checkout 과 switch 는 가지를 옮기는 데도 쓰므로, 파일이나 -f 를 주었을 때만이다.
 * 변수, 치환, xargs 로 넘긴 것은 파일인지 알 수 없으므로 버린다고 본다.
 */
function discardsTracked({ verb, args, dir, listed }) {
  if (verb === "restore") return true;
  if (verb === "reset") return args.includes("--hard");
  if (!/^(?:checkout|switch)$/.test(verb)) return false;
  if (args.includes("--force") || args.includes("--discard-changes") || flags(args).includes("f")) return true;
  return verb === "checkout" && (listed || args.includes("--") || operands(args).some((p) => /^:|[*?[$`]/.test(p) || (dir !== null && fs.existsSync(path.resolve(dir, p)))));
}

// 사용자에게 물을 이유와 알릴 글. 한 저장소의 사본을 만들지 못해도 나머지 저장소의 사본은 남기도록, 모두 본 뒤에 낸다.
const asks = new Set(), notices = new Set();

function backupTracked(git, origin) {
  try {
    const sha = git(["stash", "create"]);
    if (sha) appendLog([`stash-backup ${sha} ${origin}`]);
  } catch {
    let changed = "?";
    try { changed = git(["status", "--porcelain", "--untracked-files=no"]); } catch {}
    if (changed) asks.add("git 이 버릴 변경의 사본을 만들지 못했습니다. 병합 충돌을 푸는 중이거나, 첫 커밋 전이거나, git add -N 한 파일이 있으면 만들 수 없습니다. 이대로 실행하면 커밋하지 않은 변경을 되살릴 수 없습니다.");
  }
}

/** git clean 에 적힌 인자 가운데 지울 것을 정하는 옵션과 경로. 경로에 변수가 있으면 알 수 없으므로 경로를 빼고 저장소 전체를 본다. */
function cleanArgs(args) {
  const options = [], paths = [];
  for (let k = 0; k < args.length; k++) {
    const arg = args[k], [, letters, exclude, pattern] = /^-([a-df-zA-Z]*)(e?)([^]*)$/.exec(arg) ?? [];
    if (arg === "--") { paths.push(...args.slice(k + 1)); break; }
    if (letters === undefined) paths.push(arg);
    else if (/^--(?:force|exclude=.*)$/s.test(arg)) options.push(arg);
    else if (arg === "--exclude" || exclude) options.push(`-${letters.replace(/[^dfxX]/g, "")}e`, (exclude && pattern) || (args[++k] ?? ""));
    else if (/[dfxX]/.test(letters)) options.push(`-${letters.replace(/[^dfxX]/g, "")}`);
  }
  return [...options, "--", ...(paths.some((p) => /[$`]/.test(p)) ? [] : paths.filter(Boolean))];
}

/** 지워질 파일을 git 에게 물어 묶어 둔다. */
function backupClean(git, top, { args, dir }, origin) {
  let files = [];
  try {
    files = git(["-c", "core.quotepath=false", "clean", "-n", ...cleanArgs(args)]).split("\n")
      .map((l) => (l.match(/^Would remove (.+)$/) || [])[1])
      .filter(Boolean).map((f) => path.relative(top, path.resolve(fs.realpathSync(dir), f)));
  } catch (e) {
    asks.add(`git clean 백업용 dry-run 실패: ${String(e.message || e).slice(0, 120)}`);
  }
  if (files.length === 0) return;
  try {
    const listFile = path.join(os.tmpdir(), `bash-guard-clean-${process.pid}.list`);
    fs.writeFileSync(listFile, files.join("\n") + "\n");
    let kb = 0;
    try {
      kb = parseInt(run("sh", ["-c", `tr '\\n' '\\0' < '${listFile}' | xargs -0 du -sk 2>/dev/null | awk '{s+=$1} END{print s+0}'`], { cwd: top }), 10) || 0;
    } catch {}
    // 한도(2000개 / 256MB) 초과 시 내용 백업은 생략하고 목록만 로깅
    const fits = files.length <= 2000 && kb <= 262144;
    if (fits) {
      const trashDir = path.join(os.homedir(), ".claude-trash");
      fs.mkdirSync(trashDir, { recursive: true });
      const tarPath = path.join(trashDir, `git-clean-${stamp()}.tar.gz`);
      run("tar", ["-czf", tarPath, "-T", listFile], { cwd: top, timeout: 60000 });
      appendLog([`clean-backup ${tarPath} files=${files.length} size=${kb}KB ${origin}`]);
    } else {
      appendLog([
        `clean-backup-skipped files=${files.length} size=${kb}KB (한도 초과, 목록만 기록) ${origin}`,
        ...files.map((f) => `  would-remove ${f}`),
      ]);
    }
    fs.unlinkSync(listFile);
    if (!fits) notices.add(`git clean 이 지울 것이 많아(${files.length}개, ${Math.ceil(kb / 1024)}MB) 사본을 남기지 못했습니다. 지울 파일의 목록만 ~/.claude-trash/logs/discard-backups.log 에 적었습니다.`);
  } catch (e) {
    asks.add(`git clean 백업 실패: ${String(e.message || e).slice(0, 120)}`);
  }
}

function logRefDeletes(git, { verb, args }, origin) {
  const kind = verb === "tag" ? (/d/.test(flags(args)) || args.includes("--delete")) && "tag-delete"
    : (/D/.test(flags(args)) || ((/d/.test(flags(args)) || args.includes("--delete")) && (/f/.test(flags(args)) || args.includes("--force")))) && "branch-delete";
  if (!kind) return;
  appendLog(operands(args).map((name) => {
    try { return `${kind} ${name} ${git(["rev-parse", "--verify", name])} ${origin}`; } catch { return `${kind} ${name} (rev-parse 실패) ${origin}`; }
  }));
}

// ---------- 메인 ----------

let all;
try { all = steps(liveText(cmd)); } catch { decide("ask", "명령이 너무 깊게 겹쳐 있어 무엇을 지우는지 확인할 수 없습니다."); }
const rm = analyzeRm(all);
if (rm.deny) decide("deny", rm.deny);
if (rm.ask) decide("ask", rm.ask);

const done = new Set(); // 같은 저장소의 같은 일은 한 번만 한다
for (const call of all.flatMap((step) => step.calls)) {
  const discards = discardsTracked(call), cleans = call.verb === "clean";
  if (!discards && !cleans && !/^(?:branch|tag)$/.test(call.verb)) continue;
  if (call.dir === null) {
    if (discards || cleans) notices.add("어느 폴더의 저장소인지 알 수 없어 git 이 버릴 변경의 사본을 남기지 못했습니다.");
    continue;
  }
  if (!fs.existsSync(call.dir)) continue; // 실행될 수 있는 폴더는 수백 개일 수 있다. 없는 폴더마다 git 을 부르면 시간 제한을 넘긴다
  const git = (args) => run("git", [...call.repo, ...args], { cwd: call.dir }), origin = `cwd=${call.dir} :: ${cmd}`;
  let top;
  try { top = git(["rev-parse", "--show-toplevel"]); } catch { continue; } // 저장소가 아님
  const key = JSON.stringify(discards ? [top] : cleans ? [top, call.dir, call.args] : [top, call.verb, call.args]);
  if (done.has(key)) continue;
  done.add(key);
  if (discards) backupTracked(git, origin);
  else if (cleans) backupClean(git, top, call, origin);
  else logRefDeletes(git, call, origin);
}
if (asks.size) decide("ask", [...asks, ...notices].join(" "));
if (notices.size) process.stdout.write(JSON.stringify({ systemMessage: `[bash-guard] ${[...notices].join(" ")}` }));
