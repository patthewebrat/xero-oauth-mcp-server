import { XeroClient } from "xero-node";
import {
  CLIENT_ID,
  CLIENT_SECRET,
  REDIRECT_URI,
  SCOPES,
  DEFAULT_ORG,
  ORG_ALIASES,
} from "./config.js";
import { loadTokens, updateRefreshToken, type TenantRef } from "./tokenStore.js";

let xero: XeroClient | null = null;
let cachedAccessExpiry = 0; // epoch ms

function client(): XeroClient {
  if (!xero) {
    if (!CLIENT_ID || !CLIENT_SECRET) {
      throw new Error(
        "XERO_CLIENT_ID / XERO_CLIENT_SECRET are not set in the MCP server env.",
      );
    }
    xero = new XeroClient({
      clientId: CLIENT_ID,
      clientSecret: CLIENT_SECRET,
      redirectUris: [REDIRECT_URI],
      scopes: SCOPES.split(" "),
    });
  }
  return xero;
}

/**
 * Returns a ready AccountingApi with a valid access token. Refreshes (and
 * persists the rotated refresh token) only when the cached access token is
 * missing or about to expire.
 */
export async function accountingApi() {
  const c = client();
  const now = Date.now();
  if (now < cachedAccessExpiry - 60_000) {
    return c.accountingApi;
  }

  const store = await loadTokens();
  const tokenSet = await c.refreshWithRefreshToken(
    CLIENT_ID,
    CLIENT_SECRET,
    store.refreshToken,
  );

  // openid-client TokenSet: expires_at is epoch seconds
  const expiresAt =
    typeof tokenSet.expires_at === "number"
      ? tokenSet.expires_at * 1000
      : now + 25 * 60_000;
  cachedAccessExpiry = expiresAt;

  if (tokenSet.refresh_token && tokenSet.refresh_token !== store.refreshToken) {
    await updateRefreshToken(tokenSet.refresh_token);
  }

  return c.accountingApi;
}

/** Resolve an `org` argument (alias or tenant name/id) to a concrete tenantId. */
export async function resolveTenant(org?: string): Promise<TenantRef> {
  const { tenants } = await loadTokens();
  if (!tenants?.length) {
    throw new Error("No tenants in token store. Re-run `npm run auth`.");
  }
  const raw = (org ?? DEFAULT_ORG).trim().toLowerCase();
  // no org given and no default configured -> use the first connected org
  if (!raw) return tenants[0];
  // map a configured alias -> tenantId, else use the value as-is
  const want = ORG_ALIASES[raw] ?? raw;

  // exact tenantId match
  const byId = tenants.find((t) => t.tenantId.toLowerCase() === want.toLowerCase());
  if (byId) return byId;

  // substring match on tenant name (fallback)
  const byName = tenants.find((t) => t.tenantName.toLowerCase().includes(want));
  if (byName) return byName;

  const available = tenants
    .map((t) => `${t.tenantName} (${t.tenantId})`)
    .join(", ");
  throw new Error(`Unknown org "${org}". Available: ${available}`);
}

/** List connected tenants (for the list_organisations tool). */
export async function listTenants(): Promise<TenantRef[]> {
  const { tenants } = await loadTokens();
  return tenants;
}
