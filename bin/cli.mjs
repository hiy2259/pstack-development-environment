#!/usr/bin/env node
// `npx --allow-git=all github:hiy2259/pstack-development-environment` 의 입구. 운영체제와 미리 필요한 프로그램을 보고, 인자를 그대로 install.py 에 넘긴다.
// 명령과 옵션은 install.py 가 정한다. 여기서 읽는 옵션은 --install-programs 하나다. 다른 패키지는 쓰지 않는다.
import { spawn, spawnSync } from 'node:child_process';
import { accessSync, constants as files, readFileSync, readSync, statSync } from 'node:fs';
import { constants as system, homedir, release } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { isatty } from 'node:tty';
import { fileURLToPath } from 'node:url';

const HERE = dirname(dirname(fileURLToPath(import.meta.url)));

// ── 이 PC ──────────────────────────────────────────────────────

const OS = process.platform;
const WSL = OS === 'linux' && /microsoft/i.test(release());
const ROOT = process.getuid?.() === 0;
const UBUNTU = ubuntuVersion();
const LOCAL_BIN = join(homedir(), '.local/bin');   // Claude Code 가 설치되는 자리
const PATH_HAS_LOCAL_BIN = (process.env.PATH ?? '').split(delimiter).includes(LOCAL_BIN);
if (!PATH_HAS_LOCAL_BIN) process.env.PATH = `${process.env.PATH ?? ''}${delimiter}${LOCAL_BIN}`;

function ubuntuVersion() {
  try {
    const text = readFileSync('/etc/os-release', 'utf8');
    return /^ID=ubuntu$/m.test(text) ? /^VERSION_ID="?([\d.]+)/m.exec(text)?.[1] : undefined;
  } catch { return undefined; }
}

/** PATH 에서 찾은 프로그램. 부르기만 해도 설치 창을 띄우는 macOS 의 껍데기와, WSL 의 PATH 에 섞인 Windows 쪽 프로그램은 뺀다. */
function which(name) {
  for (const folder of process.env.PATH.split(delimiter)) {
    const path = join(folder || '.', name);
    if (WSL && path.startsWith('/mnt/')) continue;
    try {
      accessSync(path, files.X_OK);
      if (!statSync(path).isFile()) continue;
    } catch { continue; }
    if (OS === 'darwin' && /^\/usr\/bin\/(git|python3)$/.test(path) && spawnSync('xcode-select', ['-p']).status !== 0) continue;
    return path;
  }
  return undefined;
}

// ── 미리 필요한 프로그램 ───────────────────────────────────────
// names 는 차례로 찾아볼 이름, least 는 필요한 버전, lost 는 없을 때 되지 않는 일, page 는 설치 방법을 적은 공식 문서다.
// install 은 운영체제마다의 설치 명령이다. 화면에 보이는 글이면서 그대로 실행하는 글이고, 그 PC 에 맞는 명령이 없으면 undefined 다.
// signIn 은 설치한 뒤 사람이 한 번 해야 하는 로그인이다. 명령은 2026-12-31 에 공식 문서에서 확인했다.

const all = (...lines) => lines.join(' \\\n         && ');
const apt = (name) => all('sudo apt-get update', `sudo apt-get install -y ${name}`);
const GH_KEY = '/etc/apt/keyrings/githubcli-archive-keyring.gpg';

const PROGRAMS = [
  {
    id: 'python', label: 'Python', names: ['python3', 'python3.14', 'python3.13', 'python3.12', 'python3.11'], least: [3, 11],
    lost: '설치기를 실행할 수 없습니다.', page: 'https://www.python.org/downloads/',
    install: {
      darwin: () => 'brew install python@3.13',
      linux: () => apt(UBUNTU === '22.04' ? 'python3.11' : 'python3'),   // 22.04 의 python3 는 3.10 이다
    },
  },
  {
    // Homebrew 와 apt 로 설치한 것은 스스로 업데이트하지 않아서 두 운영체제 모두 공식 설치 명령을 쓴다.
    // 2.1.353 은 역할 정책 훅이 바꿔 넣은 모델과 effort 를 따르는 것을 확인한 버전이다.
    id: 'claude', label: 'Claude Code', names: ['claude'], least: [2, 1, 353],
    lost: '플러그인을 설치하지 못합니다.', page: 'https://code.claude.com/docs/en/setup',
    install: {
      darwin: (low) => claudeCommand(low),
      linux: (low) => which('curl') ? claudeCommand(low) : all(apt('curl'), claudeCommand(low)),
    },
  },
  {
    id: 'git', label: 'git', names: ['git'], least: [2, 54],
    lost: '올릴 때의 검사가 실행되지 않습니다.', page: 'https://git-scm.com/install',
    install: {
      darwin: () => 'brew install git',
      linux: () => UBUNTU && all(apt('software-properties-common'), 'sudo add-apt-repository -y ppa:git-core/ppa', apt('git')),
    },
  },
  {
    id: 'gh', label: 'gh', names: ['gh'], least: [],
    lost: 'PR 을 열 수 없습니다.', page: 'https://cli.github.com',
    signIn: { check: ['auth', 'token'], command: 'gh auth login' },
    install: {
      darwin: () => 'brew install gh',
      linux: () => all(apt('wget'), 'sudo mkdir -p -m 755 /etc/apt/keyrings /etc/apt/sources.list.d',
        'key=$(mktemp)', 'wget -nv -O "$key" https://cli.github.com/packages/githubcli-archive-keyring.gpg',
        `cat "$key" | sudo tee ${GH_KEY} >/dev/null`, `sudo chmod go+r ${GH_KEY}`,
        `echo "deb [arch=$(dpkg --print-architecture) signed-by=${GH_KEY}] https://cli.github.com/packages stable main" | sudo tee /etc/apt/sources.list.d/github-cli.list >/dev/null`,
        apt('gh')),
    },
  },
  {
    id: 'node', label: 'Node.js', names: ['node'], least: [22, 12],   // 이 설치기를 실행하고 있으므로 알리기만 하고 대신 올리지 않는다
    lost: 'React, Vue, Nuxt 가 경고를 내거나 실행되지 않을 수 있습니다.', page: 'https://nodejs.org',
  },
];

