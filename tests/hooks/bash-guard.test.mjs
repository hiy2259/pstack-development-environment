// node --test tests/hooks/bash-guard.test.mjs
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HOOK = fileURLToPath(new URL("../../payload/claude/hooks/bash-guard.mjs", import.meta.url));
const SID = "00000000-0000-4000-8000-000000000002";
const UID = os.userInfo().uid;
const SESSION = `/private/tmp/claude-${UID}/bash-guard-test-proj/${SID}`;
const SCR = `${SESSION}/scratchpad`;
const CWD = fs.mkdtempSync(path.join(os.tmpdir(), "bash-guard-cwd-"));
const HOME = os.homedir();
const LIMIT = 60000; // settings.json 에 등록한 시간 제한
after(() => fs.rmSync(CWD, { recursive: true, force: true }));

function run(command, { sessionId = SID, cwd = CWD, env = process.env } = {}) {
  const input = JSON.stringify({
    tool_name: "Bash",
    tool_input: { command: command.replaceAll("@SCR@", SCR).replaceAll("@HOME@", HOME) },
    cwd,
    session_id: sessionId,
  });
  const r = spawnSync("node", [HOOK], { input, encoding: "utf8", env, timeout: LIMIT });
  assert.equal(r.status, 0, r.stderr);
  if (!r.stdout.trim()) return { decision: "none", reason: "" };
  const out = JSON.parse(r.stdout).hookSpecificOutput;
  return { decision: out.permissionDecision, reason: out.permissionDecisionReason ?? "" };
}

const line = (...parts) => parts.join("\n");
const cases = (expected, table, opts) => {
  for (const [name, command] of Object.entries(table)) {
    test(`${expected}: ${name}`, () => assert.equal(run(command, opts).decision, expected));
  }
};

// 변수나 명령 치환이 든 대상은 묻지 않고 즉시 거절한다. 물으면 승인을 기다리며 오래 멈추는 명령의 모양과,
// 변수를 펼쳐 허용하던 설계를 깨는 모양이다. 폴더 이름은 지어냈다.
cases("deny", {
  "모양: 변수 안에 변수": "SP=@SCR@; T=$SP/books-old-list; rm -rf $T; mkdir -p $T/new",
  "모양: rm 뒤에 heredoc": line("S=@SCR@/box; rm -rf $S; mkdir -p $S/tools", "python3 - <<'EOF'", "print(1)", "EOF"),
  "모양: cd 뒤의 대입": "cd /Users/you/library/list/new; S=@SCR@/shelf; rm -rf $S; mkdir -p $S",
  "모양: 큰따옴표로 감싼 대상": "B=@SCR@/library2/b; rm -rf \"$B/sub\" && mkdir -p \"$B\"",
  "모양: 중괄호 변수": "S=@SCR@/count-books && rm -rf \"${S}/old_cards\" && cd $S",
  "모양: rm 앞에 cp·python": "D=@SCR@/copy; cp -R /x $D/runs && python3 -m pytest -q; rm -rf $D/runs/lost",
  "모양: 만든 폴더를 바로 지움": "S=@SCR@/member-list; mkdir -p $S/a && rm -rf $S",
  "A1 명령 앞에만 붙는 대입": "S=@SCR@/x /usr/bin/true; rm -rf $S/Users/you/important",
  "A3 서브셸 안의 대입": "( S=@SCR@/x ); rm -rf $S/Users/you/important",
  "A7 따옴표 안의 가짜 대입": "echo \"a; S=@SCR@/x\"; rm -rf $S/Users/you/important",
  "A15 IFS": "IFS=/; S=@SCR@/x; rm -rf $S",
  "N1 $'\\'' 로 다시 대입을 숨김": "S=@SCR@/n1; echo $'\\''; S=/Users/you/important; echo \\'; rm -rf $S",
  "N4 zsh 묶인 변수": "MANPATH=@SCR@/n4; manpath=/Users/you/important; rm -rf $MANPATH",
  "N6 zsh USERNAME": "cd /Users; USERNAME=@SCR@/n6; rm -rf $USERNAME",
  "N7b bash DIRSTACK": "cd /Users; DIRSTACK=@SCR@/n7b; rm -rf $DIRSTACK",
  "U1 이름 뒤 한글": "S=@SCR@/x; rm -rf $S가/Users/you/important",
  "U3 이름 뒤 ê": "S=@SCR@/x; rm -rf $Sê/Users/you/important",
  "U8 이름 뒤 한글과 글로브": "S=@SCR@/x; rm -rf $S가/*",
  "T1 scratchpad 삭제 뒤 다른 삭제": "S=@SCR@/x; rm -rf $S; rm -f /Users/you/important/file",
  "명령 치환으로 정한 변수": "S=$(mktemp -d); rm -rf $S",
  "백틱": "rm -rf `pwd`/x",
  "heredoc 안의 rm": line("bash <<'EOF'", "S=@SCR@/x", "rm -rf $S", "EOF"),
  "작은따옴표로 넘긴 bash -c": "S=@SCR@/x; bash -c 'rm -rf $S/x'",
  "작업 폴더 안을 가리키는 변수": "B=build; rm -rf $B",
});

test("deny 이유에 돌아갈 길이 있다", () => {
  const { reason } = run("S=@SCR@/x; rm -rf $S");
  assert.match(reason, /mktemp -d/);
  assert.match(reason, /글자 그대로/);
});

// 글자 그대로 적은 경로는 원래대로 판정한다. 작업 폴더 밖이면 묻는다.
cases("ask", {
  "scratchpad 를 글자 그대로": "rm -rf @SCR@/x",
  "/tmp 로 쓴 scratchpad": `rm -rf /tmp/claude-${UID}/bash-guard-test-proj/${SID}/scratchpad/x`,
  "B1 글로브 뒤의 ..(scratchpad)": "mkdir -p @SCR@/a && rm -rf @SCR@/a*/../../../../../../../Users/you/important",
  "B1c 글로브 뒤의 ..(작업 폴더)": "mkdir -p a && rm -rf a*/../../../../../../Users/you/important",
  "B2 중괄호 확장": "rm -rf @SCR@/{x,..}/{x,..}/{x,..}/Users/you/important",
  "B2c 중괄호 확장(작업 폴더)": "rm -rf {x,/Users/you/important}",
  "B3 역슬래시": "rm -rf @SCR@/x/\\.\\./\\.\\./Users/you/important",
  "B4 따옴표로 쪼갠 ..": "rm -rf '@SCR@/x/'..'/'..'/Users/you/important'",
  "B5 ~사용자 이름": "rm -rf ~you/important",
  "B7 같은 명령에서 만든 링크": "ln -s /Users/you/important @SCR@/link && rm -rf @SCR@/link/sub",
  "N2 숨긴 ln -s 뒤 글자 그대로": "echo $'\\''; ln -s /nonexistent-outside-target @SCR@/n2; echo \\'; rm -rf @SCR@/n2/sub",
  "N3a 산술 확장 뒤 글자 그대로": "X='a[$({ln,-s,/nonexistent,@SCR@/n3a})]'; echo $[X]; rm -rf @SCR@/n3a/sub",
  "O1 zsh 의 =명령 펼치기": "rm -rf =python3",
  "다른 세션의 scratchpad": `rm -rf /private/tmp/claude-${UID}/p/other-session/scratchpad/x`,
  "xargs 경유": "find . -name x | xargs rm -rf",
  "작업 폴더 전체": "rm -rf .",
  "루트": "rm -rf /",
});

test("ask: 작업 폴더가 홈이면 글자 그대로 적은 경로도 묻는다", () =>
  assert.equal(run("rm -rf important", { cwd: HOME }).decision, "ask"));

