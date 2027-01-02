# 설치와 되돌리기를 더 알아보기

처음 설치하는 분은 [guide.md](guide.md) 를 차례대로 따라 하면 됩니다. 이 문서는 설치기가 하는 일을 더 알아야 하거나 문제가 생겼을 때 찾아보는 설명입니다.

설치하면 규칙, 훅, 설정, 플러그인이 내 PC 의 `~/.claude` 에 들어갑니다. 설치기는 파일을 바꾸기 전에 할 일을 먼저 보여 주고, 덮어쓰는 파일은 사본을 남깁니다. 명령 하나로 되돌릴 수 있습니다.

아래 명령은 어느 폴더에서나 실행할 수 있습니다. 저장소를 받지 않아도 됩니다.

## 1. 준비

| 필요한 것 | 버전 | 쓰는 곳 |
|---|---|---|
| git | 2.54 이상 | 설치기와 플러그인 내려받기, 올릴 때의 검사 |
| Python | 3.11 이상 | 설치기와 검사 도구 |
| Node.js | 22.12 이상 | 설치기, 훅과 상태줄 |
| Claude Code | 2.1.353 이상 | 플러그인 설치 |
| gh | 제한 없음 | PR 열기 |

설치 명령을 실행하려면 Node.js 와 git 이 먼저 있어야 합니다. 이때 git 의 버전은 낮아도 됩니다. 설치하는 방법은 [guide.md](guide.md) 의 1절에 있습니다.

나머지는 미리 갖추지 않아도 됩니다. 없거나 버전이 낮은 것이 있으면 설치기가 내 PC 에 맞는 설치 명령을 보여 주고, 한 번 물은 뒤 대신 설치합니다. macOS 에서는 Homebrew 가 있어야 대신 설치합니다. Node.js 는 버전이 낮아도 알리기만 합니다.

Windows 에서는 WSL 의 Ubuntu 를 열고 그 안에 설치한 Node.js 의 `npx` 로 실행합니다. Claude Code 도 WSL 안에서 설치하고 실행합니다.

## 2. 설치

```bash
npx --allow-git=all github:hiy2259/pstack-development-environment
```

명령의 `--allow-git=all` 은 npm 이 GitHub 주소에서 설치기를 받도록 이 명령 한 번만 허락하는 옵션입니다. npm 12 부터는 git 주소에서 받는 일이 기본으로 막혀 있어서, 이 옵션을 빼면 `npm error code EALLOWGIT` 로 멈춥니다. PC 의 npm 설정은 바뀌지 않습니다. npm 11 의 일부 버전은 `Unknown cli config "--allow-git"` 이라는 경고를 한 줄 내지만 설치는 그대로 됩니다.

npm 이 이 설치기를 내려받아도 되는지 `Ok to proceed? (y)` 로 물으면 엔터를 칩니다. 그다음 설치기가 먼저 할 일을 보여 줍니다. 처음 설치하는 PC 에서는 이렇게 나옵니다. `…` 은 줄인 곳입니다.

```
설치할 자리: /home/you/.claude
설치할 버전: 날짜: … / 내용: …
파일: 바꿀 것 60개, 그대로 0개, 지금 파일 유지 0개, 겹침 0개
  새로 놓음: guides/ 8개
  …
settings.json: 값 statusLine, outputStyle, … / 훅 +14개 / 권한 allow +21, ask +26, deny +121
올릴 때의 검사: git 전역 설정 /home/you/.gitconfig 에 hook.devkit 를 등록
플러그인: claude plugin marketplace add …
플러그인: claude plugin install pstack@cursor-plugins -s user -y
…
플러그인: claude plugin install context7@claude-plugins-official -s user -y
이대로 설치할까요? [Y/n]
```

엔터를 치면 설치합니다. 파일의 이름까지 모두 보려면 `npx --allow-git=all github:hiy2259/pstack-development-environment plan` 을 실행합니다. 설치를 마쳤으면 훅이 동작하는지 확인합니다.

```bash
npx --allow-git=all github:hiy2259/pstack-development-environment verify
```

`verify` 는 훅마다 막아야 하는 입력과 지나가야 하는 입력을 하나씩 넣어 봅니다. 마지막 줄이 `실패 0` 으로 끝나면 잘 설치된 것입니다. 설치한 내용은 새로 여는 Claude Code 세션부터 모두 적용됩니다.

도중에 끊겼으면 같은 명령을 다시 실행합니다. 남은 일만 이어서 합니다.

## 3. 이미 쓰던 파일과 겹칠 때

