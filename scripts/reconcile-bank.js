// scripts/reconcile-bank.js
//
// Stage 1+2 of bank reconciliation: parse a bank statement export, show every
// transaction with its extracted party, and prove the parse is correct by
// walking the bank's own running balance alongside it.
//
// Deliberately stops here. There is no Tally side yet to match against - that
// needs a real Tally bank-ledger export to validate the matching logic
// against, the same way this validates the bank-side parse against the
// statement's own balance column, rather than against guessed sample data.
//
// Run: node scripts/reconcile-bank.js "path/to/Account_Statement.xls"
const fs = require("fs");
const sbi = require("../utils/reconciliation/bankProfiles/sbi");
const { parseBankStatement, validateRunningBalance } = require("../utils/reconciliation/parseBankStatement");
const { buildBankCsv } = require("../utils/reconciliation/buildCsv");

const path = process.argv[2];
const outPath = process.argv[3];
if (!path) {
  console.error("Usage: node scripts/reconcile-bank.js <path-to-statement.xls> [output.csv]");
  process.exit(1);
}

const rawText = fs.readFileSync(path, "utf8");

// Only one profile exists today. When a second bank's export needs
// supporting, this becomes a small list tried in order - not before, since a
// detection scheme for banks nobody has sent a statement from yet would be
// guessed, not built against anything real.
if (!sbi.looksLikeSbi(rawText)) {
  console.error("This does not look like an SBI statement export (no recognisable SBI header found).");
  process.exit(1);
}

const { meta, transactions } = parseBankStatement(rawText, sbi);

console.log(`Account: ${meta["Account Name"] || "?"}  (${meta["Account Number"] || "?"})`);
console.log(`Period requested: ${meta["Start Date"] || "?"} to ${meta["End Date"] || "?"}`);
console.log(`${transactions.length} transactions found\n`);

let noName = 0;
for (const t of transactions) {
  const flag = t.partyKey ? "" : "  <-- no name extracted";
  if (!t.partyKey) noName += 1;
  console.log(
    `${t.dateRaw}  ${t.direction === "in" ? "IN " : "OUT"}  ${String(t.amount).padStart(10)}  ` +
    `[${t.channel.padEnd(14)}]  ${(t.partyKey || "").slice(0, 32)}${flag}`
  );
}

console.log(`\n${noName} of ${transactions.length} transactions have no extractable party name.`);

const check = validateRunningBalance(meta, transactions, Object.keys(meta).find((k) => k.startsWith("Opening Balance")));
if (!check.ok && check.reason) {
  console.error(`\nCould not validate: ${check.reason}`);
  process.exit(1);
}
if (check.mismatches.length) {
  console.error(`\n${check.mismatches.length} BALANCE MISMATCHES - the parse is wrong somewhere:`);
  for (const m of check.mismatches.slice(0, 5)) {
    console.error(`  ${m.dateRaw}: computed ${m.computed.toFixed(2)} vs statement ${m.statement}`);
  }
  process.exit(1);
}
console.log(`\nRunning balance matches the bank's own column on every row (opening ${check.opening}, closing ${check.closing.toFixed(2)}).`);

if (outPath) {
  fs.writeFileSync(outPath, buildBankCsv({ meta, transactions }, check));
  console.log(`\nWritten: ${outPath}`);
}
