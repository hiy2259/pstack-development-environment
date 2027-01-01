# devkit.md 참고 문서
이 파일은 `~/.claude/rules/devkit.md` 를 지키는 절차와 이유를 적은 것이다. 규칙 파일과 이 파일이 다르면 규칙 파일을 따른다. 검사 도구는 `~/.claude/helpers/devkit.py` 이고, 명령은 모두 그 프로젝트의 폴더 안에서 실행한다.

## 정본
정본은 프로젝트의 설계를 적어 두는 기준 문서다. 정본 폴더 `design-canon/` 이 있는 프로젝트에만 이 절을 적용한다. 폴더가 없으면 새로 만들지 않고, 필요할 때 커밋 메시지에 이유를 한 줄 적는다.
- 일을 시작하기 전에 본문 `design-canon/README.md` 를 읽는다. 이어서 본문의 목차에서 이번 일이 닿는 영역 문서(`design-canon/areas/`)와 그 줄의 「함께 볼 영역」을 읽는다.
- 일하면서 결정한 것은 정본의 알맞은 자리에 결정 사항과 결정 이유로 함께 적는다. 코드만 봐서는 결정 이유를 알 수 없기 때문이다. 결정 기록 문서는 따로 만들지 않는다.
- 정본을 고쳤으면 `python3 ~/.claude/helpers/devkit.py canon` 으로 길이와 목차를 검사한다. 정본이 길어지면 일할 때마다 읽는 양이 늘어나므로 상한을 둔다. 본문은 20,000자, 영역 문서는 하나에 6,000자, 한 영역을 볼 때 함께 읽는 합은 35,000자다.
- 공개 저장소라고 정한 프로젝트에서는 정본을 git 에 넣지 않는다. 결정 사항과 이유가 공개되기 때문이다. git 이 무시하는 정본을 `git add -f` 로 넣지 않는다.

## 린트와 시험을 처음 설정할 때
린트와 시험 도구는 Claude 가 그 프로젝트에서 처음 개발할 때 설정한다. 도구와 설정 파일은 프로젝트 폴더 안에 둔다.
1. 프로젝트가 쓰던 린트와 시험이 있으면 그대로 쓴다. 없으면 그 프레임워크에 맞는 도구를 설정한다.
2. 린트와 전체 시험을 실행하는 명령을 정하고, 그 명령을 자동으로 실행해도 되는지 사용자에게 허락을 받는다. 프로젝트마다 처음 한 번만 묻는다. 등록한 명령은 원격에 올릴 때 저절로 실행될 수 있어서, 운영 DB 에 쓰는 시험이 들어 있으면 위험하기 때문이다.
3. 허락을 받으면 `python3 ~/.claude/helpers/devkit.py register -- '<명령>'` 으로 등록한다. 검사할 코드가 없는 프로젝트는 `register --no-checks` 로 등록한다.

허락을 받지 못하면 등록하지 않는다. 검사 명령을 바꿔 등록하면 통과 기록이 비워지므로 `check` 를 다시 실행한다.

검사 명령을 정할 때 아래를 지킨다.
- 지적이 남아 있는 프로젝트는 검사가 통과하게 고친 뒤에 검사 명령을 등록한다. 고치지 않고 등록하면 그 뒤의 모든 커밋이 올릴 때 막힌다. 고칠 곳이 많으면 지적의 수와 고칠 범위를 사용자에게 먼저 알린다.
- 경고만 있어도 실패하는 명령을 쓴다. 린트 도구는 대개 경고만 있으면 종료 코드 0 으로 끝나서, 쓰지 않는 변수 같은 지적이 통과한다.
- 파일을 고치는 명령(`--fix`, `format`)을 넣지 않는다. 검사하면서 파일을 고치면 커밋한 내용과 검사한 내용이 달라진다.
- 끝나지 않는 명령(파일이 바뀌기를 기다리는 감시 모드)을 넣지 않는다. Vitest 는 `vitest run` 으로 실행한다.
- 시험이 하나도 없으면 Vitest 는 종료 코드 1, pytest 는 5 로 실패한다. 첫 기능의 시험을 하나 쓴 뒤에 등록한다.
- 검사 명령과 통과 기록은 저장소에 들어가지 않는다. 다른 PC 에서 받은 저장소에서는 의존성을 먼저 설치하고(`npm ci`, `uv sync`) 그 PC 에서 다시 등록한다.

