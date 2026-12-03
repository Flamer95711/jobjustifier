/**
 * Google Apps Script for Job Posting Fraud Detector
 *
 * HOW TO DEPLOY:
 * 1. Open your target Google Spreadsheet in your web browser.
 * 2. In the top menu, go to: Extensions -> Apps Script.
 * 3. Delete any default code in Code.gs, paste this entire file, and save (Ctrl+S).
 * 4. Click the blue "Deploy" button (top right) -> select "New deployment".
 * 5. Click the gear icon (Select type) -> select "Web app".
 * 6. Set:
 *    - Description: "Job Scraper Webhook"
 *    - Execute as: "Me"
 *    - Who has access: "Anyone"  <-- CRITICAL: MUST be "Anyone" so the app can post to it!
 * 7. Click "Deploy".
 * 8. Review permissions and authorize your Google account.
 * 9. Copy the generated Web app URL (ends with "/exec").
 * 10. Paste this URL into your `.env` file:
 *     GOOGLE_SHEET_URL=https://script.google.com/macros/s/YOUR_DEPLOYMENT_ID/exec
 */

function doPost(e) {
  var lock = LockService.getScriptLock();
  // Wait up to 15 seconds for lock in case of concurrent requests
  if (!lock.tryLock(15000)) {
    return ContentService.createTextOutput(JSON.stringify({
      status: "error",
      message: "Server is busy, try again"
    })).setMimeType(ContentService.MimeType.JSON);
  }

  try {
    if (!e || !e.postData || !e.postData.contents) {
      return ContentService.createTextOutput(JSON.stringify({
        status: "error",
        message: "No POST body received"
      })).setMimeType(ContentService.MimeType.JSON);
    }

    var payload = JSON.parse(e.postData.contents);
    var headers = payload.headers || [];
    var rows = payload.rows || [];

    var doc = SpreadsheetApp.getActiveSpreadsheet();
    var sheet = doc.getActiveSheet();

    // If sheet is empty, write header row with formatting
    if (sheet.getLastRow() === 0 && headers.length > 0) {
      sheet.appendRow(headers);
      var headerRange = sheet.getRange(1, 1, 1, headers.length);
      headerRange.setFontWeight("bold");
      headerRange.setBackground("#3860F2");
      headerRange.setFontColor("#FFFFFF");
      sheet.setFrozenRows(1);
      for (var col = 1; col <= headers.length; col++) {
        sheet.autoResizeColumn(col);
      }
    }

    // Append rows
    if (rows.length > 0) {
      var startRow = sheet.getLastRow() + 1;
      sheet.getRange(startRow, 1, rows.length, rows[0].length).setValues(rows);
    }

    return ContentService.createTextOutput(JSON.stringify({
      status: "success",
      rowsAppended: rows.length
    })).setMimeType(ContentService.MimeType.JSON);

  } catch (err) {
    return ContentService.createTextOutput(JSON.stringify({
      status: "error",
      message: err.toString()
    })).setMimeType(ContentService.MimeType.JSON);

  } finally {
    lock.releaseLock();
  }
}

function doGet(e) {
  return ContentService.createTextOutput(JSON.stringify({
    status: "ok",
    message: "Google Apps Script Web App for Job Scraper is active and ready."
  })).setMimeType(ContentService.MimeType.JSON);
}
