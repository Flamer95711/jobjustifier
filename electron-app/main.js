const electron = require("electron");
const path = require("path");
const fs = require("fs");
const { spawn } = require("child_process");
const ExcelJS = require("exceljs");

// If executed with plain 'node main.js' or 'nodemon main.js', auto-spawn electron binary
if (typeof electron === "string" || !electron.app) {
  console.log("Launching via Electron binary...");
  const child = spawn(electron, [__dirname, "--no-sandbox"], { stdio: "inherit" });
  child.on("close", (code) => process.exit(code || 0));
  return;
}

const { app, BrowserWindow, BrowserView, ipcMain, dialog, shell, session } = electron;

if (app && app.commandLine) {
  app.commandLine.appendSwitch("disable-gpu-shader-disk-cache");
  app.commandLine.appendSwitch("disable-gpu");
}

const PROJECT_ROOT = path.resolve(__dirname, "..");
const SCRAPED_DIR = path.join(PROJECT_ROOT, "data", "scraped");

function loadEnvFile() {
  const envPath = path.join(PROJECT_ROOT, ".env");
  if (fs.existsSync(envPath)) {
    const content = fs.readFileSync(envPath, "utf8");
    for (const line of content.split("\n")) {
      const match = line.match(/^\s*([\w.-]+)\s*=\s*(.*)?\s*$/);
      if (match) {
        const key = match[1];
        let val = (match[2] || "").trim();
        if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
          val = val.slice(1, -1);
        }
        if (!process.env[key]) process.env[key] = val;
      }
    }
  }
}

loadEnvFile();

const orchestrator = require("./scraper/orchestrator");

const SIDEBAR_WIDTH = 300;
const LOG_RAIL_WIDTH = 340;
const TOPBAR_HEIGHT = 56;

// "live" shows the embedded browser; "tracker" gives the sheet the whole stage.
let workspace = "live";
const JOB_PROFILE_MAX_CHARS = 300;

function truncateText(text, maxChars = JOB_PROFILE_MAX_CHARS) {
  if (!text) return "";
  const collapsed = String(text).replace(/\s+/g, " ").trim();
  if (collapsed.length <= maxChars) return collapsed;
  return collapsed.slice(0, maxChars).trimEnd() + "…";
}

let mainWindow = null;
let publicView = null;
let authView = null;
let currentMode = "public";
let stopRequested = false;
let scrapeInFlight = false;

function activeView() {
  return currentMode === "auth" ? authView : publicView;
}

function layoutViews() {
  if (!mainWindow) return;
  const [width, height] = mainWindow.getContentSize();
  const bounds = {
    x: SIDEBAR_WIDTH,
    y: TOPBAR_HEIGHT,
    width: Math.max(0, width - SIDEBAR_WIDTH - LOG_RAIL_WIDTH),
    height: Math.max(0, height - TOPBAR_HEIGHT),
  };
  if (publicView) publicView.setBounds(bounds);
  if (authView) authView.setBounds(bounds);
}

/** A BrowserView always paints over the page, so the tracker needs it detached. */
function attachActiveViewForWorkspace() {
  if (!mainWindow) return;
  if (workspace === "tracker") {
    if (publicView) mainWindow.removeBrowserView(publicView);
    if (authView) mainWindow.removeBrowserView(authView);
    return;
  }
  attachActiveView();
}

function sendViewUrl(view) {
  if (mainWindow && !mainWindow.isDestroyed() && view === activeView()) {
    mainWindow.webContents.send("view:url", view.webContents.getURL());
  }
}

function wireViewEvents(view) {
  view.webContents.on("did-navigate", () => sendViewUrl(view));
  view.webContents.on("did-navigate-in-page", () => sendViewUrl(view));
}

