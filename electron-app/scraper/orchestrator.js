// Drives the live BrowserView: navigates it to real LinkedIn pages, scrolls it,
// and reads the DOM to collect job cards + details. The same view the user is
// watching is the one being scraped, so scraping *is* the live view.
//
// Selectors mirror the ones already used by ../../src/scraper/public_scraper.py
// (logged-out "guest" markup) and ../../src/scraper/auth_scraper.py (logged-in
// markup) — LinkedIn's DOM changes over time, so if extraction starts coming
// back empty, these are the first place to check.

// LinkedIn's job search "experience level" filter codes (f_E).
const EXPERIENCE_LEVEL_CODES = {
  internship: "1",
  entry: "2",
  associate: "3",
  "mid-senior": "4",
  director: "5",
  executive: "6",
};

function getExperienceCode(experienceLevel, experienceYears) {
  if (experienceLevel && EXPERIENCE_LEVEL_CODES[experienceLevel]) {
    return EXPERIENCE_LEVEL_CODES[experienceLevel];
  }
  if (experienceYears !== null && experienceYears !== undefined && experienceYears !== "") {
    const yrs = Number(experienceYears);
    if (Number.isFinite(yrs) && yrs > 0) {
      if (yrs <= 2) return "2";
      if (yrs <= 4) return "3";
      if (yrs <= 7) return "4";
      if (yrs <= 10) return "5";
      return "6";
    }
  }
  return null;
}

function buildSearchUrl(keywords, location, { experienceLevel, experienceYears, postedWithinHours, start = 0 } = {}) {
  const params = new URLSearchParams();
  // Keep the query to the role itself. Years of experience go through the f_E
  // filter below and the post-scrape experience check — putting "2+ years" in
  // the keywords makes LinkedIn match on those words and return unrelated jobs.
  const query = (keywords || "").trim();

  if (query) params.set("keywords", query);
  if (location && location.trim()) params.set("location", location.trim());

  const expCode = getExperienceCode(experienceLevel, experienceYears);
  if (expCode) params.set("f_E", expCode);

  const hours = Number(postedWithinHours);
  if (Number.isFinite(hours) && hours > 0) {
    params.set("f_TPR", `r${Math.round(hours * 3600)}`);
  }
  if (start > 0) params.set("start", String(start));

  return `https://www.linkedin.com/jobs/search/?${params.toString()}`;
}

const INDEED_COUNTRY_DOMAINS = {
  india: "https://in.indeed.com",
  "united kingdom": "https://uk.indeed.com",
  uk: "https://uk.indeed.com",
  england: "https://uk.indeed.com",
  canada: "https://ca.indeed.com",
  australia: "https://au.indeed.com",
  germany: "https://de.indeed.com",
  france: "https://fr.indeed.com",
  singapore: "https://sg.indeed.com",
  "united arab emirates": "https://ae.indeed.com",
  uae: "https://ae.indeed.com",
  dubai: "https://ae.indeed.com",
  netherlands: "https://nl.indeed.com",
  brazil: "https://br.indeed.com",
  spain: "https://es.indeed.com",
  italy: "https://it.indeed.com",
  ireland: "https://ie.indeed.com",
  "new zealand": "https://nz.indeed.com",
  switzerland: "https://ch.indeed.com",
  "united states": "https://www.indeed.com",
  usa: "https://www.indeed.com",
  us: "https://www.indeed.com",
};

const INDEED_INDIAN_CITIES = [
  "bangalore", "bengaluru", "delhi", "new delhi", "mumbai", "hyderabad",
  "chennai", "pune", "gurgaon", "gurugram", "noida", "kolkata",
  "ahmedabad", "jaipur", "kochi", "chandigarh", "indore", "lucknow"
];

function resolveIndeedDomainAndLocation(locationStr) {
  if (!locationStr || !locationStr.trim()) {
    return { baseUrl: "https://www.indeed.com", cleanLocation: "", isRemote: false };
  }

  const raw = locationStr.trim();
  const rawLower = raw.toLowerCase();
  const isRemote = rawLower.includes("remote");

  let baseUrl = "https://www.indeed.com";
  let cleanLocation = raw;

  if (INDEED_INDIAN_CITIES.some((c) => rawLower.includes(c))) {
    baseUrl = "https://in.indeed.com";
  }

  for (const [cName, domain] of Object.entries(INDEED_COUNTRY_DOMAINS)) {
    if (rawLower === cName) {
      baseUrl = domain;
      cleanLocation = "";
      break;
    } else if (rawLower.endsWith(", " + cName) || rawLower.endsWith(" " + cName)) {
      baseUrl = domain;
      const idx = rawLower.lastIndexOf(cName);
      cleanLocation = raw.slice(0, idx).replace(/,\s*$/, "").trim();
      break;
    } else if (rawLower.includes(", " + cName + ",") || rawLower.includes(" in " + cName)) {
      baseUrl = domain;
      cleanLocation = raw.replace(new RegExp(",?\\s*" + cName, "i"), "").trim();
      break;
    }
  }

  if (isRemote) {
    cleanLocation = "Remote";
  }

  return { baseUrl, cleanLocation, isRemote };
}

function buildIndeedRecommendedUrl(location) {
  const { baseUrl } = resolveIndeedDomainAndLocation(location);
  return `${baseUrl}/`;
}

function buildIndeedSearchUrl(keywords, location, start = 0) {
  const { baseUrl, cleanLocation, isRemote } = resolveIndeedDomainAndLocation(location);
  const params = new URLSearchParams();
  const query = (keywords || "").trim();
  if (query) params.set("q", query);
  if (start > 0) params.set("start", String(start));

  if (cleanLocation) {
    params.set("l", cleanLocation);
  }

  if (isRemote) {
    params.set("sc", "0kf:attr(DSQF7);");
    if (!cleanLocation) {
      params.set("l", "Remote");
    }
  }

  return `${baseUrl}/jobs?${params.toString()}`;
}

// ---------------------------------------------------------------------------
// Naukri
// ---------------------------------------------------------------------------
// Naukri has no public API — its JSON endpoint answers plain HTTP clients with
// {"message":"recaptcha required"} — but the search pages render fine in the
// live view, and each card already carries the experience range.

