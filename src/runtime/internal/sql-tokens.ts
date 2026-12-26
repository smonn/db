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
