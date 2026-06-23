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

const lineItem = z.object({
  description: z.string(),
  quantity: z.number().optional(),
  unitAmount: z.number().optional(),
  accountCode: z.string().optional().describe("Chart-of-accounts code (see list_accounts)."),
  taxType: z.string().optional(),
  itemCode: z.string().optional(),
  tracking: z.array(z.record(z.string(), z.any())).optional(),
});

function slimInvoice(i: any) {
  return {
    invoiceID: i.invoiceID,
    invoiceNumber: i.invoiceNumber,
    type: i.type,
    status: i.status,
    contact: i.contact?.name,
    date: i.date,
    dueDate: i.dueDate,
    total: i.total,
    amountDue: i.amountDue,
    amountPaid: i.amountPaid,
    currencyCode: i.currencyCode,
    reference: i.reference,
  };
}

function xeroDate(d: Date): string {
  return `DateTime(${d.getFullYear()}, ${d.getMonth() + 1}, ${d.getDate()})`;
}

export function registerInvoiceTools(server: McpServer) {
  readTool(
    server,
    "list_invoices",
    "List/search invoices in an org. Filter by status, contact, invoice number, or a raw Xero filter.",
    {
      ...orgArg,
      statuses: z
        .array(z.enum(["DRAFT", "SUBMITTED", "AUTHORISED", "PAID", "VOIDED", "DELETED"]))
        .optional(),
      contactIds: z.array(z.string()).optional(),
      invoiceNumbers: z.array(z.string()).optional(),
      where: z.string().optional().describe("Raw Xero filter expression."),
      order: z.string().optional().describe('e.g. "DueDate ASC".'),
      page: z.number().int().positive().optional().describe("Page number (100/page)."),
    },
    async ({ org, statuses, contactIds, invoiceNumbers, where, order, page }) => {
      const tenant = await resolveTenant(org);
      const api = await accountingApi();
      const res = await api.getInvoices(
        tenant.tenantId,
        undefined, // ifModifiedSince
        where,
        order,
        undefined, // iDs
        invoiceNumbers,
        contactIds,
        statuses,
        page,
      );
      const invoices = (res.body.invoices ?? []).map(slimInvoice);
      return text({ org: tenant.tenantName, count: invoices.length, invoices });
    },
  );

  readTool(
    server,
    "get_invoice",
    "Get a single invoice (with line items) by invoiceID or invoice number.",
    {
      ...orgArg,
      invoiceId: z.string().optional().describe("The Xero invoiceID (GUID)."),
      invoiceNumber: z.string().optional().describe("The invoice number, e.g. INV-0042."),
    },
    async ({ org, invoiceId, invoiceNumber }) => {
      const tenant = await resolveTenant(org);
      const api = await accountingApi();
      if (!invoiceId && !invoiceNumber) {
        throw new Error("Provide invoiceId or invoiceNumber.");
      }
      const res = invoiceId
        ? await api.getInvoice(tenant.tenantId, invoiceId)
        : await api.getInvoices(tenant.tenantId, undefined, undefined, undefined,
            undefined, [invoiceNumber!]);
      return text(res.body.invoices?.[0] ?? {});
    },
  );

  readTool(
    server,
    "list_overdue_invoices",
    "List overdue sales (ACCREC) invoices: AUTHORISED, past due date, with an outstanding balance.",
    {
      ...orgArg,
      order: z.string().optional().describe('Defaults to "DueDate ASC".'),
    },
    async ({ org, order }) => {
      const tenant = await resolveTenant(org);
      const api = await accountingApi();
      const where = `Type=="ACCREC" AND Status=="AUTHORISED" AND DueDate<${xeroDate(
        new Date(),
      )} AND AmountDue>0`;
      const res = await api.getInvoices(
        tenant.tenantId,
        undefined,
        where,
        order ?? "DueDate ASC",
      );
      const invoices = (res.body.invoices ?? []).map(slimInvoice);
      const totalDue = invoices.reduce((s, i) => s + (i.amountDue ?? 0), 0);
      return text({ org: tenant.tenantName, count: invoices.length, totalDue, invoices });
    },
  );

  readTool(
    server,
    "list_recurring_invoices",
    "List repeating (recurring) invoice templates in an org.",
    { ...orgArg, where: z.string().optional(), order: z.string().optional() },
    async ({ org, where, order }) => {
      const tenant = await resolveTenant(org);
      const api = await accountingApi();
      const res = await api.getRepeatingInvoices(tenant.tenantId, where, order);
      const repeating = (res.body.repeatingInvoices ?? []).map((r: any) => ({
        repeatingInvoiceID: r.repeatingInvoiceID,
        type: r.type,
        status: r.status,
        contact: r.contact?.name,
        total: r.total,
        reference: r.reference,
        schedule: r.schedule,
      }));
      return text({ org: tenant.tenantName, count: repeating.length, repeating });
    },
  );

  writeTool(
    server,
    "create_invoice",
    "Create an invoice (sales ACCREC by default). Defaults to DRAFT status.",
    {
      ...orgArg,
      type: z.enum(["ACCREC", "ACCPAY"]).optional().describe("ACCREC=sales, ACCPAY=bill."),
      contactId: z.string().optional().describe("Existing contactID (preferred)."),
      contactName: z.string().optional().describe("Contact name (used if no contactId)."),
      lineItems: z.array(lineItem).min(1),
      date: z.string().optional().describe("YYYY-MM-DD."),
      dueDate: z.string().optional().describe("YYYY-MM-DD."),
      reference: z.string().optional(),
      status: z
        .enum(["DRAFT", "SUBMITTED", "AUTHORISED"])
        .optional()
        .describe("Defaults to DRAFT."),
      lineAmountTypes: z.enum(["Exclusive", "Inclusive", "NoTax"]).optional(),
      raw: z.record(z.string(), z.any()).optional().describe("Advanced: extra Invoice fields."),
    },
    async ({ org, type, contactId, contactName, lineItems, date, dueDate, reference, status, lineAmountTypes, raw }) => {
      const tenant = await resolveTenant(org);
      const api = await accountingApi();
      if (!contactId && !contactName) {
        throw new Error("Provide contactId or contactName.");
      }
      const invoice: any = {
        type: type ?? "ACCREC",
        contact: contactId ? { contactID: contactId } : { name: contactName },
        lineItems,
        date,
        dueDate,
        reference,
        status: status ?? "DRAFT",
        lineAmountTypes,
        ...(raw ?? {}),
      };
      const res = await api.createInvoices(tenant.tenantId, { invoices: [invoice] });
      return text(res.body.invoices?.map(slimInvoice) ?? {});
    },
  );

  writeTool(
    server,
    "update_invoice",
    "Update an invoice by invoiceID (e.g. change status, reference, due date, or line items).",
    {
      ...orgArg,
      invoiceId: z.string().describe("The Xero invoiceID (GUID) to update."),
      status: z.enum(["DRAFT", "SUBMITTED", "AUTHORISED", "VOIDED", "DELETED"]).optional(),
      reference: z.string().optional(),
      dueDate: z.string().optional().describe("YYYY-MM-DD."),
      date: z.string().optional().describe("YYYY-MM-DD."),
      lineItems: z.array(lineItem).optional().describe("Replaces the line items if supplied."),
      raw: z.record(z.string(), z.any()).optional().describe("Advanced: extra Invoice fields."),
    },
    async ({ org, invoiceId, raw, ...fields }) => {
      const tenant = await resolveTenant(org);
      const api = await accountingApi();
      const invoice: any = { invoiceID: invoiceId, ...fields, ...(raw ?? {}) };
      const res = await api.updateInvoice(tenant.tenantId, invoiceId, {
        invoices: [invoice],
      });
      return text(res.body.invoices?.map(slimInvoice) ?? {});
    },
  );
}
