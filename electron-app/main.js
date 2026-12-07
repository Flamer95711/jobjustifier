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

const AUTH_PLATFORMS = {
  linkedin: {
    label: "LinkedIn",
    partition: "persist:linkedin-auth",
    homeUrl: "https://www.linkedin.com/jobs/",
    domains: [".linkedin.com", ".www.linkedin.com"],
    authCookies: ["li_at"],
  },
  indeed: {
    label: "Indeed",
    partition: "persist:indeed-auth",
    homeUrl: "https://www.indeed.com/",
    domains: [".indeed.com", ".in.indeed.com", ".www.indeed.com", ".secure.indeed.com"],
    authCookies: ["PPID", "SURF", "SHOE", "INDEED_SESSION"],
  },
  naukri: {
    label: "Naukri",
    partition: "persist:naukri-auth",
    homeUrl: "https://www.naukri.com/mnjuser/recommendedjobs",
    domains: [".naukri.com", ".www.naukri.com"],
    authCookies: ["nauk_at", "MYNAUKRI"],
  },
  instahyre: {
    label: "Instahyre",
    partition: "persist:instahyre-auth",
    homeUrl: "https://www.instahyre.com/candidate/opportunities/?matching=true",
    domains: [".instahyre.com", ".www.instahyre.com"],
    authCookies: ["sessionid"],
  },
  wellfound: {
    label: "Wellfound",
    partition: "persist:wellfound-auth",
    homeUrl: "https://wellfound.com/jobs",
    domains: [".wellfound.com", ".www.wellfound.com"],
    authCookies: ["_wellfound_session", "_angellist_session", "remember_user_token"],
  },
};

const ALL_MODES = new Set(["linkedin", "public", "auth", "indeed", "greenhouse", "naukri", "instahyre", "wellfound"]);
const CHROME_UA =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

function normalizePlatform(mode) {
  if (mode === "public" || mode === "auth") return "linkedin";
  return ALL_MODES.has(mode) ? mode : "linkedin";
}

let mainWindow = null;
let guestView = null;
const authViews = new Map();
let currentMode = "linkedin";
let currentSignedIn = false;
let stopRequested = false;
let scrapeInFlight = false;

function allViews() {
  const list = [];
  if (guestView) list.push(guestView);
  for (const v of authViews.values()) {
    if (v) list.push(v);
  }
  return list;
}

function getOrCreateAuthView(platform) {
  const cfg = AUTH_PLATFORMS[platform];
  if (!cfg) return guestView;
  const existing = authViews.get(platform);
  if (existing && !existing.webContents.isDestroyed()) return existing;

  const view = new BrowserView({
    webPreferences: { partition: cfg.partition, contextIsolation: true },
  });
  if (platform !== "linkedin") {
    view.webContents.setUserAgent(CHROME_UA);
  }
  view.setBackgroundColor("#1e1e1e");
  view.webContents.loadFile(path.join(__dirname, "renderer", "placeholder.html"));
  wireViewEvents(view);
  authViews.set(platform, view);
  return view;
}

function activeView() {
  if (currentSignedIn && AUTH_PLATFORMS[currentMode]) {
    return getOrCreateAuthView(currentMode);
  }
  return guestView;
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
  for (const view of allViews()) {
    view.setBounds(bounds);
  }
}

