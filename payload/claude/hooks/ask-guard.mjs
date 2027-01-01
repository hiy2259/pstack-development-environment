#!/usr/bin/env node
/**
 * PreToolUse(AskUserQuestion) 가드 — ~/.claude/rules/interview.md 의 질문 규칙을 질문이 사용자에게 보이기 전에 검사한다.
 *
 * 사전 설명(질문 의도, 선택지마다의 (추천)·선택지 근거·장점·리스크)은 AskUserQuestion 을 부르기 바로 앞의 대화 글에 쓰고,
 * 질문 창에는 되풀이하지 않는다(2026-11-26 사용자 요청: 「질문 부분에 질문만 주세요」). 훅은 도구 입력(tool_input)만 본다.
 * Claude Code 는 PreToolUse 훅이 끝난 뒤에야 이번 메시지를 세션 기록에 쓰고 훅 입력에도 대화 글이 없어서, 대화 글에 설명을
 * 썼는지는 볼 수 없다.
 *
 *  1. 질문은 한 번에 하나만 묻는다. questions 는 하나여야 한다. 질문 칸에서는 「질문:」, 「질문 1:」, 「추가 질문:」, 「첫째 질문:」,
 *     「첫 번째 질문:」, 「1번째 질문:」, 「Q:」, 「Q1:」처럼 시작하는 줄을 질문 줄로 세어 둘 이상이면 막는다. 「질문 2:」, 「추가 질문:」,
 *     「둘째 질문:」, 「두 번째 질문:」, 「2번째 질문:」, 「Q2:」처럼 둘째 이상을 가리키는 줄은 하나만 있어도 그 앞에 다른 글이 있으면
 *     막는다. 그 줄이 질문 칸의 첫 내용 줄이면 한 번에 하나씩 물으며 번호를 단 질문으로 보고 받는다.
 *  2. 질문 칸에는 질문만, header 에는 질문을 가리키는 짧은 이름만 쓴다. 둘 다 사전 설명 꼬리표가 없어야 하고, 질문 칸은 QUESTION_MAX 자를 넘지 않아야 한다.
 *  3. 선택지 칸에도 사전 설명을 쓰지 않는다. label 과 description 에는 꼬리표가 없어야 하고, description 은 줄바꿈 글자(\n, \r,
 *     U+2028, U+2029)가 없는 한 줄로 DESCRIPTION_MAX 자 안이어야 한다. preview 는 구조나 화면 그림을 견주는 칸이라 길이는 보지
 *     않고 꼬리표만 본다. 그림 안의 「질문:」 줄은 막지 않는다. 질문 창 그림의 「장점: …」처럼 쌍점 뒤 같은 줄에 자리표시(…, ...,
 *     「…」, 「...」)만 둔 꼬리표도 세지 않는다. 쌍점 뒤와 자리표시 뒤에는 굵은 글씨 표시(**, __)가 붙어도 되고(「**장점:** …」),
 *     줄 끝은 \n(바로 앞의 \r 은 받는다)과 글 끝으로 본다. 화면은 \r, U+2028, U+2029 를 U+FFFD 로 바꿔 한 줄로 그리므로
 *     이 글자들은 줄 끝으로 보지 않는다.
 *  4. 선택지 밖의 답은 도구가 맨 끝에 붙이는 「기타」(Other) 칸에서 사용자가 질문 창 안에 바로 적는다. 「직접 입력」처럼 답을
 *     적게 하려는 이름만 있는 선택지는 고를 수만 있고 적을 칸이 없어서 막는다(2026-11-26 에 두게 했다가 사용자가 11-30 에 되돌림).
 *     그런 선택지를 뺀 고를 선택지는 2개부터 받는다. 상한 4개는 도구 규격(options 2~4개)이 지키므로 훅은 보지 않는다.
 *     예외: preview 를 단 단일 선택 질문에는 도구가 「기타」 줄을 그리지 않는다(2026-11-30 사용자 시험, Claude Code 2.1.332).
 *     그런 질문만 맨 끝 「직접 입력」 하나를 요구하고, 그 한 칸이 도구의 4칸을 쓰므로 고를 선택지는 2~3개로 본다.
 *  5. 선택지 label 은 나온 차례대로 「가. 」, 「나. 」, 「다. 」… 기호로 시작한다(2026-11-30 사용자 결정). 기호 없이 받는 label 은
 *     preview 단일 선택 질문의 맨 끝 「직접 입력」과 그 PC 의 개인 설정에 적은 낱말 답이다. 낱말 답은 기호 차례에서 빼고 고를 선택지
 *     수에는 넣는다. 개인 설정은 훅 옆의 ask-guard.local.json 이고 모양은 {"wordLabels": ["낱말", …]} 이다. 설치기가 넣지 않는
 *     파일이라 없는 것이 보통이고, 읽지 못하거나 모양이 틀리면 낱말 답 없이 검사하고 그 까닭을 알린다.
 *     적을 칸 없는 선택지는 기호 차례에서 빼므로, 맨 끝에 두었거나 기호 없이 쓴 것은 4번대로 지워도
 *     다른 label 의 기호가 틀어지지 않는다. 「나. 기타」처럼 기호를 달고 가운데에 둔 것은 빼라는 줄과 함께 뒤 label 의 기호를
 *     당겨 고쳐 쓰라는 줄을 받는다. 사전 설명에 이미 그 기호가 나갔으므로 어느 쪽으로 고쳐도 설명과 어긋나, 한 번에 모두 알린다.
 *     기호 label 이 모두 「가. 」 모양이고 기호 모음도 맞는데 차례만 섞였으면 label 마다 고쳐 쓸 label 을 보이지 않고, label 은 그대로
 *     두고 선택지를 기호 차례로 옮기라는 안내 하나만 준다. 그런 질문은 대부분 도구 설명대로 추천 선택지를 맨 앞으로 옮기면서 원래
 *     기호(「나. …(추천)」)를 그대로 쓴 것이었다(2026-12-02 재생). 이미 사전 설명에 나간 기호를 바꾸게 하면 두 기호가 어긋난다.
 *  7. 질문 칸, label, description 에 AI 가 지은 코드(영문 1~4자와 숫자로 된 D14·R2-13·eval-8, 자음 기호 ㄱ·ㅈ-1)를 뜻풀이 없이
 *     쓰면 막는다. 사용자가 뜻을 되묻는 일이 되풀이되었다(2026-11-11 「빈자리 G1~G8(…, ㅇ 검사 표본, …)」 질문에 답한
 *     직후 「ㅈ이라는 자음만 사용한게 무슨 뜻인가요?」). 영문 코드는 코드 바로 뒤 풀이(괄호, 쌍점, 낫표, 「곧」·「즉」)와 한글 이름 바로
 *     뒤 괄호(「흐름을 앱이 돌리는 결정(D14)」)를 받는다. 자음 기호는 사용자가 되물은 모양이 「ㅈ(멈춤 물음 형식)」이었으므로 이름 바로
 *     뒤 괄호만 받는다. 「DSN-01~08」, 「DOC-20·21」처럼 숫자만 쓴 묶음 끝은 앞 코드와 같은 접두의 코드로 읽는다. 질문 창은 한 화면이라
 *     뜻을 보인 코드(바로 뒤 풀이, 코드만 담은 이름 뒤 괄호)는 다른 칸에서도 받는다. 질문 칸 맨 앞 번호(「N76.」), 짧은 근거
 *     괄호(「(결정 H389 참고)」처럼 한글 네 자까지), 낫표 글 안, 백틱 안, 널리 쓰는 표기는 사용자가 받아 온 표기라 받지만 뜻을 보이지
 *     않으므로 그 자리만 받는다. header 는 12자라 풀이를 붙일 자리가 없고, preview 는 그림 칸이라 보지 않는다. 판정은 지난 질문
 *     968개로 고른 시안에서 시작해 검증(2026-12-05)에서 나온 결함을 고친 것이다.
 *
 * 알려진 한계: 대화 글에 사전 설명을 실제로 썼는지, 그 글이 생각(thinking) 블록이 아니라 화면에 보이는 글인지는 보지 못한다.
 *   다른 글자로 쓴 꼬리표(「질문의도:」, 「의도:」, 「추천 근거:」, 「위험:」, 「[추천]:」, 영어 꼬리표, 쌍점 앞에 전각 빈칸을 넣은 꼬리표 등)는 알아보지 못하므로, 그런
 *   꼬리표나 꼬리표 없이 줄글로 되풀이한 설명은 질문 칸과 description 이 길이 상한에 걸릴 때만 막는다. 꼬리표 이름을 따옴표로
 *   언급만 해도(질문 칸의 「「장점:」 줄을 없앨까요?」) 꼬리표로 보고 막고, 「낮은 리스크: 단계적 적용」처럼 이름 안에 꼬리표
 *   낱말과 쌍점이 든 label 도 막는다. 인용한 「질문:」이나 「Q:」 줄도 질문 줄로 세므로 인용 줄이 둘이면 막는다. 꼬리표 없이
 *   쓰거나 위 1번의 모양이 아닌 표기(「다음 질문:」, 「2번 질문:」, 「질문 A:」, 「Q2.」, 「[질문 2]」, 전각 숫자 등)로 쓴 둘째
 *   질문 줄과 한 문장에 이어 쓴 질문 둘은 알아보지 못한다. U+0085 같은 다른 줄바꿈 글자도 줄바꿈으로 보지 않는다. preview 는 길이를 보지
 *   않으므로 꼬리표 없이 줄글로 쓴 설명은 길이와 상관없이 통과한다. preview 의 설정 파일 그림에 있는 「권장: on」 같은 키도
 *   꼬리표로 보고 막는다. 질문 창 그림이라도 자리표시 뒤 같은 줄에 상자 테두리(│)를 그리거나 「(내용)」, 「<설명>」, 「___」, 「… …」 같은 다른 자리표시를 두면 꼬리표로 센다.
 *   \r, U+2028, U+2029 로 줄을 나눈 질문 창 그림도 화면에서는 한 줄로 이어지므로 자리표시 줄로 보지 않고 꼬리표로 세어 막는다.
 *   답을 적게 하려는 선택지는 WRITE_IN_LABELS 에 든 이름만 알아본다. 「직접 답하기」, 「직접입력」처럼 표에 없는 이름은 통과하고,
 *   고를 대상이 정말 「기타」인 분류 선택지는 막는다. 기호 머리는 한글 한 글자 뒤의 . 이나 ), 또는 괄호로 싼 한글 한 글자(「(가)」)로 보므로,
 *   「예) 건물」, 「(예) 건물」처럼 이름이 그 모양으로 시작하는 label 은 고쳐 쓸 label 을 보일 때 그 머리를 떼어 보인다(「(가)(나)만」처럼
 *   괄호 글자가 바로 이어지면 떼지 않는다). 거꾸로 「1.」, 「①」, 「A.」 같은 다른 머리는 떼지 않아 「가. 1. 왼쪽」처럼 머리가 겹친
 *   label 을 보인다. 숫자 머리를 떼면 「1.5배 확대」 같은 이름이 망가질 수 있고, 지난 질문에서 이런 머리는 드물었다.
 *   7번은 동그라미 숫자(①), 「다-1」 같은 한글-숫자, 「결정 65」, 「29-14」처럼 숫자만 쓴 번호, 「verify-3」처럼 영문 다섯 자
 *   이상의 접두를 단 번호는 보지 않는다. 동그라미 숫자는 앱 화면에 이름과 함께 보이는 단계 번호로도 쓰여서 이름 목록 없이는 가를 수 없고,
 *   한글-숫자는 지난 질문에서 막을 것이 없었다. 「결정 H282는 「…」였고」처럼 떨어진 곳의 풀이, 「(K9, 폴더를 옮긴 경우)」처럼 괄호 안
 *   쉼표 뒤 풀이, 쉼표 없이 물음으로 이어진 쌍점 풀이는 알아보지 못해 막는다. 코드 자체를 말하는 글(「커밋 기호 ㄱ·ㄴ·ㄷ 를
 *   바꿀까요」), 한국어 문법의 자음(「ㄹ 받침」, 「ㄱ~ㅎ 순서」), 널리 쓰는 표기 목록에 없는 S3, M1, Q1, H100, F12, P0 도 막는다.
 *   거꾸로 그 자리만 받는 코드(근거 괄호, 맨 앞 번호, 낫표 글 안, 백틱 안)는 뜻이 없어도 통과한다. 「utf-8, 2 바이트」의 2 는
 *   묶음 끝 숫자로 읽혀 utf-2 로 막히고, 맨 앞 번호 뒤 쌍점 풀이와 「D14(수정)」처럼 한글 두세 자뿐인 괄호는 풀이로 받아 다른 칸까지 푼다.
 *
 * 어기면 permissionDecision "deny" 로 막고 고칠 것을 모델에게 돌려준다. 훅 입력이 깨졌거나(tool_name 이 없는 것 포함)
 * 훅 안에서 오류가 나면 막는다. 시간 초과처럼 훅 밖에서 생긴 실패는 settings.json 등록의 onFailure "block" 이 막는다.
 * 끄기: 사용자가 ASK_GUARD_OFF=1 환경 변수로 Claude Code 를 띄운다. (모델은 끄지 않는다.)
 * 시험: 이 설치기의 저장소에서 node --test tests/hooks/ask-guard.test.mjs (설치되지 않는다)
 */