이름은 같은데 내용이 다른 파일이 있으면 설치기가 파일마다 어느 쪽을 쓸지 묻습니다. 물을 수 없는 곳(스크립트 안 등)에서 실행했으면 아무것도 바꾸지 않고 멈춥니다.

```
겹치는 파일이 있어 아무것도 바꾸지 않았습니다. 파일마다 어느 쪽을 쓸지 골라 함께 적어 다시 실행하세요. …
  rules/git-commit.md: 이름이 같은데 내용이 다른 파일이 이미 있습니다.
    새 파일로 바꾸려면: --replace rules/git-commit.md   …
    지금 파일을 그대로 두려면: --keep rules/git-commit.md
```

이때는 파일마다 하나를 골라 명령 뒤에 적습니다. 여러 개면 이어서 적고, 폴더를 적으면 그 아래 파일 모두에 적용됩니다.

```bash
npx --allow-git=all github:hiy2259/pstack-development-environment --replace rules/git-commit.md --keep skills/handoff
```

- `--replace` 는 새 파일로 바꿉니다. 내 파일의 사본은 `~/.claude/.devkit-setup/backups/` 에 남습니다. 처음 설치할 때 덮어쓴 파일은 되돌리면 원래대로 돌아옵니다.
- `--keep` 은 내 파일을 그대로 둡니다. 다음에 설치할 때도 다시 묻지 않습니다. 훅이나 규칙을 내 것으로 두면 그 부분은 이 환경과 다르게 동작합니다.

`settings.json` 은 겹쳐도 멈추지 않습니다. 이미 정해 둔 값은 그대로 두고 빠진 값만 더합니다. 그대로 둔 값의 이름은 「알림」에 나옵니다. 이미 쓰던 플러그인의 버전이 다르거나 꺼 두었을 때도 바꾸지 않고 알려 줍니다.

내 PC 에만 둘 규칙은 `~/.claude/rules/personal.md` 에 적습니다. 설치기는 이 파일을 넣지 않고, 설치, 새 버전 받기, 지우기에서도 바꾸거나 지우지 않습니다. 설치된 규칙과 같은 주제를 다르게 적으려면 파일의 첫머리에 「설치된 규칙이 같은 주제를 다르게 적었으면 이 파일을 따른다」고 적어 둡니다. 규칙은 모든 세션에 실리므로 한 줄씩만 적습니다. Claude 는 이 파일도 스스로 고치지 않습니다(10절).

## 4. 모델과 effort

설치본은 모델과 effort(답하기 전에 생각하는 정도)를 정하지 않습니다. 이 환경의 규칙은 Opus 와 `xhigh` 로 쓰면서 맞춘 것이라 같은 값을 권합니다. Claude Code 안에서 아래 두 명령을 실행하면 새 세션에도 이어집니다.

```
/model opus
/effort xhigh
```

사용량이 부담되면 effort 를 `high` 나 `medium` 으로 낮춥니다.

서브에이전트(Claude 가 일을 나눠 맡기는 다른 Claude)의 모델은 위 설정과 상관없이 역할마다 정해져 있습니다. 개발과 검증은 Opus, 자료 찾기는 Sonnet 을 씁니다. 그래서 Opus 를 쓸 수 있는 계정이 필요합니다. 프로젝트마다 다른 모델을 쓰려면 그 프로젝트에 `.claude/agent-roles.json` 을 둡니다. 적는 법은 설치한 뒤 `~/.claude/guides/agent-roles.md` 의 「프로젝트 설정」에서 볼 수 있습니다.

## 5. 지우는 명령과 확인 창

Claude 가 지우는 명령을 실행하려 하면 훅이 먼저 봅니다.

