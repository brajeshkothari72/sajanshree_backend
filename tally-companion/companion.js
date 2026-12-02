#!/usr/bin/env node
//
// Sajan Shree — TallyPrime WhatsApp companion service.
//
// Runs on the shop PC next to TallyPrime. TDL posts one invoice here when a sales
// voucher is saved; this process answers instantly, then forwards to the backend
// on its own time.
//
// WHY THIS EXISTS AT ALL
// TDL could call our HTTPS API directly. We don't, for two reasons:
//   1. Tally documents no timeout or async flag on its HTTP actions. A slow or
//      unreachable endpoint appears to block the voucher screen — meaning a
//      flaky shop connection would freeze the till mid-bill. Answering from
//      localhost in ~1ms makes that impossible.
//   2. There is nowhere safe in a plain-text TDL file to keep an API key, and no
//      retry story if the internet is down. Both live here instead.
//
// Deliberately ZERO npm dependencies: the till needs Node and nothing else, so
// deployment is "copy folder, run". Node 18+ for built-in fetch.

const http = require("node:http");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const crypto = require("node:crypto");

// ---------------------------------------------------------------- configuration

const CONFIG_PATH = process.env.TALLY_COMPANION_CONFIG || path.join(__dirname, "config.json");

function loadConfig() {
  let fileConfig = {};
  try {
    // Strip a leading BOM. This file gets hand-edited on a Windows till, and
    // PowerShell's Set-Content -Encoding utf8, Notepad and several editors all
    // write one; JSON.parse rejects it with an error that names an invisible
    // character, which is a miserable thing to debug on site.
    const text = fs.readFileSync(CONFIG_PATH, "utf8").replace(/^﻿/, "");
    fileConfig = JSON.parse(text);
  } catch (error) {
    if (error.code !== "ENOENT") {
      console.error(`Could not parse ${CONFIG_PATH}: ${error.message}`);
      process.exit(1);
    }
  }

  const config = {
    port: Number(process.env.TALLY_COMPANION_PORT || fileConfig.port || 5111),
    apiBaseUrl: process.env.TALLY_API_BASE_URL || fileConfig.apiBaseUrl || "",
    apiKey: process.env.TALLY_API_KEY || fileConfig.apiKey || "",
    queueDir: fileConfig.queueDir || path.join(__dirname, "queue"),
    deadLetterDir: fileConfig.deadLetterDir || path.join(__dirname, "dead-letter"),
    logFile: fileConfig.logFile || path.join(__dirname, "companion.log"),
    pollIntervalMs: Number(fileConfig.pollIntervalMs || 15000),
    requestTimeoutMs: Number(fileConfig.requestTimeoutMs || 20000),
    maxAttempts: Number(fileConfig.maxAttempts || 12),
    // How long a queued bill waits for Tally to come back before it is
    // dead-lettered. Counted in elapsed time, not attempts: Tally being shut
    // overnight is normal, and 12 tries is barely an hour.
    tallyPatienceMs: Number(fileConfig.tallyPatienceMs || 24 * 3600_000),
    // How often to ask the backend for work. Ten seconds is the gap between
    // the counter tapping Send and the message going; anything slower feels
    // broken to someone standing there holding a parcel.
    counterPollMs: Number(fileConfig.counterPollMs || 10000),
    tallyGatewayUrl: fileConfig.tallyGatewayUrl || "http://127.0.0.1:9000",
    tallyTimeoutMs: Number(fileConfig.tallyTimeoutMs || 20000),
  };

  // Only fatal when actually running the service. When this file is required by
  // a test to exercise the payload logic, missing config is irrelevant.
  if ((!config.apiBaseUrl || !config.apiKey) && require.main === module) {
    console.error(
      `Missing apiBaseUrl or apiKey. Set them in ${CONFIG_PATH} ` +
        `(copy config.example.json) or via TALLY_API_BASE_URL / TALLY_API_KEY.`
    );
    process.exit(1);
  }
  config.apiBaseUrl = config.apiBaseUrl.replace(/\/+$/, "");
  return config;
}

const config = loadConfig();

// ----------------------------------------------------- bank reconciliation
//
// This company's operating bank ledger, found empirically against real
// vouchers - not guessed from its name. Several similarly-named SBI ledgers
// exist in these books (a loan, a second current account); this one was
// confirmed by matching real voucher activity against party names already
// known from a real statement, which is the only thing that actually proved
// it out of the candidates.
const BANK_LEDGER_NAME = config.bankLedgerName || "State Bank of India";
const BANK_ACCOUNT_NUMBER = config.bankAccountNumber || "41662720974";

// Duplicated from utils/reconciliation/parseTallyLedger.js rather than
// required from it. The companion's README is explicit that it deploys by
// copying this one folder onto the till, with nothing outside it needed -
// reaching across to utils/ would work on this development machine, where
// the whole repo happens to be checked out, and silently fail on a real
// till that only ever received this folder.
//
// Two things found by reading a real company's real vouchers, not assumed
// from Tally's documentation:
//
// 1. Receipt, Payment and Contra vouchers carry their lines under
//    ALLLEDGERENTRIES.LIST, not LEDGERENTRIES.LIST - the tag every Sales
//    voucher query in this file already uses successfully. Asking for the
//    wrong one does not error, it returns zero entries, which looks exactly
//    like "no bank activity that month" rather than the parsing gap it is.
//
// 2. The sign on the bank ledger's own line is the OPPOSITE of the bank
//    statement's own wording for the identical movement: a Receipt (money
//    arriving) posts NEGATIVE here, because the bank is an asset in the
//    books and a receipt is a debit to it. Confirmed against a real Receipt
//    and a real Payment voucher before trusting it.
function parseTallyLedgerEntries(rawXml, bankLedgerName) {
  const transactions = [];
  const multiParty = [];

  for (const block of rawXml.split("<VOUCHER ").slice(1)) {
    const voucherType = (/<VOUCHERTYPENAME>([^<]*)/.exec(block) || [, ""])[1];
    if (!["Receipt", "Payment", "Contra"].includes(voucherType)) continue;

    const voucherNumber = (/<VOUCHERNUMBER>([^<]*)/.exec(block) || [, ""])[1].trim();
    const dateMatch = /<DATE[^>]*>(\d{8})/.exec(block);
    const dateRaw = dateMatch ? dateMatch[1] : "";
    // UTC midnight, not local: a local-midnight Date printed with toISOString()
    // lands a day EARLY on this IST till, so a voucher dated 2 April showed as
    // 1 April - and the date is exactly what a person matching by hand reads.
    const date = dateRaw
      ? new Date(Date.UTC(Number(dateRaw.slice(0, 4)), Number(dateRaw.slice(4, 6)) - 1, Number(dateRaw.slice(6, 8))))
      : null;
    // The voucher's own id: numbers shift under Auto Renumber, this does not,
    // so a match made by hand last week can still find its voucher.
    const guid = (/<GUID>([^<]*)/.exec(block) || [, ""])[1].trim();

    const entries = block.split("<ALLLEDGERENTRIES.LIST>").slice(1).map((entry) => {
      const name = String((/<LEDGERNAME>([^<]*)/.exec(entry) || [, ""])[1])
        .replace(/&#13;|&#10;/g, " ")
        .replace(/&amp;/g, "&")
        .replace(/&apos;/g, "'")
        .trim();
      const amount = Number((/<AMOUNT>([^<]*)/.exec(entry) || [, "0"])[1]);
      return { name, amount };
    });

    const bankLine = entries.find((e) => e.name === bankLedgerName);
    if (!bankLine || !bankLine.amount) continue;

    const direction = bankLine.amount < 0 ? "in" : "out";
    const amount = Math.abs(bankLine.amount);
    const otherLines = entries.filter((e) => e.name !== bankLedgerName && e.name);
    if (otherLines.length > 1) multiParty.push({ voucherNumber, names: otherLines.map((e) => e.name) });

    transactions.push({
      date,
      dateRaw: date ? date.toISOString().slice(0, 10) : "",
      direction,
      amount,
      partyKey: otherLines[0]?.name || null,
      voucherType,
      voucherNumber,
      guid,
    });
  }

  return { transactions, multiParty };
}

// ------------------------------------------------------------------------ logs

function log(level, message) {
  const line = `${new Date().toISOString()} ${level} ${message}`;
  console.log(line);
  // Append-only and best-effort: a full disk or a locked file must never stop us
  // accepting invoices from Tally.
  try {
    fs.appendFileSync(config.logFile, line + "\n");
  } catch {
    /* ignore */
  }
}

// ----------------------------------------------------------------- the payload
//
// TDL builds its request body from a Report, and the JSON that comes out is
// wrapped in the report/part/field structure rather than being the flat object we
// want. Rather than depend on a shape we haven't verified against a real Tally
// build yet, walk whatever arrives and pull the fields out by name.

const FIELD_ALIASES = {
  voucherGuid: ["voucherguid", "guid", "vchguid", "masterid"],
  voucherNumber: ["vouchernumber", "vchno", "voucherno", "invoiceno", "billno"],
  voucherType: ["vouchertype", "vchtype"],
  voucherDate: ["voucherdate", "date", "vchdate"],
  companyName: ["companyname", "company", "svcurrentcompany"],
  partyLedgerName: ["partyledgername", "partyname", "party", "ledgername"],
  partyPhone: ["partyphone", "mobile", "phone", "ledgermobile", "whatsappno"],
  phoneCapturedAtBilling: ["phonecapturedatbilling", "phonecaptured", "newnumber"],
  amount: ["amount", "total", "billamount", "invoiceamount"],
};

function flatten(node, into = new Map()) {
  if (node === null || typeof node !== "object") return into;
  if (Array.isArray(node)) {
    for (const item of node) flatten(item, into);
    return into;
  }
  for (const [key, value] of Object.entries(node)) {
    if (value !== null && typeof value === "object") {
      flatten(value, into);
    } else {
      // First occurrence wins — TDL tends to emit the meaningful value before any
      // repeated/echoed copies further down the report.
      const k = key.toLowerCase().replace(/[^a-z0-9]/g, "");
      if (!into.has(k)) into.set(k, value);
    }
  }
  return into;
}

function normalizePayload(raw) {
  const flat = flatten(raw);
  const out = {};
  for (const [field, aliases] of Object.entries(FIELD_ALIASES)) {
    for (const alias of aliases) {
      if (flat.has(alias) && String(flat.get(alias) ?? "").trim() !== "") {
        out[field] = flat.get(alias);
        break;
      }
    }
  }
  return out;
}

// ----------------------------------------------------------------- disk queue
//
// Files on disk, not an in-memory array: the till gets switched off at closing
// time, and an invoice accepted at 8:59pm must still be sent tomorrow morning.

async function ensureDirs() {
  await fsp.mkdir(config.queueDir, { recursive: true });
  await fsp.mkdir(config.deadLetterDir, { recursive: true });
  await fsp.mkdir(slipDir(), { recursive: true });
}

function safeName(value) {
  return String(value || "unknown").replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 80);
}

