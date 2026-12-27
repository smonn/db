export const MAX_NAME_BYTES = 63;

const encoder = new TextEncoder();

export function nameByteLength(name: string): number {
  return encoder.encode(name).length;
}

/** Cuts the name at a whole code point and keeps the suffix intact. */
export function nameWithSuffix(name: string, suffix: string): string {
  const limit = MAX_NAME_BYTES - nameByteLength(suffix);
  let prefix = "";
  let size = 0;
  for (const character of name) {
    size += nameByteLength(character);
    if (size > limit) break;
    prefix += character;
  }
  return `${prefix}${suffix}`;
}
