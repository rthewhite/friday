/** "Where do we run log4j-core?": component search on API v2 (the v1 identity lookup is deprecated in v5). */
import type { DtrackClient } from "./client.js";
import { invalid } from "./errors.js";
import { byNameThenVersion } from "./shape.js";

export const COMPONENT_LIMIT = 500;
export const MAX_PROJECTS = 25;

/** A purl with at least a type and a name: `pkg:<type>/[<namespace>/]<name>[@version][?qualifiers][#subpath]`. */
const PURL = /^pkg:[a-z.+-][a-z0-9.+-]*\/(?:[^/@?#]+\/)*[^/@?#]+(?:@[^?#]*)?(?:\?[^#]*)?(?:#.*)?$/i;

interface ComponentItem {
  uuid: string;
  name: string;
  group?: string;
  version?: string;
  purl?: string;
  project?: { uuid: string; name: string; version?: string };
}

interface ComponentList {
  items?: ComponentItem[];
  total?: { count?: number; type?: string };
  next_page_token?: string;
}

export async function findComponent(client: DtrackClient, rawQuery: unknown, rawVersion: unknown): Promise<Record<string, unknown>> {
  const query = typeof rawQuery === "string" ? rawQuery.trim() : "";
  const version = typeof rawVersion === "string" ? rawVersion.trim() : "";
  if (!query) throw invalid("Give a component name, such as log4j-core, or a purl such as pkg:maven/org.apache.logging.log4j/log4j-core.");
  const isPurl = query.toLowerCase().startsWith("pkg:");
  if (isPurl && !PURL.test(query)) throw invalid(`"${query}" isn't a valid purl: it needs at least a type and a name, such as pkg:npm/lodash.`);

  const list = await client.get<ComponentList>(
    "/v2/components",
    {
      ...(isPurl ? { purl_prefix: query } : { name_contains: query }),
      ...(version ? { version_contains: version } : {}),
      project_state: "ACTIVE",
      limit: COMPONENT_LIMIT,
    },
    "VIEW_PORTFOLIO",
  );
  const items = list.items ?? [];

  const projects = new Map<string, { name: string; version?: string; components: Record<string, unknown>[] }>();
  for (const c of items) {
    if (!c.project) continue;
    let p = projects.get(c.project.uuid);
    if (!p) {
      p = { name: c.project.name, ...(c.project.version ? { version: c.project.version } : {}), components: [] };
      projects.set(c.project.uuid, p);
    }
    p.components.push({ name: c.name, ...(c.group ? { group: c.group } : {}), ...(c.version ? { version: c.version } : {}), ...(c.purl ? { purl: c.purl } : {}) });
  }
  const sorted = [...projects.values()].sort(byNameThenVersion);

  const result: Record<string, unknown> = {
    projects: sorted.slice(0, MAX_PROJECTS).map((p) => ({ name: p.name, ...(p.version ? { version: p.version } : {}), components: p.components })),
  };
  if (sorted.length > MAX_PROJECTS) result.projectsNotListed = sorted.length - MAX_PROJECTS;
  result.totalComponents = list.total?.count ?? items.length;
  if (list.next_page_token) {
    result.incomplete = true;
    result.note = `More than ${COMPONENT_LIMIT} components match, so the project list is incomplete. Narrow it down with a version or a purl.`;
  } else if (!items.length) {
    result.note = `No component of an active project matches "${query}"${version ? ` with a version containing "${version}"` : ""}. This only covers projects whose SBOM is in Dependency-Track.`;
  }
  return result;
}
