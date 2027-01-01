import { expectTypeOf, it } from "vitest";
import type { ColumnRef, Expr } from "./index.ts";

type Nullable = Expr<boolean | null>;
type Named = { name: string };
type Text = ColumnRef<string, "text">;
type NamedRefs = {
  label: ColumnRef<Named, "text">;
  size: ColumnRef<Named, "number">;
  tags: ColumnRef<Named[], "text[]">;
  lines: ColumnRef<Named[], "text">;
};
type Broad = {
  some: ColumnRef<object, "text">;
  any: ColumnRef<unknown, "text">;
  open: ColumnRef<Record<string, unknown>, "text">;
  list: ColumnRef<unknown[], "text[]">;
};

it("refuses a column ref as a value that its name fits", () => {
  expectTypeOf(({ label, size, tags, lines }: NamedRefs, title: Text) => {
    // @ts-expect-error -- A list binds each item as data.
    void label.in([title]);
    // @ts-expect-error -- One ref among values is still a ref.
    void label.notIn([{ name: "a" }, title]);
    // @ts-expect-error -- The column's SQL type makes no difference.
    void size.in([title]);
    // @ts-expect-error -- An element must be a value.
    void tags.includes(title);
    // @ts-expect-error -- Each item of a whole array must be a value.
    void tags.eq([title]);
    // @ts-expect-error -- Each item of a whole array must be a value.
    void tags.ne([title]);
    // @ts-expect-error -- So must each item of an array that a codec joins into one text.
    void lines.eq([title]);
    return label.eq(title);
  }).returns.toEqualTypeOf<Expr<boolean>>();
});

it("refuses refs and expressions as values of a broad codec", () => {
  expectTypeOf(({ some, any, open, list }: Broad, title: Text, expression: Expr) => {
    // @ts-expect-error -- A comparison binds an expression as data.
    void some.eq(expression);
    // @ts-expect-error -- A comparison binds an expression as data.
    void any.ne(expression);
    // @ts-expect-error -- An open record takes any object, but not an expression.
    void open.gt(expression);
    // @ts-expect-error -- A list binds each item as data.
    void some.in([title]);
    // @ts-expect-error -- A list binds each item as data.
    void any.notIn([expression]);
    // @ts-expect-error -- An element must be a value.
    void list.includes(expression);
    // @ts-expect-error -- An element must be a value.
    void list.includes(title);
    // @ts-expect-error -- Each item of a whole array must be a value.
    void list.lte([1, expression]);
    return some.eq({});
  }).returns.toEqualTypeOf<Expr<boolean>>();
});

it("refuses refs and expressions in the values and patterns of a plain column", () => {
  expectTypeOf((title: Text, expression: Expr<string>) => {
    // @ts-expect-error -- A comparison takes a column or a string.
    void title.eq(expression);
    // @ts-expect-error -- A list takes strings.
    void title.in([title]);
    // @ts-expect-error -- A pattern is a string.
    void title.like(title);
    // @ts-expect-error -- A pattern is a string.
    return title.ilike(expression);
  }).returns.toEqualTypeOf<Expr<boolean>>();
});

it("accepts the literals, any-typed values, and columns each codec takes", () => {
  type Parsed = ReturnType<typeof JSON.parse>;
  expectTypeOf(({ some, any, open, list }: Broad, title: Text, parsed: Parsed) => {
    void some.in([{ a: 1 }, [1]]);
    void any.in(["a", 1, [2]]);
    void any.notIn([parsed]);
    void any.eq("a");
    void open.ne({ a: { b: 1 } });
    void list.includes("a");
    void list.eq(["a", 1, null]);
    void some.eq(title);
    return any.eq(title);
  }).returns.toEqualTypeOf<Nullable>();
  expectTypeOf(({ label, tags, lines }: NamedRefs) => {
    // @ts-expect-error -- A name has no age.
    void label.in([{ name: "a", age: 3 }]);
    // @ts-expect-error -- A name has no age.
    void tags.includes({ name: "a", age: 3 });
    void tags.eq(tags);
    void lines.in([[{ name: "a" }]]);
    return label.in([{ name: "a" }]);
  }).returns.toEqualTypeOf<Expr<boolean>>();
});

it("leaves a ref nested in a codec's own object to the codec", () => {
  expectTypeOf(({ any }: Broad, title: Text) =>
    any.in([{ key: title }]),
  ).returns.toEqualTypeOf<Nullable>();
});

it("accepts values of a generic type", () => {
  expectTypeOf(<V>(ref: ColumnRef<V, "text">, value: NonNullable<V>) => {
    void ref.in([value]);
    void ref.eq(ref);
    return ref.eq(value);
  }).returns.toEqualTypeOf<Nullable>();
  expectTypeOf(<V>(ref: ColumnRef<V[], "text[]">, value: NonNullable<V>) => {
    void ref.eq([value]);
    return ref.includes(value);
  }).returns.toEqualTypeOf<Nullable>();
  expectTypeOf(
    <T extends Named>({ label, tags }: NamedRefs, any: Broad["any"], ...values: [T, ...T[]]) => {
      const [value] = values;
      void label.eq(value);
      void label.in(values);
      void tags.includes(value);
      void tags.eq(values);
      return any.in(values);
    },
  ).returns.toEqualTypeOf<Nullable>();
  expectTypeOf(<V, S extends "number" | "text">(ref: ColumnRef<V, S>, value: NonNullable<V>) =>
    ref.eq(value),
  ).returns.toEqualTypeOf<Nullable>();
});
