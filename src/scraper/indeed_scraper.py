"""Scrapes Indeed job search results (public listings).

Extracts job postings from Indeed search result pages and detail views:
- Title, company, location, source URL, date
- Full job description text from #jobDescriptionText
- Extracts required experience / seniority using src.utils

Note on network/firewalls:
Indeed employs aggressive anti-bot (Cloudflare) and many corporate/institutional
firewalls categorize and block Indeed. If your connection is blocked or redirected,
switch to a personal network or VPN.

Usage:
    python3 -m src.scraper.indeed_scraper --keywords "python developer" --location "Remote" --max-jobs 25
"""

import argparse
import random
import re
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import quote, urljoin

import requests
import urllib3
from bs4 import BeautifulSoup

# Disable SSL certificate warnings in case of inspection proxies
urllib3.disable_warnings(urllib3.exceptions.InsecureRequestWarning)

# Ensure project root & src are in sys.path
_ROOT_DIR = Path(__file__).resolve().parents[2]
_SRC_DIR = Path(__file__).resolve().parents[1]
for _p in [str(_ROOT_DIR), str(_SRC_DIR)]:
    if _p not in sys.path:
        sys.path.insert(0, _p)

try:
    from .schema import empty_job_record
except Exception:
    from schema import empty_job_record

COUNTRY_DOMAINS = {
    "india": "https://in.indeed.com",
    "united kingdom": "https://uk.indeed.com",
    "uk": "https://uk.indeed.com",
    "england": "https://uk.indeed.com",
    "canada": "https://ca.indeed.com",
    "australia": "https://au.indeed.com",
    "germany": "https://de.indeed.com",
    "france": "https://fr.indeed.com",
    "singapore": "https://sg.indeed.com",
    "united arab emirates": "https://ae.indeed.com",
    "uae": "https://ae.indeed.com",
    "dubai": "https://ae.indeed.com",
    "netherlands": "https://nl.indeed.com",
    "brazil": "https://br.indeed.com",
    "spain": "https://es.indeed.com",
    "italy": "https://it.indeed.com",
    "ireland": "https://ie.indeed.com",
    "new zealand": "https://nz.indeed.com",
    "switzerland": "https://ch.indeed.com",
    "united states": "https://www.indeed.com",
    "usa": "https://www.indeed.com",
    "us": "https://www.indeed.com",
}

INDIAN_CITIES = [
    "bangalore", "bengaluru", "delhi", "new delhi", "mumbai", "hyderabad",
    "chennai", "pune", "gurgaon", "gurugram", "noida", "kolkata",
    "ahmedabad", "jaipur", "kochi", "chandigarh", "indore", "lucknow"
]


def resolve_indeed_domain_and_location(location_str: str) -> tuple[str, str, bool]:
    if not location_str or not location_str.strip():
        return "https://www.indeed.com", "", False

    raw = location_str.strip()
    raw_lower = raw.lower()
    is_remote = "remote" in raw_lower

    base_url = "https://www.indeed.com"
    clean_city = raw

    if any(c in raw_lower for c in INDIAN_CITIES):
        base_url = "https://in.indeed.com"

    for c_name, domain in COUNTRY_DOMAINS.items():
        if raw_lower == c_name:
            base_url = domain
            clean_city = ""
            break
        elif raw_lower.endswith(", " + c_name) or raw_lower.endswith(" " + c_name):
            base_url = domain
            idx = raw_lower.rfind(c_name)
            clean_city = raw[:idx].rstrip(", ").strip()
            break
        elif (", " + c_name + ",") in raw_lower or (" in " + c_name) in raw_lower:
            base_url = domain
            clean_city = re.sub(r",?\s*" + re.escape(c_name), "", raw, flags=re.I).strip()
            break

    if is_remote:
        clean_city = "Remote"

    return base_url, clean_city, is_remote


HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 "
        "(KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36"
    ),
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
    "Accept-Language": "en-US,en;q=0.9",
    "Accept-Encoding": "gzip, deflate, br",
    "Sec-Fetch-Dest": "document",
    "Sec-Fetch-Mode": "navigate",
    "Sec-Fetch-Site": "none",
    "Sec-Fetch-User": "?1",
    "Upgrade-Insecure-Requests": "1",
}


def _polite_sleep(delay_range):
    time.sleep(random.uniform(*delay_range))


def _fetch_html(session: requests.Session, url: str, params=None, timeout: int = 15) -> str:
    try:
        resp = session.get(url, params=params, headers=HEADERS, timeout=timeout, verify=False, allow_redirects=True)
    except Exception as exc:
        raise RuntimeError(f"Connection error reaching {url}: {exc}") from exc

    final_url = resp.url.lower()
    # Check if network firewall or captive portal intercepted the request
    if "172.18." in final_url or "webcat" in final_url or "block" in final_url:
        raise RuntimeError(
            f"Network firewall / captive portal intercepted Indeed request (redirected to: {resp.url}). "
            "Please connect to a personal network or VPN."
        )

    if resp.status_code in (403, 503) and ("cloudflare" in resp.text.lower() or "just a moment" in resp.text.lower()):
        raise RuntimeError(
            "Indeed Cloudflare protection blocked automated request (HTTP 403/503). "
            "Try running from the Electron Live View app where browser session is shared."
        )

    if resp.status_code != 200:
        raise RuntimeError(f"Indeed returned HTTP {resp.status_code} for {url}")

    return resp.text


