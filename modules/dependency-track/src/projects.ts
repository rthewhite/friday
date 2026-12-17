/** "What's vulnerable on host X?": one project's counts and open findings, and the portfolio summary. */
import type { DtrackClient } from "./client.js";
import { invalid, notFound } from "./errors.js";
import type { FindingRefs } from "./refs.js";
import { byNameThenVersion, day, isClosed, label, severityOrder, type FindingRow, type ProjectRecord } from "./shape.js";

export const MAX_FINDINGS_READ = 500;
export const MAX_FINDINGS_LISTED = 50;
export const MAX_CANDIDATES = 10;
export const MIN_SEVERITIES = ["CRITICAL", "HIGH", "MEDIUM", "LOW"] as const;

interface Metrics {
  critical?: number;
  high?: number;
  medium?: number;
  low?: number;
  unassigned?: number;
  suppressed?: number;
  findingsTotal?: number;
  findingsAudited?: number;
  projects?: number;
  vulnerableProjects?: number;
  components?: number;
  vulnerableComponents?: number;
  inheritedRiskScore?: number;
  lastOccurrence?: number | string;
}

export interface ProjectFindingsArgs {
  project?: unknown;
  version?: unknown;
  minSeverity?: unknown;
  includeSuppressed?: unknown;
}

const time = (v: number | string | undefined) => {
  if (v === undefined) return undefined;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
};

/** The project a name (and optional version) means, as the spec's resolution order has it. */
async function resolveProject(client: DtrackClient, name: string, version: string): Promise<string> {
  if (version) {
    const p = await client.get<ProjectRecord>("/v1/project/lookup", { name, version }, "VIEW_PORTFOLIO", `There is no project ${name} version ${version} in Dependency-Track.`);
    return p.uuid;
  }
  const exact = (await client.pages<ProjectRecord>("/v1/project/concise", { name, active: true }, "VIEW_PORTFOLIO", 100)).rows.filter((p) => p.name === name);
  if (exact.length === 1) return exact[0]!.uuid;
  if (exact.length > 1) {
    const latest = exact.find((p) => p.isLatest);
    if (latest) return latest.uuid;
    const stamp = (p: ProjectRecord) => (p.lastBomImport === undefined ? 0 : new Date(p.lastBomImport).getTime() || 0);
    return [...exact].sort((a, b) => stamp(b) - stamp(a))[0]!.uuid;
  }
  const like = (await client.pages<ProjectRecord>("/v1/project", { searchText: name, excludeInactive: true }, "VIEW_PORTFOLIO", MAX_CANDIDATES + 1)).rows;
  if (like.length === 1) return like[0]!.uuid;
  if (like.length > 1) {
    const names = [...like].sort(byNameThenVersion).slice(0, MAX_CANDIDATES).map((p) => label(p.name, p.version));
    throw invalid(`No project is named exactly "${name}". Which one do you mean: ${names.join(", ")}${like.length > MAX_CANDIDATES ? ", or more" : ""}?`);
  }
  throw notFound(`No active project in Dependency-Track matches "${name}".`);
}