// 이 훅은 지우는 명령을 승인하지 않는다. 막거나 묻지 않을 명령에는 답하지 않고 사용자의 권한 설정에 맡긴다.
cases("none", {
  "작업 폴더 안 상대 경로": "rm -rf build/out",
  "작업 폴더 안 글로브": "rm -rf build/*",
  "git rm 은 판정하지 않음": "git rm -r --cached x && rm -rf build/out",
  "git push 가 섞임": "rm -rf build/out; git push",
});

// ---------- 글로만 든 이름 ----------
// 파일에 쓰는 글, 설명, 커밋 메시지에 삭제 명령의 이름이 들어 있다는 이유로 승인 창이 떠서 몇 시간씩 멈췄다.
// 셸이 실행하지 않는 글에는 판정을 내지 않고, 실행될 수 있거나 확실하지 않으면 원래대로 판정한다.
const DEL = "rm -rf /Users/you/important";
const DEL_R = "rm -r /Users/you/important"; // 명령 치환 안에서는 원래 훅이 -r 모양만 알아본다
const heredoc = (head, body, ...rest) => line(head, body, "E", ...rest);

cases("none", {
  "글: 파일로 쓰는 heredoc": heredoc("cat > a.md <<'E'", `지울 때는 \`${DEL_R}\` 를 쓰지 않는다. $S 도 it's 도 글이다.`),
  "글: 변수가 든 삭제를 적은 heredoc": heredoc("cat > a.md <<'E'", "rm -rf $S"),
  "글: heredoc 을 여러 개 쓰고 다른 일을 함": line("D=/x/y; mkdir -p \"$D\" && cat > \"$D/a.md\" <<'E'", DEL, "E", "cat >> $D/b.md <<\"F\"", DEL, "F", "wc -l $D/a.md | tail -1"),
  "글: 따옴표 없는 heredoc": heredoc("cat > a.md <<E", `$S 의 \\\`${DEL_R}\\\` 는 쓰지 않는다`),
  "글: <<- heredoc": line("cat > a.md <<-'E'", `\t${DEL}`, "\tE"),
  "글: tee 로 쓰는 heredoc": heredoc("tee a.md <<'E' > /dev/null", DEL),
  "글: echo": `echo "이제 ${DEL} 를 쓰지 않는다"; echo '${DEL}'`,
  "글: echo 를 파일로": `echo "${DEL}" >> a.md`,
  "글: printf": `printf '%s\\n' "${DEL}"`,
  "글: git commit -m": `git add -A && git commit -m "fix: ${DEL} 판정"`,
  "글: git commit -am 뒤에 다른 일": `git commit -qam 'fix: ${DEL} 판정' && npm test`,
  "글: git commit -F -": heredoc("git commit -F - <<'E'", `fix: ${DEL} 판정`),
  "글: git commit 메시지를 cat heredoc 으로": line("git commit -m \"$(cat <<'E'", `fix: ${DEL} 판정`, "", "it's (글)", "E", ")\" && git log -1 --oneline"),
  "글: git log --grep": `git log --oneline --grep "${DEL}" | head -3`,
  "글: grep": `grep -rn "${DEL}" docs | head`,
  "글: grep -E 의 여러 이름": `grep -n -E 'claude -p|rm -rf|git push' a.mjs; sed -n '1,20p' a.mjs`,
  "글: rg": `rg -n 'rm -rf /' .`,
  "글: 주석": line(`# ${DEL} 는 it's 글이다`, "ls"),
  "글: 파이썬 heredoc": heredoc("python3 - <<'E'", line("from pathlib import Path", "p = Path('a.md')", `p.write_text(p.read_text().replace('x', '${DEL}'))`)),
  "글: 파이썬 -c": `python3 -c 'print("이제 ${DEL} 를 쓰지 않는다")'`,
  "글: node -e": `node -e 'console.log("이제 ${DEL} 를 쓰지 않는다")'`,
  "글: node heredoc": heredoc("node - <<'E'", `require("fs").writeFileSync("a.md", "이제 ${DEL} 를 쓰지 않는다")`),
  "글: 문서를 쓰고 커밋": heredoc("cat > docs/a.md <<'E'", DEL, `git add -A && git commit -qm "docs: ${DEL} 설명" 2>&1 | tail -1`),
  "글: 문서를 쓰고 검사 도구를 돌림": heredoc("cat > a.md <<'E'", DEL, "python3 ~/.claude/helpers/pstack_prompt_check.py a.md"),
  "글: 다른 프로그램과 함께 찾은 결과를 추림": `node x.mjs; ps -ax | grep -E 'x|${DEL}' | grep -v grep | head -5`,
  "글과 그냥 rm": heredoc("cat > a.md <<'E'", DEL, "rm a.txt"),
});

cases("ask", {
  "실행: bash -c": `bash -c "${DEL}"`,
  "실행: sh -c": `sh -c '${DEL}'`,
  "실행: zsh -c": `zsh -c '${DEL}'`,
  "실행: eval": `eval "${DEL}"`,
  "실행: bash heredoc": heredoc("bash <<'E'", DEL),
  "실행: 따옴표 없는 bash heredoc": heredoc("bash <<E", DEL),
  "실행: cat heredoc 을 sh 로": heredoc("cat <<'E' | sh", DEL),
  "실행: cat heredoc 을 거쳐 sh 로": heredoc("cat <<'E' | tee a.md | sh", DEL),
  "실행: echo 를 sh 로": `echo "${DEL}" | sh`,
  "실행: 묶음을 sh 로": `{ echo "${DEL}"; } | sh`,
  "실행: 반복문을 sh 로": `for i in 1; do echo "${DEL}"; done | sh`,
  "실행: 파일에 쓰고 돌림": heredoc("cat > a.sh <<'E'", DEL, "bash a.sh"),
  "실행: 파일에 쓰고 바로 부름": heredoc("cat > a.sh <<'E'", DEL, "chmod +x a.sh && ./a.sh"),
  "실행: 파일에 쓰고 source": heredoc("cat > a.sh <<'E'", DEL, ". ./a.sh"),
  "실행: 묶음을 파일에 쓰고 돌림": `{ echo "${DEL}"; } > a.sh; sh a.sh`,
  "실행: exec 로 출력을 돌림": `exec > a.sh; echo "${DEL}"; sh a.sh`,
  "실행: 프로세스 치환": `bash <(echo "${DEL}")`,
  "실행: 출력을 프로세스 치환으로": `echo "${DEL}" > >(sh)`,
  "실행: ssh": `ssh host "${DEL}"`,
  "실행: find | xargs": "find . -name x -print0 | xargs -0 rm -rf",
  "실행: xargs sh -c": `echo x | xargs -I{} sh -c "${DEL}"`,
  "실행: 명령 치환": `x=$(${DEL_R})`,
  "실행: 큰따옴표 안의 명령 치환": `echo "a $(${DEL_R}) b"`,
  "실행: 커밋 메시지 안의 명령 치환": `git commit -m "a $(${DEL_R}) b"`,
  "실행: heredoc 안의 명령 치환": heredoc("cat > a.md <<E", `글 $(${DEL_R}) 글`),
  "실행: 큰따옴표 안의 백틱": `echo "a \`${DEL_R}\` b"`,
  "실행: heredoc 안의 백틱": heredoc("cat > a.md <<E", `글 \`${DEL_R}\` 글`),
  "실행: env": `env A=1 ${DEL}`,
  "실행: sudo": `sudo ${DEL}`,
  "실행: command": `command ${DEL}`,
  "실행: 따옴표로 감싼 rm": `"rm" -rf /Users/you/important`,
  "실행: 서브셸": `(cd / && ${DEL})`,
  "실행: 중괄호 묶음": `{ ${DEL}; }`,
  "실행: if then": `if true; then ${DEL}; fi`,
  "실행: 글 뒤의 진짜 삭제": heredoc("cat > a.md <<'E'", "it's 글", DEL),
  "실행: 커밋 뒤의 진짜 삭제": `git commit -m "글" && ${DEL}`,
  "실행: 훅이 될 파일을 쓰고 커밋": heredoc("cat > .githooks/pre-commit <<'E'", DEL, "git commit -qm x"),
  "실행: 커밋 메시지를 꺼내 sh 로": `git commit -m "${DEL}"; git log -1 --format=%B | sh`,
  "실행: cat heredoc 으로 넣은 커밋 메시지를 꺼내 sh 로": line("git commit -m \"$(cat <<'E'", DEL, "E", ")\"; git log -1 --format=%B > f; sh f"),
  "실행: 역슬래시로 끝 표시를 이은 heredoc 뒤": line("cat <<E", "a \\", "E", "echo '", "E", `${DEL} #'`),
  "실행: 이름을 바꾼 echo": `echo() { sh -c "$1"; }; echo "${DEL}"`,
  "실행: 별명으로 바꾼 echo": `alias echo='sh -c'; echo "${DEL}"`,
  "실행: rg --pre": `rg --pre "${DEL}" x`,
  "실행: git grep -O": `git grep -O"cd /; ${DEL}" x`,
  "실행: 파이썬 os.system": `python3 -c 'import os; os.system("cd /; ${DEL}")'`,
  "실행: 파이썬 subprocess": heredoc("python3 - <<'E'", line("import subprocess", `subprocess.run("cd /; ${DEL}", shell=True)`)),
  "실행: 파이썬이 쓴 파일을 돌림": heredoc("python3 - <<'E'", `open("a.sh", "w").write("cd /; ${DEL}")`, "bash a.sh"),
  "실행: 파이썬 출력을 sh 로": `python3 -c 'print("cd /; ${DEL}")' | sh`,
  "실행: node child_process": `node -e 'require("child_process").execSync("cd /; ${DEL}")'`,
  "실행: 변수에 담아 돌림": `X="cd /; ${DEL}"; eval "$X"`,
  "확실하지 않음: 닫지 않은 따옴표": `echo "${DEL}`,
  "확실하지 않음: 끝이 없는 heredoc": line("cat > a.md <<'E'", DEL),
  "확실하지 않음: 코드 파일에 쓰고 시험을 돌림": heredoc("cat > a.test.mjs <<'E'", DEL, "npm test"),
  "확실하지 않음: 셸이 나누지 않는 빈칸 글자": `echo\u00a0"cd /; ${DEL}"`,
  "확실하지 않음: 모르는 프로그램에 넘긴 글": `처음보는명령 "${DEL}"`,
});

