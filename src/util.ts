import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ZodRawShape } from "zod";
import { READONLY } from "./config.js";

type Content = { content: { type: "text"; text: string }[]; isError?: boolean };

export function text(value: unknown): Content {
  const body =
    typeof value === "string" ? value : JSON.stringify(value, null, 2);
  return { content: [{ type: "text", text: body }] };
}

export function errorText(message: string): Content {
  return { content: [{ type: "text", text: `Error: ${message}` }], isError: true };
}

/** Pull the most useful message out of a xero-node / fetch error. */
export function describeError(err: unknown): string {
  const e = err as any;
  const body = e?.response?.body ?? e?.body;
  if (body) {
    try {
      return typeof body === "string" ? body : JSON.stringify(body);
    } catch {
      /* fall through */
    }
  }
  return e?.message ? String(e.message) : String(err);
}

/** Register a read tool with uniform error handling. */
export function readTool(
  server: McpServer,
  name: string,
  description: string,
  shape: ZodRawShape,
  fn: (args: any) => Promise<Content>,
) {
  server.registerTool(name, { description, inputSchema: shape }, async (args: any) => {
    try {
      return await fn(args);
    } catch (err) {
      return errorText(describeError(err));
    }
  });
}

/** Register a write tool — refuses when XERO_READONLY is set. */
export function writeTool(
  server: McpServer,
  name: string,
  description: string,
  shape: ZodRawShape,
  fn: (args: any) => Promise<Content>,
) {
  server.registerTool(
    name,
    { description: `[WRITE] ${description}`, inputSchema: shape },
    async (args: any) => {
      if (READONLY) {
        return errorText("Server is in read-only mode (XERO_READONLY set).");
      }
      try {
        return await fn(args);
      } catch (err) {
        return errorText(describeError(err));
      }
    },
  );
}