## 프레임워크마다 설정하는 방법
2027. 1. 1. 에 빈 프로젝트에서 실행해 확인한 명령이다. Node.js 22.22, uv 0.11, Java 21 을 썼다. 확인한 것은 네 가지다. 깨끗한 상태에서 통과하고, 커밋한 뒤 검사해도 바뀌는 파일이 없고, 쓰지 않는 변수나 import 를 넣으면 실패하고, 틀린 타입이나 틀린 시험을 넣으면 실패한다. 버전이 올라 명령이 맞지 않으면 그 도구의 공식 문서를 확인해 고친다.

`add` 로 준비한 폴더에는 `.gitignore` 와 `design-canon/` 이 이미 있어서, 비어 있지 않은 폴더라고 멈추는 생성 명령이 있다. 화면 프로젝트와 Spring Boot 는 빈 임시 폴더에서 만든 뒤 옮긴다. 이미 있는 파일은 덮어쓰지 않고, 생성된 `.gitignore` 의 줄은 지금 `.gitignore` 에 합친다. 화면과 서버를 함께 쓰면 화면은 `web` 폴더에, 서버는 `api` 폴더에 만든다.

| 프레임워크 | 만드는 명령 | 등록할 검사 명령 | 상태 |
|---|---|---|---|
| React | `npm create --yes vite@latest app -- --template react-ts --no-interactive` | `npm run lint -- --deny-warnings && npx tsc -b && npm test` | 확인함 |
| Next | `npx --yes create-next-app@latest app --ts --eslint --app --use-npm --skip-install --disable-git --yes` | `npm run lint -- --max-warnings 0 && npx next typegen && npx tsc --noEmit && npm test` | 확인함 |
| Vue | `npm create --yes vue@latest app -- --ts --eslint --vitest` | `npx oxlint . --deny-warnings && npx eslint . --max-warnings 0 && npm run type-check && npm test` | 확인함 |
| Nuxt | `npm create --yes nuxt@latest app -- --template minimal --no-install --packageManager npm --no-gitInit --no-modules` | `npm run lint -- --max-warnings 0 && npx nuxt typecheck && npm test` | 확인함 |
| FastAPI | `uv init --name <영문 이름>` | `uv run ruff check . && uv run mypy . && uv run python -m pytest` | 확인함 |
| Spring Boot | 아래 Spring Boot 줄의 `curl` 명령 | `./gradlew check` | 확인함(Ubuntu 컨테이너, Java 21) |
| 화면과 서버를 함께 씀 | `web` 과 `api` 폴더에서 각각 만든다. | `(cd web && <화면의 검사 명령>) && (cd api && <서버의 검사 명령>)` | React 와 FastAPI 로 확인함 |

React, Next, Vue, Nuxt 는 모두 `package.json` 의 `scripts` 에 `"test": "vitest run"` 을 둔다. 만든 뒤 더할 것은 아래와 같다.

