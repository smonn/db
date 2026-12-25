type Listener = (event: string, filename: string | null) => void;

/** Stands in for a watcher of `fs.watch`, whose events differ in kind and timing per platform. */
export class FakeWatcher {
  readonly directory: string;
  open = true;
  readonly #listener: Listener;
  readonly #handlers = new Map<string, (error: Error) => void>();

  constructor(directory: string, listener: Listener) {
    this.directory = directory;
    this.#listener = listener;
  }

  /** Reports a change to `filename` in the directory, or with null one that names no file. */
  change(filename: string | null): void {
    this.#listener("rename", filename);
  }

  /** Emits `error`, which throws when nothing listens for it, as an EventEmitter does. */
  fail(error: Error): void {
    const handler = this.#handlers.get("error");
    if (handler === undefined) throw error;
    handler(error);
  }

  on(event: string, handler: (error: Error) => void): void {
    this.#handlers.set(event, handler);
  }

  close(): void {
    this.open = false;
  }
}

export type FakeFsWatch = {
  readonly watch: (directory: string, listener: Listener) => FakeWatcher;
  /** Makes the next `watch` call throw, as for a directory deleted just before it. */
  failOnce(): void;
  /** Every watcher opened on `directory`, closed ones included, in order. */
  on(directory: string): FakeWatcher[];
  openDirectories(): string[];
  reset(): void;
};

function fakeFsWatch(): FakeFsWatch {
  let opened: FakeWatcher[] = [];
  let failing = false;
  return {
    watch(directory, listener) {
      if (failing) {
        failing = false;
        throw new Error(`ENOENT: no such file or directory, watch '${directory}'`);
      }
      const watcher = new FakeWatcher(directory, listener);
      opened.push(watcher);
      return watcher;
    },
    failOnce() {
      failing = true;
    },
    on: (directory) => opened.filter((watcher) => watcher.directory === directory),
    openDirectories: () =>
      opened
        .filter(({ open }) => open)
        .map(({ directory }) => directory)
        .toSorted(),
    reset() {
      opened = [];
      failing = false;
    },
  };
}

/** The one stand-in of a test file, which its `node:fs` mock and its tests share. */
export const fsWatch: FakeFsWatch = fakeFsWatch();
