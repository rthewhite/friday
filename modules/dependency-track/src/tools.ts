import { Type, type ModuleContext } from "@friday/sdk";
import { createDtrackClient } from "./client.js";
import { findComponent } from "./components.js";
import { vulnerabilityImpact } from "./impact.js";
import { MIN_SEVERITIES, portfolioSummary, projectFindings, type ProjectFindingsArgs } from "./projects.js";
import type { DependencyTrackOptions } from "./index.js";
import { FindingRefs } from "./refs.js";
import { TokenStore } from "./tokens.js";
import { confirmAnalysis, JUSTIFICATIONS, MAX_TRIAGE_FINDINGS, previewAnalysis, RESPONSES, STATES, type SetAnalysisArgs } from "./triage.js";

const PROJECTS =
  "Projects in Dependency-Track can be hosts, container images or applications: report them by name (and version), with their tags.";

/** Registers the module's tools. */
export function defineDtrackTools(ctx: ModuleContext, opts: DependencyTrackOptions): void {
  const now = opts.now ?? (() => new Date());
  const client = createDtrackClient({
    connection: () => ({ url: ctx.config.require("DTRACK_URL"), key: ctx.config.require("DTRACK_API_KEY") }),
    log: ctx.log,
    ...(opts.fetch ? { fetch: opts.fetch } : {}),
    ...(opts.timeoutMs ? { timeoutMs: opts.timeoutMs } : {}),
  });
  const refs = new FindingRefs(now);
  const tokens = new TokenStore(now);

  ctx.defineTool<{ id: string }>({
    name: "dtrack_vulnerability_impact",
    description:
      "Answer \"are we vulnerable to <CVE>?\" from Dependency-Track: which projects have the vulnerability (also when it was " +
      "recorded under a GitHub or OSV alias), with the affected component and version, and which projects already triaged it " +
      "(not affected, false positive, resolved or suppressed). " + PROJECTS +
      " No affected projects only means none of the projects whose SBOM is in Dependency-Track has it; say so. " +
      "Each finding has a ref for dtrack_set_analysis.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        id: { type: Type.STRING, description: "Vulnerability id, e.g. CVE-2021-44228, GHSA-jfh8-c2jp-5v3q or PYSEC-2021-19" },
      },
      required: ["id"],
    },
    handler: ({ id }) => vulnerabilityImpact(client, refs, id),
  });

  ctx.defineTool<{ query: string; version?: string }>({
    name: "dtrack_find_component",
    description:
      "Find where a component (library or package) is used, e.g. \"where do we run log4j-core?\" or \"which hosts have openssl 3.0?\": " +
      "the active Dependency-Track projects containing it, with the versions found. " + PROJECTS +
      " Only covers projects whose SBOM is in Dependency-Track.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        query: { type: Type.STRING, description: "Part of the component's name (e.g. log4j-core), or a purl prefix starting with pkg: (e.g. pkg:maven/org.apache.logging.log4j/log4j-core)" },
        version: { type: Type.STRING, description: "Optional: only versions containing this text, e.g. 2.14" },
      },
      required: ["query"],
    },
    handler: ({ query, version }) => findComponent(client, query, version),
  });

  ctx.defineTool<ProjectFindingsArgs>({
    name: "dtrack_project_findings",
    description:
      "List the open vulnerabilities of one Dependency-Track project (a host, image or application), most severe first, with its " +
      "counts per severity. Give the project's name; when no project has exactly that name, a single partial match is used and " +
      "several are offered to choose from. Each finding has a ref for dtrack_set_analysis.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        project: { type: Type.STRING, description: "The project's name, e.g. a host name" },
        version: { type: Type.STRING, description: "Optional project version; without it the active (latest) version is used" },
        minSeverity: { type: Type.STRING, enum: [...MIN_SEVERITIES], description: "Optional: only findings of this severity or worse" },
        includeSuppressed: { type: Type.BOOLEAN, description: "Also list suppressed and closed (not affected, false positive, resolved) findings. Default false." },
      },
      required: ["project"],
    },
    handler: (args) => projectFindings(client, refs, args),
  });

  ctx.defineTool({
    name: "dtrack_portfolio_summary",
    description:
      "The whole Dependency-Track portfolio at a glance: projects and vulnerable projects, components, findings per severity, " +
      "how many are audited and suppressed, and the risk score.",
    parameters: { type: Type.OBJECT, properties: {} },
    handler: () => portfolioSummary(client),
  });

  ctx.defineTool<SetAnalysisArgs>({
    name: "dtrack_set_analysis",
    channels: ["voice", "chat"],
    description:
      "Preview a triage decision on findings listed earlier (by their refs): set the analysis state, optionally a justification " +
      "(only with NOT_AFFECTED), a vendor response and suppression, with a reason. Changes nothing: it returns each finding's " +
      "current and new analysis and a confirmation token valid for 5 minutes. Read the preview to the user and call " +
      "dtrack_confirm only after they agree.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        findings: { type: Type.ARRAY, items: { type: Type.STRING }, description: `Refs of the findings (1-${MAX_TRIAGE_FINDINGS}), as an earlier dtrack_* result listed them` },
        state: { type: Type.STRING, enum: [...STATES], description: "The new analysis state" },
        justification: { type: Type.STRING, enum: [...JUSTIFICATIONS], description: "Why it is not affected; only with state NOT_AFFECTED" },
        response: { type: Type.STRING, enum: [...RESPONSES], description: "Optional vendor response" },
        details: { type: Type.STRING, description: "The reason, in a sentence or two (required, recorded in Dependency-Track)" },
        suppress: { type: Type.BOOLEAN, description: "Optional: true to suppress the findings, false to unsuppress them" },
      },
      required: ["findings", "state", "details"],
    },
    handler: (args, call) => previewAnalysis(client, refs, tokens, args, call.user),
  });

  ctx.defineTool<{ token: string }>({
    name: "dtrack_confirm",
    channels: ["voice", "chat"],
    description:
      "Apply a triage decision previewed with dtrack_set_analysis, after the user agreed to it. Findings that someone changed " +
      "in Dependency-Track since the preview are skipped. Tell the user which were updated, skipped or failed.",
    parameters: {
      type: Type.OBJECT,
      properties: { token: { type: Type.STRING, description: "The token from dtrack_set_analysis" } },
      required: ["token"],
    },
    handler: ({ token }, call) => confirmAnalysis(client, tokens, token, call.user),
  });
}
