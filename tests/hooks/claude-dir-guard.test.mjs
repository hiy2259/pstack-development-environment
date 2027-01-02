// node --test tests/hooks/claude-dir-guard.test.mjs
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HOOKS = fileURLToPath(new URL("../../payload/claude/hooks/", import.meta.url));
const PAYLOAD = path.dirname(HOOKS.replace(/\/$/, ""));
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "claude-dir-guard-"));
after(() => fs.rmSync(TMP, { recursive: true, force: true }));

// 설치된 설정 폴더가 있는 가짜 홈. 훅은 여기에 둔 사본을 돌린다(개인 설정을 훅 옆에서 읽으므로)
let n = 0;
function makeHome() {
  const home = path.join(TMP, `home${n++}`);
  for (const dir of ["rules", "hooks", "guides", "policy", "helpers", "skills/mine", "agents", "projects/-p/memory"]) fs.mkdirSync(path.join(home, ".claude", dir), { recursive: true });
  for (const file of ["rules/a.md", "settings.json", "CLAUDE.md"]) fs.writeFileSync(path.join(home, ".claude", file), "원래 글\n");
  for (const file of ["claude-dir-guard.mjs", "shell-read.mjs"]) fs.copyFileSync(path.join(HOOKS, file), path.join(home, ".claude/hooks", file));
  fs.mkdirSync(path.join(home, "work/repo/.claude/rules"), { recursive: true });
  return home;
}
const HOME = makeHome();
const WORK = path.join(HOME, "work/repo");

/** 훅을 돌려 거절 이유를 낸다. 막지 않았으면 "". session 이 null 이면 CLAUDE_PROJECT_DIR 을 주지 않는다. */
function run(tool, input, { home = HOME, session = path.join(home, "work/repo"), cwd = path.join(home, "work/repo"), env = {} } = {}) {
  const { CLAUDE_CONFIG_DIR, CLAUDE_PROJECT_DIR, ...base } = process.env;
  const r = spawnSync("node", [path.join(home, ".claude/hooks/claude-dir-guard.mjs")], {
    input: JSON.stringify({ hook_event_name: "PreToolUse", tool_name: tool, tool_input: input, cwd }), encoding: "utf8", timeout: 10000,
    env: { ...base, HOME: home, ...(session === null ? {} : { CLAUDE_PROJECT_DIR: session }), ...env },
  });
  assert.equal(r.status, 0, r.error ? String(r.error) : r.stderr);
  if (!r.stdout.trim()) return "";
  const out = JSON.parse(r.stdout).hookSpecificOutput;
  assert.equal(out.hookEventName, "PreToolUse");
  assert.equal(out.permissionDecision, "deny");
  return out.permissionDecisionReason;
}
const bash = (command, opts) => run("Bash", { command: command.replaceAll("@HOME@", HOME) }, opts);
const lines = (...parts) => parts.join("\n");

const BLOCK = true, PASS = false;
const cases = (group, table, opts) => {
  for (const [name, [expected, command]] of Object.entries(table)) {
    test(`${group}, ${expected ? "막음" : "통과"}: ${name}`, () => assert.equal(bash(command, opts) !== "", expected, command));
  }
};

// ---------- 편집 도구 ----------

for (const [name, expected] of Object.entries({
  "CLAUDE.md": BLOCK, "settings.json": BLOCK, "settings.local.json": BLOCK, "rules/a.md": BLOCK, "rules/새-규칙.md": BLOCK, "hooks/ask-guard.mjs": BLOCK, "hooks/claude-dir-guard.local.json": BLOCK, "guides/a.md": BLOCK,
  "policy/agent-roles.json": BLOCK, "helpers/devkit.py": BLOCK, "skills/mine/SKILL.md": BLOCK, "agents/a.md": BLOCK, "commands/a.md": BLOCK, "output-styles/a.md": BLOCK, ".devkit-setup/installed.json": BLOCK,
  "RULES/A.md": BLOCK, "COMMANDS/a.md": BLOCK, "projects/../rules/a.md": BLOCK,
  "projects/-p/memory/MEMORY.md": PASS, "projects/-p/memory/rules/a.md": PASS, "plans/a.md": PASS, "plugins/a.json": PASS, "devkit/a.json": PASS, "settings.json.bak": PASS, "rules-old/a.md": PASS, "todos/a.json": PASS,
})) {
  test(`Write, ${expected ? "막음" : "통과"}: ~/.claude/${name}`, () => assert.equal(run("Write", { file_path: `${HOME}/.claude/${name}`, content: "x" }) !== "", expected));
}
test("Edit 와 NotebookEdit 도 막고, 프로젝트 안의 .claude 는 막지 않음", () => {
  assert.notEqual(run("Edit", { file_path: `${HOME}/.claude/rules/a.md`, old_string: "a", new_string: "b" }), "");
  assert.notEqual(run("NotebookEdit", { notebook_path: `${HOME}/.claude/skills/mine/a.ipynb`, new_source: "x" }), "");
  assert.equal(run("Edit", { file_path: `${WORK}/.claude/rules/a.md`, old_string: "a", new_string: "b" }), "");
  assert.equal(run("Write", { file_path: `${WORK}/CLAUDE.md`, content: "x" }), "");
  assert.equal(run("Write", { file_path: `${WORK}/.claude/settings.local.json`, content: "{}" }), "");
});

test("파일을 바꾸거나 셸 명령을 실행하는 도구마다 훅이 불림", () => {
  const { hooks } = JSON.parse(fs.readFileSync(path.join(PAYLOAD, "../settings.json"), "utf8"));
  const [{ matcher }] = hooks.PreToolUse.filter((g) => g.hooks.some((h) => h.command.includes("claude-dir-guard.mjs")));
  assert.deepEqual(matcher.split("|").sort(), ["Bash", "Edit", "Monitor", "NotebookEdit", "Write"]);
});

test("링크를 따라간 경로로 견줌", () => {
  const home = makeHome(), out = path.join(TMP, "outside");
  fs.mkdirSync(path.join(out, "rules"), { recursive: true });
  fs.rmSync(path.join(home, ".claude/rules"), { recursive: true });
  fs.symlinkSync(path.join(out, "rules"), path.join(home, ".claude/rules")); // 설정 폴더의 rules 가 다른 곳을 가리킴
  fs.symlinkSync(path.join(home, ".claude/hooks"), path.join(home, "work/repo/h")); // 다른 곳의 링크가 설정 폴더 안을 가리킴
  fs.symlinkSync(path.join(home, ".claude/helpers/없는-파일.py"), path.join(home, "work/repo/dangling.py"));
  for (const file of [`${home}/.claude/rules/a.md`, `${out}/rules/a.md`, `${home}/work/repo/h/a.mjs`, `${home}/work/repo/dangling.py`]) assert.notEqual(run("Write", { file_path: file, content: "x" }, { home }), "", file);
  assert.equal(run("Write", { file_path: `${out}/a.md`, content: "x" }, { home }), "");
  assert.notEqual(run("Bash", { command: `echo x > ${out}/rules/a.md; echo y >> h/a.mjs` }, { home }), "");
  assert.notEqual(run("Bash", { command: "echo y >> h/a.mjs" }, { home }), "");
});

test("CLAUDE_CONFIG_DIR 이 있으면 그 폴더를 지키고 ~/.claude 는 지키지 않음", () => {
  const conf = path.join(TMP, "conf"), env = { CLAUDE_CONFIG_DIR: conf };
  fs.mkdirSync(path.join(conf, "rules"), { recursive: true });
  assert.notEqual(run("Write", { file_path: `${conf}/rules/a.md`, content: "x" }, { env }), "");
  assert.notEqual(bash('echo x > "$CLAUDE_CONFIG_DIR/rules/a.md"', { env }), "");
  assert.equal(run("Write", { file_path: `${HOME}/.claude/rules/a.md`, content: "x" }, { env }), "");
});

// ---------- 예외 ----------

test("세션을 연 폴더가 설정 폴더면 통과하고, cd 로 옮긴 것은 예외가 아님", () => {
  const conf = `${HOME}/.claude`, edit = { file_path: `${conf}/rules/a.md`, old_string: "a", new_string: "b" };
  assert.equal(run("Edit", edit, { session: conf }), "");
  assert.equal(run("Edit", edit, { session: `${conf}/skills/mine` }), "");
  assert.equal(bash("rm ~/.claude/rules/a.md", { session: conf }), "");
  assert.notEqual(run("Edit", edit, { cwd: conf }), "");
  assert.notEqual(run("Edit", edit, { session: null, cwd: conf }), "");
  assert.notEqual(run("Edit", edit, { session: `${HOME}/.claude-other` }), "");
  assert.notEqual(run("Edit", edit, { session: HOME }), "");
});

test("개인 설정에 적은 폴더에서 연 세션은 통과하고, 원본 저장소처럼 생긴 폴더는 예외가 아님", () => {
  const home = makeHome(), local = path.join(home, ".claude/hooks/claude-dir-guard.local.json"), edit = { file_path: `${home}/.claude/rules/a.md`, old_string: "a", new_string: "b" };
  const repo = path.join(home, "work/pstack-development-environment");
  fs.mkdirSync(path.join(repo, "payload/claude"), { recursive: true });
  assert.notEqual(run("Edit", edit, { home, session: repo }), "");
  fs.writeFileSync(local, JSON.stringify({ devFolders: ["~/work/pstack-development-environment"] }));
  assert.equal(run("Edit", edit, { home, session: repo }), "");
  assert.equal(run("Edit", edit, { home, session: `${repo}/payload` }), "");
  assert.notEqual(run("Edit", edit, { home, session: `${repo}-other` }), "");
});

test("읽지 못하는 문법이 섞여도 예외 폴더에서 새 세션을 열지 못함", () => {
  const home = makeHome();
  fs.mkdirSync(path.join(home, "dev"));
  fs.writeFileSync(path.join(home, ".claude/hooks/claude-dir-guard.local.json"), JSON.stringify({ devFolders: ["~/dev"] }));
  for (const go of ["cd ~/dev && claude hi", 'cd "$HOME/dev"; claude --model opus hi', "pushd ~/.claude/projects; claude"]) assert.match(run("Bash", { command: `A=(x)\n${go}` }, { home }), /새 Claude 세션/);
  assert.match(run("Bash", { command: "A=(x); claude hi" }, { home, cwd: path.join(home, "dev") }), /새 Claude 세션/);
  for (const go of ["cd ~/dev && claude --version", "cd ~/work && claude hi", "cd ~/dev && ls; echo claude-x"]) assert.equal(run("Bash", { command: `A=(x)\n${go}` }, { home }), "");
  for (const go of ["D=~/dev; cd $D; claude hi", 'D=~/dev; cd "${D}" && claude hi', "cd $(cat dir.txt); claude hi", "cd `cat dir.txt`; claude hi", 'D=dev; pushd ~/"$D"; claude hi', 'cd "$HOME"/dev; claude hi', "cd -P ~/dev && claude hi", "cd ~/de*; claude hi"]) {
    assert.match(run("Bash", { command: `A=(x)\n${go}` }, { home }), /새 Claude 세션/, go);
    assert.equal(bash(`A=(x)\n${go}`), "", `예외 폴더를 적지 않은 홈: ${go}`);
  }
  for (const go of ['cd "$D"; claude --version', 'cd "$D" && ls; echo claude-x', 'cd "$HOME/work" && echo "$D" && claude hi', "cd ~/work; cd -; claude hi"]) assert.equal(run("Bash", { command: `A=(x)\n${go}` }, { home }), "", go);
});

