import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { accountingApi, resolveTenant, listTenants } from "../xero.js";
import { readTool, text } from "../util.js";
import { DEFAULT_ORG } from "../config.js";

const orgArg = {
  org: z
    .string()
    .optional()
    .describe(
      `Org to target: a tenantId, a tenant-name substring, or an alias from XERO_ORG_ALIASES. Defaults to ${
        DEFAULT_ORG || "the first connected org"
      }.`,
    ),
};

export function registerUtilityTools(server: McpServer) {
  readTool(
    server,
    "list_organisations",
    "List the connected Xero organisations (orgs) and the default one.",
    {},
    async () => {
      const tenants = await listTenants();
      return text({
        default: DEFAULT_ORG,
        organisations: tenants,
      });
    },
  );

  readTool(
    server,
    "list_accounts",
    "List the chart of accounts (codes, names, types, tax types) for an org — useful before creating invoices.",
    {
      ...orgArg,
      where: z
        .string()
        .optional()
        .describe('Optional Xero filter, e.g. \'Class=="REVENUE"\'.'),
    },
    async ({ org, where }) => {
      const tenant = await resolveTenant(org);
      const api = await accountingApi();
      const res = await api.getAccounts(tenant.tenantId, undefined, where);
      const accounts = (res.body.accounts ?? []).map((a) => ({
        code: a.code,
        name: a.name,
        type: a.type,
        taxType: a.taxType,
        status: a.status,
        accountID: a.accountID,
      }));
      return text({ org: tenant.tenantName, count: accounts.length, accounts });
    },
  );
}