function naukriSlug(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function buildNaukriSearchUrl(keywords, location, { experienceYears, postedWithinHours, page = 1 } = {}) {
  const role = naukriSlug(keywords) || "jobs";
  const city = naukriSlug(location);
  let path = city ? `${role}-jobs-in-${city}` : `${role}-jobs`;
  if (page > 1) path += `-${page}`;

  const params = new URLSearchParams();
  const yrs = Number(experienceYears);
  if (Number.isFinite(yrs) && yrs >= 0) params.set("experience", String(yrs));
  const hours = Number(postedWithinHours);
  if (Number.isFinite(hours) && hours > 0) {
    // Naukri buckets freshness in days, minimum one.
    params.set("jobAge", String(Math.max(1, Math.round(hours / 24))));
  }
  const query = params.toString();
  return `https://www.naukri.com/${path}${query ? "?" + query : ""}`;
}

const NAUKRI_LIST_EXTRACT_JS = `
(() => {
  const NEWLINE = String.fromCharCode(10);
  const results = [];
  const seen = new Set();

  for (const card of document.querySelectorAll('.srp-jobtuple-wrapper, article.jobTuple, .jobTuple, [data-job-id]')) {
    const link = card.querySelector('a[href*="job-listings"], a.title');
    let jobId = card.getAttribute('data-job-id');
    if (!jobId && link && link.href) {
      const m = link.href.match(/-(\\d{6,})(?:$|\\?)/);
      if (m) jobId = m[1];
    }
    if (!jobId || seen.has(jobId)) continue;

    const lines = String(card.innerText || '')
      .split(NEWLINE)
      .map((line) => line.trim())
      .filter(Boolean);
    if (lines.length === 0) continue;

    const title = (link && link.textContent ? link.textContent.trim() : '') || lines[0];
    if (!title) continue;
    seen.add(jobId);

    // Card text runs: title, company, [rating, reviews], experience, location,
    // description, skills. Ratings are numeric, so find the labelled parts.
    const experience = lines.find((line) => / Yrs$/.test(line) || /Yrs$/.test(line)) || null;
    const salary = lines.find((line) => line.indexOf('Lacs PA') >= 0 || line.indexOf('₹') >= 0) || null;
    // Cards read: experience, [salary], location. Skip the salary line when the
    // posting lists one, or the pay range ends up in the location column.
    const expIndex = experience ? lines.indexOf(experience) : -1;
    let location = null;
    for (let k = expIndex + 1; expIndex >= 0 && k < lines.length && k <= expIndex + 3; k++) {
      if (!lines[k] || lines[k] === salary) continue;
      location = lines[k];
      break;
    }
    const descNode = card.querySelector('.job-desc, [class*="job-desc"]');
    const description =
      (descNode && descNode.textContent ? descNode.textContent.trim() : null) ||
      lines.find((line) => line.length > 60 && line !== title && line !== (lines[1] || '')) ||
      null;

    results.push({
      job_id: jobId,
      title,
      company_name: lines[1] || null,
      location,
      required_experience: experience ? experience.replace(' Yrs', ' years').replace('Yrs', ' years') : null,
      salary_range: salary,
      description,
      source_url: link ? link.href.split('?')[0] : 'https://www.naukri.com/job-listings-' + jobId,
      posted_date: lines.find((line) => line.indexOf(' ago') > 0) || null,
    });
  }
  return results;
})()
`;

const NAUKRI_SCROLL_JS = `
(() => {
  window.scrollBy(0, 1200);
  return true;
})()
`;

const NAUKRI_DETAIL_EXTRACT_JS = `
(() => {
  const descEl = document.querySelector(
    'section.job-desc, div.job-desc, [class*="job-desc"], [class*="JDC__dang-inner-html"], .dang-inner-html, main article'
  );
  return {
    description: descEl ? descEl.textContent.trim() : null,
    employment_type: null,
    required_experience: null,
    function: null,
    industry: null,
  };
})()
`;

function naukriClickPageScript(pageNumber) {
  return `
(() => {
  const targetText = String(${JSON.stringify(pageNumber)});
  const isDisabled = (el) =>
    !el ||
    el.disabled ||
    el.hasAttribute('disabled') ||
    el.getAttribute('aria-disabled') === 'true' ||
    /disabled/i.test(String(el.className || ''));

  const candidates = Array.from(document.querySelectorAll('a, button'));
  const nextEl = candidates.find((el) => {
    const t = (el.textContent || '').trim().toLowerCase();
    return t === 'next' || t === 'next >' || t === 'next»';
  });
  const pageEl = candidates.find((el) => {
    if ((el.textContent || '').trim() !== targetText) return false;
    const href = el.getAttribute('href') || '';
    if (href && (href.includes('-' + targetText) || href.includes('pageNo=' + targetText) || href.includes('page=' + targetText))) {
      return true;
    }
    const parentText = (el.parentElement && el.parentElement.textContent) || '';
    return /next|previous|1\\s*2/i.test(parentText);
  });

  const chosen = pageEl || nextEl;
  if (!chosen) return { clicked: false, disabled: false };
  if (isDisabled(chosen)) return { clicked: false, disabled: true };

  chosen.scrollIntoView({ behavior: 'auto', block: 'center' });
  chosen.click();
  return { clicked: true, disabled: false };
})()
`;
}

async function advanceNaukriPage(view, { pageNumber, nextUrl, prevIds, delayRange, shouldStop }) {
  let clickResult = { clicked: false, disabled: false };
  try {
    clickResult = (await view.webContents.executeJavaScript(naukriClickPageScript(pageNumber), true)) || clickResult;
  } catch (_) {}

  if (clickResult.disabled) {
    return { endOfResults: true };
  }

  if (clickResult.clicked) {
    await pause(randomDelay(...delayRange), shouldStop);
    const deadline = Date.now() + 4500;
    while (Date.now() < deadline && !shouldStop()) {
      const loading = typeof view.webContents.isLoading === "function" && view.webContents.isLoading();
      if (!loading) {
        try {
          const current = await view.webContents.executeJavaScript(NAUKRI_LIST_EXTRACT_JS, true);
          const changed = Array.isArray(current) && current.some((c) => !prevIds.has(c.job_id));
          if (changed) break;
        } catch (_) {}
      }
      await pause(350, shouldStop);
    }
    return { endOfResults: false };
  }

  await navigate(view, nextUrl);
  await pause(randomDelay(...delayRange), shouldStop);
  return { endOfResults: false };
}

const PUBLIC_SEARCH_URL = buildSearchUrl;
const AUTH_SEARCH_URL = buildSearchUrl; // same path; content differs by session

/**
 * Logged-out search endpoint — the one src/scraper/public_scraper.py uses.
 * It returns a bare list of job cards and is meant to be paged with `start`.
 * The full /jobs/search/ page is a logged-in app: without a session LinkedIn
 * bounces it to the sign-in homepage, which has no job cards at all.
 */
function buildGuestSearchUrl(keywords, location, { experienceLevel, experienceYears, postedWithinHours, start = 0 } = {}) {
  const params = new URLSearchParams();
  const query = (keywords || "").trim();
  if (query) params.set("keywords", query);
  if (location && location.trim()) params.set("location", location.trim());

  const expCode = getExperienceCode(experienceLevel, experienceYears);
  if (expCode) params.set("f_E", expCode);

  const hours = Number(postedWithinHours);
  if (Number.isFinite(hours) && hours > 0) {
    params.set("f_TPR", `r${Math.round(hours * 3600)}`);
  }
  params.set("start", String(start));

  return `https://www.linkedin.com/jobs-guest/jobs/api/seeMoreJobPostings/search?${params.toString()}`;
}

const GUEST_PAGE_SIZE = 25;
const LOGIN_URL = "https://www.linkedin.com/login";
const PUBLIC_JOB_VIEW_URL = (jobId) => `https://www.linkedin.com/jobs/view/${jobId}/`;
const AUTH_JOB_VIEW_URL = PUBLIC_JOB_VIEW_URL;
const INDEED_JOB_VIEW_URL = (jobId) => `https://www.indeed.com/viewjob?jk=${jobId}`;

const PUBLIC_LIST_EXTRACT_JS = `
(() => {
  const selectors = [
    'ul.jobs-search__results-list > li',
    'div.base-card',
    'li.base-card',
    '.job-search-card',
    'div.job-search-card',
    'li[data-row]'
  ];
  const rawCards = Array.from(document.querySelectorAll(selectors.join(', ')));
  const results = [];
  const seenIds = new Set();

  for (const card of rawCards) {
    let jobId = card.getAttribute('data-entity-urn') || card.getAttribute('data-job-id');
    if (jobId && jobId.includes(':')) jobId = jobId.split(':').pop();

    const link = card.querySelector('a.base-card__full-link, a.base-card__title-link, a[href*="/jobs/view/"], a');
    let sourceUrl = link ? (link.href || '').split('?')[0] : null;
    if (sourceUrl && !sourceUrl.startsWith('http')) {
      sourceUrl = 'https://www.linkedin.com' + sourceUrl;
    }
    if (!jobId && sourceUrl) {
      const match = sourceUrl.match(/\\/jobs\\/view\\/(\\d+)/);
      if (match) jobId = match[1];
      else {
        const last = sourceUrl.replace(/\\/$/, '').split('/').pop() || '';
        const digits = last.replace(/\\D/g, '');
        jobId = digits || null;
      }
    }
    if (!jobId || seenIds.has(jobId)) continue;
    seenIds.add(jobId);

    const titleEl = card.querySelector('h3.base-search-card__title, .base-search-card__title, h3, a.base-card__full-link');
    const companyEl = card.querySelector('h4.base-search-card__subtitle, .base-search-card__subtitle, h4, a[data-tracking-control-name*="company"], .job-search-card__subtitle');
    const locEl = card.querySelector('span.job-search-card__location, .job-search-card__location, .job-search-card__metadata');
    const dateEl = card.querySelector('time');

    results.push({
      job_id: jobId,
      title: titleEl ? titleEl.textContent.trim() : null,
      company_name: companyEl ? companyEl.textContent.trim() : null,
      location: locEl ? locEl.textContent.trim() : null,
      source_url: sourceUrl || ('https://www.linkedin.com/jobs/view/' + jobId + '/'),
      posted_date: dateEl ? dateEl.getAttribute('datetime') : null,
    });
  }
  return results;
})()
`;

const PUBLIC_SCROLL_JS = `
(() => {
  // Dismiss sign-in overlay / modal
  const dismissSelectors = [
    'button[aria-label="Dismiss"]',
    'button.modal__dismiss',
    'button.artdeco-modal__dismiss',
    '.contextual-sign-in-modal__modal-dismiss-btn',
    'button.sign-in-modal__outlet-btn'
  ];
  document.querySelectorAll(dismissSelectors.join(', ')).forEach(b => {
    try { b.click(); } catch (_) {}
  });

  // Unlock body overflow
  if (document.body) {
    document.body.style.overflow = 'auto';
    document.body.style.position = 'static';
  }
  if (document.documentElement) {
    document.documentElement.style.overflow = 'auto';
  }

  // Click 'See more jobs' button if present
  const buttons = Array.from(document.querySelectorAll('button'));
  for (const b of buttons) {
    const txt = (b.innerText || b.textContent || b.getAttribute('aria-label') || '').toLowerCase();
    if (txt.includes('see more') || txt.includes('show more') || b.classList.contains('infinite-scroller__show-more-button')) {
      try { b.click(); } catch (_) {}
    }
  }

  // Scroll to last card
  const cards = document.querySelectorAll('div.base-card, ul.jobs-search__results-list > li, li.base-card, .job-search-card');
  if (cards.length > 0) {
    cards[cards.length - 1].scrollIntoView({ behavior: 'smooth', block: 'end' });
  }

  window.scrollBy(0, 1000);
  return true;
})()
`;

const PUBLIC_DETAIL_EXTRACT_JS = `
(() => {
  const descEl = document.querySelector('div.show-more-less-html__markup, div.description__text, div.jobs-description__content, article');
  const details = {
    description: descEl ? descEl.textContent.trim() : null,
    employment_type: null,
    required_experience: null,
    function: null,
    industry: null,
  };
  const labelMap = {
    'seniority level': 'required_experience',
    'experience': 'required_experience',
    'employment type': 'employment_type',
    'job function': 'function',
    'industries': 'industry',
  };
  document.querySelectorAll('li.description__job-criteria-item, li.job-criteria__item, .job-details-jobs-unified-top-card__job-insight').forEach(item => {
    const h = item.querySelector('h3, .description__job-criteria-subheader, .job-criteria__subheader');
    const v = item.querySelector('span, .description__job-criteria-text, .job-criteria__text');
    if (h && v) {
      const field = labelMap[h.textContent.trim().toLowerCase()];
      if (field) details[field] = v.textContent.trim();
    } else {
      const text = item.textContent.trim();
      const seniorities = ['Internship', 'Entry level', 'Associate', 'Mid-Senior level', 'Director', 'Executive'];
      for (const s of seniorities) {
        if (text.toLowerCase().includes(s.toLowerCase())) {
          details.required_experience = s;
          break;
        }
      }
    }
  });
  return details;
})()
`;

const AUTH_LIST_EXTRACT_JS = `
(() => {
  const NEWLINE = String.fromCharCode(10);
  const digitsOf = (value) => Array.from(String(value)).filter((c) => c >= '0' && c <= '9').join('');

  const linesOf = (el) =>
    String((el && el.innerText) || '')
      .split(NEWLINE)
      .map((line) => line.trim())
      .filter(Boolean);

  const clean = (value) =>
    String(value || '')
      .replace('Selected, ', '')
      .replace(' (Verified job)', '')
      .replace('(Verified job)', '')
      .trim();

  const results = [];
  const seen = new Set();

  // --- The current job search UI -------------------------------------------
  // Class names are obfuscated and rotate, but each card carries
  // componentkey="job-card-component-ref-<jobId>". Card text reads:
  //   0: accessibility label ("Selected, Title (Verified job)")
  //   1: title   2: company   3: location   4+: metadata
  const PREFIX = 'job-card-component-ref-';
  const byId = new Map();
  for (const el of document.querySelectorAll('[componentkey]')) {
    const key = el.getAttribute('componentkey') || '';
    if (key.indexOf(PREFIX) !== 0) continue;
    const id = digitsOf(key.slice(PREFIX.length));
    if (!id) continue;
    const previous = byId.get(id);
    // The key appears on a wrapper and an inner node; keep the richer one.
    if (!previous || String(el.innerText || '').length > String(previous.innerText || '').length) {
      byId.set(id, el);
    }
  }

  for (const [jobId, card] of byId) {
    const lines = linesOf(card);
    if (lines.length === 0) continue;

    const first = clean(lines[0]);
    const second = clean(lines[1]);
    // Line 0 is the screen-reader label and repeats the title; prefer line 1.
    const title = second && first.indexOf(second) >= 0 ? second : (second || first);
    if (!title) continue;

    const posted = lines.find((line) => line.indexOf(' ago') > 0) || null;

    seen.add(jobId);
    results.push({
      job_id: jobId,
      title,
      company_name: lines[2] ? clean(lines[2]) : null,
      location: lines[3] ? clean(lines[3]) : null,
      source_url: 'https://www.linkedin.com/jobs/view/' + jobId + '/',
      posted_date: posted,
    });
  }

  if (results.length > 0) return results;

  // --- Fallback: the older markup, still served on some accounts ------------
  const idFromHref = (href) => {
    const raw = String(href || '');
    const view = raw.indexOf('/jobs/view/');
    if (view >= 0) {
      const id = digitsOf(raw.slice(view + 11).split('?')[0].split('/')[0]);
      if (id) return id;
    }
    const at = raw.indexOf('currentJobId=');
    if (at >= 0) {
      const id = digitsOf(raw.slice(at + 13).split('&')[0]);
      if (id) return id;
    }
    return null;
  };

  const cardOf = (el) =>
    el.closest('li[data-occludable-job-id], li.scaffold-layout__list-item, div.job-card-container, li, div[data-job-id]') || el;

  const pick = (card, selectors) => {
    for (const sel of selectors) {
      const found = card.querySelector(sel);
      const value = found && found.textContent ? found.textContent.trim() : null;
      if (value) return value;
    }
    return null;
  };

  const legacy = new Map();
  for (const anchor of document.querySelectorAll('a[href]')) {
    const id = idFromHref(anchor.getAttribute('href') || anchor.href || '');
    if (id && !legacy.has(id)) legacy.set(id, cardOf(anchor));
  }
  for (const el of document.querySelectorAll('[data-occludable-job-id], [data-job-id], [data-entity-urn]')) {
    const attr =
      el.getAttribute('data-occludable-job-id') ||
      el.getAttribute('data-job-id') ||
      el.getAttribute('data-entity-urn') || '';
    const id = digitsOf(String(attr).split(':').pop());
    if (id && !legacy.has(id)) legacy.set(id, cardOf(el));
  }

  for (const [jobId, card] of legacy) {
    if (!card || seen.has(jobId)) continue;
    const strong = card.querySelector('strong');
    const title = clean(
      (strong && strong.textContent) ||
      pick(card, ['.job-card-list__title--link', '.artdeco-entity-lockup__title', 'h3']) ||
      linesOf(card)[0]
    );
    if (!title) continue;
    results.push({
      job_id: jobId,
      title,
      company_name: pick(card, ['.artdeco-entity-lockup__subtitle', '.job-card-container__primary-description', '[class*="subtitle"]']),
      location: pick(card, ['.job-card-container__metadata-wrapper', '.artdeco-entity-lockup__caption', '[class*="metadata"]']),
      source_url: 'https://www.linkedin.com/jobs/view/' + jobId + '/',
      posted_date: null,
    });
  }

  return results;
})()
`;

const AUTH_SCROLL_JS = `
(() => {
  // Dismiss popups
  document.querySelectorAll('button[aria-label="Dismiss"], button.modal__dismiss, button.artdeco-modal__dismiss').forEach(b => {
    try { b.click(); } catch (_) {}
  });

  // Scroll to last card in left rail
  const anchors = document.querySelectorAll('a[href*="/jobs/view/"]');
  if (anchors.length > 0) {
    const last = anchors[anchors.length - 1];
    const card = last.closest('li, div.job-card-container') || last;
    card.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }

  // Scroll all candidate containers
  const selectors = [
    'div.jobs-search-results-list',
    'div.scaffold-layout__list',
    'div.scaffold-layout__list > div',
    'ul.jobs-search__results-list',
    'main [class*="scaffold-layout__list"]',
    'div.scaffold-layout__list-detail-inner',
    'ul.scaffold-layout__list-container',
    '.jobs-search__left-rail',
    '.jobs-search-two-pane__wrapper',
    'div.scaffold-layout__list > div'
  ];
  for (const sel of selectors) {
    const el = document.querySelector(sel);
    if (el) {
      el.scrollTop += 900;
      try { el.scrollBy({ top: 900, behavior: 'smooth' }); } catch (_) { el.scrollBy(0, 900); }
    }
  }
  window.scrollBy(0, 900);
  return true;
})()
`;

const AUTH_DETAIL_EXTRACT_JS = `
(() => {
  const descEl = document.querySelector('div.jobs-description__content, div.jobs-box__html-content, article, div#job-details');
  const insightEls = Array.from(document.querySelectorAll('li.job-details-jobs-unified-top-card__job-insight, span.ui-label, .job-details-jobs-unified-top-card__primary-description-container span'));
  const insightText = insightEls.map(el => el.textContent.trim()).filter(Boolean).join(' | ');

  let seniority = null;
  const seniorities = ['Internship', 'Entry level', 'Associate', 'Mid-Senior level', 'Director', 'Executive'];
  for (const s of seniorities) {
    if (insightText.toLowerCase().includes(s.toLowerCase())) {
      seniority = s;
      break;
    }
  }

  return {
    description: descEl ? descEl.textContent.trim() : null,
    employment_type: insightText || null,
    required_experience: seniority,
    function: null,
    industry: null,
  };
})()
`;

const INDEED_LIST_EXTRACT_JS = `
(() => {
  const selectors = [
    'div.job_seen_beacon',
    'div.cardOutline',
    'div[data-jk]',
    'li.css-5lfssm',
    'div.tapItem',
    'div.slider_container',
    'table.jobCard_mainContent',
    '.jobsearch-ResultsList > li'
  ];
  const rawCards = Array.from(document.querySelectorAll(selectors.join(', ')));
  const results = [];
  const seenIds = new Set();
  const currentOrigin = window.location.origin;

  for (const card of rawCards) {
    let jobId = card.getAttribute('data-jk');
    let link = card.querySelector('a.jcs-JobTitle, [data-jk], a[href*="jk="], a[href*="/rc/clk?jk="], h2 a, a');
    if (!jobId && link) {
      jobId = link.getAttribute('data-jk');
      if (!jobId && link.href) {
        const m = link.href.match(/[?&]jk=([a-f0-9]+)/);
        if (m) jobId = m[1];
      }
    }
    if (!jobId || seenIds.has(jobId)) continue;
    seenIds.add(jobId);

    const titleEl = card.querySelector('h2.jobTitle span, a.jcs-JobTitle, h2.jobTitle a, h2');
    const companyEl = card.querySelector('[data-testid="company-name"], span.companyName, span.css-63koeb, .company_location .companyName');
    const locEl = card.querySelector('[data-testid="text-location"], [data-testid="job-location"], div.companyLocation, .company_location, div.css-1p0sjhy, .location, span.css-1t92pv, span[data-testid="text-location"]');
    const dateEl = card.querySelector('span.date, [data-testid="myJobsStateDate"]');

    let sourceUrl = link && link.href ? link.href.split('&')[0] : (currentOrigin + '/viewjob?jk=' + jobId);
    if (!sourceUrl.startsWith('http')) {
      sourceUrl = currentOrigin + (sourceUrl.startsWith('/') ? '' : '/') + sourceUrl;
    }
    if (!sourceUrl.includes('jk=')) {
      sourceUrl = currentOrigin + '/viewjob?jk=' + jobId;
    }

    results.push({
      job_id: jobId,
      title: titleEl ? titleEl.textContent.trim() : null,
      company_name: companyEl ? companyEl.textContent.trim() : null,
      location: locEl ? locEl.textContent.trim() : null,
      source_url: sourceUrl,
      posted_date: dateEl ? dateEl.textContent.trim() : null,
    });
  }
  return results;
})()
`;

const INDEED_SCROLL_JS = `
(() => {
  const closeSelectors = [
    'button[aria-label="close"]',
    'button[aria-label="Close"]',
    '#mosaic-modal-close-button',
    'button.icl-CloseButton',
    'button.gnav-CloseButton',
    'button#onetrust-accept-btn-handler',
    'button.onetrust-close-btn-handler',
    '.cookie-banner button',
    'button.css-yi9ndv'
  ];
  document.querySelectorAll(closeSelectors.join(', ')).forEach(b => {
    try { b.click(); } catch (_) {}
  });

  const cards = document.querySelectorAll('div.job_seen_beacon, div.cardOutline, div[data-jk], li.css-5lfssm');
  if (cards.length > 0) {
    cards[cards.length - 1].scrollIntoView({ behavior: 'smooth', block: 'end' });
  }
  window.scrollBy(0, 900);
  return true;
})()
`;

const INDEED_DETAIL_EXTRACT_JS = `
(() => {
  const descEl = document.querySelector('#jobDescriptionText, div.jobsearch-jobDescriptionText, div.jobsearch-JobComponent-description, .jobsearch-JobComponent-embeddedBody');
  let empType = null;
  const metaTags = document.querySelectorAll('#jobDetailsSection div, .jobsearch-JobMetadataHeader-iconLabel, [data-testid="jobsearch-JobDescriptionText"]');
  for (const tag of metaTags) {
    const txt = tag.textContent.trim().toLowerCase();
    if (txt.includes('full-time') || txt.includes('part-time') || txt.includes('contract') || txt.includes('internship') || txt.includes('permanent')) {
      empType = tag.textContent.trim();
      break;
    }
  }

  const locEl = document.querySelector('[data-testid="job-location"], [data-testid="inlineHeader-companyLocation"], div.jobsearch-JobInfoHeader-subtitle div');
  const locText = locEl ? locEl.textContent.trim() : null;

  return {
    description: descEl ? descEl.textContent.trim() : null,
    employment_type: empType,
    location: locText,
    required_experience: null,
    function: null,
    industry: null,
  };
})()
`;

const EMPTY_JOB_RECORD_FIELDS = [
  "title", "location", "department", "salary_range", "company_profile",
  "description", "requirements", "benefits", "telecommuting", "has_company_logo",
  "has_questions", "employment_type", "required_experience", "required_education",
  "industry", "function", "job_id", "company_name", "source_url", "posted_date", "scraped_at",
];

function emptyRecord() {
  const rec = {};
  for (const f of EMPTY_JOB_RECORD_FIELDS) rec[f] = null;
  return rec;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Sleep in short slices so Stop takes effect during the between-request pause
 * instead of after it — those pauses are seconds long and dominate a scrape.
 */
async function pause(ms, shouldStop) {
  const slice = 200;
  for (let waited = 0; waited < ms; waited += slice) {
    if (shouldStop && shouldStop()) return;
    await sleep(Math.min(slice, ms - waited));
  }
}

function randomDelay(minMs, maxMs) {
  return minMs + Math.random() * (maxMs - minMs);
}

function waitForLoad(view, timeoutMs = 20000) {
  return new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      view.webContents.removeListener("did-finish-load", finish);
      view.webContents.removeListener("did-fail-load", finish);
      resolve();
    };
    const timer = setTimeout(finish, timeoutMs);
    view.webContents.once("did-finish-load", finish);
    view.webContents.once("did-fail-load", finish);
  });
}

