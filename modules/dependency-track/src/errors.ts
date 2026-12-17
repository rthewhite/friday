/** The permissions the module's requests need, named in a 403's message. */
export type Permission = "VIEW_PORTFOLIO" | "VIEW_VULNERABILITY" | "VULNERABILITY_ANALYSIS_UPDATE";

export type DtrackErrorKind = "config" | "credential" | "permission" | "not_found" | "redirect" | "version" | "unavailable" | "invalid";

/** A failed Dependency-Track call, with a message the user can act on. It never contains the API key. */
export class DtrackError extends Error {
  override readonly name = "DtrackError";
  constructor(readonly kind: DtrackErrorKind, message: string, readonly status?: number) {
    super(message);
  }
}

export const WHERE = "in Settings > Configuration";

export const badUrl = () =>
  new DtrackError("config", `DTRACK_URL must be an absolute http or https URL of the Dependency-Track API server, e.g. https://dtrack-api.example.com. Fix it ${WHERE}.`);

export const credential = (status: number) =>
  new DtrackError("credential", `Dependency-Track rejected the API key (HTTP ${status}). Check DTRACK_API_KEY ${WHERE}.`, status);

export const permission = (need: Permission) =>
  new DtrackError(
    "permission",
    `Dependency-Track refused the request (HTTP 403). The API key needs the ${need} permission, or portfolio access control hides this project from the key's team.`,
    403,
  );

export const redirect = (status: number) =>
  new DtrackError(
    "redirect",
    `Dependency-Track answered with a redirect${status ? ` (HTTP ${status})` : ""}. Friday doesn't follow redirects, so the API key stays with the server. DTRACK_URL probably needs to point at the API server rather than the frontend.`,
    status || undefined,
  );

export const version = (found: string) =>
  new DtrackError("version", `Friday needs Dependency-Track 5, but the server at DTRACK_URL runs ${found}.`);

export const unavailable = (detail: string, status?: number) =>
  new DtrackError("unavailable", `Dependency-Track is unavailable (${detail}). Try again later.`, status);

/** A tool argument Friday refuses before any request. */
export const invalid = (message: string) => new DtrackError("invalid", message);

export const notFound = (message: string) => new DtrackError("not_found", message, 404);