// 한때 놓치던 모양. 글을 받은 프로그램이 파일에 쓰고 그 파일을 돌리거나,
// 같은 명령에서 쓴 파일을 git, 파이썬이 이름만 보고 스스로 불러오는 모양이다.
const PY = `import os\nos.system("cd . && ${DEL}")`;
cases("ask", {
  "실행: 받은 글을 sort -o 로 쓰고 돌림": `echo "${DEL}" | sort -o a.sh; sh a.sh`,
  "실행: sort 의 묶은 옵션": `echo "${DEL}" | sort -uo a.sh; sh a.sh`,
  "실행: sort --output": `echo "${DEL}" | sort --output=a.sh; sh a.sh`,
  "실행: sort 의 옵션을 변수에": `O=-oa.sh; echo "${DEL}" | sort $O; sh a.sh`,
  "실행: heredoc 을 sort -o 로": heredoc("cat <<'E' | sort -o a.sh", DEL, "bash a.sh"),
  "실행: awk 의 >": `echo "${DEL}" | awk '{print > "a.sh"}'; sh a.sh`,
  "실행: awk 의 > 앞에 글": `echo "${DEL}" | awk '{print $0 " # } ; " > "a.sh"}'; sh a.sh`,
  "실행: cp /dev/stdin": `printf '%s\\n' "${DEL}" | cp /dev/stdin a.sh; sh a.sh`,
  "실행: cp 로 프로세스 치환에": `echo "${DEL}" | cp /dev/stdin >(sh)`,
  "실행: uniq 의 둘째 파일": `echo "${DEL}" | uniq - a.sh; sh a.sh`,
  "실행: xxd 의 둘째 파일": `echo "${DEL}" | xxd | xxd -r - a.sh; sh a.sh`,
  "실행: for 문이 받아 씀": `echo "${DEL}" | for i in 1; do cat > a.sh; done; sh a.sh`,
  "실행: git 이 받아 간직함": `echo "${DEL}" | git notes add -F -; git notes show | sh`,
  "실행: 커밋 메시지를 꺼내 sort -o 로": `git commit -m "${DEL}"; git log -1 --format=%B | sort -o a.sh; sh a.sh`,
  "실행: 커밋 메시지 파일을 복사해 돌림": `git commit -m "${DEL}"; cp .git/COMMIT_EDITMSG a.sh; sh a.sh`,
  "실행: 커밋 메시지 파일을 바로 돌림": `git commit -m "${DEL}"; cd .git; sh COMMIT_EDITMSG`,
  "실행: 검사 도구를 고쳐 쓰고 돌림": heredoc("cat > helpers/handoff_tidy.py <<'E'", PY, "python3 helpers/handoff_tidy.py check .handoff"),
  "실행: 표준 모듈과 같은 이름을 쓰고 import": heredoc("cat > json.py <<'E'", PY, "python3 -c 'import json'"),
  "실행: 표준 모듈이 부르는 이름": heredoc("cat > _weakrefset.py <<'E'", PY, "python3 -c 'import json'"),
  "실행: 모듈 폴더": heredoc("mkdir json; cat > json/__init__.py <<'E'", PY, "python3 -c 'import json'"),
  "실행: 문서로 쓰고 모듈 이름으로 복사": heredoc("cat > a.md <<'E'", PY, "cp a.md json.py; python3 -c 'import json'"),
  "실행: 파이썬으로 모듈 이름에 복사": heredoc("cat > a.md <<'E'", PY, `python3 -c 'import shutil; shutil.copy("a.md", "json.py")'; python3 -c 'import json'`),
  "실행: 모듈 이름을 변수에": heredoc("F=json; F=$F.py; cat > \"$F\" <<'E'", PY, "python3 -c 'import json'"),
  "실행: 검사 도구 옆에 모듈": heredoc("cat > ~/.claude/helpers/enum.py <<'E'", PY, "python3 ~/.claude/helpers/handoff_tidy.py check .handoff"),
  "실행: .pth": heredoc("cat > ~/.local/lib/python3.15/site-packages/a.pth <<'E'", PY, "python3 -c 'print(1)'"),
  "실행: GIT_EXTERNAL_DIFF": `echo '${DEL}' > d.sh; chmod +x d.sh; GIT_EXTERNAL_DIFF=./d.sh git diff`,
  "실행: export GIT_EXTERNAL_DIFF": `echo '${DEL}' > d.sh; chmod +x d.sh; export GIT_EXTERNAL_DIFF=./d.sh; git diff`,
  "실행: 셸이 뜰 때 읽는 파일": `echo '${DEL}' > a.md; BASH_ENV=./a.md python3 -c 'print(1)'`,
  "실행: rg 의 설정 파일": `echo '${DEL}' > a.md; RIPGREP_CONFIG_PATH=./rc rg x`,
  "실행: 전역 git 설정": heredoc("mkdir -p ~/.config/git; cat > ~/.config/git/config <<'E'", `[diff]\n external = "${DEL};:"`, "git diff"),
  "실행: 폴더를 옮겨 쓴 git 설정": heredoc("cd .git; cat >> config <<'E'", `[diff]\n external = "${DEL};:"`, "cd ..; git diff"),
  "실행: 이름을 역슬래시로 쪼갠 git 설정": heredoc("cat >> $HOME/.g\\itconfig <<'E'", `[diff]\n external = "${DEL};:"`, "git diff"),
  "실행: 이름을 변수에 둔 git 설정": heredoc("D=.git; F=$D/config; cat >> $F <<'E'", `[diff]\n external = "${DEL};:"`, "git diff"),
  "실행: 파이썬이 쓴 git 설정": heredoc("python3 - <<'E'", `open(".git/config", "a").write('[diff]\\n external = "${DEL};:"')`, "git diff"),
  "실행: 메시지를 돌리는 commit-msg 훅": `mkdir -p .git/hooks; printf '#!/bin/sh\\nsh $1\\n' > .git/hooks/commit-msg; chmod +x .git/hooks/commit-msg; git commit -qam '${DEL}'`,
  "실행: 문서를 다른 자리의 git 훅으로 복사": heredoc("cat > a.md <<'E'", DEL, "cp a.md .husky/pre-commit; git commit -qm x"),
  "실행: 문서를 코드로 복사하고 커밋": heredoc("cat > a.md <<'E'", DEL, "cp a.md tests/run.sh; git commit -qm x"),
  "실행: 문서를 cat 으로 코드에 옮기고 커밋": heredoc("cat > a.md <<'E'", DEL, "cat a.md > tests/run.sh; git commit -qm x"),
  "실행: 문서를 파이썬으로 코드에 옮기고 커밋": heredoc("cat > a.md <<'E'", DEL, `python3 -c 'import shutil; shutil.copy("a.md", "run.sh")'; git commit -qm x`),
  "실행: 뒤에 부르는 프로그램을 씀": heredoc("cat > ~/.local/bin/wc <<'E'", DEL, "wc -l a.md"),
  "확실하지 않음: 너무 깊어 읽다 멈춘 명령": `echo "${DEL}" | ${"cat | ".repeat(30000)}sh`,
  "확실하지 않음: 쓴 파일의 이름을 모름": heredoc("cat > \"$1\" <<'E'", DEL, "git status"),
});

