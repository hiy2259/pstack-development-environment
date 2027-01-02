# Claude Code 개발 환경

어느 PC 에서나 같은 규칙과 안전장치로 Claude Code 를 쓰게 하는 저장소입니다. 명령 한 줄로 내 PC 의 `~/.claude` 에 설치합니다. 린트나 시험 도구의 설정을 몰라도 됩니다. 그 일은 Claude 가 프로젝트를 처음 개발할 때 합니다.

| 문서 | 읽는 때 |
|---|---|
| [docs/guide.md](docs/guide.md) | 처음 설치하는 분은 이 문서를 차례대로 따라 하면 됩니다. |
| [docs/install.md](docs/install.md) | 겹치는 파일, 모델, 확인 창, 되돌리기처럼 설치에 관해 더 알아야 할 때 봅니다. |
| [docs/maintain.md](docs/maintain.md) | 이 저장소를 고쳐서 올리는 사람이 봅니다. |

macOS 와 Windows(WSL)에서 씁니다. Windows 에서는 PowerShell 이나 Git Bash 가 아니라 WSL 안에서 설치합니다.

## 빠른 시작

먼저 아래 명령으로 설치합니다. npm 이 이 설치기를 내려받아도 되는지 `Ok to proceed? (y)` 로 물으면 엔터를 칩니다. 그다음 설치기가 무엇이 바뀌는지 보여 주고, 물은 뒤에 바꿉니다.

```bash
npx --allow-git=all github:hiy2259/pstack-development-environment
```

`--allow-git=all` 은 npm 이 GitHub 주소에서 설치기를 받도록 이 명령 한 번만 허락하는 옵션입니다. npm 12 부터는 이 옵션을 빼면 `EALLOWGIT` 오류로 멈춥니다.

설치가 끝나면 훅과 플러그인이 동작하는지 확인합니다.

```bash
npx --allow-git=all github:hiy2259/pstack-development-environment verify
```

프로젝트를 시작할 때는 프로젝트 폴더를 준비합니다. 하지 않아도 됩니다.

```bash
npx --allow-git=all github:hiy2259/pstack-development-environment add ~/my-app
```

- Node.js 와 git 이 먼저 있어야 합니다. 설치하는 방법은 [docs/guide.md](docs/guide.md) 의 1절에 있습니다. 그 밖에 필요한 프로그램이 없으면 설치 명령을 보여 주고, 물은 뒤 대신 설치합니다.
- 이름은 같은데 내용이 다른 파일이 이미 있으면 어느 쪽을 쓸지 파일마다 묻습니다.

설치한 내용은 새로 여는 Claude Code 세션부터 모두 적용됩니다. 훅은 이미 열려 있는 세션에서도 바로 바뀌므로, 열려 있는 세션을 모두 닫고 설치합니다.

## 설치하면 달라지는 것

| 달라지는 것 | 내용 |
|---|---|
| 규칙 | 모든 세션이 `~/.claude/rules/` 의 규칙 11개를 읽습니다. 작업목록을 만들어 일을 이어 가는 법, Claude 가 나에게 질문하는 방식, 한국어 문서를 쓰는 법, 커밋 메시지의 형식을 정합니다. |
| 커밋 | Claude 가 파일을 고치면 스스로 커밋을 남깁니다. 원격 저장소에 올리고 PR 을 여는 일은 `add` 에서 그렇게 정한 프로젝트에서만 합니다. 커밋 방법은 규칙이 정하므로 Claude Code 에 들어 있는 기본 git 안내(`includeGitInstructions`)는 끕니다. |
| 훅(hook) | Claude 가 일하는 동안 정해진 때에 자동으로 실행되는 검사입니다. 변수가 든 폴더 삭제를 막고, Claude 가 `~/.claude` 의 개발 환경을 스스로 고치지 못하게 하고, `git reset --hard`, `git restore`, `git checkout`, `git clean` 으로 커밋하지 않은 변경을 버리기 전에 사본을 남기고, 질문은 한 번에 하나만 하게 하고, 서브에이전트(Claude 가 일을 나눠 맡기는 다른 Claude)의 모델을 역할에 맞게 정합니다. |
| 권한 | `sudo`, 강제 푸시, npm 전역 설치를 막습니다. 인증 키가 든 파일과, 내용이 길어 토큰을 많이 쓰는 파일(`yarn.lock`, `build/`, `*.min.js` 등)도 읽지 못하게 합니다. `.env` 파일을 읽거나 GitHub 저장소를 만들 때, 이 설치기로 설치, 업데이트, 되돌리기, 지우기를 할 때는 먼저 묻습니다. 파일을 읽기만 하는 명령(`cat`, `grep`, `ls` 등)은 묻지 않고 실행합니다. 지우는 명령을 대신 승인하지는 않으므로 확인 창이 늘어날 수 있습니다([docs/install.md](docs/install.md) 의 「지우는 명령과 확인 창」). |
| 답변 | 출력 스타일 `fluent-korean` 을 써서 읽기 쉬운 한국어로 답합니다. |
| 상태줄 | 화면 아래에 모델, 컨텍스트 사용량, 사용 한도, 남은 작업 수가 나옵니다. |
| 플러그인과 스킬 | 플러그인 `pstack`, `fluent-korean`, `context7` 과 스킬 `handoff`, `grilling`, `grill-me`, `korean-draft-polish` 를 더합니다. |

`context7`(라이브러리의 최신 문서를 찾아 주는 플러그인)은 찾는 내용을 외부 서비스(`mcp.context7.com`)로 보내므로, 회사 정책에 맞는지 설치하기 전에 사람이 확인해야 합니다.

모델, effort(답하기 전에 생각하는 정도), 화면 색, 알림은 바꾸지 않습니다. 이미 정해 둔 설정값도 덮어쓰지 않습니다. 권장하는 모델과 바꾸는 방법은 [docs/install.md](docs/install.md) 의 「모델과 effort」에 있습니다.

## 도움이 필요할 때

설치기가 낸 화면과 `npx --allow-git=all github:hiy2259/pstack-development-environment status` 의 결과를 이 저장소의 관리자에게 보내 주세요.

## 다른 사람이 만든 것

`handoff`, `grilling`, `grill-me` 스킬과 `pstack`, `fluent-korean` 플러그인은 MIT 라이선스로 공개된 것입니다. 이 저장소에 직접 담은 스킬의 라이선스 글은 `licenses/` 에 있습니다. `context7` 플러그인은 Claude Code 의 공식 마켓플레이스에서 받으며, 원본인 [upstash/context7](https://github.com/upstash/context7) 은 MIT 라이선스입니다.

`korean-draft-polish` 스킬은 이 저장소를 만든 사람이 함께 만든 것이고, 이 저장소의 [LICENSE](LICENSE) 를 따릅니다.
