// Log key for an explanation: one record per (book, sentence), short and stable across devices.
import { collapseWhitespace } from '../lookup/passage.ts';

const OFFSET = 0xcbf29ce484222325n;
const PRIME = 0x100000001b3n;
const MASK = 0xffffffffffffffffn;
const encoder = new TextEncoder();

/** FNV-1a 64 over the UTF-8 bytes, as 16 lowercase hex digits (the server's `fnv1a64`). */
export function fnv1a64hex(s: string): string {
  let h = OFFSET;
  for (const b of encoder.encode(s)) h = ((h ^ BigInt(b)) * PRIME) & MASK;
  return h.toString(16).padStart(16, '0');
}

export function explainKey(book: string, sentence: string): string {
  return fnv1a64hex(book + '\0' + collapseWhitespace(sentence));
}
