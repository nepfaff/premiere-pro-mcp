/* Premiere Pro MCP Bridge — UXP Plugin
 *
 * Polls ~/Documents/ppro-mcp-bridge/ for commands written by the MCP server,
 * eval()s the script string in the Premiere Pro UXP context, and writes back
 * the result.
 *
 * The eval'd code has access to `app` (premierepro module), `constants`, and
 * all standard UXP APIs.
 */

const { entrypoints } = require("uxp");
const fs = require("fs");
const premierepro = require("premierepro");

// These are made available to eval'd scripts via closure scope.
const app = premierepro;
const constants = premierepro.Constants;

// ─── Bridge paths ─────────────────────────────────────────────────────────────

let BRIDGE_DIR;
try {
  const os = require("os");
  BRIDGE_DIR = os.homedir() + "/Documents/ppro-mcp-bridge";
} catch (_e) {
  // Fallback if os module is unavailable in this UXP build
  const home =
    typeof process !== "undefined" && process.env
      ? process.env.HOME || process.env.USERPROFILE
      : null;
  BRIDGE_DIR = home
    ? home + "/Documents/ppro-mcp-bridge"
    : "/tmp/ppro-mcp-bridge";
}

const COMMAND_FILE = BRIDGE_DIR + "/ppro_command.json";
const RESULT_FILE = BRIDGE_DIR + "/ppro_result.json";

// ─── Promisified fs helpers ───────────────────────────────────────────────────
// UXP's fs module only exposes callback-based APIs.

function readFileAsync(filePath) {
  return new Promise((resolve, reject) => {
    fs.readFile(filePath, { encoding: "utf-8" }, (err, data) => {
      if (err) reject(err);
      else resolve(data);
    });
  });
}

function writeFileAsync(filePath, data) {
  return new Promise((resolve, reject) => {
    fs.writeFile(filePath, data, { encoding: "utf-8" }, (err) => {
      if (err) reject(err);
      else resolve();
    });
  });
}

function mkdirAsync(dirPath) {
  return new Promise((resolve, reject) => {
    fs.mkdir(dirPath, { recursive: true }, (err) => {
      if (err && err.code !== "EEXIST") reject(err);
      else resolve();
    });
  });
}

function fileExists(filePath) {
  return new Promise((resolve) => {
    fs.lstat(filePath, (err) => resolve(!err));
  });
}

// ─── UI helpers ───────────────────────────────────────────────────────────────

const statusEl = document.getElementById("status");
const logEl = document.getElementById("log");
const autoRunCb = document.getElementById("autoRun");
const checkBtn = document.getElementById("checkBtn");

function logToPanel(msg) {
  const ts = new Date().toLocaleTimeString();
  const line = document.createElement("div");
  line.textContent = `${ts}  ${msg}`;
  logEl.insertBefore(line, logEl.firstChild);
  // Cap log length
  while (logEl.children.length > 200) logEl.removeChild(logEl.lastChild);
}

// ─── Script execution ─────────────────────────────────────────────────────────

async function executeScript(scriptString) {
  try {
    // Wrap in async IIFE so `await` and `return` work inside the script.
    // `app`, `constants`, and `premierepro` are in scope via closure.
    const result = await eval(`(async () => { ${scriptString} })()`);
    return { status: "success", result: result !== undefined ? result : null };
  } catch (e) {
    return { status: "error", message: String(e), stack: e.stack || "" };
  }
}

// ─── Command polling ──────────────────────────────────────────────────────────

let isChecking = false;
const POLL_MS = 1500;

async function initBridge() {
  try {
    await mkdirAsync(BRIDGE_DIR);
    logToPanel("Bridge directory: " + BRIDGE_DIR);
  } catch (e) {
    logToPanel("Bridge init error: " + e);
  }
}

async function checkForCommands() {
  if (isChecking || !autoRunCb.checked) return;
  isChecking = true;

  try {
    const exists = await fileExists(COMMAND_FILE);
    if (!exists) {
      isChecking = false;
      return;
    }

    const content = await readFileAsync(COMMAND_FILE);
    if (!content) {
      isChecking = false;
      return;
    }

    let commandData;
    try {
      commandData = JSON.parse(content);
    } catch {
      isChecking = false;
      return;
    }

    if (commandData.status !== "pending") {
      isChecking = false;
      return;
    }

    // Mark as running
    commandData.status = "running";
    await writeFileAsync(COMMAND_FILE, JSON.stringify(commandData, null, 2));

    statusEl.textContent = "Running...";
    logToPanel("Executing command " + (commandData.id || "?"));

    // Execute
    const result = await executeScript(commandData.script);
    result._responseTimestamp = new Date().toISOString();
    result._commandId = commandData.id || null;

    // Write result
    await writeFileAsync(RESULT_FILE, JSON.stringify(result, null, 2));

    // Mark completed
    commandData.status = "completed";
    await writeFileAsync(COMMAND_FILE, JSON.stringify(commandData, null, 2));

    const msg =
      result.status === "success"
        ? "Completed"
        : "Error: " + result.message;
    statusEl.textContent = msg;
    logToPanel(msg);
  } catch (e) {
    // ENOENT is expected when the command file doesn't exist yet
    const eStr = String(e);
    if (!eStr.includes("ENOENT") && !eStr.includes("no such file")) {
      logToPanel("Poll error: " + eStr);
    }
  }

  isChecking = false;
}

// ─── Entrypoints & startup ───────────────────────────────────────────────────

entrypoints.setup({
  panels: {
    mcpBridge: {
      show(_node) {
        // Panel is now visible
      },
    },
  },
});

checkBtn.addEventListener("click", () => {
  logToPanel("Manual check");
  checkForCommands();
});

initBridge().then(() => {
  setInterval(checkForCommands, POLL_MS);
  logToPanel("Polling started (every " + POLL_MS + "ms)");
  statusEl.textContent = "Ready — listening for commands";
});
