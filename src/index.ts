import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { z } from "zod";

const server = new McpServer({
  name: "PremiereProServer",
  version: "1.0.0",
});

// Bridge directory shared between Node.js MCP server and Premiere Pro UXP plugin.
// Uses ~/Documents/ppro-mcp-bridge/ so both sides resolve to the same location.
function getBridgeDir(): string {
  const dir = path.join(os.homedir(), "Documents", "ppro-mcp-bridge");
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return dir;
}

function commandFilePath(): string {
  return path.join(getBridgeDir(), "ppro_command.json");
}

function resultFilePath(): string {
  return path.join(getBridgeDir(), "ppro_result.json");
}

// Clear the result file so we can detect fresh results.
function clearResults(): void {
  try {
    fs.writeFileSync(
      resultFilePath(),
      JSON.stringify(
        {
          status: "waiting",
          message: "Waiting for result from Premiere Pro...",
          timestamp: new Date().toISOString(),
        },
        null,
        2
      )
    );
  } catch (e) {
    console.error("Error clearing results:", e);
  }
}

// Write a command for the UXP plugin to pick up.
function writeCommand(script: string, id: string): void {
  const data = {
    id,
    script,
    timestamp: new Date().toISOString(),
    status: "pending",
  };
  fs.writeFileSync(commandFilePath(), JSON.stringify(data, null, 2));
  console.error(`Command ${id} written to bridge`);
}

// Poll for a result matching the given command ID.
async function waitForResult(
  commandId: string,
  timeoutMs = 30000,
  pollMs = 300
): Promise<string> {
  const start = Date.now();
  const rPath = resultFilePath();

  while (Date.now() - start < timeoutMs) {
    try {
      if (fs.existsSync(rPath)) {
        const content = fs.readFileSync(rPath, "utf8");
        if (content) {
          const parsed = JSON.parse(content);
          if (
            parsed._commandId === commandId &&
            (parsed.status === "success" || parsed.status === "error")
          ) {
            return content;
          }
        }
      }
    } catch {
      // transient read / parse error – keep polling
    }
    await new Promise((r) => setTimeout(r, pollMs));
  }

  return JSON.stringify({
    status: "error",
    message: `Timed out after ${timeoutMs}ms waiting for Premiere Pro. Is the MCP Bridge panel open?`,
  });
}

// Read whatever is currently in the result file.
function readLastResult(): string {
  try {
    const rPath = resultFilePath();
    if (fs.existsSync(rPath)) {
      return fs.readFileSync(rPath, "utf8");
    }
    return JSON.stringify({ error: "No result file found." });
  } catch (e) {
    return JSON.stringify({ error: `Failed to read results: ${e}` });
  }
}

// ─── Tools ────────────────────────────────────────────────────────────────────

server.tool(
  "execute-script",
  `Execute JavaScript in the Premiere Pro UXP context.
The script runs inside the UXP plugin and has access to:
  - \`app\`  – the premierepro module (require("premierepro"))
  - \`constants\` – premierepro.Constants
All Premiere Pro UXP APIs are async — use \`await\`.
Use \`return <value>\` to send data back.`,
  {
    script: z
      .string()
      .describe(
        "JavaScript code to execute. Use `await` for async Premiere Pro APIs. `return` a value to get it back."
      ),
    timeout: z
      .number()
      .optional()
      .describe("Timeout in ms (default 30000)"),
  },
  async ({ script, timeout }) => {
    const commandId = `cmd_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;

    try {
      clearResults();
      writeCommand(script, commandId);
      const result = await waitForResult(commandId, timeout || 30000);

      return { content: [{ type: "text", text: result }] };
    } catch (e) {
      return {
        content: [{ type: "text", text: `Error: ${e}` }],
        isError: true,
      };
    }
  }
);

server.tool(
  "get-results",
  "Get results from the last script execution in Premiere Pro",
  {},
  async () => {
    return { content: [{ type: "text", text: readLastResult() }] };
  }
);

server.tool(
  "get-help",
  "Get help on using the Premiere Pro MCP integration and the UXP API",
  {},
  async () => {
    return {
      content: [
        {
          type: "text",
          text: `# Premiere Pro MCP Integration

## Setup
1. Open the UXP Developer Tool (from Creative Cloud or Premiere Pro > Plugins > Development > UXP Developer Tool).
2. Click **Add Plugin** and select \`src/plugin/manifest.json\` from this project.
3. Click **Load** to load the plugin into Premiere Pro.
4. The **MCP Bridge** panel appears — it automatically polls for commands.

## Usage
Use the \`execute-script\` tool to run JavaScript in the Premiere Pro UXP context.

### Available globals
- \`app\` — the \`premierepro\` module (\`require("premierepro")\`)
- \`constants\` — \`require("premierepro").Constants\`

All Premiere Pro APIs are **async** — use \`await\`. Use \`return\` to send data back.

### Examples

**Get project info:**
\`\`\`js
const project = await app.Project.getActiveProject();
return { name: project.name };
\`\`\`

**List sequences:**
\`\`\`js
const project = await app.Project.getActiveProject();
const sequences = await project.getSequences();
return sequences.map(s => ({ name: s.name, id: s.sequenceId }));
\`\`\`

**Import media:**
\`\`\`js
const project = await app.Project.getActiveProject();
const root = await project.getRootItem();
await project.importFiles(["/path/to/video.mp4"], true, root);
return "Media imported";
\`\`\`

**Export a frame:**
\`\`\`js
const project = await app.Project.getActiveProject();
const sequence = (await project.getSequences())[0];
const size = await sequence.getFrameSize();
const t = app.TickTime.createWithSeconds(5);
await app.Exporter.exportSequenceFrame(sequence, t, "frame", "/tmp", size.width, size.height);
return "Frame exported to /tmp/frame.png";
\`\`\`

**Export sequence:**
\`\`\`js
const project = await app.Project.getActiveProject();
const sequence = (await project.getSequences())[0];
const manager = await app.EncoderManager.getManager();
await manager.exportSequence(
  sequence,
  constants.ExportType.IMMEDIATELY,
  "/path/to/output.mp4",
  "/path/to/preset.epr"
);
return "Export started";
\`\`\`

### Full API Reference
https://developer.adobe.com/premiere-pro/uxp/ppro_reference/
`,
        },
      ],
    };
  }
);

// ─── Start ────────────────────────────────────────────────────────────────────

async function main() {
  console.error("Premiere Pro MCP Server starting...");
  console.error(`Bridge directory: ${getBridgeDir()}`);
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("Premiere Pro MCP Server running...");
}

main().catch((e) => {
  console.error("Fatal error:", e);
  process.exit(1);
});
