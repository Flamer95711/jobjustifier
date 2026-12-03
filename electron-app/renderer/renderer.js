const state = {
  mode: "public",
  running: false,
  lastRecords: [],
  lastKeywords: "",
  trackerRows: [],
  trackerFilter: "all",
  workspace: "live",
};

const els = {
  tabs: document.querySelectorAll(".tab"),
  modeNote: document.getElementById("modeNote"),
  authControls: document.getElementById("authControls"),
  loginBtn: document.getElementById("loginBtn"),
  loginStatus: document.getElementById("loginStatus"),
  signOutBtn: document.getElementById("signOutBtn"),
  form: document.getElementById("scrapeForm"),
  keywords: document.getElementById("keywords"),
  location: document.getElementById("location"),
  experienceLevel: document.getElementById("experienceLevel"),
  experienceYears: document.getElementById("experienceYears"),
  postedWithinHours: document.getElementById("postedWithinHours"),
  maxJobs: document.getElementById("maxJobs"),
  startBtn: document.getElementById("startBtn"),
  stopBtn: document.getElementById("stopBtn"),
  liveBadge: document.getElementById("liveBadge"),
  viewUrl: document.getElementById("viewUrl"),
  log: document.getElementById("log"),
  exportBtn: document.getElementById("exportBtn"),
  exportBtnText: document.getElementById("exportBtnText"),
  exportFeedback: document.getElementById("exportFeedback"),
  trackerStats: document.getElementById("trackerStats"),
  statTracked: document.getElementById("statTracked"),
  statToApply: document.getElementById("statToApply"),
  statApplied: document.getElementById("statApplied"),
  workspaceButtons: document.querySelectorAll(".workspace-btn"),
  trackerPane: document.getElementById("trackerPane"),
  clearLogBtn: document.getElementById("clearLogBtn"),
  trackerFilters: document.querySelectorAll(".tracker-filter"),
  resultsBody: document.querySelector("#resultsTable tbody"),
};

let exportFeedbackTimer = null;
function showExportFeedback(message, type = "info", durationMs = 6000) {
  if (!els.exportFeedback) return;
  els.exportFeedback.textContent = message;
  els.exportFeedback.className = `export-feedback ${type}`;
  if (durationMs > 0) {
    clearTimeout(exportFeedbackTimer);
    exportFeedbackTimer = setTimeout(() => {
      els.exportFeedback.className = "export-feedback hidden";
    }, durationMs);
  }
}

const MODE_NOTES = {
  public:
    "Reads LinkedIn's logged-out job pages, one page of results at a time. Keep the volume low — LinkedIn throttles guests quickly.",
  auth:
    "Uses your own LinkedIn session. Open the login, sign in inside the live view, then start the scrape. Higher limits, higher risk to the account.",
  indeed:
    "Reads Indeed search results and job pages in the live view.",
  greenhouse:
    "Reads 44 company job boards straight from the Greenhouse API. No login, nothing to block.",
  naukri:
    "Reads Naukri search pages in the live view. Cards carry the experience range, so the years filter is exact.",
  instahyre:
    "Reads Instahyre's own public job feed — no login, no page scraping. Location is matched per posting.",
  wellfound:
    "Reads Wellfound's public startup job pages. Listings only; applying still needs a Wellfound account.",
};

function logLine(message, kind = "info") {
  if (els.log.querySelector(".log-empty")) els.log.innerHTML = "";
  const line = document.createElement("div");
  line.className = `log-line kind-${kind}`;
  const time = new Date().toLocaleTimeString();
  line.innerHTML = `<span class="log-time">${time}</span>${escapeHtml(message)}`;
  els.log.appendChild(line);
  els.log.scrollTop = els.log.scrollHeight;
}

function setRunning(running) {
  state.running = running;
  els.startBtn.disabled = running;
  els.stopBtn.disabled = !running;
  els.liveBadge.classList.toggle("running", running);
  els.liveBadge.innerHTML = running ? '<span class="dot"></span>Live' : '<span class="dot"></span>Idle';
}