| 명령 | 훅이 하는 일 |
|---|---|
| 변수가 든 폴더 삭제(`rm -rf $DIR` 등), 변수로 옮겨 간 폴더에서 하는 삭제(`cd $DIR && rm -rf old` 등) | 막습니다. |
| 작업 폴더 밖이나 작업 폴더 전체를 지우는 삭제. 앞의 `cd` 가 실패하면 그렇게 되는 삭제(`cd web; rm -rf ../old` 등)도 같습니다. | 확인 창을 띄웁니다. |
| 지울 대상을 실행할 때에야 아는 폴더 삭제(`find . -name dist -exec rm -r {} +`, `ls \| xargs rm -r` 등) | 확인 창을 띄웁니다. |
| 작업 폴더 안의 폴더 삭제(`rm -rf build` 등) | 권한 설정에 맡깁니다. 지운 파일의 사본은 남기지 않습니다. |
| `git reset --hard`, `git restore`, `git checkout --`, `git switch -f` | 커밋하지 않은 변경의 사본을 git 에 남긴 뒤 권한 설정에 맡깁니다. `git stash apply <기록에 적힌 번호>` 로 되살립니다. 병합 충돌을 푸는 중이거나 첫 커밋을 하기 전이어서 사본을 만들 수 없으면 확인 창을 띄웁니다. |
| `git clean` | 지울 파일을 `~/.claude-trash/` 에 묶어 둔 뒤 권한 설정에 맡깁니다. `git clean -n` 이 보여 주는 줄이 2,000개를 넘거나 파일의 크기가 모두 256MB 를 넘으면 파일 목록만 남기고, 그 사실을 화면에 알립니다. |
| `git branch -D`, `git tag -d` | 지울 이름과 커밋 번호를 적어 둔 뒤 권한 설정에 맡깁니다. |

이 훅은 실수로 지우는 것을 막는 장치이고, 일부러 돌려 적은 명령까지 막지는 못합니다. `git rm -f`, `git merge --abort` 처럼 표에 없는 명령은 변경을 버려도 사본을 남기지 않고, 명령을 변수에 담아 실행하는 것처럼 드물게 적은 삭제는 알아보지 못합니다.

아주 길거나 `cd` 를 여러 번 거듭한 명령은 훅이 끝까지 따라가지 못해, 작업 폴더 안을 지우는 것이어도 막을 수 있습니다. `cd web && npm test && cd ..` 같은 줄로 서로 다른 폴더 여덟 곳을 오간 뒤의 `rm -rf dist` 가 그렇습니다. 같은 폴더를 거듭 오가는 것은 막지 않습니다. 명령을 나눠서 실행하거나 `(cd web && npm test)` 처럼 `cd` 를 괄호로 묶으면 됩니다. 막을 때 이유에 이 방법이 적혀 있어 Claude 가 스스로 고쳐 다시 실행할 수 있습니다. 지우는 것이 없어도, 서로 다른 폴더를 천 곳 넘게 오가고 글에 `rm` 이나 `git checkout` 같은 말이 든 아주 긴 명령은 3초 한도에 걸려 막을 수 있습니다.

git 명령의 기록은 모두 `~/.claude-trash/logs/discard-backups.log` 에 쌓입니다. 줄마다 명령을 실행한 폴더가 적혀 있어 어느 저장소의 기록인지 알 수 있습니다. 프로젝트 폴더에는 파일을 만들지 않습니다.

훅은 지우는 명령을 대신 승인하지 않습니다. 그래서 내 권한 설정에 따라 확인 창이 자주 뜰 수 있고, 답할 때까지 그 일은 멈춥니다. 자리를 비운 동안에도 이어 가게 하려면, 묻지 않아도 되는 명령을 `~/.claude/settings.json` 의 `permissions.allow` 목록에 더합니다. 예를 들어 `"Bash(git restore:*)"` 를 더하면 `git restore` 는 묻지 않고 실행합니다. `rm` 처럼 무엇이든 지울 수 있는 명령은 더하지 않는 편이 안전합니다.

## 6. 새 버전 받기

```bash
npx --allow-git=all github:hiy2259/pstack-development-environment update
```

새 버전이 나오면 Claude Code 를 열 때 하루에 한 번 알림이 나옵니다. 스스로 업데이트하지는 않으므로, 열려 있는 Claude Code 세션을 모두 닫고 터미널에서 위 명령을 실행합니다. 지금 설치한 버전과 새 버전이 있는지는 `npx --allow-git=all github:hiy2259/pstack-development-environment status` 로 봅니다.

업데이트한 뒤에 문제가 있으면 `npx --allow-git=all github:hiy2259/pstack-development-environment rollback` 으로 바로 앞 버전으로 되돌립니다. 파일, 설정, 플러그인이 업데이트하기 전과 같아집니다. 업데이트한 뒤에 내가 고친 파일은 그대로 두고 알려 줍니다.