// One operator "Yes" must always produce one message.
//
// TallyPrime fires the hook two or three times per confirmation (payload / empty
// body / payload, all within about a second), and those are mechanical, not a
// decision. A second genuine Yes — the operator deliberately asking again, maybe
// because the first message went to a wrong number — is a new instruction and
// must send.
//
// Everything within the window counts as one confirmation and gets one token;
// anything later is a new confirmation with a new token. The backend sends
// whenever the token is one it has not already acted on, so a human Yes is never
// swallowed while retries of the same job stay safe.
const CONFIRMATION_WINDOW_MS = 20000;
const recentConfirmations = new Map();

function confirmationToken(payload) {
  // The voucher number is in the key because a send started from the phone
  // has no GUID yet - every one of them carries the same all-zeros
  // placeholder, so without this two different bills sent seconds apart
  // would share a token and the backend would send only the first.
  const key = [payload.voucherGuid, payload.voucherNumber, payload.amount, payload.partyPhone].join("|");
  const now = Date.now();

  for (const [k, seen] of recentConfirmations) {
    if (now - seen.at > CONFIRMATION_WINDOW_MS) recentConfirmations.delete(k);
  }

  const seen = recentConfirmations.get(key);
  if (seen) return { token: seen.token, repeat: true };

  const token = `${payload.voucherGuid || "vch"}:${payload.voucherNumber || ""}:${now}`;
  recentConfirmations.set(key, { token, at: now });
  return { token, repeat: false };
}

// A dispatch slip photographed at the counter, picked up from a watched folder.
//
// This matches how the shop actually decides: answer No in Tally while the goods
// are still being loaded, drop the photo in, then Alt+J → Yes once it is ready.
// No app, no login, no second system to learn — a folder someone can open from
// the desktop and paste a photo into.
//
// Matched on the digits of the voucher number, so "441.jpg" finds 2026-27/441.
// Voucher numbers contain a slash, which Windows will not allow in a filename,
// and asking a busy counter to retype "2026-27-441" invites mismatches.
const SLIP_EXTENSIONS = [".jpg", ".jpeg", ".png"];
const MAX_SLIP_BYTES = 8 * 1024 * 1024;

// --- reaching this from a phone on the shop wifi -------------------------
//
// The counter photographs the dispatch slip with a phone. For that the page
// has to be reachable from the wifi, which means this port is no longer
// loopback-only and the old "it is local, so it needs no login" reasoning
// stops holding.
//
// So two rules, both enforced in the request handler:
//   - /enqueue and /health stay loopback-only. /enqueue is what sends a
//     WhatsApp message as the business; it must never be reachable from the
//     wifi, with or without a token.
//   - the slip pages are reachable from the wifi, but only with ?k=<token>.
//
// The token is generated once and kept in slip-token.txt (gitignored). It is
// baked into the bookmark saved on the phone, so nobody types it.
const TOKEN_PATH = path.join(__dirname, "slip-token.txt");

function slipToken() {
  try {
    const existing = fs.readFileSync(TOKEN_PATH, "utf8").trim();
    if (existing) return existing;
  } catch { /* first run */ }
  const fresh = crypto.randomBytes(8).toString("hex");
  fs.writeFileSync(TOKEN_PATH, fresh);
  return fresh;
}

const SLIP_TOKEN = slipToken();
const SLIP_PATHS = new Set(["/", "/slip", "/slip-image", "/recent-vouchers", "/send"]);

// ::ffff:127.0.0.1 is how a v4 loopback arrives on a dual-stack socket.
const LOOPBACK = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);

// The address a phone on the shop wifi should use.
function lanAddress() {
  for (const entries of Object.values(os.networkInterfaces())) {
    for (const e of entries || []) {
      if (e.family === "IPv4" && !e.internal) return e.address;
    }
  }
  return null;
}

function slipDir() {
  return config.slipDir || path.join(__dirname, "dispatch-slips");
}

// The last few sales bills, for the upload page's dropdown.
async function recentVouchers(limit = 25) {
  const today = new Date();
  const from = new Date(today.getTime() - 30 * 86400000);
  const ymd = (d) =>
    `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}`;

  const body = `<ENVELOPE>
<HEADER><VERSION>1</VERSION><TALLYREQUEST>Export</TALLYREQUEST><TYPE>Collection</TYPE><ID>RecentVch</ID></HEADER>
<BODY><DESC><STATICVARIABLES>
<SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT>
<SVFROMDATE TYPE="Date">${ymd(from)}</SVFROMDATE>
<SVTODATE TYPE="Date">${ymd(today)}</SVTODATE>
</STATICVARIABLES>
<TDL><TDLMESSAGE>
<COLLECTION NAME="RecentVch" ISINITIALIZE="Yes">
<TYPE>Voucher</TYPE>
<NATIVEMETHOD>VoucherNumber</NATIVEMETHOD>
<NATIVEMETHOD>VoucherTypeName</NATIVEMETHOD>
<NATIVEMETHOD>Date</NATIVEMETHOD>
<NATIVEMETHOD>PartyLedgerName</NATIVEMETHOD>
<NATIVEMETHOD>LedgerEntries</NATIVEMETHOD>
</COLLECTION>
</TDLMESSAGE></TDL>
</DESC></BODY></ENVELOPE>`;

  const xml = await tallyRequest(body, "recent vouchers");
  if (!xml) return [];

  const rows = [];
  for (const block of xml.split("<VOUCHER ").slice(1)) {
    if (!/<VOUCHERTYPENAME>Sales</i.test(block)) continue;
    const get = (name) => {
      const m = new RegExp("<" + name + "[^>]*>([^<]*)").exec(block);
      return m ? m[1].trim() : "";
    };
    let amount = "";
    for (const entry of block.split("<LEDGERENTRIES.LIST>").slice(1)) {
      if (!/<ISPARTYLEDGER[^>]*>\s*Yes/i.test(entry)) continue;
      const m = /<AMOUNT[^>]*>([^<]*)/.exec(entry);
      if (m) {
        amount = Math.abs(Number(m[1])).toLocaleString("en-IN", { maximumFractionDigits: 0 });
      }
      break;
    }
    const date = get("DATE");
    rows.push({ voucherNumber: get("VOUCHERNUMBER"), party: get("PARTYLEDGERNAME"), amount, date });
  }
  rows.sort((a, b) => String(b.date).localeCompare(String(a.date)));
  return rows.slice(0, limit);
}

