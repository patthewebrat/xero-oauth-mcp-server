import { homedir } from "node:os";
import { join } from "node:path";

/** Client credentials come from the dedicated Xero OAuth2 app (env). */
export const CLIENT_ID = process.env.XERO_CLIENT_ID ?? "";
export const CLIENT_SECRET = process.env.XERO_CLIENT_SECRET ?? "";

/** Redirect must EXACTLY match what is registered in the Xero app. */
export const REDIRECT_PORT = Number(process.env.XERO_REDIRECT_PORT ?? 49831);
export const REDIRECT_URI =
  process.env.XERO_REDIRECT_URI ?? `http://localhost:${REDIRECT_PORT}/callback`;

/**
 * Scopes for the initial feature set. This app uses GRANULAR permissions
 * (no bundled `accounting.transactions`), so:
 *  - accounting.contacts        read + write contacts
 *  - accounting.invoices        read + write invoices (+ overdue filtering)
 *  - accounting.settings.read   read account codes / tax rates (for invoice creation)
 *
 * Note: repeating/recurring invoices historically sat under the bundled
 * `accounting.transactions` scope, which is NOT available on this granular app.
 * `list_recurring_invoices` may therefore return a scope error until a
 * supported granular scope is identified.
 */
export const SCOPES = [
  "openid",
  "profile",
  "email",
  "offline_access",
  "accounting.contacts",
  "accounting.invoices",
  "accounting.settings.read",
].join(" ");

/** Where the rotating refresh token + tenant list live (chmod 600). */
export const TOKEN_DIR =
  process.env.XERO_TOKEN_DIR ?? join(homedir(), ".xero-mcp-id");
export const TOKEN_PATH = join(TOKEN_DIR, "tokens.json");

/** Where the invoice PDF tools write files when the caller gives no path. */
export const PDF_DIR = process.env.XERO_PDF_DIR ?? join(homedir(), "Downloads");

/** Default org when a tool call omits `org`. Empty => first connected tenant. */
export const DEFAULT_ORG = (process.env.XERO_DEFAULT_ORG ?? "").trim().toLowerCase();

/**
 * Optional friendly aliases -> concrete Xero tenantId, supplied as JSON via the
 * XERO_ORG_ALIASES env var, e.g.
 *   XERO_ORG_ALIASES='{"main":"<tenant-guid>","secondary":"<tenant-guid>"}'
 * Useful when org display names don't contain a memorable keyword. When unset,
 * `org` is matched directly against tenantId or a tenant-name substring.
 */
function parseAliases(): Record<string, string> {
  const raw = process.env.XERO_ORG_ALIASES;
  if (!raw) return {};
  try {
    const obj = JSON.parse(raw) as Record<string, unknown>;
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(obj)) out[k.toLowerCase()] = String(v);
    return out;
  } catch {
    return {};
  }
}

export const ORG_ALIASES: Record<string, string> = parseAliases();

/** Global write kill-switch. When true, all create/update tools refuse. */
export const READONLY = /^(1|true|yes)$/i.test(process.env.XERO_READONLY ?? "");

export const XERO_IDENTITY = "https://identity.xero.com/connect/token";
export const XERO_AUTHORIZE = "https://login.xero.com/identity/connect/authorize";
export const XERO_CONNECTIONS = "https://api.xero.com/connections";
