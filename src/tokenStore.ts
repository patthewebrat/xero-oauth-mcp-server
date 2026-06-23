import { mkdir, readFile, writeFile, chmod } from "node:fs/promises";
import { TOKEN_DIR, TOKEN_PATH } from "./config.js";

export interface TenantRef {
  tenantId: string;
  tenantName: string;
}

export interface TokenData {
  refreshToken: string;
  tenants: TenantRef[];
  updatedAt: string;
}

/** Read the persisted token store. Throws a friendly error if not yet authed. */
export async function loadTokens(): Promise<TokenData> {
  try {
    const raw = await readFile(TOKEN_PATH, "utf8");
    return JSON.parse(raw) as TokenData;
  } catch {
    throw new Error(
      `No Xero token store found at ${TOKEN_PATH}. Run the one-time \`npm run auth\` first.`,
    );
  }
}

/** Persist the token store with locked-down permissions (rotates refresh token). */
export async function saveTokens(data: TokenData): Promise<void> {
  await mkdir(TOKEN_DIR, { recursive: true, mode: 0o700 });
  await writeFile(TOKEN_PATH, JSON.stringify(data, null, 2), { mode: 0o600 });
  await chmod(TOKEN_PATH, 0o600);
}

/** Update only the refresh token (called after every refresh — Xero rotates it). */
export async function updateRefreshToken(refreshToken: string): Promise<void> {
  const data = await loadTokens();
  data.refreshToken = refreshToken;
  data.updatedAt = new Date().toISOString();
  await saveTokens(data);
}