async function navigate(view, url) {
  const loadDone = waitForLoad(view);
  await view.webContents.loadURL(url);
  await loadDone;
}

const PLATFORM_LOGIN_URLS = {
  linkedin: "https://www.linkedin.com/login",
  auth: "https://www.linkedin.com/login",
  public: "https://www.linkedin.com/login",
  indeed: "https://secure.indeed.com/auth",
  naukri: "https://www.naukri.com/nlogin/login",
  instahyre: "https://www.instahyre.com/login/",
  wellfound: "https://wellfound.com/login",
};

function getLoginUrl(mode, location) {
  if (mode === "indeed" && location) {
    const { baseUrl } = resolveIndeedDomainAndLocation(location);
    if (baseUrl && baseUrl !== "https://www.indeed.com") {
      return `${baseUrl}/account/login`;
    }
  }
  return PLATFORM_LOGIN_URLS[mode] || LOGIN_URL;
}

function openLogin(view, mode = "linkedin", location = "") {
  return navigate(view, getLoginUrl(mode, location));
}

function currentIsLoggedIn(view) {
  const url = view.webContents.getURL() || "";
  return url.includes("linkedin.com") && !url.includes("/login") && !url.includes("/checkpoint");
}

// Terms that mean the same thing in job titles, so "software engineer" still
// matches "Software Developer" but not "Account Executive".
const TITLE_SYNONYMS = [
  ["developer", "dev", "engineer", "programmer", "engineering", "sde"],
  ["ml", "machine learning", "ai", "deep learning"],
  ["frontend", "front-end", "front end", "ui", "web"],
  ["backend", "back-end", "back end", "server-side"],
  ["fullstack", "full-stack", "full stack"],
  ["devops", "sre", "site reliability", "platform", "infrastructure"],
  ["data science", "data scientist"],
  ["qa", "quality assurance", "sdet", "tester"],
  ["security", "appsec", "infosec", "cybersecurity"],
  ["mobile", "android", "ios"],
  ["analyst", "analytics"],
];

