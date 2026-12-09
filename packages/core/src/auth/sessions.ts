/**
 * Browser sessions in friday.db. The cookie carries a random 256-bit token; only its SHA-256 is stored. The
 * provider's refresh token is sealed with the master key (AAD `auth:session` / `refresh_token`) and used to refresh
 * the session's claims once they are a day old. The latest ID token is sealed too (AAD scope `auth`, key
 * `session/id_token`), for the hint of the provider's end-session URL. A session ends after 30 days without use.
 */
import { createHash, randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { decrypt, encrypt } from "../secrets/crypto.js";

export const SESSION_IDLE_MS = 30 * 24 * 60 * 60 * 1000;
export const CLAIMS_REFRESH_MS = 24 * 60 * 60 * 1000;
/** Last-used times closer together than this are not written again, so a busy page doesn't write per request. */
const TOUCH_MS = 60 * 1000;
/** 32 random bytes as base64url. */
const TOKEN = /^[A-Za-z0-9_-]{43}$/;

const SEAL_SCOPE = "auth";
const SEAL_KEY = "session/refresh_token";
const ID_TOKEN_SEAL_KEY = "session/id_token";

export interface Session {
  /** SHA-256 of the cookie token; the session's id inside Friday. */
  id: string;
  userId: string;
  createdAt: string;
  lastUsedAt: string;
  refreshedAt: string;
  /** The claims are older than a day and should be refreshed before this request is handled. */
  refreshDue: boolean;
}

interface Row {
  token_hash: string;
  user_id: string;
  created_at: string;
  last_used_at: string;
  refreshed_at: string;
}

const hashToken = (token: string): string => createHash("sha256").update(token).digest("hex");

export class SessionStore {
  private readonly ended = new Set<(ids: string[]) => void>();

  constructor(
    private readonly db: DatabaseSync,
    private readonly masterKey: Buffer | undefined,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /**
   * End every session idle for 30 days, including those whose cookie the browser dropped and that will never be
   * presented again, so their sealed refresh tokens don't linger. Runs at startup and at every login.
   */
  purgeIdle(): number {
    const before = new Date(this.now().getTime() - SESSION_IDLE_MS).toISOString();
    const ids = (this.db.prepare("DELETE FROM sessions WHERE last_used_at <= ? RETURNING token_hash").all(before) as { token_hash: string }[]).map((r) => r.token_hash);
    this.announce(ids);
    return ids.length;
  }

  /** Start a session for `userId`; returns the cookie token, which is not kept. */
  create(userId: string, refreshToken?: string, idToken?: string): string {
    this.purgeIdle();
    const token = randomBytes(32).toString("base64url");
    const at = this.now().toISOString();
    const sealed = this.seal(refreshToken);
    const id = this.seal(idToken, ID_TOKEN_SEAL_KEY);
    this.db
      .prepare(
        `INSERT INTO sessions (token_hash, user_id, refresh_token_ct, refresh_token_iv, refresh_token_tag, id_token_ct, id_token_iv, id_token_tag, created_at, last_used_at, refreshed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(hashToken(token), userId, sealed?.ciphertext ?? null, sealed?.iv ?? null, sealed?.tag ?? null, id?.ciphertext ?? null, id?.iv ?? null, id?.tag ?? null, at, at, at);
    return token;
  }

  /**
   * The session for a cookie token, marked as used. Undefined for a malformed or unknown token, and for a session
   * idle for 30 days, which is ended.
   */
  resolve(token: string | undefined): Session | undefined {
    if (!token || !TOKEN.test(token)) return undefined;
    const id = hashToken(token);
    const row = this.db.prepare("SELECT token_hash, user_id, created_at, last_used_at, refreshed_at FROM sessions WHERE token_hash = ?").get(id) as Row | undefined;
    if (!row) return undefined;
    const now = this.now();
    if (now.getTime() - Date.parse(row.last_used_at) >= SESSION_IDLE_MS) {
      this.end(id);
      return undefined;
    }
    let lastUsedAt = row.last_used_at;
    if (now.getTime() - Date.parse(row.last_used_at) >= TOUCH_MS) {
      lastUsedAt = now.toISOString();
      this.db.prepare("UPDATE sessions SET last_used_at = ? WHERE token_hash = ?").run(lastUsedAt, id);
    }
    return {
      id,
      userId: row.user_id,
      createdAt: row.created_at,
      lastUsedAt,
      refreshedAt: row.refreshed_at,
      refreshDue: now.getTime() - Date.parse(row.refreshed_at) >= CLAIMS_REFRESH_MS,
    };
  }

  /** The session's refresh token; undefined when none was given or it can no longer be read. */
  refreshToken(id: string): string | undefined {
    return this.unseal(id, "refresh_token", SEAL_KEY);
  }

  /** The latest ID token the provider issued for the session; undefined when there is none or it can't be read. */
  idToken(id: string): string | undefined {
    return this.unseal(id, "id_token", ID_TOKEN_SEAL_KEY);
  }

  /** Keep a rotated refresh token without counting the claims as refreshed (a later step of the refresh failed). */
  replaceRefreshToken(id: string, refreshToken: string): void {
    const sealed = this.seal(refreshToken);
    this.db
      .prepare("UPDATE sessions SET refresh_token_ct = ?, refresh_token_iv = ?, refresh_token_tag = ? WHERE token_hash = ?")
      .run(sealed?.ciphertext ?? null, sealed?.iv ?? null, sealed?.tag ?? null, id);
  }

  /** Record a successful claim refresh; a rotated refresh token or a new ID token replaces the stored one. */
  markRefreshed(id: string, refreshToken?: string, idToken?: string): void {
    // One statement, so the refresh time never lands without the rotated refresh token it goes with.
    const set = ["refreshed_at = ?"];
    const values: (string | Uint8Array | null)[] = [this.now().toISOString()];
    const add = (column: "refresh_token" | "id_token", sealed: ReturnType<SessionStore["seal"]>) => {
      set.push(`${column}_ct = ?`, `${column}_iv = ?`, `${column}_tag = ?`);
      values.push(sealed?.ciphertext ?? null, sealed?.iv ?? null, sealed?.tag ?? null);
    };
    if (refreshToken !== undefined) add("refresh_token", this.seal(refreshToken));
    if (idToken !== undefined) add("id_token", this.seal(idToken, ID_TOKEN_SEAL_KEY));
    this.db.prepare(`UPDATE sessions SET ${set.join(", ")} WHERE token_hash = ?`).run(...values, id);
  }

  /** Called with the ids of sessions that ended (logout, idle, refused refresh, a disabled user), to close what they opened. */
  onEnd(listener: (ids: string[]) => void): () => void {
    this.ended.add(listener);
    return () => void this.ended.delete(listener);
  }

  /** End one session by its id. */
  end(id: string): void {
    if (this.db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(id).changes) this.announce([id]);
  }

  /** End the session a cookie token belongs to, if any. */
  endToken(token: string | undefined): void {
    if (token && TOKEN.test(token)) this.end(hashToken(token));
  }

  /** End every session of a user; returns how many there were. */
  endUser(userId: string): number {
    const ids = (this.db.prepare("DELETE FROM sessions WHERE user_id = ? RETURNING token_hash").all(userId) as { token_hash: string }[]).map((r) => r.token_hash);
    this.announce(ids);
    return ids.length;
  }

  private announce(ids: string[]): void {
    if (!ids.length) return;
    for (const l of this.ended) {
      try {
        l(ids);
      } catch (e) {
        console.error("auth: a session-end listener failed", e);
      }
    }
  }

  private seal(value: string | undefined, key = SEAL_KEY) {
    return value && this.masterKey ? encrypt(this.masterKey, SEAL_SCOPE, key, value) : undefined;
  }

  /** A sealed column group (`<column>_ct`, `_iv`, `_tag`) of a session, opened; undefined when absent or unreadable. */
  private unseal(id: string, column: "refresh_token" | "id_token", key: string): string | undefined {
    const row = this.db.prepare(`SELECT ${column}_ct AS ct, ${column}_iv AS iv, ${column}_tag AS tag FROM sessions WHERE token_hash = ?`).get(id) as
      | { ct: Uint8Array | null; iv: Uint8Array | null; tag: Uint8Array | null }
      | undefined;
    if (!row?.ct || !row.iv || !row.tag || !this.masterKey) return undefined;
    try {
      return decrypt(this.masterKey, SEAL_SCOPE, key, { ciphertext: Buffer.from(row.ct), iv: Buffer.from(row.iv), tag: Buffer.from(row.tag) });
    } catch {
      return undefined;
    }
  }
}
