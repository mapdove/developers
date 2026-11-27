// One-click install links for the hosted server (https://api.mapdove.com/mcp), as used in README.md and
// docs/MCP-LISTINGS.md. `node scripts/install-links.mjs` prints them; the tests check the README carries these.
//
// Cursor: cursor://anysphere.cursor-deeplink/mcp/install?name=<name>&config=<base64 of the server's JSON>
//   (https://cursor.com/docs/mcp/install-links); the web form swaps the scheme for https://cursor.com/link/.
// VS Code: vscode:mcp/install?<URL-encoded JSON with name> (https://code.visualstudio.com/docs/agents/reference/mcp-configuration),
//   opened from a web page through https://vscode.dev/redirect?url=<URL-encoded vscode: link>.
import { fileURLToPath } from 'node:url';

export const MCP_URL = 'https://api.mapdove.com/mcp';
export const NAME = 'mapdove';

export function installLinks(url = MCP_URL, name = NAME) {
  const cursorConfig = Buffer.from(JSON.stringify({ url })).toString('base64');
  const cursor = `cursor://anysphere.cursor-deeplink/mcp/install?name=${name}&config=${encodeURIComponent(cursorConfig)}`;
  const vscode = `vscode:mcp/install?${encodeURIComponent(JSON.stringify({ name, type: 'http', url }))}`;
  return {
    cursor,
    cursorWeb: cursor.replace('cursor://anysphere.cursor-deeplink/', 'https://cursor.com/link/'),
    vscode,
    vscodeInsiders: vscode.replace(/^vscode:/, 'vscode-insiders:'),
    vscodeWeb: `https://vscode.dev/redirect?url=${encodeURIComponent(vscode)}`,
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  for (const [k, v] of Object.entries(installLinks())) console.log(`${k.padEnd(15)} ${v}`);
}
