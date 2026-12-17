import { Type, type ModuleContext } from "@friday/sdk";
import { createDtrackClient } from "./client.js";
import { vulnerabilityImpact } from "./impact.js";
import type { DependencyTrackOptions } from "./index.js";
import { FindingRefs } from "./refs.js";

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
}
