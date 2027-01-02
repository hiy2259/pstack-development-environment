# 저장소를 관리하는 사람이 할 일

이 문서는 이 저장소를 고쳐서 GitHub 에 올리는 사람을 위한 것입니다. 개발 환경을 설치해 쓰기만 하는 사람은 [guide.md](guide.md) 를 봅니다.

설치하는 사람은 언제나 GitHub 의 기본 가지(`main`)에 있는 내용을 받습니다. 기본 가지에 올리는 것이 곧 배포이므로, 올리기 전에 1절의 검사를 모두 통과해야 합니다.

이 저장소에서 연 Claude 가 내 PC 의 `~/.claude` 까지 고치게 하려면 이 저장소의 폴더를 예외로 적어 둡니다. 적지 않으면 훅이 막습니다. 적는 방법은 [install.md](install.md) 의 「10. Claude 가 설정 폴더를 고치려 할 때」에 있습니다.

## 1. 올리기 전에 할 일

Python 3.11 이상, Node.js 22.12 이상, git 2.54 이상이 필요합니다. git 의 버전이 낮으면 일부 시험을 건너뜁니다.

`payload/` 의 파일을 바꿨으면 커밋하기 전에 두 가지를 합니다. 먼저 `python3 -B tools/build.py` 로 `files.json`, `VERSION`, `releases.json`, `package.json` 을 다시 만들고, `releases.json` 에 바뀐 내용을 2절대로 적습니다. 네 파일을 `payload/` 의 변경과 함께 커밋합니다.

그다음 저장소의 폴더에서 아래 세 명령을 차례대로 실행합니다. 하나라도 실패하면 고치고 처음부터 다시 실행합니다. 셋째 명령에서 걸리면 새 커밋으로 지우지 말고, 아래 「공개하면 안 되는 내용의 검사」대로 걸린 커밋 자체를 고칩니다.

```bash
sh tests/run.sh
python3 -B tools/build.py --check
python3 -B tools/check_publish.py
```

- 첫째 명령은 전체 시험을 실행합니다. 7분쯤 걸립니다.
- 둘째 명령은 설치되는 파일과 목록이 맞는지 봅니다.
- 셋째 명령은 공개하면 안 되는 내용이 있는지 봅니다.

`tests/run.sh` 는 진짜 `claude` 를 부르지 않습니다. 설치 과정이나 플러그인을 고쳤으면 아래 둘도 실행합니다. 둘 다 인터넷이 필요하고, 모델은 부르지 않습니다.

```bash
python3 tests/e2e.py . "$(mktemp -d)"
bash tests/docker.sh
```

`tests/e2e.py` 는 진짜 `claude` 로, `tests/docker.sh` 는 빈 Ubuntu 컨테이너에서 설치부터 되돌리기까지 시험합니다. `tests/docker.sh` 에는 Docker 가 필요합니다.

`tests/docker.sh` 는 커밋한 내용만 시험하므로 먼저 커밋합니다. `tests/e2e.py` 에는 기대하는 플러그인 버전과 금지 항목의 수가 적혀 있으므로, 그것을 바꿨으면 함께 고칩니다.

### 공개하면 안 되는 내용의 검사

`tools/check_publish.py` 는 이름, 메일 주소, 홈 폴더 경로, 비밀값, 세션 기록을 찾습니다. git 이 추적하는 파일뿐 아니라 올리려는 원격에 아직 없는 커밋의 내용, 메시지, 작성자도 봅니다. 주석 태그(`git tag -a`)를 올릴 때는 태그의 이름과 글, 태그를 단 사람도 봅니다. 공개하면 안 되는 것이 하나라도 있으면 종료 코드 1 로 끝나고, 어디에서 찾았는지 알려 줍니다.

이미 올린 커밋인지는 그 원격에 직접 물어서 확인합니다. 그래서 `git remote set-url` 로 원격의 주소를 바꾸면, 앞 주소에 올렸던 커밋도 새 주소에 없으면 모두 검사합니다. 인터넷이 끊겼거나 저장소의 주소가 틀려 원격에 물을 수 없으면 검사하지 못한 것이므로 종료 코드 2 로 끝납니다.

비밀값은 아래 표의 형식만 찾습니다. 같은 종류라도 표에 없는 형식은 찾지 않습니다. 모든 비밀값을 찾는 도구가 아니므로, 여기에 없는 암호나 키는 올리는 사람이 직접 확인합니다.

