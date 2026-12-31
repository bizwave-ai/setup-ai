/** A `.claude.json` or `.mcp.json` that already registers Firecrawl. */
export function firecrawlState(authorization: string): string {
  return JSON.stringify({
    mcpServers: {
      firecrawl: {
        type: 'http',
        url: 'https://mcp.firecrawl.dev/v2/mcp',
        headers: { Authorization: authorization },
      },
    },
  });
}
