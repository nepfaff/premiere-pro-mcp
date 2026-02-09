# Premiere Pro MCP

MCP server for Adobe Premiere Pro that lets you execute arbitrary JavaScript against the [Premiere Pro UXP API](https://developer.adobe.com/premiere-pro/uxp/ppro_reference/).

Unlike other Premiere Pro MCPs that expose a fixed set of tools, this one exposes a single `execute-script` tool. The LLM generates the code on the fly, giving you the full power of the Premiere Pro API.

## Architecture

```
LLM / Claude ──MCP──▶ Node.js MCP Server ──file──▶ UXP Plugin ──eval──▶ Premiere Pro
                          (stdio)          ~/Documents/ppro-mcp-bridge/      (UXP API)
```

1. The MCP server writes a command (JS code) to `~/Documents/ppro-mcp-bridge/ppro_command.json`
2. The UXP plugin polls for commands, `eval()`s the script in the Premiere Pro context
3. Results are written to `~/Documents/ppro-mcp-bridge/ppro_result.json`
4. The MCP server polls for and returns the result

## Prerequisites

- Adobe Premiere Pro 2025 (v25.3.0+)
- Node.js 18+
- [UXP Developer Tool](https://developer.adobe.com/premiere-pro/uxp/introduction/) (for loading the plugin)

## Setup

### 1. Install and build the MCP server

```bash
cd premiere-pro-mcp
npm install
```

### 2. Load the UXP plugin in Premiere Pro

1. Open the **UXP Developer Tool** (from Creative Cloud, or Premiere Pro > Plugins > Development > UXP Developer Tool)
2. Click **Add Plugin** and select `src/plugin/manifest.json`
3. Click **Load** to load the plugin into Premiere Pro
4. The **MCP Bridge** panel appears and starts polling for commands

### 3. Configure your MCP client

Add to your Claude Desktop / Claude Code MCP config:

```json
{
  "mcpServers": {
    "premiere-pro": {
      "command": "node",
      "args": ["/path/to/premiere-pro-mcp/build/index.js"]
    }
  }
}
```

## Tools

### `execute-script`

Execute JavaScript in the Premiere Pro UXP context. Scripts have access to:
- `app` — the `premierepro` module
- `constants` — `premierepro.Constants`

All Premiere Pro APIs are async — use `await`. Use `return` to send data back.

```js
// List all sequences
const project = await app.Project.getActiveProject();
const sequences = await project.getSequences();
return sequences.map(s => ({ name: s.name, id: s.sequenceId }));
```

```js
// Import media
const project = await app.Project.getActiveProject();
const root = await project.getRootItem();
await project.importFiles(["/path/to/video.mp4"], true, root);
return "Done";
```

```js
// Export sequence
const project = await app.Project.getActiveProject();
const sequence = (await project.getSequences())[0];
const manager = await app.EncoderManager.getManager();
await manager.exportSequence(
  sequence, constants.ExportType.IMMEDIATELY,
  "/output/video.mp4", "/path/to/preset.epr"
);
return "Export started";
```

### `get-results`

Retrieve results from the last script execution (useful if `execute-script` times out).

### `get-help`

Get help text with API examples and a link to the full Premiere Pro UXP API reference.

## How it works

The UXP plugin uses `allowCodeGenerationFromStrings: true` in its manifest to enable `eval()`. This lets the MCP server send arbitrary JavaScript which gets executed in the Premiere Pro UXP context with full access to the Premiere Pro API.

This is the same pattern used by the [After Effects MCP](https://github.com/Dakkshin/after-effects-mcp), but adapted for Premiere Pro's UXP plugin system instead of After Effects' ExtendScript/CEP.
