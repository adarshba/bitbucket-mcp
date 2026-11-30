import { CHARS_PER_TOKEN, MAX_RESULT_TOKENS, TRUNCATION_MARKER as MARKER } from "$constants";
import type { Json } from "$types";

export const MAX_CHARS = MAX_RESULT_TOKENS * CHARS_PER_TOKEN;
const MARKER_ROOM = 48;
const MIN_SLOT = 16;

function size(value: Json): number {
  return JSON.stringify(value).length;
}

function shrinkString(value: string, budget: number): string {
  return `${value.slice(0, Math.max(0, budget - MARKER_ROOM))} ${MARKER} ${value.length} chars`;
}

function shrinkArray(items: Json[], budget: number): Json[] {
  const out: Json[] = [];
  let used = 2;
  for (const item of items) {
    const room = budget - used - MARKER_ROOM;
    if (room < MIN_SLOT) break;
    const kept = shrink(item, room);
    const cost = size(kept) + 1;
    if (used + cost > budget - MARKER_ROOM) break;
    out.push(kept);
    used += cost;
  }
  if (out.length < items.length) out.push(`${MARKER} ${items.length - out.length} more items`);
  return out;
}

function shrinkObject(value: { [key: string]: Json }, budget: number): { [key: string]: Json } {
  const entries = Object.entries(value);
  const keys = entries.reduce((total, [key]) => total + key.length + 4, 2);
  let remaining = budget - keys;
  let count = entries.length;
  const shrunk = new Map<string, Json>();
  for (const [key, child] of entries.toSorted(([, a], [, b]) => size(a) - size(b))) {
    const kept = shrink(child, Math.max(MIN_SLOT, Math.floor(remaining / count)));
    shrunk.set(key, kept);
    remaining -= size(kept);
    count--;
  }
  return Object.fromEntries(entries.map(([key]) => [key, shrunk.get(key) ?? null]));
}

function shrink(value: Json, budget: number): Json {
  if (size(value) <= budget) return value;
  if (typeof value === "string") return shrinkString(value, budget);
  if (Array.isArray(value)) return shrinkArray(value, budget);
  if (typeof value === "object" && value !== null) return shrinkObject(value, budget);
  return value;
}

export function format(value: Json, truncate: boolean): string {
  const pretty = JSON.stringify(value, null, 2);
  if (!truncate || pretty.length <= MAX_CHARS) return pretty;
  const compact = JSON.stringify(value);
  if (compact.length <= MAX_CHARS) return compact;

  for (let budget = MAX_CHARS; budget > MAX_CHARS / 16; budget = Math.floor(budget * 0.8)) {
    const text = JSON.stringify(shrink(value, budget));
    if (text.length <= MAX_CHARS) return text;
  }
  // Escaping at most doubles compact JSON, so half the budget always fits.
  return JSON.stringify({ [MARKER]: compact.slice(0, MAX_CHARS / 2 - MARKER_ROOM) });
}
