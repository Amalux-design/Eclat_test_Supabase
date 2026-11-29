/**
 * Éclat daily backup → Google Sheet: one tab per year (by booking date).
 * Paste into the backup sheet: Extensions → Apps Script. Fill in the three
 * values below, run backupNow() once (allow access), then run installDaily().
 *
 * Each booking has exactly one row, found by its id:
 *   new booking      → a row is added
 *   changed booking  → its row is updated
 *   date moved year  → its row moves to that year's tab
 *   deleted booking  → its row stays, with "Deleted on" filled in
 * Tabs are never cleared. A run that looks wrong (nothing came back, or far
 * fewer bookings than last time) stops before changing anything, and Google
 * emails the owner. Earlier states: File → Version history.
 */
const SUPABASE_URL = "PASTE-THE-PROJECT-URL";
const ANON_KEY = "PASTE-THE-ANON-KEY";
const BACKUP_SECRET = "PASTE-THE-SAME-SECRET-AS-IN-backup.sql";

const COLUMNS = [
  "date", "client_name", "client_phone", "alt_phone", "services", "event", "venue",
  "bridesmaids", "start_time", "ready_by", "status", "amount", "paid_amount",
  "payment_status", "own", "referrer", "team_notes", "private_notes",
  "created_at", "updated_at", "id", "rates", "deleted_on",
];
const NUMBERS = ["bridesmaids", "amount", "paid_amount"];
const ID = COLUMNS.indexOf("id");
const DATE = COLUMNS.indexOf("date");
const DELETED = COLUMNS.indexOf("deleted_on");
const STATUS_TAB = "Status";
const OLD_TAB = /^(Latest|Backup \d{4}-\d{2}-\d{2})$/;

function backupNow() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) throw new Error("Backup already running.");
  try {
    runBackup();
  } finally {
    lock.releaseLock();
  }
}

function runBackup() {
  if (!/^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(SUPABASE_URL)) {
    throw new Error("SUPABASE_URL must look like https://YOUR-ID.supabase.co (Project Settings → Data API → Project URL), not the dashboard address.");
  }
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const bookings = fetchAll();

  // Stop before touching anything if the export looks wrong.
  const before = previousCount(ss);
  if (bookings.length === 0 && before > 0) {
    throw new Error("Backup stopped: the database returned no bookings (last time " + before + "). Nothing was changed.");
  }
  if (before >= 10 && bookings.length < before * 0.5) {
    throw new Error("Backup stopped: only " + bookings.length + " bookings came back (last time " + before + "). Nothing was changed.");
  }

  const today = Utilities.formatDate(new Date(), "Asia/Kolkata", "yyyy-MM-dd");
  const fresh = {};
  bookings.forEach((b) => { fresh[b.id] = b; });

  // Every row already kept, from every year tab.
  const kept = {};
  yearTabs(ss).forEach((sh) => {
    const last = sh.getLastRow();
    if (last < 2) return;
    sh.getRange(2, 1, last - 1, COLUMNS.length).getValues().forEach((row) => {
      const id = String(row[ID]);
      if (id) kept[id] = row.map((v) => (v instanceof Date ? Utilities.formatDate(v, "Asia/Kolkata", "yyyy-MM-dd") : v));
    });
  });

  // One row per booking: current data, or a kept row marked as deleted.
  const byYear = {};
  const put = (row) => {
    const year = String(row[DATE]).slice(0, 4);
    const tab = /^\d{4}$/.test(year) ? year : "No date";
    (byYear[tab] = byYear[tab] || []).push(row);
  };
  let deleted = 0;
  Object.keys(fresh).forEach((id) => put(toRow(fresh[id])));
  Object.keys(kept).forEach((id) => {
    if (fresh[id]) return;
    const row = kept[id].slice();
    if (!row[DELETED]) row[DELETED] = today;
    deleted++;
    put(row);
  });

  Object.keys(byYear).forEach((year) => {
    const rows = byYear[year].sort((a, b) => (String(a[DATE]) + a[ID] < String(b[DATE]) + b[ID] ? -1 : 1));
    writeYear(ss, year, rows);
  });
  // Year tabs that no longer hold any booking keep only their header.
  yearTabs(ss).forEach((sh) => { if (!byYear[sh.getName()]) writeYear(ss, sh.getName(), []); });

  writeStatus(ss, bookings.length, deleted);
  // The old layout (Latest + dated copies) goes once the year tabs are written.
  ss.getSheets().filter((s) => OLD_TAB.test(s.getName())).forEach((s) => ss.deleteSheet(s));
}