import fs from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";

const RULE = "~/.claude/rules/interview.md";
// 고를 수만 있고 적을 칸이 없는 선택지 이름. 선택지 밖의 답은 도구가 붙이는 「기타」 칸이 받는다.
const WRITE_IN_LABELS = ["직접 입력", "기타", "Other", "직접 작성", "직접 쓰기"];
const FREE_LABEL = "직접 입력";
const LOCAL = fileURLToPath(new URL("ask-guard.local.json", import.meta.url));
const SYMBOLS = "가나다라마바사아자차카타파하";
export const QUESTION_MAX = 300;
export const DESCRIPTION_MAX = 200;
// 지난 질문 가운데 「질문:」 줄이 없는 질문 칸 808개는 중앙값 109자, 90%가 184자 안이었고, description 2328개는 99%가 180자 안이었다.

// 빈칸을 받는 자리가 겹치면 빈칸이 긴 줄에서 검사 시간이 제곱으로 는다(2026-11-26 관문 검증). 굵은 글씨 뒤에만 빈칸을 다시 받는다.
const EXPLAIN = /(?<![가-힣])(질문 의도|선택지 근거|추천 까닭|추천 이유|\(추천\)|추천|권장|장점|단점|리스크)[ \t]*(?:(?:\*\*|__)[ \t]*)?[:：]/g;
const QUESTION_LINE = /^[ \t>*_-]*(?:(?:추가|(?:첫|둘|셋|넷|다섯|여섯|일곱|여덟|아홉|열)째|(?:첫|두|세|네|다섯|여섯|일곱|여덟|아홉|열)[ \t]*번째|\d+[ \t]*번째)[ \t]*질문|(?:질문|[Qq])(?:[ \t]*\d+)?)[ \t]*(?:(?:\*\*|__)[ \t]*)?[:：]/gm;
const SECOND_QUESTION = /^[ \t>*_-]*(?:(?:추가|(?:둘|셋|넷|다섯|여섯|일곱|여덟|아홉|열)째|(?:두|세|네|다섯|여섯|일곱|여덟|아홉|열)[ \t]*번째|(?:[2-9]|\d{2,})[ \t]*번째)[ \t]*질문|(?:질문|[Qq])[ \t]*(?:[2-9]|\d{2,}))[ \t]*(?:(?:\*\*|__)[ \t]*)?[:：]/m;
// 줄 끝까지 훑지 않고 꼬리표 매치 끝에서 sticky 로 본다. 줄바꿈 없이 꼬리표를 수만 번 이은 preview 에서 시간이 제곱으로 늘지 않게 하려는 것이다.
const PLACEHOLDER_REST = /[ \t]*(?:(?:\*\*|__)[ \t]*)?(?:…+|\.{3,}|「(?:…+|\.{3,})」)(?:\*\*|__)?[ \t]*(?:\r?\n|$)/y;
const SYMBOL_HEAD = /^(?:[가-힣][.)]|\([가-힣]\)(?!\())[ \t]*/;
const GOOD_HEAD = /^([가-힣])\. /;
const MARKS = /(?:[ \t]*\((?:추천|기본값|recommended)\))+$/i;
const howTo = (words) => `질문 칸에는 질문만 ${QUESTION_MAX}자 안으로 쓴다(대화 글을 보지 않아도 무엇을 고르는지 알 수 있게 대상의 이름을 넣는다). 질문 의도와 선택지마다의 (추천)·선택지 근거·장점·리스크는 AskUserQuestion 을 부르기 바로 앞의 대화 글에 쓰고 질문 창에는 되풀이하지 않는다. 선택지에는 label 과 한 줄짜리 짧은 description 만 두고(구조나 화면 그림이 필요하면 preview), 고를 선택지를 2~4개 둔다. 선택지 밖의 답은 도구가 맨 끝에 붙이는 「기타」 칸에서 받으므로 「직접 입력」 같은 선택지를 따로 두지 않는다. 다만 preview 를 단 단일 선택 질문에는 도구가 「기타」 칸을 붙이지 않으므로 고를 선택지 2~3개 뒤 맨 끝에 「직접 입력」 선택지를 둔다. 선택지 label 은 나온 차례대로 「가. 」, 「나. 」, 「다. 」, 「라. 」 기호로 시작하고, preview 질문 맨 끝 「직접 입력」${words.size ? `과 이 PC 의 개인 설정에 적은 낱말 답(${[...words].map((w) => `「${w}」`).join(", ")})` : ""}에만 기호를 붙이지 않는다. 질문 칸과 선택지에 번호나 코드(D14, N1 같은 것)를 쓰면 코드 바로 뒤 괄호에 뜻을 적거나 뜻을 먼저 쓰고 코드는 이름 바로 뒤 괄호에 두며(괄호에 함께 적는 낱말은 한글 네 자까지), 자음 기호(ㅈ 같은 것)는 뜻을 먼저 쓰고 이름 바로 뒤 괄호에 기호만 둔다. 코드 없이 뜻이 통하면 코드를 쓰지 않는다`;

