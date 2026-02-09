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

// UXP's os.homedir() is broken (returns "/Users/" instead of "/Users/<name>").
// Try multiple approaches to find the real home directory.
function getHomeDir() {
  // 1. process.env.HOME
  try {
    if (typeof process !== "undefined" && process.env && process.env.HOME && process.env.HOME.length > 7) {
      return process.env.HOME;
    }
  } catch (_) {}

  // 2. os.homedir() — only trust it if it looks valid (more than just "/Users/")
  try {
    const os = require("os");
    const h = os.homedir();
    if (h && h.length > 7) return h;
  } catch (_) {}

  // 3. Derive from plugin data folder if available
  try {
    const uxp = require("uxp");
    const dataFolder = uxp.storage.localFileSystem.getDataFolder();
    // Typically something like /Users/<name>/Library/...
    const m = String(dataFolder).match(/^(\/Users\/[^/]+)/);
    if (m) return m[1];
  } catch (_) {}

  return null;
}

const homeDir = getHomeDir();
const BRIDGE_DIR = homeDir
  ? homeDir + "/Documents/ppro-mcp-bridge"
  : "/tmp/ppro-mcp-bridge";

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
  return new Promise((resolve) => {
    // UXP's fs.mkdir may not support { recursive: true } and throws
    // even when the directory already exists. Always resolve — the MCP
    // server (Node.js side) creates the directory anyway.
    fs.mkdir(dirPath, {}, (err) => resolve());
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
  await mkdirAsync(BRIDGE_DIR);
  logToPanel("Bridge directory: " + BRIDGE_DIR);
}

async function checkForCommands() {
  if (isChecking || !autoRunCb.checked) return;
  isChecking = true;

  try {
    let content;
    try {
      content = await readFileAsync(COMMAND_FILE);
    } catch (readErr) {
      // File doesn't exist yet — normal, just skip
      isChecking = false;
      return;
    }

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
  logToPanel("BRIDGE_DIR = " + BRIDGE_DIR);
  logToPanel("COMMAND_FILE = " + COMMAND_FILE);

  // Run one immediate check to verify file access
  readFileAsync(COMMAND_FILE)
    .then((data) => logToPanel("File read OK: " + data.substring(0, 60) + "..."))
    .catch((err) => logToPanel("File read test error: " + String(err)));

  setInterval(checkForCommands, POLL_MS);
  logToPanel("Polling started (every " + POLL_MS + "ms)");
  statusEl.textContent = "Ready — listening for commands";
});
