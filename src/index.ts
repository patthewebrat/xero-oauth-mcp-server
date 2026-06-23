#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { registerUtilityTools } from "./tools/utility.js";
import { registerContactTools } from "./tools/contacts.js";
import { registerInvoiceTools } from "./tools/invoices.js";
import { READONLY, DEFAULT_ORG } from "./config.js";

async function main() {
  const server = new McpServer({
    name: "xero",
    version: "0.1.0",
  });

  registerUtilityTools(server);
  registerContactTools(server);
  registerInvoiceTools(server);

  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error(
    `xero MCP ready (default org: ${DEFAULT_ORG}${READONLY ? ", READ-ONLY" : ""}).`,
  );
}

main().catch((err) => {
  console.error("Fatal:", err);
  process.exit(1);
});