async function switchMode(mode) {
  state.mode = mode;
  els.tabs.forEach((t) => t.classList.toggle("active", t.dataset.mode === mode));
  els.modeNote.textContent = MODE_NOTES[mode];
  els.authControls.classList.toggle("hidden", mode !== "auth");
  const result = await window.scrapeApi.setMode(mode);
  if (mode === "auth") updateLoginStatus(result.loggedIn);
}

function updateLoginStatus(loggedIn) {
  els.loginStatus.classList.remove("ok", "no", "unknown");
  if (loggedIn === true) {
    els.loginStatus.classList.add("ok");
    els.loginStatus.innerHTML = '<span class="dot"></span>Signed in';
  } else if (loggedIn === false) {
    els.loginStatus.classList.add("no");
    els.loginStatus.innerHTML = '<span class="dot"></span>Not signed in';
  } else {
    els.loginStatus.classList.add("unknown");
    els.loginStatus.innerHTML = '<span class="dot"></span>Login status unknown';
  }
}

function formatUrl(url) {
  if (!url || url.startsWith("file://")) return "Not started yet";
  return url;
}

els.tabs.forEach((tab) => {
  tab.addEventListener("click", () => switchMode(tab.dataset.mode));
});

els.loginBtn.addEventListener("click", async () => {
  const result = await window.scrapeApi.openLogin();
  if (result && result.alreadyLoggedIn) {
    logLine("Already signed in — your saved LinkedIn session was restored.");
    updateLoginStatus(true);
    return;
  }
  logLine("Opening LinkedIn login in the live view — sign in manually over there. It is remembered after that.");
  setTimeout(async () => {
    const { loggedIn } = await window.scrapeApi.checkLogin();
    updateLoginStatus(loggedIn);
  }, 4000);
});

if (els.signOutBtn) {
  els.signOutBtn.addEventListener("click", async () => {
    const { ok } = await window.scrapeApi.signOut();
    updateLoginStatus(false);
    logLine(ok ? "Signed out of LinkedIn. The saved session was cleared." : "Could not clear the session.", ok ? "detail" : "error");
  });
}

els.form.addEventListener("submit", (evt) => {
  evt.preventDefault();
  const keywords = els.keywords.value.trim();
  if (!keywords) return;
  const location = els.location.value.trim();
  const experienceLevel = els.experienceLevel.value;
  const experienceYears = els.experienceYears.value ? Number(els.experienceYears.value) : null;
  const postedWithinHours = els.postedWithinHours.value ? Number(els.postedWithinHours.value) : null;
  const maxJobs = Math.max(1, Math.min(100, Number(els.maxJobs.value) || 15));

  state.lastKeywords = keywords;
  // The sheet holds everything tracked so far — leave it alone and watch the
  // scrape instead; new jobs are merged in when the run finishes.
  els.exportBtn.disabled = true;
  els.log.innerHTML = "";
  setRunning(true);
  switchWorkspace("live");
  const filterBits = [];
  if (experienceLevel) filterBits.push(experienceLevel);
  if (experienceYears) filterBits.push(`${experienceYears}+ yrs`);
  if (postedWithinHours) filterBits.push(`posted within ${postedWithinHours}h`);
  const filterNote = filterBits.length ? ` [${filterBits.join(", ")}]` : "";
  logLine(`Starting ${state.mode} scrape: "${keywords}"${location ? " in " + location : ""}${filterNote} (max ${maxJobs} jobs)`);

  window.scrapeApi.startScrape({ mode: state.mode, keywords, location, experienceLevel, experienceYears, postedWithinHours, maxJobs });
});

els.stopBtn.addEventListener("click", () => {
  logLine("Stopping ...");
  window.scrapeApi.stopScrape();
});

