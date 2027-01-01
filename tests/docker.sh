#!/bin/bash
# 새 Ubuntu 컨테이너에서 처음 쓰는 사용자처럼 npx 로 설치한다. 미리 필요한 프로그램을 설치기가 실제로 설치하고, 이어서 확인과 시험, 되돌리기를 실행한다.
# 사용법: bash tests/docker.sh [이미지, 기본 ubuntu:24.04] [full|install]
#   full: 설치한 뒤 진짜 claude 로 끝까지 실행하는 e2e.py 와 test_install.py, test_cli.py 도 실행한다
#   install: 설치, 확인, 되돌리기까지만 한다
# 커밋한 내용(HEAD)을 npm 이 묶은 파일 하나로 넘긴다. 컨테이너는 끝나면 지워진다. 인터넷이 필요하고 모델은 부르지 않는다.
set -euo pipefail
IMAGE=${1:-ubuntu:24.04}; MODE=${2:-full}
ROOT=$(cd "$(dirname "$0")/.." && pwd)
SHARE=$(mktemp -d "${TMPDIR:-/tmp}/devkit-docker.XXXXXX")
mkdir "$SHARE/repo"
git -C "$ROOT" archive HEAD | tar -x -C "$SHARE/repo"
(cd "$SHARE/repo" && npm_config_cache="$SHARE/npm" npm pack --silent --pack-destination "$SHARE" >/dev/null)
mv "$SHARE"/*.tgz "$SHARE/package.tgz"
chmod -R a+rX "$SHARE"

exec docker run --rm -i -v "$SHARE:/share:ro" -e MODE="$MODE" "$IMAGE" bash -s <<'INSIDE'
set -uo pipefail
export DEBIAN_FRONTEND=noninteractive
. /etc/os-release; echo "== $PRETTY_NAME $(uname -m)"
fail=0
check() { if [ "$2" = 0 ]; then echo "  PASS $1"; else echo "  FAIL $1"; fail=1; fi; }

# 사용자가 먼저 갖추는 것은 Node 하나다. 나머지는 설치기가 설치한다. sudo 는 암호를 묻지 않게 해 둔다
{ apt-get update -qq && apt-get install -y -qq sudo curl ca-certificates && curl -fsSL https://deb.nodesource.com/setup_22.x | bash - && apt-get install -y -qq nodejs; } >/tmp/log 2>&1 \
  || { tail -20 /tmp/log; exit 1; }
useradd -m -s /bin/bash dev
echo 'dev ALL=(ALL) NOPASSWD:ALL' > /etc/sudoers.d/dev
as_dev() { runuser -l dev -c "$1"; }
NPX='npx --yes file:/share/package.tgz'
as_dev 'for p in python3 git gh claude; do command -v $p || echo "$p 없음"; done; node --version'

# nodejs 패키지가 python3 도 함께 설치한다. 24.04 의 것은 3.12 라서 그대로 쓰고, 22.04 의 것은 3.10 이라 설치기가 멈춘다
want=$(as_dev 'python3 -c "import sys; print(int(sys.version_info < (3, 11)))"')
echo "== 옵션 없이 실행하면 설치 명령만 보인다"
as_dev "$NPX </dev/null" 2>&1 | sed 's/^/    | /'; [ "${PIPESTATUS[0]}" = "$want" ]; check "Python 이 3.11 이상이면 종료 코드 0, 아니면 1 (이번에는 $want)" $?

echo "== --install-programs"
as_dev "$NPX --install-programs </dev/null" >/tmp/install 2>&1; code=$?
grep -vE '^(Get|Hit|Ign|Fetched|Selecting|Preparing|Unpacking|Setting up|Processing|\(Reading|debconf|invoke-rc|After this|Need to get|  [a-z0-9.+-]+( |$))' /tmp/install | sed 's/^/    | /'
check "설치가 끝남" $code
as_dev 'python3 -c "import sys; assert sys.version_info >= (3, 11)" || python3.11 --version'; check "Python 3.11 이상" $?
as_dev '~/.local/bin/claude --version'; check "Claude Code" $?
as_dev 'gh --version | head -1; gh --version >/dev/null'; check "gh" $?
as_dev 'git --version; [ "$(printf "%s\n" 2.54 "$(git --version | cut -d" " -f3)" | sort -V | head -1)" = 2.54 ]'; check "git 2.54 이상" $?
for command in status verify ""; do
  echo "== ${command:-다시 설치}"
  as_dev "$NPX $command </dev/null" >/tmp/out 2>&1; code=$?
  sed 's/^/    | /' /tmp/out; check "${command:-다시 설치} 종료 코드 0" $code
done
grep -q '바꾼 것이 없습니다' /tmp/out; check "두 번째 설치는 바꾼 것이 없다" $?

echo "== 올릴 때의 검사"
as_dev '
git config --global user.name t; git config --global user.email t@example.com
git init -q --bare ~/remote.git; git init -q -b main ~/repo; cd ~/repo; git remote add origin ~/remote.git
echo 틀림 > a.txt; git add -A; git commit -qm "틀린 커밋"
$(command -v python3.11 || echo python3) ~/.claude/helpers/devkit.py register -- "grep -q 맞음 a.txt"'
as_dev 'cd ~/repo && git push origin main'; [ $? != 0 ]; check "틀린 커밋은 올라가지 않는다" $?

echo "== remove"
as_dev "$NPX remove </dev/null" 2>&1 | sed 's/^/    | /'; check "remove 종료 코드 0" "${PIPESTATUS[0]}"
as_dev 'cat ~/.gitconfig; ! grep -q devkit ~/.gitconfig'; check "git 전역 설정에서 등록이 빠졌다" $?
as_dev 'cd ~/repo && git push origin main'; check "되돌린 뒤에는 막지 않는다" $?

if [ "$MODE" = full ]; then
  PY=$(as_dev 'command -v python3.11 || command -v python3')
  as_dev "cp -R /share/repo ~/package && mkdir ~/work && export PATH=\$HOME/.local/bin:\$PATH && $PY -B ~/package/tests/e2e.py ~/package ~/work"; check "e2e.py" $?
  for file in test_install test_cli; do as_dev "export PATH=\$HOME/.local/bin:\$PATH && $PY -B ~/package/tests/$file.py" 2>&1 | tail -40; check "$file.py" "${PIPESTATUS[0]}"; done
fi
echo "== 컨테이너 결과: $([ $fail = 0 ] && echo 통과 || echo 실패)"
exit $fail
INSIDE
