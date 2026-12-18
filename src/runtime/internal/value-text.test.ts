import { describe, expect, it } from "vitest";
import { formatTimestamp } from "./timestamp-text.ts";
import { parseBytea, parseDate, parseTimestamp } from "./value-text.ts";

describe("parseDate", () => {
  it.each(["2024-02-29", "0044-03-15 BC", "10000-01-01", "infinity", "-infinity"])(
    "passes %s through",
    (text) => {
      expect(parseDate(text)).toBe(text);
    },
  );

  it.each(["x2024-02-29", "2024-02-29x", "2024-02-29 BCE", "04/03/2024", "--infinity"])(
    "refuses %s, naming it",
    (text) => {
      expect(() => parseDate(text)).toThrow(`Can't read date "${text}" as YYYY-MM-DD`);
    },
  );
});

describe("parseTimestamp", () => {
  it("reads a timestamp as UTC, and an offset as the instant it names", () => {
    expect(parseTimestamp("2024-02-29 12:34:56")).toStrictEqual(new Date("2024-02-29T12:34:56Z"));
    expect(parseTimestamp("2024-02-29 12:34:56+09:18:59")).toStrictEqual(
      new Date("2024-02-29T03:15:57Z"),
    );
    expect(parseTimestamp("2024-02-29 12:34:56-03:30")).toStrictEqual(
      new Date("2024-02-29T16:04:56Z"),
    );
  });

  it("keeps three digits of the fraction, padding a shorter one", () => {
    expect(parseTimestamp("2024-02-29 12:34:56.123456").getUTCMilliseconds()).toBe(123);
    expect(parseTimestamp("2024-02-29 12:34:56.5").getUTCMilliseconds()).toBe(500);
  });

  it("reads BC years", () => {
    expect(parseTimestamp("0044-03-15 12:00:00.5 BC")).toStrictEqual(
      new Date("-000043-03-15T12:00:00.500Z"),
    );
  });

  it.each([
    "x2024-02-29 12:34:56",
    "2024-02-29 12:34:56x",
    "2024-02-29 12:34:56 AD",
    "infinity",
    "275761-01-01 00:00:00",
  ])("refuses %s, naming it", (text) => {
    expect(() => parseTimestamp(text)).toThrow(`Can't read timestamp "${text}" as a Date`);
  });
});

describe("formatTimestamp", () => {
  it("writes the year of a CE date, padded to four digits", () => {
    expect(formatTimestamp(new Date("0099-01-02T03:04:05.006Z"))).toBe(
      "0099-01-02 03:04:05.006+00",
    );
  });

  it("writes year 0 as 1 BC and a negative year as its BC number", () => {
    expect(formatTimestamp(new Date("0000-06-01T00:00:00Z"))).toBe("0001-06-01 00:00:00.000+00 BC");
    expect(formatTimestamp(new Date("-000043-03-15T12:00:00.500Z"))).toBe(
      "0044-03-15 12:00:00.500+00 BC",
    );
  });
});

// Postgres's escape output: a printable ASCII byte as itself, a backslash doubled, and any other
// byte as a backslash and three octal digits.
function escapeFormat(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => {
    if (byte === 0x5c) return String.raw`\\`;
    if (byte < 0x20 || byte > 0x7e) return `\\${byte.toString(8).padStart(3, "0")}`;
    return String.fromCodePoint(byte);
  }).join("");
}

describe("parseBytea", () => {
  it("reads hex pairs as bytes, in order", () => {
    expect(parseBytea(String.raw`\x00ff1080`)).toStrictEqual(Uint8Array.of(0, 255, 16, 128));
    expect(parseBytea(String.raw`\x`)).toStrictEqual(new Uint8Array());
  });

  it("reads escape format, every byte value in order", () => {
    const bytes = Uint8Array.from({ length: 256 }, (_, index) => index);
    expect(parseBytea(escapeFormat(bytes))).toStrictEqual(bytes);
  });

  it("reads empty escape text as no bytes", () => {
    expect(parseBytea("")).toStrictEqual(new Uint8Array());
  });

  it("reads doubled backslashes and octal escapes side by side", () => {
    expect(parseBytea(String.raw`a\\\\\001\\b\377`)).toStrictEqual(
      Uint8Array.of(0x61, 0x5c, 0x5c, 1, 0x5c, 0x62, 0xff),
    );
  });

  it.each([
    ["\\", 0],
    ["ab\\\\\\", 4],
    [String.raw`\4`, 0],
    [String.raw`\01`, 0],
    [String.raw`\400`, 0],
    [String.raw`\018`, 0],
    [String.raw`\a00`, 0],
    ["a\nb", 1],
    ["é", 0],
    ["\u007F", 0],
  ])("refuses malformed escape text %j, naming the offset", (text, offset) => {
    expect(() => parseBytea(text)).toThrow(
      `Can't read bytea at offset ${offset}: ${JSON.stringify(text.slice(offset, offset + 20))}`,
    );
  });

  it("keeps a long bad input out of the message", () => {
    const text = `${"a".repeat(1000)}\\z${"b".repeat(1000)}`;
    expect(() => parseBytea(text)).toThrow(/^Can't read bytea at offset 1000: .{1,40}$/u);
  });

  it("reads a 10 MB escape-format string", () => {
    const size = 10 * 1024 * 1024;
    const text = `${"a".repeat(size - 1)}\\\\`;
    const bytes = parseBytea(text);
    expect(bytes).toHaveLength(size);
    expect(bytes[0]).toBe(0x61);
    expect(bytes[size - 1]).toBe(0x5c);
  });
});