export async function projectFindings(client: DtrackClient, refs: FindingRefs, args: ProjectFindingsArgs): Promise<Record<string, unknown>> {
  const name = typeof args.project === "string" ? args.project.trim() : "";
  const version = typeof args.version === "string" ? args.version.trim() : "";
  if (!name) throw invalid("Give a project name, such as a host name.");
  let min: string | undefined;
  if (args.minSeverity !== undefined && args.minSeverity !== null && args.minSeverity !== "") {
    min = String(args.minSeverity).trim().toUpperCase();
    if (!(MIN_SEVERITIES as readonly string[]).includes(min)) throw invalid(`minSeverity must be one of ${MIN_SEVERITIES.join(", ")}.`);
  }
  const includeSuppressed = args.includeSuppressed === true;

  const uuid = await resolveProject(client, name, version);
  const [project, metrics, findings] = await Promise.all([
    client.get<ProjectRecord>(`/v1/project/${encodeURIComponent(uuid)}`, {}, "VIEW_PORTFOLIO", `The project ${name} no longer exists in Dependency-Track.`),
    client.find<Metrics>(`/v1/metrics/project/${encodeURIComponent(uuid)}/current`, {}, "VIEW_PORTFOLIO"),
    // Most severe first, so the findings read are the worst ones when the project has more than Friday reads.
    client.pages<FindingRow>(
      `/v1/finding/project/${encodeURIComponent(uuid)}`,
      { ...(includeSuppressed ? { suppressed: true } : {}), sortName: "vulnerability.severity", sortOrder: "desc" },
      "VIEW_VULNERABILITY",
      MAX_FINDINGS_READ,
    ),
  ]);
  // Past the cap the list is still complete for minSeverity when the findings read already go below it.
  const last = findings.rows.at(-1);
  const incomplete = findings.incomplete && !(min && last && severityOrder(last.vulnerability.severity) > severityOrder(min));

  let rows = findings.rows;
  if (!includeSuppressed) rows = rows.filter((f) => !isClosed(f));
  if (min) rows = rows.filter((f) => severityOrder(f.vulnerability.severity) <= severityOrder(min));
  rows = [...rows].sort((a, b) => severityOrder(a.vulnerability.severity) - severityOrder(b.vulnerability.severity) || a.vulnerability.vulnId.localeCompare(b.vulnerability.vulnId));

  const out: Record<string, unknown> = { project: projectView(project) };
  if (metrics) {
    out.counts = {
      critical: metrics.critical ?? 0,
      high: metrics.high ?? 0,
      medium: metrics.medium ?? 0,
      low: metrics.low ?? 0,
      unassigned: metrics.unassigned ?? 0,
      suppressed: metrics.suppressed ?? 0,
      total: metrics.findingsTotal ?? 0,
    };
  }
  out.findings = rows.slice(0, MAX_FINDINGS_LISTED).map((f) => {
    const c = f.component, v = f.vulnerability;
    const view: Record<string, unknown> = { vulnId: v.vulnId, severity: v.severity ?? "UNASSIGNED" };
    if (v.title) view.title = v.title;
    view.name = c.name;
    if (c.version) view.version = c.version;
    if (c.purl) view.purl = c.purl;
    if (f.analysis?.state && f.analysis.state !== "NOT_SET") view.state = f.analysis.state;
    if (f.analysis?.isSuppressed) view.suppressed = true;
    view.ref = refs.idFor({
      projectUuid: project.uuid, componentUuid: c.uuid, vulnUuid: v.uuid,
      project: label(project.name, project.version), component: label(c.name, c.version), vulnId: v.vulnId,
    });
    return view;
  });
  if (incomplete) {
    out.incomplete = true;
    out.note =
      `Friday reads the ${MAX_FINDINGS_READ} most severe of the project's ${findings.total ?? "many"} findings, so less severe ones are left out` +
      `${min ? `, and there may be more of ${min} or worse` : ""}.${out.counts ? " The counts cover all of them." : ""}`;
  } else if (rows.length > MAX_FINDINGS_LISTED) {
    out.findingsNotListed = rows.length - MAX_FINDINGS_LISTED;
  } else if (!rows.length) {
    out.note = `${label(project.name, project.version)} has no ${includeSuppressed ? "" : "open "}findings${min ? ` of ${min} or worse` : ""}.`;
  }
  return out;
}

function projectView(p: ProjectRecord): Record<string, unknown> {
  const out: Record<string, unknown> = { name: p.name };
  if (p.version) out.version = p.version;
  const tags = (p.tags ?? []).map((t) => t.name).filter(Boolean);
  if (tags.length) out.tags = tags;
  if (p.classifier) out.classifier = p.classifier;
  const imported = day(p.lastBomImport);
  if (imported) out.lastBomImport = imported;
  return out;
}

export async function portfolioSummary(client: DtrackClient): Promise<Record<string, unknown>> {
  const m = await client.find<Metrics>("/v1/metrics/portfolio/current", {}, "VIEW_PORTFOLIO");
  if (!m) return { note: "Dependency-Track hasn't computed portfolio metrics yet. Try again in a few minutes." };
  const out: Record<string, unknown> = {
    projects: m.projects ?? 0,
    vulnerableProjects: m.vulnerableProjects ?? 0,
    components: m.components ?? 0,
    vulnerableComponents: m.vulnerableComponents ?? 0,
    findings: {
      critical: m.critical ?? 0,
      high: m.high ?? 0,
      medium: m.medium ?? 0,
      low: m.low ?? 0,
      unassigned: m.unassigned ?? 0,
      total: m.findingsTotal ?? 0,
      audited: m.findingsAudited ?? 0,
      suppressed: m.suppressed ?? 0,
    },
    inheritedRiskScore: m.inheritedRiskScore ?? 0,
  };
  const computed = time(m.lastOccurrence);
  if (computed) out.computedAt = computed;
  return out;
}
