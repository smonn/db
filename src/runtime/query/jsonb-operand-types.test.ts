import { expectTypeOf, it } from "vitest";
import type { ColumnRef, Expr } from "./index.ts";
import type { JsonbOperand } from "./jsonb-predicates.ts";

type Nullable = Expr<boolean | null>;
type Document = { name: string; address?: { city: string } };
type TypedRefs = {
  typed: ColumnRef<Document, "jsonb">;
  open: ColumnRef<Record<string, unknown> | null, "jsonb">;
  list: ColumnRef<Document[], "jsonb[]">;
};
type Json = string | number | boolean | null | Json[] | { [key: string]: Json };
type Growing<T> = { value: T; next?: Growing<T[]> };

it("refuses visible refs and expressions in an untyped document", () => {
  expectTypeOf(
    (
      doc: ColumnRef<unknown, "jsonb">,
      list: ColumnRef<unknown[], "jsonb[]">,
      title: ColumnRef<string, "text">,
      expression: Expr,
    ) => {
      // @ts-expect-error -- A list binds each item as data.
      void doc.in([title]);
      // @ts-expect-error -- A compatible ref is only valid as a direct comparison operand.
      void doc.notIn([doc]);
      // @ts-expect-error -- A document field would bind the ref's name.
      void doc.eq({ key: title });
      // @ts-expect-error -- A JSON array cannot hold a ref.
      void doc.eq([title]);
      // @ts-expect-error -- A comparison cannot render an expression as its value.
      void doc.eq(expression);
      // @ts-expect-error -- An expression inside a nested document is still an expression.
      void doc.lt({ outer: [{ key: expression }] });
      // @ts-expect-error -- An array element must be a value.
      void list.includes(doc);
      // @ts-expect-error -- Each whole-array element must also be a value.
      void list.ne([expression]);
      return doc.eq({ name: "title" });
    },
  ).returns.toEqualTypeOf<Nullable>();
});

it("refuses visible refs and expressions in a typed document", () => {
  expectTypeOf(
    ({ typed, open, list }: TypedRefs, title: ColumnRef<string, "text">, expression: Expr) => {
      // @ts-expect-error -- The ref's name fits the document.
      void typed.in([title]);
      // @ts-expect-error -- The ref's name fits an element.
      void list.includes(title);
      // @ts-expect-error -- An open document takes any object, but not an expression.
      void open.eq(expression);
      // @ts-expect-error -- An unknown field may not hold a ref.
      void open.ne({ key: title });
      // @ts-expect-error -- A list item may not hold an expression.
      void open.notIn([{ key: [expression] }]);
      return typed.eq({ name: "title" });
    },
  ).returns.toEqualTypeOf<Expr<boolean>>();
});

it("keeps excess property checks on typed documents", () => {
  expectTypeOf((typed: ColumnRef<Document, "jsonb">, list: ColumnRef<Document[], "jsonb[]">) => {
    // @ts-expect-error -- The nested field is city.
    void typed.eq({ name: "a", address: { city: "b", town: "c" } });
    // @ts-expect-error -- A document has no age.
    void typed.in([{ name: "a", age: 3 }]);
    // @ts-expect-error -- A document has no age.
    return list.includes({ name: "a", age: 3 });
  }).returns.toEqualTypeOf<Nullable>();
});

it("accepts any-typed values, such as parsed JSON, at any depth", () => {
  type Parsed = ReturnType<typeof JSON.parse>;
  type Checked<O> = JsonbOperand<O, "jsonb", { readonly ref: true }>;
  expectTypeOf<Checked<Parsed>>().toBeUnknown();
  expectTypeOf<Checked<Parsed[]>>().toBeUnknown();
  expectTypeOf<Checked<{ id: Parsed; nested: { list: Parsed[] } }>>().toBeUnknown();
  expectTypeOf<Checked<{ id: Parsed; ref: { ref: true } }>>().not.toBeUnknown();
});

it("accepts recursive document types", () => {
  expectTypeOf(
    (doc: ColumnRef<unknown, "jsonb">, json: NonNullable<Json>, growing: Growing<number>) => {
      void doc.eq({ growing });
      return doc.in([json, growing]);
    },
  ).returns.toEqualTypeOf<Nullable>();
});

it("accepts refs and values of a generic type", () => {
  expectTypeOf(<V>(ref: ColumnRef<V, "jsonb">, value: NonNullable<V>) => {
    void ref.in([value]);
    void ref.eq(ref);
    return ref.eq(value);
  }).returns.toEqualTypeOf<Nullable>();
  expectTypeOf(<V>(ref: ColumnRef<V[], "jsonb[]">, value: NonNullable<V>) => {
    void ref.eq([value]);
    return ref.includes(value);
  }).returns.toEqualTypeOf<Nullable>();
  expectTypeOf(<V, S extends "jsonb" | "text">(ref: ColumnRef<V, S>, value: NonNullable<V>) =>
    ref.eq(value),
  ).returns.toEqualTypeOf<Nullable>();
  expectTypeOf(
    <T extends Document>(
      doc: ColumnRef<unknown, "jsonb">,
      open: ColumnRef<Record<string, unknown>, "jsonb">,
      typed: ColumnRef<Document, "jsonb">,
      ...values: [T, ...T[]]
    ) => {
      const [value] = values;
      void typed.eq(value);
      void typed.in(values);
      void open.eq({ key: value });
      void doc.in([value]);
      void doc.eq(value);
      return doc.eq({ key: value });
    },
  ).returns.toEqualTypeOf<Nullable>();
});

it("lets a jsonb ref stand in for a ref of any comparable class", () => {
  expectTypeOf<ColumnRef<unknown, "jsonb">>().toExtend<ColumnRef<unknown>>();
  expectTypeOf((ref: ColumnRef<unknown, "jsonb" | "text">) =>
    ref.eq("a"),
  ).returns.toEqualTypeOf<Nullable>();
});

it("compares with a union of jsonb refs", () => {
  type Either = ColumnRef<string, "jsonb"> | ColumnRef<number, "jsonb">;
  expectTypeOf((doc: ColumnRef<unknown, "jsonb">, other: Either) =>
    doc.eq(other),
  ).returns.toEqualTypeOf<Nullable>();
  expectTypeOf((doc: ColumnRef<object, "jsonb">, other: Either) =>
    doc.eq(other),
  ).returns.toEqualTypeOf<Expr<boolean>>();
});