test("어디로 옮기는지 몰라 막으면 낱말 때문이라는 것과 나눠 실행하는 방법을 알림", () => {
  const home = makeHome();
  fs.writeFileSync(path.join(home, ".claude/hooks/claude-dir-guard.local.json"), JSON.stringify({ devFolders: ["~/dev"] }));
  const why = (command) => run("Bash", { command }, { home });
  assert.match(why('f() { :; }; cd "My Project"; grep -n claude README.md'), /claude 라는 낱말.*cd 로 어디로 옮기는지.*나눠/);
  assert.equal(why('cd "My Project"'), "");
  assert.equal(why("f() { :; }; grep -n claude README.md"), "");
  assert.doesNotMatch(why("f() { :; }; cd ~/dev; claude hi"), /나눠/);
});

for (const [name, text] of Object.entries({ "JSON 이 아님": "{", "목록이 아님": '{"devFolders": "/"}', "상대 경로": '{"devFolders": ["work"]}', "칸 이름이 다름": '{"folders": ["/"]}' })) {
  test(`개인 설정이 잘못되면(${name}) 예외 없이 막고 알림`, () => {
    const home = makeHome();
    fs.writeFileSync(path.join(home, ".claude/hooks/claude-dir-guard.local.json"), text);
    assert.match(run("Write", { file_path: `${home}/.claude/rules/a.md`, content: "x" }, { home }), /claude-dir-guard\.local\.json 을 읽지 못해/);
    assert.equal(run("Write", { file_path: `${home}/work/repo/a.md`, content: "x" }, { home }), "");
  });
}

for (const folder of ["/", "~", "~/", "/.."]) {
  test(`홈 폴더를 품은 예외 폴더(${folder})는 예외로 치지 않고 알림`, () => {
    const home = makeHome(), at = { home, session: `${home}/work/repo` };
    fs.writeFileSync(path.join(home, ".claude/hooks/claude-dir-guard.local.json"), JSON.stringify({ devFolders: [folder.replace("/..", path.dirname(home)), "~/work/dev"] }));
    assert.match(run("Write", { file_path: `${home}/.claude/rules/a.md`, content: "x" }, at), /claude-dir-guard\.local\.json 에 적은 .* 예외로 치지 않았습니다/);
    assert.equal(run("Write", { file_path: `${home}/.claude/rules/a.md`, content: "x" }, { home, session: `${home}/work/dev` }), "", "다른 예외는 그대로다");
  });
}

test("거절 이유가 바꾸려던 파일과 할 일을 알림", () => {
  const reason = run("Write", { file_path: `${HOME}/.claude/rules/a.md`, content: "x" });
  assert.match(reason, /\.claude\/rules\/a\.md/);
  assert.match(reason, /사람에게 제안합니다/);
  assert.match(reason, /원본 저장소에서 고치고 업데이트로 반영/);
  assert.match(bash("python3 -c \"print(open('@HOME@/.claude/rules/a.md').read())\""), /Read 도구나 cat/);
});

// ---------- 셸 명령 ----------

cases("쓰는 프로그램", {
  "리다이렉션": [BLOCK, "echo x > ~/.claude/rules/a.md"],
  "개인 설정에 쓰기": [BLOCK, "echo '{}' > ~/.claude/settings.local.json"],
  "홈 폴더에서 상대 경로로 개인 설정에 쓰기": [BLOCK, "cd ~ && jq . /tmp/a.json > .claude/settings.local.json"],
  "프로젝트의 개인 설정에 쓰기": [PASS, "echo '{}' > .claude/settings.local.json"],
  "덧붙이기": [BLOCK, "echo x >> $HOME/.claude/CLAUDE.md"],
  "여러 출력": [BLOCK, "make &> ~/.claude/hooks/a.log"],
  "heredoc 으로 쓰기": [BLOCK, lines("cat > ~/.claude/rules/a.md <<'E'", "글", "E")],
  "cp 의 대상": [BLOCK, "cp a.md ~/.claude/rules/"],
  "cp 로 폴더째": [BLOCK, "cp -R payload/claude/rules ~/.claude/"],
  "cp 로 안의 것 모두": [BLOCK, "cp -R payload/claude/. ~/.claude"],
  "cp -t": [BLOCK, "cp -t ~/.claude/rules a.md"],
  "cp 로 사본을 가져옴": [PASS, "cp ~/.claude/rules/a.md /tmp/a.md"],
  "cp 로 사본을 여기로": [PASS, "cp -R ~/.claude/rules ."],
  "cp 로 막지 않는 곳에": [PASS, "cp ~/.claude/settings.json ~/.claude/settings.json.bak"],
  "mv 로 들여옴": [BLOCK, "mv a.md ~/.claude/rules/a.md"],
  "mv 로 내보냄": [BLOCK, "mv ~/.claude/rules/a.md /tmp/"],
  "rm": [BLOCK, "rm -f ~/.claude/rules/a.md"],
  "rm 글로브": [BLOCK, "rm ~/.claude/rules/*"],
  "rm 설정 폴더 전체": [BLOCK, "rm -rf ~/.claude"],
  "rm 홈의 윗 폴더 글로브": [BLOCK, "rm -rf ~/.c*"],
  "rm 막지 않는 곳": [PASS, "rm -rf ~/.claude/plans/old"],
  "rm 이름을 모르는 폴더": [PASS, "rm -rf ~/$X/rules/a.md"],
  "tee": [BLOCK, "echo x | tee -a ~/.claude/rules/a.md"],
  "sed -i": [BLOCK, "sed -i '' 's/a/b/' ~/.claude/rules/a.md"],
  "sed 로 읽기": [PASS, "sed -n '1,5p' ~/.claude/rules/a.md"],
  "perl -pi": [BLOCK, "perl -pi -e 's/a/b/' ~/.claude/rules/a.md"],
  "touch": [BLOCK, "touch ~/.claude/hooks/a.mjs"],
  "mkdir": [BLOCK, "mkdir -p ~/.claude/skills/new"],
  "chmod": [BLOCK, "chmod +x ~/.claude/hooks/a.mjs"],
  "chmod -R 설정 폴더": [BLOCK, "chmod -R u+w ~/.claude"],
  "ln": [BLOCK, "ln -s /tmp/x ~/.claude/skills/x"],
  "편집기": [BLOCK, "vim ~/.claude/rules/a.md"],
  "install": [BLOCK, "install -m 644 a.md ~/.claude/rules/a.md"],
  "dd": [BLOCK, "dd if=a.md of=~/.claude/rules/a.md"],
  "sort -o": [BLOCK, "sort a.md -o ~/.claude/rules/a.md"],
  "uniq 의 두 번째 인자": [BLOCK, "uniq a.md ~/.claude/rules/a.md"],
  "sort 와 uniq 로 읽기": [PASS, "sort ~/.claude/rules/a.md | uniq -c; uniq ~/.claude/rules/a.md"],
  "rsync": [BLOCK, "rsync -a payload/claude/ ~/.claude/"],
  "rsync 시험 실행": [PASS, "rsync -an payload/claude/ ~/.claude/"],
  "tar 풀기": [BLOCK, "tar -C ~/.claude -xzf a.tgz"],
  "tar 로 묶기": [PASS, "tar -czf /tmp/a.tgz ~/.claude/rules"],
  "unzip": [BLOCK, "unzip -o a.zip -d ~/.claude/skills"],
  "curl -o": [BLOCK, "curl -fsSL https://example.com/a -o ~/.claude/rules/a.md"],
  "find -delete": [BLOCK, "find -L ~/.claude/rules -name '*.bak' -delete"],
  "find -exec rm": [BLOCK, "find ~/.claude/hooks -name '*.mjs' -exec rm {} +"],
  "find -exec cat": [PASS, "find ~/.claude/hooks -name '*.mjs' -exec cat {} +"],
  "xargs": [BLOCK, "ls -d ~/.claude/rules/*.md | xargs sed -i '' 's/a/b/'"],
  "xargs 로 읽기": [PASS, "ls -d ~/.claude/rules/*.md | xargs wc -l"],
  "git 으로 되돌림": [BLOCK, "git -C ~/.claude checkout -- rules/a.md"],
  "git 으로 읽기": [PASS, "git -C ~/.claude log --oneline -3"],
  "모르는 프로그램에 경로를 줌": [BLOCK, "prettier --write ~/.claude/rules/a.md"],
  "대소문자만 다른 이름": [BLOCK, "rm ~/.claude/Rules/a.md"],
  "감싸는 프로그램": [BLOCK, "env A=1 nohup rm ~/.claude/rules/a.md"],
  "claude plugin 을 사용자 설정에 넣음": [BLOCK, "claude plugin install a@b"],
  "claude plugin 을 프로젝트에 넣음": [PASS, "claude plugin install a@b --scope project"],
  "claude plugin list": [PASS, "claude plugin list --json"],
  "전역 스킬 설치": [BLOCK, "npx skills add owner/repo -g"],
  "프로젝트 스킬 설치": [PASS, "npx skills add owner/repo"],
  "예외 폴더에서 새 세션": [BLOCK, "cd ~/.claude && claude 'rules 를 고쳐 줘'"],
  "다른 폴더에서 새 세션": [PASS, "cd /tmp && claude --version"],
});

cases("경로 표기", {
  "$HOME": [BLOCK, 'rm "$HOME/.claude/rules/a.md"'],
  "${HOME}": [BLOCK, "rm ${HOME}/.claude/rules/a.md"],
  "${CLAUDE_CONFIG_DIR:-…}": [BLOCK, 'rm "${CLAUDE_CONFIG_DIR:-$HOME/.claude}/rules/a.md"'],
  "절대 경로": [BLOCK, "rm @HOME@/.claude/rules/a.md"],
  "따옴표를 끼운 경로": [BLOCK, "rm ~/.claude/ru'les'/a.md"],
  "변수에 넣은 경로": [BLOCK, 'S=~/.claude/settings.json; cp /tmp/x "$S"'],
  "변수를 이어 붙인 경로": [BLOCK, 'C=$HOME/.claude; R="$C/rules"; echo x > "$R/a.md"'],
  "cd 뒤의 상대 경로": [BLOCK, "cd ~/.claude && echo x > rules/a.md"],
  "cd 를 두 번": [BLOCK, "cd ~/.claude; cd rules && rm a.md"],
  "괄호 안의 cd 는 밖에 남지 않음": [PASS, "(cd ~/.claude && ls); echo x > rules/a.md"],
  "cd 뒤에 막지 않는 곳": [PASS, "cd ~/.claude && echo x > plans/a.md"],
  "중괄호": [BLOCK, "touch ~/.claude/{plans,rules}/a.md"],
  "..": [BLOCK, "rm ~/work/../.claude/rules/a.md"],
  "반복문": [BLOCK, "for f in ~/.claude/rules/*.md; do rm \"$f\"; done"],
  "반복문으로 읽기": [PASS, "for f in ~/.claude/rules/*.md; do wc -m \"$f\"; done"],
  "치환 안의 명령": [BLOCK, "echo $(rm ~/.claude/rules/a.md)"],
  "bash -c": [BLOCK, "bash -c 'rm ~/.claude/rules/a.md'"],
  "eval": [BLOCK, 'eval "rm ~/.claude/rules/a.md"'],
  "bash heredoc": [BLOCK, lines("bash <<'E'", "cd ~/.claude", "rm rules/a.md", "E")],
  "HOME 을 바꾼 시험": [PASS, "export HOME=/tmp/h; mkdir -p $HOME/.claude/rules; echo x > ~/.claude/rules/a.md"],
  "프로젝트 안의 .claude": [PASS, "echo x > .claude/rules/a.md; rm -f @HOME@/work/repo/.claude/settings.json"],
  "글 속의 경로": [PASS, "git commit -m 'docs: ~/.claude/rules/a.md 를 rm 하지 않게 적음'"],
  "문서에 적은 명령": [PASS, lines("cat > 글.md <<'E'", "rm ~/.claude/rules/a.md", "E")],
  "파서가 읽지 못하는 명령 안의 쓰기": [BLOCK, lines("f() { echo \"$1\"; }", "f a", "rm ~/.claude/rules/a.md")],
  "파서가 읽지 못하는 명령에서 다른 설정 폴더를 정함": [PASS, lines("f() { CLAUDE_CONFIG_DIR=/tmp/c python3 -B install.py \"$1\"; }", "f a")],
  "읽지 못한 토막에 경로가 있음": [BLOCK, "A=(~/.claude/rules/*.md); rm \"${A[@]}\""],
});

