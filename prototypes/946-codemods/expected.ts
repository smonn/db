export type Equal<X, Y> =
  (<T>() => T extends X ? 1 : 2) extends (<T>() => T extends Y ? 1 : 2) ? true : false;
export type Expect<T extends true> = T;

export type ExpectedFile = {
  readonly name: string;
  readonly forward: string;
  readonly transactional: boolean;
  readonly applied: boolean;
};

export type ExpectedPlan = {
  readonly files: readonly ExpectedFile[];
  readonly appliedKeys: readonly string[];
  readonly losses: readonly string[];
};