// Longest match wins: "441" must not be claimed by a file named "4410".
function matchingSlips(digits, names) {
  return names
    .filter((n) => SLIP_EXTENSIONS.includes(path.extname(n).toLowerCase()))
    .filter((n) => {
      const stem = path.basename(n, path.extname(n)).replace(/[^0-9]/g, "");
      return stem && (digits.endsWith(stem) || stem.endsWith(digits));
    })
    .sort((a, b) => b.length - a.length);
}

// Which slip, if any, belongs to a voucher - for the bill list on the phone.
//
// A sent slip was renamed "<timestamp>-441.jpg" when it was filed, and those
// leading digits would defeat the matcher, so the prefix is stripped first.
// Sent ones are still worth showing: "already sent" is the answer to "did I
// already do this bill?", which is the question actually being asked.
async function slipFor(voucherNumber) {
  const digits = String(voucherNumber || "").replace(/[^0-9]/g, "");
  if (!digits) return null;

  const pending = await fsp.readdir(slipDir()).catch(() => []);
  const hit = matchingSlips(digits, pending)[0];
  if (hit) return { state: "waiting", name: hit };

  const sentDir = path.join(slipDir(), "sent");
  const sent = await fsp.readdir(sentDir).catch(() => []);
  const bare = new Map(sent.map((n) => [n.replace(/^[0-9]+-/, ""), n]));
  const match = matchingSlips(digits, [...bare.keys()])[0];
  if (match) return { state: "sent", name: bare.get(match) };

  return null;
}

// Resolve a voucher to a slip file on disk, wherever it was filed.
async function slipPath(voucherNumber) {
  const found = await slipFor(voucherNumber);
  if (!found) return null;
  return found.state === "sent"
    ? path.join(slipDir(), "sent", found.name)
    : path.join(slipDir(), found.name);
}

async function findSlip(voucherNumber) {
  const digits = String(voucherNumber || "").replace(/\D/g, "");
  if (!digits) return null;

  let names;
  try {
    names = await fsp.readdir(slipDir());
  } catch {
    return null; // folder not created yet — nothing to do
  }

  const candidates = matchingSlips(digits, names);

  for (const name of candidates) {
    const full = path.join(slipDir(), name);
    try {
      const stat = await fsp.stat(full);
      if (stat.size > MAX_SLIP_BYTES) {
        log("WARN", `Dispatch slip ${name} is ${(stat.size / 1048576).toFixed(1)} MB — too large, skipping`);
        continue;
      }
      const bytes = await fsp.readFile(full);
      return { name, full, base64: bytes.toString("base64") };
    } catch {
      /* being written right now — the next confirmation will find it */
    }
  }
  return null;
}

async function enqueue(payload) {
  const job = {
    payload,
    attempts: 0,
    firstSeenAt: new Date().toISOString(),
    nextAttemptAt: 0,
  };
  const name = `${Date.now()}-${safeName(payload.voucherGuid || payload.voucherNumber)}.json`;
  const finalPath = path.join(config.queueDir, name);

  // Write to a temp name then rename: rename is atomic, so the worker can never
  // pick up a half-written file mid-flush.
  const tempPath = `${finalPath}.tmp`;
  await fsp.writeFile(tempPath, JSON.stringify(job, null, 2), "utf8");
  await fsp.rename(tempPath, finalPath);
  return name;
}

// --------------------------------------------------------------- http listener

function readBody(req, limitBytes = 1_000_000) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > limitBytes) {
        reject(new Error("Body too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function json(res, status, body) {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Content-Length": Buffer.byteLength(text),
  });
  res.end(text);
}

// Body handling for the routes Tally calls itself (/upload-statement,
// /reconcile), brought up to what /enqueue already does for the same reasons:
//
// - TallyPrime fires more than one request per HTTP Request action, and some
//   arrive with an empty body. Parsing that unconditionally threw "Unexpected
//   end of JSON input", answered 500, and the add-on then showed "could not
//   reach the companion" when it had reached it fine.
// - Tally's request bodies have to be taken as found, not as documented, so a
//   body that does not parse is dumped byte for byte rather than lost.
//
// Returns the parsed body, or null once it has already answered.
async function readTallyBody(req, res, label, limitBytes = 10_000) {
  const rawText = await readBody(req, limitBytes);
  if (!rawText.trim()) {
    log("INFO", `${label}: ignoring an empty request from Tally`);
    json(res, 204, { ok: true, ignored: "empty body" });
    return null;
  }
  // The first 300 bytes, always: what Tally actually rendered into the body is
  // the one thing that has been wrong every time so far, and a body that parses
  // but is missing a field is otherwise indistinguishable from a good one.
  // A statement uploaded from the browser page is a few hundred KB of base64 -
  // the length is the useful part there, not a screenful of it in the log.
  log("INFO", `${label}: received ${Buffer.byteLength(rawText)} bytes` +
    (rawText.length < 1000 ? `: ${rawText}` : ""));
  try {
    const parsed = JSON.parse(rawText);

    // TallyPrime fires the same payload twice (payload / empty / payload). No
    // duplicate guard here, unlike /enqueue, and deliberately: /enqueue can
    // answer a repeat with success because accepting the job IS the work. These
    // routes do work that can fail, so a blanket "already done" reply to the
    // repeat would have the add-on report success for an upload that failed.
    // Both are safe to run twice - an upsert, and a read-only match.

    // The fields arrive nested - {"ENVELOPE":{"statement":{"path":...}}} -
    // wherever the TDL report happens to put them. Read at the top level, the
    // path was never found, the call answered 400 without a word, and the
    // add-on reported that as "could not reach the companion". flatten() finds
    // them at any depth and lowercases the keys, as /enqueue already relies on.
    return Object.fromEntries(flatten(parsed));
  } catch (parseError) {
    const dump = path.join(__dirname, "last-bad-body.txt");
    try {
      fs.writeFileSync(
        dump,
        `${new Date().toISOString()}\n${label}\nparse error: ${parseError.message}\n` +
          `byte length: ${Buffer.byteLength(rawText)}\n--- raw body follows ---\n${rawText}`
      );
    } catch {
      /* ignore */
    }
    log("WARN", `${label}: body is not JSON (${Buffer.byteLength(rawText)} bytes): ${parseError.message} - written to ${dump}`);
    json(res, 400, { ok: false, message: "Body must be JSON" });
    return null;
  }
}