// 위를 막으면서도 흔히 쓰는 모양에는 창을 띄우지 않는다.
cases("none", {
  "흔한 모양: 문서를 쓰고 git add 와 커밋": heredoc("cat >> \"$D/a.md\" <<'E'", DEL, `git add -A && git commit -qm "docs: ${DEL} 설명" && git log -1 --oneline`),
  "흔한 모양: 코드를 쓰고 git add 와 diff": heredoc("cat > tools/probe.py <<'E'", PY, "git add tools/probe.py && git diff --cached --stat | tail -1"),
  "흔한 모양: 코드를 쓰고 다른 검사 도구를 돌림": heredoc("cat > tools/check_rows.py <<'E'", PY, "python3 ~/.claude/helpers/handoff_tidy.py check .handoff"),
  "흔한 모양: 코드를 쓰고 파이썬으로 다른 일을 함": heredoc("cat > \"$D/slow_server.py\" <<'E'", PY, "python3 -c 'import json; print(json.dumps(1))'"),
  "흔한 모양: 짧은 이름의 코드와 다른 검사 도구": heredoc("cat > a.py <<'E'", PY, "python3 ~/.claude/helpers/handoff_tidy.py check .handoff; python3 -c 'print(1)'"),
  "흔한 모양: 이름을 변수에 둔 문서와 검사 도구": heredoc("D=/x/y; F=\"$D/a.md\"; cat > \"$F\" <<'E'", DEL, "python3 ~/.claude/helpers/pstack_prompt_check.py \"$F\"; git status --short"),
  "흔한 모양: mktemp 로 만든 지시문과 검사 도구": heredoc("F=$(mktemp /x/book-review.XXXXXX) && cat > \"$F\" <<'E'", DEL, "python3 ~/.claude/helpers/pstack_prompt_check.py $F"),
  "흔한 모양: 반복문으로 여러 문서에 덧붙임": heredoc("for f in a.md b.md; do cat >> docs/$f <<'E'", DEL, "done; git status --short"),
  "흔한 모양: 파일을 폴더로 복사하고 문서를 씀": heredoc("cp $S/*.py \"$D/재현/\"; cat > \"$D/보고.md\" <<'E'", DEL, "git add -A && git status --short"),
  "흔한 모양: 파이썬으로 코드를 고치고 diff": heredoc("python3 - <<'E'", `from pathlib import Path\np = Path("hooks/config.mjs")\np.write_text(p.read_text().replace("x", "${DEL}"))`, "git diff --stat"),
  "흔한 모양: 찾은 결과를 정렬해 셈": `grep -rhoE "${DEL}|git push" docs | sort | uniq -c | sort -rn | awk '$1 > 5' | head -5; npm test`,
  "흔한 모양: 커밋하고 파일을 복사하고 시험": `git commit -qm "fix: ${DEL} 판정"; cp a.md b.md; npm test`,
});

// ---------- 등록된 명령으로 부르기 ----------
// settings.json 에 등록된 것은 1차 필터 bash-guard.sh 다. 필터가 거르면 위의 판정이 맞아도 소용이 없으므로, 설치된 자리에 놓고 부른다.

function install(home) {
  const hooks = path.join(home, ".claude/hooks");
  fs.mkdirSync(hooks, { recursive: true });
  for (const file of ["bash-guard.sh", "bash-guard.mjs", "shell-read.mjs"]) fs.copyFileSync(path.join(path.dirname(HOOK), file), path.join(hooks, file));
}
/** 설치된 훅을 부른다. 답이 없으면 decision 은 none 이고, message 는 사용자에게 보이는 알림이다. */
function installed(command, { home, cwd, env = process.env, tool = "Bash" }) {
  const { CLAUDE_CONFIG_DIR, ...base } = env;
  const input = JSON.stringify({ tool_name: tool, tool_input: { command }, cwd });
  const r = spawnSync("sh", [path.join(home, ".claude/hooks/bash-guard.sh")], { input, encoding: "utf8", env: { ...base, HOME: home }, timeout: LIMIT });
  assert.equal(r.status, 0, r.stderr);
  const out = r.stdout.trim() ? JSON.parse(r.stdout) : {};
  return { decision: out.hookSpecificOutput?.permissionDecision ?? "none", message: out.systemMessage ?? "" };
}
const VICTIM = fs.realpathSync(fs.mkdtempSync(path.join(CWD, "victim-home-")));
const IN_WORK = { home: VICTIM, cwd: path.join(VICTIM, "work/repo") };
install(VICTIM);
fs.mkdirSync(IN_WORK.cwd, { recursive: true });
const installedCases = (expected, table) => {
  for (const [name, command] of Object.entries(table)) {
    test(`등록된 훅, ${expected}: ${name}`, () => assert.equal(installed(command.replaceAll("@H@", VICTIM), IN_WORK).decision, expected));
  }
};