| 종류 | 찾는 형식 | 찾지 않는 형식의 예 |
|---|---|---|
| AI 서비스의 키 | `sk-ant-`(Anthropic), `sk-`(OpenAI), `AIza`(Google), `gsk_`(Groq), `hf_`(Hugging Face) 로 시작하는 키 | |
| GitHub, GitLab, npm 의 토큰 | `ghp_`, `gho_`, `ghu_`, `ghs_`, `ghr_`, `github_pat_`, `glpat-`, `gldt-`, `glrt-`, `npm_` 으로 시작하는 토큰 | |
| AWS 의 액세스 키 | `AKIA` 나 `ASIA` 로 시작하는 20자 | |
| AWS 의 비밀 키 | `aws_secret_access_key` 나 `SecretAccessKey` 바로 뒤에 `=` 나 `:` 로 이어 적은 40자 | `aws configure set` 명령에 적은 것, YAML 에서 이름과 값을 두 줄로 나눠 적은 것 |
| Azure 저장소 키 | `AccountKey=` 뒤의 키 | `AZURE_STORAGE_KEY=` 뒤의 키 |
| Google OAuth 의 클라이언트 비밀 | `GOCSPX-` 로 시작하는 값 | |
| Slack | `xoxa-`, `xoxb-`, `xoxc-`, `xoxe-`, `xoxp-`, `xoxr-`, `xoxs-`, `xapp-` 로 시작하는 토큰과 `hooks.slack.com` 의 `/services/` 웹훅 주소 | `/triggers/` 웹훅 주소 |
| Discord | `discord.com` 과 `discordapp.com` 의 `/api/webhooks/` 웹훅 주소 | 봇 토큰 |
| Telegram | `숫자:AA` 로 시작하는 봇 토큰 | |
| Stripe 비밀 키 | `sk_live_` 나 `sk_test_` 로 시작하는 키 | `rk_live_` 로 시작하는 제한 키 |
| JWT | `eyJ` 로 시작하는 토큰 | |
| 개인 키 | `BEGIN` 과 `PRIVATE KEY` 가 든 머리줄(PGP 포함) | |
| DB 주소에 든 암호 | `postgres`, `mysql`, `mariadb`, `mongodb`, `redis`, `mssql`, `sqlserver` 주소에 `사용자:암호@` 로 적은 것 | `jdbc:mysql://…?user=…&password=…` 처럼 주소 뒤에 적은 것 |
| `DB_PASSWORD` 에 적은 암호 | `=` 에 빈칸 없이 붙여 적었거나 따옴표로 감싼 8자 이상 | 따옴표 없이 `DB_PASSWORD: 암호` 나 `db_password = 암호` 로 적은 것, 7자 이하인 것 |

아래의 것은 찾지 못하고, 찾지 못했다고 알리지도 않습니다. 올리기 전에 직접 확인합니다.

- 서명한 태그(`git tag -s`)를 합친 커밋에 든 태그의 글과 태그를 단 사람. git 은 서명한 태그를 합치면 태그의 내용을 합친 커밋 안에 적어 둡니다.
- BOM(파일의 맨 앞에서 인코딩을 알려 주는 표시)이 없는 UTF-16 파일 안의 글
- 중간 커밋에서 `payload/` 에 더했다가 뒤의 커밋에서 뺀 설정이나 스킬. 공개하기로 정한 것인지는 마지막 커밋에서만 봅니다.
- 붙임표로 이어 적은 리눅스의 홈 폴더(`-home-<이름>-`)
- 전화번호
- 목록에는 붙여 적었지만 파일에는 띄어 쓴 이름

커밋에 들어간 내용은 새 커밋으로 지워도 계속 걸립니다. 아직 올리지 않은 커밋이므로 `git commit --amend` 나 `git rebase -i` 로 그 커밋 자체를 고칩니다. 작성자가 걸렸으면 아래의 이름과 메일 주소부터 정하고 `git commit --amend --reset-author` 로 고칩니다.

아래 세 가지에서도 멈춥니다. 첫째와 셋째는 작업 폴더가 아니라 올리는 커밋의 내용으로 검사하므로, 고친 뒤에는 커밋까지 합니다.

- `payload/` 에 새 스킬, 플러그인, 설정을 더했을 때. 공개하기로 정한 것이면 `tools/check_publish.py` 의 `DECIDED` 에 더합니다.
- 그림처럼 글이 아닌 파일이 들어 있을 때. 안에 무엇이 있는지 검사할 수 없으므로 저장소에서 뺍니다.
- `releases.json` 의 맨 앞 항목에 `changes` 가 비어 있을 때. 2절대로 적습니다.

찾을 이름의 목록은 저장소에 두지 않습니다. 목록이 공개되면 숨기려던 이름이 그대로 드러나기 때문입니다. 올리는 사람의 PC 에 `~/.config/pstack-development-environment/names.txt` 로 두고, 회사, 고객, 제품, 사람의 이름을 한 줄에 하나씩 적습니다. 다른 경로에 두려면 환경 변수 `PSTACK_DEVENV_NAMES` 로 정합니다. 목록이 없으면 이름을 검사할 수 없으므로 종료 코드 2 로 끝납니다.