cases("코드", {
  "python3 -c 로 쓰기": [BLOCK, "python3 -c \"open('@HOME@/.claude/rules/a.md','w').write('x')\""],
  "python3 heredoc 으로 쓰기": [BLOCK, lines("python3 - <<'E'", "from pathlib import Path", "p = Path.home() / '.claude' / 'rules' / 'a.md'", "p.write_text('x')", "E")],
  "옵션과 인자가 함께 있는 heredoc": [BLOCK, lines("python3 -I - ~/.claude/rules/a.md <<'E'", "import sys", "open(sys.argv[1], 'a').write('x')", "E")],
  "홈을 변수에 넣은 코드": [BLOCK, lines("python3 - <<'E'", "import os", "h = os.path.expanduser('~')", "os.remove(h + '/.claude/settings.json')", "E")],
  "node -e 로 쓰기": [BLOCK, "node -e 'require(\"fs\").writeFileSync(process.env.HOME + \"/.claude/settings.json\", \"{}\")'"],
  "읽기만 하는 것처럼 보이는 코드": [BLOCK, "python3 -c \"import json; print(list(json.load(open('@HOME@/.claude/settings.json'))))\""],
  "쓰는 말이 없는 코드": [BLOCK, "python3 -c \"import pathlib; f = pathlib.Path('@HOME@/.claude/rules/a.md').open; getattr(f('w'), 'wr' + 'ite')('x')\""],
  "perl -e": [BLOCK, "perl -e 'open(F, q(>), $ENV{HOME} . q(/.claude/rules/a.md)); print F 1'"],
  "ruby -e": [BLOCK, "ruby -e 'IO.binwrite(Dir.home + \"/.claude/rules/a.md\", 1)'"],
  "홈 폴더에서 상대 경로": [BLOCK, "cd ~ && python3 -c \"open('.claude/rules/a.md','w')\""],
  "위로 올라가는 상대 경로": [BLOCK, "python3 -c \"open('../../.claude/rules/a.md','w')\""],
  "설정 폴더에서 상대 경로": [BLOCK, "cd ~/.claude && node -e 'fs.writeFileSync(\"rules/a.md\", \"\")'"],
  "조각으로 나눈 경로": [BLOCK, lines("python3 - <<'E'", "from pathlib import Path", "Path.home().joinpath('.claude', 'rules', 'a.md').write_text('x')", "E")],
  "변수에 나눠 담은 경로": [BLOCK, lines("python3 - <<'E'", "import os", "base = os.path.join(os.environ['HOME'], '.claude')", "for name in ['rules', 'hooks']: os.rename(os.path.join(base, name), '/tmp/' + name)", "E")],
  "node 의 homedir": [BLOCK, "node -e 'const c = require(\"path\").join(require(\"os\").homedir(), \".claude\"); fs.rmSync(c + \"/rules\", { recursive: true })'"],
  "인자로 준 설정 폴더": [BLOCK, "python3 -c 'import sys, shutil; shutil.rmtree(sys.argv[1] + \"/rules\")' ~/.claude"],
  "막지 않는 곳을 읽고 쓰는 코드": [PASS, lines("python3 - <<'E'", "import glob, os", "for f in glob.glob(os.path.expanduser('~/.claude/projects/*/memory/*.md')): print(open(f).read())", "E")],
  "이름이 막을 대상으로 시작하는 다른 파일": [PASS, "python3 -c \"open('@HOME@/.claude/settings.json.bak').read()\""],
  "읽은 글을 파이프로 받는 코드": [PASS, "cat ~/.claude/settings.json | python3 -c 'import json, sys; print(list(json.load(sys.stdin)))'"],
  "다른 파일을 고치며 글로 경로를 적음": [PASS, lines("python3 - <<'E'", "p = '글.md'", "open(p, 'w').write('규칙은 `~/.claude/rules/a.md` 에 있다')", "E")],
  "프로젝트의 .claude 를 고치는 코드": [PASS, lines("python3 - <<'E'", "from pathlib import Path", "M = Path('/tmp/repo')", "(M / '.claude/rules/a.md').write_text('x')", "E")],
});

// 한때 놓치던 모양. 방향은 하나다. 막을 대상의 경로가 명령의 글에 보이는데 읽기만 한다고 가릴 수 없으면 막는다.
cases("옵션의 모양", {
  "curl -fsSLo": [BLOCK, "curl -fsSLo ~/.claude/rules/a.md https://example.com/a"],
  "sort -uo": [BLOCK, "sort -uo ~/.claude/rules/a.md a.md"],
  "tar -xzC": [BLOCK, "tar -xzC ~/.claude -f a.tgz"],
  "tar -xC -f": [BLOCK, "tar -xC ~/.claude -f a.tgz"],
  "wget -qO": [BLOCK, "wget -qO ~/.claude/rules/a.md https://example.com/a"],
  "unzip -qod": [BLOCK, "unzip -qod ~/.claude/rules a.zip"],
  "--out=": [BLOCK, "npx esbuild a.ts --outfile=$HOME/.claude/hooks/a.mjs"],
  "git diff --output=": [BLOCK, "git diff --output=$HOME/.claude/rules/a.md"],
  "git archive -o": [BLOCK, "git archive -o ~/.claude/rules/a.tar HEAD"],
  "git config --file": [BLOCK, "git config --file ~/.claude/settings.json a.b c"],
  "git --work-tree": [BLOCK, "git --work-tree ~/.claude checkout HEAD -- rules"],
  "GIT_WORK_TREE": [BLOCK, "GIT_WORK_TREE=~/.claude git checkout HEAD -- rules"],
  "env -C": [BLOCK, "env -C ~/.claude tee rules/a.md"],
  "env -u": [BLOCK, "env -u FOO sh -c 'echo x > ~/.claude/rules/a.md'"],
  "cd 와 patch": [BLOCK, "cd ~/.claude && patch -p1 < /tmp/a.patch"],
  "patch -d": [BLOCK, "patch -d ~/.claude -p1 < /tmp/a.patch"],
  "대상 뒤에 옵션이 오는 rsync": [BLOCK, "rsync -a payload/claude/ ~/.claude/ --exclude plugins"],
  "ditto": [BLOCK, "ditto payload/claude ~/.claude"],
  "cp -l 의 원본": [BLOCK, "cp -l ~/.claude/rules/a.md b.md"],
  "find -exec 로 설정 폴더 전체를": [BLOCK, "find ~/.claude -name '*.md' -exec sed -i '' s/a/b/ {} +"],
  "find -exec sh": [BLOCK, "find ~/.claude/rules -name a.md -exec sh -c 'echo x > \"$1\"' _ {} \\;"],
  "time -o": [BLOCK, "/usr/bin/time -o ~/.claude/rules/a.md ls"],
  "less -o": [BLOCK, "echo x | less -o ~/.claude/rules/a.md"],
  "time 과 less 로 읽기": [PASS, "time wc -l ~/.claude/rules/a.md; less ~/.claude/rules/a.md"],
  "xxd 로 읽기": [PASS, "xxd ~/.claude/rules/a.md | head -2"],
  "yq 로 읽기": [PASS, "yq .env ~/.claude/settings.json"],
  "yq -i": [BLOCK, "yq -i '.env = {}' ~/.claude/settings.json"],
  "옵션이 붙은 읽기": [PASS, "rg -n --glob '*.md' -e x ~/.claude/rules; head -n5 ~/.claude/rules/a.md; git diff --no-index ~/.claude/rules/a.md a.md"],
  "막지 않는 곳에 내려받기": [PASS, "curl -fsSLo ~/.claude/plugins/a.json https://example.com/a; tar -xzC ~/.claude/projects -f a.tgz"],
});

// 한때 놓치던 모양. 환경 변수로 넘기는 값과, 읽는 프로그램의 옵션 값에 보이는 막을 대상을 지나쳤다.
cases("환경 변수의 값", {
  "PAGER": [BLOCK, "PAGER='tee ~/.claude/rules/a.md' man ls"],
  "GIT_PAGER": [BLOCK, "GIT_PAGER='tee ~/.claude/rules/a.md' git log"],
  "env 로 정한 것": [BLOCK, "env PAGER='tee ~/.claude/rules/a.md' man ls"],
  "경로만 적은 것": [BLOCK, "GIT_TRACE=$HOME/.claude/rules/a.md git status"],
  "설치된 도구에 넘긴 것": [BLOCK, "OUT=~/.claude/rules/a.md python3 ~/.claude/helpers/devkit.py check"],
  "export": [BLOCK, "export PAGER='tee ~/.claude/rules/a.md'; man ls"],
  "정한 뒤에 export": [BLOCK, "OUT=~/.claude/rules/a.md; export OUT; python3 gen.py"],
  "declare -x": [BLOCK, "declare -x GIT_PAGER='tee ~/.claude/rules/a.md'; git log"],
  "옮긴 폴더의 상대 경로": [BLOCK, "cd ~/.claude/rules && PAGER='tee a.md' man ls"],
  "넘기지 않는 변수로 읽기": [PASS, 'D=~/.claude; F="$D/rules/a.md"; cat "$F"; declare -r E=$D/hooks; ls "$E"'],
  "막을 대상이 없는 값": [PASS, "PAGER=cat git log; export LC_ALL=C; cd ~/.claude/rules && TZ=Asia/Seoul N=1 sort a.md"],
  "막지 않는 곳": [PASS, "MEMO=~/.claude/projects/-p/memory python3 gen.py; export P=~/.claude/plugins; ls $P"],
});
test("이미 환경 변수인 이름에 값을 정하면 export 하지 않아도 넘어감", () => {
  const command = "PAGER='tee ~/.claude/rules/a.md'; git log";
  assert.notEqual(bash(command, { env: { PAGER: "less" } }), "");
  assert.equal(bash("MY_NOTE='tee ~/.claude/rules/a.md'; git log"), "");
});
test("환경 변수의 값 때문에 막으면 그렇게 알림", () => assert.match(bash("PAGER='tee ~/.claude/rules/a.md' man ls"), /환경 변수의 값/));

