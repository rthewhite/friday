/**
 * "Are we vulnerable to X, and where?" (design: portfolio findings, alias resolution, project details).
 *
 * 1. Look the id up in the sources that may hold it; collect the aliases of every record found (at most 10 ids).
 * 2. Read the portfolio's findings of each id (suppressed included, inactive projects not), keeping exact matches
 *    only: Dependency-Track's text filter matches substrings. At most 500 rows are read in all.
 * 3. Group per project: open findings make a project affected, a project with only closed ones is triaged.
 * 4. Add tags and classifier to the listed projects.
 */
import type { DtrackClient } from "./client.js";
import { normalizeId, sourcesFor } from "./ids.js";
import type { FindingRefs } from "./refs.js";
import {
  aliasIds, byNameThenVersion, day, findingView, isClosed, mapLimit,
  type FindingRow, type ProjectRecord, type VulnRecord,
} from "./shape.js";

export const MAX_IDS = 10;
export const MAX_FINDINGS = 500;
export const MAX_AFFECTED = 25;
export const MAX_TRIAGED = 10;
export const PROJECT_CONCURRENCY = 4;

export const COVERAGE = "This only covers projects whose SBOM is in Dependency-Track.";

interface ProjectGroup {
  uuid: string;
  name: string;
  version?: string;
  open: FindingRow[];
  closed: FindingRow[];
}

function vulnerabilityView(id: string, record: VulnRecord | undefined, aliases: string[]): Record<string, unknown> {
  const out: Record<string, unknown> = { id };
  if (!record) return out;
  out.source = record.source;
  if (record.title) out.title = record.title;
  if (record.severity) out.severity = record.severity;
  const cvss = record.cvssV3BaseScore ?? record.cvssV4Score;
  if (typeof cvss === "number") out.cvss = cvss;
  if (typeof record.epssScore === "number") out.epss = record.epssScore;
  out.kev = !!record.isKev;
  const published = day(record.published);
  if (published) out.published = published;
  const others = aliases.filter((a) => a !== id);
  if (others.length) out.aliases = others;
  return out;
}

export async function vulnerabilityImpact(client: DtrackClient, refs: FindingRefs, rawId: unknown): Promise<Record<string, unknown>> {
  const id = normalizeId(rawId);

  const records = await Promise.all(
    sourcesFor(id).map((source) => client.find<VulnRecord>(`/v1/vulnerability/source/${source}/vuln/${encodeURIComponent(id)}`, {}, "VIEW_PORTFOLIO")),
  );
  const found = records.filter((r): r is VulnRecord => !!r);
  const ids = [...new Set([id, ...found.flatMap((r) => [r.vulnId, ...aliasIds(r.aliases)])])].slice(0, MAX_IDS);
  const wanted = new Set(ids.map((i) => i.toLowerCase()));

  const rows = new Map<string, FindingRow>();
  let read = 0;
  let incomplete = false;
  for (const searchId of ids) {
    const remaining = MAX_FINDINGS - read;
    if (remaining <= 0) {
      incomplete = true;
      break;
    }
    const page = await client.pages<FindingRow>(
      "/v1/finding",
      { showSuppressed: true, textSearchField: "VULNERABILITY_ID", textSearchInput: searchId },
      "VIEW_VULNERABILITY",
      remaining,
    );
    read += page.rows.length;
    if (page.incomplete) incomplete = true;
    for (const f of page.rows) {
      if (!wanted.has(String(f.vulnerability?.vulnId ?? "").toLowerCase())) continue; // substring matches of a longer id
      rows.set(`${f.component.uuid}:${f.vulnerability.uuid}`, f);
    }
  }

  const groups = new Map<string, ProjectGroup>();
  for (const f of rows.values()) {
    const uuid = f.component.project;
    let g = groups.get(uuid);
    if (!g) {
      g = { uuid, name: f.component.projectName ?? uuid, ...(f.component.projectVersion ? { version: f.component.projectVersion } : {}), open: [], closed: [] };
      groups.set(uuid, g);
    }
    (isClosed(f) ? g.closed : g.open).push(f);
  }
  const all = [...groups.values()].sort(byNameThenVersion);
  const affected = all.filter((g) => g.open.length > 0);
  const triaged = all.filter((g) => g.open.length === 0);
  const listedAffected = affected.slice(0, MAX_AFFECTED);
  const listedTriaged = triaged.slice(0, MAX_TRIAGED);

  const details = new Map<string, ProjectRecord>();
  await mapLimit([...listedAffected, ...listedTriaged], PROJECT_CONCURRENCY, async (g) => {
    try {
      const p = await client.find<ProjectRecord>(`/v1/project/${encodeURIComponent(g.uuid)}`, {}, "VIEW_PORTFOLIO");
      if (p) details.set(g.uuid, p);
    } catch {
      // listed without tags and classifier
    }
  });

  const projectView = (g: ProjectGroup, findings: FindingRow[]) => {
    const out: Record<string, unknown> = { name: g.name };
    if (g.version) out.version = g.version;
    const p = details.get(g.uuid);
    const tags = (p?.tags ?? []).map((t) => t.name).filter(Boolean);
    if (tags.length) out.tags = tags;
    if (p?.classifier) out.classifier = p.classifier;
    out.findings = findings.map((f) => findingView(f, refs, g));
    return out;
  };

  const openFindings = affected.reduce((n, g) => n + g.open.length, 0);
  const aliases = [...new Set(found.flatMap((r) => [r.vulnId, ...aliasIds(r.aliases)]))];
  const result: Record<string, unknown> = {
    vulnerability: vulnerabilityView(id, found[0], aliases),
    affected: listedAffected.map((g) => projectView(g, g.open)),
  };
  if (affected.length > MAX_AFFECTED) result.affectedNotListed = affected.length - MAX_AFFECTED;
  result.triaged = listedTriaged.map((g) => projectView(g, g.closed));
  if (triaged.length > MAX_TRIAGED) result.triagedNotListed = triaged.length - MAX_TRIAGED;
  result.totals = { affectedProjects: affected.length, triagedProjects: triaged.length, openFindings };

  const notes: string[] = [];
  if (!found.length && !rows.size) notes.push(`Dependency-Track doesn't know ${id}: no source it mirrors has a record of it, and no project has a finding of it.`);
  else if (!affected.length && !triaged.length) notes.push(`No project in Dependency-Track has ${id}.`);
  else if (!affected.length) notes.push(`No project has an open finding of ${id}; ${triaged.length} ${triaged.length === 1 ? "project has" : "projects have"} it triaged.`);
  if (!affected.length) notes.push(COVERAGE);
  if (incomplete) {
    result.incomplete = true;
    notes.push(`Dependency-Track has more findings than Friday reads (${MAX_FINDINGS}), so this list is incomplete.`);
  }
  if (notes.length) result.note = notes.join(" ");
  return result;
}