- 새 버전이 있는지 확인할 때는 GitHub 에서 공개된 파일 하나를 읽기만 합니다. 내 PC 나 나를 알 수 있는 값은 보내지 않습니다.
- 설치한 뒤에 내가 고친 파일은 덮어쓰지 않습니다. 3절처럼 어느 쪽을 쓸지 고르게 합니다. 이때 새 파일을 고르면 고친 내용은 `~/.claude/.devkit-setup/backups/` 에만 남습니다. `rollback` 하면 제자리로 돌아오지만 7절의 `remove` 로는 돌아오지 않으므로, 필요하면 직접 꺼냅니다.
- 새 버전에서 빠진 훅은 한 버전 동안 아무 일도 하지 않는 파일로 남아 있다가 그다음 업데이트에서 지워집니다. 열려 있던 세션이 없는 파일을 불러 막히지 않게 하기 위해서입니다.
- `pstack` 플러그인은 따로 업데이트하지 마세요. 규칙이 특정 버전에 맞춰져 있습니다. 버전이 달라지면 세션을 열 때 알림이 나오고, 맞는 버전은 위 명령으로 받습니다.
- 권한 목록에서 내가 지운 항목은 다음에 설치하면 다시 들어옵니다.

## 7. 되돌리기

```bash
npx --allow-git=all github:hiy2259/pstack-development-environment remove
```

설치기가 더한 파일, 설정값, 플러그인, git 전역 설정의 등록을 지우고, 처음 설치할 때 덮어쓴 내 파일을 원래대로 되돌립니다. 아래의 것은 지우지 않습니다.

| 남기는 것 | 화면의 「알림」 |
|---|---|
| 설치한 뒤에 내가 고친 파일 | 나옵니다. |
| 고친 훅이나 상태줄의 `settings.json` 등록과, 그 훅이 쓰는 다른 파일 | 나옵니다. |
| 훅 등록에 내 명령을 이어 썼을 때, 그 등록과 등록이 부르는 파일, 그 훅이 읽는 파일 | 나옵니다. |
| 다른 플러그인이 쓰고 있는 마켓플레이스(플러그인을 내려받는 곳) | 나옵니다. |
| `settings.json` 에 내가 직접 더한 값 | 나오지 않습니다. |

남은 훅은 되돌린 뒤에도 계속 동작합니다. 전역 규칙과 이름이 같은 프로젝트 파일을 알려 주는 `rule-copy-check` 만은 견줄 규칙이 함께 지워져 더 알리지 않습니다. 남은 훅을 빼려면 `settings.json` 에서 그 등록을 먼저 지우고 파일을 지웁니다. 파일만 지우면 남은 등록이 사라진 파일을 부르게 되어 Claude 의 명령이 막힐 수 있습니다.

훅 등록을 `cd "$HOME/.claude/hooks" && sh bash-guard.sh` 처럼 폴더를 옮겨 부르게 고쳤다면, 되돌리기 전에 그 등록을 먼저 지웁니다. 이렇게 나눠 적은 경로는 설치기가 알아보지 못해서, 파일은 지워지고 등록만 남습니다.

Claude Code 가 스스로 만드는 파일과 폴더는 남습니다. `~/.claude.json`, `~/.claude/plugins/`, `~/.claude/backups/` 가 그렇고, PC 에 따라 `~/.claude/cache/`, `~/.claude/downloads/`, `~/.claude/sessions/` 같은 폴더도 남습니다. 설치할 때 대신 설치한 프로그램(Python, Claude Code, git, gh)도 지우지 않습니다.

## 8. 문제가 생겼을 때