els.exportBtn.addEventListener("click", async () => {
  if (!state.lastRecords.length) return;

  els.exportBtn.disabled = true;
  els.exportBtn.classList.add("exporting");
  if (els.exportBtnText) els.exportBtnText.textContent = "Exporting...";
  showExportFeedback(`⏳ Saving ${state.lastRecords.length} jobs to an Excel file...`, "info", 0);

  try {
    const result = await window.scrapeApi.exportExcel(state.lastRecords, state.lastKeywords);
    if (result.ok) {
      els.exportBtn.classList.remove("exporting");
      els.exportBtn.classList.add("success");
      if (els.exportBtnText) els.exportBtnText.textContent = "Saved ✓";
      showExportFeedback(`✓ Saved ${state.lastRecords.length} jobs to ${result.path}`, "success", 7000);
      logLine(`Saved Excel file: ${result.path}`, "done");
    } else if (result.canceled) {
      els.exportBtn.classList.remove("exporting");
      showExportFeedback("Excel save canceled.", "info", 3000);
    }
  } catch (err) {
    els.exportBtn.classList.remove("exporting");
    showExportFeedback(`❌ Export failed: ${err.message}`, "error", 8000);
    logLine(`Export failed: ${err.message}`, "error");
  } finally {
    setTimeout(() => {
      els.exportBtn.classList.remove("exporting", "success");
      if (els.exportBtnText) els.exportBtnText.textContent = "Export to Excel";
      els.exportBtn.disabled = state.lastRecords.length === 0;
    }, 4000);
  }
});


function visibleRows() {
  if (state.trackerFilter === "applied") return state.trackerRows.filter((r) => r.status === "Applied");
  if (state.trackerFilter === "new") return state.trackerRows.filter((r) => r.status !== "Applied");
  return state.trackerRows;
}

const SOURCE_LABELS = {
  public: "LinkedIn",
  auth: "LinkedIn",
  indeed: "Indeed",
  greenhouse: "Greenhouse",
  naukri: "Naukri",
  instahyre: "Instahyre",
  wellfound: "Wellfound",
  ycombinator: "Y Combinator",
};

const SOURCE_DOTS = {
  public: "linkedin",
  auth: "linkedin-auth",
  indeed: "indeed",
  greenhouse: "greenhouse",
  naukri: "naukri",
  instahyre: "instahyre",
  wellfound: "wellfound",
  ycombinator: "ycombinator",
};

function renderTracker() {
  const rows = visibleRows();
  const applied = state.trackerRows.filter((r) => r.status === "Applied").length;
  const total = state.trackerRows.length;

  if (els.trackerStats) els.trackerStats.textContent = `${applied} applied of ${total}`;
  if (els.statTracked) els.statTracked.textContent = String(total);
  if (els.statToApply) els.statToApply.textContent = String(total - applied);
  if (els.statApplied) els.statApplied.textContent = String(applied);

  els.resultsBody.innerHTML = "";
  if (rows.length === 0) {
    const title = total === 0 ? "Nothing tracked yet" : "Nothing in this view";
    const hint =
      total === 0
        ? "Pick a source, set a role, and start a scrape. Everything it finds lands here."
        : state.trackerFilter === "applied"
          ? "Jobs move here once you hit Apply."
          : "Every tracked job has been applied to.";
    els.resultsBody.innerHTML =
      `<tr class="empty-row"><td colspan="7"><span class="empty-title">${title}</span>` +
      `<span class="empty-hint">${hint}</span></td></tr>`;
    return;
  }

  for (const row of rows) {
    const tr = document.createElement("tr");
    tr.dataset.source = row.source || "";
    if (row.status === "Applied") tr.classList.add("applied-row");
    const source = SOURCE_LABELS[row.source] || row.source || "—";
    const dot = SOURCE_DOTS[row.source] || "";
    const applied = row.status === "Applied";
    tr.innerHTML =
      `<td><span class="source-cell"><span class="source-dot" data-source="${dot}"></span>${escapeHtml(source)}</span></td>` +
      `<td class="row-role">${escapeHtml(row.title || "—")}</td>` +
      `<td class="row-company">${escapeHtml(row.company_name || "—")}</td>` +
      `<td class="row-where">${escapeHtml(row.location || "—")}</td>` +
      `<td>${escapeHtml(row.required_experience || "Not stated")}</td>` +
      `<td><span class="status-tag ${applied ? "applied" : ""}">${applied ? "Applied" : "To apply"}</span></td>` +
      `<td><button class="apply-btn" data-key="${escapeHtml(row.key)}"${row.source_url ? "" : " disabled"}>` +
      `${applied ? "Open again" : "Apply"}</button></td>`;
    els.resultsBody.appendChild(tr);
  }
}