const server = http.createServer(async (req, res) => {
  const { pathname, searchParams } = new URL(req.url, "http://companion");

  if (!LOOPBACK.has(req.socket.remoteAddress)) {
    if (!SLIP_PATHS.has(pathname) || searchParams.get("k") !== SLIP_TOKEN) {
      log("WARN", `Refused ${req.method} ${pathname} from ${req.socket.remoteAddress}`);
      return json(res, 403, { ok: false, message: "Not allowed from this device." });
    }
  }

  if (req.method === "GET" && pathname === "/health") {
    const queued = await fsp.readdir(config.queueDir).catch(() => []);
    return json(res, 200, {
      ok: true,
      queued: queued.filter((f) => f.endsWith(".json")).length,
      apiBaseUrl: config.apiBaseUrl,
    });
  }

  // --- dispatch slip upload page ------------------------------------------
  //
  // Served from the companion rather than built as a separate app: it already
  // runs an HTTP server on this machine, so there is nothing extra to install,
  // start or keep alive. Bound to 127.0.0.1 like everything else, so it is
  // reachable from this till and nowhere else — which is why it needs no login.
  if (req.method === "GET" && (pathname === "/" || pathname === "/slip")) {
    try {
      const html = await fsp.readFile(path.join(__dirname, "slip-page.html"));
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Content-Length": html.length });
      return res.end(html);
    } catch {
      return json(res, 500, { ok: false, message: "slip-page.html is missing" });
    }
  }

  // Recent sales bills, so the counter picks from a list instead of retyping a
  // voucher number — mistyping it means the slip silently never attaches.
  if (req.method === "GET" && pathname === "/recent-vouchers") {
    const bills = await recentVouchers();
    for (const bill of bills) bill.slip = await slipFor(bill.voucherNumber);
    return json(res, 200, bills);
  }

  // The slip already on a bill, so he can look at it instead of guessing.
  if (req.method === "GET" && pathname === "/slip-image") {
    const full = await slipPath(searchParams.get("v"));
    const bytes = full ? await fsp.readFile(full).catch(() => null) : null;
    if (!bytes) return json(res, 404, { ok: false, message: "No slip on that bill." });
    res.writeHead(200, {
      "Content-Type": full.toLowerCase().endsWith(".png") ? "image/png" : "image/jpeg",
      "Content-Length": bytes.length,
      "Cache-Control": "no-store",
    });
    return res.end(bytes);
  }

  // Send an invoice from the phone, instead of walking back to Tally to
  // press Alt+J.
  //
  // Only a voucher number crosses the wire. Everything that decides what the
  // customer receives - the total, the items, the number it goes to - is read
  // from Tally here, so a caller on the wifi cannot dictate any of it.
  //
  // Nothing is checked against Tally now, on purpose. The job is queued with
  // no amount, which is the existing signal to enrich it before forwarding;
  // if Tally is shut the queue simply waits and sends when it reopens.
  if (req.method === "POST" && pathname === "/send") {
    try {
      const body = JSON.parse(await readBody(req, 100_000));
      const voucherNumber = String(body.voucherNumber || "").trim();
      const partyLedgerName = String(body.partyLedgerName || "").trim();
      if (!voucherNumber || !partyLedgerName) {
        return json(res, 400, { ok: false, message: "Need the bill number and the party." });
      }

      const payload = {
        voucherNumber,
        partyLedgerName,
        voucherType: "Sales",
        // The all-zeros placeholder TDL sends for an unsaved voucher, which
        // enrichment already knows to replace with the real GUID.
        voucherGuid: "00000000-0000-0000-0000-000000000000",
        // Left out on purpose when the caller has none: see buildVoucherQuery.
        ...(body.companyName ? { companyName: String(body.companyName) } : {}),
      };

      const { token, repeat } = confirmationToken(payload);
      if (repeat) {
        log("INFO", `Ignoring a second Send tap for ${voucherNumber}`);
        return json(res, 200, { ok: true, duplicate: true });
      }
      payload.sendToken = token;

      const slip = await findSlip(voucherNumber);
      if (slip) {
        payload.slipImageBase64 = slip.base64;
        payload.slipFileName = slip.name;
      }

      const name = await enqueue(payload);
      log("INFO", `Send requested from ${req.socket.remoteAddress} for ${voucherNumber}` +
        (slip ? ` with slip ${slip.name}` : " with no slip"));
      drain().catch(() => {});
      return json(res, 202, { ok: true, queued: name, slip: slip ? slip.name : null });
    } catch (error) {
      log("WARN", `Send request failed: ${error.message}`);
      return json(res, 500, { ok: false, message: error.message });
    }
  }

  // The reconciliation page, opened from the Tally menu. Loopback-only (not in
  // SLIP_PATHS), like the routes it calls: it can upload a statement and read
  // the books, which nobody on the shop wifi should be able to do.
  if (req.method === "GET" && pathname === "/recon") {
    try {
      const html = await fsp.readFile(path.join(__dirname, "recon-page.html"));
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Content-Length": html.length });
      return res.end(html);
    } catch {
      return json(res, 500, { ok: false, message: "recon-page.html is missing" });
    }
  }

  // --- bank reconciliation ---------------------------------------------------
  //
  // Deliberately loopback-only (not in SLIP_PATHS): /upload-statement lets the
  // caller name any file on this disk for the companion to read. Tally itself
  // is the only caller - same machine, same trust boundary as /enqueue - and
  // that is what makes this safe without needing a file-picker dialog TDL
  // cannot show anyway.
  if (req.method === "POST" && pathname === "/upload-statement") {
    try {
      const body = await readTallyBody(req, res, "upload-statement", 6_000_000);
      if (!body) return;
      // Two ways in. The browser page sends the file itself, picked with a real
      // file chooser; the first Tally add-on sent a path for this to read from
      // disk. TDL cannot read a response back or show a file dialog, which is
      // why the page exists at all.
      let fileBytes;
      let source;
      if (body.base64) {
        fileBytes = Buffer.from(String(body.base64), "base64");
        source = String(body.filename || "the uploaded file");
      } else {
        const filePath = String(body.path || "").trim();
        if (!filePath) {
          log("WARN", "upload-statement: neither a file nor a path in the request");
          return json(res, 400, { ok: false, message: "No file given." });
        }
        try {
          fileBytes = await fsp.readFile(filePath);
          source = filePath;
        } catch (error) {
          log("WARN", `Statement upload: could not read ${filePath}: ${error.message}`);
          return json(res, 400, { ok: false, message: `Could not open that file: ${error.message}` });
        }
      }

      const response = await fetch(`${config.apiBaseUrl}/api/reconciliation/statements/from-till`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Api-Key": config.apiKey },
        body: JSON.stringify({
          accountNumber: BANK_ACCOUNT_NUMBER,
          bankProfile: "sbi",
          base64: fileBytes.toString("base64"),
        }),
        signal: AbortSignal.timeout(config.requestTimeoutMs),
      });
      const result = await response.json().catch(() => ({}));

      if (!response.ok) {
        log("WARN", `Statement upload rejected by backend: ${result.message || response.status}`);
        return json(res, response.status, result);
      }

      log("INFO", `Statement uploaded from ${source}: ${result.transactionCount} transactions, ${result.periodFrom} to ${result.periodTo}`);
      return json(res, 200, result);
    } catch (error) {
      log("WARN", `Statement upload failed: ${error.message}`);
      return json(res, 500, { ok: false, message: error.message });
    }
  }

  // Matches a person made by hand on the reconciliation page. The page never
  // sees the API key or the account number - this adds them, as it does for
  // the upload. Plain JSON, not readTallyBody: that flattens the body, which
  // is right for Tally's nested scalars and would wreck the arrays here.
  if (req.method === "POST" && (pathname === "/manual-match" || pathname === "/manual-match/undo")) {
    try {
      let body;
      try {
        body = JSON.parse(await readBody(req, 100_000));
      } catch {
        return json(res, 400, { ok: false, message: "Body must be JSON" });
      }

      const undo = pathname === "/manual-match/undo";
      const target = undo
        ? `${config.apiBaseUrl}/api/reconciliation/manual-matches/${encodeURIComponent(String(body.id || ""))}/undo`
        : `${config.apiBaseUrl}/api/reconciliation/manual-matches`;
      if (undo && !body.id) return json(res, 400, { ok: false, message: "No match id given." });

      const response = await fetch(target, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Api-Key": config.apiKey },
        body: JSON.stringify(undo ? {} : { ...body, accountNumber: BANK_ACCOUNT_NUMBER }),
        signal: AbortSignal.timeout(config.requestTimeoutMs),
      });
      const result = await response.json().catch(() => ({}));
      log(response.ok ? "INFO" : "WARN",
        `${undo ? "Undo" : "Manual match"}: ${response.ok ? "ok" : result.message || response.status}` +
        (undo ? ` (${body.id})` : ` (${(body.bankKeys || []).length} bank + ${(body.bookGuids || []).length} Tally)`));
      return json(res, response.status, result);
    } catch (error) {
      log("WARN", `Manual match failed: ${error.message}`);
      return json(res, 500, { ok: false, message: error.message });
    }
  }

  // Tally asks for its own vouchers on the bank ledger, for a date range, to
  // be matched against whatever statement was most recently uploaded for
  // this account. Nothing here writes anything back into Tally - that is the
  // "create the missing voucher" button, a deliberately separate, later step.
  if (req.method === "POST" && pathname === "/reconcile") {
    try {
      const body = await readTallyBody(req, res, "reconcile");
      if (!body) return;
      const fromDate = String(body.fromdate || "").trim(); // YYYYMMDD
      const toDate = String(body.todate || "").trim();
      if (!/^\d{8}$/.test(fromDate) || !/^\d{8}$/.test(toDate)) {
        log("WARN", `reconcile: bad dates from=${fromDate} to=${toDate}`);
        return json(res, 400, { ok: false, message: "Need fromDate and toDate as YYYYMMDD." });
      }

      let booksTransactions;
      try {
        ({ transactions: booksTransactions } = await readBankLedger(fromDate, toDate));
      } catch (error) {
        return json(res, 502, { ok: false, message: error.message });
      }
      log("INFO", `Reconcile ${fromDate}-${toDate}: ${booksTransactions.length} books-side transactions on ${BANK_LEDGER_NAME}`);

      const response = await fetch(`${config.apiBaseUrl}/api/reconciliation/match`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Api-Key": config.apiKey },
        body: JSON.stringify({
          accountNumber: BANK_ACCOUNT_NUMBER,
          periodFrom: `${fromDate.slice(0, 4)}-${fromDate.slice(4, 6)}-${fromDate.slice(6, 8)}`,
          periodTo: `${toDate.slice(0, 4)}-${toDate.slice(4, 6)}-${toDate.slice(6, 8)}`,
          booksTransactions,
        }),
        signal: AbortSignal.timeout(config.requestTimeoutMs),
      });
      const result = await response.json().catch(() => ({}));

      if (!response.ok) {
        log("WARN", `Reconcile match rejected by backend: ${result.message || response.status}`);
        return json(res, response.status, result);
      }

      log("INFO", `Reconcile result: matched=${result.matched} bankOnly=${result.bankOnly?.length} booksOnly=${result.booksOnly?.length}`);
      return json(res, 200, result);
    } catch (error) {
      log("WARN", `Reconcile failed: ${error.message}`);
      return json(res, 500, { ok: false, message: error.message });
    }
  }

  if (req.method === "POST" && pathname === "/slip") {
    try {
      const body = JSON.parse(await readBody(req, 12_000_000));
      const digits = String(body.voucherNumber || "").replace(/\D/g, "");
      if (!digits) return json(res, 400, { ok: false, message: "Enter a voucher number." });
      if (!body.base64) return json(res, 400, { ok: false, message: "No photo received." });

      const bytes = Buffer.from(body.base64, "base64");
      if (bytes.length > MAX_SLIP_BYTES) {
        return json(res, 400, { ok: false, message: "That photo is over 8 MB." });
      }
      // Name it after the bill's sequence number, not every digit in the
      // voucher: "2026-27/451" should save as 451.jpg, matching what is printed
      // on the bill and what the folder convention documents. Stripping all
      // digits gave "202627451", which still matched but read as nonsense to
      // anyone looking in the folder.
      const seq = (/(\d+)(?!.*\d)/.exec(String(body.voucherNumber)) || [, digits])[1];
      const ext = (path.extname(body.fileName || "") || ".jpg").toLowerCase();
      const savedAs = `${seq}${SLIP_EXTENSIONS.includes(ext) ? ext : ".jpg"}`;

      await fsp.mkdir(slipDir(), { recursive: true });
      await fsp.writeFile(path.join(slipDir(), savedAs), bytes);
      log("INFO", `Dispatch slip uploaded for voucher ${body.voucherNumber} as ${savedAs}`);
      return json(res, 200, { ok: true, savedAs });
    } catch (error) {
      log("WARN", `Slip upload failed: ${error.message}`);
      return json(res, 500, { ok: false, message: error.message });
    }
  }

  if (req.method !== "POST" || pathname !== "/enqueue") {
    return json(res, 404, { ok: false, message: "Not found" });
  }

  try {
    const rawText = await readBody(req);

    // TallyPrime fires more than one request per HTTP Request action — observed
    // as payload / empty / payload. The empty one is not an error and must not
    // be logged as one, or the log is three-quarters noise.
    if (!rawText.trim()) {
      return json(res, 204, { ok: true, ignored: "empty body" });
    }

    let parsed;
    try {
      parsed = JSON.parse(rawText);
    } catch (parseError) {
      // Dump the exact bytes. TallyPrime's JSON output has to be taken as found,
      // not as documented, and a truncated log line is useless for diagnosing it.
      const dump = path.join(__dirname, "last-bad-body.txt");
      try {
        fs.writeFileSync(
          dump,
          `${new Date().toISOString()}\n` +
            `parse error: ${parseError.message}\n` +
            `byte length: ${Buffer.byteLength(rawText)}\n` +
            `--- raw body follows ---\n${rawText}`
        );
      } catch {
        /* ignore */
      }
      log(
        "WARN",
        `Rejected non-JSON body (${Buffer.byteLength(rawText)} bytes): ` +
          `${parseError.message} — full body written to ${dump}`
      );
      return json(res, 400, { ok: false, message: "Body must be JSON" });
    }

    const payload = normalizePayload(parsed);
    const missing = ["voucherGuid", "voucherNumber", "partyLedgerName"].filter(
      (field) => !String(payload[field] || "").trim()
    );
    if (missing.length) {
      log("WARN", `Rejected payload missing ${missing.join(", ")}: ${rawText.slice(0, 300)}`);
      return json(res, 400, { ok: false, message: `Missing: ${missing.join(", ")}` });
    }

    // Stamp this confirmation. Tally's repeats within the window share a token;
    // a later Yes gets a new one and therefore always sends.
    const { token, repeat } = confirmationToken(payload);
    if (repeat) {
      log("INFO", `Ignoring Tally's repeat fire for ${payload.voucherNumber}`);
      return json(res, 200, { ok: true, duplicate: true });
    }
    payload.sendToken = token;

    // Attach the dispatch slip if one is waiting. Read at confirmation time,
    // not at send time: the operator put it there deliberately just now, and a
    // retry hours later must use the same photo rather than whatever happens to
    // be in the folder by then.
    const slip = await findSlip(payload.voucherNumber);
    if (slip) {
      payload.slipImageBase64 = slip.base64;
      payload.slipFileName = slip.name;
      log("INFO", `Attached dispatch slip ${slip.name} to ${payload.voucherNumber}`);
    }

    const name = await enqueue(payload);
    log("INFO", `Queued ${payload.voucherNumber} for ${payload.partyLedgerName} as ${name}`);

    // Answer immediately. Tally is blocked on this response, so nothing slow may
    // happen before it — the forward to the backend is the worker's job.
    json(res, 200, { ok: true, queued: true });
    setImmediate(() => drain().catch(() => {}));
  } catch (error) {
    log("ERROR", `Enqueue failed: ${error.message}`);
    json(res, 500, { ok: false, message: error.message });
  }
});

