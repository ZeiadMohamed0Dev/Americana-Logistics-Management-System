/*
 * Americana Logistics Workspace V6 — frontend.
 * All authentication, authorisation and data live on the server (SQLite + RBAC).
 * This file only renders what the server says the signed-in user may do; the backend re-checks every request.
 */
const $ = id => document.getElementById(id);
const LEGACY_KEYS = { records: "americana_records_v3", imported: "americana_records_imported_v6" };
const ADMIN_PERMS = ["users.manage", "permissions.manage", "sessions.manage", "audit.view", "settings.manage", "workspace.restart", "workspace.shutdown"];
const PAGE_PERM = { home: "home.view", entry: "entry.view", export: "export.csv" };

let me = null;            // { user, permissions }
let records = [];
let summary = { total: 0, due: 0, lines: 0, recent: [] };
let editingId = null;
let toastTimer = null, lockTimer = null, pollTimer = null, lockUntil = 0;
let permState = null;     // current state of the permission editor
let usersCache = { users: [], roles: [] };

const can = code => !!me && me.permissions.includes(code);
const canAny = codes => codes.some(can);
const isAdmin = () => !!me && me.user.roles.includes("admin");
const canOpen = page => page === "admin" ? canAny(ADMIN_PERMS) : can(PAGE_PERM[page]);

/* ---------- helpers ---------- */
function escapeHTML(v) { return String(v ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])); }
function toast(message) { const el = $("toast"); el.textContent = message; el.classList.add("show"); clearTimeout(toastTimer); toastTimer = setTimeout(() => el.classList.remove("show"), 3200); }
function formatDate(value) { if (!value) return "—"; const p = value.split("-"); return p.length === 3 ? `${p[2]}/${p[1]}/${p[0]}` : value; }
function formatDateTime(iso) { if (!iso) return "—"; const d = new Date(iso); return isNaN(d) ? iso : d.toLocaleString([], { dateStyle: "short", timeStyle: "short" }); }
const cell = v => `<td>${escapeHTML(v || "—")}</td>`;
function showView(which) { $("loginView").classList.toggle("hidden", which !== "login"); $("appView").classList.toggle("hidden", which !== "app"); $("shutdownView").classList.toggle("hidden", which !== "shutdown"); }