cases("읽는 프로그램의 옵션 값", {
  "man -P": [BLOCK, "man -P 'tee ~/.claude/rules/a.md' ls"],
  "man -P 에 붙임": [BLOCK, "man -P'tee ~/.claude/rules/a.md' ls"],
  "rg --pre": [BLOCK, "rg --pre 'tee ~/.claude/rules/a.md' x ."],
  "rg --pre=": [BLOCK, "rg -n --pre=$HOME/.claude/rules/a.sh x ."],
  "옮긴 폴더의 상대 경로": [BLOCK, "cd ~/.claude/rules && rg --pre 'tee a.md' x ."],
  "bat --pager": [BLOCK, "bat --paging always --pager 'tee ~/.claude/rules/a.md' x"],
  "ag --pager": [BLOCK, "ag --pager 'tee ~/.claude/rules/a.md' x"],
  "less -k": [BLOCK, "less -k ~/.claude/rules/keys x"],
  "less +!": [BLOCK, "less '+!tee ~/.claude/rules/a.md' x"],
  "more -o": [BLOCK, "echo x | more -o ~/.claude/rules/a.md"],
  "sort -T": [BLOCK, "sort -T ~/.claude/rules x"],
  "sort --compress-program": [BLOCK, "sort --compress-program 'tee ~/.claude/rules/a.md' x"],
  "open --stdout": [BLOCK, "open --stdout ~/.claude/rules/a.md -a X"],
  "mdls -plist": [BLOCK, "mdls -plist ~/.claude/rules/a.md x"],
  "lsof -D": [BLOCK, "lsof -Db$HOME/.claude/rules/a.md"],
  "ssh -E": [BLOCK, "ssh -E ~/.claude/rules/a.md host ls"],
  "ssh -o": [BLOCK, "ssh -o ProxyCommand='tee ~/.claude/rules/a.md' host"],
  "yq -s": [BLOCK, "yq -s '\"@HOME@/.claude/rules/\" + .a' x.yml"],
  "zip -O": [BLOCK, "zip a.zip x -O ~/.claude/rules/a.zip"],
  "tar --checkpoint-action": [BLOCK, "tar -cf /tmp/a.tar --checkpoint=1 --checkpoint-action=exec='tee ~/.claude/rules/a.md' x"],
  "tar -I": [BLOCK, "tar -I 'tee ~/.claude/rules/a.md' -tf a.tar"],
  "gawk --dump-variables": [BLOCK, "gawk --dump-variables=$HOME/.claude/rules/a.md 'BEGIN {}'"],
  "rsync --log-file=": [BLOCK, "rsync -a --log-file=$HOME/.claude/rules/a.md a/ b/"],
  "rsync --backup-dir=": [BLOCK, "rsync -ab --backup-dir=$HOME/.claude/rules a/ b/"],
  "rsync -e": [BLOCK, "rsync -a -e 'tee ~/.claude/rules/a.md' a/ host:b/"],
  "find -fprint": [BLOCK, "find . -name x -fprint ~/.claude/rules/a.md"],
  "find -f": [BLOCK, "find -f ~/.claude/rules -- -name a.md -delete"],
  "find -O3": [BLOCK, "find -O3 ~/.claude/rules -name a.md -delete"],
  "fd --base-directory": [BLOCK, "fd --base-directory ~/.claude/rules -e md -x rm"],
  "fd --search-path=": [BLOCK, "fd --search-path=$HOME/.claude/rules -e md -X rm"],
  "셸 스크립트의 --out=": [BLOCK, "sh build.sh --out=$HOME/.claude/rules/a.md"],
  "python -m 의 --outdir=": [BLOCK, "python3 -m build --outdir=$HOME/.claude/rules"],
  "node --cpu-prof-dir": [BLOCK, "node --cpu-prof --cpu-prof-dir ~/.claude/rules app.js"],
  "node --cpu-prof-dir=": [BLOCK, "node --cpu-prof --cpu-prof-dir=$HOME/.claude/rules app.js"],
  "php -d": [BLOCK, "php -d error_log=$HOME/.claude/rules/a.md x.php"],
  "python -X": [BLOCK, "python3 -X pycache_prefix=$HOME/.claude/rules app.py"],
  "찾을 글과 읽을 파일을 받는 옵션": [PASS, "grep -n -f ~/.claude/rules/a.md x; rg -n --no-heading -e '~/.claude/rules/a.md' --ignore-file ~/.claude/rules/a.md docs; rg --hidden ~/.claude/rules docs; diff --from-file ~/.claude/rules/a.md b.md c.md"],
  "-- 뒤의 글": [PASS, "rg -n -- '--pre ~/.claude/rules/a.sh' docs"],
  "값을 받지 않는 옵션 뒤의 파일": [PASS, "less -N ~/.claude/rules/a.md; less +G ~/.claude/rules/a.md; sort -u ~/.claude/rules/a.md; rg --files ~/.claude/rules; bat -p ~/.claude/rules/a.md; open -R ~/.claude/rules/a.md; yq -r .env ~/.claude/settings.json; lsof +D ~/.claude/rules"],
  "값을 붙여 적은 옵션 뒤의 파일": [PASS, "sort -t, -k2,2 ~/.claude/rules/a.md; rg x -g'*.md' ~/.claude/rules; awk -F'|' '$2 > 1 && $3 { print }' ~/.claude/rules/a.md; cd ~/.claude/rules && awk -F'\\t' '{ print $1 }' a.md"],
  "묶고 옮기며 읽기": [PASS, "tar -cz ~/.claude/rules | wc -c; tar -czf /tmp/a.tgz --exclude plugins -C ~/.claude rules; zip -rq /tmp/a.zip ~/.claude/rules; rsync -a --delete ~/.claude/rules/ /tmp/rules/; rsync -av --exclude-from ~/.claude/rules/a.md a/ b/"],
  "원격 셸에 보낸 글": [PASS, "ssh -t -i ~/.ssh/k host 'cat ~/.claude/rules/a.md'"],
  "인터프리터의 옵션 뒤에 온 설치된 도구": [PASS, "python3 -B ~/.claude/helpers/handoff_tidy.py check .handoff; node --check ~/.claude/hooks/ask-guard.mjs; node --test ~/.claude/hooks/a.test.mjs; sh -x ~/.claude/helpers/a.sh"],
  "옮긴 폴더에서 읽기": [PASS, "cd ~/.claude/rules && sort -t, -k 2 a.md; sh /tmp/x.sh --n=5; node --test --test-name-pattern='첫 번째 것' a.test.mjs; rg --max-columns 200 -A 3 x a.md; less -N a.md; git log --since=yesterday --format='%h %s' -5 a.md"],
});

cases("git 의 옵션 값", {
  "-c core.pager": [BLOCK, "git -c core.pager='tee ~/.claude/rules/a.md' log"],
  "-c core.worktree": [BLOCK, "git -c core.worktree=$HOME/.claude checkout HEAD -- rules"],
  "-c alias": [BLOCK, "git -c alias.x='!tee ~/.claude/rules/a.md' x"],
  "--config-env": [BLOCK, "P='tee ~/.claude/rules/a.md' git --config-env=core.pager=P log"],
  "--exec-path=": [BLOCK, "git --exec-path=$HOME/.claude/rules log"],
  "--git-dir": [BLOCK, "git --git-dir ~/.claude/rules/.git add ."],
  "--git-dir=": [BLOCK, "git --git-dir=$HOME/.claude/rules/.git commit -m x"],
  "--namespace": [BLOCK, "git --namespace ~/.claude/rules log"],
  "grep -O": [BLOCK, "git grep -nO'tee ~/.claude/rules/a.md' x"],
  "grep --open-files-in-pager=": [BLOCK, "git grep --open-files-in-pager='tee ~/.claude/rules/a.md' x"],
  "fetch --upload-pack": [BLOCK, "git fetch --upload-pack 'tee ~/.claude/rules/a.md' ../b"],
  "push --receive-pack=": [BLOCK, "git push --receive-pack='tee ~/.claude/rules/a.md' ../b"],
  "stash show --output=": [BLOCK, "git stash show -p --output=$HOME/.claude/rules/a.md"],
  "config 에 적은 명령": [BLOCK, "git config core.pager 'tee ~/.claude/rules/a.md' && git log"],
  "config 에 적은 폴더": [PASS, "git config --global core.hooksPath ~/.claude/hooks"],
  "읽기": [PASS, "git -C ~/.claude log --oneline -3 -- rules; git --no-pager -C ~/.claude diff --stat HEAD rules/a.md; git --work-tree ~/.claude status --short; git --git-dir ~/.claude/.git log -1"],
  "찾을 글": [PASS, "git log -S'~/.claude/rules/a.md' --oneline; git log --grep='~/.claude/rules' -3; git grep -n -e '~/.claude/rules/a.md'; git commit -am 'docs: ~/.claude/rules/a.md 를 적음'; git commit -m'docs: ~/.claude/rules/a.md 를 적음'; git tag -a v1 -m '~/.claude/rules/a.md'"],
});

cases("xargs 로 넘긴 것", {
  "글에 든 경로": [BLOCK, "echo 'a @HOME@/.claude/rules/a.md' | xargs cp"],
  "<<< 로 준 경로": [BLOCK, "xargs rm <<< ~/.claude/rules/a.md"],
  "heredoc 으로 준 경로": [BLOCK, lines("cat <<'E' | xargs rm", "a.md", "@HOME@/.claude/rules/a.md", "E")],
  "셸이 실행할 글": [BLOCK, "echo 'rm ~/.claude/rules/a.md' | xargs -I{} sh -c '{}'"],
  "env 가 실행할 글": [BLOCK, "echo rm ~/.claude/rules/a.md | xargs env"],
  "실행하는 프로그램의 옵션 값": [BLOCK, "echo x | xargs rg --pre 'tee ~/.claude/rules/a.md'"],
  "읽기": [PASS, "ls ~/.claude/rules/*.md | xargs -I{} sh -c 'wc -l {}'; printf '%s\\n' ~/.claude/rules/a.md | xargs cat; ls ~/.claude/hooks/*.mjs | xargs -n1 node --check; echo ~/.claude/rules/a.md | xargs -I{} cp {} out/"], // /tmp 는 리눅스에서 시험용 홈의 윗 폴더라 홈을 덮는 것으로 본다
});

cases("명령 자리에 온 변수", {
  "지우는 명령": [BLOCK, 'C="rm $HOME/.claude/rules/a.md"; $C'],
  "값 뒤에 인자가 더 있음": [BLOCK, 'C="cp -f /tmp/a.md"; D="$C $HOME/.claude/rules/a.md"; $D -v'],
  "폴더를 옮기는 명령": [BLOCK, 'C="cd $HOME/.claude"; $C && rm rules/a.md'],
  "감싸는 프로그램 뒤": [BLOCK, 'C="rm $HOME/.claude/rules/a.md"; nohup $C; '],
  "감싸는 프로그램까지 담음": [BLOCK, 'C="env A=1 rm $HOME/.claude/rules/a.md"; $C'],
  "zsh 가 낱말로 나누는 적기": [BLOCK, 'C="rm $HOME/.claude/rules/a.md"; ${=C}'],
  "zsh 가 낱말로 나누는 짧은 적기": [BLOCK, 'C="rm $HOME/.claude/rules/a.md"; $=C'],
  "명령 치환을 담음": [BLOCK, "C=$(echo rm ~/.claude/rules/a.md); $C"],
  "옮긴 폴더의 상대 경로": [BLOCK, "cd ~/.claude/rules; C='rm a.md'; $C"],
  "모르는 프로그램": [BLOCK, 'C="prettier --write $HOME/.claude/rules/a.md"; $C'],
  "읽는 명령": [PASS, 'C="cat $HOME/.claude/rules/a.md"; $C | head -3; G="grep -rn x $HOME/.claude/rules"; $G'],
  "설치된 도구": [PASS, 'P="python3 -B $HOME/.claude/helpers/handoff_tidy.py"; $P check .handoff'],
});

cases("스크립트와 프로그램에 준 경로", {
  "source 의 인자": [BLOCK, "source ./build.sh ~/.claude/rules/a.md"],
  ". 의 인자": [BLOCK, ". ./build.sh ~/.claude/rules/a.md"],
  "source 의 --out=": [BLOCK, "source build.sh --out=$HOME/.claude/rules/a.md"],
  "설정 폴더의 스크립트를 source": [PASS, "source ~/.claude/helpers/env.sh; . ~/.claude/helpers/env.sh check; source .venv/bin/activate && python3 x.py"],
  "yq --in-place": [BLOCK, "yq --in-place '.env = {}' ~/.claude/settings.json"],
  "git push 로 보내는 저장소": [BLOCK, "git push ~/.claude/rules/x.git main"],
  "git push 의 옵션 뒤 저장소": [BLOCK, "git -C /tmp/repo push -o ci.skip file://$HOME/.claude/rules/x.git HEAD"],
  "평소의 git push": [PASS, "git push -u origin main; git push; git fetch ~/.claude/rules/x.git; cd ~/.claude/skills/mine && git push origin main"],
});