// Words too common to identify a role on their own.
const GENERIC_TITLE_TERMS = new Set([
  "developer", "dev", "engineer", "engineering", "programmer", "software",
  "role", "roles", "job", "jobs", "position", "positions", "remote", "it",
]);

const LOCATION_ALIASES = {
  india: [
    "india", "bengaluru", "bangalore", "hyderabad", "pune", "chennai", "mumbai",
    "new delhi", "delhi", "gurgaon", "gurugram", "noida", "kolkata", "ahmedabad",
    "kochi", "trivandrum", "thiruvananthapuram", "jaipur", "indore", "coimbatore",
  ],
  "united states": [
    "united states", "usa", "u.s.", "san francisco", "new york", "seattle", "austin",
    "boston", "chicago", "los angeles", "denver", "atlanta", "remote - us",
  ],
  "united kingdom": ["united kingdom", "uk", "london", "manchester", "edinburgh", "cambridge", "bristol"],
  canada: ["canada", "toronto", "vancouver", "montreal", "ottawa", "waterloo"],
  germany: ["germany", "berlin", "munich", "hamburg", "frankfurt"],
  remote: ["remote", "anywhere", "distributed"],
};
LOCATION_ALIASES.usa = LOCATION_ALIASES["united states"];
LOCATION_ALIASES.us = LOCATION_ALIASES["united states"];
LOCATION_ALIASES.uk = LOCATION_ALIASES["united kingdom"];

/** True when a posting's location satisfies the requested one. */
function locationMatches(query, ...haystacks) {
  const wanted = (query || "").trim().toLowerCase();
  if (!wanted) return true;
  const aliases = LOCATION_ALIASES[wanted] || [wanted];
  const candidates = aliases.includes(wanted) ? aliases : [wanted, ...aliases];
  const blob = haystacks.map((h) => h || "").join(" ").toLowerCase();
  return candidates.some((alias) => blob.includes(alias));
}

/** Seniority implied by a title, used when the description states no years. */
function seniorityFromTitle(title) {
  if (!title) return null;
  if (INTERN_TITLE_REGEX.test(title)) return "Internship";
  if (SENIOR_TITLE_REGEX.test(title)) return "Mid-Senior level";
  if (ENTRY_TITLE_REGEX.test(title)) return "Entry level";
  return null;
}

