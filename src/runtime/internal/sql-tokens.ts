// Comments, quoted strings and names, words, `$n`, a dollar-quote tag, or any other character.
const tokens = () =>
  /--[^\n]*|\/\*|[eE]'(?:[^'\\]|\\[^]|'')*'|'(?:[^']|'')*'|"(?:[^"]|"")*"|[\p{L}_][\p{L}\p{N}_$]*|\$(\d+)|\$(?:[\p{L}_][\p{L}\p{N}_]*)?\$|[^]/uy;

// Block comments nest, so the end is the `*/` that closes the first `/*`'s level.
function endOfBlockComment(text: string, from: number): number {
  const edges = /\/\*|\*\//gu;
  edges.lastIndex = from;
  let open = 1;
  while (open > 0) {
    const edge = edges.exec(text);
    if (edge === null) return text.length;
    open += edge[0] === "/*" ? 1 : -1;
  }
  return edges.lastIndex;
}

// Returns the text a token covers, moving the scan past a block comment or a dollar-quoted string.
function copyToken(text: string, token: string, start: number, scan: RegExp): string {
  if (token === "/*") {
    scan.lastIndex = endOfBlockComment(text, scan.lastIndex);
  } else if (token.length > 1 && token.startsWith("$")) {
    const close = text.indexOf(token, scan.lastIndex);
    scan.lastIndex = close === -1 ? text.length : close + token.length;
  }
  return text.slice(start, scan.lastIndex);
}

export function* sqlTokens(text: string): Generator<{ text: string; digits: string | undefined }> {
  const scan = tokens();
  for (let match = scan.exec(text); match !== null; match = scan.exec(text)) {
    const [token, digits] = match;
    yield {
      text: digits === undefined ? copyToken(text, token, match.index, scan) : token,
      digits,
    };
  }
}

function* continuationSpace(text: string, scan: RegExp): Generator<string, boolean> {
  const space = /--[^\r\n]*|[ \t-\r]/uy;
  const start = scan.lastIndex;
  space.lastIndex = start;
  for (let match = space.exec(text); match !== null; match = space.exec(text)) {
    yield match[0];
    scan.lastIndex = space.lastIndex;
  }
  return /[\r\n]/u.test(text.slice(start, scan.lastIndex));
}

export function* migrationSqlTokens(text: string): Generator<string> {
  const scan =
    /--[^\r\n]*|\/\*|[eE]'(?:[^'\\]|\\[^]|'')*'|'(?:[^']|'')*'|"(?:[^"]|"")*"|[a-zA-Z_\P{ASCII}][a-zA-Z0-9_$\P{ASCII}]*|\$(?:[a-zA-Z_\P{ASCII}][a-zA-Z0-9_\P{ASCII}]*)?\$|[^]/uy;
  const segment = /'(?:[^'\\]|\\[^]|'')*'/uy;
  for (let match = scan.exec(text); match !== null; match = scan.exec(text)) {
    const [token] = match;
    yield copyToken(text, token, match.index, scan);
    if (!/^[eE]'/u.test(token)) continue;

    // Postgres carries the E prefix across a newline, including one ending a line comment.
    while (yield* continuationSpace(text, scan)) {
      segment.lastIndex = scan.lastIndex;
      const next = segment.exec(text);
      if (next === null) break;
      yield next[0];
      scan.lastIndex = segment.lastIndex;
    }
  }
}