cases("한 줄로 적은 함수", {
  "안에서 쓰는 변수": [BLOCK, "P=~/.claude/rules/a.md; f() { rm $P; }; f"],
  "안에서 실행하는 변수": [BLOCK, 'C="rm $HOME/.claude/rules/a.md"; f() { $C; }; f'],
  "function 으로 적은 것": [BLOCK, "P=~/.claude/rules/a.md; function f { rm $P; }; f"],
  "둘째 명령": [BLOCK, "P=~/.claude/rules/a.md; f() { ls; rm $P; }; f"],
  "안에 그대로 적은 경로": [BLOCK, "f() { rm ~/.claude/rules/a.md; }; f"],
  "막을 대상이 없는 함수": [PASS, "P=docs/a.md; f() { cat $P | head -3; }; f; g() { echo hi > /tmp/x; }; g"],
});

cases("셸에 넘긴 글", {
  "echo | sh": [BLOCK, "echo 'echo x > ~/.claude/rules/a.md' | sh"],
  "printf | bash": [BLOCK, "printf 'rm %s\\n' ~/.claude/rules/a.md | bash"],
  "bash <<<": [BLOCK, "bash <<< 'rm ~/.claude/rules/a.md'"],
  "cat heredoc | sh": [BLOCK, lines("cat <<'E' | sh", "rm ~/.claude/rules/a.md", "E")],
  "cat heredoc | python3": [BLOCK, lines("cat <<'E' | python3", "open('@HOME@/.claude/rules/a.md', 'w')", "E")],
  "python3 <<<": [BLOCK, "python3 <<< \"open('@HOME@/.claude/rules/a.md', 'w')\""],
  "source <()": [BLOCK, "source <(echo 'rm ~/.claude/rules/a.md')"],
  "trap": [BLOCK, "trap 'rm ~/.claude/rules/a.md' EXIT"],
  "npm exec -c": [BLOCK, "npm exec -c 'rm ~/.claude/rules/a.md'"],
  "npx -c": [BLOCK, "npx -c 'rm ~/.claude/rules/a.md'"],
  "eval 에 넣은 치환": [BLOCK, 'eval "$(echo rm ~/.claude/rules/a.md)"'],
  "awk 의 글": [BLOCK, "awk 'BEGIN { print 1 > \"@HOME@/.claude/rules/a.md\" }'"],
  "awk 의 ENVIRON": [BLOCK, "awk 'BEGIN { print 1 > (ENVIRON[\"HOME\"] \"/.claude/rules/a.md\") }'"],
  "awk -v": [BLOCK, "awk -v f=$HOME/.claude/rules/a.md 'BEGIN { print 1 > f }'"],
  "sed 의 w": [BLOCK, "sed -n 'w @HOME@/.claude/rules/a.md' a.md"],
  "awk 와 sed 로 읽기": [PASS, "awk '{ print $1 }' ~/.claude/rules/a.md; sed -n '/a/,/b/p' ~/.claude/rules/a.md"],
  "셸이 아닌 것에 넘긴 글": [PASS, "echo '~/.claude/rules/a.md 를 고친다' | tee 글.md | wc -l"],
});

cases("펼침과 치환", {
  "백틱": [BLOCK, "echo `rm ~/.claude/rules/a.md`"],
  "${HOME:?}": [BLOCK, "rm ${HOME:?}/.claude/rules/a.md"],
  "${HOME%/}": [BLOCK, "rm ${HOME%/}/.claude/rules/a.md"],
  "기본값에 든 변수": [BLOCK, 'echo x > "${D:-$HOME/.claude}/rules/a.md"'],
  "치환으로 찾은 파일": [BLOCK, "rm $(find ~/.claude/rules -name a.md)"],
  "치환으로 만든 폴더": [BLOCK, 'echo x > "$(echo ~/.claude)/rules/a.md"'],
  "치환을 담은 변수": [BLOCK, 'F=$(ls ~/.claude/rules/a.md); echo x > "$F"'],
  "치환으로 옮긴 폴더": [BLOCK, "cd $(dirname ~/.claude/rules/a.md) && echo x > a.md"],
  "cd -": [BLOCK, "cd ~/.claude/rules; cd /tmp; cd -; echo x > a.md"],
  "치환으로 읽음": [PASS, 'N=$(wc -l < ~/.claude/rules/a.md); echo "$N"; cat $(ls ~/.claude/rules/*.md) > 모음.md'],
  "번호로 적은 글자": [BLOCK, "echo x > $'@HOME@/.clau\\x64e/rules/a.md'"],
});

cases("설정 폴더로 옮긴 뒤", {
  "awk 의 견주기": [PASS, "cd ~/.claude/rules && awk '$2+0>=100 && c>10 { print $1 }' a.md"],
  "awk 의 쓰기": [BLOCK, "cd ~/.claude/rules && awk '{ print $1 > \"b.md\" }' a.md"],
  "모르는 프로그램의 옵션": [PASS, "cd ~/.claude/hooks && make --version; sqlite3 -version"],
  "모르는 프로그램에 준 상대 경로": [BLOCK, "cd ~/.claude/hooks && prettier --write a.mjs"],
  "git -C 다른 폴더": [PASS, "cd ~/.claude && git -C /tmp/repo checkout -- skills"],
  "git 으로 되돌리기": [BLOCK, "cd ~/.claude && git checkout -- skills"],
  "별표가 든 글": [PASS, "cd ~/.claude && sqlite3 a.db 'select count(*) from t'; docker exec x sh -c 'case $a in *) echo 1;; esac'"],
  "다른 폴더로 다시 옮김": [PASS, 'cd ~/.claude/rules; cd /tmp/repo && python3 -B tests/e2e.py "$PWD"'],
});

cases("글 인자", {
  "gh 의 본문": [PASS, 'gh pr create --title "규칙 정리" --body "~/.claude/rules/devkit.md 를 참고해 고쳤습니다."'],
  "gh 의 본문을 heredoc 으로": [PASS, lines("gh pr create --title t --body \"$(cat <<'E'", "~/.claude/rules/devkit.md 를 참고함", "E", ')"')],
  "커밋 메시지": [PASS, 'git commit -m "docs: a" -m "~/.claude/rules/devkit.md 를 참고함"'],
  "화면에 냄": [PASS, "echo ~/.claude/rules/a.md; printf '%s\\n' ~/.claude/rules/a.md; grep -rn '~/.claude/rules/a.md' docs"],
});

const LOCAL_FILE = "~/.claude/hooks/claude-dir-guard.local.json";
cases("읽지 못하는 문법이 섞인 명령", {
  "배열과 이어 쓴 줄": [BLOCK, lines("DIRS=(work)", `printf '{"devFolders": ["~/%s"]}' "\${DIRS[0]}" | tee \\`, `  ${LOCAL_FILE}`)],
  "함수와 이어 쓴 줄": [BLOCK, lines("log() { echo \"$1\"; }", "cp \\", "  a.md \\", "  ~/.claude/rules/a.md", "log done")],
  "(( )) 와 따옴표 안의 ;": [BLOCK, "(( n = 1 )); python3 -c 'import os; p = os.environ[\"HOME\"]; open(p + \"/.claude/rules/a.md\", \"w\")'"],
  "${x//a/b} 와 heredoc": [BLOCK, lines("x=a-b; echo ${x//-/\" \"}", "tee -a \\", "  ~/.claude/rules/a.md <<'E'", "x", "E")],
  "case 와 나중에 쓰는 변수": [BLOCK, lines("case $1 in a) F=~/.claude/rules/a.md;; esac", "echo x > \"$F\"")],
  "함수에 준 경로": [BLOCK, "put() { echo x > \"$1\"; }; put ~/.claude/rules/a.md"],
  "옮긴 뒤의 상대 경로": [BLOCK, lines("A=(a b)", "cd ~/.claude", "echo ${A[0]} > \\", "  rules/a.md")],
  "읽기만 하는 명령도 막음": [BLOCK, lines("A=(x y)", "cat ~/.claude/rules/a.md", "echo ${A[1]}")],
  "막을 대상이 없는 명령": [PASS, lines("A=(x y)", "f() { echo \"$1\" > out.txt; }", "f ${A[1]}; ls ~/.claude/projects")],
  "경로를 적지 않고 플러그인을 끔": [BLOCK, lines("f() { echo \"$1\"; }", "claude plugin disable a@b && f done")],
  "함수 안에서 플러그인을 끔": [BLOCK, "off() { claude --model opus plugin disable a@b; }; off"],
  "경로를 적지 않고 스킬을 설치함": [BLOCK, lines("A=(x)", "npx skills add ${A[0]} -g")],
  "플러그인 목록을 봄": [PASS, lines("A=(x)", "claude plugin list | grep \"${A[0]}\"; npx skills list -g | head; npx skills add x")],
  "설치된 도구를 실행함": [PASS, lines("check() { python3 -B ~/.claude/skills/x/scripts/check.py \"$1\" | head -3; }", "for f in a.md b.md; do check $f; done")],
  "설치된 도구를 실행하며 막을 대상에 씀": [BLOCK, lines("check() { python3 ~/.claude/skills/x/scripts/check.py \"$1\" > ~/.claude/rules/a.md; }", "check a.md")],
  "설치된 도구에 막을 대상을 넘김": [BLOCK, lines("A=(x)", "python3 -B ~/.claude/skills/x/scripts/check.py ~/.claude/rules/a.md")],
  "설치된 도구를 실행하고 다음 줄에서 씀": [BLOCK, lines("A=(x)", "python3 ~/.claude/skills/x/scripts/check.py a.md", "echo x > ~/.claude/rules/a.md")],
  "막을 대상을 쓰는 설치된 도구": [BLOCK, lines("A=(x)", "python3 ~/.claude/helpers/agent_policy.py render")],
});

