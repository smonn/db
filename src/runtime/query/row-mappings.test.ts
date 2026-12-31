import { describe, expectTypeOf, it } from "vitest";
import { defineDatabase, defineTable, type Row } from "../definition/index.ts";
import {
  deleteFrom,
  from,
  insert,
  sql,
  update,
  type Expr,
  type NewRow,
  type Refs,
} from "./index.ts";

const { users } = defineDatabase({
  public: {
    users: defineTable((c) => ({
      id: c.integer().identity().primaryKey(),
      email: c.text().notNull(),
      name: c.text(),
    })),
  },
}).public;

type User = Row<typeof users>;
type Classes = { id: "number"; email: "text"; name: "text" };
type UserRefs = Refs<User, Classes>;
type NullableUser = { [K in keyof User]: User[K] | null };
type WithExpressions<R> = { [K in keyof R]: R[K] | Expr<Required<R>[K]> };

describe("inline builder rows", () => {
  it("keeps the default row and both forms of pick in sync with Row", () => {
    const all = from(users);
    const picked = all.pick("email", "name");
    const pickedAgain = picked.pick("email", "name");
    type Contact = Pick<User, "email" | "name">;
    expectTypeOf<(typeof all)["~row"]>().toEqualTypeOf<User>();
    expectTypeOf<(typeof picked)["~row"]>().toEqualTypeOf<Contact>();
    expectTypeOf<(typeof pickedAgain)["~row"]>().toEqualTypeOf<Contact>();
  });

  it("accepts NewRow with a value or an expression for each column", () => {
    const builder = insert(users);
    type Values = WithExpressions<NewRow<typeof users>>;
    expectTypeOf<typeof builder.values>().parameter(0).toEqualTypeOf<Values>();
    expectTypeOf<typeof builder.valuesMany>().parameter(0).toEqualTypeOf<readonly Values[]>();
  });

  it("gives read and write callbacks the same Row and SQL classes", () => {
    const selected = from(users);
    const deleted = deleteFrom(users);
    const inserted = insert(users).values({ email: "a" });
    const updated = update(users).set({
      email: (u) => {
        expectTypeOf(u).toEqualTypeOf<UserRefs>();
        return sql.expr<string>`lower(${u.email})`;
      },
    });
    expectTypeOf<typeof selected.where>().parameter(0).parameter(0).toEqualTypeOf<UserRefs>();
    expectTypeOf<typeof inserted.returning>().parameter(0).parameter(0).toEqualTypeOf<UserRefs>();
    expectTypeOf<typeof updated.where>().parameter(0).parameter(0).toEqualTypeOf<UserRefs>();
    expectTypeOf<typeof deleted.where>().parameter(0).parameter(0).toEqualTypeOf<UserRefs>();
  });

  it("keeps the joined Row intact until after a left join", () => {
    const inner = from(users).innerJoin(users, (a, b) => {
      expectTypeOf(b).toEqualTypeOf<UserRefs>();
      return a.id.eq(b.id);
    });
    const left = from(users).leftJoin(users, (a, b) => {
      expectTypeOf(b).toEqualTypeOf<UserRefs>();
      return a.id.eq(b.id);
    });
    expectTypeOf<typeof inner.where>().parameter(0).parameter(0).toEqualTypeOf<UserRefs>();
    expectTypeOf<typeof inner.where>().parameter(0).parameter(1).toEqualTypeOf<UserRefs>();
    expectTypeOf<typeof left.where>()
      .parameter(0)
      .parameter(1)
      .toEqualTypeOf<Refs<NullableUser, Classes>>();
  });
});