function attachActiveView() {
  if (!mainWindow) return;
  for (const view of [publicView, authView]) {
    if (view && mainWindow.getBrowserViews().includes(view)) {
      mainWindow.removeBrowserView(view);
    }
  }
  const view = activeView();
  if (view) {
    mainWindow.addBrowserView(view);
    layoutViews();
    sendViewUrl(view);
  }
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 940,
    minWidth: 1000,
    minHeight: 640,
    title: "LinkedIn Job Scraper — Live View",
    backgroundColor: "#1e1e1e",
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  mainWindow.maximize();

  // Surface renderer errors in the terminal. A thrown handler used to fail
  // silently — the button simply stopped responding with nothing logged.
  mainWindow.webContents.on("console-message", (_evt, level, message, line, sourceId) => {
    if (level >= 2) console.error(`[renderer] ${message} (${sourceId}:${line})`);
  });

  mainWindow.loadFile(path.join(__dirname, "renderer", "index.html"));

  const placeholderPath = path.join(__dirname, "renderer", "placeholder.html");
  publicView = new BrowserView({
    webPreferences: { partition: "linkedin-public", contextIsolation: true },
  });
  authView = new BrowserView({
    webPreferences: { partition: AUTH_PARTITION, contextIsolation: true },
  });
  // Naukri and Wellfound both reject Electron's default user agent.
  const CHROME_UA =
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";
  publicView.webContents.setUserAgent(CHROME_UA);

  publicView.setBackgroundColor("#1e1e1e");
  authView.setBackgroundColor("#1e1e1e");
  publicView.webContents.loadFile(placeholderPath);

  // Carry the previous session straight into the view, so the signed-in tab
  // opens on LinkedIn rather than asking for a login that already happened.
  // The placeholder is only loaded when there is nothing to restore: loading it
  // first would navigate away mid-redeem and cancel the request that mints the
  // new session cookie.
  (async () => {
    const restored = await ensureLinkedInSession();
    console.log(restored ? "[session] LinkedIn session restored" : "[session] no stored LinkedIn session");
    if (!authView || authView.webContents.isDestroyed()) return;
    if (restored) {
      authView.webContents.loadURL(JOBS_HOME);
    } else {
      authView.webContents.loadFile(placeholderPath);
    }
  })();
  wireViewEvents(publicView);
  wireViewEvents(authView);

  attachActiveView();

  mainWindow.on("resize", layoutViews);
  mainWindow.on("closed", () => {
    mainWindow = null;
    publicView = null;
    authView = null;
  });
}

app.whenReady().then(createWindow);

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

// ----------------------------------------------------------------------------
// Job tracker: every scraped posting is kept in one local file so the sheet in
// the app survives restarts and remembers which jobs were already applied to.
// ----------------------------------------------------------------------------
const TRACKER_PATH = path.join(app.getPath("userData"), "job-tracker.json");

function trackerKey(record) {
  const url = (record.source_url || "").split("?")[0].replace(/\/$/, "");
  if (url) return url.toLowerCase();
  return `${record.source || "unknown"}:${record.job_id || record.title || ""}`.toLowerCase();
}

function loadTracker() {
  try {
    const raw = fs.readFileSync(TRACKER_PATH, "utf8");
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && parsed.jobs ? parsed : { jobs: {} };
  } catch (_) {
    return { jobs: {} };
  }
}

function saveTracker(store) {
  try {
    fs.mkdirSync(path.dirname(TRACKER_PATH), { recursive: true });
    fs.writeFileSync(TRACKER_PATH, JSON.stringify(store, null, 2));
  } catch (err) {
    sendProgress({ type: "error", message: `Could not save the tracker: ${err.message}` });
  }
}

function trackerRows(store) {
  return Object.entries(store.jobs)
    .map(([key, job]) => ({ key, ...job }))
    .sort((a, b) => {
      // Still to apply first, newest first within each group.
      if ((a.status === "Applied") !== (b.status === "Applied")) return a.status === "Applied" ? 1 : -1;
      return String(b.first_seen || "").localeCompare(String(a.first_seen || ""));
    });
}

function trackerPayload(store) {
  const rows = trackerRows(store);
  return {
    rows,
    stats: {
      total: rows.length,
      applied: rows.filter((r) => r.status === "Applied").length,
    },
  };
}

/** Add this scrape's postings, keeping the status of ones already tracked. */
function upsertScrapedJobs(records, source) {
  const store = loadTracker();
  const now = new Date().toISOString();
  let added = 0;

  for (const record of records) {
    const key = trackerKey({ ...record, source });
    const existing = store.jobs[key];
    if (existing) {
      // Refresh the details but never touch the status the user set.
      store.jobs[key] = {
        ...existing,
        title: record.title || existing.title,
        company_name: record.company_name || existing.company_name,
        location: record.location || existing.location,
        required_experience: record.required_experience || existing.required_experience,
        last_seen: now,
      };
      continue;
    }
    added += 1;
    store.jobs[key] = {
      source,
      job_id: record.job_id || null,
      title: record.title || "Untitled",
      company_name: record.company_name || "",
      location: record.location || "",
      required_experience: record.required_experience || "Not Specified",
      description: truncateText(record.description, 400),
      source_url: record.source_url || "",
      posted_date: record.posted_date || null,
      status: "New",
      applied_at: null,
      first_seen: now,
      last_seen: now,
    };
  }

  saveTracker(store);
  return { added, ...trackerPayload(store) };
}

const AUTH_PARTITION = "persist:linkedin-auth";
const JOBS_HOME = "https://www.linkedin.com/jobs/";

/**
 * LinkedIn keeps two cookies that matter:
 *   li_at  the live session. It is a *session* cookie, so it is never written
 *          to disk and is always gone after a restart.
 *   li_rm  the remember-me token, which does persist (about a year).
 *
 * Loading any LinkedIn page with li_rm present makes LinkedIn mint a fresh
 * li_at. Checking only li_at is what made the app ask for a new login on every
 * launch, when the stored token could have restored the session silently.
 */
