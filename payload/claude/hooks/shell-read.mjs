/**
 * 셸 명령의 글을 Command 목록으로 읽는다. 셸 명령을 판정하는 훅들이 함께 쓰고, 훅으로 등록하는 파일이 아니다.
 * 읽지 못하거나 확실하지 않으면 Unsure 를 던진다. 부르는 쪽이 원래 글을 보고 판정한다.
 *
 *   Text    { value, raw, spans, expands }  낱말이나 heredoc 본문. value 는 따옴표를 벗긴 글, raw 는 적힌 그대로다.
 *           spans 는 글로 뺄 수 있는 자리 [시작, 끝], expands 는 변수나 치환이 들었다는 뜻이다.
 *   Command { words: Text[], stdin: Text[], strings: Text[], ticks: string[], targets: Text[], piped, into, host, scope, after }
 *           stdin 은 heredoc, strings 는 <<< 로 준 글, ticks 는 백틱 안의 글(명령으로 읽지 않는다), targets 는 출력을 쓰는 파일,
 *           into 는 파이프로 받는 명령, host 는 치환의 출력이 들어가는 { cmd, text } 다. <(…) 의 host 에는 text 가 없다.
 *           scope 는 그 명령이 든 묶음 { up, maybe } 다. 괄호나 치환이면 안의 cd 와 변수가 밖에 남지 않는다. maybe 면 실행되지 않을 수
 *           있는 묶음(&& 와 || 의 뒤, 조건문과 반복문의 안)이라 남을 수도 있다. else 의 묶음에는 같은 조건문의 then 묶음들(others)이 있고,
 *           그 가운데 하나나 else 는 반드시 실행된다. after 는 && 로 이어져 성공한 것이 확실한 앞 명령이다.
 */

export const plainText = (t) => (t.expands ? t.raw : t.value);

export class Unsure extends Error {}
export const unsure = (why) => { throw new Unsure(why); };

const REDIRECT = /\d*(&>>?|<<<|<<-?|<>|>>|>\||>&|<&|<|>)/y;
const HEREDOC_END = /(?:'([^'\n]+)'|"([^"\n$`\\]+)"|(\\?)([\p{L}\p{N}_.-]+))(?=[ \t\n;|&<>()]|$)/uy;
const PARAMETER = /\$\{(?:#?\w+|[@*#?$!-])(?:(?::?[-=+?]|##?|%%?|\/\/?|\^\^?|,,?)(?:[^'"`\\{}$()[\]]|\$\w+|\$\{\w+\})*|:\d+(?::\d+)?)?\}/y;
const ARITHMETIC = /\$\(\([\w\s$+*\/%<>=?:!&|-]*\)\)/y;
const ANSI_QUOTE = /\$'(?:[^'\\]|\\[^])*'/y;