const MANAGERS = { darwin: 'brew', linux: 'apt-get' };
const PYTHON = PROGRAMS.find((p) => p.id === 'python');

function claudeCommand(low) {
  return low ? 'claude update' : 'curl -fsSL https://claude.ai/install.sh | bash';
}

/** 프로그램 하나의 상태: ok 는 있고 버전도 맞음, low 는 버전이 낮음, missing 은 없음. */
function look(program) {
  let low;
  const ask = { encoding: 'utf8', timeout: 30_000, env: { ...process.env, GH_TELEMETRY: 'false' } };   // gh 는 부르기만 해도 홈 폴더에 기기 번호를 적는다
  for (const name of program.names) {
    const path = which(name);
    const said = path && spawnSync(path, ['--version'], ask).stdout;
    const version = /(\d+)\.(\d+)(?:\.(\d+))?/.exec(said ?? '')?.slice(1).filter(Boolean).map(Number);
    if (!version) continue;
    if (atLeast(version, program.least)) {
      const signedOut = program.signIn && spawnSync(path, program.signIn.check, { ...ask, stdio: 'ignore' }).status !== 0;
      return { program, state: 'ok', path, version, signedOut };
    }
    low ??= { program, state: 'low', path, version };
  }
  return low ?? { program, state: 'missing' };
}

function atLeast(version, least) {
  const at = least.findIndex((n, i) => (version[i] ?? 0) !== n);
  return at < 0 || (version[at] ?? 0) > least[at];
}

/** 이 PC 에서 실행할 설치 명령. Linux 에 apt 가 없으면 맞는 명령을 모르므로 undefined 다. */
function commandFor({ program, state }) {
  if (OS === 'linux' && !which(MANAGERS.linux)) return undefined;
  const command = program.install?.[OS](state === 'low');
  return command && ROOT ? command.replaceAll('sudo ', '') : command || undefined;
}

// ── 화면 ───────────────────────────────────────────────────────

const STATES = { ok: '있음', low: '낮음', missing: '없음' };

function show(found) {
  for (const f of found) {
    const { label, least, lost, page, signIn } = f.program;
    const version = f.version ? ` ${f.version.join('.')}` : '';
    if (f.state === 'ok') {
      console.log(`  있음  ${label}${version}` + (f.signedOut ? `: 로그인하지 않아 ${lost} 로그인하려면: ${signIn.command}` : ''));
      continue;
    }
    const need = least.length ? ` (${least.join('.')} 이상이 필요합니다)` : '';
    const command = commandFor(f);
    console.log(`  ${STATES[f.state]}  ${label}${version}${need}: ${lost}\n         ${command ?? `설치 방법: ${page}`}`);
  }
}

const lacking = (found) => found.filter((f) => f.state !== 'ok');

/** 터미널에서 한 줄을 읽는다. 뒤에 실행할 프로그램의 입력까지 읽어 가지 않도록 한 글자씩 읽는다. 입력이 끝났으면 undefined 다. */
function readLine() {
  const bytes = [], one = Buffer.alloc(1);
  for (;;) {
    try {
      if (readSync(0, one, 0, 1, null) === 0) return bytes.length ? Buffer.from(bytes).toString() : undefined;
    } catch (e) {
      if (e.code !== 'EAGAIN') throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
      continue;
    }
    if (one[0] === 10) return Buffer.from(bytes).toString();
    bytes.push(one[0]);
  }
}

function agreed(question) {
  process.stdout.write(`${question} [Y/n] `);
  const answer = readLine();
  if (answer === undefined) process.stdout.write('\n');
  return answer !== undefined && /^(y|yes|네|예|ㅛ)?$/i.test(answer.trim());
}

