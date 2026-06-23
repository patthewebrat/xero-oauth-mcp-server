import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { XeroClient } from "xero-node";
import {
  CLIENT_ID,
  CLIENT_SECRET,
  REDIRECT_URI,
  REDIRECT_PORT,
  SCOPES,
} from "./config.js";
import { saveTokens, type TenantRef } from "./tokenStore.js";

/**
 * One-time interactive OAuth2 setup:
 *   1. open Xero consent (authorize BOTH orgs)
 *   2. capture the code on the local callback
 *   3. exchange for tokens, list connected tenants
 *   4. persist refresh token + tenants to the token store
 */
async function main() {
  if (!CLIENT_ID || !CLIENT_SECRET) {
    console.error(
      "Set XERO_CLIENT_ID and XERO_CLIENT_SECRET before running auth, e.g.:\n" +
        "  XERO_CLIENT_ID=... XERO_CLIENT_SECRET=... npm run auth",
    );
    process.exit(1);
  }

  const xero = new XeroClient({
    clientId: CLIENT_ID,
    clientSecret: CLIENT_SECRET,
    redirectUris: [REDIRECT_URI],
    scopes: SCOPES.split(" "),
  });

  const consentUrl = await xero.buildConsentUrl();

  const done = new Promise<void>((resolve, reject) => {
    const server = createServer(async (req, res) => {
      try {
        if (!req.url || !req.url.startsWith("/callback")) {
          res.writeHead(404).end("Not found");
          return;
        }
        const fullUrl = `http://localhost:${REDIRECT_PORT}${req.url}`;
        const tokenSet = await xero.apiCallback(fullUrl);
        await xero.updateTenants(false);

        const tenants: TenantRef[] = (xero.tenants ?? []).map((t: any) => ({
          tenantId: t.tenantId,
          tenantName: t.tenantName,
        }));

        if (!tokenSet.refresh_token) {
          throw new Error(
            "No refresh_token returned — ensure 'offline_access' scope is granted.",
          );
        }

        await saveTokens({
          refreshToken: tokenSet.refresh_token,
          tenants,
          updatedAt: new Date().toISOString(),
        });

        res.writeHead(200, { "Content-Type": "text/html" }).end(
          `<h2>Xero connected ✅</h2><p>Connected orgs: ${tenants
            .map((t) => t.tenantName)
            .join(", ")}</p><p>You can close this tab.</p>`,
        );

        console.log("\n✅ Saved token store. Connected tenants:");
        for (const t of tenants) console.log(`   - ${t.tenantName}  ${t.tenantId}`);
        server.close();
        resolve();
      } catch (err) {
        res.writeHead(500).end("Auth failed: " + (err as Error).message);
        server.close();
        reject(err);
      }
    });
    server.listen(REDIRECT_PORT, () => {
      console.log(`\nListening for the Xero callback on ${REDIRECT_URI}`);
      console.log("\nOpen this URL and authorize BOTH organisations:\n");
      console.log(consentUrl + "\n");
      // best-effort auto-open on macOS
      spawn("open", [consentUrl], { stdio: "ignore" }).on("error", () => {});
    });
  });

  await done;
  process.exit(0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