// --------------------------------------------------- enrichment from Tally
//
// TDL cannot produce the invoice total. $Amount is not a method on the Voucher
// object — the value lives on the ledger entries — and four TDL expressions all
// returned empty. So ask Tally's XML gateway instead, which hands back the
// party's own entry directly. Verified 15-Sep-2026 against voucher
// 2026-27/No397: party entry -5355.00, matching the printed invoice.
//
// This runs in the WORKER, never at enqueue time. At enqueue Tally is blocked
// waiting for our response, and its gateway does not answer while the UI is
// busy — we watched a modal dialog wedge it completely during development.
//
// The date comes from here too: the gateway returns a clean YYYYMMDD, whereas
// TDL's date string parsed as local time and landed a day out on a UTC server.

function xmlEscape(s) {
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

// Which address actually reaches TallyPrime is NOT fixed.
//
// This till also runs Tally 7.2, and both bind port 9000. Whichever starts first
// takes IPv4 (0.0.0.0) and the other gets IPv6 (::) — so http://127.0.0.1:9000
// may reach either one, and it changes with boot order. Tally 7.2 answers our
// request with "<LINEERROR>No report name!</LINEERROR>", which is not a network
// failure, so it has to be detected by reading the reply rather than by status.
//
// Invoices sat stuck for hours because of this: enrichment silently got nothing
// back and the companion, correctly, refused to send a bill reading "Rs. 0.00".
// Both families and both ports. 9001 is TallyPrime's own port once tally.ini is
// changed; 9000 is the shared one it falls back to. Trying both means moving the
// port needs no coordinated change here, and a half-applied migration still works.
const TALLY_CANDIDATES = () => {
  const configured = config.tallyGatewayUrl;
  const configuredPort = (/:(\d+)/.exec(configured) || [, "9000"])[1];
  const ports = [...new Set([configuredPort, "9001", "9000"])];
  const urls = [configured];
  for (const port of ports) {
    urls.push(`http://[::1]:${port}`, `http://127.0.0.1:${port}`);
  }
  return [...new Set(urls)];
};

let knownGoodTallyUrl = null;

function looksLikeTallyPrime(xml) {
  if (!xml || !xml.includes("<ENVELOPE>")) return false;
  // Tally 7.2 replies <RESPONSE> with LINEERROR, never a proper ENVELOPE.
  return !/LINEERROR|TALLYREQUEST&gt; not found/i.test(xml);
}

// One Tally request at a time.
//
// TallyPrime's gateway is a single-threaded add-on to a desktop app, not a
// server. Overlapping requests were reaching it as soon as the phone page
// existed - the page loads the bill list while the queue is enriching, and
// both are heavy voucher collections. On 11-Oct-2026 Tally died with
// "Software Exception c0000005 (Memory Access Violation)" moments after two
// of them overlapped. Serialising costs nothing here - there is one till and
// one operator - and removes a whole class of ways to take the books down.
let tallyChain = Promise.resolve();

function tallyRequest(body, label) {
  const run = tallyChain.then(() => tallyRequestNow(body, label), () => tallyRequestNow(body, label));
  // The chain must never reject, or every later request is skipped.
  tallyChain = run.catch(() => {});
  return run;
}

async function tallyRequestNow(body, label) {
  const urls = knownGoodTallyUrl
    ? [knownGoodTallyUrl, ...TALLY_CANDIDATES().filter((u) => u !== knownGoodTallyUrl)]
    : TALLY_CANDIDATES();

  for (const url of urls) {
    let xml;
    try {
      const r = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "text/xml" },
        body,
        signal: AbortSignal.timeout(config.tallyTimeoutMs),
      });
      xml = await r.text();
    } catch {
      continue; // nothing listening here; try the next address
    }
    if (looksLikeTallyPrime(xml)) {
      if (knownGoodTallyUrl !== url) {
        log("INFO", `TallyPrime gateway is at ${url}`);
        knownGoodTallyUrl = url;
      }
      return xml;
    }
    log("WARN", `${url} answered ${label} but is not TallyPrime (likely Tally 7.2 on the same port)`);
  }
  knownGoodTallyUrl = null;
  return null;
}