async function authSession() {
  return authView ? authView.webContents.session : session.fromPartition(AUTH_PARTITION);
}

async function hasCookie(name) {
  try {
    const target = await authSession();
    for (const domain of [".linkedin.com", ".www.linkedin.com"]) {
      const found = await target.cookies.get({ domain, name });
      const usable = found.find(
        (c) => c.value && (!c.expirationDate || c.expirationDate * 1000 > Date.now())
      );
      if (usable) return true;
    }
  } catch (_) {}
  return false;
}

/** A live, usable session right now. */
async function hasLinkedInSession() {
  return hasCookie("li_at");
}

/**
 * A persistent partition loads its cookie store asynchronously, so a check
 * fired the instant the window is created can come back empty even though the
 * token is on disk. Give it a moment before concluding there is no session.
 */
async function hasCookieSoon(name, attempts = 5, waitMs = 400) {
  for (let i = 0; i < attempts; i++) {
    if (await hasCookie(name)) return true;
    await new Promise((resolve) => setTimeout(resolve, waitMs));
  }
  return false;
}

/**
 * Get back to a signed-in state without asking the user: if the live cookie is
 * gone but the remember-me token is there, load LinkedIn once to redeem it.
 */
async function ensureLinkedInSession() {
  if (await hasLinkedInSession()) return true;
  if (!(await hasCookieSoon("li_rm"))) return false;
  if (!authView || authView.webContents.isDestroyed()) return false;

  try {
    await authView.webContents.loadURL("https://www.linkedin.com/feed/");
  } catch (_) {
    return false;
  }

  // LinkedIn rotates the remember-me token on each use and revokes stale ones.
  // When it refuses, /feed lands on the login form instead of the feed.
  const landed = authView.webContents.getURL() || "";
  if (landed.includes("/uas/login") || landed.includes("/login") || landed.includes("/checkpoint")) {
    return false;
  }
  // LinkedIn issues the new session cookie during the page load, which takes a
  // few seconds; a single check right after loadURL resolves is too early.
  return hasCookieSoon("li_at", 12, 700);
}

/** Drop the stored session so the next login starts clean. */
async function clearLinkedInSession() {
  try {
    const target = authView ? authView.webContents.session : session.fromPartition(AUTH_PARTITION);
    await target.clearStorageData({ storages: ["cookies", "localstorage"] });
    return true;
  } catch (_) {
    return false;
  }
}

function sendProgress(event) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send("scrape:progress", event);
  }
}

ipcMain.handle("ui:set-mode", async (_evt, mode) => {
  currentMode = ["auth", "indeed", "greenhouse", "naukri", "instahyre", "wellfound"].includes(mode) ? mode : "public";
  attachActiveViewForWorkspace();
  return { mode: currentMode, loggedIn: currentMode === "auth" ? await ensureLinkedInSession() : null };
});

ipcMain.handle("ui:open-login", async () => {
  if (!authView) return { ok: false };
  if (await ensureLinkedInSession()) {
    await authView.webContents.loadURL(JOBS_HOME);
    return { ok: true, alreadyLoggedIn: true, url: authView.webContents.getURL() };
  }
  await orchestrator.openLogin(authView);
  return { ok: true, alreadyLoggedIn: false, url: authView.webContents.getURL() };
});

ipcMain.handle("ui:check-login", async () => {
  if (!authView) return { loggedIn: false };
  return { loggedIn: await ensureLinkedInSession(), url: authView.webContents.getURL() };
});

ipcMain.handle("ui:sign-out", async () => {
  const cleared = await clearLinkedInSession();
  if (cleared && authView && !authView.webContents.isDestroyed()) {
    authView.webContents.loadURL("https://www.linkedin.com/login");
  }
  return { ok: cleared, loggedIn: false };
});

ipcMain.on("ui:start-scrape", async (_evt, payload) => {
  if (scrapeInFlight) {
    sendProgress({ type: "log", message: "A scrape is already running." });
    return;
  }
  const { mode, keywords, location, experienceLevel, experienceYears, postedWithinHours, maxJobs } = payload;
  const view = mode === "auth" ? authView : publicView;
  if (!view) return;

  if (mode === "auth" && !(await ensureLinkedInSession())) {
    sendProgress({ type: "error", message: "Not logged in. Click 'Open LinkedIn Login', sign in in the live view, then start the scrape." });
    return;
  }

  stopRequested = false;
  scrapeInFlight = true;
  sendProgress({ type: "status", status: "running" });

  try {
    const records = await orchestrator.runScrape(
      view,
      {
        mode,
        keywords,
        location,
        experienceLevel,
        experienceYears,
        postedWithinHours,
        maxJobs,
        delayRange: mode === "auth" ? [3000, 6000] : [1500, 3500],
      },
      { onProgress: sendProgress, shouldStop: () => stopRequested }
    );

    if (records.length === 0) {
      sendProgress({ type: "status", status: "idle" });
      sendProgress({ type: "log", message: "No jobs scraped." });
      scrapeInFlight = false;
      return;
    }

    const tracker = upsertScrapedJobs(records, mode);
    sendProgress({
      type: "log",
      message: `${tracker.added} new job${tracker.added === 1 ? "" : "s"} added to the tracker (${tracker.stats.applied} applied of ${tracker.stats.total} tracked).`,
    });
    sendProgress({ type: "done", records, keywords, tracker });
  } catch (err) {
    sendProgress({ type: "error", message: err.message });
  } finally {
    sendProgress({ type: "status", status: "idle" });
    scrapeInFlight = false;
  }
});