- React: 린트(oxlint)는 들어 있고 시험 도구는 없다. `npm install -D vitest jsdom @testing-library/react @testing-library/dom` 으로 시험 도구를 더한다. 화면을 그리는 시험 파일의 첫 줄에는 `// @vitest-environment jsdom` 을 적는다.
- Next: 린트(ESLint)는 들어 있고 시험 도구는 없다. `npm install -D vitest @vitejs/plugin-react jsdom @testing-library/react @testing-library/dom @types/node@24` 로 더하고, `vitest.config.mts` 에 `plugins: [react()]`, `test: { environment: 'jsdom' }`, `resolve: { tsconfigPaths: true }` 를 둔다. `npx next typegen` 은 타입 검사에 필요한 파일을 만든다. `@types/node` 를 함께 올리는 것은, 생성된 프로젝트에 든 20 버전을 Vitest 5 가 지원하지 않기 때문이다.
- Vue: 린트(oxlint, ESLint)와 Vitest 가 들어 있다. `npm run lint` 는 `--fix` 가 들어 있어 파일을 고치므로 검사 명령에 쓰지 않는다. `test:unit` 은 감시 모드로 실행되므로 `test` 를 따로 더한다.
- Nuxt: 린트와 시험 도구가 모두 없다. `npm install -D @nuxt/eslint eslint typescript @nuxt/test-utils vitest @vue/test-utils happy-dom vue-tsc` 로 더한다. `nuxt.config.ts` 의 `modules` 에 `'@nuxt/eslint'` 와 `'@nuxt/test-utils/module'` 을 넣는다. `eslint.config.mjs` 에는 `import withNuxt from './.nuxt/eslint.config.mjs'` 와 `export default withNuxt()` 를 적는다. `vitest.config.ts` 는 `@nuxt/test-utils/config` 의 `defineVitestConfig` 로 `test: { environment: 'nuxt' }` 를 둔다. `scripts` 의 `lint` 는 `nuxt prepare && eslint .` 로 둔다. 그래야 새로 받은 저장소에서도 `.nuxt` 폴더의 설정을 만든 뒤에 린트를 실행한다.
- FastAPI: `add` 로 준비한 폴더에서 바로 만들어도 된다. `uv init` 은 폴더 이름을 프로젝트 이름으로 쓰는데, 한글 이름은 쓸 수 없어 종료 코드 2 로 멈춘다. 그래서 언제나 `uv init --name <영문 이름>` 으로 이름을 정한다. `uv add 'fastapi[standard]'` 와 `uv add --dev ruff mypy pytest httpx` 로 도구를 더한다. 시험은 `uv run python -m pytest` 로 실행한다. `uv run pytest` 는 프로젝트 폴더의 `main.py` 를 찾지 못한다.
- Spring Boot: `curl -sS https://start.spring.io/starter.tgz -d type=gradle-project -d dependencies=web -d name=<영문 이름> -d artifactId=<영문 이름> -d javaVersion=<PC 의 Java 버전> -d baseDir=app | tar -xzf -` 로 만든다. 시험 도구(JUnit)는 들어 있고 린트는 없다. `build.gradle` 의 `plugins` 에 `id 'checkstyle'` 을 더하고, 끝에 `checkstyle { maxWarnings = 0 }` 을 적고, 검사할 규칙을 `config/checkstyle/checkstyle.xml` 에 둔다. 규칙은 `UnusedImports`, `AvoidStarImport`, `NeedBraces` 처럼 적은 수로 시작한다. `javaVersion` 이 PC 에 설치된 Java 와 다르면 Gradle 이 Java 를 찾지 못해 멈춘다. macOS 와 Maven 에서는 실행해 보지 않음. 공식 문서는 https://docs.gradle.org/current/userguide/checkstyle_plugin.html 과 https://docs.spring.io/spring-boot/system-requirements.html 이다.

그 밖의 프레임워크도 같은 기준으로 설정한다. 린트, 타입 검사, 시험을 `&&` 로 이은 명령을 만들고, 일부러 틀린 코드를 넣어 실패하는지 본 뒤에 등록한다.

## 검증 단계
커밋할 때는 아무 검사도 실행하지 않는다. 검증 단계에서 커밋한 뒤 `python3 ~/.claude/helpers/devkit.py check` 를 실행한다. 등록한 검사 명령과 정본 검사가 함께 실행되고, 통과하면 그 커밋이 통과 기록에 적힌다. 올릴 때의 검사가 git 에 등록된 PC 에서는, 통과 기록이 있는 커밋은 다시 검사하지 않고 기록이 없는 커밋만 올릴 때 검사한다.
- 검사 명령은 작업 폴더에서 실행된다. 그래서 통과 기록이 없는 커밋을 올릴 때 커밋하지 않은 변경이 있으면 검사하지 않고 올리지 않는다. 함께 올릴 변경이면 커밋하고, 아니면 `git stash` 로 치운 뒤 `check` 를 실행하고 다시 올린다.
- 올릴 때 실행한 검사 명령이 추적하는 파일을 고치면, 검사를 통과해도 올리지 않고 멈춘다. 올리는 커밋에는 고쳐진 내용이 없기 때문이다. 고쳐진 것을 확인해서 커밋한 뒤 다시 올린다.
- 올릴 때의 검사는 틀린 커밋을 모두 막지 못한다. 지금 작업 중이 아닌 가지(`--all` 로 함께 올리는 가지도 같다)와 실행할 수 없는 검사 명령은 알리기만 하고 올린다. 태그는 알리지 않고 올리고, 커밋 여러 개를 한꺼번에 올리면 맨 끝 커밋만 검사한다. 그래서 올리기 전에 가지마다 `check` 를 실행한다.
- 커밋하지 않은 변경이 있으면 통과해도 기록하지 않는다. git 에 넣지 않은 새 파일은 변경으로 보지 않으므로, 새 파일을 빠뜨리지 않았는지 `git status` 로 확인한다.
- 검사가 실패하면 고치고 커밋한 뒤 다시 실행한다. `git push --no-verify` 로 건너뛰지 않는다.
- 등록한 검사 명령이 없다고 나오면 앞 절대로 설정하고 등록한 뒤 다시 실행한다. 검사 명령을 실행하지 못했다고 나오면(종료 코드 4) 빠진 프로그램을 확인한다.
- 검사 명령과 통과 기록은 저장소에 넣지 않고 그 PC 의 `.git` 안에 둔다. 저장소에 든 명령이 저절로 실행되면, 받은 저장소의 코드가 허락 없이 실행되기 때문이다.