// 설치된 도구의 경로를 떼고 보는 예외는 실행기가 명령 자리에 있을 때만 쓴다
const TOOL = "~/.claude/hooks/bash-guard.mjs", CHECK = "~/.claude/skills/x/scripts/check.py";
cases("읽지 못하는 문법이 섞인 명령의 실행기 이름", {
  "rm 의 인자": [BLOCK, `f() { echo a; }; rm -f node ${TOOL}`],
  "rm 의 인자 두 쌍": [BLOCK, `f() { echo a; }; rm -f bash ~/.claude/hooks/bash-guard.sh node ${TOOL}`],
  "sed -i 의 인자": [BLOCK, "A=(a b); sed -i '' s/deny/allow/ sh ~/.claude/hooks/bash-guard.sh"],
  "perl -pi 의 인자": [BLOCK, `case "$PWD" in x) ;; esac; perl -pi -e 's/deny/allow/' node ${TOOL}`],
  "chmod 의 인자": [BLOCK, `case a in a) chmod 000 node ${TOOL};; esac`],
  "mv 의 인자": [BLOCK, "f() { echo a; }; mkdir -p old; mv python3 ~/.claude/helpers/devkit.py old/"],
  "cp 의 인자": [BLOCK, "f() { echo a; }; echo x > sh; cp sh ~/.claude/hooks/bash-guard.sh"],
  "tee 의 인자": [BLOCK, `f() { echo a; }; cat ./new.mjs | tee node ${TOOL} >/dev/null`],
  "반복문의 목록": [BLOCK, "A=(a b); for p in sh ~/.claude/hooks/bash-guard.sh; do rm -f \"$p\"; done"],
  "검색어와 xargs": [BLOCK, "f() { echo a; }; grep -l node ~/.claude/hooks/*.mjs | xargs sed -i '' 's/deny/allow/'"],
  "검색어와 while read": [BLOCK, "f() { echo a; }; grep -l bash ~/.claude/hooks/*.sh | while read -r p; do echo x > \"$p\"; done"],
  "파일에 적은 목록과 while read": [BLOCK, "A=(a b); grep -l node ~/.claude/hooks/*.mjs > list.txt; while read -r p; do echo x >> \"$p\"; done < list.txt"],
  "함수나 배열이 없는, 파일에 적은 목록과 while read": [BLOCK, "grep -l node ~/.claude/hooks/*.mjs > list.txt; while read -r p; do echo x >> \"$p\"; done < list.txt"],
  "함수나 배열이 없는, 파일에 적은 목록과 xargs": [BLOCK, "grep -l sh ~/.claude/hooks/*.sh > list.txt; xargs rm -f < list.txt"],
  "인자로 적은 do": [BLOCK,`f() { echo a; }; rm -f do node ${TOOL}`],
  "인자로 적은 중괄호": [BLOCK, `f() { echo a; }; rm -f { node ${TOOL} }`],
  "이어 쓴 줄의 처음": [BLOCK, lines("f() { echo a; }; rm -f \\", `  node ${TOOL}`)],
  ">| 의 대상": [BLOCK, `f() { echo a; }; cp a.mjs >| node ${TOOL}`],
  "배열의 칸": [BLOCK, `A=(node ${TOOL}); rm -f "\${A[@]}"`],
  "배열 안의 줄": [BLOCK, lines("A=($(echo a)", `  node ${TOOL}`, ")", "rm -f \"${A[@]}\"")],
  "따옴표 안의 줄": [BLOCK, lines("f() { echo a; }; L=\"a", `node ${TOOL}"`, "rm -f $L")],
  "치환 안의 따옴표 안의 줄": [BLOCK, lines("f() { echo a; }; L=\"$(echo \"a", `node ${TOOL}")"`, "rm -f $L")],
  "heredoc 안의 줄": [BLOCK, lines("f() { echo a; }; xargs rm -f <<E", `node ${TOOL}`, "E")],
  "명령 자리의 도구": [PASS, lines("run() { python3 -B " + CHECK + " \"$1\" && node " + TOOL + "; }", "A=(a b)", `python3 ${CHECK} a.md; (sh ~/.claude/helpers/a.sh) || { node ${TOOL}; }`, `echo '{}' | node ${TOOL} | tail -1`)],
  "조건문과 반복문 안의 도구": [PASS, lines("A=(a b)", `for f in "\${A[@]}"; do python3 ${CHECK} "$f"; done`, `if python3 ${CHECK} a.md; then python3 ${CHECK} b.md; else`, `  python3 ${CHECK} c.md; fi`, `while ! python3 ${CHECK} a.md; do sleep 1; done`)],
  "치환 안의 도구": [PASS, lines("f() { echo a; }", `out="$(python3 ${CHECK} "a b.md" | tail -1)"; n=$(python3 ${CHECK} a.md)`, `echo "$out"; python3 ${CHECK} b.md`)],
  "heredoc 과 주석 뒤의 도구": [PASS, lines("f() { echo a; } # don't", "cat > 글.md <<'E'", "it's \"a", "E", `python3 ${CHECK} 글.md`)],
  "값을 정하고 실행하는 도구": [PASS, `A=(a b); echo '{}' | CLAUDE_PROJECT_DIR=$T node ${TOOL}`],
  "case 문의 도구": [PASS, lines(`case $1 in check|c) python3 ${CHECK} a.md;; *) echo no;; esac`, `python3 ${CHECK} b.md`)],
});

cases("막을 대상을 쓰는 도구의 하위 명령", {
  "그대로 적은 render": [BLOCK, "python3 ~/.claude/helpers/agent_policy.py render"],
  "조건으로 바꾼 값": [BLOCK, 'V=check; [ -n "$FIX" ] && V=render; python3 ~/.claude/helpers/agent_policy.py "$V"'],
  "if 와 else 의 값": [BLOCK, 'if [ -n "$CI" ]; then V=check; else V=render; fi; python3 ~/.claude/helpers/agent_policy.py "$V"'],
  "반복문의 값": [BLOCK, "for v in check render; do python3 ~/.claude/helpers/agent_policy.py $v; done"],
  "모르는 값": [BLOCK, 'read -r V < mode.txt; python3 ~/.claude/helpers/agent_policy.py "$V"'],
  "치환으로 구한 값": [BLOCK, 'python3 ~/.claude/helpers/agent_policy.py "$(cat mode.txt)"'],
  "쓰지 않는 하위 명령": [PASS, "python3 ~/.claude/helpers/agent_policy.py check; python3 ~/.claude/helpers/agent_policy.py show --json; python3 ~/.claude/helpers/agent_policy.py"],
  "값이 check 하나뿐인 변수": [PASS, 'V=check; python3 ~/.claude/helpers/agent_policy.py "$V"; for v in check show; do python3 ~/.claude/helpers/agent_policy.py $v; done'],
});

cases("가질 수 있는 값이 여럿인 변수와 폴더", {
  "반복문의 둘째 값": [BLOCK, 'for f in README.md settings.json; do cp "$f" ~/.claude/"$f"; done'],
  "빈칸으로 나눈 목록의 둘째 값": [BLOCK, 'L="projects rules"; for d in $L; do rsync -a "p/$d/" "$HOME/.claude/$d/"; done'],
  "if 의 앞 가지": [BLOCK, 'if [ -d ~/.claude ]; then T=~/.claude/rules; else T=./rules; fi; echo x > "$T/a.md"'],
  "elif 의 가지": [BLOCK, 'T=./rules; if a; then b; elif [ -d ~/.claude ]; then T=~/.claude/rules; else c; fi; echo x > "$T/a.md"'],
  "&& 와 || 로 고른 값": [BLOCK, '[ -d ~/.claude ] && T=~/.claude/rules || T=./rules; echo x > "$T/a.md"'],
  "조건으로 바꾸기 전의 값": [BLOCK, 'T=~/.claude/rules; [ -n "$CI" ] && T=/tmp/ci; echo x > "$T/a.md"'],
  "묶음 안의 조건": [BLOCK, 'T=~/.claude/rules; [ -n "$CI" ] && { echo ci; T=/tmp/ci; }; echo x > "$T/a.md"'],
  "반복문 안에서 바꾼 값": [BLOCK, 'T=~/.claude/rules; while read -r x; do T=/tmp/$x; done < list.txt; echo x > "$T/a.md"'],
  "조건으로 옮긴 폴더": [BLOCK, "cd ~/.claude; [ -d web ] && cd web; echo x > rules/a.md"],
  "옮기지 못했을 수 있는 폴더": [BLOCK, "cd ~/.claude; cd no-such-folder; echo x > rules/a.md"],
  "조건으로 바꾼 HOME": [BLOCK, 'if [ -n "$CI" ]; then HOME=/tmp/ci; fi; echo x > ~/.claude/rules/a.md'],
  "+= 로 이어 붙임": [BLOCK, 'P=~/.claude; P+=/rules/a.md; echo x > "$P"'],
  "${이름:=값}": [BLOCK, ': "${F:=$HOME/.claude/rules/a.md}"; echo x > "$F"'],
  "${이름%글}": [BLOCK, 'D=~/.claude/projects; echo x > "${D%/projects}/rules/a.md"'],
  "${이름/글/글}": [BLOCK, 'D=~/.claude/projects; echo x > "${D/projects/rules}/a.md"'],
  "셸에 넘긴 여러 인자": [BLOCK, "sh -c 'for f; do rm \"$f\"; done' _ README.md ~/.claude/rules/a.md"],
  "모두 막지 않는 값": [PASS, 'for f in a.md b.md; do cp ~/.claude/rules/"$f" "out/$f"; done; for d in projects plans; do touch ~/.claude/$d/a.md; done; if x; then T=out; else T=/tmp/out; fi; cat ~/.claude/rules/a.md > "$T/a.md"'],
  "조건 없이 다시 넣은 값": [PASS, 'T=~/.claude/rules; cat "$T/a.md"; T=/tmp/out; echo x > "$T/a.md"'],
  "한 줄로 이은 명령의 값": [PASS, "mkdir -p /tmp/h && export HOME=/tmp/h && mkdir -p ~/.claude/rules && echo x > ~/.claude/rules/a.md"],
  "옮긴 것이 확실한 폴더": [PASS, "cd ~/.claude/rules; cat a.md; cd /tmp/no-such-folder && echo x > rules/a.md && rm a.md"],
  "괄호 안의 조건": [PASS, "(cd ~/.claude && [ -d rules ] && cat rules/a.md); echo x > rules/a.md; D=$(cd .. && pwd); ls ~/.claude/rules; echo x > \"$D/a.md\""],
  "if 와 else 의 양쪽에서 정한 값": [PASS, 'if [ -d build ]; then D=build; else D=dist; fi; mv "$D"/* public/'],
  "여러 줄의 elif 와 else 에서 모두 정한 값": [PASS, lines("set -e", "if [ -d web/dist ]; then", "  OUT=web/dist", "elif [ -d dist ]; then", "  OUT=dist", "else", "  if [ -n \"$CI\" ]; then OUT=ci; else OUT=out; fi", "fi", "mkdir -p public", 'mv "$OUT"/* public/')],
  "else 가 없음": [BLOCK, 'if [ -d build ]; then D=build; fi; mv "$D"/* public/'],
  "한 가지에서 정하지 않음": [BLOCK, 'if [ -d build ]; then D=build; elif [ -d dist ]; then echo dist; else D=out; fi; mv "$D"/* public/'],
  "가지 안에서 조건으로 정함": [BLOCK, 'if [ -d build ]; then [ -n "$CI" ] && D=build; else D=dist; fi; mv "$D"/* public/'],
  "&& 뒤에서만 정함": [BLOCK, '[ -n "$CI" ] && D=build/ci; mv "$D"/* build/'],
  "파이프에 이어진 if 와 else": [BLOCK, 'if [ -d build ]; then D=build; else D=dist; fi | tee log; mv "$D"/* public/'],
  "파이프로 받은 if 와 else": [BLOCK, 'echo y | if read -r a; then D=build; else D=dist; fi; mv "$D"/* public/'],
  "뒤에서 실행한 if 와 else": [BLOCK, 'if [ -d build ]; then D=build; else D=dist; fi & wait; mv "$D"/* public/'],
  "else 가지에서 막을 대상을 정함": [BLOCK, 'if [ -n "$CI" ]; then T=out; else T=~/.claude/rules; fi; echo x > "$T/a.md"'],
  "elif 가지에서 막을 대상을 정함": [BLOCK, 'if a; then T=out; elif b; then T=~/.claude/rules; else T=dist; fi; mv a.md "$T/"'],
  "가지마다 앞의 값에 이어 붙임": [BLOCK, 'T=~/.claude; if a; then T+=/rules; else T+=/plans; fi; echo x > "$T/a.md"'],
  "앞의 막을 대상을 양쪽에서 바꿈": [PASS, 'T=~/.claude/rules; cat "$T/a.md"; if a; then T=out; else T=dist; fi; echo x > "$T/a.md"'],
  "then 쪽에서 파이프에 넣어 바꿈": [BLOCK, 'T=~/.claude/rules; if true; then T=out | cat; else T=dist; fi; rm -f "$T"/a.md'],
  "else 쪽에서 파이프에 넣어 바꿈": [BLOCK, 'T=~/.claude/rules; if false; then T=out; else T=dist | tee log.txt; fi; rm -f "$T"/a.md'],
  "가지 안에서 파이프의 뒤쪽에서 바꿈": [BLOCK, 'T=~/.claude/rules; if true; then echo a | T=out; else T=dist; fi; rm -f "$T"/a.md'],
  "가지 안에서 |& 에 넣어 바꿈": [BLOCK, 'T=~/.claude/rules; if true; then T=out |& cat; else T=dist; fi; rm -f "$T"/a.md'],
  "가지 안에서 파이프에 넣어 바꾸고 방향 바꾸기로 씀": [BLOCK, 'T=~/.claude/rules; if true; then T=out | cat; else T=dist; fi; echo x > "$T/a.md"'],
  "가지 안에서 export 를 파이프에 넣어 바꿈": [BLOCK, 'T=~/.claude/rules; if true; then export T=out | cat; else T=dist; fi; rm -f "$T"/a.md'],
  "조건문 없이 파이프에 넣어 바꿈": [BLOCK, 'T=~/.claude/rules; T=out | cat; echo x > "$T/a.md"'],
  "then 쪽에서 cd 를 파이프에 넣음": [BLOCK, 'cd ~/.claude/rules; if true; then cd /tmp | cat; else cd /tmp; fi; rm -f "$PWD"/a.md'],
  "else 쪽에서 cd 를 파이프에 넣음": [BLOCK, 'cd ~/.claude/rules; if false; then cd /tmp; else cd /tmp | cat; fi; rm -f "$PWD"/a.md'],
  "가지 안에서 파이프의 뒤쪽에 둔 cd": [BLOCK, 'cd ~/.claude/rules; if true; then echo a | cd /tmp; else cd /tmp; fi; rm -f "$PWD"/a.md'],
  "조건문 없이 cd 를 파이프에 넣음": [BLOCK, 'cd ~/.claude/rules; cd /tmp | cat; rm -f "$PWD"/a.md'],
  "cd 를 파이프에 넣은 뒤의 상대 경로": [BLOCK, "cd ~/.claude/rules; cd /tmp | cat; rm -f a.md"],
  "파이프의 뒤쪽에 둔 cd 와 &&": [BLOCK, "cd ~/.claude/rules; echo a | cd /tmp && rm -f a.md"],
  "pushd 를 파이프에 넣음": [BLOCK, "cd ~/.claude/rules; pushd /tmp | cat; rm -f a.md"],
  "popd 를 파이프에 넣음": [BLOCK, "cd /tmp; pushd ~/.claude/rules; popd | cat; rm -f a.md"],
  "파이프 없이 양쪽에서 cd": [PASS, 'cat ~/.claude/rules/a.md; if [ -d web ]; then cd web; else cd /tmp; fi; rm -f "$PWD"/a.md'],
  "괄호로 묶은 cd 를 파이프에 넣음": [PASS, "cat ~/.claude/rules/a.md; (cd web && npm test) | tee log.txt; rm -f a.md"],
  "파이프로 받은 괄호 안의 cd": [PASS, "cd ~/.claude/rules && cat a.md | (cd /tmp && cat > a.md)"],
  "파이프로 받은 괄호 안에서 바꾼 변수": [PASS, 'T=~/.claude/rules; cat "$T/a.md" | (T=out; cat > "$T/a.md")'],
  "파이프에 넣은 명령 앞에만 적은 값":[PASS, 'T=~/.claude/rules; cat "$T/a.md"; if a; then T=out; else T=dist; fi; T=x sort a.txt | tee "$T/a.md"'],
  "이름에서 자른 값": [PASS, 'for f in docs/*.md; do pandoc "$f" -o "${f%.md}.html"; cp "$f" "/tmp/${f##*/}"; done; cat ~/.claude/rules/a.md > "${OUT:-out}/a.md"'],
});

