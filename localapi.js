/*
 * Americana Logistics Workspace — STANDALONE mode.
 * Emulates the server API inside the browser (data in localStorage) so the app works by simply
 * opening index.html. Same UI/permissions model as the server edition.
 * NOTE: browser-only = not secure against a technical user; use the server edition for real deployment.
 */
(function () {
  const KEY = "americana_local_db_v1", SESSION_KEY = "americana_local_session_v1";
  const PERMS = [
    ["home.view", "View Home", "Overview and recent records"], ["entry.view", "Access Data Entry", "Open the Data Entry section"],
    ["records.view", "View records", "View saved shipment records"], ["records.add", "Add records", "Create new shipment records"],
    ["records.edit", "Edit records", "Modify existing shipment records"], ["records.delete", "Delete records", "Delete individual records or clear all records"],
    ["export.csv", "Export to Sheet / CSV", "Open Export page and download CSV files"], ["users.manage", "Manage users", "Create, edit, enable/disable users and reset passwords"],
    ["permissions.manage", "Manage permissions", "Assign roles and individual permissions"], ["sessions.manage", "Force logout", "Revoke other users' sessions"],
    ["audit.view", "View audit logs", "Read the audit trail"], ["settings.manage", "Change application settings", "Edit application settings"],
    ["workspace.restart", "Restart workspace", "Revoke all sessions and bring workspace online"], ["workspace.shutdown", "Shut down workspace", "Block normal access until restored by Admin"],
  ];
  const ALL = PERMS.map(p => p[0]);
  const GUEST_DEFAULT = ["home.view", "entry.view", "records.view", "records.add", "export.csv"];
  const TOGGLES = { home: ["home.view"], entry: ["entry.view", "records.view"], addRecords: ["records.add"], export: ["export.csv"] };
  const GUEST_NAME = "guest@americana.com";
  // Initial passwords are stored only as PBKDF2 hashes (not plain text).
  const SEED = [
    { username: "Zeiad.americana@gmail.com", displayName: "Zeiad", roles: ["admin"], salt: "c46fad0c9041a777", hash: "b40d1fcb4078d69a898842eb62f631fb4161a8dfbeaca9a3e33c73b917d59ad7" },
    { username: GUEST_NAME, displayName: "Guest", roles: ["guest"], salt: "cd5fbe5c366a1afb", hash: "a6f1c6a6ee15b08dbf1e4c2ad744ed8e867d40ba54b5c6c7b9eab1b60a7b09ec" },
  ];
  class E extends Error { constructor(status, msg, extra) { super(msg); this.status = status; this.extra = extra || {}; } }
  const bad = m => new E(400, m);
  const now = () => new Date().toISOString();
  const hex = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, "0")).join("");
  const rnd = n => hex(crypto.getRandomValues(new Uint8Array(n)));
  async function pbkdf2(pw, salt) {
    if (!(window.crypto && crypto.subtle)) throw new E(500, "This browser does not support secure hashing. Use Chrome, Edge or Firefox.");
    const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(pw), "PBKDF2", false, ["deriveBits"]);
    return hex(await crypto.subtle.deriveBits({ name: "PBKDF2", salt: new TextEncoder().encode(salt), iterations: 100000, hash: "SHA-256" }, k, 256));
  }
  async function newPass(pw) { const salt = rnd(8); return { salt, passHash: await pbkdf2(pw, salt) }; }

  function load() {
    let db; try { db = JSON.parse(localStorage.getItem(KEY)); } catch { db = null; }
    if (!db) {
      db = { nextId: 3, users: SEED.map((s, i) => ({ id: i + 1, username: s.username, displayName: s.displayName, jobTitle: "Logistics", isActive: true, salt: s.salt, passHash: s.hash, roles: s.roles, overrides: {}, createdAt: now(), lastLoginAt: null })),
        roleDefs: { guest: [...GUEST_DEFAULT] }, sessions: {}, records: [], audit: [], settings: { online: true, sessionHours: 8 }, attempts: {} };
      db.audit.push({ id: 1, user: "system", action: "user.provisioned", entity: "User", entityId: "1", timestamp: now(), details: { standalone: true } });
    }
    return db;
  }
  const save = db => localStorage.setItem(KEY, JSON.stringify(db));

  function effective(db, u) {
    if (u.roles.includes("admin")) return [...ALL];
    const s = new Set(); u.roles.forEach(r => (db.roleDefs[r] || []).forEach(c => s.add(c)));
    Object.entries(u.overrides).forEach(([c, v]) => (v ? s.add(c) : s.delete(c)));
    return [...s];
  }
  const pub = (db, u) => ({ id: u.id, username: u.username, displayName: u.displayName || u.username, jobTitle: u.jobTitle, roles: u.roles });
  function audit(db, actor, action, entity, entityId, details) {
    db.audit.push({ id: (db.audit[db.audit.length - 1]?.id || 0) + 1, user: actor?.username || (typeof actor === "string" ? actor : null), action, entity: entity ?? null, entityId: entityId == null ? null : String(entityId), timestamp: now(), details: details || null });
    if (db.audit.length > 5000) db.audit.splice(0, db.audit.length - 5000);
  }
  const revokeUser = (db, id) => { let n = 0; Object.values(db.sessions).forEach(s => { if (s.userId === id && !s.revoked) { s.revoked = true; n++; } }); return n; };
  const revokeAll = db => { let n = 0; Object.values(db.sessions).forEach(s => { if (!s.revoked) { s.revoked = true; n++; } }); return n; };
  function createSession(db, user) {
    const token = rnd(24); db.sessions[token] = { userId: user.id, expires: Date.now() + db.settings.sessionHours * 3600e3, revoked: false };
    Object.keys(db.sessions).forEach(t => { if (db.sessions[t].expires < Date.now() - 864e5) delete db.sessions[t]; });
    sessionStorage.setItem(SESSION_KEY, token); return token;
  }
  function auth(db) {
    const s = db.sessions[sessionStorage.getItem(SESSION_KEY)]; if (!s || s.revoked || s.expires <= Date.now()) return null;
    const u = db.users.find(x => x.id === s.userId); if (!u || !u.isActive) return null;
    return { ...u, perms: effective(db, u), isAdmin: u.roles.includes("admin") };
  }
  const guest = db => db.users.find(u => u.username === GUEST_NAME);
  function lockInfo(db, key) { const a = db.attempts[key]; if (!a) return 0; if (a.lockUntil && a.lockUntil <= Date.now()) { delete db.attempts[key]; return 0; } return Math.max(0, (a.lockUntil || 0) - Date.now()); }

  async function attempt(db, body, adminOnly) {
    const username = String(body.username || "").trim(), password = String(body.password || ""), job = String(body.jobTitle || "").trim();
    if (!username || !password || !job) throw bad("Username, password and job title are required.");
    const key = username.toLowerCase(); const lock = lockInfo(db, key);
    if (lock) { save(db); throw new E(429, "Too many unsuccessful sign-in attempts.", { retryAfterMs: lock }); }
    const u = db.users.find(x => x.username.toLowerCase() === key);
    const passOk = u ? (await pbkdf2(password, u.salt)) === u.passHash : (await pbkdf2(password, "0000000000000000"), false);
    if (!(passOk && u.jobTitle.toLowerCase() === job.toLowerCase() && u.isActive && (!adminOnly || u.roles.includes("admin")))) {
      const a = db.attempts[key] || { failed: 0, lockUntil: 0 }; a.failed++; if (a.failed >= 3) a.lockUntil = Date.now() + 10000; db.attempts[key] = a;
      audit(db, u || username, adminOnly ? "recovery.failed" : "login.failed", "User", u?.id); save(db);
      if (a.lockUntil) throw new E(429, "Too many unsuccessful sign-in attempts.", { retryAfterMs: 10000 });
      throw new E(401, "Incorrect login details.", { attemptsRemaining: 3 - a.failed });
    }
    delete db.attempts[key]; u.lastLoginAt = now(); return u;
  }

  /* ---------- records ---------- */
  const okDate = v => /^\d{4}-\d{2}-\d{2}$/.test(v) && new Date(v + "T00:00:00Z").toISOString().startsWith(v);
  function clean(b) {
    const s = (k, m) => { const v = b[k] == null ? "" : String(b[k]).trim(); if (v.length > m) throw bad(`${k} is too long.`); return v; };
    const r = { loadingDate: s("loadingDate", 10), shippingLine: s("shippingLine", 200), oracle: s("oracle", 200), polPod: s("polPod", 300), invoiceNo: s("invoiceNo", 100), invoiceDate: s("invoiceDate", 10), dueDate: s("dueDate", 10), description: s("description", 4000) };
    [["loadingDate", "Loading Date"], ["shippingLine", "Shipping Line"], ["polPod", "POL - POD"], ["invoiceNo", "Invoice No."]].forEach(([k, l]) => { if (!r[k]) throw bad(`${l} is required.`); });
    ["loadingDate", "invoiceDate", "dueDate"].forEach(k => { if (r[k] && !okDate(r[k])) throw bad(`${k} must be a valid date.`); });
    return r;
  }
  const live = db => db.records.filter(r => !r.deleted);
  const csvCell = v => { let s = String(v ?? ""); if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; return `"${s.replace(/"/g, '""')}"`; };
  function passPolicy(p) { if (typeof p !== "string" || p.length < 8) throw bad("Password must contain at least 8 characters."); }
  const adminCount = (db, ex) => db.users.filter(u => u.roles.includes("admin") && u.isActive && u.id !== ex).length;
  const need = (u, ...codes) => { if (!u) throw new E(401, "Authentication required.", { code: "SESSION" }); if (!codes.every(c => u.perms.includes(c))) throw new E(403, "You do not have permission to perform this action."); };
  const needAny = (u, ...codes) => { if (!u) throw new E(401, "Authentication required.", { code: "SESSION" }); if (!codes.some(c => u.perms.includes(c))) throw new E(403, "You do not have permission to perform this action."); };
  const canAct = (u, t) => { if (!u.isAdmin && t.roles.includes("admin")) throw new E(403, "Only an Admin can modify an Admin account."); };
  const canGrant = (u, codes) => { if (u.isAdmin) return; const m = codes.filter(c => !u.perms.includes(c)); if (m.length) throw new E(403, "You cannot grant permissions you do not hold: " + m.join(", ")); };
  const catalog = PERMS.map(([code, name, description]) => ({ code, name, description }));
  const detail = (db, t) => { const via = new Set(); t.roles.forEach(r => (r === "admin" ? ALL : db.roleDefs[r] || []).forEach(c => via.add(c))); return { user: pub(db, t), roles: t.roles, fromRole: [...via], overrides: t.overrides, effective: effective(db, t), locked: t.roles.includes("admin"), catalog }; };
  function setOverrides(db, actor, t, ov) {
    if (t.id === actor.id) throw new E(403, "You cannot modify your own permissions.");
    if (t.roles.includes("admin")) throw bad("Admin role permissions are fixed and cannot be restricted individually.");
    for (const c of Object.keys(ov || {})) if (!ALL.includes(c)) throw bad("Unknown permission: " + c);
    canGrant(actor, Object.entries(ov || {}).filter(([, v]) => v === true).map(([c]) => c));
    for (const [c, v] of Object.entries(ov || {})) { if (v === null) delete t.overrides[c]; else t.overrides[c] = !!v; }
  }
  function toggles(db) { const g = guest(db); const eff = new Set(g ? effective(db, g) : []); return Object.fromEntries(Object.entries(TOGGLES).map(([k, cs]) => [k, cs.every(c => eff.has(c)) || (k === "entry" && eff.has("entry.view"))])); }

  async function handle(method, path, query, body) {
    const db = load(); let m; const user = auth(db);
    const done = (out, status = 200) => { save(db); return { status, body: out }; };
    if (!db.settings.online && user && !user.isAdmin) throw new E(503, "Workspace is offline.", { code: "OFFLINE" });

    if (path === "/api/status") return done({ online: db.settings.online });
    if (path === "/api/auth/login" && method === "POST") {
      if (!db.settings.online) throw new E(503, "The administrator has shut down this workspace.", { code: "OFFLINE" });
      const u = await attempt(db, body, false); createSession(db, u); audit(db, u, "login.success", "User", u.id);
      return done({ user: pub(db, u), permissions: effective(db, u) });
    }
    if (path === "/api/auth/recover" && method === "POST") {
      const u = await attempt(db, body, true); const was = !db.settings.online; db.settings.online = true; createSession(db, u);
      audit(db, u, was ? "workspace.restored" : "login.success", "Workspace"); return done({ user: pub(db, u), permissions: effective(db, u) });
    }
    if (path === "/api/auth/logout") { const t = sessionStorage.getItem(SESSION_KEY); if (db.sessions[t]) db.sessions[t].revoked = true; sessionStorage.removeItem(SESSION_KEY); if (user) audit(db, user, "logout", "User", user.id); return done({ ok: true }); }
    if (path === "/api/auth/me") { need(user); return done({ user: pub(db, user), permissions: user.perms, online: db.settings.online }); }
    if (path === "/api/summary") { need(user, "home.view"); const r = live(db).slice().reverse(); return done({ total: r.length, due: r.filter(x => x.dueDate).length, lines: new Set(r.map(x => x.shippingLine.toLowerCase())).size, recent: r.slice(0, 5) }); }
    if (path === "/api/records" && method === "GET") { needAny(user, "records.view", "export.csv"); return done({ records: live(db).slice().reverse() }); }
    if (path === "/api/records" && method === "POST") { need(user, "records.add"); const r = { id: crypto.randomUUID(), ...clean(body) }; db.records.push(r); audit(db, user, "record.create", "Record", r.id, { invoiceNo: r.invoiceNo }); return done({ record: r }, 201); }
    if (path === "/api/records/clear" && method === "POST") { need(user, "records.delete"); if (body.confirm !== "DELETE ALL") throw bad("Confirmation text is required."); let n = 0; db.records.forEach(r => { if (!r.deleted) { r.deleted = now(); n++; } }); audit(db, user, "record.clear", "Record", null, { count: n }); return done({ cleared: n }); }
    if (path === "/api/records/import" && method === "POST") {
      need(user, "records.add"); const items = Array.isArray(body.records) ? body.records : null; if (!items) throw bad("records[] is required."); let imp = 0, skip = 0;
      [...items].reverse().forEach(it => { let r; try { r = clean(it); } catch { skip++; return; } const id = typeof it.id === "string" && it.id.length <= 64 ? it.id : crypto.randomUUID(); if (db.records.some(x => x.id === id)) { skip++; return; } db.records.push({ id, ...r }); imp++; });
      audit(db, user, "record.import", "Record", null, { imported: imp, skipped: skip }); return done({ imported: imp, skipped: skip });
    }
    if (path === "/api/records/export-log" && method === "POST") { need(user, "export.csv"); audit(db, user, "export.csv", "Record", null, { count: Number(body.count) || 0, view: "client" }); return done({ ok: true }); }
    if (path === "/api/records/export.csv") {
      need(user, "export.csv"); const keys = ["loadingDate", "shippingLine", "oracle", "polPod", "invoiceNo", "invoiceDate", "dueDate", "description"];
      const head = ["Loading Date", "Shipping Line", "Oracle", "POL-POD", "Invoice No.", "Invoice Date", "Due Date", "Description"];
      const rows = live(db).slice().reverse(); audit(db, user, "export.csv", "Record", null, { count: rows.length });
      save(db); return { status: 200, raw: "\uFEFF" + [head.map(csvCell).join(","), ...rows.map(r => keys.map(k => csvCell(r[k])).join(","))].join("\r\n"), type: "text/csv; charset=utf-8" };
    }
    if ((m = /^\/api\/records\/([^/]+)$/.exec(path))) {
      const r = db.records.find(x => x.id === decodeURIComponent(m[1]) && !x.deleted);
      if (method === "PUT") { need(user, "records.edit"); if (!r) throw new E(404, "Record not found."); Object.assign(r, clean(body)); audit(db, user, "record.update", "Record", r.id, { invoiceNo: r.invoiceNo }); return done({ record: r }); }
      if (method === "DELETE") { need(user, "records.delete"); if (!r) throw new E(404, "Record not found."); r.deleted = now(); audit(db, user, "record.delete", "Record", r.id); return done({ ok: true }); }
    }
    /* users */
    if (path === "/api/users" && method === "GET") {
      need(user, "users.manage");
      return done({ users: db.users.map(u => ({ ...pub(db, u), isActive: u.isActive, createdAt: u.createdAt, lastLoginAt: u.lastLoginAt, activeSessions: Object.values(db.sessions).filter(s => s.userId === u.id && !s.revoked && s.expires > Date.now()).length })), roles: [{ name: "admin", description: "Full administrative access" }, { name: "guest", description: "Restricted access" }] });
    }
    if (path === "/api/users" && method === "POST") {
      need(user, "users.manage"); const username = String(body.username || "").trim(), role = String(body.role || "guest");
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(username)) throw bad("A valid email address is required as the username."); passPolicy(body.password);
      if (!["admin", "guest"].includes(role)) throw bad("Unknown role."); if (role === "admin" && !user.isAdmin) throw new E(403, "Only an Admin can create another Admin.");
      if (db.users.some(u => u.username.toLowerCase() === username.toLowerCase())) throw new E(409, "A user with this username already exists.");
      const p = await newPass(body.password); const u = { id: db.nextId++, username, displayName: String(body.displayName || username.split("@")[0]).slice(0, 100), jobTitle: String(body.jobTitle || "Logistics").trim() || "Logistics", isActive: true, ...p, roles: [role], overrides: {}, createdAt: now(), lastLoginAt: null };
      db.users.push(u); audit(db, user, "user.create", "User", u.id, { username, role }); return done({ id: u.id }, 201);
    }
    if ((m = /^\/api\/users\/(\d+)(\/\w+)?$/.exec(path))) {
      const id = Number(m[1]), sub = m[2] || "", t = db.users.find(u => u.id === id);
      if (sub === "/permissions" && method === "GET") { need(user, "permissions.manage"); if (!t) throw new E(404, "User not found."); return done(detail(db, t)); }
      if (sub === "/permissions" && method === "PUT") { need(user, "permissions.manage"); if (!t) throw new E(404, "User not found."); setOverrides(db, user, t, body.overrides); const n = body.revokeSessions === false ? 0 : revokeUser(db, id); audit(db, user, "permission.user-change", "User", id, { overrides: body.overrides, sessionsRevoked: n }); return done({ ...detail(db, t), revoked: n }); }
      if (sub === "" && method === "PATCH") {
        need(user, "users.manage"); if (!t) throw new E(404, "User not found."); canAct(user, t); const ch = {};
        if (id === user.id && (body.isActive === false || (body.role !== undefined && !t.roles.includes(body.role)))) throw new E(403, "You cannot change your own role or deactivate your own account.");
        if ((body.isActive === false || (body.role && body.role !== "admin")) && t.roles.includes("admin") && adminCount(db, id) < 1) throw bad("At least one active Admin must remain.");
        if (body.displayName !== undefined) { t.displayName = String(body.displayName).trim().slice(0, 100); ch.displayName = t.displayName; }
        if (body.jobTitle !== undefined) { const j = String(body.jobTitle).trim(); if (!j) throw bad("Job title cannot be empty."); t.jobTitle = j; ch.jobTitle = j; }
        if (body.isActive !== undefined) { t.isActive = !!body.isActive; ch.isActive = t.isActive; if (!t.isActive) revokeUser(db, id); }
        if (body.role !== undefined && id !== user.id) { need(user, "permissions.manage"); if (!["admin", "guest"].includes(body.role)) throw bad("Unknown role."); if (body.role === "admin" && !user.isAdmin) throw new E(403, "Only an Admin can assign the Admin role."); t.roles = [body.role]; ch.role = body.role; revokeUser(db, id); }
        audit(db, user, ch.isActive === false ? "user.deactivate" : ch.isActive === true ? "user.activate" : ch.role ? "user.role-change" : "user.update", "User", id, ch); return done({ ok: true });
      }
      if (sub === "/password" && method === "POST") { need(user, "users.manage"); if (!t) throw new E(404, "User not found."); canAct(user, t); passPolicy(body.password); Object.assign(t, await newPass(body.password)); const n = revokeUser(db, id); audit(db, user, "user.password-change", "User", id, { sessionsRevoked: n }); if (id === user.id) createSession(db, t); return done({ ok: true, revoked: n }); }
      if (sub === "/logout" && method === "POST") { need(user, "sessions.manage"); if (!t) throw new E(404, "User not found."); if (id === user.id) throw bad("Use Sign out to end your own session."); canAct(user, t); const n = revokeUser(db, id); audit(db, user, "user.force-logout", "User", id, { sessionsRevoked: n }); return done({ revoked: n }); }
    }
    /* roles */
    if (path === "/api/roles" && method === "GET") { need(user, "permissions.manage"); return done({ roles: [{ name: "admin", description: "Full administrative access", permissions: [...ALL], locked: true }, { name: "guest", description: "Restricted access", permissions: db.roleDefs.guest, locked: false }], catalog }); }
    if ((m = /^\/api\/roles\/([^/]+)\/permissions$/.exec(path)) && method === "PUT") {
      need(user, "permissions.manage"); const name = decodeURIComponent(m[1]); if (name === "admin") throw bad("The admin role always holds every permission."); if (!db.roleDefs[name]) throw new E(404, "Role not found.");
      if (!Array.isArray(body.permissions) || body.permissions.some(c => !ALL.includes(c))) throw bad("Unknown permission."); canGrant(user, body.permissions.filter(c => !db.roleDefs[name].includes(c)));
      db.roleDefs[name] = [...new Set(body.permissions)]; if (body.revokeSessions !== false) db.users.forEach(u => { if (u.roles.includes(name) && u.id !== user.id) revokeUser(db, u.id); }); audit(db, user, "permission.role-change", "Role", name, { permissions: body.permissions }); return done({ ok: true });
    }
    /* legacy guest card */
    if (path === "/api/guest/permissions" && method === "GET") { need(user, "permissions.manage"); return done({ permissions: toggles(db) }); }
    if (path === "/api/guest/permissions" && method === "PUT") {
      need(user, "permissions.manage"); const t = body.permissions || {}, g = guest(db), nx = {}; Object.keys(TOGGLES).forEach(k => { nx[k] = t[k] === true; });
      if (!nx.home && !nx.entry && !nx.export) throw bad("Enable at least one Guest section before saving.");
      const ov = {}; Object.entries(TOGGLES).forEach(([k, cs]) => cs.forEach(c => { ov[c] = nx[k]; })); setOverrides(db, user, g, ov); const n = revokeUser(db, g.id);
      audit(db, user, "permission.guest-change", "User", g.id, { toggles: nx, sessionsRevoked: n }); return done({ permissions: toggles(db), revoked: n });
    }
    if (path === "/api/guest/password" && method === "POST") { need(user, "users.manage"); passPolicy(body.password); const g = guest(db); Object.assign(g, await newPass(body.password)); const n = revokeUser(db, g.id); audit(db, user, "user.password-change", "User", g.id, { sessionsRevoked: n }); return done({ ok: true, revoked: n }); }
    if (path === "/api/guest/logout" && method === "POST") { need(user, "sessions.manage"); const g = guest(db); const n = revokeUser(db, g.id); audit(db, user, "user.force-logout", "User", g.id, { sessionsRevoked: n }); return done({ revoked: n }); }
    /* audit / settings / workspace */
    if (path === "/api/audit") { need(user, "audit.view"); const a = query.get("action") || ""; const rows = db.audit.filter(l => l.action.startsWith(a)).slice().reverse(); return done({ logs: rows.slice(0, Math.min(Number(query.get("limit")) || 100, 500)), total: db.audit.length }); }
    if (path === "/api/settings" && method === "GET") { need(user, "settings.manage"); return done({ sessionHours: db.settings.sessionHours, online: db.settings.online }); }
    if (path === "/api/settings" && method === "PUT") { need(user, "settings.manage"); const h = Number(body.sessionHours); if (!Number.isInteger(h) || h < 1 || h > 72) throw bad("Session length must be a whole number of hours between 1 and 72."); db.settings.sessionHours = h; audit(db, user, "settings.update", "Settings", "session_hours", { sessionHours: h }); return done({ sessionHours: h }); }
    if (path === "/api/admin/shutdown" && method === "POST") { need(user, "workspace.shutdown"); db.settings.online = false; audit(db, user, "workspace.shutdown", "Workspace"); return done({ ok: true, revoked: revokeAll(db) }); }
    if (path === "/api/admin/restart" && method === "POST") { need(user, "workspace.restart"); db.settings.online = true; const n = revokeAll(db); audit(db, user, "workspace.restart", "Workspace", null, { sessionsRevoked: n }); return done({ ok: true, revoked: n }); }
    throw new E(404, "Not found.");
  }

  const realFetch = window.fetch.bind(window);
  window.fetch = async function (input, init = {}) {
    const url = new URL(typeof input === "string" ? input : input.url, "http://local"); const p = url.pathname;
    if (!p.startsWith("/api/") || !(typeof input === "string" ? input : input.url).startsWith("/api/")) return realFetch(input, init);
    const method = (init.method || "GET").toUpperCase(); let body = {}; try { body = init.body ? JSON.parse(init.body) : {}; } catch { /* ignore */ }
    try {
      const r = await handle(method, p, url.searchParams, body);
      if (r.raw !== undefined) return new Response(r.raw, { status: 200, headers: { "Content-Type": r.type } });
      return new Response(JSON.stringify(r.body), { status: r.status, headers: { "Content-Type": "application/json" } });
    } catch (e) {
      if (e instanceof E) return new Response(JSON.stringify({ error: e.message, ...e.extra }), { status: e.status, headers: { "Content-Type": "application/json" } });
      console.error(e); return new Response(JSON.stringify({ error: "Unexpected error." }), { status: 500, headers: { "Content-Type": "application/json" } });
    }
  };
})();
