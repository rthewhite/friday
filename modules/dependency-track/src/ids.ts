/** Vulnerability ids as the tools accept them, and where Dependency-Track keeps their records. */
import { invalid } from "./errors.js";

export const MAX_ID_LENGTH = 64;
const ID_CHARS = /^[A-Za-z0-9._:-]+$/;

export type Source = "NVD" | "GITHUB" | "OSV";

/**
 * The id as Dependency-Track spells it: CVE ids in upper case, GHSA ids with an upper-case prefix and a lower-case
 * rest, anything else with its leading letters before the first - in upper case (pysec-2021-19 is PYSEC-2021-19) and
 * the rest as given. Refuses empty, over-long or oddly spelled ids.
 */
export function normalizeId(raw: unknown): string {
  const id = typeof raw === "string" ? raw.trim() : "";
  if (!id) throw invalid("Give a vulnerability id, such as CVE-2021-44228 or GHSA-jfh8-c2jp-5v3q.");
  if (id.length > MAX_ID_LENGTH) throw invalid(`That vulnerability id is longer than ${MAX_ID_LENGTH} characters.`);
  if (!ID_CHARS.test(id) || !/[A-Za-z0-9]/.test(id)) throw invalid(`"${id}" isn't a vulnerability id: use only letters, digits, -, _, . and :, such as CVE-2021-44228.`);
  if (/^cve-/i.test(id)) return id.toUpperCase();
  if (/^ghsa-/i.test(id)) return `GHSA-${id.slice(5).toLowerCase()}`;
  return id.replace(/^[A-Za-z]+-/, (prefix) => prefix.toUpperCase());
}

/** The sources to look a normalized id up in, in the order their record is preferred. */
export function sourcesFor(id: string): Source[] {
  if (id.startsWith("CVE-")) return ["NVD", "GITHUB", "OSV"];
  if (id.startsWith("GHSA-")) return ["GITHUB", "OSV"];
  return ["OSV"];
}