| 화면이나 증상 | 할 일 |
|---|---|
| 「미리 필요한 프로그램 가운데 없거나 버전이 낮은 것이 있습니다」 | 함께 나온 명령을 실행하고 다시 실행합니다. 그래도 같으면 터미널을 새로 엽니다. |
| `claude update` 를 실행해도 Claude Code 의 버전이 낮음 | Homebrew 나 apt 로 설치한 Claude Code 는 `claude update` 로 올라가지 않습니다. macOS 에서는 `brew upgrade claude-code`, Ubuntu 에서는 `sudo apt update && sudo apt upgrade claude-code` 를 실행합니다. 그래도 2.1.353 보다 낮으면 `brew uninstall --cask claude-code` 나 `sudo apt remove claude-code` 로 지우고 `curl -fsSL https://claude.ai/install.sh \| bash` 로 다시 설치합니다. Homebrew 와 apt 에는 새 버전이 일주일쯤 늦게 나옵니다. |
| `npm error syscall spawn git` | git 이 없습니다. [guide.md](guide.md) 의 1절대로 git 을 설치하고 다시 실행합니다. |
| `npm error code EALLOWGIT` | 명령에 `--allow-git=all` 이 빠졌습니다. git 이 없어서 나는 오류가 아닙니다. npm 12 부터는 git 주소에서 받는 일이 기본으로 막혀 있으므로, `npx --allow-git=all github:hiy2259/pstack-development-environment` 처럼 `npx` 바로 뒤에 옵션을 붙여 다시 실행합니다. |
| `npm error code EUNKNOWNCONFIG` | 옵션을 잘못 적었습니다. `--allow-git` 과 `all` 사이는 붙임표가 아니라 등호입니다(`--allow-git=all`). npm 12 는 모르는 옵션을 만나면 이 오류를 내고 멈춥니다. README 의 명령을 복사해 붙여 넣으면 틀리지 않습니다. |
| `libatomic.so.1: cannot open shared object file` | Ubuntu 에 Node.js 가 쓰는 라이브러리가 없습니다. `sudo apt-get install -y libatomic1` 을 실행합니다. |
| WSL 에서 `which node` 의 결과가 `/mnt/c/` 로 시작함 | Windows 에 설치한 Node.js 를 쓰고 있습니다. [guide.md](guide.md) 의 1절대로 Ubuntu 안에 Node.js 를 설치하고 창을 새로 엽니다. |
| WSL 에서 `claude` 가 `Exec format error` 로 끝남 | WSL 1 을 쓰고 있습니다. PowerShell 에서 `wsl --list --verbose` 로 이름을 확인하고 `wsl --set-version <이름> 2` 로 WSL 2 로 바꿉니다. |
| 설치가 마지막 `context7` 단계에서 멈춤 | 공식 마켓플레이스의 자동 등록을 꺼 둔 PC 입니다. [guide.md](guide.md) 의 11절을 봅니다. |
| `git push` 가 「원격에 올리지 않았습니다」로 끝남 | 검사가 실패했습니다. [guide.md](guide.md) 의 「올리다가 막혔을 때」를 봅니다. |
| 「패키지의 파일이 만든 때와 다릅니다」 | 받은 파일이 바뀌었습니다. 같은 명령을 다시 실행하고, 그래도 같으면 저장소 관리자에게 알립니다. |
| 「JSON 으로 읽지 못했습니다」 | `~/.claude/settings.json` 의 문법이 틀렸습니다. 고친 뒤 다시 실행합니다. |
| `verify` 에서 훅이 실패함 | 설정 폴더나 그 위 폴더가 심볼릭 링크인지 봅니다. 일부 훅은 링크를 거쳐 실행하면 동작하지 않습니다. |
| `verify` 에서 「훅이 켜져 있음」이 실패함 | `~/.claude/settings.json` 의 `disableAllHooks` 가 `true` 여서 훅과 상태줄이 모두 꺼져 있습니다. 이 칸을 지웁니다. |
| 지우는 명령마다 확인 창이 뜸 | 5절을 봅니다. |
| Claude 가 `~/.claude` 의 파일을 고치지 못함, 세션을 열 때 「설치한 것과 다릅니다」가 나옴 | 10절을 봅니다. |
| 상태줄이나 규칙이 보이지 않음 | Claude Code 를 새로 엽니다. |
| 설정 폴더를 `CLAUDE_CONFIG_DIR` 로 옮겨 쓰고 있음 | 그 변수가 정해진 터미널에서 설치합니다. 설치기가 그 폴더에 설치합니다. 다만 설치한 규칙과 가이드의 글에는 경로가 `~/.claude/…` 로 적혀 있어 맞지 않습니다. 그 경로는 옮긴 폴더의 경로로 바꿔 읽어야 합니다. |

이 표로 풀리지 않으면 화면에 나온 글과 `npx --allow-git=all github:hiy2259/pstack-development-environment status` 의 결과를 저장소 관리자에게 보내 주세요.

## 9. WSL 에 처음 설치하는 분께

이 설치본은 macOS 와 Ubuntu 컨테이너에서 시험했고, 실제 Windows 의 WSL 에서는 아직 확인하지 못했습니다. WSL 에 처음 설치하는 분은 아래 차례로 확인하고 결과를 저장소 관리자에게 알려 주세요.

1. WSL 의 Ubuntu 를 열고 `uname -r` 을 실행합니다. 결과에 `microsoft` 가 들어 있어야 합니다.
2. 1절과 2절대로 설치합니다. 안내에 나온 명령을 그대로 실행했는데도 설치되지 않은 프로그램이 있으면 이름을 적어 둡니다.
3. `npx --allow-git=all github:hiy2259/pstack-development-environment verify` 의 마지막 줄을 적어 둡니다.
4. `claude` 를 새로 열어 상태줄이 보이는지, 인사에 한국어로 답하는지 봅니다.
5. `npx --allow-git=all github:hiy2259/pstack-development-environment remove` 로 되돌린 뒤 다시 설치합니다.