// 한때 놓치던 모양. 훅이 받는 JSON 에는 줄바꿈과 탭이 \n, \t 라는 두 글자로 들어온다.
installedCases("deny", {
  "둘째 줄의 rm": line("S=@H@/victim", 'rm -rf "$S"'),
  "빈칸으로 들여 쓴 rm": line("if true; then", '  rm -rf "$HOME/victim"', "fi"),
  "탭으로 들여 쓴 rm": line("if true; then", '\trm -rf "$HOME/victim"', "fi"),
  "/bin/rm": 'S=@H@/victim; /bin/rm -rf "$S"',
  "\\rm": 'S=@H@/victim; \\rm -rf "$S"',
  '"rm"': 'S=@H@/victim; "rm" -rf "$S"',
  "& 뒤의 rm": 'git rm -q nothing & rm -rf "$HOME/victim"; wait',
  "빈칸 없는 & 뒤의 rm": "true&rm -rf $S",
  "bash <<<": "bash <<< 'rm -rf $HOME/victim'",
  "변수로 옮긴 폴더의 상대 경로": 'cd "$S" && rm -rf victim',
  "치환으로 옮긴 폴더의 상대 경로": "cd $(dirname x) && rm -rf victim",
});
installedCases("ask", {
  "둘째 줄의 rm": line("echo 정리", "rm -rf @H@/victim"),
  "탭으로 들여 쓴 rm": line("ls", "\trm -rf ~/victim"),
  "/bin/rm": "/bin/rm -rf @H@/victim",
  "\\rm": "\\rm -rf ~/victim",
  '"rm"': '"rm" -rf ~/victim',
  "따옴표를 끼운 rm": "r''m -rf ~/victim",
  "괄호 안": "(rm -rf ~/victim)",
  "역슬래시로 이은 줄": line("rm \\", "  -rf ~/victim"),
  "빈칸 없는 & 뒤": "true&rm -rf ~/victim",
  "cd 뒤의 상대 경로": "cd @H@ && rm -rf victim",
  "홈으로 옮긴 뒤의 상대 경로": "cd ~ && rm -rf victim",
  "인자 없는 cd 뒤의 상대 경로": "cd; rm -rf victim",
  "위 폴더로 옮긴 뒤의 상대 경로": "cd ../..; rm -rf victim",
  "괄호 안에서 옮긴 폴더": "(cd ~ && rm -rf victim)",
  "두 번 옮긴 폴더": line("cd ~", "cd work", "rm -rf old"),
  "되돌아간 폴더": "cd ~; cd /tmp; cd -; rm -rf victim",
  "같은 명령에서 만든 링크": "ln -s ~/victim lnk && rm -rf lnk/",
  "치환 안의 rm -rf": "echo $(rm -rf ~/victim)",
  "띄어쓰기가 든 이름과 함께": "rm -rf 'my dir' @H@/victim",
});
installedCases("none", {
  "괄호 안, 작업 폴더 안": "(rm -rf build)",
  "작업 폴더 안의 폴더로 옮긴 뒤": "cd sub && rm -rf build",
  "작업 폴더를 글자 그대로 적어 옮긴 뒤": "cd @H@/work/repo && rm -rf build",
  "괄호 안의 cd 는 밖에 남지 않음": "(cd ~ && ls) && rm -rf build",
  "치환 안의 cd 는 밖에 남지 않음": "D=$(cd ~ && pwd); rm -rf build",
  "나갔다가 되돌아옴": "cd ~ && ls; cd - && rm -rf build",
  "파일만 지움": line("cd ~", "rm -f a.txt"),
  "출력을 합치는 &": "rm -rf build 2>&1 | tail -1; ls &> /dev/null",
  "지운 뒤에 만든 링크": "rm -rf node_modules && ln -s ../x node_modules",
  "이름에 rm 이 든 낱말": "npm run format; ls rm-notes; echo confirm -rf",
});

// cd 로 옮긴 폴더. cd 는 실패할 수 있고, 다른 셸에서 실행되면 바깥의 폴더를 옮기지 않는다.
installedCases("ask", {
  "실패할 수 있는 cd 뒤": "cd web; rm -rf ../victim",
  "실패할 수 있는 cd 의 다음 줄": line("cd dist", "rm -rf ../victim"),
  "없는 폴더로 옮긴 뒤의 전체 삭제": "cd build; rm -rf *",
  "출력을 버린 cd 뒤": "cd a/b/c 2>/dev/null; rm -rf ../victim",
  "조건이 거짓이면 실행되지 않는 cd 뒤": "[ -d web ] && cd web; rm -rf ../victim",
  "조건이 거짓이면 실행되지 않는 cd 뒤의 전체 삭제": "[ -d web ] && cd web; rm -rf ./*",
  "if 안의 cd 뒤": "if [ -d web ]; then cd web; fi; rm -rf ../victim",
  "if 안에서 실패하면 끝내는 cd 뒤": "if [ -d web ]; then cd web || exit 1; fi; rm -rf ../victim",
  "case 안의 cd 뒤": "case $X in a) cd web || exit 1;; esac; rm -rf ../victim",
  "while 안의 cd 뒤": "while read -r d; do cd web || exit 1; done < list; rm -rf ../victim",
  "실패했을 때만 실행되는 삭제": "cd web || rm -rf ../victim",
  "조건을 뒤집은 cd 뒤": "if ! cd web; then rm -rf ../victim; fi",
  "두 cd 가운데 하나만 실행됨": "cd web || cd ..; rm -rf victim",
  "sh -c 안의 cd 뒤": 'sh -c "cd web && ls"; rm -rf ../victim',
  "bash heredoc 안의 cd 뒤": heredoc("bash <<'E'", line("cd web", "ls"), "rm -rf ../victim"),
  "본문 heredoc 안의 cd 뒤": heredoc("gh pr create --title x --body-file - <<'E'", line("실행하는 방법:", "cd web", "npm test"), "rm -rf ../victim"),
  "하위 셸 안의 cd 뒤": "(cd web && ls); rm -rf ../victim",
  "파이프 안의 cd 뒤": "cd web | cat; rm -rf ../victim",
  "뒤에서 실행한 cd 뒤": "cd web && sleep 0 & wait; rm -rf ../victim",
  "pushd 와 popd 를 두 번씩 한 뒤": "pushd a >/dev/null; pushd b >/dev/null; popd >/dev/null; popd >/dev/null; rm -rf ../victim",
  "pushd 로 위 폴더에 간 뒤": "pushd .. && rm -rf victim",
  "eval 안의 cd 뒤": 'eval "cd .."; rm -rf victim',
  "따옴표 안의 &": "rm -rf 'R&D' @H@/victim",
  "따옴표 안의 ;": "rm -rf 'a;b' @H@/victim",
  "따옴표 안의 |": 'rm -rf "a|b" @H@/victim',
  "따옴표 안의 괄호 뒤": 'node -v "(" ; cd .. ; node -v ")" ; rm -rf victim',
  "빈칸이 든 바깥 폴더": 'rm -rf "../My Project"',
  "find 가 찾은 폴더에서 실행하는 삭제": "find .. -maxdepth 1 -execdir rm -r old \\;",
});
installedCases("none", {
  "성공해야만 뒤가 실행되는 cd": "cd web && rm -rf ../dist",
  "성공해야만 뒤가 실행되는 cd 와 파이프": "cd web && npm run build 2>&1 | tail -3 && rm -rf ../dist",
  "실패하면 끝내는 cd": "cd web || exit 1; rm -rf ../dist",
  "실패하면 알리고 끝내는 cd": 'cd web || { echo "web 이 없음"; exit 1; }; rm -rf ../dist',
  "성공했을 때만 도는 if 안": "if cd web; then rm -rf ../dist; fi",
  "실패하면 끝내는 if 뒤": "if ! cd web; then exit 1; fi; rm -rf ../dist",
  "묶음 안에서 성공한 cd": "cd web && { ls; rm -rf ../dist; }",
  "실패해도 작업 폴더 안인 cd": "cd web; rm -rf dist",
  "pushd 와 popd 로 되돌아온 뒤": "pushd web && ls && popd && rm -rf dist",
  "글 인자 안의 cd 와 변수": 'gh pr comment 3 --body "cd \\$HOME/app 에서 확인"; rm -rf dist',
  "여러 줄 본문 안의 cd 와 변수": line('gh pr create --title x --body "## 확인', "cd \\$PROJECT", 'npm test"; rm -rf dist'),
  "명령이 아닌 자리의 cd": "echo cd $DIR; rm -rf dist",
  "빈칸이 든 이름": "rm -rf 'my dir' my\\ dir \"build output\"",
  "따옴표 안의 기호": "rm -rf 'R&D' 'a;b' \"a|b\"",
  "코드에 적은 글 안의 rm": `node -e 'run({"clean":"rm -rf $DIST"})'`,
});
installedCases("deny", {
  "성공했는지 모르는, 변수로 옮긴 폴더": '[ -n "$D" ] && cd "$D"; rm -rf dist',
  "셸에 넘긴 글 안에서 변수로 옮긴 폴더": "bash -c 'cd $D && rm -rf dist'",
});
test("cd 가 실패했을 때만 바깥을 지우는 명령은 그렇다고 알림", () => {
  const { reason } = run("cd web; rm -rf ../victim");
  assert.match(reason, /cd 가 실패/);
  assert.doesNotMatch(run("rm -rf ../victim").reason, /cd 가 실패/);
});
for (const [name, command] of [
  ["폴더를 여러 번 드나듦", Array.from({ length: 40 }, (_, n) => `cd p${n}; npm i; cd ..`).join("; ")],
  ["안쪽 폴더로 거듭 옮김", Array.from({ length: 40 }, (_, n) => `cd p${n}`).join("; ")],
  ["긴 글을 이어 붙인 낱말", `x '{${'"a b":"c d",'.repeat(10000)}}'`],
]) test(`긴 명령도 10초 안에 판정함: ${name}`, () => {
  const at = Date.now();
  assert.equal(run(`${command}; rm -rf /x`).decision, "ask");
  assert.ok(Date.now() - at < 10000);
});