/** All bookings, 1,000 per request. A booking seen twice while paging is kept once. */
function fetchAll() {
  const rows = [];
  for (;;) {
    const res = UrlFetchApp.fetch(SUPABASE_URL + "/rest/v1/rpc/backup_export?limit=1000&offset=" + rows.length, {
      method: "post",
      contentType: "application/json",
      headers: { apikey: ANON_KEY, Authorization: "Bearer " + ANON_KEY },
      payload: JSON.stringify({ p_secret: BACKUP_SECRET }),
      muteHttpExceptions: true,
    });
    if (res.getResponseCode() !== 200) {
      // The code says which setting is wrong: 401 key, 404 address or backup.sql not run, 400 password.
      throw new Error("Backup failed (HTTP " + res.getResponseCode() + "): " + (res.getContentText() || "no message").slice(0, 300));
    }
    const page = JSON.parse(res.getContentText());
    if (!page.length) break;
    Array.prototype.push.apply(rows, page);
    if (page.length < 1000) break;
  }
  const seen = {};
  return rows.filter((r) => (seen[r.id] ? false : (seen[r.id] = true)));
}

/** Text stays exactly as typed: "=…", "+91…", "3/2", "007" are never turned into formulas, dates or numbers. */
function toRow(b) {
  return COLUMNS.map((c) => {
    if (c === "deleted_on") return "";
    const v = b[c];
    if (v == null) return "";
    if (NUMBERS.indexOf(c) >= 0) return Number(v) || 0;
    return String(v);
  });
}

function yearTabs(ss) {
  return ss.getSheets().filter((s) => /^(\d{4}|No date)$/.test(s.getName()));
}

function writeYear(ss, name, rows) {
  let sh = ss.getSheetByName(name);
  if (!sh) {
    sh = ss.insertSheet(name);
    placeTab(ss, sh, name);
  }
  const need = rows.length + 1;
  if (sh.getMaxRows() < need) sh.insertRowsAfter(sh.getMaxRows(), need - sh.getMaxRows());
  if (sh.getMaxColumns() < COLUMNS.length) sh.insertColumnsAfter(sh.getMaxColumns(), COLUMNS.length - sh.getMaxColumns());
  // Text columns as plain text first, so nothing typed is re-read as a formula, date or number.
  COLUMNS.forEach((c, i) => {
    if (NUMBERS.indexOf(c) < 0) sh.getRange(1, i + 1, need, 1).setNumberFormat("@");
  });
  const values = [COLUMNS].concat(rows.map((r) => r.map((v) => (typeof v === "string" && /^[=+\-@]/.test(v) ? "'" + v : v))));
  sh.getRange(1, 1, values.length, COLUMNS.length).setValues(values);
  // Only after the new rows are written: blank any leftover rows below them.
  const last = sh.getLastRow();
  if (last > need) sh.getRange(need + 1, 1, last - need, COLUMNS.length).clearContent();
  sh.setFrozenRows(1);
  sh.getRange(1, 1, 1, COLUMNS.length).setFontWeight("bold");
}

/** Newest year first, Status at the very front. */
function placeTab(ss, sh, name) {
  const after = yearTabs(ss).filter((s) => s.getName() !== name && s.getName() > name).length;
  ss.setActiveSheet(sh);
  ss.moveActiveSheet(Math.min(ss.getNumSheets(), (ss.getSheetByName(STATUS_TAB) ? 2 : 1) + after));
}

function previousCount(ss) {
  const sh = ss.getSheetByName(STATUS_TAB);
  if (sh) return Number(sh.getRange("B2").getValue()) || 0;
  const latest = ss.getSheetByName("Latest");
  return latest ? Math.max(0, latest.getLastRow() - 1) : 0;
}

function writeStatus(ss, active, deleted) {
  let sh = ss.getSheetByName(STATUS_TAB);
  if (!sh) {
    sh = ss.insertSheet(STATUS_TAB);
    ss.setActiveSheet(sh);
    ss.moveActiveSheet(1);
  }
  sh.getRange(1, 1, 4, 2).setValues([
    ["Last backup", Utilities.formatDate(new Date(), "Asia/Kolkata", "d MMM yyyy, h:mm a")],
    ["Bookings", active],
    ["Deleted (kept, marked)", deleted],
    ["Layout", "One tab per year by booking date; one row per booking"],
  ]);
}

/** Run once: backs up every day around 2 am India time. */
function installDaily() {
  ScriptApp.getProjectTriggers().forEach((t) => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger("backupNow").timeBased().everyDays(1).atHour(2).inTimezone("Asia/Kolkata").create();
}