// ── 실행 ───────────────────────────────────────────────────────

/** 프로그램을 이 터미널에서 그대로 실행하고 종료 코드를 낸다. Ctrl-C 는 실행한 프로그램이 받고, 여기서는 끝나기를 기다린다. */
function run(file, args) {
  const wait = () => {};
  process.on('SIGINT', wait);
  return new Promise((resolve) => {
    const child = spawn(file, args, { stdio: 'inherit' });
    child.on('error', (e) => { console.error(`✘ ${file}: ${e.message}`); resolve(1); });
    child.on('close', (code, signal) => resolve(code ?? 128 + system.signals[signal]));
  }).finally(() => process.off('SIGINT', wait));
}

/** 없는 프로그램을 보이고 한 번 물은 뒤 설치한다. 거절했거나 실패한 것은 그대로 두고 다시 본 상태를 낸다. */
async function offer(found, given) {
  if (!lacking(found).length) return found;
  console.log('미리 필요한 프로그램 가운데 없거나 버전이 낮은 것이 있습니다.');
  show(lacking(found));
  const able = lacking(found).filter(commandFor);
  if (!able.length) return found;
  if (!which(MANAGERS[OS])) {
    console.log('Homebrew 가 없어 대신 설치하지 않습니다. Homebrew 를 설치한 뒤(https://brew.sh) 위 명령을 직접 실행하세요.');
    return found;
  }
  if (!given && !isatty(0)) {
    console.log('물어볼 수 없어 설치하지 않고 계속합니다. 대신 설치하게 하려면 --install-programs 를 붙여 다시 실행하세요.');
    return found;
  }
  if (!given && !agreed(`위 명령으로 지금 설치할까요? (${able.map((f) => f.program.label).join(', ')})`)) {
    console.log('프로그램을 설치하지 않고 계속합니다.');
    return found;
  }
  const after = new Map(found.map((f) => [f.program, f]));
  for (const f of able) {
    console.log(`\n설치하는 중: ${f.program.label}`);
    const code = await run('sh', ['-c', commandFor(f)]);
    if (code === 130) process.exit(130);
    const now = look(f.program);
    after.set(f.program, now);
    console.log(now.state === 'ok' ? `설치함: ${now.program.label} ${now.version.join('.')}`
      : `✘ 설치하지 못함: ${now.program.label} (종료 코드 ${code}). 나머지를 계속합니다.`);
  }
  console.log('');
  return [...after.values()];
}

/** 설치를 마친 뒤에도 사람이 할 일로 남은 것. */
function remind(found) {
  const left = found.filter((f) => f.state !== 'ok' || f.signedOut);
  if (left.length) {
    console.log('\n직접 할 일이 남았습니다.');
    show(left);
  }
  if (!PATH_HAS_LOCAL_BIN && found.some((f) => f.path === join(LOCAL_BIN, 'claude'))) {
    console.log('\n새 터미널에서 claude 를 찾지 못하면 셸 설정 파일에 이 줄을 더하세요: export PATH="$HOME/.local/bin:$PATH"');
  }
}

// 명령마다 미리 필요한 프로그램을 어떻게 다룰지. 여기에 없는 명령은 Python 만 본다.
const CARE = { install: 'offer', update: 'offer', plan: 'lacking', status: 'all' };

async function main(args) {
  if (!MANAGERS[OS]) {
    console.error('✘ macOS 와 Linux 에서 실행합니다. Windows 에서는 WSL 안에서 실행하세요.\n'
      + '  PowerShell 에서 wsl 을 실행해 Ubuntu 를 열고, 그 안에 설치한 Node.js 의 npx 로 같은 명령을 다시 실행합니다.\n'
      + '  WSL 이 없으면 관리자 PowerShell 에서 먼저 설치합니다: wsl --install');
    return 1;
  }
  const command = !args[0] || args[0].startsWith('-') ? 'install' : args[0];
  const care = args.includes('-h') || args.includes('--help') ? undefined : CARE[command];
  let found = (care ? PROGRAMS : [PYTHON]).map(look);
  if (care === 'offer') found = await offer(found, args.includes('--install-programs'));
  else if (care) {
    const rows = care === 'all' ? found : lacking(found);
    if (rows.length) console.log('미리 필요한 프로그램');
    show(rows);
    if (rows.length) console.log('');
  }
  const python = found.find((f) => f.program === PYTHON);
  if (python.state !== 'ok') {
    console.error('✘ Python 3.11 이상이 없어 더 진행할 수 없습니다. 아래 명령으로 설치한 뒤 다시 실행하세요.');
    console.error(`  ${commandFor(python) ?? PYTHON.page}`);
    return 1;
  }
  const code = await run(python.path, ['-B', join(HERE, 'install.py'), ...args]);
  if (care === 'offer' && code === 0) remind(found);
  return code;
}

process.exitCode = await main(process.argv.slice(2));
