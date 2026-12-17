/**
 * Triage behind a preview: dtrack_set_analysis checks everything, reads each finding's analysis and issues a token;
 * dtrack_confirm re-reads each finding, skips the ones that changed since the preview, and records the rest one at a
 * time (PUT /api/v1/analysis has no condition to send, so the re-read is the check).
 */
import type { CallUser } from "@friday/sdk";
import type { DtrackClient } from "./client.js";
import { DtrackError, invalid } from "./errors.js";
import type { FindingRef, FindingRefs } from "./refs.js";
import { mapLimit } from "./shape.js";
import type { Decision, PendingTriage, TokenStore } from "./tokens.js";

export const STATES = ["EXPLOITABLE", "IN_TRIAGE", "FALSE_POSITIVE", "NOT_AFFECTED", "RESOLVED"] as const;
export const JUSTIFICATIONS = [
  "CODE_NOT_PRESENT", "CODE_NOT_REACHABLE", "REQUIRES_CONFIGURATION", "REQUIRES_DEPENDENCY", "REQUIRES_ENVIRONMENT",
  "PROTECTED_BY_COMPILER", "PROTECTED_AT_RUNTIME", "PROTECTED_AT_PERIMETER", "PROTECTED_BY_MITIGATING_CONTROL",
] as const;
export const RESPONSES = ["CAN_NOT_FIX", "WILL_NOT_FIX", "UPDATE", "ROLLBACK", "WORKAROUND_AVAILABLE"] as const;
export const MAX_TRIAGE_FINDINGS = 50;
export const MAX_DETAILS = 2000;
const ANALYSIS_CONCURRENCY = 4;
/** Dependency-Track accepts only printable characters plus newlines and tabs in details and comments. */
const UNPRINTABLE = /[^\P{C}\n\r\t]/u;

export interface SetAnalysisArgs {
  findings?: unknown;
  state?: unknown;
  justification?: unknown;
  response?: unknown;
  details?: unknown;
  suppress?: unknown;
}

/** The analysis Dependency-Track has for a finding (GET /api/v1/analysis, AnalysisTrailResponse). */
interface Analysis {
  analysisState?: string;
  analysisJustification?: string;
  analysisResponse?: string;
  isSuppressed?: boolean;
}

/** A finding's analysis as previews show it; NOT_SET where Dependency-Track has none. */
export interface AnalysisView {
  state: string;
  justification: string;
  response: string;
  suppressed: boolean;
}

/**
 * What a decision makes of an analysis. Leaving NOT_AFFECTED clears the justification (it only means something there);
 * a justification or response the decision doesn't give stays as it was, and so does suppression.
 */
export function outcome(before: AnalysisView, d: Decision): AnalysisView {
  return {
    state: d.state,
    justification: d.state === "NOT_AFFECTED" ? (d.justification ?? before.justification) : "NOT_SET",
    response: d.response ?? before.response,
    suppressed: d.suppress ?? before.suppressed,
  };
}

function oneOf(value: unknown, allowed: readonly string[], name: string, required: boolean): string | undefined {
  if (value === undefined || value === null || value === "") {
    if (required) throw invalid(`${name} is required: one of ${allowed.join(", ")}.`);
    return undefined;
  }
  const v = String(value).trim().toUpperCase();
  if (!allowed.includes(v)) throw invalid(`${name} must be one of ${allowed.join(", ")}.`);
  return v;
}

/** All argument checks, before any request. */
function parse(args: SetAnalysisArgs, refs: FindingRefs): { decision: Decision; findings: { id: string; ref: FindingRef }[] } {
  const raw = typeof args.findings === "string" ? [args.findings] : args.findings;
  if (!Array.isArray(raw) || raw.length === 0) throw invalid("Give the refs of the findings to triage, from an earlier result.");
  const ids = [...new Set(raw.map((r) => (typeof r === "string" ? r.trim().toLowerCase() : String(r))))];
  if (ids.length > MAX_TRIAGE_FINDINGS) throw invalid(`At most ${MAX_TRIAGE_FINDINGS} findings can be triaged at once.`);

  const state = oneOf(args.state, STATES, "state", true)!;
  const justification = oneOf(args.justification, JUSTIFICATIONS, "justification", false);
  const response = oneOf(args.response, RESPONSES, "response", false);
  if (justification && state !== "NOT_AFFECTED") throw invalid("A justification only goes with state NOT_AFFECTED.");
  const details = typeof args.details === "string" ? args.details.trim() : "";
  if (!details) throw invalid("details is required: say why, in a sentence. It becomes the analysis details in Dependency-Track.");
  if (details.length > MAX_DETAILS) throw invalid(`details is longer than ${MAX_DETAILS} characters.`);
  if (UNPRINTABLE.test(details)) throw invalid("details may only contain printable characters.");
  if (args.suppress !== undefined && args.suppress !== null && typeof args.suppress !== "boolean") throw invalid("suppress must be true or false.");

  const findings = ids.map((id) => ({ id, ref: refs.get(id) }));
  const decision: Decision = { state, details };
  if (justification) decision.justification = justification;
  if (response) decision.response = response;
  if (typeof args.suppress === "boolean") decision.suppress = args.suppress;
  return { decision, findings };
}