class ApiError extends Error { constructor(status, data) { super(data?.error || "Request failed"); this.status = status; this.data = data || {}; } }
async function api(path, { method = "GET", body } = {}) {
  let res;
  try {
    res = await fetch(path, { method, credentials: "same-origin", headers: { "Content-Type": "application/json", "X-Requested-With": "americana" }, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch { throw new ApiError(0, { error: "Cannot reach the server. Check your connection." }); }
  let data = null; try { data = await res.json(); } catch { /* non-JSON */ }
  if (res.status === 401 && me && data?.code === "SESSION") { sessionLost("Your session has ended or been revoked. Please sign in again."); }
  if (res.status === 503 && data?.code === "OFFLINE" && me) { showShutdown(); }
  if (!res.ok) throw new ApiError(res.status, data);
  return data;
}
const guard = fn => async (...a) => { try { return await fn(...a); } catch (e) { if (e instanceof ApiError) { if (e.status !== 401 && e.status !== 503) toast(e.message); } else { console.error(e); toast("Something went wrong."); } } };

/* ---------- session / views ---------- */
function stopPolling() { clearInterval(pollTimer); pollTimer = null; }
function sessionLost(message) { stopPolling(); me = null; showView("login"); $("loginForm").reset(); $("loginError").textContent = message || ""; $("jobError").textContent = ""; closeDialog(); }
function showShutdown() { stopPolling(); me = null; showView("shutdown"); $("recoveryForm").classList.add("hidden"); $("showRecoveryBtn").classList.remove("hidden"); }
async function logout(message) { try { await api("/api/auth/logout", { method: "POST", body: {} }); } catch { /* ignore */ } sessionLost(message); }

function startPolling() {
  stopPolling();
  pollTimer = setInterval(async () => {
    if (!me) return;
    try {
      const r = await api("/api/auth/me");
      if (JSON.stringify([...r.permissions].sort()) !== JSON.stringify([...me.permissions].sort())) {
        me = { user: r.user, permissions: r.permissions }; applyPermissions(); toast("Your permissions were updated by an administrator.");
        const active = document.querySelector(".page.active-page")?.id.replace("Page", "");
        if (!active || !canOpen(active)) navigate(firstAllowedPage());
      }
    } catch { /* api() already handled 401/503 */ }
  }, 5000);
}

/* ---------- login ---------- */
function startLockCountdown() {
  $("lockModal").classList.remove("hidden");
  const tick = () => {
    const seconds = Math.max(0, Math.ceil((lockUntil - Date.now()) / 1000));
    $("countdown").textContent = seconds;
    if (seconds <= 0) { clearInterval(lockTimer); lockTimer = null; $("lockModal").classList.add("hidden"); $("loginError").textContent = ""; $("password").value = ""; }
  };
  tick(); clearInterval(lockTimer); lockTimer = setInterval(tick, 200);
}
async function doLogin(path, payload, errorEl) {
  try {
    const r = await api(path, { method: "POST", body: payload });
    me = { user: r.user, permissions: r.permissions };
    await showApp();
    return true;
  } catch (e) {
    if (!(e instanceof ApiError)) throw e;
    if (e.status === 429) { lockUntil = Date.now() + (e.data.retryAfterMs || 10000); startLockCountdown(); }
    else if (e.status === 503 && e.data.code === "OFFLINE" && path.endsWith("/login")) showShutdown();
    else if (e.status === 401 && e.data.attemptsRemaining !== undefined) errorEl.textContent = `Incorrect login details. ${e.data.attemptsRemaining} attempt(s) remaining.`;
    else errorEl.textContent = e.message;
    return false;
  }
}
$("loginForm").addEventListener("submit", async e => {
  e.preventDefault();
  if (Date.now() < lockUntil) { startLockCountdown(); return; }
  $("jobError").textContent = ""; $("loginError").textContent = "";
  await doLogin("/api/auth/login", { username: $("username").value, password: $("password").value, jobTitle: $("jobTitle").value }, $("loginError"));
});
$("togglePassword").addEventListener("click", () => { const input = $("password"); const show = input.type === "password"; input.type = show ? "text" : "password"; $("togglePassword").textContent = show ? "Hide" : "Show"; });
$("logoutBtn").addEventListener("click", () => logout());

/* ---------- permissions -> UI ---------- */
function firstAllowedPage() { return ["home", "entry", "export", "admin"].find(canOpen) || "home"; }
function applyPermissions() {
  document.querySelectorAll("[data-perm]").forEach(el => { if (el.id !== "recordForm") el.classList.toggle("hidden", !can(el.dataset.perm)); });
  document.querySelectorAll("[data-perm-any]").forEach(el => el.classList.toggle("hidden", !canAny(el.dataset.permAny.split(" "))));
  document.querySelectorAll("[data-go]").forEach(el => { const p = el.dataset.go; if (PAGE_PERM[p] && !can(PAGE_PERM[p])) el.classList.add("hidden"); });
  $("recordForm").classList.toggle("hidden", !(can("records.add") || (editingId && can("records.edit"))));
  const actionsOn = can("records.edit") || can("records.delete");
  document.querySelectorAll(".action-column").forEach(el => el.classList.toggle("hidden", !actionsOn));
  $("roleBadge").textContent = isAdmin() ? "ADMIN" : (me.user.roles[0] || "USER").toUpperCase();
  $("roleLabel").textContent = isAdmin() ? "Administrator session" : "User session";
}

async function showApp() {
  showView("app");
  const u = me.user, first = (u.displayName || u.username).split(/\s|@/)[0];
  $("userDisplay").textContent = u.displayName || u.username; $("welcomeName").textContent = first;
  $("jobDisplay").textContent = u.jobTitle; $("avatar").textContent = first.charAt(0).toUpperCase();
  applyPermissions(); startPolling();
  navigate(firstAllowedPage());
  checkLegacyRecords();
}

/* ---------- navigation ---------- */
document.querySelectorAll("[data-page]").forEach(b => b.addEventListener("click", () => navigate(b.dataset.page)));
document.querySelectorAll("[data-go]").forEach(b => b.addEventListener("click", () => navigate(b.dataset.go)));
async function navigate(page) {
  if (!canOpen(page)) { toast(page === "admin" ? "Administrator access only." : "This section is not enabled for your account."); return; }
  document.querySelectorAll(".page").forEach(p => p.classList.remove("active-page"));
  $(`${page}Page`).classList.add("active-page");
  document.querySelectorAll(".nav-item[data-page]").forEach(b => b.classList.toggle("active", b.dataset.page === page));
  $("breadcrumbCurrent").textContent = ({ home: "Overview", entry: "Data Entry", export: "Export to Sheet", admin: "Admin Settings" })[page];
  window.scrollTo({ top: 0, behavior: "smooth" });
  applyPermissions();
  await guard(loadPage)(page);
}
async function loadPage(page) {
  if (page === "home") { summary = await api("/api/summary"); renderHome(); }
  else if (page === "entry" || page === "export") {
    if (can("records.view") || can("export.csv")) records = (await api("/api/records")).records; else records = [];
    renderEntry(); renderExport();
  } else if (page === "admin") await loadAdmin();
}

/* ---------- records ---------- */
function renderHome() {
  $("totalRecords").textContent = summary.total; $("dueRecords").textContent = summary.due; $("shippingLines").textContent = summary.lines;
  $("recentTableBody").innerHTML = summary.recent.length
    ? summary.recent.map(r => `<tr>${cell(r.invoiceNo)}${cell(formatDate(r.loadingDate))}${cell(r.shippingLine)}${cell(r.polPod)}${cell(formatDate(r.dueDate))}</tr>`).join("")
    : `<tr><td colspan="5" class="empty-state">No records yet. Add your first record to get started.</td></tr>`;
}
function renderEntry() {
  $("entryCount").textContent = records.length;
  const body = $("entryTableBody"); const actionsOn = can("records.edit") || can("records.delete");
  if (!can("records.view")) { body.innerHTML = `<tr><td colspan="9" class="empty-state">Viewing saved records is not enabled for your account.</td></tr>`; return; }
  if (!records.length) { body.innerHTML = `<tr><td colspan="9" class="empty-state">No saved records yet.</td></tr>`; return; }
  body.innerHTML = records.map(r => `<tr>${cell(formatDate(r.loadingDate))}${cell(r.shippingLine)}${cell(r.oracle)}${cell(r.polPod)}${cell(r.invoiceNo)}${cell(formatDate(r.invoiceDate))}${cell(formatDate(r.dueDate))}${cell(r.description)}<td class="${actionsOn ? "" : "hidden"}">${can("records.edit") ? `<button class="edit-btn" data-edit="${escapeHTML(r.id)}">Edit</button>` : ""}${can("records.delete") ? `<button class="delete-btn" data-delete="${escapeHTML(r.id)}">Delete</button>` : ""}${actionsOn ? "" : "—"}</td></tr>`).join("");
  body.querySelectorAll("[data-edit]").forEach(b => b.addEventListener("click", () => startEdit(b.dataset.edit)));
  body.querySelectorAll("[data-delete]").forEach(b => b.addEventListener("click", guard(async () => {
    if (!confirm("Delete this record?")) return;
    await api(`/api/records/${encodeURIComponent(b.dataset.delete)}`, { method: "DELETE" });
    if (editingId === b.dataset.delete) cancelEdit();
    await loadPage("entry"); toast("Record deleted.");
  })));
}
let sortState = { key: null, dir: 1 };
function viewRecords() {
  const query = $("searchRecords").value.trim().toLowerCase();
  const list = records.filter(r => !query || [...Object.values(r), formatDate(r.loadingDate), formatDate(r.invoiceDate), formatDate(r.dueDate)].some(v => String(v ?? "").toLowerCase().includes(query)));
  if (sortState.key) {
    const k = sortState.key, d = sortState.dir;
    list.sort((x, y) => { const a = x[k] || "", b = y[k] || ""; if (!a && b) return 1; if (a && !b) return -1; return d * String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: "base" }); });
  }
  return list;
}
document.addEventListener("click", e => {
  const th = e.target.closest("#exportHead th[data-sort]"); if (!th) return;
  const k = th.dataset.sort; sortState = sortState.key === k ? { key: k, dir: -sortState.dir } : { key: k, dir: 1 }; renderExport();
});
function renderExport() {
  const query = $("searchRecords").value.trim().toLowerCase();
  const filtered = viewRecords();
  document.querySelectorAll("#exportHead th[data-sort]").forEach(th => { th.classList.toggle("sorted-asc", sortState.key === th.dataset.sort && sortState.dir === 1); th.classList.toggle("sorted-desc", sortState.key === th.dataset.sort && sortState.dir === -1); });
  $("exportCount").textContent = records.length; $("tableSummary").textContent = `Showing ${filtered.length} of ${records.length} records`;
  $("exportDescription").textContent = query ? `Search results for “${query}”` : "All saved shipment records";
  $("exportTableBody").innerHTML = filtered.length
    ? filtered.map(r => `<tr>${cell(formatDate(r.loadingDate))}${cell(r.shippingLine)}${cell(r.oracle)}${cell(r.polPod)}${cell(r.invoiceNo)}${cell(formatDate(r.invoiceDate))}${cell(formatDate(r.dueDate))}${cell(r.description)}</tr>`).join("")
    : `<tr><td colspan="8" class="empty-state">${records.length ? "No matching records found." : "No records available yet."}</td></tr>`;
}
const FIELDS = ["loadingDate", "shippingLine", "oracle", "polPod", "invoiceNo", "invoiceDate", "dueDate", "description"];
function startEdit(id) {
  const r = records.find(x => x.id === id); if (!r) return;
  editingId = id; FIELDS.forEach(f => { $(f).value = r[f] || ""; });
  $("editBanner").classList.remove("hidden"); $("cancelEditBtn").classList.remove("hidden"); $("saveRecordBtn").textContent = "Update record →";
  applyPermissions(); $("recordForm").scrollIntoView({ behavior: "smooth", block: "center" });
}
function cancelEdit() { editingId = null; $("recordForm").reset(); $("editBanner").classList.add("hidden"); $("cancelEditBtn").classList.add("hidden"); $("saveRecordBtn").textContent = "Save record →"; applyPermissions(); }
$("cancelEditBtn").addEventListener("click", cancelEdit);
$("recordForm").addEventListener("reset", () => { if (editingId) setTimeout(cancelEdit, 0); });
$("recordForm").addEventListener("submit", guard(async e => {
  e.preventDefault();
  const payload = Object.fromEntries(FIELDS.map(f => [f, $(f).value.trim()]));
  if (editingId) { await api(`/api/records/${encodeURIComponent(editingId)}`, { method: "PUT", body: payload }); cancelEdit(); toast("Record updated successfully."); }
  else { await api("/api/records", { method: "POST", body: payload }); $("recordForm").reset(); toast("Record saved successfully."); }
  await loadPage("entry");
}));
$("searchRecords").addEventListener("input", renderExport);
$("clearRecordsBtn").addEventListener("click", () => openDialog({
  title: "Clear all records", note: "This hides every saved record from the workspace for all users. Type DELETE ALL to confirm.",
  fields: [{ name: "confirm", label: "Confirmation", placeholder: "DELETE ALL" }], submitLabel: "Clear all records",
  onSubmit: async v => { const r = await api("/api/records/clear", { method: "POST", body: { confirm: v.confirm } }); await loadPage("entry"); toast(`${r.cleared} record(s) cleared.`); },
}));
const csvCell = v => { let s = String(v ?? ""); if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; return `"${s.replace(/"/g, '""')}"`; };
$("exportBtn").addEventListener("click", guard(async () => {
  const rows = viewRecords();
  if (!rows.length) { toast(records.length ? "No records match the current search." : "There are no records to export."); return; }
  const head = ["Loading Date", "Shipping Line", "Oracle", "POL-POD", "Invoice No.", "Invoice Date", "Due Date", "Description"];
  const csv = "\uFEFF" + [head.map(csvCell).join(","), ...rows.map(r => FIELDS.map(f => csvCell(r[f])).join(","))].join("\r\n");
  await api("/api/records/export-log", { method: "POST", body: { count: rows.length } });
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8" }); const url = URL.createObjectURL(blob);
  const a = document.createElement("a"); a.href = url; a.download = `Americana_Logistics_${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.appendChild(a); a.click(); a.remove(); URL.revokeObjectURL(url); toast(`CSV exported: ${rows.length} record(s)${rows.length < records.length ? " (current search/sort view)" : ""}.`);
}));

/* ---------- one-time import of records saved by the old browser-only version ---------- */
function legacyRecords() { try { const v = JSON.parse(localStorage.getItem(LEGACY_KEYS.records) || "[]"); return Array.isArray(v) ? v : []; } catch { return []; } }
function checkLegacyRecords() {
  const n = legacyRecords().length;
  const show = n > 0 && can("records.add") && !localStorage.getItem(LEGACY_KEYS.imported);
  $("importBanner").classList.toggle("hidden", !show);
  if (show) $("importText").textContent = `${n} record(s) saved by the previous browser-only version were found. Import them into the database (the originals stay untouched in this browser).`;
}
$("importBtn").addEventListener("click", guard(async () => {
  const r = await api("/api/records/import", { method: "POST", body: { records: legacyRecords() } });
  localStorage.setItem(LEGACY_KEYS.imported, new Date().toISOString());
  checkLegacyRecords(); await loadPage("entry"); toast(`Imported ${r.imported} record(s); ${r.skipped} skipped.`);
}));


/* ---------- Import from CSV / Excel (.xlsx) ---------- */
const HEADER_ALIASES = {
  loadingDate: ["loadingdate", "loading"], shippingLine: ["shippingline", "shipline", "line", "carrier"], oracle: ["oracle", "oracleref", "oraclereference"],
  polPod: ["polpod", "pol-pod", "polpod", "portroute", "route"], invoiceNo: ["invoiceno", "invoicenumber", "invoicenum", "invoice", "invno"],
  invoiceDate: ["invoicedate", "invdate"], dueDate: ["duedate", "due"], description: ["description", "notes", "note", "remarks"],
};
const normHeader = h => String(h ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
const isoDate = (y, m, d) => { y = +y; m = +m; d = +d; if (y < 100) y += 2000; const dt = new Date(Date.UTC(y, m - 1, d)); return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d ? `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}` : null; };
function normDate(v) {  // returns "" (empty), ISO string, or null (invalid). Day-first for dd/mm/yyyy.
  v = String(v ?? "").trim(); if (!v) return "";
  let m = v.match(/^(\d{4})[-\/.](\d{1,2})[-\/.](\d{1,2})/); if (m) return isoDate(m[1], m[2], m[3]);
  m = v.match(/^(\d{1,2})[-\/.](\d{1,2})[-\/.](\d{2,4})/); if (m) return isoDate(m[3], m[2], m[1]);
  if (/^\d+(\.\d+)?$/.test(v) && +v > 20000 && +v < 80000) { const d = new Date(Date.UTC(1899, 11, 30) + Math.floor(+v) * 864e5); return isoDate(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate()); }
  const t = Date.parse(v + " UTC"); if (!isNaN(t)) { const d = new Date(t); return isoDate(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate()); }
  return null;
}
function parseCSV(text) {
  text = text.replace(/^\uFEFF/, ""); const first = text.split(/\r?\n/, 1)[0] || "";
  const delim = [",", ";", "\t"].map(d => [d, first.split(d).length]).sort((a, b) => b[1] - a[1])[0][0];
  const rows = []; let row = [], cur = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c; }
    else if (c === '"') q = true; else if (c === delim) { row.push(cur); cur = ""; }
    else if (c === "\n" || c === "\r") { if (c === "\r" && text[i + 1] === "\n") i++; row.push(cur); rows.push(row); row = []; cur = ""; }
    else cur += c;
  }
  if (cur !== "" || row.length) { row.push(cur); rows.push(row); }
  return rows;
}
async function inflateRaw(bytes) { return new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate-raw"))).arrayBuffer(); }
async function parseXLSX(buf) {
  if (typeof DecompressionStream === "undefined") throw new Error("This browser cannot read Excel files. Save the sheet as CSV, or use a current Chrome/Edge/Firefox.");
  const dv = new DataView(buf), dec = new TextDecoder(); let e = buf.byteLength - 22;
  while (e >= 0 && dv.getUint32(e, true) !== 0x06054b50) e--;
  if (e < 0) throw new Error("This is not a valid .xlsx file.");
  const n = dv.getUint16(e + 10, true); let p = dv.getUint32(e + 16, true); const files = {};
  for (let i = 0; i < n; i++) {
    const nl = dv.getUint16(p + 28, true), el = dv.getUint16(p + 30, true), cl = dv.getUint16(p + 32, true);
    files[dec.decode(new Uint8Array(buf, p + 46, nl))] = { method: dv.getUint16(p + 10, true), size: dv.getUint32(p + 20, true), off: dv.getUint32(p + 42, true) }; p += 46 + nl + el + cl;
  }
  const read = async name => { const f = files[name]; if (!f) return null; const nl = dv.getUint16(f.off + 26, true), el = dv.getUint16(f.off + 28, true); const data = new Uint8Array(buf, f.off + 30 + nl + el, f.size); return dec.decode(f.method === 0 ? data : await inflateRaw(data)); };
  const xml = s => new DOMParser().parseFromString(s, "application/xml");
  const sst = await read("xl/sharedStrings.xml"); const strings = sst ? [...xml(sst).getElementsByTagName("si")].map(si => [...si.getElementsByTagName("t")].map(t => t.textContent).join("")) : [];
  const sheetName = Object.keys(files).filter(f => /^xl\/worksheets\/sheet\d+\.xml$/.test(f)).sort((a, b) => a.match(/\d+/)[0] - b.match(/\d+/)[0])[0];
  if (!sheetName) throw new Error("No worksheet found in this file.");
  const rows = [];
  for (const r of xml(await read(sheetName)).getElementsByTagName("row")) {
    const out = [];
    for (const c of r.getElementsByTagName("c")) {
      const ref = c.getAttribute("r") || "", letters = ref.replace(/\d+/g, ""); let col = 0; for (const ch of letters) col = col * 26 + ch.charCodeAt(0) - 64; col--;
      const t = c.getAttribute("t"), v = c.getElementsByTagName("v")[0]?.textContent ?? "";
      out[col] = t === "s" ? (strings[+v] ?? "") : t === "inlineStr" ? [...c.getElementsByTagName("t")].map(x => x.textContent).join("") : v;
    }
    rows.push(Array.from(out, x => x ?? ""));
  }
  return rows;
}
function mapRows(rows, existing) {
  const hi = rows.findIndex(r => r.filter(c => Object.values(HEADER_ALIASES).some(al => al.includes(normHeader(c)))).length >= 3);
  if (hi < 0) throw new Error("Could not find the column headers. The first row should contain: Loading Date, Shipping Line, Oracle, POL-POD, Invoice No., Invoice Date, Due Date, Description.");
  const colOf = {}; rows[hi].forEach((h, i) => { for (const [f, al] of Object.entries(HEADER_ALIASES)) if (colOf[f] === undefined && al.includes(normHeader(h))) colOf[f] = i; });
  const label = { loadingDate: "Loading Date", shippingLine: "Shipping Line", polPod: "POL-POD", invoiceNo: "Invoice No." };
  const missing = Object.keys(label).filter(f => colOf[f] === undefined); if (missing.length) throw new Error("Missing required column(s): " + missing.map(f => label[f]).join(", "));
  const key = r => [r.invoiceNo, r.shippingLine, r.loadingDate].join("|").toLowerCase(); const seen = new Set(existing.map(key));
  const good = [], problems = []; let dupes = 0, blank = 0;
  rows.slice(hi + 1).forEach((cells, i) => {
    if (!cells.some(c => String(c ?? "").trim())) { blank++; return; }
    const r = {}; for (const f of FIELDS) r[f] = colOf[f] === undefined ? "" : String(cells[colOf[f]] ?? "").trim();
    for (const f of ["loadingDate", "invoiceDate", "dueDate"]) { const d = normDate(r[f]); if (d === null) { problems.push(`Row ${hi + i + 2}: invalid date “${r[f]}” in ${f}`); return; } r[f] = d; }
    const miss = Object.keys(label).filter(f => !r[f]); if (miss.length) { problems.push(`Row ${hi + i + 2}: missing ${miss.map(f => label[f]).join(", ")}`); return; }
    if (seen.has(key(r))) { dupes++; return; } seen.add(key(r)); good.push(r);
  });
  return { good, problems, dupes, blank };
}
document.querySelectorAll(".js-import").forEach(b => b.addEventListener("click", () => { $("importFile").value = ""; $("importFile").click(); }));
$("importFile").addEventListener("change", guard(async () => {
  const file = $("importFile").files[0]; if (!file) return;
  if (/\.xls$/i.test(file.name)) { toast("Old .xls files are not supported. In Excel choose Save As → .xlsx or CSV."); return; }
  if (!/\.(csv|txt|xlsx)$/i.test(file.name)) { toast("Choose a .xlsx or .csv file."); return; }
  if (file.size > 20e6) { toast("File is too large (max 20 MB)."); return; }
  let rows; try { rows = /\.xlsx$/i.test(file.name) ? await parseXLSX(await file.arrayBuffer()) : parseCSV(await file.text()); } catch (e) { toast(e.message || "Could not read the file."); return; }
  let existing = []; if (can("records.view") || can("export.csv")) existing = (await api("/api/records")).records;
  let res; try { res = mapRows(rows, existing); } catch (e) { toast(e.message); return; }
  const { good, problems, dupes, blank } = res;
  const lines = [`File: ${file.name}`, `Ready to import: ${good.length} record(s)`];
  if (dupes) lines.push(`Skipped duplicates (same Invoice No. + Shipping Line + Loading Date): ${dupes}`);
  if (problems.length) lines.push(`Skipped with problems: ${problems.length}`, ...problems.slice(0, 6), problems.length > 6 ? `…and ${problems.length - 6} more` : "");
  if (!good.length) { openDialog({ title: "Nothing to import", note: lines.filter(Boolean).join("\n"), fields: [], submitLabel: "Close", onSubmit: async () => {} }); return; }
  openDialog({ title: "Import records", note: lines.filter(Boolean).join("\n"), fields: [], submitLabel: `Import ${good.length} record(s)`,
    onSubmit: async () => { const r = await api("/api/records/import", { method: "POST", body: { records: good.map(({ id, ...x }) => x) } }); const page = document.querySelector(".page.active-page").id.replace("Page", ""); await loadPage(page); toast(`Imported ${r.imported} record(s).`); } });
}));

/* ---------- generic dialog ---------- */
let dialogHandler = null;
function openDialog({ title, note, fields, submitLabel = "Save", onSubmit }) {
  $("dialogTitle").textContent = title; $("dialogError").textContent = ""; $("dialogSubmit").textContent = submitLabel;
  $("dialogBody").innerHTML = (note ? `<p class="dialog-note">${escapeHTML(note)}</p>` : "") + fields.map(f => {
    const id = `dlg_${f.name}`;
    const input = f.options
      ? `<select id="${id}">${f.options.map(o => `<option value="${escapeHTML(o.value)}" ${o.value === f.value ? "selected" : ""}>${escapeHTML(o.label)}</option>`).join("")}</select>`
      : `<input id="${id}" type="${f.type || "text"}" value="${escapeHTML(f.value || "")}" placeholder="${escapeHTML(f.placeholder || "")}" autocomplete="off" ${f.required === false ? "" : "required"} ${f.minlength ? `minlength="${f.minlength}"` : ""}>`;
    return `<div class="form-field"><label for="${id}">${escapeHTML(f.label)}</label>${input}</div>`;
  }).join("");
  dialogHandler = async () => {
    const values = Object.fromEntries(fields.map(f => [f.name, $(`dlg_${f.name}`).value]));
    try { await onSubmit(values); closeDialog(); } catch (e) { $("dialogError").textContent = e.message || "Something went wrong."; }
  };
  $("dialogModal").classList.remove("hidden"); $("dialogBody").querySelector("input,select")?.focus();
}
function closeDialog() { $("dialogModal").classList.add("hidden"); dialogHandler = null; }
$("dialogForm").addEventListener("submit", e => { e.preventDefault(); dialogHandler?.(); });
$("dialogCancel").addEventListener("click", closeDialog);

/* ---------- admin ---------- */
async function loadAdmin() {
  const jobs = [];
  if (can("permissions.manage")) jobs.push(loadGuestToggles());
  if (can("users.manage")) jobs.push(loadUsers());
  if (can("permissions.manage")) jobs.push(loadPermTargets());
  if (can("settings.manage")) jobs.push(api("/api/settings").then(s => { $("sessionHours").value = s.sessionHours; }));
  if (can("audit.view")) jobs.push(loadAudit());
  await Promise.all(jobs);
}
async function loadGuestToggles() {
  const { permissions } = await api("/api/guest/permissions"); const pf = $("guestPermissionsForm");
  Object.keys(permissions).forEach(k => { const i = pf.elements.namedItem(k); if (i) i.checked = permissions[k] === true; });
}
$("guestPermissionsForm").addEventListener("submit", guard(async e => {
  e.preventDefault(); const f = e.currentTarget; const permissions = {};
  ["home", "entry", "addRecords", "export"].forEach(k => { permissions[k] = f.elements.namedItem(k).checked; });
  if (!permissions.home && !permissions.entry && !permissions.export) { toast("Enable at least one Guest section before saving."); return; }
  await api("/api/guest/permissions", { method: "PUT", body: { permissions } });
  toast("Guest permissions saved. The Guest must sign in again for changes to apply."); await loadPermTargets();
}));
$("guestPasswordForm").addEventListener("submit", guard(async e => {
  e.preventDefault();
  const p = $("newGuestPassword").value, c = $("confirmGuestPassword").value;
  if (p.length < 8) { toast("Password must contain at least 8 characters."); return; }
  if (p !== c) { toast("The passwords do not match."); return; }
  await api("/api/guest/password", { method: "POST", body: { password: p } });
  $("guestPasswordForm").reset(); toast("Guest password updated. Existing Guest sessions have been revoked.");
}));
$("kickGuestBtn").addEventListener("click", guard(async () => { await api("/api/guest/logout", { method: "POST", body: {} }); toast("Guest session revoked. The Guest must sign in again."); await loadUsers(); }));

/* users */
async function loadUsers() {
  usersCache = await api("/api/users");
  $("usersTableBody").innerHTML = usersCache.users.map(u => {
    const self = u.id === me.user.id, targetAdmin = u.roles.includes("admin"), locked = targetAdmin && !isAdmin();
    return `<tr><td><b>${escapeHTML(u.displayName)}</b><small>${escapeHTML(u.username)} · ${escapeHTML(u.jobTitle)}</small></td><td>${escapeHTML(u.roles.join(", ") || "—")}</td>
      <td><span class="status-pill ${u.isActive ? "on" : "off"}">${u.isActive ? "ACTIVE" : "DISABLED"}</span></td><td>${escapeHTML(formatDateTime(u.lastLoginAt))}</td><td>${u.activeSessions}</td>
      <td>${locked ? "—" : `<button class="mini-btn" data-act="edit" data-id="${u.id}">Edit</button><button class="mini-btn" data-act="pw" data-id="${u.id}">Password</button>${can("sessions.manage") && !self ? `<button class="mini-btn" data-act="kick" data-id="${u.id}">Force logout</button>` : ""}${self ? "" : `<button class="mini-btn ${u.isActive ? "warn" : ""}" data-act="toggle" data-id="${u.id}">${u.isActive ? "Disable" : "Enable"}</button>`}`}</td></tr>`;
  }).join("");
}
$("usersTableBody").addEventListener("click", e => {
  const b = e.target.closest("button[data-act]"); if (!b) return;
  const u = usersCache.users.find(x => x.id === Number(b.dataset.id)); if (!u) return;
  const act = b.dataset.act;
  if (act === "edit") {
    const roleField = can("permissions.manage") && u.id !== me.user.id ? [{ name: "role", label: "Role", value: u.roles[0], options: usersCache.roles.filter(r => isAdmin() || r.name !== "admin").map(r => ({ value: r.name, label: r.name })) }] : [];
    openDialog({ title: `Edit ${u.username}`, submitLabel: "Save changes", fields: [{ name: "displayName", label: "Display name", value: u.displayName }, { name: "jobTitle", label: "Job title (required at sign-in)", value: u.jobTitle }, ...roleField],
      onSubmit: async v => { const body = { displayName: v.displayName, jobTitle: v.jobTitle }; if (v.role && v.role !== u.roles[0]) body.role = v.role; await api(`/api/users/${u.id}`, { method: "PATCH", body }); await loadUsers(); await loadPermTargets(); toast("User updated."); } });
  } else if (act === "pw") {
    openDialog({ title: `Change password — ${u.username}`, note: "The user will be signed out everywhere.", submitLabel: "Change password",
      fields: [{ name: "password", label: "New password (min 8 characters)", type: "password", minlength: 8 }, { name: "confirm", label: "Confirm password", type: "password", minlength: 8 }],
      onSubmit: async v => { if (v.password !== v.confirm) throw new Error("The passwords do not match."); await api(`/api/users/${u.id}/password`, { method: "POST", body: { password: v.password } }); await loadUsers(); toast("Password changed."); } });
  } else if (act === "kick") guard(async () => { const r = await api(`/api/users/${u.id}/logout`, { method: "POST", body: {} }); await loadUsers(); toast(`${r.revoked} session(s) revoked.`); })();
  else if (act === "toggle") guard(async () => {
    if (u.isActive && !confirm(`Disable ${u.username}? They will be signed out immediately.`)) return;
    await api(`/api/users/${u.id}`, { method: "PATCH", body: { isActive: !u.isActive } }); await loadUsers(); toast(u.isActive ? "User disabled." : "User enabled.");
  })();
});
$("addUserBtn").addEventListener("click", () => openDialog({
  title: "Add user", submitLabel: "Create user",
  fields: [{ name: "username", label: "Username (email)", type: "email", placeholder: "name@company.com" }, { name: "displayName", label: "Display name", required: false }, { name: "jobTitle", label: "Job title", value: "Logistics" },
    { name: "role", label: "Role", value: "guest", options: usersCache.roles.filter(r => isAdmin() || r.name !== "admin").map(r => ({ value: r.name, label: r.name })) },
    { name: "password", label: "Initial password (min 8 characters)", type: "password", minlength: 8 }],
  onSubmit: async v => { await api("/api/users", { method: "POST", body: v }); await loadUsers(); await loadPermTargets(); toast("User created."); },
}));

/* permission editor (users + roles) */
async function loadPermTargets() {
  const [{ users }, { roles }] = await Promise.all([can("users.manage") ? api("/api/users") : Promise.resolve({ users: [] }), api("/api/roles")]);
  const sel = $("permTarget"), prev = sel.value;
  sel.innerHTML = `<optgroup label="Users">${users.map(u => `<option value="u:${u.id}">${escapeHTML(u.displayName)} (${escapeHTML(u.username)})</option>`).join("")}</optgroup><optgroup label="Roles">${roles.map(r => `<option value="r:${r.name}">Role: ${escapeHTML(r.name)}</option>`).join("")}</optgroup>`;
  if ([...sel.options].some(o => o.value === prev)) sel.value = prev;
  await loadPermTarget();
}
async function loadPermTarget() {
  const [kind, id] = $("permTarget").value.split(":");
  if (!id) { $("permGrid").innerHTML = ""; return; }
  if (kind === "u") {
    const d = await api(`/api/users/${id}/permissions`);
    permState = { kind, id, catalog: d.catalog, checked: new Set(d.effective), fromRole: new Set(d.fromRole), overrides: d.overrides, locked: d.locked || Number(id) === me.user.id };
    $("permInfo").textContent = d.locked ? "Admin role always has full access; individual permissions cannot be restricted." : Number(id) === me.user.id ? "You cannot modify your own permissions." : `Role: ${d.roles.join(", ")}. Marked items differ from the role's defaults.`;
  } else {
    const { roles, catalog } = await api("/api/roles"); const r = roles.find(x => x.name === id);
    permState = { kind, id, catalog, checked: new Set(r.permissions), fromRole: new Set(r.permissions), overrides: {}, locked: r.locked };
    $("permInfo").textContent = r.locked ? "The admin role always holds every permission." : "Changes apply to every user holding this role.";
  }
  renderPermGrid();
}
function renderPermGrid() {
  const s = permState;
  $("permGrid").innerHTML = s.catalog.map(p => {
    const marker = s.kind === "u" && s.overrides[p.code] !== undefined ? `<span class="src">${s.overrides[p.code] ? "GRANTED" : "REVOKED"} INDIVIDUALLY</span>` : "";
    return `<label class="permission-option ${s.locked ? "disabled" : ""}"><span><b>${escapeHTML(p.name)}</b><small>${escapeHTML(p.description)}</small>${marker}</span><input type="checkbox" data-code="${p.code}" ${s.checked.has(p.code) ? "checked" : ""} ${s.locked ? "disabled" : ""}></label>`;
  }).join("");
  $("permSaveBtn").disabled = s.locked;
}
$("permTarget").addEventListener("change", guard(loadPermTarget));
$("permGrid").addEventListener("change", e => { const c = e.target.dataset.code; if (!c) return; e.target.checked ? permState.checked.add(c) : permState.checked.delete(c); });
$("permSaveBtn").addEventListener("click", guard(async () => {
  const s = permState; if (!s || s.locked) return; const revokeSessions = $("permRevoke").checked;
  if (s.kind === "u") {
    const overrides = {}; s.catalog.forEach(p => { const want = s.checked.has(p.code), base = s.fromRole.has(p.code); overrides[p.code] = want === base ? null : want; });
    await api(`/api/users/${s.id}/permissions`, { method: "PUT", body: { overrides, revokeSessions } });
  } else await api(`/api/roles/${encodeURIComponent(s.id)}/permissions`, { method: "PUT", body: { permissions: [...s.checked], revokeSessions } });
  toast("Permissions saved."); await loadPermTarget(); if (can("users.manage")) await loadUsers(); await loadGuestToggles().catch(() => {});
}));

/* settings */
$("settingsForm").addEventListener("submit", guard(async e => { e.preventDefault(); const r = await api("/api/settings", { method: "PUT", body: { sessionHours: Number($("sessionHours").value) } }); toast(`Settings saved. New sessions last ${r.sessionHours} h.`); }));

/* audit */
async function loadAudit() {
  const f = $("auditFilter").value.trim(); const { logs, total } = await api(`/api/audit?limit=100${f ? `&action=${encodeURIComponent(f)}` : ""}`);
  $("auditTableBody").innerHTML = logs.length ? logs.map(l => `<tr>${cell(formatDateTime(l.timestamp))}${cell(l.user)}<td><b>${escapeHTML(l.action)}</b></td>${cell([l.entity, l.entityId].filter(Boolean).join(" #"))}<td class="audit-details">${escapeHTML(l.details ? JSON.stringify(l.details) : "—")}</td></tr>`).join("") : `<tr><td colspan="5" class="empty-state">No matching entries.</td></tr>`;
  $("auditSummary").textContent = `Showing ${logs.length} of ${total} entries`;
}
$("auditRefresh").addEventListener("click", guard(loadAudit));
let auditTimer; $("auditFilter").addEventListener("input", () => { clearTimeout(auditTimer); auditTimer = setTimeout(guard(loadAudit), 300); });

/* workspace controls */
$("shutdownBtn").addEventListener("click", guard(async () => {
  if (!confirm("EMERGENCY SHUTDOWN\n\nThis will immediately block the workspace and revoke ALL active sessions. Only an administrator can restore it. Continue?")) return;
  await api("/api/admin/shutdown", { method: "POST", body: {} }); showShutdown();
}));
$("restartBtn").addEventListener("click", guard(async () => {
  if (!confirm("RESTART WORKSPACE\n\nThe workspace will return online. All active sessions will be revoked, and every user must sign in again. Records, users, permissions and settings are preserved. Continue?")) return;
  await api("/api/admin/restart", { method: "POST", body: {} }); sessionLost("Workspace restarted successfully. Please sign in again.");
}));
$("showRecoveryBtn").addEventListener("click", () => { $("recoveryForm").classList.remove("hidden"); $("showRecoveryBtn").classList.add("hidden"); });
$("recoveryForm").addEventListener("submit", async e => {
  e.preventDefault();
  const ok = await doLogin("/api/auth/recover", { username: $("recoveryUsername").value, password: $("recoveryPassword").value, jobTitle: $("recoveryJob").value }, $("recoveryError"));
  if (ok) { $("recoveryForm").reset(); $("recoveryError").textContent = ""; toast("Workspace restored by administrator."); }
});

/* ---------- init ---------- */
(async function init() {
  try {
    const st = await api("/api/status");
    if (!st.online) {
      // An admin session may still exist; the server revokes all sessions on shutdown, so show recovery.
      showShutdown(); return;
    }
    const r = await api("/api/auth/me");
    me = { user: r.user, permissions: r.permissions }; await showApp();
  } catch { showView("login"); }
})();