커밋의 작성자와 주석 태그를 단 사람은 이 저장소의 git 설정에 정한 이름과 메일 주소여야 합니다. 저장소를 새로 받았으면 첫 커밋을 하기 전에 공개해도 되는 이름과 메일 주소를 정합니다.

```bash
git config --local user.name "이름"
git config --local user.email "you@example.com"
```

직접 실행할 때는 아래 옵션을 쓸 수 있습니다. `python3 -B tools/check_publish.py --help` 로도 볼 수 있습니다.

| 옵션 | 하는 일 |
|---|---|
| `--remote 원격` | 올리려는 원격의 이름입니다. 주지 않으면 `origin` 으로 봅니다. 다른 원격에만 있는 커밋은 아직 올리지 않은 것으로 보고 검사합니다. 올리는 주소를 따로 정했으면(`git remote set-url --push`) 그 주소를 봅니다. |
| `--ref 이름` | 원격에 생기는 가지나 태그의 이름입니다. 이 이름도 공개되므로 함께 검사합니다. 주지 않으면 이름은 검사하지 않습니다. |
| `--no-names` | 이름 목록과 이 PC 의 계정, 컴퓨터 이름을 빼고 나머지만 검사합니다. |

맨 뒤에는 올릴 가지나 태그를 적습니다. 적지 않으면 지금 꺼내 놓은 가지를 검사합니다.

### `git push` 를 할 때 자동으로 검사하게 하기

git 훅은 저장소와 함께 받아지지 않으므로, 저장소를 새로 받은 PC 마다 한 번 겁니다. 아래 내용을 `.git/hooks/pre-push` 로 저장하고 `chmod +x .git/hooks/pre-push` 를 실행합니다. 그 뒤로는 `git push` 를 할 때마다 `tools/check_publish.py` 로 올리는 커밋과 태그, 원격에 생기는 이름을 검사하고, 찾은 것이 있으면 올리지 않습니다. 원격의 이름 대신 주소를 적어 올리면 이미 올린 커밋까지 모두 검사합니다. 시험과 `tools/build.py --check` 는 실행하지 않으므로 직접 실행합니다.

```sh
#!/bin/sh
root=$(git rev-parse --show-toplevel) || exit 1
status=0
while read -r local_ref local_sha remote_ref remote_sha; do
  case "$local_sha" in *[!0]*) ;; *) continue ;; esac
  echo "올리기 전 검사: $local_ref" >&2
  python3 -B "$root/tools/check_publish.py" --remote "$1" --ref "$remote_ref" "$local_sha" >&2 || status=1
done
exit $status
```

## 2. 버전을 낼 때 할 일

설치되는 파일(`payload/`)이 바뀌면 새 버전입니다. `tools/build.py` 가 `releases.json` 의 맨 앞에 새 버전의 항목을 넣습니다. 그 항목에서 두 값을 사람이 정합니다. `install.py`, `add.py`, `bin/` 만 고치면 새 버전이 아니므로 알림이 나가지 않지만, 다음에 `npx` 로 실행하는 사람은 고친 것을 받습니다.

| 값 | 적는 방법 |
|---|---|
| `changes` | 바뀐 내용을 한두 줄로 적습니다. 한 줄은 100자까지이고 `["지우는 명령을 막는 훅의 결함을 고쳤습니다."]` 처럼 적습니다. 새 버전 알림에 그대로 나오므로, 쓰는 사람에게 무엇이 달라지는지 적습니다. 비워 두면 `tools/check_publish.py` 가 멈춥니다. |
| `required` | 평소에는 `false` 입니다. `true` 로 두면 업데이트할 때까지 세션을 열 때마다 알림이 나옵니다. 지우는 명령을 검사하는 훅이 잘못 동작하는 것처럼, 안전장치의 결함을 급하게 고쳤을 때만 씁니다. |

- 이미 올린 버전의 항목은 지우거나 고치지 않습니다. 알림은 설치한 버전을 이 목록에서 찾아, 그 뒤에 나온 것만 알려 주기 때문입니다.
- `changes` 를 적은 뒤 올리기 전에 `payload/` 를 또 고치면 `tools/build.py` 가 항목을 하나 더 넣습니다. 아직 올리지 않은 두 항목은 하나로 합칩니다. 먼저 있던 항목의 `changes` 를 맨 앞 항목으로 옮기고 먼저 있던 항목을 지웁니다.
- 새 버전에서 훅을 빼면, 열려 있던 세션이 없어진 파일을 불러 막힐 수 있습니다. 그래서 설치기가 한 버전 동안 아무 일도 하지 않는 파일을 대신 둡니다. 따로 할 일은 없습니다.

