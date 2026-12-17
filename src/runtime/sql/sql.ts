import { quoteIdentifier } from "../internal/index.ts";

export type RenderedSql = {
  readonly text: string;
  readonly params: unknown[];
};

type Part = { readonly text: string } | { readonly value: unknown };

const statements = new WeakSet<object>();

/** Marks `piece` as a whole statement, so a Fragment built around it says so: it flattens into the new one. */
export function markStatement<T extends Fragment>(piece: T): T {
  statements.add(piece);
  return piece;
}

/** SQL text with its values held apart, so no value is ever spliced into the text. */
export class Fragment {
  readonly #parts: readonly Part[];
  readonly #holdsStatement: boolean;

  constructor(strings: readonly string[], values: readonly unknown[]) {
    const parts: Part[] = [];
    let holdsWhole = false;
    for (const [index, text] of strings.entries()) {
      parts.push({ text });
      if (index < values.length) {
        const value = values[index];
        if (value instanceof Fragment) {
          parts.push(...value.#parts);
          holdsWhole ||= statements.has(value) || value.#holdsStatement;
        } else parts.push({ value });
      }
    }
    this.#parts = parts;
    this.#holdsStatement = holdsWhole;
  }

  /**
   * The text with each value replaced by what `inline` returns, for DDL, which binds nothing.
   * `undefined` when `piece` is no Fragment.
   */
  static inline(piece: unknown, inline: (value: unknown) => string): string | undefined {
    if (!(piece instanceof Fragment)) return undefined;
    return piece.#parts.map((part) => ("text" in part ? part.text : inline(part.value))).join("");
  }

  /** The values `piece` binds, a nested fragment's included, in order; none for a non-Fragment. */
  static values(piece: unknown): unknown[] {
    if (!(piece instanceof Fragment)) return [];
    return piece.#parts.flatMap((part) => ("value" in part ? [part.value] : []));
  }

  /** Whether a statement was built into `piece`, which `fragment` flattened into its own text. */
  static holdsStatement(piece: unknown): boolean {
    return piece instanceof Fragment && piece.#holdsStatement;
  }

  /** Numbers the values `$1`, `$2`, and so on, as the Driver's `query` binds them. */
  toSql(): RenderedSql {
    let text = "";
    const params: unknown[] = [];
    for (const part of this.#parts) {
      if ("text" in part) {
        text += part.text;
      } else {
        params.push(part.value);
        text += `$${params.length}`;
      }
    }
    return { text, params };
  }
}

/** Binds each interpolated value as a param, except a Fragment, whose SQL is inlined. */
export function fragment(strings: TemplateStringsArray, ...values: unknown[]): Fragment {
  return new Fragment(strings, values);
}

export function isFragment(value: unknown): value is Fragment {
  return value instanceof Fragment;
}

/** `piece` as DDL text, with each value replaced by what `inline` returns; `undefined` for a non-Fragment. */
export function inlineSql(piece: unknown, inline: (value: unknown) => string): string | undefined {
  return Fragment.inline(piece, inline);
}

/** The values `piece` binds, in order; none for a non-Fragment. */
export function boundValues(piece: unknown): unknown[] {
  return Fragment.values(piece);
}

/** Whether a statement was built into `piece`; false for a non-Fragment. */
export function holdsStatement(piece: unknown): boolean {
  return Fragment.holdsStatement(piece);
}

export function identifier(name: string): Fragment {
  return new Fragment([quoteIdentifier(name)], []);
}

/** SQL text the Definition already rendered, such as a partial index's predicate; never user input. */
export function verbatim(text: string): Fragment {
  return new Fragment([text], []);
}

export function join(fragments: readonly Fragment[], separator: Fragment): Fragment {
  const values = fragments.flatMap((piece, index) => (index === 0 ? [piece] : [separator, piece]));
  return new Fragment(["", ...values.map(() => "")], values);
}