관리자에게 알려 줄 내용은 아래와 같습니다.

- `uname -r` 의 결과와 `npx --allow-git=all github:hiy2259/pstack-development-environment status` 의 결과
- 설치되지 않은 프로그램의 이름(없으면 없다고 적습니다)
- `verify` 의 마지막 줄
- 상태줄과 한국어 답변이 나왔는지
- 막힌 단계가 있으면 그 단계와 화면에 나온 글

## 10. Claude 가 설정 폴더를 고치려 할 때

PC 마다 개발 환경이 달라지지 않도록, Claude 는 `~/.claude` 의 규칙, 훅, 설정(`settings.json`, `settings.local.json`), 스킬을 스스로 고치지 않습니다. 고치려 하면 훅이 막고, Claude 는 바꿀 내용을 나에게 제안합니다. 읽기만 하는지 훅이 가릴 수 없는 명령도 막습니다. 예를 들어 그 경로가 적힌 파이썬 코드는 읽기만 해도 막히고, Claude 는 `cat` 이나 Read 도구로 바꿔 읽습니다. 그 경로를 환경 변수로 넘기는 명령도 막습니다. 함수나 배열이 섞여 훅이 다 읽지 못하는 명령과, 어디에 쓰는지 훅이 알 수 없는 명령도 그 경로가 함께 적혀 있으면 막습니다. 이때는 명령을 나누어 단순하게 적으면 됩니다. 내가 직접 넣은 규칙이나 스킬도 Claude 는 고치지 못합니다. 내가 편집기로 고치는 것은 막지 않습니다.

| 하려는 일 | 방법 |
|---|---|
| 팀의 규칙이나 훅을 바꾸고 싶음 | Claude 가 정리한 제안을 저장소 관리자에게 보냅니다. 저장소에 반영되면 6절대로 새 버전을 받습니다. |
| 내 규칙이나 설정을 바꾸고 싶음 | 편집기로 직접 고칩니다. |
| 한 프로젝트에서만 쓸 규칙을 두고 싶음 | 그 프로젝트의 `.claude/rules/` 에 둡니다. 이 폴더는 Claude 가 고칠 수 있습니다. |

훅이 잘못 막을 수도 있습니다. 아래의 것이 그렇습니다.

