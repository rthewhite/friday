/**
 * A task's log as the tools return it (design D7): lines without colour codes, the last `lines` of them (or of those
 * matching `match`), each cut to 500 characters, the oldest dropped until the rest fits in 8000.
 */
import type { TaskOutputLine } from "./types.js";

export const DEFAULT_LINES = 40;
export const MAX_LINES = 200;
export const MAX_LINE_CHARS = 500;
export const MAX_TOTAL_CHARS = 8000;

// CSI (colours, cursor), OSC (titles, links; ended by BEL or ST) and the remaining two-character escapes.
const ANSI = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\-_]/g;

export const stripAnsi = (s: string): string => s.replace(ANSI, "");

/** Every output line, in order, without escapes, carriage returns or trailing spaces; trailing blank lines dropped. */
export function outputLines(items: TaskOutputLine[]): string[] {
  const lines: string[] = [];
  for (const item of items) {
    if (typeof item?.output !== "string") continue;
    for (const line of item.output.split("\n")) lines.push(stripAnsi(line).replace(/\r/g, "").trimEnd());
  }
  while (lines.length && !lines[lines.length - 1]!.trim()) lines.pop();
  return lines;
}

export function lineCount(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return DEFAULT_LINES;
  return Math.min(MAX_LINES, Math.max(1, Math.floor(value)));
}

export interface OutputTail {
  totalLines: number;
  matched?: number;
  lines: string[];
  truncated: boolean;
}

export function tail(all: string[], opts: { lines?: unknown; match?: unknown } = {}): OutputTail {
  const match = typeof opts.match === "string" ? opts.match.trim().toLowerCase() : "";
  const pool = match ? all.filter((l) => l.toLowerCase().includes(match)) : all;
  const lines = pool.slice(-lineCount(opts.lines)).map((l) => (l.length > MAX_LINE_CHARS ? `${l.slice(0, MAX_LINE_CHARS - 1)}…` : l));
  let total = lines.reduce((n, l) => n + l.length + 1, 0);
  let truncated = false;
  while (lines.length && total > MAX_TOTAL_CHARS) {
    total -= lines.shift()!.length + 1;
    truncated = true;
  }
  return { totalLines: all.length, ...(match && { matched: pool.length }), lines, truncated };
}