def _parse_search_page(html_text: str, base_url: str = "https://www.indeed.com") -> list[dict]:
    soup = BeautifulSoup(html_text, "html.parser")
    # Multiple selector fallbacks for Indeed card containers across different layouts
    card_selectors = [
        "div.job_seen_beacon",
        "div.cardOutline",
        "div[data-jk]",
        "li.css-5lfssm",
        "div.tapItem",
        "div.slider_container",
    ]

    cards = []
    for sel in card_selectors:
        found = soup.select(sel)
        if found:
            cards = found
            break

    jobs = []
    seen_ids = set()

    for card in cards:
        # Extract job key (jk)
        job_id = card.get("data-jk")
        if not job_id:
            for el in card.select("[data-jk], a[href*='jk='], a[href*='/rc/clk?jk=']"):
                if el.get("data-jk"):
                    job_id = el["data-jk"]
                    break
                href = el.get("href", "")
                m = re.search(r"[?&]jk=([a-f0-9]+)", href)
                if m:
                    job_id = m.group(1)
                    break

        if not job_id or job_id in seen_ids:
            continue
        seen_ids.add(job_id)

        # Title
        title_el = (
            card.select_one("h2.jobTitle span")
            or card.select_one("a.jcs-JobTitle")
            or card.select_one("h2.jobTitle a")
            or card.select_one("h2")
        )
        title = title_el.get_text(strip=True) if title_el else "Untitled Position"

        # Company
        company_el = (
            card.select_one("[data-testid='company-name']")
            or card.select_one("span.companyName")
            or card.select_one("span.css-63koeb")
            or card.select_one(".company_location .companyName")
        )
        company = company_el.get_text(strip=True) if company_el else "Unknown Company"

        # Location
        loc_el = (
            card.select_one("[data-testid='text-location']")
            or card.select_one("div.companyLocation")
            or card.select_one("div.css-1p0sjhy")
        )
        location = loc_el.get_text(strip=True) if loc_el else None

        # Date
        date_el = card.select_one("span.date") or card.select_one("[data-testid='myJobsStateDate']")
        date_str = date_el.get_text(strip=True) if date_el else None

        jobs.append(
            {
                "job_id": job_id,
                "title": title,
                "company_name": company,
                "location": location,
                "source_url": f"{base_url}/viewjob?jk={job_id}",
                "posted_date": date_str,
            }
        )

    return jobs


def _parse_job_detail(html_text: str) -> dict:
    soup = BeautifulSoup(html_text, "html.parser")
    desc_el = (
        soup.select_one("#jobDescriptionText")
        or soup.select_one("div.jobsearch-jobDescriptionText")
        or soup.select_one("div.jobsearch-JobComponent-description")
        or soup.select_one(".jobsearch-JobComponent-embeddedBody")
    )
    desc_text = desc_el.get_text("\n", strip=True) if desc_el else None

    # Metadata extraction (employment type, salary, etc.)
    emp_type = None
    meta_tags = soup.select("#jobDetailsSection div, .jobsearch-JobMetadataHeader-iconLabel")
    for tag in meta_tags:
        txt = tag.get_text(strip=True).lower()
        if "full-time" in txt or "part-time" in txt or "contract" in txt or "internship" in txt or "permanent" in txt:
            emp_type = tag.get_text(strip=True)
            break

    loc_el = soup.select_one("[data-testid='job-location'], [data-testid='inlineHeader-companyLocation'], div.jobsearch-JobInfoHeader-subtitle div")
    loc_text = loc_el.get_text(strip=True) if loc_el else None

    return {
        "description": desc_text,
        "employment_type": emp_type,
        "location": loc_text,
    }


def search_jobs(keywords: str, location: str = "", max_jobs: int = 25, delay_range=(1.5, 3.5)) -> tuple[str, list[dict]]:
    base_url, clean_loc, is_remote = resolve_indeed_domain_and_location(location)
    search_url = f"{base_url}/jobs"

    session = requests.Session()
    jobs = []
    start = 0

    while len(jobs) < max_jobs:
        params = {"q": keywords, "start": start}
        if clean_loc:
            params["l"] = clean_loc
        if is_remote:
            params["sc"] = "0kf:attr(DSQF7);"
            if not clean_loc:
                params["l"] = "Remote"

        loc_desc = clean_loc or ("Remote" if is_remote else "all regions")
        print(f"Fetching Indeed ({base_url}) page start={start} for '{keywords}' in '{loc_desc}'...")
        try:
            html_text = _fetch_html(session, search_url, params=params)
        except Exception as exc:
            print(f"  Indeed fetch stopped: {exc}")
            break

        page_jobs = _parse_search_page(html_text, base_url=base_url)
        if not page_jobs:
            print("  No more job cards found on page.")
            break

        for pj in page_jobs:
            if len(jobs) >= max_jobs:
                break
            if not any(j["job_id"] == pj["job_id"] for j in jobs):
                jobs.append(pj)

        start += 10
        if len(jobs) >= max_jobs:
            break
        _polite_sleep(delay_range)

    return base_url, jobs[:max_jobs]


