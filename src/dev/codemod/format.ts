export type ReplayStep = {
  readonly filename: string;
  readonly body: string;
  readonly noTransaction: boolean;
};

export type ToolFile = { readonly filename: string; readonly content: string };
export type EncodedFile = ToolFile & { readonly version: string };

export type ImportAdapter = {
  decode(files: readonly ToolFile[]): {
    readonly steps: readonly (ReplayStep & { readonly version: string })[];
    readonly losses: readonly string[];
  };
};

export type EjectAdapter = {
  encode(steps: readonly ReplayStep[]): {
    readonly files: readonly EncodedFile[];
    readonly losses: readonly string[];
  };
};