- `~/.claude` 의 경로를 검색어로 적어 프로젝트의 문서를 찾아 고치는 명령. 찾는 명령과 고치는 명령을 나누어 실행하거나 편집 도구로 고치면 됩니다.
- 홈 폴더를 구하는 코드나 셸 명령이 프로젝트의 `.claude/` 를 다루는 것. `Path.home()` 이 든 코드뿐 아니라, `$HOME` 이 든 셸 명령에서 변수로 구한 폴더의 `.claude/rules/` 에 쓰는 것도 해당합니다. 편집 도구로 고치거나 `$HOME` 이 든 부분을 따로 실행하면 됩니다.
- `&&` 뒤나 `else` 가 없는 `if` 안에서만 정한 변수에 `/*` 를 붙여 옮기거나 지우는 명령(`[ -n "$CI" ] && OUT=build/ci; mv "$OUT"/* public/`). 앞의 조건이 맞지 않으면 변수가 비어 대상이 `/*` 가 되기 때문입니다. 변수에 기본값을 먼저 넣거나 끝까지 `&&` 로 이으면 됩니다.
- `if` 와 `else` 양쪽에서 정한 변수에 `/*` 를 붙인 명령에, `&` 가 있거나(따옴표 안의 `&` 도 같습니다) 파이프에 이어지거나 출력을 파일로 보낸 반복문, 조건문, 묶음이 함께 있는 것(`npm run dev & if …; then D=build; else D=dist; fi; mv "$D"/* public/`). `[ -d build ] && D=build || D=dist` 로 정한 변수와, `else` 에서 `exit` 로 끝내는 `if` 에서 정한 변수도 마찬가지입니다. 이때도 변수에 기본값을 먼저 넣으면 됩니다.
- `~/.claude` 로 옮긴 뒤 `if` 와 `else` 양쪽에서 `cd` 로 다른 폴더에 가서 상대 경로에 쓰는 명령. 옮길 폴더를 변수로 정해 `cd "$D" && …` 로 한 번만 옮기거나 절대 경로로 적으면 됩니다.
- 예외 폴더(이 절 끝의 `devFolders`)를 정해 둔 PC 에서, 함수나 배열이 섞인 명령이 훅이 확인하지 못하는 모양으로 폴더를 옮기고 글 어딘가에 `claude` 라는 낱말이 있는 것. 변수로 옮기는 것뿐 아니라, 이름에 빈칸이나 괄호가 든 폴더(`cd "My Project"`), `cd -P` 같은 옵션, `"$HOME"/work` 처럼 일부만 따옴표로 감싼 경로도 해당합니다. 폴더를 옮기는 명령과 나머지를 나눠 실행하면 됩니다.
- `~/.claude` 로 옮겨 파일을 읽기만 하는 명령에 함수나 배열이 섞인 것. 명령을 나누어 단순하게 적으면 됩니다.
- 함수, 배열, `case` 가 섞인 명령이나 값을 모르는 파일에 쓰는 명령(`> "$LOG"`)에서, `~/.claude` 에 설치된 도구를 `timeout`, `time`, `env`, `nohup`, `command`, `xargs`, `bash -c` 로 실행하거나 `&` 의 뒤에서 실행하는 것. 따옴표가 든 환경 변수를 도구 앞에 붙인 것과, 도구의 경로가 주석, 안내 글, 커밋 메시지에 있는 것도 해당합니다. 명령을 나눠 도구를 줄의 처음에서 따로 실행하면 됩니다.
- 파이프로 받은 중괄호 묶음을 변수를 정하는 것으로 시작하고, 그 변수에 `/*` 나 `/` 를 붙여 옮기거나 지우는 명령(`cat urls.txt | { D=downloads; mv "$D"/* old/; }`). `~/.claude` 와 상관없는 명령도 막습니다. `~/.claude` 로 옮겼거나 그 경로를 변수에 담은 뒤에는, 그런 묶음을 `cd` 나 변수를 정하는 것으로 시작하고 그 안에서 파일에 쓰는 명령도 막습니다(`cat a.md | { cd /tmp && cat > a.md; }`). 변수를 묶음 앞에서 정하거나 중괄호 대신 괄호로 묶으면 됩니다.
- `docker run -v ~/.claude/…` 처럼 그 경로를 컨테이너에 넘기는 것. 필요하면 내가 터미널에서 직접 실행합니다.

Claude 에게 설치, 업데이트, 되돌리기, 지우기를 시키면 실행하기 전에 확인 창이 뜹니다. `status` 와 `verify` 는 묻지 않습니다. `add` 도 묻지 않지만, 주소에 가지 이름을 붙였거나(`…#main add .`) 폴더 이름이 `update`, `install`, `rollback`, `remove` 로 시작하면(`add update-service`) 확인 창이 뜹니다.

저장소를 받아 `node bin/cli.mjs` 나 `python3 install.py` 로 직접 실행하는 것은 묻지 않고 실행됩니다. `bunx`, `pnpm dlx`, `yarn dlx`, `npm x` 로 실행하는 것과, 주소를 따옴표로 감싸고 뒤에 아무것도 적지 않은 `npx '…'` 도 마찬가지입니다.

훅은 명령의 글을 보고 판단하므로 모든 변경을 막지는 못합니다. 아래는 놓친다고 알려진 것이고, 일부러 돌려 적은 명령은 이 밖에도 놓칠 수 있습니다.

