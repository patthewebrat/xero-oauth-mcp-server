import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { accountingApi, resolveTenant } from "../xero.js";
import { readTool, writeTool, text, describeError } from "../util.js";
import { DEFAULT_ORG, PDF_DIR } from "../config.js";
import { access, mkdir, writeFile } from "node:fs/promises";
import { dirname, extname, join, resolve as resolvePath } from "node:path";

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

/** Make an invoice number safe to use as a filename. */
function safeFileName(name: string): string {
  return name.replace(/[^A-Za-z0-9._-]+/g, "_");
}

/** Fetch one invoice PDF from Xero as a Buffer. */
async function fetchInvoicePdf(
  api: Awaited<ReturnType<typeof accountingApi>>,
  tenantId: string,
  invoiceId: string,
): Promise<Buffer> {
  const res = await api.getInvoiceAsPdf(tenantId, invoiceId);
  const pdf = Buffer.isBuffer(res.body)
    ? res.body
    : Buffer.from(res.body as unknown as ArrayBuffer);
  if (!pdf.length) {
    throw new Error("Xero returned an empty PDF.");
  }
  return pdf;
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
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
    "get_invoice_pdf",
    "Download an invoice as a PDF and save it to disk. Returns the file path.",
    {
      ...orgArg,
      invoiceId: z.string().optional().describe("The Xero invoiceID (GUID)."),
      invoiceNumber: z.string().optional().describe("The invoice number, e.g. INV-0042."),
      outputPath: z
        .string()
        .optional()
        .describe(
          `A .pdf file path, or a directory to write into. Defaults to ${PDF_DIR}. ` +
            "The file is named after the invoice number.",
        ),
      overwrite: z
        .boolean()
        .optional()
        .describe("Replace an existing file. Defaults to false."),
    },
    async ({ org, invoiceId, invoiceNumber, outputPath, overwrite }) => {
      if (!invoiceId && !invoiceNumber) {
        throw new Error("Provide invoiceId or invoiceNumber.");
      }
      const tenant = await resolveTenant(org);
      const api = await accountingApi();

      // The caller named the exact file, so we never need the invoice number.
      const namedFile =
        !!outputPath && extname(outputPath).toLowerCase() === ".pdf";

      let id = invoiceId;
      let number = invoiceNumber;
      if (!id || (!number && !namedFile)) {
        const res = id
          ? await api.getInvoice(tenant.tenantId, id)
          : await api.getInvoices(tenant.tenantId, undefined, undefined, undefined,
              undefined, [number!]);
        const found = res.body.invoices?.[0];
        if (!found?.invoiceID) {
          throw new Error(
            `No invoice matches ${id ?? number} in ${tenant.tenantName}.`,
          );
        }
        id = found.invoiceID;
        number = found.invoiceNumber ?? found.invoiceID;
      }

      const target = namedFile
        ? resolvePath(outputPath!)
        : join(
            resolvePath(outputPath ?? PDF_DIR),
            `${safeFileName(number ?? id!)}.pdf`,
          );

      if (!overwrite && (await exists(target))) {
        throw new Error(
          `${target} already exists. Pass overwrite: true to replace it.`,
        );
      }

      const pdf = await fetchInvoicePdf(api, tenant.tenantId, id!);

      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, pdf);

      return text({
        org: tenant.tenantName,
        invoiceID: id,
        invoiceNumber: number,
        path: target,
        bytes: pdf.length,
      });
    },
  );

  readTool(
    server,
    "download_invoice_pdfs",
    "Download PDFs for many invoices at once. Defaults to every outstanding sales " +
      "invoice: AUTHORISED, with an amount still due, whether or not it is overdue.",
    {
      ...orgArg,
      invoiceNumbers: z
        .array(z.string())
        .optional()
        .describe("Download these invoice numbers only. Overrides the filters below."),
      invoiceIds: z
        .array(z.string())
        .optional()
        .describe("Download these invoiceIDs only. Overrides the filters below."),
      type: z
        .enum(["ACCREC", "ACCPAY"])
        .optional()
        .describe("ACCREC=sales invoices (default), ACCPAY=bills."),
      overdueOnly: z
        .boolean()
        .optional()
        .describe("Narrow to invoices past their due date. Defaults to false."),
      where: z
        .string()
        .optional()
        .describe("Raw Xero filter expression. Replaces the built-in filter."),
      outputDir: z
        .string()
        .optional()
        .describe(`Directory to write into. Defaults to ${PDF_DIR}.`),
      overwrite: z
        .boolean()
        .optional()
        .describe("Replace files that already exist. Defaults to false, which skips them."),
      limit: z
        .number()
        .int()
        .positive()
        .optional()
        .describe("Maximum invoices to download. Defaults to 100."),
    },
    async ({ org, invoiceNumbers, invoiceIds, type, overdueOnly, where, outputDir, overwrite, limit }) => {
      const tenant = await resolveTenant(org);
      const api = await accountingApi();
      const max = limit ?? 100;
      const picked = !!invoiceIds?.length || !!invoiceNumbers?.length;

      let filter: string | undefined;
      if (!picked) {
        if (where) {
          filter = where;
        } else {
          filter =
            `Type=="${type ?? "ACCREC"}" AND Status=="AUTHORISED" AND AmountDue>0` +
            (overdueOnly ? ` AND DueDate<${xeroDate(new Date())}` : "");
        }
      }

      // Xero pages at 100 invoices. Keep asking until we hit the limit or run out.
      const found: any[] = [];
      for (let page = 1; found.length < max; page++) {
        const res = await api.getInvoices(
          tenant.tenantId,
          undefined, // ifModifiedSince
          filter,
          "DueDate ASC",
          invoiceIds,
          invoiceNumbers,
          undefined, // contactIDs
          undefined, // statuses
          page,
        );
        const batch = res.body.invoices ?? [];
        found.push(...batch);
        if (batch.length < 100) break;
      }

      const wanted = found.slice(0, max);
      const dir = resolvePath(outputDir ?? PDF_DIR);
      await mkdir(dir, { recursive: true });

      const downloaded: any[] = [];
      const skipped: any[] = [];
      const failed: any[] = [];

      // One at a time: Xero rate-limits concurrent calls hard.
      for (const inv of wanted) {
        const number = inv.invoiceNumber ?? inv.invoiceID;
        const target = join(dir, `${safeFileName(number)}.pdf`);
        try {
          if (!overwrite && (await exists(target))) {
            skipped.push({ invoiceNumber: number, path: target, reason: "file exists" });
            continue;
          }
          const pdf = await fetchInvoicePdf(api, tenant.tenantId, inv.invoiceID!);
          await writeFile(target, pdf);
          downloaded.push({
            invoiceNumber: number,
            contact: inv.contact?.name,
            amountDue: inv.amountDue,
            path: target,
            bytes: pdf.length,
          });
        } catch (err) {
          failed.push({ invoiceNumber: number, error: describeError(err) });
        }
      }

      return text({
        org: tenant.tenantName,
        directory: dir,
        matched: found.length,
        downloaded: downloaded.length,
        skipped: skipped.length,
        failed: failed.length,
        totalDue: downloaded.reduce((sum, d) => sum + (d.amountDue ?? 0), 0),
        files: downloaded,
        ...(skipped.length ? { skippedFiles: skipped } : {}),
        ...(failed.length ? { failures: failed } : {}),
      });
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
