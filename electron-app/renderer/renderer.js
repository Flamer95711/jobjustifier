const state = {
  mode: "linkedin",
  signedIn: false,
  signedInByMode: {},
  recommendedByMode: {},
  running: false,
  lastRecords: [],
  lastKeywords: "",
  trackerRows: [],
  trackerFilter: "all",
  workspace: "live",
};

const PLATFORM_LABELS = {
  linkedin: "LinkedIn",
  indeed: "Indeed",
  greenhouse: "Greenhouse",
  naukri: "Naukri",
  instahyre: "Instahyre",
  wellfound: "Wellfound",
};

const els = {
  tabs: document.querySelectorAll(".tab"),
  modeNote: document.getElementById("modeNote"),
  authControls: document.getElementById("authControls"),
  authPlatformName: document.getElementById("authPlatformName"),
  useSignedIn: document.getElementById("useSignedIn"),
  authActionPanel: document.getElementById("authActionPanel"),
  recommendedOnly: document.getElementById("recommendedOnly"),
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
  statReferral: document.getElementById("statReferral"),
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
  linkedin:
    "Reads LinkedIn job pages. Sign in inside the form below to get personalized & recommended jobs.",
  indeed:
    "Reads Indeed search results and job pages in the live view. Sign in below for personalized job feeds.",
  greenhouse:
    "Reads 44 company job boards straight from the Greenhouse API. No login, nothing to block.",
  naukri:
    "Reads Naukri search pages or your Recommended Jobs in the live view when signed in.",
  instahyre:
    "Reads Instahyre's job feed. Sign in below to pull opportunities matched to your profile.",
  wellfound:
    "Reads Wellfound startup jobs. Sign in below for personalized recommendations.",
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

function syncFormAuthUi(supportsLogin) {
  const label = PLATFORM_LABELS[state.mode] || state.mode;
  if (els.authPlatformName) els.authPlatformName.textContent = label;
  if (els.loginBtn) els.loginBtn.textContent = `Open ${label} login`;
  if (els.authControls) els.authControls.classList.toggle("hidden", !supportsLogin);
  if (els.useSignedIn) els.useSignedIn.checked = Boolean(supportsLogin && state.signedIn);
  if (els.authActionPanel) els.authActionPanel.classList.toggle("hidden", !(supportsLogin && state.signedIn));

  const rec = Boolean(supportsLogin && state.signedIn && state.recommendedByMode[state.mode]);
  if (els.recommendedOnly) els.recommendedOnly.checked = rec;
  if (els.keywords) {
    els.keywords.required = !rec;
    els.keywords.placeholder = rec ? "Optional filter (leave blank for all recommended)" : "Software Engineer";
  }
}

async function switchMode(mode) {
  state.mode = mode;
  els.tabs.forEach((t) => t.classList.toggle("active", t.dataset.mode === mode));
  els.modeNote.textContent = MODE_NOTES[mode] || "";

  const explicit = state.signedInByMode[mode];
  const payload = typeof explicit === "boolean" ? { mode, signedIn: explicit } : { mode };
  const result = await window.scrapeApi.setMode(payload);

  const supportsLogin = Boolean(result && result.supportsLogin);
  state.signedIn = Boolean(result && result.signedIn);
  if (supportsLogin && typeof state.signedInByMode[mode] !== "boolean") {
    state.signedInByMode[mode] = state.signedIn;
  }
  syncFormAuthUi(supportsLogin);
  if (supportsLogin) updateLoginStatus(result.loggedIn);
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

if (els.useSignedIn) {
  els.useSignedIn.addEventListener("change", async () => {
    state.signedIn = els.useSignedIn.checked;
    state.signedInByMode[state.mode] = state.signedIn;
    const result = await window.scrapeApi.setMode({ mode: state.mode, signedIn: state.signedIn });
    syncFormAuthUi(Boolean(result && result.supportsLogin));
    if (result && result.supportsLogin) updateLoginStatus(result.loggedIn);
  });
}

if (els.recommendedOnly) {
  els.recommendedOnly.addEventListener("change", () => {
    state.recommendedByMode[state.mode] = els.recommendedOnly.checked;
    syncFormAuthUi(state.mode !== "greenhouse");
  });
}

els.loginBtn.addEventListener("click", async () => {
  const label = PLATFORM_LABELS[state.mode] || state.mode;
  state.signedIn = true;
  state.signedInByMode[state.mode] = true;
  syncFormAuthUi(true);
  await switchWorkspace("live");

  const result = await window.scrapeApi.openLogin({
    mode: state.mode,
    location: els.location.value.trim(),
  });
  if (result && result.alreadyLoggedIn) {
    logLine(`Already signed into ${label} — your saved session was restored.`);
    updateLoginStatus(true);
    return;
  }
  logLine(`Opening ${label} login in the live view — sign in manually over there. Your session is remembered after that.`);
  setTimeout(async () => {
    const { loggedIn } = await window.scrapeApi.checkLogin(state.mode);
    updateLoginStatus(loggedIn);
  }, 4000);
});

if (els.signOutBtn) {
  els.signOutBtn.addEventListener("click", async () => {
    const label = PLATFORM_LABELS[state.mode] || state.mode;
    const { ok } = await window.scrapeApi.signOut(state.mode);
    updateLoginStatus(false);
    logLine(ok ? `Signed out of ${label}. The saved session was cleared.` : "Could not clear the session.", ok ? "detail" : "error");
  });
}

els.form.addEventListener("submit", (evt) => {
  evt.preventDefault();
  const keywords = els.keywords.value.trim();
  const recommendedOnly = Boolean(state.signedIn && els.recommendedOnly && els.recommendedOnly.checked);
  if (!keywords && !recommendedOnly) return;
  const location = els.location.value.trim();
  const experienceLevel = els.experienceLevel.value;
  const experienceYears = els.experienceYears.value ? Number(els.experienceYears.value) : null;
  const postedWithinHours = els.postedWithinHours.value ? Number(els.postedWithinHours.value) : null;
  const maxJobs = Math.max(1, Math.min(100, Number(els.maxJobs.value) || 15));

  state.lastKeywords = keywords || "recommended";
  // The sheet holds everything tracked so far — leave it alone and watch the
  // scrape instead; new jobs are merged in when the run finishes.
  els.exportBtn.disabled = true;
  els.log.innerHTML = "";
  setRunning(true);
  switchWorkspace("live");
  const filterBits = [];
  if (state.signedIn) filterBits.push("signed in");
  if (recommendedOnly) filterBits.push("recommended feed");
  if (experienceLevel) filterBits.push(experienceLevel);
  if (experienceYears) filterBits.push(`${experienceYears}+ yrs`);
  if (postedWithinHours) filterBits.push(`posted within ${postedWithinHours}h`);
  const filterNote = filterBits.length ? ` [${filterBits.join(", ")}]` : "";
  const queryLabel = keywords ? `"${keywords}"` : "recommended jobs";
  logLine(`Starting ${state.mode} scrape: ${queryLabel}${location ? " in " + location : ""}${filterNote} (max ${maxJobs} jobs)`);

  window.scrapeApi.startScrape({
    mode: state.mode,
    signedIn: state.signedIn,
    recommendedOnly,
    keywords,
    location,
    experienceLevel,
    experienceYears,
    postedWithinHours,
    maxJobs,
  });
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


const JOB_STATUSES = {
  YET_TO_APPLY: "Yet to be applied",
  GOT_REFERRAL: "Got referral",
  APPLIED_WITHOUT_REFERRAL: "Applied without referral",
};

const STATUS_OPTIONS = [
  JOB_STATUSES.YET_TO_APPLY,
  JOB_STATUSES.GOT_REFERRAL,
  JOB_STATUSES.APPLIED_WITHOUT_REFERRAL,
];

function normalizeStatus(status) {
  if (status === JOB_STATUSES.GOT_REFERRAL) return JOB_STATUSES.GOT_REFERRAL;
  if (status === JOB_STATUSES.APPLIED_WITHOUT_REFERRAL || status === "Applied") {
    return JOB_STATUSES.APPLIED_WITHOUT_REFERRAL;
  }
  return JOB_STATUSES.YET_TO_APPLY;
}

function statusClass(status) {
  if (status === JOB_STATUSES.GOT_REFERRAL) return "status-referral";
  if (status === JOB_STATUSES.APPLIED_WITHOUT_REFERRAL) return "status-direct";
  return "status-yet";
}

function visibleRows() {
  if (state.trackerFilter === "yet_to_apply") {
    return state.trackerRows.filter((r) => normalizeStatus(r.status) === JOB_STATUSES.YET_TO_APPLY);
  }
  if (state.trackerFilter === "got_referral") {
    return state.trackerRows.filter((r) => normalizeStatus(r.status) === JOB_STATUSES.GOT_REFERRAL);
  }
  if (state.trackerFilter === "applied_without_referral") {
    return state.trackerRows.filter((r) => normalizeStatus(r.status) === JOB_STATUSES.APPLIED_WITHOUT_REFERRAL);
  }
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
  const yetToApply = state.trackerRows.filter((r) => normalizeStatus(r.status) === JOB_STATUSES.YET_TO_APPLY).length;
  const gotReferral = state.trackerRows.filter((r) => normalizeStatus(r.status) === JOB_STATUSES.GOT_REFERRAL).length;
  const appliedWithoutReferral = state.trackerRows.filter(
    (r) => normalizeStatus(r.status) === JOB_STATUSES.APPLIED_WITHOUT_REFERRAL
  ).length;
  const applied = gotReferral + appliedWithoutReferral;
  const total = state.trackerRows.length;

  if (els.trackerStats) {
    els.trackerStats.textContent = `${applied} applied (${gotReferral} referral, ${appliedWithoutReferral} direct) of ${total}`;
  }
  if (els.statTracked) els.statTracked.textContent = String(total);
  if (els.statToApply) els.statToApply.textContent = String(yetToApply);
  if (els.statReferral) els.statReferral.textContent = String(gotReferral);
  if (els.statApplied) els.statApplied.textContent = String(applied);

  els.resultsBody.innerHTML = "";
  if (rows.length === 0) {
    const title = total === 0 ? "Nothing tracked yet" : "Nothing in this view";
    const hints = {
      yet_to_apply: "No jobs left to apply to.",
      got_referral: "Mark a job as 'Got referral' once you secure one.",
      applied_without_referral: "Jobs move here when you click Apply without a referral.",
    };
    const hint =
      total === 0
        ? "Pick a source, set a role, and start a scrape. Everything it finds lands here."
        : hints[state.trackerFilter] || "No jobs match this filter.";
    els.resultsBody.innerHTML =
      `<tr class="empty-row"><td colspan="7"><span class="empty-title">${title}</span>` +
      `<span class="empty-hint">${hint}</span></td></tr>`;
    return;
  }

  for (const row of rows) {
    const tr = document.createElement("tr");
    const status = normalizeStatus(row.status);
    const applied = status !== JOB_STATUSES.YET_TO_APPLY;
    tr.dataset.source = row.source || "";
    if (applied) tr.classList.add("applied-row");
    if (status === JOB_STATUSES.GOT_REFERRAL) tr.classList.add("referral-row");
    const source = SOURCE_LABELS[row.source] || row.source || "—";
    const dot = SOURCE_DOTS[row.source] || "";
    const optionsHtml = STATUS_OPTIONS.map(
      (opt) => `<option value="${escapeHtml(opt)}"${opt === status ? " selected" : ""}>${escapeHtml(opt)}</option>`
    ).join("");
    const disabledAttr = row.source_url ? "" : " disabled";
    tr.innerHTML =
      `<td><span class="source-cell"><span class="source-dot" data-source="${dot}"></span>${escapeHtml(source)}</span></td>` +
      `<td class="row-role">${escapeHtml(row.title || "—")}</td>` +
      `<td class="row-company">${escapeHtml(row.company_name || "—")}</td>` +
      `<td class="row-where">${escapeHtml(row.location || "—")}</td>` +
      `<td>${escapeHtml(row.required_experience || "Not stated")}</td>` +
      `<td><select class="status-select ${statusClass(status)}" data-key="${escapeHtml(row.key)}" aria-label="Job status">${optionsHtml}</select></td>` +
      `<td><div class="row-actions">` +
      `<button class="open-job-btn" data-key="${escapeHtml(row.key)}" title="Open job posting without changing status (to ask for a referral)"${disabledAttr}>View job</button>` +
      `<button class="apply-btn" data-key="${escapeHtml(row.key)}" title="${applied ? "Open posting again" : "Open posting and mark applied"}"${disabledAttr}>` +
      `${applied ? "Open again" : "Apply"}</button></div></td>`;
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

// View job opens the posting without changing status (for referral outreach);
// Apply opens the posting and marks the row as applied.
els.resultsBody.addEventListener("click", async (evt) => {
  const openBtn = evt.target.closest(".open-job-btn");
  if (openBtn) {
    const key = openBtn.dataset.key;
    openBtn.disabled = true;
    try {
      const result = await window.scrapeApi.openJob(key);
      if (result.ok) {
        logLine("Opened the job posting in your browser (status unchanged — ready to ask for a referral).", "detail");
      } else {
        logLine(result.error || "Could not open that job.", "error");
      }
    } catch (err) {
      logLine(`Open failed: ${err.message}`, "error");
    } finally {
      openBtn.disabled = false;
    }
    return;
  }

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

els.resultsBody.addEventListener("change", async (evt) => {
  const select = evt.target.closest(".status-select");
  if (!select) return;
  const key = select.dataset.key;
  const nextStatus = select.value;
  select.disabled = true;
  try {
    const result = await window.scrapeApi.setJobStatus(key, nextStatus);
    if (result.ok) {
      applyTrackerPayload(result);
      logLine(`Updated status to "${nextStatus}".`, "detail");
    } else {
      logLine(result.error || "Could not update status.", "error");
      select.disabled = false;
    }
  } catch (err) {
    logLine(`Status update failed: ${err.message}`, "error");
    select.disabled = false;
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
  if (!state.signedIn || state.mode === "greenhouse") return;
  clearTimeout(loginCheckTimer);
  loginCheckTimer = setTimeout(async () => {
    try {
      const result = await window.scrapeApi.checkLogin(state.mode);
      updateLoginStatus(result.loggedIn);
    } catch (_) {}
  }, 500);
});

switchMode("linkedin");
refreshTracker();