- 다른 파일에 적어 둔 스크립트나 `Makefile` 이 고치는 것
- 같은 명령 안에서 heredoc 으로 파일에 적은 경로 목록을 읽어 지우거나 고치는 것(`cat > list.txt <<E … E` 뒤의 `xargs rm -f < list.txt`)
- 실행해야 값을 알 수 있는 변수(`read`, `set --` 등)로만 적은 경로
- 반복문의 앞 차례에서 쓰고 뒤에서 막을 경로로 바꾸는 변수(`while …; do echo x > "$T"; T=~/.claude/rules/a.md; done`)
- `&` 로 다른 셸에서 바꾼 변수와 폴더(`T=~/.claude/rules; T=out & echo x > "$T/a.md"`)와, 파이프에 넣은 묶음 안에서 바꾼 변수와 폴더(`T=~/.claude/rules; { T=out; echo a; } | cat; echo x > "$T/a.md"`)
- 값이나 폴더를 바꾸는 명령이 실패해 앞의 것이 그대로 남는 것. 훅은 명령이 성공한다고 보고 읽습니다. 짝이 되는 `pushd` 가 없는 `popd`(`cd ~/.claude/rules; popd; rm -f "$PWD"/git-commit.md`)와, 명령으로 실행되어 실패하는 `command D=x` 가 그렇습니다.
- 값에 쉼표나 중괄호가 든 변수를 파이프에서 바꾸고, 막을 경로를 상대 경로나 변수로 나눠 적은 것(`cd; T='a,b'; echo a | T=.claude/rules/git-commit.md; echo x > "$T"`)
- 치환 안에서 파이프에 넣은 `cd` 뒤의 `pwd` 로 만든 경로(`cd ~/.claude/rules; rm -f "$(cd ~/work | cat; pwd)"/git-commit.md`)
- `node`, `python3` 같은 실행기와 이름이 같은 함수나 별칭을 먼저 정의한 명령(`node() { rm -f "$1"; }` 뒤의 `node ~/.claude/hooks/ask-guard.mjs`)
- 규칙 파일을 다시 만드는 `agent_policy.py render` 에서, 도구의 경로를 값이 여럿인 변수에 담거나 하위 명령을 낱말 여러 개를 담은 변수로 넘기는 것(`V="render --json"; python3 ~/.claude/helpers/agent_policy.py $V`)과, 하위 명령 앞에 빈 변수를 두는 것(`O=; python3 ~/.claude/helpers/agent_policy.py $O render`)
- 설치된 도구를 실행한 뒤 `$_` 로 그 경로를 다시 쓰는 것(`sh ~/.claude/hooks/bash-guard.sh < /dev/null; rm -f $_`)
- 예외 폴더(이 절 끝의 `devFolders`)를 정해 둔 PC 에서, 명령으로 구한 폴더로 옮겨 `claude` 를 여는 것(`D=$(cat dir.txt); cd "$D"; claude`)과, 함수나 배열이 섞인 명령에서 `env -C` 나 `cd` 라는 이름을 담은 변수로 옮기거나 상대 경로로 나눠 옮겨(`cd ~ && cd dev`, `cd ..` 를 거듭함) 여는 것
- 코드 안에서 폴더를 옮긴 뒤에 적은 상대 경로와, 이름을 잘라 붙여 만든 경로
- 명령으로 구한 홈이나 계정 이름으로 적은 경로(`h=$(echo ~)` 뒤의 `"$h/.claude/…"`, `…/$(whoami)/.claude/…`)
- 실행 중에 폴더를 돌며 고치는 코드
- 원격 셸, 컨테이너, MCP 도구가 고치는 것
- 프로젝트 설정의 `disableAllHooks` 로 훅을 모두 끈 것

경로가 명령에 보여도, 프로그램마다 드물게 쓰는 옵션으로 파일에 쓰는 명령은 놓칠 수 있습니다. `curl -w '%output{…}'` 이 그런 예입니다. `awk` 가 코드 안에서 파일에 쓰는 것과 `cpio` 로 푸는 것도 놓칩니다. `~/.claude` 의 폴더로 옮긴 뒤 옵션이나 환경 변수에 파일 이름만 적은 명령과, `set -a` 로 환경 변수를 넘긴 명령도 놓칠 수 있습니다. 셸의 드문 문법으로 적은 명령과, `git remote add` 로 이름을 붙인 저장소에 `git push` 하는 명령도 마찬가지입니다.

그래서 세션을 열 때 설치한 파일이 그대로인지 한 번 더 견줍니다. 바뀐 파일이 있으면 이름과 되돌리는 명령이 나옵니다. 새 버전이 나와 있으면 이 명령은 개발 환경 전체를 새 버전으로 업데이트합니다. 내가 일부러 고친 파일이면 `--keep` 으로 그대로 두고, 그러면 다음부터 나오지 않습니다.

이때 `settings.json` 은 견주지 않습니다. 훅의 등록이 빠졌는지는 직접 확인합니다. `status` 는 설치한 것과 다르면 「다릅니다」라고 알리고, `verify` 는 빠진 훅의 이름을 보여 줍니다.

이 저장소를 개발하는 사람은 Claude 가 `~/.claude` 를 고칠 수 있게 할 폴더를 정할 수 있습니다. `~/.claude/hooks/claude-dir-guard.local.json` 을 직접 만들어 아래처럼 적으면, 그 폴더에서 연 세션은 막지 않습니다. `~/.claude` 에서 연 세션은 적지 않아도 막지 않습니다. 홈 폴더나 그 위의 폴더(`/` 등)를 적으면 모든 세션이 해당하므로, 훅은 그 폴더를 예외로 치지 않고 알려 줍니다.

```json
{"devFolders": ["~/workspace/pstack-development-environment"]}
```