/** A BrowserView always paints over the page, so the tracker needs it detached. */
function attachActiveViewForWorkspace() {
  if (!mainWindow) return;
  if (workspace === "tracker") {
    for (const view of allViews()) {
      if (mainWindow.getBrowserViews().includes(view)) {
        mainWindow.removeBrowserView(view);
      }
    }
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
  for (const view of allViews()) {
    if (mainWindow.getBrowserViews().includes(view)) {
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
  guestView = new BrowserView({
    webPreferences: { partition: "linkedin-public", contextIsolation: true },
  });
  guestView.webContents.setUserAgent(CHROME_UA);
  guestView.setBackgroundColor("#1e1e1e");
  guestView.webContents.loadFile(placeholderPath);

  const linkedinAuthView = getOrCreateAuthView("linkedin");

  // Carry the previous LinkedIn session straight into the view, so the signed-in
  // flow opens on LinkedIn rather than asking for a login that already happened.
  (async () => {
    const restored = await ensureLinkedInSession();
    console.log(restored ? "[session] LinkedIn session restored" : "[session] no stored LinkedIn session");
    if (!linkedinAuthView || linkedinAuthView.webContents.isDestroyed()) return;
    if (restored) {
      linkedinAuthView.webContents.loadURL(AUTH_PLATFORMS.linkedin.homeUrl);
    } else {
      linkedinAuthView.webContents.loadFile(placeholderPath);
    }
  })();
  wireViewEvents(guestView);

  attachActiveView();

  mainWindow.on("resize", layoutViews);
  mainWindow.on("closed", () => {
    mainWindow = null;
    guestView = null;
    authViews.clear();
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

const JOB_STATUSES = {
  YET_TO_APPLY: "Yet to be applied",
  GOT_REFERRAL: "Got referral",
  APPLIED_WITHOUT_REFERRAL: "Applied without referral",
};

function normalizeStatus(status) {
  if (status === JOB_STATUSES.GOT_REFERRAL) return JOB_STATUSES.GOT_REFERRAL;
  if (status === JOB_STATUSES.APPLIED_WITHOUT_REFERRAL || status === "Applied") {
    return JOB_STATUSES.APPLIED_WITHOUT_REFERRAL;
  }
  return JOB_STATUSES.YET_TO_APPLY;
}

function isAppliedStatus(status) {
  const normalized = normalizeStatus(status);
  return (
    normalized === JOB_STATUSES.GOT_REFERRAL ||
    normalized === JOB_STATUSES.APPLIED_WITHOUT_REFERRAL
  );
}

function trackerRows(store) {
  return Object.entries(store.jobs)
    .map(([key, job]) => ({ key, ...job, status: normalizeStatus(job.status) }))
    .sort((a, b) => {
      // Still to apply first, newest first within each group.
      const aApplied = isAppliedStatus(a.status);
      const bApplied = isAppliedStatus(b.status);
      if (aApplied !== bApplied) return aApplied ? 1 : -1;
      return String(b.first_seen || "").localeCompare(String(a.first_seen || ""));
    });
}

function trackerPayload(store) {
  const rows = trackerRows(store);
  const yetToApply = rows.filter((r) => r.status === JOB_STATUSES.YET_TO_APPLY).length;
  const gotReferral = rows.filter((r) => r.status === JOB_STATUSES.GOT_REFERRAL).length;
  const appliedWithoutReferral = rows.filter((r) => r.status === JOB_STATUSES.APPLIED_WITHOUT_REFERRAL).length;
  return {
    rows,
    stats: {
      total: rows.length,
      yetToApply,
      gotReferral,
      appliedWithoutReferral,
      applied: gotReferral + appliedWithoutReferral,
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
      status: JOB_STATUSES.YET_TO_APPLY,
      applied_at: null,
      first_seen: now,
      last_seen: now,
    };
  }

  saveTracker(store);
  return { added, ...trackerPayload(store) };
}

const AUTH_PARTITION = AUTH_PLATFORMS.linkedin.partition;
const JOBS_HOME = AUTH_PLATFORMS.linkedin.homeUrl;

async function getPlatformSession(platform) {
  const cfg = AUTH_PLATFORMS[platform];
  if (!cfg) return null;
  const view = authViews.get(platform);
  if (view && !view.webContents.isDestroyed()) return view.webContents.session;
  return session.fromPartition(cfg.partition);
}

async function hasCookie(name, platform = "linkedin") {
  try {
    const cfg = AUTH_PLATFORMS[platform];
    const target = await getPlatformSession(platform);
    if (!cfg || !target) return false;
    for (const domain of cfg.domains) {
      const found = await target.cookies.get({ domain, name });
      const usable = found.find(
        (c) => c.value && (!c.expirationDate || c.expirationDate * 1000 > Date.now())
      );
      if (usable) return true;
    }
  } catch (_) {}
  return false;
}

/** A live, usable LinkedIn session right now. */
async function hasLinkedInSession() {
  return hasCookie("li_at", "linkedin");
}

/**
 * A persistent partition loads its cookie store asynchronously, so a check
 * fired the instant the window is created can come back empty even though the
 * token is on disk. Give it a moment before concluding there is no session.
 */
async function hasCookieSoon(name, attempts = 5, waitMs = 400, platform = "linkedin") {
  for (let i = 0; i < attempts; i++) {
    if (await hasCookie(name, platform)) return true;
    await new Promise((resolve) => setTimeout(resolve, waitMs));
  }
  return false;
}

/**
 * Get back to a signed-in LinkedIn state without asking the user: if the live
 * cookie is gone but the remember-me token is there, load LinkedIn once to redeem it.
 */
async function ensureLinkedInSession() {
  if (await hasLinkedInSession()) return true;
  if (!(await hasCookieSoon("li_rm", 5, 400, "linkedin"))) return false;
  const linkedinView = authViews.get("linkedin");
  if (!linkedinView || linkedinView.webContents.isDestroyed()) return false;

  try {
    await linkedinView.webContents.loadURL("https://www.linkedin.com/feed/");
  } catch (_) {
    return false;
  }

  // LinkedIn rotates the remember-me token on each use and revokes stale ones.
  // When it refuses, /feed lands on the login form instead of the feed.
  const landed = linkedinView.webContents.getURL() || "";
  if (landed.includes("/uas/login") || landed.includes("/login") || landed.includes("/checkpoint")) {
    return false;
  }
  // LinkedIn issues the new session cookie during the page load, which takes a
  // few seconds; a single check right after loadURL resolves is too early.
  return hasCookieSoon("li_at", 12, 700, "linkedin");
}

async function checkDomLoggedIn(platform) {
  const view = authViews.get(platform);
  if (!view || view.webContents.isDestroyed()) return false;
  const url = (view.webContents.getURL() || "").toLowerCase();
  if (!url || url.startsWith("file://")) return false;
  if (url.includes("/login") || url.includes("/nlogin") || url.includes("/auth") || url.includes("/checkpoint")) {
    return false;
  }
  try {
    return await view.webContents.executeJavaScript(`(() => {
      const p = ${JSON.stringify(platform)};
      const href = location.href.toLowerCase();
      if (p === 'naukri') {
        if (href.includes('/mnjuser/')) return true;
        return Boolean(document.querySelector('.naukri-user, .user-profile, a[href*="/mnjuser/"]') && !document.querySelector('.login_Layer'));
      }
      if (p === 'instahyre') {
        if (href.includes('/candidate/')) return true;
        return Boolean(document.querySelector('a[href*="/candidate/"], a[href*="/logout"]'));
      }
      if (p === 'indeed') {
        if (!href.includes('indeed.')) return false;
        return Boolean(document.querySelector('[data-gnav-element-name="Notifications"], [aria-label*="Account"], a[href*="/myjobs"], a[href*="/account/"]') && !document.querySelector('a[href*="account/login"]'));
      }
      if (p === 'wellfound') {
        if (!href.includes('wellfound.com')) return false;
        return Boolean(document.querySelector('[data-test="UserMenu"], a[href*="/profile"], a[href*="/logout"]') && !document.querySelector('a[href*="/login"]'));
      }
      return false;
    })()`, true);
  } catch (_) {
    return false;
  }
}

async function isPlatformLoggedIn(platform) {
  const cfg = AUTH_PLATFORMS[platform];
  if (!cfg) return null;
  if (platform === "linkedin") return ensureLinkedInSession();

  for (const cookieName of cfg.authCookies) {
    if (await hasCookie(cookieName, platform)) return true;
  }
  return checkDomLoggedIn(platform);
}

/** Drop the stored session for a platform so the next login starts clean. */
async function clearPlatformSession(platform = "linkedin") {
  try {
    const target = await getPlatformSession(platform);
    if (!target) return false;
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

ipcMain.handle("ui:set-mode", async (_evt, payload) => {
  const rawMode = typeof payload === "string" ? payload : payload && payload.mode;
  const platform = normalizePlatform(rawMode);
  const supportsLogin = Boolean(AUTH_PLATFORMS[platform]);
  const loggedIn = supportsLogin ? await isPlatformLoggedIn(platform) : null;

  currentMode = platform;
  if (typeof payload === "object" && payload !== null && typeof payload.signedIn === "boolean") {
    currentSignedIn = supportsLogin && payload.signedIn;
  } else if (rawMode === "auth") {
    currentSignedIn = true;
  } else {
    currentSignedIn = supportsLogin && Boolean(loggedIn);
  }

  if (currentSignedIn) {
    getOrCreateAuthView(platform);
  }
  attachActiveViewForWorkspace();
  return { mode: currentMode, signedIn: currentSignedIn, supportsLogin, loggedIn };
});

ipcMain.handle("ui:open-login", async (_evt, payload) => {
  const rawMode = typeof payload === "string" ? payload : payload && payload.mode;
  const location = payload && typeof payload === "object" ? payload.location : "";
  const platform = normalizePlatform(rawMode || currentMode);
  const cfg = AUTH_PLATFORMS[platform];
  if (!cfg) return { ok: false, error: "This source does not require login." };

  currentMode = platform;
  currentSignedIn = true;
  const view = getOrCreateAuthView(platform);
  workspace = "live";
  attachActiveViewForWorkspace();

  if (await isPlatformLoggedIn(platform)) {
    await view.webContents.loadURL(cfg.homeUrl);
    return { ok: true, alreadyLoggedIn: true, url: view.webContents.getURL() };
  }
  await orchestrator.openLogin(view, platform, location);
  return { ok: true, alreadyLoggedIn: false, url: view.webContents.getURL() };
});

ipcMain.handle("ui:check-login", async (_evt, rawMode) => {
  const platform = normalizePlatform(rawMode || currentMode);
  if (!AUTH_PLATFORMS[platform]) return { loggedIn: null, supportsLogin: false };
  const view = authViews.get(platform);
  const loggedIn = await isPlatformLoggedIn(platform);
  return {
    loggedIn,
    supportsLogin: true,
    url: view && !view.webContents.isDestroyed() ? view.webContents.getURL() : "",
  };
});

ipcMain.handle("ui:sign-out", async (_evt, rawMode) => {
  const platform = normalizePlatform(rawMode || currentMode);
  const cfg = AUTH_PLATFORMS[platform];
  if (!cfg) return { ok: false, loggedIn: false };

  const cleared = await clearPlatformSession(platform);
  const view = authViews.get(platform);
  if (cleared && view && !view.webContents.isDestroyed()) {
    view.webContents.loadURL(orchestrator.getLoginUrl(platform));
  }
  return { ok: cleared, loggedIn: false };
});

ipcMain.on("ui:start-scrape", async (_evt, payload) => {
  if (scrapeInFlight) {
    sendProgress({ type: "log", message: "A scrape is already running." });
    return;
  }
  const { mode, signedIn, recommendedOnly, keywords, location, experienceLevel, experienceYears, postedWithinHours, maxJobs } = payload;
  const platform = normalizePlatform(mode);
  const useAuth = Boolean(signedIn) && Boolean(AUTH_PLATFORMS[platform]);
  const view = useAuth ? getOrCreateAuthView(platform) : guestView;
  if (!view) return;

  currentMode = platform;
  currentSignedIn = useAuth;
  attachActiveViewForWorkspace();

  if (useAuth && !(await isPlatformLoggedIn(platform))) {
    const label = AUTH_PLATFORMS[platform].label;
    sendProgress({
      type: "error",
      message: `Not logged into ${label}. Click 'Open ${label} login' in the form, sign in inside the live view, then start the scrape (or uncheck 'Use signed-in account').`,
    });
    return;
  }

  const scrapeMode = platform === "linkedin" ? (useAuth ? "auth" : "public") : platform;
  stopRequested = false;
  scrapeInFlight = true;
  sendProgress({ type: "status", status: "running" });

  try {
    const records = await orchestrator.runScrape(
      view,
      {
        mode: scrapeMode,
        signedIn: useAuth,
        recommendedOnly: useAuth && Boolean(recommendedOnly),
        keywords,
        location,
        experienceLevel,
        experienceYears,
        postedWithinHours,
        maxJobs,
        delayRange: scrapeMode === "auth" ? [3000, 6000] : [1500, 3500],
      },
      { onProgress: sendProgress, shouldStop: () => stopRequested }
    );

    if (records.length === 0) {
      sendProgress({ type: "status", status: "idle" });
      sendProgress({ type: "log", message: "No jobs scraped." });
      scrapeInFlight = false;
      return;
    }

    const tracker = upsertScrapedJobs(records, scrapeMode);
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

// Opens the posting in the user's browser without changing status so they can ask for a referral.
ipcMain.handle("tracker:open", async (_evt, key) => {
  const store = loadTracker();
  const job = store.jobs[key];
  if (!job) return { ok: false, error: "That job is no longer in the tracker." };
  if (!job.source_url) return { ok: false, error: "This job has no URL to open." };

  await shell.openExternal(job.source_url);
  return { ok: true };
});

// Opens the posting in the user's own browser — where they are already logged
// in — and marks the row applied in the same click.
ipcMain.handle("tracker:apply", async (_evt, key) => {
  const store = loadTracker();
  const job = store.jobs[key];
  if (!job) return { ok: false, error: "That job is no longer in the tracker." };

  if (job.source_url) {
    await shell.openExternal(job.source_url);
  }
  const current = normalizeStatus(job.status);
  job.status =
    current === JOB_STATUSES.YET_TO_APPLY ? JOB_STATUSES.APPLIED_WITHOUT_REFERRAL : current;
  job.applied_at = job.applied_at || new Date().toISOString();
  saveTracker(store);
  return { ok: true, ...trackerPayload(store) };
});

ipcMain.handle("tracker:set-status", async (_evt, { key, status }) => {
  const store = loadTracker();
  const job = store.jobs[key];
  if (!job) return { ok: false, error: "That job is no longer in the tracker." };
  const next = normalizeStatus(status);
  job.status = next;
  job.applied_at = isAppliedStatus(next) ? job.applied_at || new Date().toISOString() : null;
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
