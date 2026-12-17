/** Dependency-Track response types the module reads, and how findings are shaped for the model. */
import type { FindingRefs } from "./refs.js";

/** A row of GET /api/v1/finding and /api/v1/finding/project/{uuid} (model/Finding.java). */
export interface FindingRow {
  component: { uuid: string; name: string; group?: string; version?: string; purl?: string; project: string; projectName?: string; projectVersion?: string };
  vulnerability: {
    uuid: string;
    source?: string;
    vulnId: string;
    title?: string;
    severity?: string;
    cvssV3BaseScore?: number;
    cvssV4Score?: number;
    epssScore?: number;
    isKev?: boolean;
    published?: number | string;
    aliases?: Alias[];
  };
  analysis?: { state?: string; isSuppressed?: boolean; detail?: string };
}

/** A VulnerabilityAlias: one id per source that names the same vulnerability. */
export type Alias = Partial<Record<"cveId" | "ghsaId" | "osvId" | "snykId" | "sonatypeId" | "vulnDbId" | "gsdId" | "cxId" | "internalId", string>>;

/** GET /api/v1/vulnerability/source/{source}/vuln/{vulnId} (model/Vulnerability.java). */
export interface VulnRecord {
  uuid: string;
  vulnId: string;
  source: string;
  title?: string;
  severity?: string;
  cvssV3BaseScore?: number;
  cvssV4Score?: number;
  epssScore?: number;
  isKev?: boolean;
  published?: number | string;
  aliases?: Alias[];
}

/** GET /api/v1/project/{uuid} and the concise listing. */
export interface ProjectRecord {
  uuid: string;
  name: string;
  version?: string;
  classifier?: string;
  tags?: { name: string }[];
  active?: boolean;
  isLatest?: boolean;
  lastBomImport?: number | string;
}

/** Analysis states that close a finding; with suppression, a closed finding is "triaged". */
export const CLOSED_STATES = new Set(["NOT_AFFECTED", "FALSE_POSITIVE", "RESOLVED"]);

export const isClosed = (f: FindingRow): boolean => !!f.analysis?.isSuppressed || CLOSED_STATES.has(f.analysis?.state ?? "");

/** Severities from most to least severe, as Dependency-Track names them. */
export const SEVERITIES = ["CRITICAL", "HIGH", "MEDIUM", "LOW", "INFO", "UNASSIGNED"] as const;
export const severityOrder = (s: string | undefined): number => {
  const i = SEVERITIES.indexOf((s ?? "UNASSIGNED") as (typeof SEVERITIES)[number]);
  return i < 0 ? SEVERITIES.length : i;
};

/** `YYYY-MM-DD` of an epoch-millisecond or ISO date, or undefined. */
export function day(v: number | string | undefined | null): string | undefined {
  if (v === undefined || v === null || v === "") return undefined;
  const d = new Date(typeof v === "number" ? v : String(v));
  return Number.isNaN(d.getTime()) ? undefined : d.toISOString().slice(0, 10);
}

export const label = (name: string, version?: string) => (version ? `${name} ${version}` : name);

export const byNameThenVersion = <T extends { name: string; version?: string }>(a: T, b: T) =>
  a.name.localeCompare(b.name) || (a.version ?? "").localeCompare(b.version ?? "", undefined, { numeric: true });

/** Every id an alias list names. */
export function aliasIds(aliases: Alias[] | undefined): string[] {
  const out: string[] = [];
  for (const a of aliases ?? []) for (const v of Object.values(a)) if (typeof v === "string" && v.trim()) out.push(v.trim());
  return out;
}

/** A finding as tools list it: component, the id as recorded, analysis state when set, and its ref. */
export function findingView(f: FindingRow, refs: FindingRefs, project: { name: string; version?: string }): Record<string, unknown> {
  const c = f.component;
  const out: Record<string, unknown> = { name: c.name };
  if (c.group) out.group = c.group;
  if (c.version) out.version = c.version;
  if (c.purl) out.purl = c.purl;
  out.vulnId = f.vulnerability.vulnId;
  if (f.analysis?.state && f.analysis.state !== "NOT_SET") out.state = f.analysis.state;
  if (f.analysis?.isSuppressed) out.suppressed = true;
  out.ref = refs.idFor({
    projectUuid: c.project,
    componentUuid: c.uuid,
    vulnUuid: f.vulnerability.uuid,
    project: label(project.name, project.version),
    component: label(c.name, c.version),
    vulnId: f.vulnerability.vulnId,
  });
  return out;
}

/** Runs `fn` over `items`, at most `limit` at a time, keeping the order. */
export async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}