// The renderer sends this when the Stop button is clicked. Without a listener
// here the message went nowhere and the scrape ran to completion.
ipcMain.on("ui:stop-scrape", () => {
  if (!scrapeInFlight) {
    sendProgress({ type: "status", status: "idle" });
    return;
  }
  stopRequested = true;
  sendProgress({ type: "log", message: "Stop requested — finishing the page in flight ..." });
});

ipcMain.handle("ui:set-workspace", async (_evt, next) => {
  workspace = next === "tracker" ? "tracker" : "live";
  attachActiveViewForWorkspace();
  layoutViews();
  return { workspace };
});

ipcMain.handle("tracker:list", async () => trackerPayload(loadTracker()));

// Opens the posting in the user's own browser — where they are already logged
// in — and marks the row applied in the same click.
ipcMain.handle("tracker:apply", async (_evt, key) => {
  const store = loadTracker();
  const job = store.jobs[key];
  if (!job) return { ok: false, error: "That job is no longer in the tracker." };

  if (job.source_url) {
    await shell.openExternal(job.source_url);
  }
  job.status = "Applied";
  job.applied_at = new Date().toISOString();
  saveTracker(store);
  return { ok: true, ...trackerPayload(store) };
});

ipcMain.handle("tracker:set-status", async (_evt, { key, status }) => {
  const store = loadTracker();
  const job = store.jobs[key];
  if (!job) return { ok: false, error: "That job is no longer in the tracker." };
  job.status = status === "Applied" ? "Applied" : "New";
  job.applied_at = status === "Applied" ? job.applied_at || new Date().toISOString() : null;
  saveTracker(store);
  return { ok: true, ...trackerPayload(store) };
});

ipcMain.handle("tracker:remove", async (_evt, key) => {
  const store = loadTracker();
  delete store.jobs[key];
  saveTracker(store);
  return { ok: true, ...trackerPayload(store) };
});

ipcMain.handle("ui:export-excel", async (_evt, { records, keywords }) => {
  if (!records || records.length === 0) {
    throw new Error("No records to export.");
  }

  fs.mkdirSync(SCRAPED_DIR, { recursive: true });
  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
  const safeKeywords = (keywords || "jobs").replace(/\s+/g, "_").slice(0, 30);
  const defaultPath = path.join(SCRAPED_DIR, `scored_${safeKeywords}_${timestamp}.xlsx`);

  const { canceled, filePath } = await dialog.showSaveDialog(mainWindow, {
    title: "Export scraped + scored jobs",
    defaultPath,
    filters: [{ name: "Excel Workbook", extensions: ["xlsx"] }],
  });
  if (canceled || !filePath) return { ok: false, canceled: true };

  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("Jobs");
  sheet.columns = [
    { header: "job_url", key: "job_url", width: 40 },
    { header: "company", key: "company", width: 26 },
    { header: "role", key: "role", width: 32 },
    { header: "status", key: "status", width: 14 },
    { header: "applied_at", key: "applied_at", width: 16 },
    { header: "notes", key: "notes", width: 65 },
  ];
  sheet.getRow(1).font = { bold: true };
  sheet.getColumn("notes").alignment = { wrapText: true, vertical: "top" };

  for (const record of records) {
    const exp = record.required_experience || "Not stated";
    const desc = truncateText(record.description, 250);
    const notes = `Exp: ${exp}${desc ? " | " + desc : ""}`;

    const row = sheet.addRow({
      job_url: record.source_url || "",
      company: record.company_name || "",
      role: record.title || "",
      status: "Not Applied",
      applied_at: "",
      notes,
    });
    const applyCell = row.getCell("job_url");
    if (record.source_url) {
      applyCell.value = { text: record.source_url, hyperlink: record.source_url };
      applyCell.font = { color: { argb: "FF3860F2" }, underline: true };
    }
  }

  await workbook.xlsx.writeFile(filePath);
  return { ok: true, path: filePath };
});