function applyTrackerPayload(payload) {
  if (!payload) return;
  state.trackerRows = payload.rows || [];
  renderTracker();
}

async function refreshTracker() {
  try {
    applyTrackerPayload(await window.scrapeApi.listTracker());
  } catch (err) {
    logLine(`Could not load the tracker: ${err.message}`, "error");
  }
}

// Apply opens the posting in the user's own browser and marks the row in one click.
els.resultsBody.addEventListener("click", async (evt) => {
  const button = evt.target.closest(".apply-btn");
  if (!button) return;
  const key = button.dataset.key;
  button.disabled = true;
  try {
    const result = await window.scrapeApi.applyToJob(key);
    if (result.ok) {
      applyTrackerPayload(result);
      logLine("Opened the posting in your browser and marked it Applied.", "detail");
    } else {
      logLine(result.error || "Could not open that job.", "error");
      button.disabled = false;
    }
  } catch (err) {
    logLine(`Apply failed: ${err.message}`, "error");
    button.disabled = false;
  }
});

async function switchWorkspace(next) {
  state.workspace = next;
  document.body.classList.toggle("tracker-open", next === "tracker");
  els.trackerPane.classList.toggle("hidden", next !== "tracker");
  els.workspaceButtons.forEach((b) => b.classList.toggle("active", b.dataset.workspace === next));
  try {
    await window.scrapeApi.setWorkspace(next);
  } catch (err) {
    logLine(`Could not switch view: ${err.message}`, "error");
  }
}

els.workspaceButtons.forEach((button) => {
  button.addEventListener("click", () => switchWorkspace(button.dataset.workspace));
});

if (els.clearLogBtn) {
  els.clearLogBtn.addEventListener("click", () => {
    els.log.innerHTML = '<div class="log-empty">Cleared. New progress will appear here.</div>';
  });
}

els.trackerFilters.forEach((button) => {
  button.addEventListener("click", () => {
    state.trackerFilter = button.dataset.filter;
    els.trackerFilters.forEach((b) => b.classList.toggle("active", b === button));
    renderTracker();
  });
});


function escapeHtml(str) {
  return String(str).replace(/[&<>"']/g, (c) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  }[c]));
}

window.scrapeApi.onProgress((event) => {
  switch (event.type) {
    case "status":
      setRunning(event.status === "running");
      break;
    case "log":
      logLine(event.message, "info");
      break;
    case "scroll":
      logLine(`Scrolling... found ${event.found}/${event.target} job cards`, "scroll");
      break;
    case "detail":
      logLine(`[${event.index}/${event.total}] ${event.title || "(untitled)"} @ ${event.company_name || "?"}`, "detail");
      break;
    case "done":
      state.lastRecords = event.records;
      state.lastKeywords = event.keywords;
      if (event.tracker) applyTrackerPayload(event.tracker);
      else refreshTracker();
      switchWorkspace("tracker");
      els.exportBtn.disabled = event.records.length === 0;
      logLine(`Done — ${event.records.length} postings scored.`, "detail");
      break;
    case "error":
      logLine(event.message, "error");
      break;
    default:
      break;
  }
});

let loginCheckTimer = null;
window.scrapeApi.onViewUrl((url) => {
  els.viewUrl.textContent = formatUrl(url);
  els.viewUrl.title = url || "";
  // Signing in happens inside the live view, so re-check as it navigates
  // instead of leaving the badge stuck on whatever it said at mode switch.
  if (state.mode !== "auth") return;
  clearTimeout(loginCheckTimer);
  loginCheckTimer = setTimeout(async () => {
    try {
      const result = await window.scrapeApi.checkLogin();
      updateLoginStatus(result.loggedIn);
    } catch (_) {}
  }, 500);
});

switchMode("public");
refreshTracker();