// A brand-new voucher arrives from TDL with $Guid still unset — it comes through
// as ...-00000000, identical for every bill. Those must never be trusted: they
// would collide in the backend and four different customers would be treated as
// one invoice.
function hasUsableGuid(guid) {
  return Boolean(guid) && !/-0+$/.test(String(guid).trim());
}

function buildVoucherQuery(payload, filterExpr) {
  // An EMPTY <SVCURRENTCOMPANY> crashes TallyPrime outright - "Software
  // Exception c0000005 (Memory Access Violation)", the whole application
  // gone, twice, on live books. Omitting the tag is fine and means "whatever
  // company is loaded", which is what recentVouchers has always done.
  //
  // TDL always filled this in, so it was never empty until a send could be
  // started from the phone, where there is no voucher screen to read it from.
  const company = String(payload.companyName || "").trim();
  const companyTag = company
    ? `<SVCURRENTCOMPANY>${xmlEscape(company)}</SVCURRENTCOMPANY>`
    : "";
  return `<ENVELOPE>
<HEADER><VERSION>1</VERSION><TALLYREQUEST>Export</TALLYREQUEST><TYPE>Collection</TYPE><ID>VchLookup</ID></HEADER>
<BODY><DESC><STATICVARIABLES>
<SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT>
${companyTag}
<SVFROMDATE TYPE="Date">20200401</SVFROMDATE>
<SVTODATE TYPE="Date">20990331</SVTODATE>
</STATICVARIABLES>
<TDL><TDLMESSAGE>
<COLLECTION NAME="VchLookup" ISINITIALIZE="Yes">
<TYPE>Voucher</TYPE>
<NATIVEMETHOD>Guid</NATIVEMETHOD>
<NATIVEMETHOD>VoucherNumber</NATIVEMETHOD>
<NATIVEMETHOD>Date</NATIVEMETHOD>
<NATIVEMETHOD>PartyLedgerName</NATIVEMETHOD>
<NATIVEMETHOD>PartyGSTIN</NATIVEMETHOD>
<NATIVEMETHOD>StateName</NATIVEMETHOD>
<NATIVEMETHOD>Address</NATIVEMETHOD>
<NATIVEMETHOD>BasicDeliveryNote</NATIVEMETHOD>
<NATIVEMETHOD>BasicShipDocumentNo</NATIVEMETHOD>
<NATIVEMETHOD>BasicShippedBy</NATIVEMETHOD>
<NATIVEMETHOD>BasicDestination</NATIVEMETHOD>
<NATIVEMETHOD>BasicShipVesselNo</NATIVEMETHOD>
<NATIVEMETHOD>BasicShippingDate</NATIVEMETHOD>
<NATIVEMETHOD>EWayBillDetails</NATIVEMETHOD>
<NATIVEMETHOD>AllInventoryEntries</NATIVEMETHOD>
<NATIVEMETHOD>LedgerEntries</NATIVEMETHOD>
<FILTER>VchFilter</FILTER>
</COLLECTION>
<SYSTEM TYPE="Formulae" NAME="VchFilter">${filterExpr}</SYSTEM>
</TDLMESSAGE></TDL>
</DESC></BODY></ENVELOPE>`;
}

/**
 * Fill in what TDL cannot supply: the invoice total, and — for a newly created
 * voucher — the real GUID. Returns null if Tally can't tell us, in which case the
 * job is retried rather than sent with a wrong total.
 */
// The number TDL would have read off the ledger. A send started from the
// phone has no voucher screen to read it from, so it is fetched here - and
// fetched at drain time, which means a bill queued while Tally was shut gets
// its number the moment Tally is back.
async function ledgerMobile(partyName) {
  const name = String(partyName || "").trim();
  if (!name) return "";

  const body = `<ENVELOPE>
<HEADER><VERSION>1</VERSION><TALLYREQUEST>Export</TALLYREQUEST><TYPE>Collection</TYPE><ID>LedgerLookup</ID></HEADER>
<BODY><DESC><STATICVARIABLES>
<SVEXPORTFORMAT>$SysName:XML</SVEXPORTFORMAT>
</STATICVARIABLES>
<TDL><TDLMESSAGE>
<COLLECTION NAME="LedgerLookup" ISINITIALIZE="Yes">
<TYPE>Ledger</TYPE>
<NATIVEMETHOD>Name</NATIVEMETHOD>
<NATIVEMETHOD>LedgerMobile</NATIVEMETHOD>
<FILTER>LedgerFilter</FILTER>
</COLLECTION>
<SYSTEM TYPE="Formulae" NAME="LedgerFilter">$Name = "${xmlEscape(name)}"</SYSTEM>
</TDLMESSAGE></TDL>
</DESC></BODY></ENVELOPE>`;

  const xml = await tallyRequest(body, `mobile for ${name}`);
  if (!xml) return "";
  const m = /<LEDGERMOBILE[^>]*>([^<]*)/.exec(xml);
  return m ? m[1].trim() : "";
}