/** Dedup key for a title: lowercase, punctuation and spacing flattened. */
function normalizeTitle(title) {
  return String(title || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

/** Query words, with seniority and year noise stripped out. */
function queryTerms(keywords) {
  return String(keywords || "")
    .toLowerCase()
    .replace(/\b(?:entry[- ]level|entry|junior|jr\.?|fresher|freshers|new\s+grad(?:uate)?|senior|sr\.?|lead|staff|principal)\b/g, " ")
    .replace(/\b\d+\s*\+?\s*(?:years?|yrs?)\b/g, " ")
    .split(/\s+/)
    .filter((t) => t.length > 1);
}

function titleHasTerm(title, term) {
  const variants = new Set([term]);
  for (const group of TITLE_SYNONYMS) {
    if (group.includes(term)) group.forEach((g) => variants.add(g));
  }
  for (const variant of variants) {
    if (variant.includes(" ") || variant.includes("-")) {
      if (title.includes(variant)) return true;
    } else if (new RegExp(`\\b${variant.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`).test(title)) {
      return true;
    }
  }
  return false;
}

/**
 * Does this posting match what was asked for? Returns a reason string when it
 * does not, so the log can say why a job was skipped.
 */
function rejectionReason(title, terms, experienceLevel, experienceYears) {
  const lower = String(title || "").toLowerCase();
  if (!lower) return "no title";

  const lvl = (experienceLevel || "").trim().toLowerCase();
  const yrs = Number(experienceYears);
  const isSenior = SENIOR_TITLE_REGEX.test(lower);
  const isIntern = INTERN_TITLE_REGEX.test(lower);

  if (lvl === "entry" || (Number.isFinite(yrs) && yrs > 0 && yrs <= 2)) {
    if (isSenior) return "senior title";
  } else if (lvl === "internship") {
    if (!isIntern) return "not an internship";
  } else if (lvl === "mid-senior" || lvl === "director" || lvl === "executive" || (Number.isFinite(yrs) && yrs >= 5)) {
    if (isIntern) return "internship";
  }

  // Level markers in the title ("Engineer III", "SDE 3") and year ranges
  // ("3-6 Y") are a seniority signal the list page gives us for free.
  const yearsInTitle =
    lower.match(/\b(\d+)\s*(?:-|–|to)\s*\d+\s*\+?\s*(?:years?|yrs?|y)\b/) ||
    lower.match(/\b(\d+)\s*\+\s*(?:years?|yrs?|y)\b/);
  if (yearsInTitle && Number.isFinite(yrs) && yrs > 0 && Number(yearsInTitle[1]) > yrs) {
    return `title asks for ${yearsInTitle[1]}+ years`;
  }

  const wantsJunior = lvl === "entry" || lvl === "internship" || (Number.isFinite(yrs) && yrs > 0 && yrs <= 2);
  if (wantsJunior) {
    // Roman numerals are unambiguous; digits only count as a level when they
    // follow the role word, so "Angular 8 Developer" is not mistaken for L8.
    const romanLevel = /\b(?:iii|iv|v)\b/.test(lower);
    const numericLevel = /\b(?:engineer|engineering|developer|dev|sde|programmer|analyst|level|l)\s*[-–]?\s*[3-9]\b/.test(lower);
    if (romanLevel || numericLevel) return "mid/senior level in title";
  }

  if (terms.length > 0) {
    const specific = terms.filter((t) => !GENERIC_TITLE_TERMS.has(t));
    const hits = terms.filter((t) => titleHasTerm(lower, t));
    if (hits.length === 0) return "title does not match the search";
    // A query naming something concrete ("python", "security") must hit it.
    if (specific.length > 0 && !specific.some((t) => titleHasTerm(lower, t))) {
      return `title missing "${specific.join('"/"')}"`;
    }
  }

  return null;
}

// Title and description filters reject a large share of what a search returns,
// so collect several times the requested number of cards. The detail stage
// stops the moment it has as many jobs as were asked for.
const CARD_OVERSCAN = 5;

/**
 * Walks the logged-out endpoint page by page (start=0, 25, 50 ...) instead of
 * scrolling an app page that never loads for guests.
 */
async function collectGuestJobCards(view, { keywords, location, experienceLevel, experienceYears, postedWithinHours, maxJobs, delayRange, onProgress, shouldStop }) {
  const jobs = new Map();
  const skipped = new Map();
  const terms = queryTerms((keywords || "").trim());
  const cardTarget = maxJobs * CARD_OVERSCAN;
  let start = 0;
  let emptyPages = 0;

  while (jobs.size < cardTarget && emptyPages < 2 && start < 1000) {
    if (shouldStop()) {
      onProgress({ type: "log", message: "Stopped by user." });
      break;
    }

    const pageUrl = buildGuestSearchUrl(keywords, location, {
      experienceLevel, experienceYears, postedWithinHours, start,
    });
    await navigate(view, pageUrl);
    await pause(randomDelay(...delayRange), shouldStop);

    let found = [];
    try {
      found = await view.webContents.executeJavaScript(PUBLIC_LIST_EXTRACT_JS, true);
    } catch (err) {
      onProgress({ type: "log", message: `Extraction error: ${err.message}` });
    }

    if (!found || found.length === 0) {
      emptyPages += 1;
      onProgress({ type: "log", message: `No results on page ${start / GUEST_PAGE_SIZE + 1}.` });
      start += GUEST_PAGE_SIZE;
      continue;
    }
    emptyPages = 0;

    for (const job of found) {
      if (jobs.size >= cardTarget) break;
      if (jobs.has(job.job_id) || skipped.has(job.job_id)) continue;
      const reason = rejectionReason(job.title, terms, experienceLevel, experienceYears);
      if (reason) {
        skipped.set(job.job_id, reason);
        continue;
      }
      jobs.set(job.job_id, job);
    }

    onProgress({ type: "scroll", found: Math.min(jobs.size, maxJobs), target: maxJobs });
    start += found.length >= GUEST_PAGE_SIZE ? found.length : GUEST_PAGE_SIZE;
  }

  if (skipped.size > 0) {
    const counts = {};
    for (const reason of skipped.values()) counts[reason] = (counts[reason] || 0) + 1;
    const summary = Object.entries(counts).map(([reason, n]) => `${n} ${reason}`).join(", ");
    onProgress({ type: "log", message: `Skipped ${skipped.size} postings that did not match the filters (${summary}).` });
  }

  return Array.from(jobs.values()).slice(0, cardTarget);
}

async function collectJobCards(view, { mode, keywords, location, experienceLevel, experienceYears, postedWithinHours, maxJobs, delayRange, recommendedOnly = false, onProgress, shouldStop }) {
  // Use clean keywords for search; LinkedIn experience filtering is handled via the official f_E filter code
  const cleanKeywords = (keywords || "").trim();

  let searchUrl;
  let listJs;
  let scrollJs;
  if (mode === "indeed") {
    searchUrl = recommendedOnly ? buildIndeedRecommendedUrl(location) : buildIndeedSearchUrl(cleanKeywords, location);
    listJs = INDEED_LIST_EXTRACT_JS;
    scrollJs = INDEED_SCROLL_JS;
  } else if (mode === "naukri") {
    searchUrl = recommendedOnly
      ? "https://www.naukri.com/mnjuser/recommendedjobs"
      : buildNaukriSearchUrl(cleanKeywords, location, { experienceYears, postedWithinHours });
    listJs = NAUKRI_LIST_EXTRACT_JS;
    scrollJs = NAUKRI_SCROLL_JS;
  } else if (mode === "auth") {
    searchUrl = recommendedOnly
      ? "https://www.linkedin.com/jobs/collections/recommended/"
      : AUTH_SEARCH_URL(cleanKeywords, location, { experienceLevel, experienceYears, postedWithinHours });
    listJs = AUTH_LIST_EXTRACT_JS;
    scrollJs = AUTH_SCROLL_JS;
  } else {
    searchUrl = PUBLIC_SEARCH_URL(cleanKeywords, location, { experienceLevel, experienceYears, postedWithinHours });
    listJs = PUBLIC_LIST_EXTRACT_JS;
    scrollJs = PUBLIC_SCROLL_JS;
  }

  if (mode === "public") {
    const guestBits = [];
    if (experienceLevel) guestBits.push(experienceLevel);
    if (experienceYears > 0) guestBits.push(`${experienceYears}+ yrs`);
    if (postedWithinHours > 0) guestBits.push(`posted within ${postedWithinHours}h`);
    onProgress({
      type: "log",
      message: `Opening LinkedIn's logged-out job results for "${cleanKeywords}"${location ? " in " + location : ""}${guestBits.length ? ` [${guestBits.join(", ")}]` : ""} ...`,
    });
    return await collectGuestJobCards(view, {
      keywords: cleanKeywords, location, experienceLevel, experienceYears,
      postedWithinHours, maxJobs, delayRange, onProgress, shouldStop,
    });
  }

  const filterBits = [];
  if (recommendedOnly) filterBits.push("recommended feed");
  if (experienceLevel) filterBits.push(experienceLevel);
  if (experienceYears > 0) filterBits.push(`${experienceYears}+ yrs`);
  if (postedWithinHours > 0) filterBits.push(`posted within ${postedWithinHours}h`);
  const filterNote = filterBits.length ? ` [${filterBits.join(", ")}]` : "";
  const queryNote = cleanKeywords ? `"${cleanKeywords}"` : "personalized recommendations";
  onProgress({ type: "log", message: `Opening ${mode.toUpperCase()} ${recommendedOnly ? "recommended jobs" : "search results"} for ${queryNote}${location ? " in " + location : ""}${filterNote} ...` });
  await navigate(view, searchUrl);
  await pause(randomDelay(...delayRange), shouldStop);

  const jobs = new Map();
  const skipped = new Map();
  const terms = queryTerms(cleanKeywords);
  const cardTarget = mode === "naukri" ? maxJobs * 2 : maxJobs * CARD_OVERSCAN;
  let readyNaukriCount = 0;
  let stalledRounds = 0;
  let emptyRounds = 0;
  let stalledPages = 0;
  let pageStartSeen = 0;
  let lastReportedFound = -1;
  let lastFoundIds = new Set();
  let pageStart = 0;
  const maxStalled = 20;
  const maxEmptyRounds = 6;
  const maxPages = 15;
  const maxStalledPages = 2;
  const pageSize = mode === "indeed" ? 10 : mode === "naukri" ? 20 : 25;

  const hasEnoughCards = () =>
    mode === "naukri" ? readyNaukriCount >= maxJobs || jobs.size >= cardTarget : jobs.size >= cardTarget;

  while (!hasEnoughCards() && stalledRounds < maxStalled) {
    if (shouldStop()) {
      onProgress({ type: "log", message: "Stopped by user." });
      break;
    }
    let found = [];
    try {
      found = await view.webContents.executeJavaScript(listJs, true);
    } catch (err) {
      onProgress({ type: "log", message: `Extraction error: ${err.message}` });
    }
    if (!found || found.length === 0) {
      emptyRounds += 1;
      if (emptyRounds >= maxEmptyRounds) {
        onProgress({
          type: "log",
          message:
            "No job cards readable on this page after " + maxEmptyRounds + " tries. " +
            (mode === "auth"
              ? "If the results are visible in the live view, LinkedIn changed its markup — the card selectors need updating."
              : "The search was most likely blocked or redirected."),
        });
        break;
      }
    } else {
      emptyRounds = 0;
      lastFoundIds = new Set(found.map((j) => j.job_id).filter(Boolean));
    }

    const before = jobs.size;
    for (const job of (found || [])) {
      if (hasEnoughCards()) break;
      if (jobs.has(job.job_id) || skipped.has(job.job_id)) continue;
      const reason = rejectionReason(job.title, terms, experienceLevel, experienceYears);
      if (reason) {
        skipped.set(job.job_id, reason);
        continue;
      }
      const cardExperience =
        (mode === "naukri" ? extractExperienceFromText(job.description) : null) ||
        job.required_experience ||
        null;
      if (cardExperience && !isExperienceCompatible(cardExperience, experienceLevel, experienceYears)) {
        skipped.set(job.job_id, "asks for more experience");
        continue;
      }
      jobs.set(job.job_id, job);
      if (mode === "naukri" && job.description) {
        readyNaukriCount += 1;
      }
    }
    stalledRounds = jobs.size === before ? stalledRounds + 1 : 0;
    const displayFound = Math.min(jobs.size, maxJobs);
    if (displayFound !== lastReportedFound) {
      lastReportedFound = displayFound;
      onProgress({ type: "scroll", found: displayFound, target: maxJobs });
    }

    if (hasEnoughCards()) break;

    // A results page holds a fixed number of jobs and scrolling cannot conjure
    // more, so once a page stops yielding new cards, go to the next page.
    if (!recommendedOnly && stalledRounds >= 2 && pageStart < maxPages * pageSize) {
      const pageYieldedNew = jobs.size + skipped.size > pageStartSeen;
      stalledPages = pageYieldedNew ? 0 : stalledPages + 1;
      if (stalledPages >= maxStalledPages) {
        onProgress({ type: "log", message: "No new postings found on additional pages — stopping search." });
        break;
      }

      pageStart += pageSize;
      const pageNumber = pageStart / pageSize + 1;
      const nextUrl =
        mode === "indeed"
          ? buildIndeedSearchUrl(cleanKeywords, location, pageStart)
          : mode === "naukri"
            ? buildNaukriSearchUrl(cleanKeywords, location, { experienceYears, postedWithinHours, page: pageNumber })
            : AUTH_SEARCH_URL(cleanKeywords, location, {
                experienceLevel, experienceYears, postedWithinHours, start: pageStart,
              });
      onProgress({ type: "log", message: `Moving to results page ${pageNumber} ...` });
      if (mode === "naukri") {
        const { endOfResults } = await advanceNaukriPage(view, {
          pageNumber,
          nextUrl,
          prevIds: lastFoundIds,
          delayRange,
          shouldStop,
        });
        if (endOfResults) {
          onProgress({ type: "log", message: "Reached the last page of Naukri results." });
          break;
        }
      } else {
        await navigate(view, nextUrl);
        await pause(randomDelay(...delayRange), shouldStop);
      }
      pageStartSeen = jobs.size + skipped.size;
      lastFoundIds = new Set();
      stalledRounds = 0;
      emptyRounds = 0;
      continue;
    }

    try {
      await view.webContents.executeJavaScript(scrollJs, true);
    } catch (_) {
      // ignore, page may be mid-navigation
    }

    if (stalledRounds > 3) {
      try {
        await view.webContents.executeJavaScript(`
          window.scrollBy(0, -150);
          setTimeout(() => {
            window.scrollBy(0, 1200);
            const btn = document.querySelector('button.infinite-scroller__show-more-button, button[aria-label="See more jobs"]');
            if (btn) btn.click();
          }, 200);
        `);
      } catch (_) {}
    }

    await pause(randomDelay(...delayRange), shouldStop);
  }

  if (skipped.size > 0) {
    const counts = {};
    for (const reason of skipped.values()) counts[reason] = (counts[reason] || 0) + 1;
    const summary = Object.entries(counts).map(([reason, n]) => `${n} ${reason}`).join(", ");
    onProgress({ type: "log", message: `Skipped ${skipped.size} postings that did not match the filters (${summary}).` });
  }

  return Array.from(jobs.values()).slice(0, cardTarget);
}

async function fetchJobDetails(view, mode, jobId, delayRange, card = null, shouldStop = null) {
  let url;
  let detailJs;
  if (mode === "indeed") {
    url = (card && card.source_url) ? card.source_url : INDEED_JOB_VIEW_URL(jobId);
    detailJs = INDEED_DETAIL_EXTRACT_JS;
  } else if (mode === "naukri") {
    url = (card && card.source_url) ? card.source_url : `https://www.naukri.com/job-listings-${jobId}`;
    detailJs = NAUKRI_DETAIL_EXTRACT_JS;
  } else if (mode === "auth") {
    url = AUTH_JOB_VIEW_URL(jobId);
    detailJs = AUTH_DETAIL_EXTRACT_JS;
  } else {
    url = PUBLIC_JOB_VIEW_URL(jobId);
    detailJs = PUBLIC_DETAIL_EXTRACT_JS;
  }
  await navigate(view, url);
  await pause(randomDelay(...delayRange), shouldStop);
  try {
    return await view.webContents.executeJavaScript(detailJs, true);
  } catch (err) {
    return { description: null, employment_type: null, required_experience: null, function: null, industry: null };
  }
}

const GREENHOUSE_DEFAULT_BOARDS = [
  "anthropic", "stripe", "figma", "databricks", "cloudflare", "gitlab",
  "airbnb", "pinterest", "reddit", "coinbase", "lyft", "elastic",
  "mongodb", "datadog", "canonical", "brex", "affirm", "robinhood",
  "instacart", "gusto", "twitch", "dropbox", "discord",
  // Boards with a sizeable India presence — the list above is US-heavy.
  "okta", "smartsheet", "netskope", "sumologic", "twilio", "hackerrank",
  "zscaler", "rubrik", "druva", "highradius", "groww", "zocdoc",
  "mixpanel", "samsara", "scaleai", "airtable", "turing", "vercel",
  "pagerduty", "cockroachlabs", "chargepoint",
];

function cleanGreenhouseHtml(raw) {
  if (!raw) return "";
  return String(raw)
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

const SENIOR_TITLE_REGEX = /\b(senior|sr\.?|staff|principal|lead|director|head\s+of|vp|vice\s+president|manager|architect|distinguished|chief)\b/i;
const ENTRY_TITLE_REGEX = /\b(junior|jr\.?|entry|associate|intern|internship|graduate|university|trainee|apprentice|new\s+grad|co-op|level\s+1|level\s+i|\bi\b)\b/i;
const INTERN_TITLE_REGEX = /\b(intern|internship|co-op|fellow|student|trainee)\b/i;

function parseMinExperienceYears(expStr) {
  if (!expStr) return null;
  const raw = String(expStr).toLowerCase();
  const mRange = raw.match(/\b(\d+)\s*(?:-|to)\s*(\d+)/);
  if (mRange) return parseInt(mRange[1], 10);
  const mSingle = raw.match(/\b(\d+)\s*\+?/);
  if (mSingle) return parseInt(mSingle[1], 10);
  if (/intern|entry|associate/.test(raw)) return 0;
  if (/senior|mid-senior|lead|director/.test(raw)) return 5;
  return null;
}

// Year counts that belong to schooling, company age or the candidate's age are
// not work experience — without this, "2 years of university education" reads
// as a 2-year requirement and good postings get dropped.
const NON_EXPERIENCE_AFTER = /\b(?:university|college|school|degree|diploma|academic|coursework|curriculum|semester|education|undergraduate|postgraduate|graduation|of\s+age|old|in\s+business|of\s+operation|ago)\b/i;
const NON_EXPERIENCE_BEFORE = /\b(?:past|last|previous|next|coming|within|over\s+the|founded|operating|enrolled\s+in\s+a|graduating\s+in)\b[^.;\n]{0,20}$/i;

function matchInExperienceContext(text, source) {
  const re = new RegExp(source, "gi");
  let m;
  while ((m = re.exec(text)) !== null) {
    const after = text.slice(m.index + m[0].length, m.index + m[0].length + 45);
    const before = text.slice(Math.max(0, m.index - 45), m.index);
    if (!NON_EXPERIENCE_AFTER.test(after) && !NON_EXPERIENCE_BEFORE.test(before)) return m;
    if (m.index === re.lastIndex) re.lastIndex++;
  }
  return null;
}

function extractExperienceFromText(text) {
  if (!text) return null;
  const clean = String(text).replace(/\s+/g, " ");
  const mRange = matchInExperienceContext(clean, "\\b(\\d+)\\s*(?:-|–|—|to)\\s*(\\d+)\\s*\\+?\\s*(?:years?|yrs?|yr)\\b");
  if (mRange) return `${mRange[1]}-${mRange[2]} years`;
  const mMin = matchInExperienceContext(clean, "\\b(?:minimum|min\\.?|at\\s+least)\\s+(?:of\\s+)?(\\d+)\\s*(?:\\+)?\\s*(?:years?|yrs?|yr)\\b");
  if (mMin) return `${mMin[1]}+ years`;
  const mPlus = matchInExperienceContext(clean, "\\b(\\d+)\\s*\\+\\s*(?:years?|yrs?|yr)\\b");
  if (mPlus) return `${mPlus[1]}+ years`;
  if (/\b(?:internship|intern)\b/i.test(clean)) return "Internship";
  if (/\b(?:entry[- ]level|junior)\b/i.test(clean)) return "Entry level";
  if (/\b(?:senior|lead|principal|staff)\b/i.test(clean)) return "Mid-Senior level";
  return null;
}

function isExperienceCompatible(expStr, expLevel, expYears) {
  const reqYears = Number(expYears);
  const minReqYears = parseMinExperienceYears(expStr);
  const lvl = (expLevel || "").trim().toLowerCase();

  if (lvl === "internship") {
    if (minReqYears !== null && minReqYears > 1) return false;
    return true;
  }

  if (lvl === "entry" || (Number.isFinite(reqYears) && reqYears <= 2)) {
    // Strictly reject if job demands > 2 years of experience
    if (minReqYears !== null && minReqYears > 2) return false;
    return true;
  }

  if (lvl === "associate") {
    if (minReqYears !== null && minReqYears > 3) return false;
    return true;
  }

  if (lvl === "mid-senior" || (Number.isFinite(reqYears) && reqYears >= 5)) {
    if (minReqYears !== null && minReqYears < 3) return false;
    return true;
  }

  if (Number.isFinite(reqYears) && reqYears > 0) {
    if (minReqYears !== null && minReqYears > (reqYears + 1)) return false;
    return true;
  }

  return true;
}

async function runGreenhouseScrape(view, { keywords, location, experienceLevel, experienceYears, maxJobs, delayRange }, { onProgress, shouldStop }) {
  let reqLevel = (experienceLevel || "").trim().toLowerCase();
  const reqYears = experienceYears !== null && experienceYears !== undefined && experienceYears !== "" ? Number(experienceYears) : null;

  const rawKw = (keywords || "").trim().toLowerCase();
  if (!reqLevel) {
    if (/\b(?:entry[- ]level|junior|fresher|new grad)\b/i.test(rawKw)) {
      reqLevel = "entry";
    } else if (/\bintern(?:ship)?\b/i.test(rawKw)) {
      reqLevel = "internship";
    } else if (/\b(?:senior|lead|staff|principal)\b/i.test(rawKw)) {
      reqLevel = "mid-senior";
    }
  }

  // Clean keywords for title matching: strip seniority modifiers
  const cleanKw = rawKw
    .replace(/\b(?:entry[- ]level|entry|junior|jr\.?|fresher|new grad)\b/gi, "")
    .replace(/\s+/g, " ")
    .trim();
  const kwTerms = queryTerms(cleanKw);
  const locTerm = (location || "").trim().toLowerCase();

  let targetBoards = [];
  // Whole-word match only: substring matching turned ordinary queries into a
  // single-company search.
  const kwWords = cleanKw.split(/\s+/);
  const matchedBoard = GREENHOUSE_DEFAULT_BOARDS.find((b) => b === cleanKw || kwWords.includes(b));
  if (matchedBoard) {
    targetBoards = [matchedBoard];
  } else {
    targetBoards = [...GREENHOUSE_DEFAULT_BOARDS];
  }

  const seniorityNote = reqLevel ? ` [level: ${reqLevel}]` : (Number.isFinite(reqYears) ? ` [${reqYears} yrs]` : "");
  onProgress({ type: "log", message: `Scanning ${targetBoards.length} Greenhouse company boards for "${cleanKw || rawKw}"${seniorityNote}...` });

  // Navigate view to first board for live viewing
  await navigate(view, `https://boards.greenhouse.io/${targetBoards[0]}`);

  const candidates = [];
  const seenTitles = new Set();
  let skippedCount = 0;
  let rejectedForExperience = 0;
  for (const board of targetBoards) {
    if (shouldStop()) break;
    try {
      const resp = await fetch(`https://boards-api.greenhouse.io/v1/boards/${board}/jobs`);
      if (!resp.ok) continue;
      const data = await resp.json();
      const jobs = data.jobs || [];
      const companyName = jobs[0] && jobs[0].company_name ? jobs[0].company_name : board.charAt(0).toUpperCase() + board.slice(1);

      for (const j of jobs) {
        const title = j.title || "";
        const jLoc = ((j.location && j.location.name) || "").toLowerCase();
        const offices = (j.offices || []).map((o) => (o.name || "").toLowerCase()).join(" ");
        const depts = (j.departments || []).map((d) => d.name || "").join(" ");

        if (locTerm && !locationMatches(locTerm, jLoc, offices)) {
          skippedCount += 1;
          continue;
        }

        const reason = rejectionReason(`${title} ${depts}`, kwTerms, reqLevel, reqYears);
        if (reason) {
          skippedCount += 1;
          continue;
        }

        // Greenhouse lists the same role once per office; collapse those.
        const key = `${companyName.toLowerCase()}::${normalizeTitle(title)}`;
        if (seenTitles.has(key)) continue;
        seenTitles.add(key);

        candidates.push({ board, companyName, job: j });
      }
    } catch (_) {}
  }

  // Spread the results: one company's 40 openings should not fill every slot.
  const perCompanyCap = Math.max(2, Math.floor((maxJobs + 2) / 3));
  const counts = new Map();
  const primary = [];
  const overflow = [];
  for (const cand of candidates) {
    const company = (cand.companyName || "").toLowerCase();
    const used = counts.get(company) || 0;
    if (used < perCompanyCap) {
      counts.set(company, used + 1);
      primary.push(cand);
    } else {
      overflow.push(cand);
    }
  }
  const selected = primary.concat(overflow);

  if (skippedCount > 0) {
    onProgress({ type: "log", message: `Skipped ${skippedCount} postings that did not match the filters.` });
  }
  onProgress({ type: "log", message: `${selected.length} postings left to check. Reading each description ...` });

  const records = [];
  for (let i = 0; i < selected.length && records.length < maxJobs; i++) {
    if (shouldStop()) {
      onProgress({ type: "log", message: "Stopped by user." });
      break;
    }
    const item = selected[i];
    const j = item.job;
    const board = item.board;
    const companyName = item.companyName;

    let desc = "";
    try {
      const dResp = await fetch(`https://boards-api.greenhouse.io/v1/boards/${board}/jobs/${j.id}`);
      if (dResp.ok) {
        const dData = await dResp.json();
        desc = cleanGreenhouseHtml(dData.content || "");
      }
    } catch (_) {}

    // Extract experience required from text
    const extractedExp = extractExperienceFromText(desc) || seniorityFromTitle(j.title || "");

    // STRICT POST-FETCH EXPERIENCE CHECK:
    if (!isExperienceCompatible(extractedExp, reqLevel, reqYears)) {
      rejectedForExperience += 1;
      continue;
    }

    const sourceUrl = j.absolute_url || `https://boards.greenhouse.io/${board}/jobs/${j.id}`;
    // Show posting in live view
    try {
      await navigate(view, sourceUrl);
    } catch (_) {}

    const rec = emptyRecord();
    rec.job_id = `gh_${board}_${j.id}`;
    rec.title = j.title || "Untitled Position";
    rec.company_name = companyName;
    rec.location = (j.location && j.location.name) || (j.offices && j.offices[0] ? j.offices[0].name : null);
    rec.department = (j.departments || []).map((d) => d.name).filter(Boolean).join(", ") || null;
    rec.source_url = sourceUrl;
    rec.posted_date = j.updated_at || null;
    rec.scraped_at = new Date().toISOString();
    rec.description = desc || null;
    rec.employment_type = "Full-time";
    rec.required_experience = extractedExp;

    records.push(rec);
    onProgress({
      type: "detail",
      index: records.length,
      total: maxJobs,
      title: rec.title,
      company_name: rec.company_name,
      record: rec,
    });
    await pause(randomDelay(...delayRange), shouldStop);
  }

  if (rejectedForExperience > 0) {
    onProgress({
      type: "log",
      message: `${rejectedForExperience} postings dropped: their description asks for more experience than requested.`,
    });
  }

  if (records.length < maxJobs) {
    onProgress({
      type: "log",
      message:
        `Found ${records.length} of the ${maxJobs} requested after checking every board — ` +
        "no more Greenhouse postings match these filters. Widen them or try another source.",
    });
  }

  return records;
}

// ---------------------------------------------------------------------------
// Instahyre
// ---------------------------------------------------------------------------
// Instahyre's own job-search page is driven by a public, unauthenticated JSON
// endpoint, so this reads that directly. It filters by job function and skill
// only — location has to be matched against each posting's own field.
const INSTAHYRE_API = "https://www.instahyre.com/api/v1/job_search/";
const INSTAHYRE_PAGE_SIZE = 35;

// Instahyre's job-function ids, used to narrow the feed before filtering.
const INSTAHYRE_FUNCTIONS = [
  { id: 1, terms: ["full stack", "fullstack", "full-stack"] },
  { id: 10, terms: ["backend", "back end", "back-end", "server"] },
  { id: 11, terms: ["frontend", "front end", "front-end", "ui developer", "react", "angular"] },
  { id: 12, terms: ["android", "ios", "mobile", "react native", "flutter"] },
  { id: 13, terms: ["devops", "sre", "infrastructure", "platform", "cloud"] },
  { id: 14, terms: ["data scien", "machine learning", "ml engineer", "ai engineer", "deep learning"] },
  { id: 15, terms: ["data engineer", "data analyst", "analytics", "business intelligence"] },
  { id: 16, terms: ["qa", "test", "sdet", "automation"] },
];

function instahyreFunctionFor(keywords) {
  const query = String(keywords || "").toLowerCase();
  const match = INSTAHYRE_FUNCTIONS.find((fn) => fn.terms.some((t) => query.includes(t)));
  return match ? match.id : null;
}

const INSTAHYRE_OPPORTUNITIES_URL = "https://www.instahyre.com/candidate/opportunities/?matching=true";

const INSTAHYRE_DOM_EXTRACT_JS = `
(() => {
  const results = [];
  const seen = new Set();
  for (const link of document.querySelectorAll('a[href*="/job-"]')) {
    const href = link.getAttribute('href') || link.href || '';
    const match = href.match(/\\/job-(\\d+)/);
    if (!match) continue;
    const id = match[1];
    if (seen.has(id)) continue;
    const card = link.closest('.employer-block, .opportunity-card, [class*="opportunity"], [class*="job"], li, div') || link;
    const textLines = String(card.innerText || '')
      .split('\\n')
      .map((l) => l.trim())
      .filter(Boolean);
    const title = (link.textContent || '').trim() || textLines[0] || '';
    if (!title) continue;
    seen.add(id);
    const fullUrl = href.startsWith('http') ? href : ('https://www.instahyre.com' + (href.startsWith('/') ? '' : '/') + href);
    results.push({
      id,
      title,
      company_name: textLines.find((l) => l !== title && l.length < 80) || null,
      locations: textLines.find((l) => /remote|bangalore|bengaluru|hyderabad|pune|delhi|mumbai|gurgaon|gurugram|noida|chennai|india/i.test(l) && l !== title) || '',
      public_url: fullUrl.split('?')[0],
      keywords: [],
    });
  }
  return results;
})()
`;

async function fetchInstahyrePage(view, url, signedIn) {
  if (!signedIn) {
    const resp = await fetch(url, { headers: { Accept: "application/json" } });
    return { ok: resp.ok, status: resp.status, data: resp.ok ? await resp.json() : null };
  }
  return await view.webContents.executeJavaScript(`
    (async () => {
      const resp = await fetch(${JSON.stringify(url)}, {
        credentials: 'include',
        headers: { 'Accept': 'application/json' },
      });
      if (!resp.ok) return { ok: false, status: resp.status, data: null };
      const data = await resp.json();
      return { ok: true, status: resp.status, data };
    })()
  `, true);
}

async function runInstahyreScrape(view, { keywords, location, experienceLevel, experienceYears, maxJobs, delayRange, signedIn = false, recommendedOnly = false }, { onProgress, shouldStop }) {
  const terms = queryTerms(keywords);
  const functionId = instahyreFunctionFor(keywords);
  const wantedLocation = (location || "").trim();

  if (signedIn) {
    onProgress({
      type: "log",
      message: `Reading Instahyre ${recommendedOnly ? "recommended opportunities" : "personalized feed"} using your signed-in session ...`,
    });
    try {
      await navigate(view, INSTAHYRE_OPPORTUNITIES_URL);
      await pause(1200, shouldStop);
    } catch (_) {}
  } else {
    onProgress({
      type: "log",
      message: `Reading Instahyre's public job feed${functionId ? " (job function " + functionId + ")" : ""} ...`,
    });
  }

  const records = [];
  const skipped = new Map();
  let offset = 0;
  let scanned = 0;
  const endpoint =
    signedIn && recommendedOnly
      ? "https://www.instahyre.com/api/v1/candidate_job/"
      : INSTAHYRE_API;

  while (records.length < maxJobs && offset < 1000) {
    if (shouldStop()) {
      onProgress({ type: "log", message: "Stopped by user." });
      break;
    }

    const params = new URLSearchParams({ limit: String(INSTAHYRE_PAGE_SIZE), offset: String(offset) });
    if (functionId) params.set("job_functions", String(functionId));

    let page;
    try {
      let res = await fetchInstahyrePage(view, `${endpoint}?${params.toString()}`, signedIn);
      if (!res.ok && signedIn && endpoint !== INSTAHYRE_API) {
        res = await fetchInstahyrePage(view, `${INSTAHYRE_API}?${params.toString()}`, signedIn);
      }
      if (!res.ok) {
        onProgress({ type: "log", message: `Instahyre replied ${res.status}; checking page cards.` });
        break;
      }
      page = res.data;
    } catch (err) {
      onProgress({ type: "log", message: `Instahyre request failed: ${err.message}` });
      break;
    }

    const jobs = (page && (page.objects || page.results)) || [];
    if (jobs.length === 0) break;

    for (const job of jobs) {
      if (records.length >= maxJobs) break;
      scanned += 1;

      const title = job.title || (job.job && job.job.title) || "";
      const jobObj = job.job || job;
      const jobId = jobObj.id || job.id;
      const jobLocations = jobObj.locations || "";
      if (wantedLocation && !locationMatches(wantedLocation, jobLocations)) {
        skipped.set(jobId, "wrong location");
        continue;
      }

      const reason = rejectionReason(title, terms, experienceLevel, experienceYears);
      if (reason) {
        skipped.set(jobId, reason);
        continue;
      }

      const record = emptyRecord();
      record.job_id = `ih_${jobId}`;
      record.title = title;
      record.company_name = (jobObj.employer && jobObj.employer.company_name) || jobObj.company_name || null;
      record.location = jobLocations || null;
      record.source_url = jobObj.public_url || `https://www.instahyre.com/job-${jobId}/`;
      record.description = (jobObj.keywords || []).join(", ") || null;
      record.required_experience = seniorityFromTitle(title);
      record.scraped_at = new Date().toISOString();
      records.push(record);

      // Show the posting in the live view as it is picked up.
      try {
        await navigate(view, record.source_url);
      } catch (_) {}

      onProgress({
        type: "detail",
        index: records.length,
        total: maxJobs,
        title: record.title,
        company_name: record.company_name,
        record,
      });
      await pause(randomDelay(...delayRange), shouldStop);
    }

    offset += INSTAHYRE_PAGE_SIZE;
    onProgress({ type: "scroll", found: records.length, target: maxJobs });
  }

  // Fallback for signed-in Instahyre if API shape differs from guest API
  if (signedIn && records.length === 0 && !shouldStop()) {
    try {
      await navigate(view, INSTAHYRE_OPPORTUNITIES_URL);
      await pause(1500, shouldStop);
      const domJobs = await view.webContents.executeJavaScript(INSTAHYRE_DOM_EXTRACT_JS, true);
      for (const job of domJobs || []) {
        if (records.length >= maxJobs) break;
        if (wantedLocation && job.locations && !locationMatches(wantedLocation, job.locations)) continue;
        const reason = rejectionReason(job.title, terms, experienceLevel, experienceYears);
        if (reason) continue;
        const record = emptyRecord();
        record.job_id = `ih_${job.id}`;
        record.title = job.title;
        record.company_name = job.company_name;
        record.location = job.locations || null;
        record.source_url = job.public_url;
        record.required_experience = seniorityFromTitle(job.title);
        record.scraped_at = new Date().toISOString();
        records.push(record);
        onProgress({
          type: "detail",
          index: records.length,
          total: maxJobs,
          title: record.title,
          company_name: record.company_name,
          record,
        });
      }
    } catch (_) {}
  }

  if (skipped.size > 0) {
    const counts = {};
    for (const reason of skipped.values()) counts[reason] = (counts[reason] || 0) + 1;
    onProgress({
      type: "log",
      message: `Checked ${scanned} Instahyre postings, skipped ${skipped.size} (` +
        Object.entries(counts).map(([r, n]) => `${n} ${r}`).join(", ") + ").",
    });
  }
  if (records.length < maxJobs) {
    onProgress({
      type: "log",
      message: `Found ${records.length} of the ${maxJobs} requested on Instahyre. Widen the filters or try another source.`,
    });
  }

  return records;
}

// ---------------------------------------------------------------------------
// Wellfound
// ---------------------------------------------------------------------------
// No public API since the AngelList split, but the role pages render their
// listings server-side and are readable without an account.
function wellfoundSlug(value) {
  return String(value || "")
    .toLowerCase()
    .split(",")[0]
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function buildWellfoundUrl(keywords, location, page = 1) {
  const role = wellfoundSlug(keywords) || "software-engineer";
  const city = wellfoundSlug(location);
  const base = city
    ? `https://wellfound.com/role/l/${role}/${city}`
    : `https://wellfound.com/role/${role}`;
  return page > 1 ? `${base}?page=${page}` : base;
}

const WELLFOUND_LIST_EXTRACT_JS = `
(() => {
  const NEWLINE = String.fromCharCode(10);
  const linesOf = (el) =>
    String((el && el.innerText) || '').split(NEWLINE).map((l) => l.trim()).filter(Boolean);

  const results = [];
  const seen = new Set();

  for (const anchor of document.querySelectorAll('a[href^="/jobs/"]')) {
    const href = anchor.getAttribute('href') || '';
    const id = href.split('/')[2] ? href.split('/')[2].split('-')[0] : '';
    if (!id || seen.has(id)) continue;
    if (!Array.from(id).every((c) => c >= '0' && c <= '9')) continue;

    const title = (anchor.innerText || '').trim();
    if (!title) continue;
    seen.add(id);

    // The row holds employment type, where, and the years asked for:
    //   "Full Stack Developer (Java & React)" / "Full-time"
    //   "In office • Bengaluru+1" / "3 years of exp"
    let row = anchor;
    for (let d = 0; d < 3 && row.parentElement; d++) row = row.parentElement;
    const rowLines = linesOf(row);

    // Rows carry two bullet lines: "In office • Bengaluru" and an equity one.
    // Only the placement line is a location.
    const whereLine =
      rowLines.find((l) => l.indexOf('•') > 0 && /in office|remote|hybrid/i.test(l)) ||
      rowLines.find((l) => /in office|remote|hybrid/i.test(l)) ||
      null;
    const expLine = rowLines.find((l) => l.indexOf('years of exp') > 0 || l.indexOf('year of exp') > 0) || null;
    const typeLine = rowLines.find((l) => l === 'Full-time' || l === 'Part-time' || l === 'Contract' || l === 'Internship') || null;

    // The company name lives on the startup card wrapping this row.
    // The startup card sits a few levels up and links to /company/<slug>. The
    // first such link is often the logo with no text, so check them all, then
    // fall back to the card's first line, which is the company name.
    let company = null;
    let el = anchor;
    for (let depth = 0; depth < 10 && el && !company; depth++) {
      const links = el.querySelectorAll ? Array.from(el.querySelectorAll('a[href*="/company/"]')) : [];
      if (links.length > 0) {
        for (const link of links) {
          const text = (link.innerText || '').trim();
          if (text) { company = text; break; }
        }
        if (!company) {
          const cardLines = linesOf(el);
          if (cardLines.length) company = cardLines[0];
        }
      }
      el = el.parentElement;
    }

    results.push({
      job_id: id,
      title,
      company_name: company,
      location: whereLine ? whereLine.split('•').pop().trim().replace('+1', '') : null,
      employment_type: typeLine,
      required_experience: expLine ? expLine.replace(' of exp', '') : null,
      source_url: 'https://wellfound.com' + href,
      posted_date: null,
    });
  }
  return results;
})()
`;

async function runWellfoundScrape(view, { keywords, location, experienceLevel, experienceYears, maxJobs, delayRange, signedIn = false, recommendedOnly = false }, { onProgress, shouldStop }) {
  const terms = queryTerms(keywords);
  const records = [];
  const skipped = new Map();
  let page = 1;

  const queryLabel = keywords ? `"${keywords}"` : "recommended jobs";
  onProgress({ type: "log", message: `Opening Wellfound ${signedIn && recommendedOnly ? "personalized startup feed" : "startup jobs"} for ${queryLabel}${location ? " in " + location : ""} ...` });

  while (records.length < maxJobs && page <= 8) {
    if (shouldStop()) {
      onProgress({ type: "log", message: "Stopped by user." });
      break;
    }

    const url =
      signedIn && recommendedOnly
        ? (page > 1 ? `https://wellfound.com/jobs?page=${page}` : "https://wellfound.com/jobs")
        : buildWellfoundUrl(keywords, location, page);
    await navigate(view, url);
    await pause(randomDelay(...delayRange), shouldStop);

    let cards = [];
    try {
      cards = await view.webContents.executeJavaScript(WELLFOUND_LIST_EXTRACT_JS, true);
    } catch (err) {
      onProgress({ type: "log", message: `Extraction error: ${err.message}` });
    }
    if (!cards || cards.length === 0) {
      onProgress({ type: "log", message: `No listings on Wellfound page ${page}.` });
      break;
    }

    for (const card of cards) {
      if (records.length >= maxJobs) break;
      const reason = rejectionReason(card.title, terms, experienceLevel, experienceYears);
      if (reason) {
        skipped.set(card.job_id, reason);
        continue;
      }
      if (!isExperienceCompatible(card.required_experience, experienceLevel, experienceYears)) {
        skipped.set(card.job_id, "asks for more experience");
        continue;
      }
      const record = emptyRecord();
      Object.assign(record, card);
      record.job_id = `wf_${card.job_id}`;
      record.required_experience = card.required_experience || seniorityFromTitle(card.title);
      record.scraped_at = new Date().toISOString();
      records.push(record);
      onProgress({
        type: "detail",
        index: records.length,
        total: maxJobs,
        title: record.title,
        company_name: record.company_name,
        record,
      });
    }

    onProgress({ type: "scroll", found: records.length, target: maxJobs });
    page += 1;
  }

  if (skipped.size > 0) {
    const counts = {};
    for (const reason of skipped.values()) counts[reason] = (counts[reason] || 0) + 1;
    onProgress({
      type: "log",
      message: `Skipped ${skipped.size} Wellfound listings (` +
        Object.entries(counts).map(([r, n]) => `${n} ${r}`).join(", ") + ").",
    });
  }
  if (records.length < maxJobs) {
    onProgress({
      type: "log",
      message: `Found ${records.length} of the ${maxJobs} requested on Wellfound. Widen the filters or try another source.`,
    });
  }

  return records;
}

async function runScrape(view, { mode, keywords, location, experienceLevel, experienceYears, postedWithinHours, maxJobs, delayRange, signedIn = false, recommendedOnly = false }, { onProgress, shouldStop }) {
  if (mode === "instahyre") {
    return await runInstahyreScrape(
      view,
      { keywords, location, experienceLevel, experienceYears, maxJobs, delayRange, signedIn, recommendedOnly },
      { onProgress, shouldStop }
    );
  }

  if (mode === "wellfound") {
    return await runWellfoundScrape(
      view,
      { keywords, location, experienceLevel, experienceYears, maxJobs, delayRange, signedIn, recommendedOnly },
      { onProgress, shouldStop }
    );
  }

  if (mode === "greenhouse") {
    return await runGreenhouseScrape(
      view,
      { keywords, location, experienceLevel, experienceYears, postedWithinHours, maxJobs, delayRange },
      { onProgress, shouldStop }
    );
  }

  const cards = await collectJobCards(view, { mode, keywords, location, experienceLevel, experienceYears, postedWithinHours, maxJobs, delayRange, recommendedOnly, onProgress, shouldStop });
  if (shouldStop()) {
    return [];
  }
  onProgress({ type: "log", message: `Found ${cards.length} job cards. Fetching details ...` });

  const records = [];
  let droppedForExperience = 0;
  for (let i = 0; i < cards.length && records.length < maxJobs; i++) {
    if (shouldStop()) {
      onProgress({ type: "log", message: "Stopped by user." });
      break;
    }
    const card = cards[i];
    const record = emptyRecord();
    Object.assign(record, card);
    const needsDetailFetch = !(mode === "naukri" && card.description);
    const details = needsDetailFetch
      ? await fetchJobDetails(view, mode, card.job_id, delayRange, card, shouldStop)
      : {};
    if (shouldStop()) {
      onProgress({ type: "log", message: "Stopped by user." });
      break;
    }
    for (const [k, v] of Object.entries(details)) {
      if (v) record[k] = v;
    }

    // The list page only shows a title; the years actually demanded are in the
    // description. Check them here so "Entry level" does not return jobs asking
    // for 8 years of experience.
    const statedExperience =
      extractExperienceFromText(record.description) || record.required_experience || null;
    if (statedExperience) record.required_experience = statedExperience;
    if (!isExperienceCompatible(statedExperience, experienceLevel, experienceYears)) {
      droppedForExperience++;
      onProgress({
        type: "log",
        message: `Skipped "${record.title}" — asks for ${statedExperience}.`,
      });
      if (needsDetailFetch) await pause(randomDelay(...delayRange), shouldStop);
      continue;
    }

    record.scraped_at = new Date().toISOString();
    records.push(record);
    onProgress({
      type: "detail",
      index: records.length,
      total: maxJobs,
      title: record.title,
      company_name: record.company_name,
      record,
    });
    if (needsDetailFetch) await pause(randomDelay(...delayRange), shouldStop);
  }

  if (droppedForExperience > 0) {
    onProgress({
      type: "log",
      message: `${droppedForExperience} postings dropped: their description asks for more experience than requested.`,
    });
  }

  if (!shouldStop() && records.length < maxJobs) {
    onProgress({
      type: "log",
      message:
        `Found ${records.length} of the ${maxJobs} requested — this source ran out of postings that match. ` +
        "Widen the filters (fewer years, no location, longer posted-within) or try another source.",
    });
  }

  return records;
}

module.exports = {
  PUBLIC_SEARCH_URL,
  AUTH_SEARCH_URL,
  LOGIN_URL,
  getLoginUrl,
  openLogin,
  navigate,
  currentIsLoggedIn,
  runScrape,
  buildIndeedSearchUrl,
  resolveIndeedDomainAndLocation,
  buildNaukriSearchUrl,
  buildWellfoundUrl,
  instahyreFunctionFor,
};