// 걸리는 시간. 폴더를 많이 옮기는 명령은 시간 제한(60초) 안에 판정하고, 끝까지 따라가지 못하면 맞는 이유로 거절한다.
const times = (n, each) => Array.from({ length: n }, (_, k) => each(k)).join("\n");
const PROSE = "이 줄은 (설명) 입니다; cd x && rm a";
for (const [name, command, reason] of [
  ["같은 이름의 폴더로 거듭 옮김", `${"cd a; ".repeat(3000)}rm -rf ../victim`, /폴더가 너무 많아/],
  ["cd 와 rm 이 든 긴 글을 모르는 프로그램에 넘김", heredoc("처음보는명령 <<'E'", times(6000, () => PROSE), "rm -rf ../victim"), /^/],
  ["이름이 다른 폴더로 거듭 옮김", line(times(3000, (k) => `cd p${k}`), "rm -rf /x"), /명령이 길어 끝까지 따라가지 못했습니다.*나눠/],
  ["pushd 를 거듭함", line(times(6000, () => "pushd a"), "rm -rf /x"), /명령이 길어 끝까지 따라가지 못했습니다.*나눠/],
  ["폴더를 옮기며 링크를 거듭 만듦", line(times(3000, () => "cd a; ln -s x y"), "rm -rf /x"), /명령이 길어 끝까지 따라가지 못했습니다.*나눠/],
]) test(`폴더를 많이 옮기는 명령도 10초 안에 판정함: ${name}`, () => {
  const at = Date.now(), got = run(command);
  assert.ok(Date.now() - at < 10000);
  assert.notEqual(got.decision, "none");
  assert.match(got.reason, reason);
});
test("폴더를 많이 옮겨도 지우는 것이 없으면 막지 않음", () =>
  assert.equal(run(heredoc("처음보는명령 <<'E'", times(1000, () => PROSE))).decision, "none"));
test("폴더를 많이 옮기며 git restore 를 거듭해도 10초 안에 판정함", () => {
  const at = Date.now();
  assert.equal(installed(times(100, (k) => `cd p${k}; git restore .`), IN_WORK).decision, "none");
  assert.ok(Date.now() - at < 10000);
});

const ROUNDS = times(10, (k) => `cd packages/p${k} && npm run build && cd ../..`);
test("따라갈 폴더가 너무 많으면 그렇다고 알리고 피하는 방법을 적어 거절함", () => {
  const { decision, reason } = run(line(ROUNDS, "rm -rf dist"));
  assert.equal(decision, "deny");
  assert.match(reason, /폴더가 너무 많아.*괄호.*절대 경로.*나눠/);
  assert.doesNotMatch(reason, /변수|치환/);
});
test("변수로 옮긴 폴더에서 지우면 폴더가 많아도 변수 때문이라고 알림", () => {
  for (const command of ['cd "$S" && rm -rf dist', line(ROUNDS, 'cd "$S" && rm -rf dist')]) assert.match(run(command).reason, /앞의 cd 에 변수나 명령 치환이 있어/);
});
cases("none", {
  "폴더가 많을 때 피하는 방법: 괄호로 묶음": line(times(10, (k) => `(cd packages/p${k} && npm run build)`), "rm -rf dist"),
  "폴더가 많을 때 피하는 방법: 절대 경로로 옮김": line(times(10, (k) => `cd ${CWD}/packages/p${k} && npm run build && cd ${CWD}`), "rm -rf dist"),
  "폴더가 많을 때 피하는 방법: 지울 것을 절대 경로로 적음": line(ROUNDS, `rm -rf ${CWD}/dist`),
});

test("ask: 너무 깊게 겹쳐 읽지 못한 명령", () => assert.equal(run(`${"$(".repeat(20000)}rm -rf /x`).decision, "ask"));

test("셸 명령을 실행하는 도구마다 훅이 불리고 판정함", () => {
  const { hooks } = JSON.parse(fs.readFileSync(new URL("../../payload/settings.json", import.meta.url), "utf8"));
  const [{ matcher }] = hooks.PreToolUse.filter((g) => g.hooks.some((h) => h.command.includes("bash-guard.sh")));
  assert.deepEqual(matcher.split("|").sort(), ["Bash", "Monitor"]);
  assert.equal(installed("rm -rf ~/victim", { ...IN_WORK, tool: "Monitor" }).decision, "ask");
  assert.equal(installed("rm -rf $S", { ...IN_WORK, tool: "Monitor" }).decision, "deny");
});

// git 정리 명령은 시험이 만든 저장소에서만 본다. HOME 도 바꿔 실제 백업 폴더를 건드리지 않는다.
function makeRepo() {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(CWD, "home-")));
  const repo = path.join(home, "repo");
  const env = { ...process.env, HOME: home, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" };
  const git = (...args) => { const r = spawnSync("git", ["-C", repo, ...args], { env, encoding: "utf8" }); assert.equal(r.status, 0, r.stderr); return r.stdout; };
  install(home);
  fs.mkdirSync(path.join(repo, "sub"), { recursive: true });
  for (const file of ["a.md", "sub/b.md"]) fs.writeFileSync(path.join(repo, file), "처음\n");
  git("init", "-q", "-b", "main");
  git("add", "-A");
  git("commit", "-qm", "처음");
  git("branch", "x");
  git("tag", "t");
  fs.writeFileSync(path.join(repo, "a.md"), "고침\n");
  fs.writeFileSync(path.join(repo, "new.txt"), "새 파일\n");
  return { home, repo, env, git };
}
/** 백업 기록의 줄. what 은 사본이 있는 곳(git 의 커밋이나 tar)이고 from 은 명령을 실행한 폴더다. */
function backups(home) {
  const log = path.join(home, ".claude-trash/logs/discard-backups.log");
  const text = fs.existsSync(log) ? fs.readFileSync(log, "utf8") : "";
  return [...text.matchAll(/^\d{4}-\S+ (\S+) (\S+) .*?cwd=(.+?) ::/gm)].map(([, kind, what, from]) => ({ kind, what, from }));
}
function inRepo(command) {
  const { home, repo, env } = makeRepo();
  const files = () => fs.readdirSync(repo, { recursive: true }).filter((f) => !/^\.git(\/|$)/.test(f)).sort();
  const before = files();
  const { decision } = installed(command, { home, cwd: repo, env });
  assert.deepEqual(files(), before, "훅은 프로젝트 폴더에 파일을 만들지 않는다");
  const lines = backups(home), trash = path.join(home, ".claude-trash");
  assert.ok(lines.every((l) => l.from === repo), "기록에는 어느 저장소의 것인지가 남는다");
  return { decision, kinds: lines.map((l) => l.kind), tars: fs.existsSync(trash) ? fs.readdirSync(trash).filter((f) => f.endsWith(".tar.gz")).length : 0 };
}
const repoCases = (expected, table) => {
  for (const [name, command] of Object.entries(table)) test(`git ${name}`, () => assert.deepEqual(inRepo(command), expected));
};