async function enrichFromTally(payload) {
  const guid = String(payload.voucherGuid || "").trim();
  const byGuid = hasUsableGuid(guid);

  // Fall back to the voucher number when the GUID is the all-zeros placeholder.
  // The lookup then yields the real GUID too, which is what keeps four bills
  // raised in the same session from colliding into one record.
  const filter = byGuid
    ? `$Guid = "${xmlEscape(guid)}"`
    : `$VoucherNumber = "${xmlEscape(String(payload.voucherNumber || ""))}"`;

  const xml = await tallyRequest(buildVoucherQuery(payload, filter), payload.voucherNumber);
  if (!xml) {
    log("WARN", `No TallyPrime gateway reachable for ${payload.voucherNumber}`);
    return null;
  }

  const vouchers = xml.split("<VOUCHER ").slice(1);
  if (vouchers.length === 0) {
    log("WARN", `Tally has no voucher matching ${byGuid ? "guid" : "number"} for ${payload.voucherNumber}`);
    return null;
  }
  if (!byGuid && vouchers.length > 1) {
    // Auto Renumber can reuse a number across years. Guessing which one the
    // operator just raised risks messaging a customer someone else's total.
    log("WARN", `${payload.voucherNumber} matches ${vouchers.length} vouchers — refusing to guess`);
    return null;
  }

  const block = vouchers[0];
  let amount = null;
  for (const entry of block.split("<LEDGERENTRIES.LIST>").slice(1)) {
    if (!/<ISPARTYLEDGER[^>]*>\s*Yes/i.test(entry)) continue;
    const m = /<AMOUNT[^>]*>([^<]*)/.exec(entry);
    // Tally stores the party entry negative on a sale.
    if (m) amount = Math.abs(Number(String(m[1]).trim()));
    break;
  }
  if (!Number.isFinite(amount) || amount === null) {
    log("WARN", `Tally returned no party amount for ${payload.voucherNumber}`);
    return null;
  }

  const out = { amount };
  const dateMatch = /<DATE[^>]*>\s*(\d{8})/.exec(block);
  if (dateMatch) out.voucherDate = dateMatch[1];

  // Everything the server needs to reproduce the bill as a PDF. Collected here
  // because Tally is only reachable from this machine — the backend cannot ask
  // for it later, and a cron retry hours from now still has to be able to build
  // the attachment.
  const tag = (s, name) => {
    const m = new RegExp("<" + name + "[^>]*>([^<]*)").exec(s);
    return m ? m[1].trim() : "";
  };

  const items = [];
  for (const entry of block.split("<ALLINVENTORYENTRIES.LIST>").slice(1)) {
    const name = tag(entry, "STOCKITEMNAME");
    if (!name) continue;
    items.push({
      name,
      hsn: tag(entry, "GSTHSNNAME"),
      quantity: tag(entry, "BILLEDQTY"),
      rate: tag(entry, "RATE"),
      amount: Math.abs(Number(tag(entry, "AMOUNT")) || 0),
    });
  }
  if (items.length) out.items = items;

  // The non-party ledger entries: "IGST 5%" on an inter-state sale, CGST + SGST
  // within the state, and often a rounding line such as "Round Up Sales".
  //
  // The SIGN IS KEPT. Rounding entries are genuinely negative (-0.02 on a real
  // bill), and taking the absolute value made them add instead of subtract — the
  // invoice would have totalled 39,543.04 against Tally's 39,543.00 and tripped
  // the reconciliation warning on every rounded bill.
  //
  // Named as Tally names them, so the customer's copy shows the same breakup as
  // the books rather than a tidied-up version of it.
  const taxes = [];
  for (const entry of block.split("<LEDGERENTRIES.LIST>").slice(1)) {
    if (/<ISPARTYLEDGER[^>]*>\s*Yes/i.test(entry)) continue;
    const name = tag(entry, "LEDGERNAME");
    const value = Number(tag(entry, "AMOUNT"));
    if (name && Number.isFinite(value) && value !== 0) taxes.push({ name, amount: value });
  }
  if (taxes.length) out.taxes = taxes;

  // Dispatch details, from the Dispatch Details screen.
  //
  // Tally omits empty fields entirely rather than returning blanks, so absence
  // here means "not entered", not "not supported" — which is exactly how this
  // was misread once: an empty result was reported to the operator as "your
  // vouchers have no dispatch data" when the real fault was asking for too many
  // NATIVEMETHODs at once, which makes the whole collection come back empty with
  // no error at all.
  const dispatch = {};
  for (const [key, tagName] of [
    ["deliveryNote", "BASICDELIVERYNOTE"],
    ["docNo", "BASICSHIPDOCUMENTNO"],
    ["through", "BASICSHIPPEDBY"],
    ["destination", "BASICDESTINATION"],
    ["vehicleNo", "BASICSHIPVESSELNO"],
    ["date", "BASICSHIPPINGDATE"],
  ]) {
    const value = tag(block, tagName);
    if (value) dispatch[key] = value;
  }

  // e-Way bill lives in a nested EWAYBILLDETAILS.LIST, and the number is under
  // BILLNUMBER — not EWayBillNo, which is the obvious guess and returns nothing.
  // Parsed from that block alone so a TRANSPORTERNAME elsewhere in the voucher
  // cannot be mistaken for the e-way one.
  const ewb = /<EWAYBILLDETAILS\.LIST>([\s\S]*?)<\/EWAYBILLDETAILS\.LIST>/.exec(block);
  if (ewb) {
    const section = ewb[1];
    for (const [key, tagName] of [
      ["ewayBillNo", "BILLNUMBER"],
      ["ewayBillDate", "BILLDATE"],
      ["dispatchFrom", "CONSIGNORPLACE"],
      ["shipTo", "CONSIGNEEPLACE"],
      ["transporterName", "TRANSPORTERNAME"],
      ["transporterId", "TRANSPORTERID"],
      ["distanceKm", "DISTANCE"],
      ["transportMode", "TRANSPORTMODE"],
    ]) {
      // CONSIGNEEPLACE arrives with a leading tab in real data.
      const value = tag(section, tagName).replace(/\s+/g, " ").trim();
      if (value) dispatch[key] = value;
    }
    // VEHICLENUMBER only appears once Part B is filled in; prefer it over the
    // Dispatch Details vessel field, which is a different thing.
    const vehicle = tag(section, "VEHICLENUMBER").trim();
    if (vehicle) dispatch.vehicleNo = vehicle;
  }

  if (Object.keys(dispatch).length) out.dispatch = dispatch;

  const gstin = tag(block, "PARTYGSTIN");
  if (gstin) out.partyGstin = gstin;
  const state = tag(block, "STATENAME");
  if (state) out.partyState = state;
  const address = [...block.matchAll(/<ADDRESS>([^<]*)/g)].map((m) => m[1].trim()).filter(Boolean);
  if (address.length) out.partyAddress = address.slice(0, 4);

  const party = tag(block, "PARTYLEDGERNAME");
  if (party) out.partyLedgerName = party;

  // Only when we have none: a number typed at the voucher screen is the
  // operator's deliberate choice and must not be overwritten by the master.
  if (!String(payload.partyPhone || "").trim()) {
    const mobile = await ledgerMobile(party || payload.partyLedgerName);
    if (mobile) out.partyPhone = mobile;
  }

  const realGuid = (/<GUID[^>]*>([^<]*)/.exec(block) || [])[1];
  if (!byGuid && realGuid && hasUsableGuid(realGuid)) {
    out.voucherGuid = realGuid.trim();
    log("INFO", `Resolved real GUID for ${payload.voucherNumber}: ${out.voucherGuid}`);
  }
  return out;
}

// -------------------------------------------------------------------- worker

let draining = false;

// --- working for the counter page, from outside the shop --------------------
//
// The phone cannot reach this machine: it is behind a domestic router on a
// DHCP address that moves, and opening a port to the street to fix that would
// put the books on the internet. So the arrow is turned around - nothing
// reaches in, this reaches out and asks for work.
//
// It costs one small request every ten seconds and buys: no port forwarding,
// no fixed address, no router configuration, and a page that keeps working
// when this machine is switched off.

async function counterCall(path, init) {
  const response = await fetch(`${config.apiBaseUrl}/api/counter${path}`, {
    headers: { "Content-Type": "application/json", "X-Api-Key": config.apiKey },
    signal: AbortSignal.timeout(config.requestTimeoutMs),
    ...init,
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json().catch(() => null);
}

// The bill list, pushed up so the phone has something to show. Sent even when
// unchanged: the page prints how old this is, and a silent gap is exactly when
// the counter most needs to know the till is not answering.
async function pushSnapshot() {
  const bills = await recentVouchers(40);
  if (!bills.length) return; // Tally shut or mid-dialog - keep the last good list
  await counterCall("/snapshot", { method: "POST", body: JSON.stringify({ bills }) });
}

// Work the counter asked for while we were not looking.
// The bank ledger's Receipt / Payment / Contra vouchers for a date range
// (YYYYMMDD), read straight from Tally. One function for both callers - the
// till's own page and the admin panel's refresh - so what each sees can never
// differ because one of them was edited and the other was not.
async function readBankLedger(fromDate, toDate) {
  const query = `<ENVELOPE>
<HEADER><VERSION>1</VERSION><TALLYREQUEST>Export</TALLYREQUEST><TYPE>Collection</TYPE><ID>Recon</ID></HEADER>
<BODY><DESC><STATICVARIABLES>
<SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT>
<SVFROMDATE TYPE="Date">${fromDate}</SVFROMDATE>
<SVTODATE TYPE="Date">${toDate}</SVTODATE>
</STATICVARIABLES>
<TDL><TDLMESSAGE>
<COLLECTION NAME="Recon" ISINITIALIZE="Yes">
<TYPE>Voucher</TYPE>
<NATIVEMETHOD>VoucherNumber</NATIVEMETHOD>
<NATIVEMETHOD>VoucherTypeName</NATIVEMETHOD>
<NATIVEMETHOD>Date</NATIVEMETHOD>
<NATIVEMETHOD>AllLedgerEntries</NATIVEMETHOD>
</COLLECTION>
</TDLMESSAGE></TDL>
</DESC></BODY></ENVELOPE>`;

  const xml = await tallyRequest(query, "bank ledger");
  if (!xml) throw new Error("Could not reach TallyPrime.");
  return parseTallyLedgerEntries(xml, BANK_LEDGER_NAME);
}

// The admin panel asked for a fresh reading of the bank ledger. Done here and
// now rather than queued like an invoice: the person who asked is watching a
// spinner, and "Tally is shut" is an answer they want in seconds, not a job
// that quietly waits until tomorrow. The command is completed either way, so
// the panel can say which it was.
async function syncBooks(command) {
  const { accountNumber, from, to } = command.payload || {};
  try {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(from || "") || !/^\d{4}-\d{2}-\d{2}$/.test(to || "")) {
      throw new Error("The request carried no valid dates.");
    }
    const { transactions } = await readBankLedger(from.replace(/-/g, ""), to.replace(/-/g, ""));
    const response = await fetch(`${config.apiBaseUrl}/api/reconciliation/books-snapshot`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Api-Key": config.apiKey },
      body: JSON.stringify({ accountNumber: accountNumber || BANK_ACCOUNT_NUMBER, periodFrom: from, periodTo: to, transactions }),
      signal: AbortSignal.timeout(config.requestTimeoutMs),
    });
    if (!response.ok) throw new Error(`The server refused the snapshot (HTTP ${response.status}).`);
    log("INFO", `Books sync ${from} to ${to}: ${transactions.length} transactions uploaded`);
    await counterCall(`/commands/${command.id}`, { method: "POST", body: JSON.stringify({ ok: true }) });
  } catch (error) {
    log("WARN", `Books sync ${from} to ${to} failed: ${error.message}`);
    await counterCall(`/commands/${command.id}`, {
      method: "POST",
      body: JSON.stringify({ ok: false, error: error.message }),
    }).catch(() => {});
  }
}