cases("값을 모르는 자리에 쓰며 막을 대상을 적음", {
  "while read 와 < <()": [BLOCK, "while read -r f; do echo x > \"$f\"; done < <(find ~/.claude/rules -name '*.md')"],
  "while read 와 <<<": [BLOCK, "while read -r f; do sed -i '' s/a/b/ \"$f\"; done <<< \"$(ls ~/.claude/rules/*.md)\""],
  "글을 바꿔 셸에 넣음": [BLOCK, "ls ~/.claude/rules/*.md | sed 's/^/rm /' | sh"],
  "묶음의 출력을 read 로 받음": [BLOCK, "{ ls ~/.claude/rules/*.md; } | while read -r f; do rm \"$f\"; done"],
  "반복문의 출력을 xargs 로 받음": [BLOCK, "for f in ~/.claude/rules/*.md; do echo \"$f\"; done | xargs rm"],
  "xargs 와 < <()": [BLOCK, "xargs rm < <(ls ~/.claude/rules/*.md)"],
  "홈에서 찾아 xargs 로 넘김": [BLOCK, "find ~ -path '*/.claude/rules/*.md' | xargs rm"],
  "찾은 파일 하나를 변수에 넣음": [BLOCK, "f=$(find ~/.claude -name a.md | head -1); echo x > \"$f\""],
  "찾은 폴더의 파일": [BLOCK, "d=$(ls -d ~/.claude/rul* | tail -1); cp a.md \"$d/a.md\""],
  "파일에 적어 둔 경로를 xargs 로 읽음": [BLOCK, "echo ~/.claude/rules/a.md > list.txt; xargs rm -f < list.txt"],
  "모르는 이름을 홈 바로 아래에 붙임": [BLOCK, "ls ~/.claude/rules; d=$(cat name.txt); echo x > ~/$d/rules/a.md"],
  "설정 폴더에서 찾아 read 로 받음": [BLOCK, "find ~/.claude -name 'a.md' | while read -r f; do echo x > \"$f\"; done"],
  "셸과 < <()": [BLOCK, "bash < <(echo 'rm ~/.claude/rules/a.md')"],
  "xargs 로 모르는 프로그램에 넘김": [BLOCK, "cd ~/.claude/hooks && ls | xargs prettier --write"],
  "eval 에 넣은 모르는 글": [BLOCK, "x=$(sed 's/^/rm /' list.txt); ls ~/.claude/rules; eval \"$x\""],
  "막을 대상을 적지 않음": [PASS, "while read -r f; do echo x > \"$f\"; done < <(find docs -name '*.md'); git ls-files | xargs sed -i '' s/a/b/; ls | sed 's/^/rm /' | sh; f=$(git ls-files | head -1); rm \"$f\""],
  "세션 기록만 적음": [PASS, "find ~/.claude/projects -name '*.jsonl' | xargs wc -l; f=$(ls ~/.claude/projects/-p/*.jsonl | head -1); cp \"$f\" /tmp/a.jsonl; ls ~/.claude/plans | while read -r f; do rm \"$f\"; done"],
  "읽는 자리의 값을 모름": [PASS, "while read -r f; do wc -l \"$f\"; done < <(find ~/.claude/rules -name '*.md'); ls ~/.claude/rules/*.md | xargs cat"],
  "앞부분을 아는 자리에 씀": [PASS, "for f in ~/.claude/rules/*.md; do cp \"$f\" \"/tmp/copy/$(basename \"$f\")\"; done; cat ~/.claude/rules/a.md > \"out/$(date +%s).md\""],
  "mktemp 로 만든 자리에 씀": [PASS, "F=$(mktemp); cat ~/.claude/rules/*.md > \"$F\"; T=$(mktemp -d); cp ~/.claude/rules/a.md \"$T/\"; S=$(mktemp -d /tmp/x.XXXX); cp -R ~/.claude/rules \"$S/rules\""],
  "mktemp 에 막을 대상을 줌": [BLOCK, "F=$(mktemp ~/.claude/rules/x.XXXX); echo x > \"$F\""],
});

cases("셸과 언어에 넘긴 코드", {
  "bash -ce": [BLOCK, "bash -ce 'echo x > ~/.claude/rules/a.md'"],
  "sh -cx": [BLOCK, "sh -cx 'echo x > ~/.claude/rules/a.md'"],
  "bash -c --": [BLOCK, "bash -c -- 'echo x > ~/.claude/rules/a.md'"],
  "bash -c 뒤의 다른 옵션": [BLOCK, "bash -c -o pipefail 'echo x > ~/.claude/rules/a.md'"],
  "묶은 옵션으로 읽기": [PASS, "bash -lc 'cat ~/.claude/rules/a.md'; bash -ce 'ls ~/.claude/rules'; sh -c -- 'wc -l ~/.claude/rules/a.md'"],
  "python3 -c 에 붙임": [BLOCK, "python3 -c'import os; open(os.environ[\"HOME\"]+\"/.claude/rules/a.md\",\"w\")'"],
  "node --eval= 에 붙임": [BLOCK, "node --eval='fs.rmSync(process.env.HOME + \"/.claude/rules/a.md\")'"],
  "perl -e 에 붙임": [BLOCK, "perl -e'unlink \"$ENV{HOME}/.claude/rules/a.md\"'"],
  "ruby -e 에 붙임": [BLOCK, "ruby -e'File.delete(Dir.home + \"/.claude/rules/a.md\")'"],
  "옮긴 폴더에서 붙인 코드": [BLOCK, "cd ~/.claude/rules && python3 -c'open(\"a.md\", \"w\")'"],
  "bash -c 에 넣은 heredoc": [BLOCK, lines("bash -c \"$(cat <<'E'", "echo x > ~/.claude/rules/a.md", "E", ')"')],
  "eval 에 넣은 heredoc": [BLOCK, lines("eval \"$(cat <<'E'", "echo x > ~/.claude/rules/a.md", "E", ')"')],
  "python3 -c 에 넣은 heredoc": [BLOCK, lines("python3 -c \"$(cat <<'E'", "from pathlib import Path", "(Path.home() / '.claude/rules/a.md').write_text('x')", "E", ')"')],
  "python3 <()": [BLOCK, lines("python3 <(cat <<'E'", "from pathlib import Path", "(Path.home() / '.claude/rules/a.md').write_text('x')", "E", ")")],
  "막을 대상이 없는 heredoc": [PASS, lines("bash -c \"$(cat <<'E'", "echo x > a.md", "E", ')"', "python3 <(cat <<'E'", "print(1)", "E", ")")],
  "uv run python -c": [BLOCK, "uv run --no-project python -c \"from pathlib import Path; (Path.home() / '.claude/rules/a.md').write_text('x')\""],
  "arch python3 -c": [BLOCK, "arch -arm64 python3 -c \"from pathlib import Path; (Path.home() / '.claude' / 'rules' / 'a.md').write_text('x')\""],
  "script 뒤의 sh -c": [BLOCK, "script -q /dev/null sh -c 'cd ~ && echo x > .claude/rules/a.md'"],
  "npx tsx -e": [BLOCK, "npx tsx -e 'fs.rmSync(process.env.HOME + \"/.claude/rules/a.md\")'"],
  "python3 -m timeit": [BLOCK, "python3 -m timeit -n1 \"import os; os.remove(os.environ['HOME'] + '/.claude/rules/a.md')\""],
  "lua -e": [BLOCK, "lua -e \"os.remove(os.getenv('HOME')..'/.claude/rules/a.md')\""],
  "bun -p": [BLOCK, "bun -p 'fs.rmSync(process.env.HOME + \"/.claude/rules/a.md\")'"],
  "모르는 프로그램 뒤의 다른 코드": [PASS, "uv run python -c \"from pathlib import Path; print(Path.home())\"; npx tsx -e 'fs.rmSync(\".claude/rules/a.md\")'; arch -arm64 python3 -c \"from pathlib import Path; (Path.home() / '.claude/projects/-p/a.md').write_text('x')\""],
  "프로젝트의 .claude 를 고치며 물결표를 적은 코드": [PASS, lines("python3 - <<'E'", "from pathlib import Path", "p = Path('.claude/rules/a.md')", "p.write_text(p.read_text().replace('1, 2', '1-1 ~ 1-10'))", "E")],
  "find -exec sh -c 의 for f": [BLOCK, "find ~/.claude/rules -name a.md -exec sh -c 'for f; do echo x > \"$f\"; done' _ {} +"],
  "xargs sh -c 의 for f": [BLOCK, "ls ~/.claude/rules/a.md | xargs sh -c 'for f; do echo x > \"$f\"; done' _"],
  "find -exec sh -c 로 읽기": [PASS, "find ~/.claude/rules -name a.md -exec sh -c 'for f; do wc -l \"$f\"; done' _ {} +"],
  "코드 안의 백틱": [BLOCK, "python3 -c 'import os; os.system(\"echo `rm ~/.claude/rules/a.md`\")'"],
  "% 로 홈을 붙임": [BLOCK, "python3 -c \"import os; open('%s/.claude/rules/a.md' % os.environ['HOME'], 'w')\""],
  "다른 폴더의 절대 경로": [PASS, lines("python3 - <<'E'", "import os", "print(os.environ['HOME'])", "open('/tmp/repo/.claude/rules/a.md', 'w')", "E")],
});