### 설치 기록의 필드를 바꿀 때

설치기는 `~/.claude/.devkit-setup/` 에 설치 기록을 남기고, 업데이트하거나 되돌릴 때 앞 버전이 남긴 기록을 읽습니다. 옛 기록을 읽지 못하면 이미 설치한 사람이 업데이트할 수 없으므로 아래를 지킵니다.

- 필드를 더할 때는 빈 값이 「그 정보가 없음」을 뜻하게 만들고, `install.py` 의 `empty_record` 에 그 빈 값을 넣습니다. 옛 기록에 없는 필드는 이 함수의 값으로 채워집니다. 이때 `SCHEMA` 는 그대로 둡니다.
- 필드의 뜻을 바꾸거나 필드를 뺄 때는 `SCHEMA` 를 올리고, `read_record` 에 옛 기록을 새 형식으로 옮기는 코드를 둡니다.
- `tests/first-release/` 는 처음 공개한 버전이 남긴 설치 상태입니다. 시험이 이 상태에서 지금 버전으로 업데이트해 봅니다. 처음 공개하기 직전에 그 버전으로 다시 만들고, 공개한 뒤에는 고치지 않습니다.

`tests/first-release/` 는 아래 명령으로 만듭니다. 저장소의 폴더에서 실행합니다. 빈 임시 홈에 시험용 가짜 `claude` 로 설치하고, 남은 설치 기록과 설정에서 홈 폴더와 파이썬의 경로를 `<home>`, `<python>` 으로 바꿉니다. 내 `~/.claude` 는 바뀌지 않습니다.

```bash
W=$(cd "$(mktemp -d)" && pwd -P) && mkdir "$W/h" "$W/bin"
ln -s "$(python3 -c 'import sys; print(sys.executable)')" "$W/bin/python3"
printf '#!/bin/sh\nexec python3 -B "%s/tests/fake_claude.py" "$@"\n' "$PWD" > "$W/bin/claude" && chmod +x "$W/bin/claude"
env -u CLAUDE_CONFIG_DIR HOME="$W/h" PATH="$W/bin:$PATH" node bin/cli.mjs </dev/null
P=$(sed -n 's/.*for p in \([^ ]*\) python3;.*/\1/p' "$W/h/.claude/.devkit-setup/installed.json")
for f in .devkit-setup/installed.json settings.json; do
  sed -e "s#$W/h#<home>#g" -e "s#$P#<python>#g" "$W/h/.claude/$f" > "tests/first-release/$(basename "$f")"
done
python3 -B tests/test_update.py FirstRelease
```

## 3. 처음 올린 뒤에 확인할 일

아래는 올리기 전에 확인할 수 없었거나 아직 실행해 보지 못한 것입니다. 처음 올린 뒤에 차례대로 확인하고, 확인한 것은 이 표에서 지웁니다.

| 확인할 것 | 확인하는 방법 |
|---|---|
| GitHub 에서 받는 설치 | 이 저장소가 아닌 폴더에서 `npx --allow-git=all github:hiy2259/pstack-development-environment plan` 을 실행합니다. 지금까지는 PC 에 있는 저장소의 경로를 주소로 써서 확인했습니다. |
| 새 버전 알림이 읽는 파일 | 로그인하지 않은 브라우저에서 `https://raw.githubusercontent.com/hiy2259/pstack-development-environment/HEAD/releases.json` 이 열리는지 봅니다. 저장소가 비공개면 열리지 않고 알림도 나오지 않습니다. |
| 실제 Windows 의 WSL | [install.md](install.md) 의 「WSL 에 처음 설치하는 분께」대로 확인합니다. Ubuntu 컨테이너에서는 확인했습니다. |
| macOS 에서 Homebrew 로 하는 설치 | 프로그램이 없는 Mac 에서 [guide.md](guide.md) 의 1절과 2절을 그대로 합니다. 지금까지는 가짜 `brew` 로 차례만 확인했습니다. |
| `gh` 로 PR 을 여는 동작 | `add` 에서 PR 까지 열기로 한 프로젝트를 GitHub 에 올리고, Claude 에게 작은 일을 맡겨 PR 이 열리는지 봅니다. |
| Spring Boot 프로젝트 | Java 가 설치된 Mac 이나 WSL 에서 Claude 에게 프로젝트를 만들게 합니다. Ubuntu 컨테이너에서 프로젝트를 만드는 명령과 검사 명령은 확인했지만, Claude 가 처음부터 만드는 과정은 확인하지 못했습니다. |
