import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { accountingApi, resolveTenant } from "../xero.js";
import { readTool, writeTool, text } from "../util.js";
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

function slimContact(c: any) {
  return {
    contactID: c.contactID,
    name: c.name,
    firstName: c.firstName,
    lastName: c.lastName,
    emailAddress: c.emailAddress,
    contactStatus: c.contactStatus,
    isCustomer: c.isCustomer,
    isSupplier: c.isSupplier,
    phones: c.phones,
    accountsReceivableOutstanding: c.balances?.accountsReceivable?.outstanding,
  };
}

export function registerContactTools(server: McpServer) {
  readTool(
    server,
    "list_contacts",
    "List/search contacts in an org.",
    {
      ...orgArg,
      searchTerm: z.string().optional().describe("Free-text search across name/email."),
      where: z.string().optional().describe('Xero filter, e.g. \'IsCustomer==true\'.'),
      page: z.number().int().positive().optional().describe("Page number (100/page)."),
      includeArchived: z.boolean().optional(),
    },
    async ({ org, searchTerm, where, page, includeArchived }) => {
      const tenant = await resolveTenant(org);
      const api = await accountingApi();
      const res = await api.getContacts(
        tenant.tenantId,
        undefined, // ifModifiedSince
        where,
        undefined, // order
        undefined, // iDs
        page,
        includeArchived,
        false, // summaryOnly
        searchTerm,
      );
      const contacts = (res.body.contacts ?? []).map(slimContact);
      return text({ org: tenant.tenantName, count: contacts.length, contacts });
    },
  );

  readTool(
    server,
    "get_contact",
    "Get a single contact by its contactID.",
    { ...orgArg, contactId: z.string().describe("The Xero contactID (GUID).") },
    async ({ org, contactId }) => {
      const tenant = await resolveTenant(org);
      const api = await accountingApi();
      const res = await api.getContact(tenant.tenantId, contactId);
      return text(res.body.contacts?.[0] ?? {});
    },
  );

  writeTool(
    server,
    "create_contact",
    "Create a new contact.",
    {
      ...orgArg,
      name: z.string().describe("Contact name (required, must be unique in the org)."),
      firstName: z.string().optional(),
      lastName: z.string().optional(),
      emailAddress: z.string().optional(),
      phone: z.string().optional().describe("Default/mobile phone number."),
      raw: z
        .record(z.string(), z.any())
        .optional()
        .describe("Advanced: extra Xero Contact fields merged into the body."),
    },
    async ({ org, name, firstName, lastName, emailAddress, phone, raw }) => {
      const tenant = await resolveTenant(org);
      const api = await accountingApi();
      const contact: any = { name, firstName, lastName, emailAddress, ...(raw ?? {}) };
      if (phone) contact.phones = [{ phoneType: "DEFAULT", phoneNumber: phone }];
      const res = await api.createContacts(tenant.tenantId, { contacts: [contact] });
      return text(res.body.contacts?.map(slimContact) ?? {});
    },
  );

  writeTool(
    server,
    "update_contact",
    "Update an existing contact (only supplied fields change).",
    {
      ...orgArg,
      contactId: z.string().describe("The Xero contactID (GUID) to update."),
      name: z.string().optional(),
      firstName: z.string().optional(),
      lastName: z.string().optional(),
      emailAddress: z.string().optional(),
      phone: z.string().optional(),
      contactStatus: z
        .enum(["ACTIVE", "ARCHIVED"])
        .optional()
        .describe("Set ARCHIVED to archive the contact."),
      raw: z.record(z.string(), z.any()).optional().describe("Advanced: extra Contact fields."),
    },
    async ({ org, contactId, phone, raw, ...fields }) => {
      const tenant = await resolveTenant(org);
      const api = await accountingApi();
      const contact: any = { contactID: contactId, ...fields, ...(raw ?? {}) };
      if (phone) contact.phones = [{ phoneType: "DEFAULT", phoneNumber: phone }];
      const res = await api.updateContact(tenant.tenantId, contactId, {
        contacts: [contact],
      });
      return text(res.body.contacts?.map(slimContact) ?? {});
    },
  );
}
