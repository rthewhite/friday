/**
 * OWASP Dependency-Track 5: "are we vulnerable to this CVE, and where?", component search, project findings, the
 * portfolio summary, and triage of findings behind a preview and a confirmation token.
 *
 * Config (declared in the manifest, read per call through ctx.config, so saved values apply without a reload):
 *   DTRACK_URL      the API server's base URL (a trailing / or /api is ignored)
 *   DTRACK_API_KEY  an API key with VIEW_PORTFOLIO and VIEW_VULNERABILITY (plus VULNERABILITY_ANALYSIS_UPDATE to triage)
 */
import { defineModule } from "@friday/sdk";
import { defineDtrackTools } from "./tools.js";

export interface DependencyTrackOptions {
  /** Injectable for tests. */
  fetch?: typeof fetch;
  /** Clock for refs and tokens. Injectable for tests. */
  now?: () => Date;
  /** Per-request timeout. Injectable for tests. */
  timeoutMs?: number;
}

export function createDependencyTrackModule(opts: DependencyTrackOptions = {}) {
  return defineModule({
    manifest: {
      id: "dependency-track",
      label: "Dependency-Track",
      description: "Vulnerability impact, component search and finding triage on a Dependency-Track 5 server.",
      config: [
        { key: "DTRACK_URL", required: true, description: "Base URL of the Dependency-Track 5 API server, e.g. https://dtrack-api.example.com" },
        {
          key: "DTRACK_API_KEY",
          required: true,
          secret: true,
          description: "Dependency-Track API key with VIEW_PORTFOLIO and VIEW_VULNERABILITY (add VULNERABILITY_ANALYSIS_UPDATE to triage findings)",
        },
      ],
    },
    init(ctx) {
      defineDtrackTools(ctx, opts);
    },
  });
}

export default createDependencyTrackModule();
