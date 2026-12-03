"""Utility functions for experience parsing from job descriptions and Google Sheets export.
"""

import os
import re
from pathlib import Path
import pandas as pd
import requests

try:
    import gspread
except ImportError:
    gspread = None


WORD_TO_NUM = {
    "zero": "0", "one": "1", "two": "2", "three": "3", "four": "4",
    "five": "5", "six": "6", "seven": "7", "eight": "8", "nine": "9",
    "ten": "10", "twelve": "12", "fifteen": "15"
}


def extract_experience_from_text(text: str, fallback_seniority: str = None) -> str:
    """Parses required years of experience from job description using regex.
    
    Returns parsed experience string (e.g. '3-5 years', '5+ years', 'Entry level')
    or falls back to default_seniority / 'Not Specified'.
    """
    if not text or not isinstance(text, str):
        return fallback_seniority or "Not Specified"

    # Separate any glued letters and digits (e.g. 'Experience3+' -> 'Experience 3+')
    cleaned = re.sub(r'([a-zA-Z])(\d)', r'\1 \2', text)
    cleaned = re.sub(r'(\d)([a-zA-Z])', r'\1 \2', cleaned)
    text_clean = " ".join(cleaned.split())

    # Normalize number words to digits for robust matching
    normalized = text_clean
    for word, digit in WORD_TO_NUM.items():
        normalized = re.sub(rf'\b{word}\b', digit, normalized, flags=re.IGNORECASE)

    def _combine(parsed: str) -> str:
        if not fallback_seniority:
            return parsed
        fb_clean = fallback_seniority.strip()
        if fb_clean.lower() in parsed.lower() or parsed.lower() in fb_clean.lower():
            return parsed
        return f"{fb_clean} ({parsed})"

    # 1. Range of years (e.g. "3-5 years", "3 to 5 yrs", "1-2 years", "3 - 5 yrs")
    range_match = re.search(
        r'\b(\d+)\s*(?:-|–|—|to)\s*(\d+)\s*\+?\s*(?:years?|yrs?|yr)\b',
        normalized,
        re.IGNORECASE,
    )
    if range_match:
        min_yrs, max_yrs = range_match.group(1), range_match.group(2)
        return _combine(f"{min_yrs}-{max_yrs} years")

    # 2. Minimum or At least X years (e.g. "minimum 3 years", "min 2 yrs", "at least 5 yrs")
    min_match = re.search(
        r'\b(?:minimum|min\.?|at\s+least)\s+(?:of\s+)?(\d+)\s*(?:\+)?\s*(?:years?|yrs?|yr)\b',
        normalized,
        re.IGNORECASE,
    )
    if min_match:
        yrs = min_match.group(1)
        return _combine(f"{yrs}+ years")

    # 3. X+ years of experience (e.g. "5+ years", "3+ yrs", "5+yrs")
    plus_match = re.search(
        r'\b(\d+)\s*\+\s*(?:years?|yrs?|yr)\b',
        normalized,
        re.IGNORECASE,
    )
    if plus_match:
        yrs = plus_match.group(1)
        return _combine(f"{yrs}+ years")

    # 4. Explicit 'Experience: X years' or 'Experience required: X years'
    prefix_match = re.search(
        r'\b(?:experience|exp)(?:\s+required)?\s*[:\-]\s*(\d+)(?:\s*(?:-|–|—|to)\s*(\d+))?\s*(?:\+)?\s*(?:years?|yrs?|yr)\b',
        normalized,
        re.IGNORECASE,
    )
    if prefix_match:
        y1 = prefix_match.group(1)
        y2 = prefix_match.group(2)
        parsed = f"{y1}-{y2} years" if y2 else f"{y1}+ years"
        return _combine(parsed)

    # 5. Single number X years of experience (e.g. "3 years of experience", "2 years relevant experience")
    exact_match = re.search(
        r'\b(\d+)\s*(?:years?|yrs?|yr)\s*(?:of\s+)?(?:[\w-]+\s+){0,3}(?:experience|exp)\b',
        normalized,
        re.IGNORECASE,
    )
    if exact_match:
        yrs = exact_match.group(1)
        return _combine(f"{yrs} years")

    # 6. Entry level / Freshers / No prior experience
    entry_match = re.search(
        r'\b(?:entry\s*level|intern(?:ship)?|freshers?|new\s*grad(?:uate)?s?|no\s*(?:prior\s*)?experience(?:\s*required)?|0\s*(?:-|to)\s*1\s*(?:years?|yrs?))\b',
        normalized,
        re.IGNORECASE,
    )
    if entry_match:
        return _combine("0-1 years (Entry level)")

    return fallback_seniority or "Not Specified"


def update_google_sheet(sheet_url: str, df: pd.DataFrame, creds_path: str = None) -> bool:
    """Updates/appends DataFrame rows to Google Sheet.
    
    Supports:
    1. Google Apps Script Web App URL (NO API KEY required!).
    2. gspread Service Account URL (requires credentials.json).
    """
    if not sheet_url or not isinstance(sheet_url, str):
        return False

    headers = df.columns.tolist()
    rows = df.astype(str).values.tolist()

    # Method A: Web App Webhook (No API key / credentials needed!)
    if "script.google.com" in sheet_url:
        try:
            payload = {"headers": headers, "rows": rows}
            resp = requests.post(sheet_url, json=payload, timeout=15, allow_redirects=True)
            if resp.status_code == 200:
                if "accounts.google.com" in resp.url or "ServiceLogin" in resp.text:
                    print("[Google Sheets Error] Web App redirected to login. Redeploy Apps Script with 'Who has access: Anyone'.")
                    return False
                if "Page not found" in resp.text or "<title>Page not found</title>" in resp.text:
                    print("[Google Sheets Error] Web App URL not found (404). Check deployment ID in GOOGLE_SHEET_URL.")
                    return False
                print(f"\n[Google Sheets] Successfully posted {len(df)} rows to Google Sheet Web App.")
                return True
            print(f"[Google Sheets Error] Web App returned status {resp.status_code}: {resp.text}")
            return False
        except Exception as exc:
            print(f"[Google Sheets Error] Web App request failed: {exc}")
            return False

    # Method B: gspread Service Account
    if gspread is None:
        print("gspread module not available.")
        return False

    root_dir = Path(__file__).resolve().parent.parent
    creds_file = creds_path or os.getenv("GOOGLE_APPLICATION_CREDENTIALS") or str(root_dir / "credentials.json")

    try:
        if os.path.exists(creds_file):
            gc = gspread.service_account(filename=creds_file)
        elif os.getenv("GOOGLE_CREDENTIALS_JSON"):
            import json
            creds_data = json.loads(os.getenv("GOOGLE_CREDENTIALS_JSON"))
            gc = gspread.service_account_from_dict(creds_data)
        else:
            print(
                f"\n[Google Sheets] Note: No API key / credentials required if you use Google Apps Script Web App URL.\n"
                "Or place `credentials.json` in project root for gspread."
            )
            return False

        sheet = gc.open_by_url(sheet_url)
        worksheet = sheet.get_worksheet(0)

        existing_rows = worksheet.get_all_values()
        if not existing_rows:
            worksheet.append_row(headers)

        worksheet.append_rows(rows)
        print(f"\n[Google Sheets] Successfully appended {len(df)} rows to Google Sheet: {sheet.title}")
        return True

    except Exception as exc:
        print(f"[Google Sheets Error] Could not update Google Sheet: {exc}")
        return False
