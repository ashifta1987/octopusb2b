/**
 * Same MCP endpoint at a second URL: /mcp/v2.
 *
 * Re-exports the handler from app/mcp/route.ts — same x-api-key gate, same tools, no duplicated logic.
 * It exists because an MCP client cached the tool list against https://www.hostoctopus.com/mcp and will not
 * re-fetch it; a new URL gives that client a fresh list.
 */
export { GET, POST } from "../route";