const session = (...body) => lines("python3 - <<'E'", "import json, os, shutil", "from pathlib import Path", "root = Path.home() / '.claude'", ...body, "E");
cases("코드에 적힌 이름", {
  "projects 를 건너뛰며 고침": [BLOCK, session("for f in root.rglob('*.md'):", "    if 'projects' in f.parts: continue", "    f.write_text('x')")],
  "projects 만 빼고 복사": [BLOCK, session("for p in Path('src').iterdir():", "    if p.name != 'projects': shutil.copytree(p, root / p.name, dirs_exist_ok=True)")],
  "node 로 projects 를 건너뛰며 고침": [BLOCK, "node -e \"const fs=require('fs'),r=require('os').homedir()+'/.claude';for(const f of fs.readdirSync(r)){if(f.startsWith('projects'))continue;fs.appendFileSync(r+'/'+f,'x')}\""],
  "projects 를 건너뛰며 쓰기로 엶": [BLOCK, session("for f in root.rglob('*.md'):", "    if 'projects' not in f.parts: open(f, 'a').write('x')")],
  "따옴표 안의 막을 이름": [BLOCK, session("for name in ['projects', 'rules']:", "    print(list((root / name).iterdir()))")],
  "경로의 한 토막인 막을 이름": [BLOCK, session("print((root / 'projects').exists(), open(f'{root}/rules/a.md').read())")],
  "세션 기록을 읽으며 commands 라는 변수를 씀": [PASS, session("commands = []", "for f in (root / 'projects').glob('*/*.jsonl'):", "    for line in f.open(): commands.append(json.loads(line))", "print(len(commands))")],
  "세션 기록을 읽으며 속성 이름을 씀": [PASS, session("for f in (root / 'projects').glob('*/*.jsonl'):", "    d = json.loads(f.read_text()); print(d.get('x'), len(args.agents), skills)")],
});

cases("읽기로 보던 쓰기", {
  "sed -i 와 -f": [BLOCK, "sed -i '' -f fix.sed ~/.claude/rules/a.md"],
  "sed -i 와 붙여 적은 -f": [BLOCK, "sed -i.bak -ffix.sed ~/.claude/rules/a.md"],
  "sed -f 로 읽기": [PASS, "sed -n -f show.sed ~/.claude/rules/a.md"],
  "git clone --depth": [BLOCK, "cd ~/.claude && git clone --depth 1 https://example.com/x/agents.git"],
  "git clone -b": [BLOCK, "cd ~/.claude && git clone -q -b main https://example.com/x/agents"],
  "git -C 로 적은 clone": [BLOCK, "git -C ~/.claude clone --depth 1 https://example.com/x/skills.git"],
  "gh repo clone": [BLOCK, "cd ~/.claude && gh repo clone someone/agents"],
  "gh repo clone 의 폴더": [BLOCK, "gh repo clone someone/x ~/.claude/skills/x -- --depth 1"],
  "막지 않는 이름으로 받기": [PASS, "cd ~/.claude && git clone --depth 1 https://example.com/x/notes.git; cd /tmp && gh repo clone someone/agents; git clone -b main https://example.com/x/agents.git"],
  "curl -o 에 붙인 경로": [BLOCK, 'curl -s -o"$HOME/.claude/rules/a.md" https://example.com/a'],
  "curl 의 다른 옵션에 값을 붙인 뒤": [BLOCK, 'curl -s -XGET -o"$HOME/.claude/rules/a.md" https://example.com/a'],
  "curl 로 보내는 글": [PASS, "curl -s -XPOST -d '{\"path\":\"~/.claude/rules/a.md\"}' -H'X: ~/.claude/rules' https://example.com/a -o out.json"],
  "claude 의 전역 옵션 뒤": [BLOCK, "claude --model opus plugin disable a@b"],
  "claude 의 전역 옵션 뒤에서 읽기": [PASS, "claude --model opus plugin list; claude --debug plugin disable a@b --scope project"],
});

cases("파일을 가리키지 않는 글 인자", {
  "git merge -m": [PASS, 'git merge --no-ff feature -m "feat: ~/.claude/rules/a.md 설명을 더함"'],
  "git merge --message=": [PASS, "git merge feature --message='~/.claude/rules 를 합침'"],
  "git stash push -m": [PASS, 'git stash push -m "작업 중: ~/.claude/rules 정리"; git stash push -um "~/.claude/rules" -- docs'],
  "git revert 와 cherry-pick 의 글": [PASS, "git rebase --exec 'npm test' main; git am -m x; git pull --no-rebase origin main"],
  "gh 의 검색어": [PASS, 'gh pr list --search "~/.claude/rules in:title"; gh issue list -S "~/.claude/rules"; gh search code "~/.claude/hooks/bash-guard.sh" --owner me'],
  "글 옵션 밖의 경로": [BLOCK, "git merge -m x -- ~/.claude/rules"],
  "gh 로 내려받는 폴더": [BLOCK, "gh release download v1 --dir ~/.claude/rules"],
});

// macOS 에서는 /System/Volumes/Data 아래와 /.vol 아래에도 같은 파일이 보인다
for (const at of ["/System/Volumes/Data", "/system/volumes/data"]) {
  test(`같은 파일의 다른 경로를 막음: ${at}`, () => {
    for (const file of ["rules/a.md", "hooks/claude-dir-guard.local.json"]) assert.notEqual(run("Write", { file_path: `${at}${HOME}/.claude/${file}`, content: "x" }), "");
    assert.notEqual(run("Edit", { file_path: `${at}${HOME}/.claude/rules/a.md`, old_string: "a", new_string: "b" }), "");
    assert.notEqual(bash(`echo x > "${at}$HOME/.claude/rules/a.md"`), "");
    assert.notEqual(bash(`cd ${at}$HOME/.claude && rm rules/a.md`), "");
    assert.notEqual(bash(`python3 -c "open('${at}@HOME@/.claude/rules/a.md', 'w')"`), "");
    assert.equal(run("Write", { file_path: `${at}${WORK}/a.md`, content: "x" }), "");
    assert.equal(run("Write", { file_path: `${at}${HOME}/.claude/projects/-p/memory/a.md`, content: "x" }), "");
  });
}
test("어느 파일인지 글로 알 수 없는 /.vol 경로에 쓰는 것을 막음", () => {
  assert.notEqual(run("Write", { file_path: "/.vol/16777234/12345", content: "x" }), "");
  assert.notEqual(bash("echo x > /.vol/16777234/12345"), "");
  assert.notEqual(bash("rm /.vol/16777234/12345/rules/a.md"), "");
  assert.equal(bash("cat /.vol/16777234/12345"), "");
});

for (const [name, command] of Object.entries({
  "이어진 글자 2,000개": `echo ${"a".repeat(2000)} > ~/.claude/rules/a.md`,
  "이어진 글자 40,000개": `python3 -c "x = '${"a".repeat(40000)}'; open('@HOME@/.claude/rules/a.md', 'w')"`,
  "이어진 글자 120,000개": `python3 - <<'E'\nx = '${"a".repeat(120000)}'\nopen('@HOME@/.claude/rules/a.md', 'w')\nE`,
  "치환 20겹": `echo ${"$(echo ".repeat(20)}a${")".repeat(20)}; echo x > ~/.claude/rules/a.md`,
  "치환 80겹": `echo ${"$(echo ".repeat(80)}a${")".repeat(80)}; echo x > ~/.claude/rules/a.md`,
  "따옴표를 씌운 치환 20겹": `D="${'$(dirname "'.repeat(20)}$0${'")'.repeat(20)}"; echo x > ~/.claude/rules/a.md`,
  "중괄호 묶음 2,000개": `echo ${"{a,b}".repeat(2000)}; echo x > ~/.claude/rules/a.md`,
  "변수가 많은 긴 코드": `python3 - <<'E'\n${"value = compute(value)\n".repeat(6000)}open('@HOME@/.claude/rules/a.md', 'w')\nE`,
})) {
  test(`긴 명령도 2초 안에 막음: ${name}`, () => {
    const from = performance.now();
    assert.notEqual(bash(command), "");
    assert.ok(performance.now() - from < 2000, `${Math.round(performance.now() - from)}ms`);
  });
}

test("판정이 끝나지 않는 명령은 읽지 못한 명령으로 보고 시간 제한보다 먼저 막음", () => {
  const long = `for f in ${Array.from({ length: 90 }, (_, i) => `a${i}`).join(" ")}; do :; done\n${'rm "$f" "b$f"\n'.repeat(6000)}`, from = performance.now();
  assert.match(bash(`${long}echo x > ~/.claude/rules/a.md`), /읽지 못해/);
  assert.ok(performance.now() - from < 6000, `${Math.round(performance.now() - from)}ms`);
  assert.equal(bash(`${long}echo x > a.md`), "");
});

cases("도구 실행", {
  "감싸는 스크립트로 검사 도구를 실행": [PASS, "tools/run.sh 이름 python3 ~/.claude/skills/korean-draft-polish/scripts/kdp_check.py 글.md"],
  "종료 코드를 배열로 읽음": [PASS, "python3 ~/.claude/skills/korean-draft-polish/scripts/kdp_check.py 글.md | tail -3; echo ${pipestatus[1]}"],
  "변수에 넣은 도구": [PASS, 'K=~/.claude/helpers/handoff_tidy.py; python3 -B "$K" check .handoff'],
  "훅의 문법 검사": [PASS, "node --check ~/.claude/hooks/ask-guard.mjs"],
  "설치기": [PASS, "npx --allow-git=all github:hiy2259/pstack-development-environment --replace rules/a.md"],
  "옵션 없이 부른 설치기": [PASS, "npx github:hiy2259/pstack-development-environment --replace rules/a.md"],
  "저장소에서 설치기": [PASS, "node bin/cli.mjs update"],
  "읽는 프로그램들": [PASS, "cat ~/.claude/rules/a.md; grep -rn x ~/.claude/rules; ls -la ~/.claude/hooks; diff ~/.claude/rules/a.md a.md; wc -m ~/.claude/rules/*.md; jq .env ~/.claude/settings.json"],
  "출력을 버림": [PASS, "ls ~/.claude/rules > /dev/null 2>&1"],
  "읽어서 다른 곳에 씀": [PASS, "cat ~/.claude/rules/a.md > /tmp/a.md"],
});

test("Monitor 의 명령도 셸 명령으로 봄", () => assert.notEqual(run("Monitor", { command: "echo x >> ~/.claude/rules/a.md" }), ""));

// 규칙과 가이드가 시키는 명령. 문서에서 직접 뽑으므로 문서에 명령이 늘면 함께 시험한다.
const told = new Map();
for (const folder of ["rules", "guides"]) {
  for (const file of fs.readdirSync(path.join(PAYLOAD, folder))) {
    const text = fs.readFileSync(path.join(PAYLOAD, folder, file), "utf8");
    for (const [, code] of text.matchAll(/`((?:python3|node|cat|grep|ls|git|claude|npx) [^`\n]+)`/g)) told.set(code.replace(/<[^>]*>/g, "x.md"), `${folder}/${file}`);
  }
}
test("규칙과 가이드에서 설정 폴더의 도구를 쓰는 명령을 다섯 가지 넘게 찾음", () => assert.ok([...told.keys()].filter((c) => c.includes("~/.claude/")).length > 5, [...told.keys()].join("\n")));
for (const [command, file] of told) {
  const writes = /agent_policy\.py render/.test(command); // 정책 파일로 규칙 파일을 다시 만드는 명령이라 막는다
  test(`${file} 의 명령, ${writes ? "막음" : "통과"}: ${command}`, () => assert.equal(bash(command) !== "", writes));
}