const placeholderAfter = (s, at) => {
  PLACEHOLDER_REST.lastIndex = at;
  return PLACEHOLDER_REST.test(s);
};
export const explainTags = (text, { skipPlaceholder = false } = {}) => {
  const s = String(text ?? "");
  const found = [...s.matchAll(EXPLAIN)].filter((m) => !(skipPlaceholder && placeholderAfter(s, m.index + m[0].length)));
  return [...new Set(found.map((m) => m[1]))];
};
const nameKey = (label) => label.replace(SYMBOL_HEAD, "").replace(MARKS, "").trim().toLowerCase();
const WRITE_IN = new Set(WRITE_IN_LABELS.map(nameKey));
const kindOf = (label, isLast, previewSingle, words) =>
  previewSingle && isLast && label === FREE_LABEL ? "free"
    : WRITE_IN.has(nameKey(label)) ? "writeIn"
    : words.has(label.replace(MARKS, "").trim()) ? "word"
    : "symbol";
const shown = (label) => (label.length > 80 ? `${label.slice(0, 80)}…` : label);
const tagList = (tags) => tags.map((t) => `「${t}:」`).join(", ");

// 지난 기록의 대문자 X1, V1, O2 와 가설 번호 H1~H3 은 AI 가 지은 코드였으므로, 소문자로 쓰는 표기는 KNOWN_CS 에 두어 소문자만 받는다.
// S3, M1, Q1, H100, F12, P0 도 지난 기록에서 AI 코드로 쓰였으므로 어느 목록에도 넣지 않는다.
const KNOWN = /^(?:h26[45]|gpt-?\d.*|utf-?(?:8|16|32)|md5|sha-?\d+|aes-?\d+|es\d+|ipv[46]|mp[34]|arm64|amd64|x86-64|base64|cp949|win\d+|ie\d+|css\d|html5|ec2|tls\d.*|http\d|oauth\d|top-?\d+|a4|k8s|iso-?\d+|rfc-?\d+|pep-?\d+|node\d+|vue\d|log4j|co2|pm2\.5)$/i;
const KNOWN_CS = /^(?:h[1-6]|p\d\d|v\d.*|x\d+|o\d|e2e|i18n|l10n|a11y)$/;
const TICK = /`[^`\n]*`/g;
const CODE_JOIN = /[ \t]*(~|〜|·|,|、|\/|와|과|및)[ \t]*/y;
// 「DSN-01~08」, 「DOC-20·21」처럼 숫자만 쓴 묶음 끝. 「D14, 15번」, 「K9, 2026-11-30」처럼 뒤에 글자가 붙은 숫자는 묶음 끝으로 보지 않는다.
const CODE_TAIL = /[ \t]*[~〜·,][ \t]*(\d{1,4})(?![0-9A-Za-z_가-힣-]|[.:]\d)/y;
// 질문 칸 맨 앞 번호와 질문 줄 번호(「**Q3:**」)는 QUESTION_LINE 처럼 줄 머리의 꾸밈 글자와 굵은 글씨 표시를 건너뛰고 본다.
const DECOR = " \t>*_-";
const LEAD_MARK = /[ \t]*(?:(?:\*\*|__)[ \t]*)?[.:：)]/y;
const Q_LINE_MARK = /[ \t]*(?:(?:\*\*|__)[ \t]*)?[:：]/y;
const MARK_ONLY = /^[ \t]*(?:추천|기본값|recommended|완료|진행|대기|보류|취소)[ \t]*$/i;
// 쌍점 풀이 조각이 끝나는 글자. 「.」은 「config.json」, 「2.5」처럼 영문이나 숫자가 바로 이어지지 않을 때만 끝으로 본다.
const SEGMENT_END = ",，、\n?？!！。)）」』";
const isBlank = (ch) => ch === " " || ch === "\t";
const isHangul = (ch) => ch >= "가" && ch <= "힣";
const isAlnum = (ch) => /[0-9A-Za-z]/.test(ch ?? "");
// 코드 끝 at 바로 뒤(빈칸 하나는 건너뜀)에 marks 가운데 한 글자가 있으면 그 자리
const markAt = (s, at, marks) => (marks.includes(s[at] || "\0") ? at : isBlank(s[at]) && marks.includes(s[at + 1] || "\0") ? at + 1 : -1);

// 코드나 코드 묶음 끝 바로 뒤의 풀이 모양
const AFTER_RULES = [
  // 「(추천)」, 「(기본값)」 같은 표시와 「(완료)」 같은 작업 상태는 뜻이 아니다.
  ["괄호 풀이", (v, at) => {
    const o = markAt(v.s, at, "(（");
    if (o < 0) return false;
    const [a, b] = v.paren.inner(o);
    return v.hangul([a, b]) >= 2 && !(b - a <= 20 && MARK_ONLY.test(v.s.slice(a, b)));
  }],
  // 「D14: 지킬까요?」, 「D14: 유지, D15: 삭제」처럼 물음이나 짧은 할 일을 단 것은 뜻이 아니다.
  ["쌍점 풀이", (v, at) => {
    const c = markAt(v.s, at, ":：=");
    if (c < 0) return false;
    const e = v.segmentEnd[c + 1];
    return v.hangul([c + 1, e]) >= 4 && v.s[e] !== "?" && v.s[e] !== "？";
  }],
  ["낫표 풀이", (v, at) => {
    const q = markAt(v.s, at, "「");
    return q >= 0 && v.cornerEnd[q + 1] < v.s.length && v.hangul([q + 1, v.cornerEnd[q + 1]]) > 0;
  }],
  ["곧·즉", (v, at) => {
    let p = v.skipBlank(at);
    if (v.s[p] === ",") p = v.skipBlank(p + 1);
    return (v.s[p] === "곧" || v.s[p] === "즉") && isBlank(v.s[p + 1]);
  }],
];

// 코드를 감싼 괄호가 한글 낱말 바로 뒤(빈칸 하나까지)에 붙어 있으면 그 괄호 안쪽 [시작, 닫는 자리]. 앞 낱말이 코드의 이름이다.
const namedParen = (v, c) => {
  const r = v.paren.around(c.start);
  if (r === null) return null;
  const o = r[0] - 1;
  return isHangul(v.s[o - 1] ?? "") || (isBlank(v.s[o - 1]) && isHangul(v.s[o - 2] ?? "")) ? r : null;
};
// 코드 하나를 받는 모양. shares 가 참인 모양은 코드의 뜻을 보이므로 같은 질문 창의 다른 자리에 나온 같은 코드도 받는다.
// 나머지는 뜻을 보이지 않으므로 그 자리만 받는다.
const GLOSS = {
  after: { shares: true, ok: (v, c) => v.after(c.end) || v.after(c.runEnd) },
  // 「흐름을 앱이 돌리는 결정(D14)」. 낱말을 함께 적은 「옮김(D14 수정)」은 코드를 가리킬 뿐 뜻을 보이지 않고,
  // 「…할까요(X3)?」처럼 괄호 바로 뒤가 물음표인 것은 질문에 번호를 단 것이다.
  namedCode: { shares: true, ok: (v, c) => {
    const r = namedParen(v, c);
    return r !== null && r[1] < v.s.length && v.hangul(r) === 0 && markAt(v.s, r[1] + 1, "?？") < 0;
  } },
  known: { shares: false, ok: (v, c) => c.kind.known(c.code) },
  lead: { shares: false, ok: (v, c) => {
    LEAD_MARK.lastIndex = c.end;
    return v.field === "question" && c.start === v.lead && LEAD_MARK.test(v.s);
  } },
  // 「Q2:」처럼 질문 줄을 여는 번호는 1번 검사가 본다.
  questionLine: { shares: false, ok: (v, c) => {
    Q_LINE_MARK.lastIndex = c.end;
    return v.field === "question" && /^[Qq]\d+$/.test(c.code) && v.lineHead[c.start] === c.start && Q_LINE_MARK.test(v.s);
  } },
  // 사용자가 받아 온 짧은 근거 표기(「(결정 H389 참고)」). 괄호 안 한글은 네 자까지다.
  cite: { shares: false, ok: (v, c) => {
    const r = v.paren.around(c.start);
    return r !== null && v.hangul(r) <= 4;
  } },
  namedCite: { shares: false, ok: (v, c) => {
    const r = namedParen(v, c);
    return r !== null && v.hangul(r) <= 4;
  } },
  quoted: { shares: false, ok: (v, c) => {
    const r = v.corner.around(c.start);
    return r !== null && v.hangul(r) >= 2;
  } },
};
// rules 는 받는 모양을 뜻을 보이는 것부터 본다. fix 는 막을 때 알리는 고치는 법이다.
const CODE_KINDS = [
  {
    name: "영문 코드",
    pattern: /(?<![A-Za-z0-9_.\/\\@#$%:-])[A-Za-z]{1,4}-?\d{1,4}(?:[-.]\d{1,4})*[a-z]?(?![A-Za-z0-9_]|\.[A-Za-z])/g,
    known: (c) => KNOWN.test(c) || KNOWN_CS.test(c),
    rules: [GLOSS.after, GLOSS.namedCode, GLOSS.known, GLOSS.lead, GLOSS.questionLine, GLOSS.cite, GLOSS.quoted],
    fix: "코드 바로 뒤 괄호에 뜻을 적거나(「D14(흐름은 앱이 돌림)」) 뜻을 먼저 쓰고 코드는 이름 바로 뒤 괄호에 둔다(「흐름을 앱이 돌리는 결정(D14)」). 이름 뒤 괄호에는 코드를 두고, 함께 적는 낱말은 한글 네 자까지로 한다.",
  },
  // 사용자가 되물은 모양이 「ㅈ(멈춤 물음 형식)」이었으므로(2026-11-11) 기호 뒤의 풀이는 받지 않는다.
  {
    name: "자음 기호",
    pattern: /(?<![가-힣ㄱ-ㅎ0-9])[ㄱ-ㅎ](?:-\d+)?(?![가-힣ㄱ-ㅎ])/g,
    rules: [GLOSS.namedCode, GLOSS.namedCite],
    fix: "자음 기호는 기호 뒤에 붙인 풀이를 받지 않으므로, 뜻을 먼저 쓰고 이름 바로 뒤 괄호에 기호만 둔다(「질문 형식 커밋(ㅈ)」, 괄호에 다른 낱말을 함께 적지 않는다).",
  },
];

// 짝을 코드마다 앞뒤로 다시 찾으면 긴 글에서 시간이 제곱으로 늘므로, 글마다 한 번 훑어 자리마다 감싼 여는 기호와
// 여는 기호마다 짝 닫는 기호(없으면 글 끝)를 적어 둔다. 짝 없는 닫는 기호는 건너뛴다.
function pairs(s, open, close) {
  const around = new Int32Array(s.length).fill(-1);
  const end = new Int32Array(s.length).fill(s.length);
  const stack = [];
  for (let i = 0; i < s.length; i++) {
    around[i] = stack.length ? stack[stack.length - 1] : -1;
    if (open.includes(s[i])) stack.push(i);
    else if (close.includes(s[i]) && stack.length) end[stack.pop()] = i;
  }
  return {
    inner: (o) => [o + 1, end[o]],
    around: (i) => (around[i] < 0 ? null : [around[i] + 1, end[around[i]]]),
  };
}

function textView(text, field) {
  const s = String(text ?? "").replace(TICK, (m) => " ".repeat(m.length));
  const n = s.length;
  const han = new Int32Array(n + 1);
  const segmentEnd = new Int32Array(n + 1).fill(n);
  const cornerEnd = new Int32Array(n + 1).fill(n);
  // 자리마다 그 줄에서 꾸밈 글자를 건너뛴 첫 글자의 자리(아직 꾸밈 글자뿐이면 -1)
  const lineHead = new Int32Array(n).fill(-1);
  for (let i = 0, head = -1; i < n; i++) {
    han[i + 1] = han[i] + (isHangul(s[i]) ? 1 : 0);
    if (s[i] === "\n") head = -1;
    else if (head < 0 && !DECOR.includes(s[i])) head = i;
    lineHead[i] = head;
  }
  for (let i = n - 1; i >= 0; i--) {
    segmentEnd[i] = SEGMENT_END.includes(s[i]) || (s[i] === "." && !isAlnum(s[i + 1])) ? i : segmentEnd[i + 1];
    cornerEnd[i] = s[i] === "」" ? i : cornerEnd[i + 1];
  }
  const afterMemo = new Map();
  const v = {
    s, field, segmentEnd, cornerEnd, lineHead,
    lead: s.search(/[^\s>*_-]/),
    paren: pairs(s, "(（", ")）"),
    corner: pairs(s, "「『", "」』"),
    hangul: ([a, b]) => han[b] - han[a],
    skipBlank: (i) => {
      while (isBlank(s[i])) i++;
      return i;
    },
    // 묶음의 코드마다 묶음 끝을 다시 보므로 자리마다 한 번만 판정한다.
    after: (at) => {
      if (!afterMemo.has(at)) afterMemo.set(at, AFTER_RULES.some(([, ok]) => ok(v, at)));
      return afterMemo.get(at);
    },
  };
  return v;
}

// 종류마다 글에 나온 차례대로. join 은 다음 코드와 이은 구분 기호, runEnd 는 그 코드부터 이어진 묶음의 끝, rule 은 받은 모양.
function codesIn(v) {
  return CODE_KINDS.flatMap((kind) => {
    const found = [];
    for (const m of v.s.matchAll(kind.pattern)) {
      let c = { kind, code: m[0], start: m.index, end: m.index + m[0].length };
      found.push(c);
      // 숫자만 쓴 묶음 끝은 앞 코드와 같은 접두의 코드로 읽는다(「DSN-01~08」의 08 은 DSN-08).
      const prefix = c.code.match(/^(.*?)\d+$/)?.[1];
      while (prefix !== undefined) {
        CODE_TAIL.lastIndex = c.end;
        const t = CODE_TAIL.exec(v.s);
        if (!t) break;
        c = { kind, code: prefix + t[1], start: CODE_TAIL.lastIndex - t[1].length, end: CODE_TAIL.lastIndex };
        found.push(c);
      }
    }
    found.forEach((c, i) => {
      CODE_JOIN.lastIndex = c.end;
      const m = CODE_JOIN.exec(v.s);
      c.join = m && found[i + 1]?.start === CODE_JOIN.lastIndex ? m[1] : null;
    });
    for (let i = found.length - 1; i >= 0; i--) found[i].runEnd = found[i].join ? found[i + 1].runEnd : found[i].end;
    for (const c of found) c.rule = kind.rules.find((r) => r.ok(v, c)) ?? null;
    return found;
  });
}

function codeRange(a, b) {
  const [, pa, da] = a.match(/^(.*?)(\d+)$/) ?? [];
  const [, pb, db] = b.match(/^(.*?)(\d+)$/) ?? [];
  const [x, y] = [Number(da), Number(db)];
  if (da === undefined || db === undefined || pa !== pb || !(x < y && y <= x + 200)) return [];
  const width = da.startsWith("0") ? da.length : 0;
  return Array.from({ length: y - x + 1 }, (_, k) => pa + String(x + k).padStart(width, "0"));
}

// 뜻을 보인 코드만 질문 창 전체에서 풀린 것으로 넘긴다. 묶음 끝 뒤의 풀이는 묶음의 코드마다 이미 보았으므로, 앞 코드가 풀렸다고
// 뒤 코드까지 넘기지 않는다(「D14(뜻)·D15」의 D15, 「utf-8·D7」의 D7). 물결로 이은 범위가 풀리면 사이 코드까지 펼친다.
function addExplained(found, explained) {
  found.forEach((c, i) => {
    if (!c.rule?.shares) return;
    explained.add(c.code);
    if (c.join === "~" || c.join === "〜") codeRange(c.code, found[i + 1].code).forEach((x) => explained.add(x));
  });
}

// 질문 창 하나(질문 칸, 선택지마다 label 과 description)에서 받지 못한 코드를 칸마다 글에 나온 차례로, 그 코드들의 종류와 함께 돌려준다.
export function unexplainedCodes(q) {
  const options = Array.isArray(q?.options) ? q.options : [];
  const fields = [
    { field: "question", text: q?.question },
    ...options.flatMap((o, option) => ["label", "description"].map((field) => ({ field, option, text: o?.[field] }))),
  ].map((f) => ({ ...f, found: codesIn(textView(f.text, f.field)) }));
  const explained = new Set();
  for (const f of fields) addExplained(f.found, explained);
  return fields.flatMap(({ found, text, ...f }) => {
    const left = found.filter((c) => c.rule === null && !explained.has(c.code)).sort((a, b) => a.start - b.start);
    if (!left.length) return [];
    return [{ ...f, codes: [...new Set(left.map((c) => c.code))], kinds: CODE_KINDS.filter((k) => left.some((c) => c.kind === k)) }];
  });
}
const codeList = (codes) => `${codes.slice(0, 5).map((c) => `「${c}」`).join(", ")} 이 있다${codes.length > 5 ? `(모두 ${codes.length}개)` : ""}`;

export function evaluate(toolInput, words = new Set()) {
  const problems = [];
  const questions = Array.isArray(toolInput?.questions) ? toolInput.questions : [];
  if (questions.length === 0) problems.push("questions 가 비어 있다.");
  if (questions.length > 1) {
    problems.push(`질문이 ${questions.length}개다. 질문은 한 번에 하나만 묻는다. 첫 질문만 남기고, 답을 받은 뒤 그 답 때문에 다음 질문이 필요 없어졌는지, 내용이나 선택지가 바뀌어야 하는지 확인해서 다음 질문을 새로 만든다.`);
  }
  questions.forEach((q, qi) => {
    const where = questions.length > 1 ? `${qi + 1}번째 질문의 ` : "";
    const question = String(q?.question ?? "");
    const options = Array.isArray(q?.options) ? q.options : [];
    const labels = options.map((o) => String(o?.label ?? "").trim());

    const lines = (question.match(QUESTION_LINE) || []).length;
    const second = question.match(SECOND_QUESTION);
    if (lines > 1) problems.push(`${where}질문 칸에 질문 줄이 ${lines}개다. 질문 칸에는 질문 하나만 쓴다.`);
    else if (second && question.slice(0, second.index).trim()) {
      problems.push(`${where}질문 칸의 다른 글 뒤에 둘째 이상을 가리키는 질문 줄(「${shown(second[0].replace(/^[ \t>*_-]+/, ""))}」)이 있다. 질문 칸에는 질문 하나만 쓴다.`);
    }
    const qTags = explainTags(question);
    if (qTags.length) problems.push(`${where}질문 칸에 ${tagList(qTags)} 이 있다. 사전 설명은 질문 앞 대화 글에만 쓰고 질문 칸에는 질문만 쓴다.`);
    if (question.length > QUESTION_MAX) problems.push(`${where}질문 칸이 ${question.length}자다. 질문 칸에는 질문만 ${QUESTION_MAX}자 안으로 쓰고, 설명은 질문 앞 대화 글에 쓴다.`);
    const hTags = explainTags(q?.header);
    if (hTags.length) problems.push(`${where}header 에 ${tagList(hTags)} 이 있다. 사전 설명은 질문 앞 대화 글에만 쓰고, header 에는 질문을 가리키는 짧은 이름만 쓴다.`);

    options.forEach((o, i) => {
      const name = `선택지 「${shown(labels[i])}」`;
      const lTags = explainTags(labels[i]);
      if (lTags.length) problems.push(`${where}${name}의 label 에 ${tagList(lTags)} 이 있다. 사전 설명은 질문 앞 대화 글에만 쓰고, label 에는 고를 대상의 이름만 쓴다.`);
      const description = String(o?.description ?? "");
      const dTags = explainTags(description);
      if (dTags.length) problems.push(`${where}${name}의 description 에 ${tagList(dTags)} 이 있다. 사전 설명은 질문 앞 대화 글에만 쓴다.`);
      if (/[\n\r\u2028\u2029]/.test(description.trim())) problems.push(`${where}${name}의 description 이 여러 줄이다. description 은 한 줄로 짧게 쓴다.`);
      if (description.length > DESCRIPTION_MAX) problems.push(`${where}${name}의 description 이 ${description.length}자다. ${DESCRIPTION_MAX}자 안으로 줄이고 설명은 질문 앞 대화 글에 쓴다.`);
      const pTags = explainTags(o?.preview, { skipPlaceholder: true });
      if (pTags.length) problems.push(`${where}${name}의 preview 에 ${tagList(pTags)} 이 있다. preview 에는 구조나 화면 그림만 두고, 사전 설명은 질문 앞 대화 글에 쓴다.`);
    });

    const previewSingle = q?.multiSelect !== true && options.some((o) => String(o?.preview ?? "").trim() !== "");
    const kinds = labels.map((l, i) => kindOf(l, i === labels.length - 1, previewSingle, words));
    const symbolAt = kinds.flatMap((k, i) => (k === "symbol" ? [i] : []));
    const heads = symbolAt.map((i) => labels[i].match(GOOD_HEAD)?.[1]);
    // 도구는 선택지를 4개까지만 받으므로 SYMBOLS 를 넘는 차례는 실제 질문에 없다.
    const ids = [...SYMBOLS.slice(0, symbolAt.length)];
    const wrongAt = new Map(symbolAt.flatMap((i, j) => (ids[j] && heads[j] !== ids[j] ? [[i, ids[j]]] : [])));
    const shuffled = wrongAt.size > 0 && heads.length === ids.length && ids.every((id) => heads.includes(id));
    labels.forEach((l, i) => {
      if (kinds[i] === "writeIn") {
        problems.push(previewSingle
          ? `${where}「${shown(l)}」 선택지를 뺀다. preview 를 단 단일 선택 질문에서 선택지 밖의 답은 맨 끝의 「${FREE_LABEL}」 선택지 하나로만 받는다.`
          : `${where}「${shown(l)}」 선택지는 고를 수만 있고 적을 칸이 없다. 선택지 밖의 답은 도구가 맨 끝에 붙이는 「기타」 칸에서 사용자가 질문 창 안에 바로 적으므로 이 선택지를 뺀다(interview.md 「규칙」 절).`);
      }
      const id = wrongAt.get(i);
      if (id && !shuffled) {
        problems.push(`${where}선택지 「${shown(l)}」의 label 이 「${id}. 」로 시작하지 않는다. 「${shown(`${id}. ${l.replace(SYMBOL_HEAD, "")}`)}」 모양으로 고쳐 쓴다. 선택지 label 은 나온 차례대로 「가. 」, 「나. 」, 「다. 」, 「라. 」로 시작한다(interview.md 「인터뷰 전 사전설명 규칙」 절).`);
      }
    });
    if (shuffled) {
      const seq = (xs) => xs.map((x) => `「${x}.」`).join(", ");
      problems.push(`${where}선택지 차례가 기호 차례와 다르다(지금 ${seq(heads)}). label 의 기호와 이름은 사전 설명과 같게 그대로 두고 선택지를 ${seq(ids)} 차례로 옮긴다. 추천한 선택지도 맨 앞으로 옮기지 않는다(interview.md 「인터뷰 전 사전설명 규칙」 절).`);
    }
    if (previewSingle && kinds.at(-1) !== "free") problems.push(`${where}마지막 선택지가 「${FREE_LABEL}」이 아니다. preview 를 단 단일 선택 질문에는 도구가 「기타」 칸을 붙이지 않으므로, 고를 선택지 2~3개 뒤 맨 끝에 「${FREE_LABEL}」 선택지를 둔다(interview.md 「규칙」 절). 사용자가 그것을 고르면 무엇을 적을지 대화 글로 묻는다.`);
    const real = kinds.filter((k) => k !== "free" && k !== "writeIn").length;
    const most = previewSingle ? 3 : 4;
    if (real === 0) {
      problems.push(`${where}고를 선택지가 없다. 고를 것이 없는 질문이면 AskUserQuestion 대신 대화 글로 묻는다.`);
    } else if (real === 1) {
      problems.push(`${where}고를 선택지가 1개다. 2~${most}개를 둔다.`);
    } else if (real > most && previewSingle) {
      problems.push(`${where}고를 선택지가 ${real}개다. preview 를 단 단일 선택 질문은 맨 끝 「${FREE_LABEL}」까지 도구가 받는 4개 안에 들어야 하므로 고를 선택지를 2~3개로 줄인다.`);
    }
    for (const { field, option, codes, kinds } of unexplainedCodes(q)) {
      const place = option === undefined ? "질문 칸에" : `선택지 「${shown(labels[option])}」의 ${field} 에`;
      problems.push(`${where}${place} 뜻풀이 없는 코드 ${codeList(codes)}. 사용자는 질문 창만 보고 그 뜻을 알 수 없다. ${kinds.map((k) => k.fix).join(" ")} 코드 없이 뜻이 통하면 코드를 지운다.`);
    }
  });
  return problems;
}

export function denyReason(problems, { words, broken }) {
  return [
    `[ask-guard] 질문 규칙(${RULE})에 맞지 않아 AskUserQuestion 호출을 막았다. 사용자에게는 아직 질문이 보이지 않았다.`,
    "고칠 것:",
    ...problems.map((p) => `- ${p}`),
    ...(broken ? [`${broken} 사용자에게 이 오류를 알린다.`] : []),
    `다음 차례: ${howTo(words)}. 고친 뒤 AskUserQuestion 을 다시 부른다. 위 「고칠 것」이 대화 글로 묻게 하면 대화 글로 묻는다. 훅을 끄거나 피해 가지 않는다.`,
  ].join("\n");
}

// 개인 설정의 낱말 답. broken 은 파일이 있는데 쓰지 못한 까닭이고, 그때 words 는 비어 있다.
function readLocal() {
  try {
    const words = JSON.parse(fs.readFileSync(LOCAL, "utf8"))?.wordLabels;
    if (!Array.isArray(words) || !words.every((w) => typeof w === "string" && w.trim())) throw new Error('모양이 {"wordLabels": ["낱말", …]} 이 아니다');
    return { words: new Set(words.map((w) => w.trim())), broken: "" };
  } catch (e) {
    const broken = e.code === "ENOENT" ? "" : `[ask-guard] 개인 설정 ${LOCAL} 을 쓰지 못해 낱말 답 예외 없이 검사했다(${e.message.replace(/\s+/g, " ")}).`;
    return { words: new Set(), broken };
  }
}

// macOS 에서 파이프로 가는 stdout 은 비동기라, 쓰고 바로 process.exit 하면 64KB 를 넘는 부분이 버려져 JSON 이 깨진다.
// notice 는 사용자 화면에 보이는 줄이다. reason 없이 notice 만 내면 질문은 막히지 않는다.
function emit(reason, notice = "") {
  process.stdout.write(JSON.stringify({
    ...(notice && { systemMessage: notice }),
    ...(reason && { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason } }),
  }), () => process.exit(0));
}

function main() {
  if (process.env.ASK_GUARD_OFF === "1") return;
  let input;
  try {
    input = JSON.parse(fs.readFileSync(0, "utf8"));
  } catch (e) {
    return emit(`[ask-guard] 훅 입력을 읽지 못해 AskUserQuestion 을 막았다(${e.message}). 사용자에게 이 오류를 알린다.`);
  }
  if (typeof input?.tool_name !== "string") return emit("[ask-guard] 훅 입력에 tool_name 이 없어 AskUserQuestion 을 막았다. 사용자에게 이 오류를 알린다.");
  if (input.tool_name !== "AskUserQuestion") return;
  const local = readLocal();
  const problems = evaluate(input.tool_input, local.words);
  if (process.env.ASK_GUARD_DEBUG) {
    try {
      fs.appendFileSync(process.env.ASK_GUARD_DEBUG, JSON.stringify({ at: new Date().toISOString(), problems }) + "\n");
    } catch { /* 디버그 기록 실패는 판정에 영향을 주지 않는다 */ }
  }
  if (problems.length || local.broken) return emit(problems.length ? denyReason(problems, local) : "", local.broken);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main();
  } catch (e) {
    emit(`[ask-guard] 훅 내부 오류로 AskUserQuestion 을 막았다(${e?.stack || e}). 사용자에게 이 오류를 알린다.`);
  }
}