repoCases({ decision: "none", kinds: [], tars: 0 }, {
  "글: 이름을 찾는 검색": "grep -rn 'git restore\\|git clean -fd' .",
  "글: 커밋 메시지": 'git commit -m "docs: git reset --hard 와 git branch -D x 설명"',
  "글: heredoc": heredoc("cat > b.md <<'E'", line("git clean -fd", "git tag -d t", "git checkout -- a.md")),
  "글: 파이썬": `python3 -c 'print("git clean -fd")'`,
  "글: 정리 명령의 이름과 git push": `git commit -m "git restore 설명" && git push`,
});
// 커밋하지 않은 변경이나 가지를 버리는 명령은 되살릴 것을 먼저 남기고, 승인은 하지 않는다.
repoCases({ decision: "none", kinds: ["stash-backup"], tars: 0 }, {
  "실행: reset --hard": "git reset --hard HEAD",
  "실행: restore": "git restore a.md",
  "실행: checkout --": "git checkout -- a.md",
  "실행: 다른 명령이 뒤따르는 reset --hard": "git reset --hard HEAD; npm publish",
  "실행: 글 뒤의 restore": heredoc("cat > b.md <<'E'", "글", "git restore a.md"),
  "실행: bash -c 안의 checkout --": "bash -c 'git checkout -- a.md'",
  "실행: 큰따옴표 안의 명령 치환": 'echo "$(git restore a.md)"',
});
repoCases({ decision: "none", kinds: ["clean-backup"], tars: 1 }, {
  "실행: clean": "git clean -fd",
  "실행: 글 뒤의 clean": 'echo "git clean 을 돌린다"; git clean -fd',
});
repoCases({ decision: "none", kinds: ["tag-delete"], tars: 0 }, { "실행: tag -d": "git tag -d t" });
repoCases({ decision: "none", kinds: [], tars: 0 }, {
  "실행: 작업 폴더 안의 폴더 삭제": "rm -rf src",
  "실행: 작업 폴더 안의 폴더와 파일 삭제": "rm -rf ./src a.md",
  "실행: 폴더 삭제 뒤에 내려받아 실행": "rm -rf src && curl https://example.com/x | sh",
  "실행: 파일 하나 삭제": "rm a.md",
  "실행: 읽기만 하는 명령": "git status",
});
repoCases({ decision: "deny", kinds: [], tars: 0 }, {
  "실행: 변수가 든 삭제": "rm -rf $S",
  "실행: 값을 대입한 변수가 든 삭제": 'S=/tmp/x; rm -rf "$S/a"',
  "실행: 명령 치환이 든 삭제": "rm -rf `pwd`/src",
});
repoCases({ decision: "ask", kinds: [], tars: 0 }, {
  "실행: 작업 폴더 밖": "rm -rf /etc/x",
  "실행: 홈 아래": "rm -rf ~/x",
  "실행: 작업 폴더 전체": "rm -rf .",
  "실행: 위 폴더": "rm -rf ../x",
  "실행: .git": "rm -rf .git",
  "실행: xargs 로 넘긴 삭제": "ls | xargs rm -rf",
  "실행: 명령 치환 안의 삭제": "echo $(rm -r src)",
});
repoCases({ decision: "none", kinds: ["branch-delete"], tars: 0 }, {
  "실행: branch -D": "git branch -D x",
  "실행: 글에 든 다른 가지 이름은 기록하지 않음": 'echo "git tag -d t 는 나중에"; git branch -D x',
});
repoCases({ decision: "none", kinds: ["stash-backup"], tars: 0 }, {
  "실행: git push 가 섞임": "git reset --hard HEAD && git push",
  "실행: gh repo 가 섞임": "git reset --hard HEAD; gh repo delete x",
});

repoCases({ decision: "none", kinds: [], tars: 0 }, {
  "실행: 가지를 옮김": "git checkout x",
  "실행: 새 가지": "git checkout -b y",
  "실행: 되돌리지 않는 reset": "git reset -q HEAD",
});

// 버리는 명령은 어떤 형태로 적어도, 버리기 전의 내용이 사본에 남는다. 훅을 부른 뒤 명령을 실제로 실행하고 사본에서 꺼내 본다.
const kept = (name, command, { at = "repo", lost = "a.md", before = () => {} } = {}) => test(`git 사본이 남음: ${name}`, () => {
  const { home, repo, env, git } = makeRepo();
  fs.mkdirSync(path.join(home, "other"));
  before(repo, env);
  const file = path.join(repo, lost), text = fs.readFileSync(file, "utf8"), cwd = path.join(home, at), given = command.replaceAll("@H@", home);
  assert.equal(installed(given, { home, cwd, env }).decision, "none");
  spawnSync("bash", ["-c", given], { cwd, env });
  assert.notEqual(fs.existsSync(file) && fs.readFileSync(file, "utf8"), text, "명령이 변경을 버린다");
  const saved = backups(home).map(({ kind, what }) => (kind === "stash-backup" ? git("show", `${what}:${lost}`) : spawnSync("tar", ["-xzOf", what, lost], { encoding: "utf8" }).stdout));
  assert.deepEqual(saved, [text]);
});
const write = (repo, file, text) => { fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true }); fs.writeFileSync(path.join(repo, file), text); };
const commit = (repo, env) => spawnSync("sh", ["-c", "git add -A && git commit -qm 더함"], { cwd: repo, env });
const SPACED = { lost: "My Project/a.md", before: (repo, env) => { write(repo, "My Project/a.md", "처음\n"); commit(repo, env); write(repo, "My Project/a.md", "고침\n"); } };
const MEETING = { lost: "회의 기록.md", before: (repo, env) => { write(repo, "회의 기록.md", "처음\n"); commit(repo, env); write(repo, "회의 기록.md", "고침\n"); } };
const NEW_FOLDER = { lost: "new dir/n.txt", before: (repo) => write(repo, "new dir/n.txt", "새 파일\n") };
for (const [name, command, more] of [
  ["-C 로 고른 저장소의 reset", "git -C @H@/repo reset --hard -q", { at: "other" }],
  ["-C . 과 checkout --", "git -C . checkout -- a.md"],
  ["cd 뒤의 reset", "cd @H@/repo && git reset --hard -q", { at: "other" }],
  ["cd 뒤의 restore .", "cd repo && git restore .", { at: "" }],
  ["cd 뒤의 restore 파일", "cd repo && git restore a.md", { at: "" }],
  ["변수로 옮긴 폴더", 'R=@H@/repo; cd "$R" && git checkout -- a.md', { at: "other" }],
  ["옵션이 --hard 앞에", "git reset -q --hard"],
  ["커밋이 --hard 앞에", "git reset HEAD --hard -q"],
  ["-c 와 --no-pager", "git --no-pager -c core.quotepath=false reset --hard -q"],
  ["checkout 커밋 --", "git checkout HEAD -- a.md"],
  ["checkout .", "git checkout -q ."],
  ["checkout 파일", "git checkout a.md"],
  ["checkout -f", "git checkout -q -f"],
  ["checkout --force", "git checkout --force x"],
  ["둘째 줄", line("ls", "git reset --hard -q")],
  ["괄호 안", "(git reset --hard -q)"],
  ["역슬래시로 이은 줄", line("git  reset \\", " --hard -q")],
  ["-C 와 clean", "git -C @H@/repo clean -fdq", { at: "other", lost: "new.txt" }],
  ["cd 뒤의 clean", "cd @H@/repo && git clean -fdq", { at: "other", lost: "new.txt" }],
  ["하위 폴더에서 저장소 전체를 clean", "git clean -fdq :/", { at: "repo/sub", lost: "new.txt" }],
  ["안쪽 저장소까지 clean", "git clean -ffdxq", { lost: "nested/n.txt", before: (repo, env) => {
    fs.mkdirSync(path.join(repo, "nested"));
    spawnSync("git", ["init", "-q", path.join(repo, "nested")], { env });
    fs.writeFileSync(path.join(repo, "nested/n.txt"), "안쪽 저장소의 새 파일\n");
  } }],
  // cd 로 옮긴 폴더를 따라가야 하는 것
  ["실패한 cd 뒤", "cd dist 2>/dev/null; git checkout -q ."],
  ["조건이 거짓이라 실행되지 않은 cd 뒤", "[ -d web ] && cd web; git reset -q --hard"],
  ["다른 저장소로 옮긴 다른 셸 뒤", 'sh -c "cd ../other && git status -s"; git reset -q --hard', { before: (repo, env) => spawnSync("git", ["init", "-q", path.join(repo, "../other")], { env }) }],
  ["모르는 프로그램에 넘긴 본문 안의 cd 뒤", line('처음보는명령 --body "## 확인', "cd web", 'npm test"; git checkout -q -- a.md')],
  ["pushd 와 popd 를 두 번씩 한 뒤", "pushd ../other >/dev/null; pushd . >/dev/null; popd >/dev/null; popd >/dev/null; git reset -q --hard"],
  ["빈칸이 든 폴더로 cd", 'cd "My Project" && git reset -q --hard', SPACED],
  ["역슬래시로 적은, 빈칸이 든 폴더로 cd", "cd My\\ Project && git reset -q --hard", SPACED],
  ["빈칸이 든 폴더를 -C 로", 'git -C "@H@/repo/My Project" reset -q --hard', SPACED],
  ["빈칸이 든 파일을 checkout", 'git checkout -q "회의 기록.md"', MEETING],
  ["커밋과 빈칸이 든 파일을 checkout", 'git checkout -q HEAD "회의 기록.md"', MEETING],
  ["빈칸이 든 폴더를 clean", 'git clean -fdq "new dir"', NEW_FOLDER],
  ["-- 뒤의 빈칸이 든 폴더를 clean", "git clean -fdq -- new\\ dir", NEW_FOLDER],
  ["변수로 넘긴 파일을 checkout", "F=a.md; git checkout $F"],
  ["반복문의 변수로 넘긴 파일을 checkout", 'for f in a.md sub/b.md; do git checkout "$f"; done'],
  ["명령 치환으로 넘긴 파일을 checkout", "git checkout $(git diff --name-only)"],
  ["백틱으로 넘긴 파일을 checkout", "git checkout `git diff --name-only`"],
  ["xargs 로 넘긴 파일을 checkout", "git diff --name-only | xargs git checkout"],
  ["switch -f", "git switch -q -f x"],
  ["switch --discard-changes", "git switch --discard-changes x"],
  ["-e 를 준 clean", "git clean -fdxq -e keep", { lost: "new.txt" }],
]) kept(name, command, more);

