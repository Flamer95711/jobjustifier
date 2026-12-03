"""Scrapes jobs from Greenhouse ATS job boards.

Greenhouse is used by hundreds of premier tech companies (e.g. Anthropic, Stripe,
Figma, Databricks, Cloudflare, Airbnb, GitLab, Coinbase, etc.).
This scraper queries public Greenhouse job boards and APIs, parses the full job
content, extracts seniority/experience, and formats records per
src/scraper/schema.py.

Usage:
    python3 -m src.scraper.greenhouse_scraper --keywords "python" --location "Remote" --max-jobs 25
    python3 -m src.scraper.greenhouse_scraper --keywords "engineer" --company "stripe" --max-jobs 15
"""

import argparse
import html
import random
import re
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import quote

import requests
from bs4 import BeautifulSoup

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

# Rich curated list of top tech companies using Greenhouse
DEFAULT_BOARDS = [
    "anthropic",
    "stripe",
    "figma",
    "databricks",
    "cloudflare",
    "gitlab",
    "airbnb",
    "pinterest",
    "reddit",
    "coinbase",
    "lyft",
    "elastic",
    "mongodb",
    "datadog",
    "canonical",
    "brex",
    "affirm",
    "robinhood",
    "instacart",
    "gusto",
    "twitch",
    "dropbox",
    "discord",
]

API_BOARD_JOBS_URL = "https://boards-api.greenhouse.io/v1/boards/{board}/jobs"
API_SINGLE_JOB_URL = "https://boards-api.greenhouse.io/v1/boards/{board}/jobs/{job_id}"
HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 "
        "(KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36"
    ),
    "Accept": "application/json, text/html, */*",
}

SENIOR_TITLE_REGEX = re.compile(
    r"\b(senior|sr\.?|staff|principal|lead|director|head\s+of|vp|vice\s+president|manager|architect|distinguished|chief)\b",
    re.IGNORECASE,
)
ENTRY_TITLE_REGEX = re.compile(
    r"\b(junior|jr\.?|entry|associate|intern|internship|graduate|university|trainee|apprentice|new\s+grad|co-op|level\s+1|level\s+i|\bi\b)\b",
    re.IGNORECASE,
)
INTERN_TITLE_REGEX = re.compile(
    r"\b(intern|internship|co-op|fellow|student|trainee)\b",
    re.IGNORECASE,
)


def parse_min_experience_years(exp_str: str) -> int | None:
    if not exp_str:
        return None
    raw = str(exp_str).lower()
    m_range = re.search(r"\b(\d+)\s*(?:-|to)\s*(\d+)", raw)
    if m_range:
        return int(m_range.group(1))
    m_single = re.search(r"\b(\d+)\s*\+?", raw)
    if m_single:
        return int(m_single.group(1))
    if any(k in raw for k in ["intern", "entry", "associate"]):
        return 0
    if any(k in raw for k in ["senior", "mid-senior", "lead", "director"]):
        return 5
    return None


def is_experience_compatible(exp_str: str | None, exp_level: str | None = None, exp_years: int | None = None) -> bool:
    min_req_years = parse_min_experience_years(exp_str)
    lvl = (exp_level or "").strip().lower()

    if lvl == "internship":
        if min_req_years is not None and min_req_years > 1:
            return False
        return True

    if lvl == "entry" or (exp_years is not None and exp_years <= 2):
        # Strict rejection for entry-level if text explicitly demands > 2 years
        if min_req_years is not None and min_req_years > 2:
            return False
        return True

    if lvl == "associate":
        if min_req_years is not None and min_req_years > 3:
            return False
        return True

    if lvl == "mid-senior" or (exp_years is not None and exp_years >= 5):
        if min_req_years is not None and min_req_years < 3:
            return False
        return True

    if exp_years is not None and exp_years > 0:
        if min_req_years is not None and min_req_years > (exp_years + 1):
            return False
        return True

    return True


def _clean_html_content(raw_html: str) -> str:
    if not raw_html:
        return ""
    unescaped = html.unescape(raw_html)
    soup = BeautifulSoup(unescaped, "html.parser")
    for br in soup.find_all(["br", "p", "div", "li"]):
        br.append("\n")
    return "\n".join(line.strip() for line in soup.get_text().splitlines() if line.strip())


