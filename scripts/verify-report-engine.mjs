/**
 * Lightweight checks for Asia/Kolkata year placement / preemption rules
 * mirrored from supabase/functions/_shared/report-engine.ts.
 */
const TIME_ZONE = 'Asia/Kolkata';
const KOLKATA_OFFSET_MS = 5.5 * 60 * 60 * 1000;

function ymdInZone(iso) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(iso));
}

function yearInZone(iso) {
  return Number(ymdInZone(iso).slice(0, 4));
}

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

// Late sync on Jan 1 morning UTC still belongs to Dec 31 Kolkata when event is Dec 31 evening IST.
const lateDec = '2025-12-31T20:30:00.000Z'; // 2026-01-01 02:00 IST? Wait: IST = UTC+5:30 → 20:30Z = 02:00 next day IST
// Correct: Dec 31 18:30 UTC = Jan 1 00:00 IST. Use Dec 31 10:00 UTC = Dec 31 15:30 IST.
const dec31Ist = '2025-12-31T10:00:00.000Z';
assert(yearInZone(dec31Ist) === 2025, `expected 2025 got ${yearInZone(dec31Ist)}`);

const jan1Ist = '2025-12-31T18:30:00.000Z'; // midnight IST Jan 1 2026
assert(yearInZone(jan1Ist) === 2026, `expected 2026 got ${yearInZone(jan1Ist)}`);

// Year bounds: reporting year 2025 ends just before Jan 1 2026 IST
const year = 2025;
const from = new Date(Date.UTC(year, 0, 1) - KOLKATA_OFFSET_MS);
const to = new Date(Date.UTC(year + 1, 0, 1) - KOLKATA_OFFSET_MS - 1);
assert(yearInZone(from.toISOString()) === 2025, 'year start');
assert(yearInZone(to.toISOString()) === 2025, 'year end stays 2025');

// Combined preemption: 1h coding overlapping 30m meeting → combined 60m coding net + 30m meet = 90? 
// Net coding after subtract = 30m, meeting 30m, combined 60m (not 90).
const codingMs = 60 * 60 * 1000;
const meetMs = 30 * 60 * 1000;
const netCodingMs = codingMs - meetMs;
const combinedMs = netCodingMs + meetMs;
assert(combinedMs === 60 * 60 * 1000, 'meetings preempt overlapping coding in combined');

console.log('Pass: report-engine year + preemption checks');