def fetch_job_details(job_id: str, session: requests.Session, base_url: str = "https://www.indeed.com", delay_range=(1.5, 3.0)) -> dict:
    url = f"{base_url}/viewjob?jk={job_id}"
    try:
        html_text = _fetch_html(session, url)
        return _parse_job_detail(html_text)
    except Exception as exc:
        print(f"  Failed to fetch detail for {job_id}: {exc}")
        return {"description": None, "employment_type": None, "location": None}


def scrape(keywords: str, location: str = "", max_jobs: int = 25, delay_range=(1.5, 3.5)) -> list[dict]:
    """Scrape Indeed postings matching keywords and location.

    Returns a list of dicts conforming to src/scraper/schema.JOB_RECORD_FIELDS.
    """
    try:
        from ..utils import extract_experience_from_text
    except Exception:
        try:
            from utils import extract_experience_from_text
        except Exception:
            from src.utils import extract_experience_from_text

    base_url, clean_loc, is_remote = resolve_indeed_domain_and_location(location)
    loc_desc = clean_loc or ("Remote" if is_remote else "All regions")
    print(f"Scraping Indeed ({base_url}) for '{keywords}' in '{loc_desc}' (target: {max_jobs} jobs)...")
    _, search_results = search_jobs(keywords, location=location, max_jobs=max_jobs, delay_range=delay_range)
    print(f"Found {len(search_results)} job cards. Fetching job descriptions...")

    session = requests.Session()
    records = []

    for i, job in enumerate(search_results, 1):
        rec = empty_job_record()
        rec.update(job)
        rec["scraped_at"] = datetime.now(timezone.utc).isoformat()

        details = fetch_job_details(job["job_id"], session, base_url=base_url, delay_range=delay_range)
        for k, v in details.items():
            if v:
                rec[k] = v

        if rec.get("description"):
            rec["required_experience"] = extract_experience_from_text(rec["description"])

        records.append(rec)
        print(f"  [{i}/{len(search_results)}] {rec.get('title')} @ {rec.get('company_name')} ({rec.get('location') or 'N/A'})")
        _polite_sleep(delay_range)

    return records
    try:
        from ..utils import extract_experience_from_text
    except Exception:
        try:
            from utils import extract_experience_from_text
        except Exception:
            from src.utils import extract_experience_from_text

    print(f"Scraping Indeed for '{keywords}' in '{location or 'Any location'}' (target: {max_jobs} jobs)...")
    search_results = search_jobs(keywords, location=location, max_jobs=max_jobs, delay_range=delay_range)
    print(f"Found {len(search_results)} job cards. Fetching job descriptions...")

    session = requests.Session()
    records = []

    for i, job in enumerate(search_results, 1):
        rec = empty_job_record()
        rec.update(job)
        rec["scraped_at"] = datetime.now(timezone.utc).isoformat()

        details = fetch_job_details(job["job_id"], session, delay_range=delay_range)
        for k, v in details.items():
            if v:
                rec[k] = v

        if rec.get("description"):
            rec["required_experience"] = extract_experience_from_text(rec["description"])

        records.append(rec)
        print(f"  [{i}/{len(search_results)}] {rec.get('title')} @ {rec.get('company_name')} ({rec.get('location') or 'N/A'})")
        _polite_sleep(delay_range)

    return records


def _cli():
    parser = argparse.ArgumentParser(description="Scrape Indeed job postings.")
    parser.add_argument("--keywords", required=True)
    parser.add_argument("--location", default="")
    parser.add_argument("--max-jobs", type=int, default=25)
    parser.add_argument("--out", default=None, help="Excel output path")
    args = parser.parse_args()

    records = scrape(keywords=args.keywords, location=args.location, max_jobs=args.max_jobs)

    if not records:
        print("No Indeed jobs scraped.")
        return

    import pandas as pd

    df = pd.DataFrame(records)
    out_path = Path(args.out) if args.out else Path(__file__).resolve().parents[2] / "data" / "scraped" / f"indeed_{quote(args.keywords)[:30]}.xlsx"
    out_path.parent.mkdir(parents=True, exist_ok=True)
    df.to_excel(out_path, index=False)
    print(f"\nWrote {len(df)} Indeed records to {out_path}")


if __name__ == "__main__":
    _cli()