def _match_relevance(job_item: dict, keywords: str, location: str, exp_level: str | None = None, exp_years: int | None = None) -> int:
    """Relevance score (-1 means no match/rejected, 0=best title match, 1=entry title, 2=dept)."""
    title = (job_item.get("title") or "").lower()
    loc_name = ((job_item.get("location") or {}).get("name") or "").lower()
    offices = " ".join(o.get("name", "") for o in job_item.get("offices", [])).lower()
    departments = " ".join(d.get("name", "") for d in job_item.get("departments", [])).lower()

    # Seniority Title Filtering
    lvl = (exp_level or "").strip().lower()
    is_senior = bool(SENIOR_TITLE_REGEX.search(title))
    is_intern = bool(INTERN_TITLE_REGEX.search(title))
    is_entry = bool(ENTRY_TITLE_REGEX.search(title))

    if lvl == "entry" or (exp_years is not None and exp_years <= 2):
        if is_senior:
            return -1  # Strictly reject Senior, Staff, Lead, Manager titles
    elif lvl == "internship":
        if is_senior or not is_intern:
            return -1
    elif lvl == "mid-senior" or (exp_years is not None and exp_years >= 5):
        if is_intern:
            return -1

    # Location check
    if location and location.strip():
        loc_query = location.strip().lower()
        if loc_query not in loc_name and loc_query not in offices:
            return -1

    # Keywords check
    if keywords and keywords.strip():
        terms = [t for t in keywords.strip().lower().split() if len(t) > 1]
        if not terms:
            return 0 if (is_entry or not is_senior) else 1
        if all(term in title for term in terms):
            return 0 if is_entry else 1
        if all(term in f"{title} {departments}" for term in terms):
            return 2
        return -1

    return 0 if (is_entry or not is_senior) else 1


def fetch_board_jobs(board_token: str, session: requests.Session = None, timeout: int = 10) -> tuple[str, list]:
    sess = session or requests.Session()
    url = API_BOARD_JOBS_URL.format(board=quote(board_token.strip().lower()))
    try:
        resp = sess.get(url, headers=HEADERS, timeout=timeout)
        if resp.status_code == 200:
            data = resp.json()
            jobs = data.get("jobs", [])
            company_name = board_token.capitalize()
            if jobs and jobs[0].get("company_name"):
                company_name = jobs[0]["company_name"]
            return company_name, jobs
    except Exception as exc:
        print(f"  Warning: failed to query Greenhouse board '{board_token}': {exc}")
    return board_token.capitalize(), []


def fetch_job_detail(board_token: str, job_id: str, session: requests.Session = None, timeout: int = 10) -> dict:
    sess = session or requests.Session()
    url = API_SINGLE_JOB_URL.format(board=quote(board_token.strip().lower()), job_id=job_id)
    try:
        resp = sess.get(url, headers=HEADERS, timeout=timeout)
        if resp.status_code == 200:
            return resp.json()
    except Exception:
        pass
    return {}


