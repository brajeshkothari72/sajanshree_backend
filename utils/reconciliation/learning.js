// What the matcher learns from a person's approved matches.
//
// Deliberately a table of facts, not a model. A person matching by hand says
// "the bank's 'jdoe99' is Tally's 'Doe & Sons Traders'" - one match is
// enough to know that, there are only tens of matches a month to learn from,
// and a fact can be read, corrected and removed by the person who owns the
// books. A statistical model would need far more data, could not explain
// itself, and could not be told it was wrong.
//
// What the facts are used for, in increasing order of risk:
//   - ranking candidates the matcher was already allowed to choose between
//   - SUGGESTING matches the strict rules cannot make (same party, same amount,
//     a wide date gap; or several rows that add up to one) - a person still
//     presses Accept, and accepting teaches it further
// They are never used to match on their own. A wrong lesson then costs a
// dismissed suggestion, not a wrong entry in the books.

const normParty = (s) => String(s || "").toUpperCase().replace(/[^A-Z0-9]/g, "");

// "(no name)" is what the bank side prints when it has nothing, and "SELF" on
// its own says nothing about WHICH account - neither is a party to learn.
const usable = (s) => {
  const n = normParty(s);
  return n !== "" && n !== "NONAME";
};

const MAX_PAIRS = 9;

// The (bank party, Tally party) pairs a match teaches. A group is mostly one
// party on each side; a mixed group teaches every combination, each once - a
// weak lesson, but a true one, and the count makes it weaker still.
function pairsFromParties(bankParties, booksParties) {
  const seen = new Map();
  for (const b of bankParties || []) {
    if (!usable(b)) continue;
    for (const k of booksParties || []) {
      if (!k || !String(k).trim()) continue;
      const key = `${normParty(b)}\u0000${k}`;
      if (!seen.has(key)) seen.set(key, { bankParty: normParty(b), bankLabel: String(b), booksParty: String(k) });
    }
  }
  return [...seen.values()].slice(0, MAX_PAIRS);
}

// forward: bank party -> { Tally party -> times confirmed }
// reverse: Tally party -> { bank party -> times confirmed }
function buildAliasMaps(aliasDocs) {
  const forward = new Map();
  const reverse = new Map();
  for (const a of aliasDocs || []) {
    if (!(a.confirmed >= 1)) continue;
    if (!forward.has(a.bankParty)) forward.set(a.bankParty, new Map());
    forward.get(a.bankParty).set(a.booksParty, a.confirmed);
    if (!reverse.has(a.booksParty)) reverse.set(a.booksParty, new Map());
    reverse.get(a.booksParty).set(a.bankParty, a.confirmed);
  }
  return { forward, reverse };
}

const dayMs = 86400000;
const dayGap = (a, b) => Math.abs(Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / dayMs;
const same = (a, b) => Math.abs(a - b) < 0.005;

// The first set of 2..maxSize rows whose amounts add up to the target.
function findSubsetSum(rows, target, maxSize = 3) {
  const pool = rows.slice(0, 10); // bounded: this runs once per unmatched row
  const walk = (start, picked, total) => {
    if (picked.length >= 2 && same(total, target)) return picked;
    if (picked.length === maxSize) return null;
    for (let i = start; i < pool.length; i += 1) {
      if (total + pool[i].amount > target + 0.005) continue; // amounts are never negative
      const found = walk(i + 1, [...picked, pool[i]], total + pool[i].amount);
      if (found) return found;
    }
    return null;
  };
  return walk(0, [], 0);
}

const SUGGEST_WITHIN_DAYS = 31;

/**
 * Matches the strict rules could not make, but that a person has effectively
 * already vouched for - proposed, never applied.
 *
 * @param bankOnly  rows still unmatched on the bank side ({key,date,direction,amount,party})
 * @param booksOnly rows still unmatched in Tally ({guid,date,direction,amount,party})
 */
function suggestMatches(bankOnly, booksOnly, maps) {
  const out = [];
  const seen = new Set();
  const add = (s) => {
    const sig = `${[...s.bankKeys].sort().join("|")}##${[...s.bookGuids].sort().join("|")}`;
    if (seen.has(sig)) return;
    seen.add(sig);
    out.push(s);
  };
  const days = (n) => (n < 0.5 ? "the same day" : `${Math.round(n)} day${Math.round(n) === 1 ? "" : "s"} apart`);
  const times = (n) => `${n}×`;

  // One bank row, matched to Tally on the strength of the party alone.
  for (const b of bankOnly) {
    const known = maps.forward.get(normParty(b.party));
    if (!known) continue;
    const pool = booksOnly
      .filter((c) => c.direction === b.direction && known.has(c.party) && dayGap(b.date, c.date) <= SUGGEST_WITHIN_DAYS)
      .sort((x, y) => dayGap(b.date, x.date) - dayGap(b.date, y.date));

    const exact = pool.find((c) => same(c.amount, b.amount));
    if (exact) {
      const gap = dayGap(b.date, exact.date);
      add({
        type: "amount",
        bankKeys: [b.key],
        bookGuids: [exact.guid],
        gapDays: gap,
        reason: `Same amount, ${days(gap)} - you have matched "${b.party}" with "${exact.party}" ${times(known.get(exact.party))} before.`,
      });
      continue;
    }

    const combo = findSubsetSum(pool, b.amount);
    if (combo) {
      add({
        type: "sum",
        bankKeys: [b.key],
        bookGuids: combo.map((c) => c.guid),
        gapDays: Math.max(...combo.map((c) => dayGap(b.date, c.date))),
        reason: `${combo.length} "${combo[0].party}" vouchers add up to this transfer exactly.`,
      });
    }
  }

  // One Tally voucher covered by several transfers.
  for (const c of booksOnly) {
    const known = maps.reverse.get(c.party);
    if (!known) continue;
    const pool = bankOnly
      .filter((b) => b.direction === c.direction && known.has(normParty(b.party)) && dayGap(b.date, c.date) <= SUGGEST_WITHIN_DAYS)
      .sort((x, y) => dayGap(c.date, x.date) - dayGap(c.date, y.date));
    if (pool.some((b) => same(b.amount, c.amount))) continue; // the pass above covers it

    const combo = findSubsetSum(pool, c.amount);
    if (combo) {
      add({
        type: "sum",
        bankKeys: combo.map((b) => b.key),
        bookGuids: [c.guid],
        gapDays: Math.max(...combo.map((b) => dayGap(c.date, b.date))),
        reason: `${combo.length} transfers from "${combo[0].party}" add up to this voucher exactly.`,
      });
    }
  }

  // Exact-amount proposals first, then the sums; nearest dates first within each.
  const rank = { amount: 0, sum: 1 };
  return out.sort((a, b) => rank[a.type] - rank[b.type] || a.gapDays - b.gapDays).slice(0, 40);
}

// Keeps only the rows inside a date range. A statement stops on its last
// transaction, and Tally vouchers dated after that cannot be compared with it -
// listing them as "not found in the bank" says something false about them.
function splitByPeriod(rows, from, to) {
  const inside = [];
  let outside = 0;
  for (const r of rows) {
    const t = r.date ? new Date(r.date).getTime() : NaN;
    if (Number.isNaN(t) || (t >= from.getTime() && t <= to.getTime())) inside.push(r);
    else outside += 1;
  }
  return { inside, outside };
}

module.exports = { normParty, usable, pairsFromParties, buildAliasMaps, suggestMatches, findSubsetSum, splitByPeriod, SUGGEST_WITHIN_DAYS };