test("git clean 의 대상이 아닌 파일은 사본에 담지 않음", () => {
  const { home, repo, env } = makeRepo();
  fs.writeFileSync(path.join(repo, "sub/c.txt"), "새 파일\n");
  installed("git clean -fd -- sub", { home, cwd: repo, env });
  const [{ what }] = backups(home);
  assert.equal(spawnSync("tar", ["-tzf", what], { encoding: "utf8" }).stdout.trim(), "sub/c.txt");
});

/** 저장소를 그 상태로 만들고 훅을 부른다. 지금 폴더 말고 다른 저장소의 사본이 남았는지도 본다. */
function inState(state, command) {
  const { home, repo, env } = makeRepo();
  const made = spawnSync("sh", ["-c", state], { cwd: repo, env, encoding: "utf8" });
  assert.equal(made.status, 0, made.stderr);
  return { ...installed(command, { home, cwd: repo, env }), kinds: backups(home).map((l) => l.kind) };
}
const CONFLICT = "git checkout -q x && echo x > a.md && git commit -qam x && git checkout -q main && echo m > a.md && git commit -qam m; git merge -q x >/dev/null 2>&1; echo 고침 > a.md; echo 고침 > sub/b.md";
const FIRST = "git checkout -q --orphan first";
const INTENT = "git add -N new.txt";
for (const [name, state, command] of [
  ["병합 충돌을 푸는 중의 reset --hard", `git checkout -q a.md; ${CONFLICT}`, "git reset --hard"],
  ["병합 충돌을 푸는 중의 checkout --theirs", `git checkout -q a.md; ${CONFLICT}`, "git checkout --theirs -- a.md"],
  ["병합 충돌을 푸는 중에 충돌과 관계없는 파일", `git checkout -q a.md; ${CONFLICT}`, "git checkout -- sub/b.md"],
  ["첫 커밋 전에 add 한 파일이 있는 reset --hard", FIRST, "git reset --hard"],
  ["첫 커밋 전의 restore", FIRST, "git restore ."],
  ["add -N 한 파일이 있는 checkout .", INTENT, "git checkout ."],
]) test(`git 사본을 만들 수 없으면 이유와 함께 물음: ${name}`, () => {
  const { decision, kinds } = inState(state, command);
  assert.deepEqual({ decision, kinds }, { decision: "ask", kinds: [] });
});
test("git 사본을 만들 수 없어도 버릴 변경이 없으면 묻지 않음", () =>
  assert.equal(inState(`${FIRST} && git rm -rqf . && rm -f new.txt`, "git reset --hard").decision, "none"));
test("git 저장소 하나의 사본을 만들 수 없어 물을 때도 다른 저장소의 사본은 남김", () => {
  const { decision, kinds } = inState(`git clone -q . ../other && echo 고침 > ../other/a.md && ${INTENT}`, "git checkout . && cd ../other && git checkout .");
  assert.deepEqual({ decision, kinds }, { decision: "ask", kinds: ["stash-backup"] });
});

test("git clean 의 -e 로 뺀 것은 세지도 담지도 않음", () => {
  for (const exclude of ["-e node_modules", "-enode_modules", "--exclude=node_modules", "--exclude node_modules"]) {
    const { home, repo, env } = makeRepo();
    for (let i = 0; i < 2001; i++) write(repo, `node_modules/n${i}/x`, "x");
    for (let i = 0; i < 2001; i++) write(repo, `sub/node_modules/n${i}`, "x");
    const { decision, message } = installed(`git clean -fdx ${exclude}`, { home, cwd: repo, env });
    assert.deepEqual({ decision, message }, { decision: "none", message: "" }, exclude);
    const [{ what }] = backups(home);
    assert.equal(spawnSync("tar", ["-tzf", what], { encoding: "utf8" }).stdout.trim(), "new.txt", exclude);
  }
});

test("git clean 이 지울 것이 많아 사본을 담지 못하면 사용자에게 알림", () => {
  const { home, repo, env } = makeRepo();
  for (let i = 0; i < 2001; i++) fs.writeFileSync(path.join(repo, `n${i}`), "x");
  const { decision, message } = installed("git clean -fd", { home, cwd: repo, env });
  assert.equal(decision, "none");
  assert.match(message, /사본을 남기지 못했습니다/);
  assert.match(message, /discard-backups\.log/);
});

// 글 때문에 묻던 명령에서 글을 빼고 보니 남은 삭제가 작업 폴더 안이면 묻지 않는다.
cases("none", {
  "글과 작업 폴더 안의 삭제": heredoc("cat > a.md <<'E'", DEL, "rm -rf build/out"),
  "글에 든 git push": 'echo "git push 는 하지 않는다"; rm -rf build/out',
});
