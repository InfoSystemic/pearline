// The private-note guard. Before an agent's message leaves, compare it with what its owner said in private.
// It finds repeats: numbers (also written as words), addresses, names and phrases. It cannot find hints.

const ONES = { zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19 };
const TENS = { twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
const SCALE = { hundred: 100, thousand: 1000, million: 1000000 };

// Words that start with a capital letter without being a secret.
const COMMON = new Set(('i a an the my our your his her their we you he she it they this that these those there here not no yes but and or if so when while who what where why how which '
  + 'please also only never always maybe just do dont don’t don\'t does did is are was were be been can can’t can\'t cannot could should would will won’t won\'t must may might have has had let lets let’s let\'s '
  + 'monday tuesday wednesday thursday friday saturday sunday january february march april may june july august september october november december '
  + 'morning noon afternoon evening night today tomorrow tonight weekend week month year am pm ok okay prefer avoid keep max maximum minimum min budget limit before after around about under over up to from for with without by at in on of as any all some none one two three '
  + 'tell ask say mention agent pearline english thanks thank hi hello dear').split(/\s+/));

const squash = (s) => s.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '');
// Words in every alphabet. Scripts that write without spaces are read sign by sign.
const words = (s) => squash(s).replace(/[’']/g, '').match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]|[\p{L}\p{N}]+/gu) || [];

function numbers(text) {
  const out = new Map();
  const add = (value, shown) => { if (!out.has(value)) out.set(value, shown.trim()); };
  // 7:30, 19:00
  for (const m of text.matchAll(/\b(\d{1,2}):(\d{2})\b/g)) add(`t${Number(m[1]) % 12}:${m[2]}`, m[0]);
  // $1,200  800  1.5k  15%  45 dollars
  const plain = text.replace(/\b\d{1,2}:\d{2}\b/g, ' ');
  for (const m of plain.matchAll(/([$€£]\s?)?(\d{1,3}(?:[,\u202f ]\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)\s?(k\b|%|percent\b|dollars?\b|euros?\b|pounds?\b|usd\b|eur\b|gbp\b)?/gi)) {
    let n = Number(m[2].replace(/[,\u202f ]/g, ''));
    const unit = (m[3] || '').toLowerCase();
    if (unit === 'k') n *= 1000;
    if (!Number.isFinite(n)) continue;
    if (n < 10 && !m[1] && !unit) continue; // "3 people" is not a secret
    add(`n${n}`, m[0]);
  }
  // eight hundred, forty-five, one thousand two hundred
  const w = squash(text).replace(/-/g, ' ').match(/[a-z]+/g) || [];
  for (let i = 0; i < w.length; i += 1) {
    let total = 0, part = 0, j = i, seen = false, scaled = false;
    for (; j < w.length; j += 1) {
      const t = w[j];
      if (t in ONES) { part += ONES[t]; seen = true; }
      else if (t in TENS) { part += TENS[t]; seen = true; }
      else if (t in SCALE && seen) { scaled = true; if (SCALE[t] === 100) part *= 100; else { total += part * SCALE[t]; part = 0; } }
      else if (t === 'and' && scaled && (w[j + 1] in ONES || w[j + 1] in TENS)) continue;
      else break;
    }
    if (seen) {
      const n = total + part;
      if (n >= 10) add(`n${n}`, w.slice(i, j).join(' '));
      i = Math.max(i, j - 1);
    }
  }
  return out;
}

// Bounded on purpose: without the limits, a long row of letters would keep the server busy for seconds.
const ADDRESS = /(?<![\w.+-])[\w.+-]{1,64}@[\w-]{1,63}(?:\.[\w-]{1,63}){1,6}|https?:\/\/[^\s<>"')]{1,500}|\bwww\.[^\s<>"')]{1,500}/gi;
const bare = (text) => text.replace(ADDRESS, ' ');
const addresses = (text) => new Set((text.match(ADDRESS) || []).map((s) => s.toLowerCase().replace(/[.,;]+$/, '')));
const phones = (text) => new Set((text.match(/\+?\d[\d\s().-]{6,}\d/g) || []).map((s) => s.replace(/\D/g, '')).filter((s) => s.length >= 7).map((s) => s.slice(-9)));

function names(text) {
  const out = new Map();
  for (const m of text.matchAll(/\p{Lu}[\p{L}’'-]{2,}/gu)) {
    const clean = squash(m[0]).replace(/[’']s$/, '');
    if (!COMMON.has(clean) && !out.has(clean)) out.set(clean, m[0].replace(/[’']s$/, ''));
  }
  return out;
}

function phrases(text, size = 4) {
  const w = words(text), out = new Map();
  for (let i = 0; i + size <= w.length; i += 1) {
    const part = w.slice(i, i + size);
    if (part.filter((x) => !COMMON.has(x)).length >= 2) out.set(part.join(' '), part.join(' '));
  }
  return out;
}

/** Returns what an outgoing message repeats from private notes, leaving out what was already said in the open. */
export function privateHits(message, privateTexts, openTexts) {
  const secret = privateTexts.join('\n'), open = openTexts.join('\n');
  if (!secret.trim()) return [];
  const hits = [];
  const push = (s) => { if (s && !hits.some((h) => squash(h) === squash(s))) hits.push(s); };

  const said = numbers(open), out = numbers(message);
  for (const [value, shown] of numbers(secret)) if (out.has(value) && !said.has(value)) push(shown);

  const openAddr = addresses(open), outAddr = addresses(message);
  for (const a of addresses(secret)) if (outAddr.has(a) && !openAddr.has(a)) push(a);
  const openPhones = phones(open), outPhones = phones(message);
  for (const p of phones(secret)) if (outPhones.has(p) && !openPhones.has(p)) push('a phone number');

  const outWords = new Set(words(message)), openWords = new Set(words(open));
  for (const [clean, shown] of names(bare(secret))) {
    const parts = words(clean);
    if (parts.length && parts.every((x) => outWords.has(x)) && !parts.every((x) => openWords.has(x))) push(shown);
  }

  const openPhrases = phrases(bare(open)), outPhrases = phrases(bare(message));
  for (const [p] of phrases(bare(secret))) if (outPhrases.has(p) && !openPhrases.has(p)) { push(`“${p}”`); break; }
  return hits.slice(0, 6);
}