def scrape(
    keywords: str = "",
    location: str = "",
    experience_level: str | None = None,
    experience_years: int | None = None,
    max_jobs: int = 25,
    companies: list[str] | str | None = None,
    delay_range: tuple[float, float] = (0.3, 0.8),
) -> list[dict]:
    """Scrape Greenhouse postings matching keywords, location, and seniority/experience."""
    # Robust utils import
    try:
        from ..utils import extract_experience_from_text
    except Exception:
        try:
            from utils import extract_experience_from_text
        except Exception:
            from src.utils import extract_experience_from_text

    session = requests.Session()
    records = []

    req_level = (experience_level or "").strip().lower()
    req_years = int(experience_years) if experience_years is not None and str(experience_years).isdigit() else None

    raw_kw = (keywords or "").strip()
    if not req_level:
        if re.search(r"\b(?:entry[- ]level|junior|fresher|new grad)\b", raw_kw, re.I):
            req_level = "entry"
        elif re.search(r"\bintern(?:ship)?\b", raw_kw, re.I):
            req_level = "internship"
        elif re.search(r"\b(?:senior|lead|staff|principal)\b", raw_kw, re.I):
            req_level = "mid-senior"

    # Clean keywords for title search: strip seniority modifiers
    clean_kw = re.sub(r"\b(?:entry[- ]level|entry|junior|jr\.?|fresher|new grad)\b", "", raw_kw, flags=re.I)
    clean_kw = " ".join(clean_kw.split()).strip()

    # Determine which boards to check
    boards_to_check = []
    if companies:
        if isinstance(companies, str):
            boards_to_check = [c.strip().lower() for c in companies.split(",") if c.strip()]
        else:
            boards_to_check = [str(c).strip().lower() for c in companies if str(c).strip()]
    else:
        kw_clean = (clean_kw or raw_kw).lower()
        matched_board = next((b for b in DEFAULT_BOARDS if b == kw_clean or b in kw_clean.split()), None)
        if matched_board:
            boards_to_check = [matched_board]
        else:
            boards_to_check = list(DEFAULT_BOARDS)

    lvl_note = f" [level: {req_level}]" if req_level else (f" [{req_years} yrs]" if req_years is not None else "")
    print(f"Scanning {len(boards_to_check)} Greenhouse company boards for '{clean_kw or raw_kw}'{lvl_note}...")

    all_candidates = []

    for i, board in enumerate(boards_to_check, 1):
        company_name, jobs = fetch_board_jobs(board, session=session)

        for job in jobs:
            rel = _match_relevance(job, clean_kw, location, exp_level=req_level, exp_years=req_years)
            if rel < 0:
                continue

            all_candidates.append({
                "relevance": rel,
                "job": job,
                "company_name": company_name,
                "board": board,
            })

            if len([c for c in all_candidates if c["relevance"] == 0]) >= max_jobs * 3:
                break

        if len([c for c in all_candidates if c["relevance"] == 0]) >= max_jobs * 3:
            break

        time.sleep(random.uniform(*delay_range))

    # Sort candidates: direct matches first
    all_candidates.sort(key=lambda c: c["relevance"])

    for item in all_candidates:
        if len(records) >= max_jobs:
            break

        job = item["job"]
        company_name = item["company_name"]
        board = item["board"]
        job_id = str(job.get("id"))

        # Fetch detail with full content HTML
        detail_data = fetch_job_detail(board, job_id, session=session)
        raw_content = detail_data.get("content") or job.get("content") or ""
        text_desc = _clean_html_content(raw_content)

        extracted_exp = extract_experience_from_text(text_desc)

        # STRICT POST-FETCH EXPERIENCE CHECK:
        if not is_experience_compatible(extracted_exp, req_level, req_years):
            continue

        rec = empty_job_record()
        loc_data = job.get("location") or {}
        loc_str = loc_data.get("name") or ", ".join(o.get("name", "") for o in job.get("offices", []))
        dept_str = ", ".join(d.get("name", "") for d in job.get("departments", []))

        rec["job_id"] = f"gh_{board}_{job_id}"
        rec["title"] = job.get("title") or "Untitled Position"
        rec["company_name"] = company_name
        rec["location"] = loc_str or None
        rec["department"] = dept_str or None
        rec["source_url"] = job.get("absolute_url") or f"https://boards.greenhouse.io/{board}/jobs/{job_id}"
        rec["posted_date"] = job.get("updated_at")
        rec["scraped_at"] = datetime.now(timezone.utc).isoformat()
        rec["description"] = text_desc or None
        rec["employment_type"] = "Full-time"
        rec["required_experience"] = extracted_exp

        records.append(rec)
        print(f"  [{len(records)}/{max_jobs}] {rec['title']} @ {rec['company_name']} (Exp: {extracted_exp or 'N/A'})")

    return records


def _cli():
    parser = argparse.ArgumentParser(description="Scrape Greenhouse ATS job postings.")
    parser.add_argument("--keywords", default="")
    parser.add_argument("--location", default="")
    parser.add_argument("--experience-level", default=None, help="internship, entry, associate, mid-senior, director, executive")
    parser.add_argument("--experience-years", type=int, default=None, help="e.g. 1, 2, 5")
    parser.add_argument("--company", default=None, help="Specific company token (e.g. stripe, figma, anthropic)")
    parser.add_argument("--max-jobs", type=int, default=25)
    parser.add_argument("--out", default=None, help="Excel output path")
    args = parser.parse_args()

    records = scrape(
        keywords=args.keywords,
        location=args.location,
        experience_level=args.experience_level,
        experience_years=args.experience_years,
        max_jobs=args.max_jobs,
        companies=args.company,
    )

    if not records:
        print("No matching Greenhouse jobs found.")
        return

    import pandas as pd

    df = pd.DataFrame(records)
    out_path = Path(args.out) if args.out else Path(__file__).resolve().parents[2] / "data" / "scraped" / f"greenhouse_{quote(args.keywords or 'jobs')[:30]}.xlsx"
    out_path.parent.mkdir(parents=True, exist_ok=True)
    df.to_excel(out_path, index=False)
    print(f"\nWrote {len(df)} Greenhouse records to {out_path}")


if __name__ == "__main__":
    _cli()