async function currentAnalysis(client: DtrackClient, ref: FindingRef): Promise<AnalysisView> {
  const a = await client.find<Analysis>(
    "/v1/analysis",
    { project: ref.projectUuid, component: ref.componentUuid, vulnerability: ref.vulnUuid },
    "VIEW_VULNERABILITY",
  );
  return {
    state: a?.analysisState ?? "NOT_SET",
    justification: a?.analysisJustification ?? "NOT_SET",
    response: a?.analysisResponse ?? "NOT_SET",
    suppressed: !!a?.isSuppressed,
  };
}

const describe = (id: string, ref: FindingRef) => ({ ref: id, project: ref.project, component: ref.component, vulnId: ref.vulnId });

export async function previewAnalysis(
  client: DtrackClient, refs: FindingRefs, tokens: TokenStore, args: SetAnalysisArgs, user: CallUser | undefined,
): Promise<Record<string, unknown>> {
  const { decision, findings } = parse(args, refs);
  const withBefore = await mapLimit(findings, ANALYSIS_CONCURRENCY, async (f) => ({ ...f, before: await currentAnalysis(client, f.ref) }));
  const pending: PendingTriage = { userId: user?.id ?? null, decision, findings: withBefore };
  const { token, expiresInSeconds } = tokens.issue(pending);

  const out: Record<string, unknown> = {
    changes: withBefore.map((f) => ({
      ...describe(f.id, f.ref),
      from: f.before,
      to: outcome(f.before, decision),
    })),
  };
  if (decision.justification) out.justification = decision.justification;
  if (decision.response) out.response = decision.response;
  out.details = decision.details;
  out.token = token;
  out.expiresInSeconds = expiresInSeconds;
  out.note = "Nothing has changed yet. Read this to the user and call dtrack_confirm with the token only after they agree.";
  return out;
}

export async function confirmAnalysis(
  client: DtrackClient, tokens: TokenStore, token: unknown, user: CallUser | undefined,
): Promise<Record<string, unknown>> {
  const { decision, findings } = tokens.take(token, user?.id ?? null);
  const comment = user?.name ? `Set through Friday by ${user.name}.` : "Set through Friday.";
  const updated: Record<string, unknown>[] = [];
  const skipped: Record<string, unknown>[] = [];
  const failed: Record<string, unknown>[] = [];

  for (const f of findings) {
    const base = describe(f.id, f.ref);
    try {
      const now = await currentAnalysis(client, f.ref);
      if (now.state !== f.before.state || now.suppressed !== f.before.suppressed) {
        skipped.push({ ...base, reason: `changed meanwhile: it is now ${now.state}${now.suppressed ? ", suppressed" : ""}` });
        continue;
      }
      const body: Record<string, unknown> = {
        project: f.ref.projectUuid,
        component: f.ref.componentUuid,
        vulnerability: f.ref.vulnUuid,
        analysisState: decision.state,
        analysisDetails: decision.details,
        comment,
      };
      // Sent only when it changes something: Dependency-Track keeps a field the body leaves out.
      const to = outcome(now, decision);
      if (to.justification !== now.justification) body.analysisJustification = to.justification;
      if (to.response !== now.response) body.analysisResponse = to.response;
      if (decision.suppress !== undefined) body.isSuppressed = decision.suppress;
      const after = await client.put<Analysis>("/v1/analysis", body, "VULNERABILITY_ANALYSIS_UPDATE");
      updated.push({ ...base, state: after.analysisState ?? decision.state, suppressed: after.isSuppressed ?? decision.suppress ?? now.suppressed });
    } catch (e) {
      failed.push({ ...base, reason: e instanceof DtrackError ? e.message : String(e) });
    }
  }
  return { updated, skipped, failed };
}