## 끝내는 방법
poteto-mode 는 모든 절차의 끝에서 PR 을 연다. PR 까지 열지는 프로젝트마다 정하고, 그 답은 그 PC 의 git 설정에만 있다. `check` 가 통과하면 출력에 「끝내는 방법」 한 줄이 나오므로, 플레이북이 PR 을 열라고 해도 그 줄을 따른다. `status` 로도 볼 수 있다.

| 경우 | 끝내는 방법 |
|---|---|
| PR 까지 여는 프로젝트이고 원격 저장소와 `gh` 가 있음 | 작업 가지를 올리고 PR 을 연다. |
| PR 까지 여는 프로젝트인데 `gh` 가 없음 | 작업 가지만 올리고, PR 을 여는 주소와 `gh` 를 설치하는 방법을 사용자에게 알린다. |
| PR 까지 여는 프로젝트인데 `gh` 에 로그인하지 않음 | 도구는 `gh` 가 있는지만 보므로 PR 을 열라고 나온다. PR 을 여는 단계가 실패하면 작업 가지만 올렸다고 사용자에게 알리고 `gh auth login` 을 안내한다. |
| PR 까지 여는 프로젝트인데 원격 저장소가 없음 | 커밋하고 결과를 보고한다. |
| 커밋까지만 하는 프로젝트, 정해 두지 않은 프로젝트 | 커밋하고 결과를 보고한다. 올리기와 PR 은 사용자가 직접 한다. |

- 어느 경우에도 기본 가지에는 직접 올리지 않는다.
- 사용자가 바꾸자고 하면 `python3 ~/.claude/helpers/devkit.py pr on` 이나 `pr off` 로 바꾼다. 스스로 바꾸지 않는다.

## `.handoff` 폴더
작업목록, 핸드오프 문서, 자료는 그 PC 에서 작업을 이어 가는 데 쓰는 것이라 git 에 넣지 않는다. git 에 남기는 작업 기록은 정본뿐이다.
- `git add` 를 할 때 `.handoff` 가 함께 들어가지 않게 한다. `.handoff` 가 `git status` 에 보이면, `git rev-parse --git-path info/exclude` 가 알려 주는 파일에 `.handoff/` 줄을 더해 그 저장소에서만 가린다. 그래도 보이면 저장소의 `.gitignore` 가 다시 포함시키는 것이므로, `.gitignore` 의 맨 끝에 같은 줄을 더할지 사용자에게 묻는다.
- git 전역 무시 설정으로는 가리지 않는다. 모든 저장소에 적용되어, 이미 `.handoff` 를 git 에 넣어 쓰는 저장소에서 새 문서가 말없이 빠지기 때문이다.
- 이미 git 에 든 `.handoff` 를 빼는 일은 사용자가 시켰을 때만 한다.

## `/deslop` 을 건너뛰는 이유
pstack 은 커밋 전에 `/deslop` 을 부르라고 하지만, 그 스킬이 든 `cursor-team-kit` 플러그인은 Cursor 용 목록에만 있어 Claude Code 에서는 설치할 수 없다. 이 단계만 건너뛰고 나머지 절차는 그대로 한다.