export function readShell(src) {
  const commands = [], comments = [];
  let i = 0, end = src.length;
  let grouped = false; // 묶음이나 반복문의 출력이 파이프나 파일로 감
  let opaque = false; // 백틱처럼 안을 읽지 않은 곳이 있음
  const at = (re) => { re.lastIndex = i; return re.exec(src); };
  const lineEnd = () => { const n = src.indexOf("\n", i); return n < 0 || n > end ? end : n; };

  // 큰따옴표 안(close = ")이나 따옴표 없는 heredoc 본문(close = null)
  function readQuoted(text, close, cmd) {
    const begin = i;
    let from = i;
    const cut = () => { if (i > from) text.spans.push([from, i]); };
    while (i < end && src[i] !== close) {
      if (src[i] === "\\") i += 2;
      else if (src[i] === "$" || src[i] === "`") { cut(); readExpansion(text, cmd); from = i; }
      else i++;
    }
    if (i > end || (close && i === end)) unsure("닫는 따옴표가 없음");
    cut();
    text.value += src.slice(begin, i).replace(/\\([$`"\\\n])/g, (_, c) => (c === "\n" ? "" : c));
  }

  // $ 와 백틱. 치환 안은 명령으로 읽는다.
  function readExpansion(text, cmd) {
    text.expands = true;
    const plain = at(PARAMETER) ?? at(ARITHMETIC);
    if (src[i] === "`") {
      const from = i + 1;
      opaque = true;
      do i += src[i] === "\\" ? 2 : 1; while (i < end && src[i] !== "`");
      if (i >= end) unsure("닫는 백틱이 없음");
      cmd.ticks.push(src.slice(from, i).replace(/\\([$`\\])/g, "$1"));
      i++;
    } else if (plain) {
      if (plain[0].startsWith("$((")) opaque ||= /[A-Za-z_$]/.test(plain[0].slice(3)); // bash 는 변수 값 안의 치환까지 계산한다
      i += plain[0].length;
    } else if (/^\$(?:\(\(|[{[~])/.test(src.slice(i, i + 3))) unsure("읽지 않는 펼침");
    else if (src[i + 1] === "(") { i += 2; readList(true, { cmd, text }); i++; }
    else i++;
  }

  function readWord(cmd) {
    const word = { value: "", raw: "", spans: [], expands: false };
    const from = i;
    if (/^[<>]\(/.test(src.slice(i, i + 2))) { word.expands = true; i += 2; readList(true, { cmd }); i++; }
    while (i < end && !/[ \t\n;|&<>()]/.test(src[i])) {
      const two = src.slice(i, i + 2);
      if (src[i] === "\\") { if (two !== "\\\n") word.value += two[1] ?? ""; i += 2; }
      else if (src[i] === "'") {
        const close = src.indexOf("'", i + 1);
        if (close < 0 || close >= end) unsure("닫는 따옴표가 없음");
        word.spans.push([i + 1, close]);
        word.value += src.slice(i + 1, close);
        i = close + 1;
      } else if (src[i] === '"') { i++; readQuoted(word, '"', cmd); i++; }
      else if (two === "$'") {
        const [quote] = at(ANSI_QUOTE) ?? unsure("닫는 따옴표가 없음");
        if (/\\[0-7xuUcCM]/.test(quote)) unsure("번호로 적은 글자");
        word.spans.push([i + 2, i + quote.length - 1]);
        word.value += quote.slice(2, -1).replace(/\\([^])/g, "$1");
        word.expands = true;
        i += quote.length;
      } else if (two === '$"') i++;
      else if (src[i] === "$" || src[i] === "`") readExpansion(word, cmd);
      else word.value += src[i++];
    }
    word.raw = src.slice(from, i);
    return word;
  }

  function readHeredoc(doc, cmd) {
    const begin = i;
    for (; ; i = lineEnd() + 1) {
      if (i > end) unsure("heredoc 의 끝이 없음");
      const row = src.slice(i, lineEnd());
      if ((doc.tabs ? row.replace(/^\t+/, "") : row) === doc.until) break;
      if (!doc.literal && row.endsWith("\\")) unsure("다음 줄과 이어지는 heredoc 줄");
    }
    const outer = end;
    end = i;
    i = begin;
    if (doc.literal) { doc.spans.push([begin, end]); doc.value = src.slice(begin, end); }
    else readQuoted(doc, null, cmd);
    i = end;
    end = outer;
    i = Math.min(lineEnd() + 1, end);
  }

  // 명령의 나열. nested 면 닫는 괄호 앞까지 읽는다.
  function readList(nested, host) {
    let scope = { up: host?.cmd?.scope ?? null };
    const waiting = []; // 줄이 끝나면 읽을 heredoc
    const blocks = []; // 열려 있는 묶음, 조건문, 반복문의 바깥 { scope, chain } 와, 조건문에서 지나온 then 의 묶음들(branches)
    let cmd = null, feeder = null, depth = 0, last = null, after = null;
    let chain = null; // && 와 || 로 이은 줄 { up, and }. up 은 줄의 바깥 묶음, and 는 바로 앞이 && 라는 뜻이다
    const moveTo = (to) => { scope = to; if (cmd) cmd.scope = to; };
    const enter = (inner = scope) => { blocks.push({ scope, chain, branches: [] }); chain = null; moveTo(inner); };
    const leave = () => { const outer = blocks.pop(); if (outer) { chain = outer.chain; moveTo(outer.scope); } };
    const link = (and) => {
      finish();
      after = and && (chain?.and ?? true) ? last : null;
      if (!and || !chain?.and) { chain = { up: chain?.up ?? scope, and }; moveTo({ up: chain.up, maybe: true }); }
    };
    const endChain = () => { if (!cmd) return; finish(); if (chain) moveTo(chain.up); chain = null; }; // && 뒤에서 줄을 바꾼 것은 끝이 아니다
    const open = () => {
      if (!cmd) {
        commands.push(cmd = { words: [], stdin: [], strings: [], ticks: [], targets: [], piped: false, into: null, host, scope, after });
        if (feeder) feeder.into = cmd;
        feeder = after = null;
      }
      return cmd;
    };
    const finish = (piped = false) => {
      if (!cmd) return;
      cmd.piped = piped;
      if (/^(?:[)}]|done|fi)$/.test(cmd.words[0]?.raw) && (piped || cmd.targets.length)) grouped = true;
      feeder = piped ? cmd : null;
      last = cmd;
      cmd = null;
    };
    for (;;) {
      i += at(/(?:[ \t]|\\\n)*/y)[0].length;
      const ch = src[i], two = src.slice(i, i + 2);
      if (i >= end) {
        if (nested || depth || waiting.length) unsure("끝나지 않은 묶음");
        return finish();
      } else if (ch === "#") { comments.push([i, lineEnd()]); i = lineEnd(); }
      else if (ch === "\n") {
        endChain();
        i++;
        for (const { doc, owner } of waiting.splice(0)) readHeredoc(doc, owner);
      } else if (two === ";;") unsure("case 문");
      else if (two === "&&" || two === "||") { link(two === "&&"); i += 2; }
      else if (ch === ";" || (ch === "&" && two !== "&>")) { endChain(); i++; }
      else if (ch === "|") { finish(true); i += two === "|&" ? 2 : 1; }
      else if (ch === "(") {
        if (cmd?.words.length || two === "((") unsure("읽지 않는 괄호");
        if (feeder) grouped = true;
        depth++;
        enter({ up: scope });
        i++;
      } else if (ch === ")") {
        finish();
        if (!depth) { if (nested && !waiting.length) return; unsure("짝이 없는 괄호"); }
        depth--;
        leave();
        i++;
        open().words.push({ value: ")", raw: ")", spans: [], expands: false });
      } else if (two !== "<(" && two !== ">(" && at(REDIRECT)) {
        const [whole, op] = at(REDIRECT);
        i += whole.length;
        i += at(/[ \t]*/y)[0].length;
        if (op === "<<" || op === "<<-") {
          const [all, single, double, escape, bare] = at(HEREDOC_END) ?? unsure("읽지 않는 heredoc 표시");
          const doc = { value: "", raw: "", spans: [], expands: false, tabs: op === "<<-", until: single ?? double ?? bare, literal: !bare || escape !== "" };
          i += all.length;
          open().stdin.push(doc);
          waiting.push({ doc, owner: cmd });
        } else {
          const word = readWord(open()), target = plainText(word);
          if (!word.raw) unsure("대상이 없는 방향 바꾸기");
          if (op === "<<<") cmd.strings.push(word);
          if (op.includes(">") && target !== "/dev/null" && !(op === ">&" && /^\d$/.test(target))) cmd.targets.push(word);
        }
      } else {
        const piping = feeder, word = readWord(open());
        if (waiting.length && word.raw.includes("\n")) unsure("heredoc 앞의 여러 줄 낱말");
        if (piping && word.raw === "for") grouped = true;
        if (!cmd.words.length) {
          if (/^(?:if|while|until|for|select|\{)$/.test(word.raw)) enter();
          else if (/^(?:then|do|else|elif)$/.test(word.raw)) {
            const block = blocks.at(-1), branch = { up: block?.scope ?? scope, maybe: true };
            if (word.raw === "then") block?.branches.push(branch);
            if (word.raw === "else") branch.others = block?.branches;
            chain = null;
            moveTo(branch);
          }
          else if (/^(?:fi|done|\})$/.test(word.raw)) leave();
        }
        if (!cmd.words.length && /^(?:if|then|elif|else|while|until|do|time|command|builtin|noglob|!|\{)$/.test(word.raw)) { if (piping) grouped = true; continue; }
        if (cmd.words.length && /^[{}]$/.test(word.raw)) grouped = true;
        cmd.words.push(word);
      }
    }
  }

  readList(false, null);
  return { commands, comments, grouped, opaque };
}