async function pollCommands() {
  const commands = await counterCall("/commands");
  for (const command of commands || []) {
    if (command.type === "syncBooks") {
      await syncBooks(command);
      continue;
    }
    if (command.type !== "send") continue;

    const payload = {
      voucherNumber: command.voucherNumber,
      partyLedgerName: command.partyLedgerName,
      voucherType: "Sales",
      // The placeholder TDL sends for an unsaved voucher; enrichment swaps it
      // for the real one. Never an empty company name - that crashes Tally.
      voucherGuid: "00000000-0000-0000-0000-000000000000",
      // Reported back once the invoice has actually gone, not now, so the page
      // says "sent" only when a customer really has it.
      counterCommandId: command.id,
    };
    payload.sendToken = confirmationToken(payload).token;

    // The slip is not fetched. It was uploaded straight to the backend, which
    // is where the PDF is built, and it attaches itself there.
    const name = await enqueue(payload);
    log("INFO", `Counter asked for ${command.voucherNumber} (${command.partyLedgerName}) - queued as ${name}`);
  }
  if (commands && commands.length) drain().catch(() => {});
}

let snapshotTick = 0;
async function counterPoll() {
  try {
    await pollCommands();
    // Every sixth pass, so roughly once a minute.
    if (snapshotTick % 6 === 0) await pushSnapshot();
    snapshotTick += 1;
  } catch (error) {
    // Shop internet drops, Render sleeps, the laptop lid closes. All normal,
    // all recovered by the next pass, and none of it worth a log line each
    // time - that would bury everything that matters.
    if (snapshotTick % 30 === 0) log("WARN", `Counter poll failing: ${error.message}`);
    snapshotTick += 1;
  }
}

async function forward(job) {
  const response = await fetch(`${config.apiBaseUrl}/api/tally/invoice-whatsapp`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Api-Key": config.apiKey,
    },
    body: JSON.stringify(job.payload),
    signal: AbortSignal.timeout(config.requestTimeoutMs),
  });
  const text = await response.text().catch(() => "");
  return { status: response.status, text };
}

async function drain() {
  if (draining) return;
  draining = true;
  try {
    const names = (await fsp.readdir(config.queueDir).catch(() => []))
      .filter((name) => name.endsWith(".json"))
      .sort();

    for (const name of names) {
      const filePath = path.join(config.queueDir, name);
      let job;
      try {
        job = JSON.parse(await fsp.readFile(filePath, "utf8"));
      } catch {
        continue; // being written, or corrupt — the next pass will see it
      }
      if (Date.now() < (job.nextAttemptAt || 0)) continue;

      job.attempts += 1;

      // An invoice with no total would message the customer "Rs. 0.00", which is
      // worse than sending nothing — so this is a retry, not a degraded send.
      if (!Number(job.payload.amount)) {
        const extra = await enrichFromTally(job.payload);
        if (extra) {
          job.payload = { ...job.payload, ...extra };
          log("INFO", `Enriched ${job.payload.voucherNumber} from Tally: amount=${extra.amount}`);
        } else if (Date.now() - Date.parse(job.firstSeenAt) > config.tallyPatienceMs) {
          // This path used to retry forever — jobs were seen at 96 attempts
          // against a cap of 12, because it never checked. A bill Tally cannot
          // price is never going to become sendable on its own, and silently
          // looping hides it from whoever needs to act.
          await fsp.rename(filePath, path.join(config.deadLetterDir, name)).catch(() => {});
          log(
            "ERROR",
            `Dead-lettered ${job.payload.voucherNumber}: Tally gave no amount in ` +
              `${Math.round(config.tallyPatienceMs / 3600_000)}h over ${job.attempts} attempts. ` +
              `Is TallyPrime open with the company loaded?`
          );
          continue;
        } else {
          const delay = Math.min(10 * 60_000, 5000 * 2 ** (job.attempts - 1));
          job.nextAttemptAt = Date.now() + delay;
          await fsp.writeFile(filePath, JSON.stringify(job, null, 2), "utf8").catch(() => {});
          log(
            "WARN",
            `No amount for ${job.payload.voucherNumber}; retrying in ${Math.round(delay / 1000)}s ` +
              `(attempt ${job.attempts}/${config.maxAttempts})`
          );
          continue;
        }
      }

      let outcome;
      try {
        outcome = await forward(job);
      } catch (error) {
        outcome = { status: 0, text: error.message };
      }

      // 2xx means the backend owns it now — including its 200 "already received",
      // which is how a retry of an invoice we already sent resolves. Deleting on
      // 2xx is what stops a duplicate WhatsApp message.
      if (outcome.status >= 200 && outcome.status < 300) {
        await fsp.unlink(filePath).catch(() => {});
        log("INFO", `Sent ${job.payload.voucherNumber} (HTTP ${outcome.status})`);

        // Tell the counter page. Only now - before this the customer did not
        // have it, and a page claiming otherwise is worse than a slow page.
        if (job.payload.counterCommandId) {
          counterCall(`/commands/${job.payload.counterCommandId}`, {
            method: "POST",
            body: JSON.stringify({ ok: true }),
          }).catch(() => {});
        }

        // File the slip away once it has gone. Left in place it would be
        // matched again by the next voucher whose number happens to share those
        // digits, and a customer would receive someone else's dispatch slip.
        if (job.payload.slipFileName) {
          const from = path.join(slipDir(), job.payload.slipFileName);
          const sentDir = path.join(slipDir(), "sent");
          await fsp.mkdir(sentDir, { recursive: true }).catch(() => {});
          const to = path.join(sentDir, `${Date.now()}-${job.payload.slipFileName}`);
          await fsp.rename(from, to)
            .then(() => log("INFO", `Filed dispatch slip ${job.payload.slipFileName} into sent/`))
            .catch(() => {});
        }
        continue;
      }

      // 4xx other than 429 is our own bad payload. Retrying can't fix it, so park
      // it for a human rather than looping until maxAttempts.
      const permanent =
        outcome.status >= 400 && outcome.status < 500 && outcome.status !== 429;
      if (permanent || job.attempts >= config.maxAttempts) {
        await fsp
          .rename(filePath, path.join(config.deadLetterDir, name))
          .catch(() => {});
        log(
          "ERROR",
          `Dead-lettered ${job.payload.voucherNumber} after ${job.attempts} attempt(s): ` +
            `HTTP ${outcome.status} ${outcome.text.slice(0, 200)}`
        );
        continue;
      }

      // Exponential backoff, capped at 10 minutes so an overnight outage still
      // clears promptly once the connection returns.
      const delay = Math.min(10 * 60_000, 5000 * 2 ** (job.attempts - 1));
      job.nextAttemptAt = Date.now() + delay;
      await fsp.writeFile(filePath, JSON.stringify(job, null, 2), "utf8").catch(() => {});
      log(
        "WARN",
        `Retry ${job.payload.voucherNumber} in ${Math.round(delay / 1000)}s ` +
          `(attempt ${job.attempts}, HTTP ${outcome.status})`
      );
    }
  } finally {
    draining = false;
  }
}

// ---------------------------------------------------------------------- start

async function main() {
  await ensureDirs();

  // Bound to every interface so a phone on the shop wifi can reach the slip
  // page. That is safe only because of the gate at the top of the request
  // handler: off-machine callers get the slip pages and nothing else, and only
  // with the token. /enqueue - the one that spends money sending WhatsApp
  // messages as the business - never leaves this machine.
  server.listen(config.port, "0.0.0.0", () => {
    log("INFO", `Companion listening on http://127.0.0.1:${config.port}`);
    log("INFO", `Forwarding to ${config.apiBaseUrl}`);
    // The name first, the address second. DHCP moves the address on every
    // reboot and the saved bookmark then silently stops opening, with nothing
    // to tell the counter why. The machine answers to its own name on the
    // LAN, so a bookmark built on that survives.
    log("INFO", `Slip page for the counter phone: http://${os.hostname().toLowerCase()}.local:${config.port}/?k=${SLIP_TOKEN}`);
    const lan = lanAddress();
    if (lan) {
      log("INFO", `  (or by address, if the phone cannot resolve .local: http://${lan}:${config.port}/?k=${SLIP_TOKEN})`);
    }
  });

  setInterval(() => drain().catch(() => {}), config.pollIntervalMs);
  setInterval(() => counterPoll(), config.counterPollMs);
  counterPoll();
  await drain().catch(() => {});
}

// Only start when run directly, so the payload logic above can be unit tested
// by requiring this file without binding a port or spawning timers.
if (require.main === module) {
  main().catch((error) => {
    log("ERROR", `Fatal: ${error.stack || error.message}`);
    process.exit(1);
  });
}

module.exports = { normalizePayload, flatten, confirmationToken, CONFIRMATION_WINDOW_MS };
