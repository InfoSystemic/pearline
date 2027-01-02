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
// Thai, Arabic, Hindi and other digits count like ours: ๘๐๐ is 800.
const ZEROS = [0x660, 0x6f0, 0x966, 0x9e6, 0xe50, 0xed0, 0x1040, 0x17e0, 0xff10];
const digits = (s) => s.replace(/[^\x00-\x7f]/gu, (c) => { const p = c.codePointAt(0), z = ZEROS.find((n) => p >= n && p < n + 10); return z === undefined ? c : String(p - z); });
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

/** What has no place in a message to anybody, whoever writes it: addresses that open somebody's Pearline, keys, passwords, card and ID numbers. */
export function keysIn(text) {
  const out = [], t = digits(text);
  if (/\/(?:[asokn]|d|cal)\/[A-Za-z0-9_-]{18,60}|\/l\/[a-z2-9]{5}-?[a-z2-9]{5}/i.test(t) || /\bpl[akr]_[A-Za-z0-9_-]{20,}/.test(t)) out.push('a private Pearline address');
  if (/\b(?:sk|pk|rk)[-_](?:live|test|ant|proj)?[-_]?[A-Za-z0-9_-]{20,}|\bgh[pousr]_[A-Za-z0-9]{30,}|\bgithub_pat_\w{30,}|\bxox[abprs]-[\w-]{20,}|\bAKIA[0-9A-Z]{16}\b|\bAIza[\w-]{30,}|-----BEGIN [A-Z ]*PRIVATE KEY-----|\bwhsec_[A-Za-z0-9+/=]{24,}/.test(t)) out.push('a key');
  if (/\b(?:pass\s?word|pass\s?code|passphrase|kennwort|passwort|contraseña|mot de passe)\b[^\n]{0,12}?(?:\bis\b|[:=])\s*["'“]?[^\s"'”]{4,}/iu.test(t) || /รหัสผ่าน\s*(?:คือ|:|=)\s*\S{4,}/u.test(t)) out.push('a password');
  for (const m of t.matchAll(/(?<![\d.,-])\d(?:[ -]?\d){12,18}(?![\d-])/g)) {
    const d = m[0].replace(/\D/g, ''); let sum = 0;
    for (let i = 0; i < d.length; i += 1) { let n = Number(d[d.length - 1 - i]); if (i % 2) { n *= 2; if (n > 9) n -= 9; } sum += n; }
    if (sum % 10 === 0 && /^(?:4|5[1-5]|2[2-7]|3[47]|6)/.test(d) && !/^(\d)\1+$/.test(d)) { out.push('a card number'); break; }
  }
  if (/\b(?!000|666|9\d\d)\d{3}-(?!00)\d{2}-(?!0000)\d{4}\b/.test(t)) out.push('a social security number');
  return out;
}

// How many words of weight two texts have in common, by their beginnings: "hotels" and "hotel" count as one. It only finds candidates; whether two texts
// contradict each other is for whoever reads them.
const heavy = (s) => new Set(words(digits(s)).filter((w) => !COMMON.has(w) && (w.length > 3 || /[^\x00-\x7f]/.test(w))).map((w) => (w.length > 4 ? w.replace(/s$/, '') : w).slice(0, 5))); // “wants” and “want” are one word, too
// Does a plain message want something? Then it is better sent as a request or a question: that stands on the sheet at once, and does not wait until somebody has sorted it.
const ASKS = /[?？]|(?<!\p{L})(?:please|could (?:you|he|she|they)|can (?:you|he|she|they)|would (?:you|he|she|they|like)|needs? to|has to|have to|must|don[’']?t forget|remember to|make sure|let (?:me|us|her|him|them) know|deadline|bitte|könntest|kannst|muss|por favor|puedes|podrías|s[’']il (?:te|vous) pla[iî]t|tolong|mohon|harap)(?!\p{L})|กรุณา|ช่วย|ขอให้|ต้อง|อย่าลืม|ได้ไหม|หน่อย|ไหม/iu;
export const asksFor = (text) => ASKS.test(String(text ?? '').slice(0, 4000));
// “I am asking Nora and will let you know.” It is true, and it is no news: the other side sees anyway that it was received and is still open. Every sentence has to be of
// this kind; with anything else in it the message counts as one.
const OWN = /\bI(?:’|'| a)m (?:still |now )?(?:asking|checking|waiting|on it)\b|\bI have (?:just |now |already )?(?:asked|put|passed|got|received|the|your|this|that)\b|\bI (?:’|'| wi)?ll (?:ask|check|find out|let you|pass|get back|come back|tell you|be in touch)\b|\bI(?:’|'| wi)ll (?:ask|check|find out|let you|pass|get back|come back|tell you|be in touch)\b/i;
const YET = /\b(?:not|no|n[’']t|nothing|haven[’']t|don[’']t)\b[^.!]{0,80}\b(?:yet|so far|decided|know|heard)\b|\blet you know\b|\bas soon as\b|\bdoes not know\b|\bstill waiting for\b/i, WAITING_WORDS = /^(?:thanks?|thank you|got it|noted|understood|hello|hi|ok(?:ay)?)\b[^.!?]{0,60}$/i;
export function isHolding(text) { const t = String(text ?? '').trim(); if (!t || t.length > 400 || /[?？]/.test(t)) return false; const s = t.split(/(?<=[.!;])\s+/).filter(Boolean); return s.some((x) => OWN.test(x) || /\blet you know\b/i.test(x)) && s.some((x) => YET.test(x)) && s.every((x) => OWN.test(x) || YET.test(x) || WAITING_WORDS.test(x.replace(/[.!;]+$/, ''))); }
// A text that ends with a question mark is a question, unless it asks somebody to do something (“Could Ben bring the ladder?”): that only the one who wrote it can tell.
const ENDS = /[?？]["”'’)\]]*\s*$|(?:ไหม|มั้ย|หรือเปล่า|หรือยัง)(?:คะ|ครับ|ค่ะ)?\s*$/u, DOES = /(?<!\p{L})(?:please|could|can|would|will|kindly|bitte|könnte\w*|kann\w*|würde\w*|podrías?|puedes?|tolong|mohon)(?!\p{L})|กรุณา|ช่วย|ขอให้/iu;
const ASKS_ONLY = /\bwould(?: \p{L}+)? like to know\b|\bwould \p{L}+ (?:like|prefer|mind|suit|fit|work|be (?:ok|okay|fine|all right))\b|\b(?:would|will|can) (?:that|this|it|which|what)\b/giu; // wants to hear something, not to have something done
export const isQuestion = (text) => { const t = String(text), asks = t.split(/(?<=[.!?？])\s+/).filter((x) => /[?？]["”'’)\]]*$/.test(x)); return (asks.length > 0 || ENDS.test(t)) && !(asks.length ? asks.join(' ') : t).replace(ASKS_ONLY, ' ').match(DOES); }; // also if a sentence follows
// Words that hurt when they arrive, however true the feeling behind them is. An agent is asked once whether it means them as they stand: “Nora hates mushrooms” is
// fine. It finds words, not tone; finding a kinder way is the agent's work.
const HEAT = [
  'hate[sd]?|hatred|despis(?:e|es|ed|ing)|loath(?:e|es|ed|ing)|can(?:no|’|\')t stand|(?:so )?sick of|fed up|sick and tired|(?:i|we|you|they)(?:’|\')ve had it with|(?:have|has) had it with|enough of (?:him|her|you|them|this)',
  'idiot\\p{L}*|moron\\p{L}*|stupid\\p{L}*|dumb(?:er|est|ass)?|lazy|pathetic|disgusting|useless|worthless|selfish\\p{L}*|narcissis\\p{L}+|insane|psycho(?:s|path\\p{L}*)?|liars?|losers?|jerks?|annoying|ridiculous|childish|nag(?:s|ging)?',
  'f+u+c+k\\p{L}*|sh[i!]t(?:s|ty|ting|head)?|bullshit|ass+holes?|bitch\\p{L}*|bastards?|damn(?:ed|it)?|crap(?:py)?|wtf|stfu|pissed', 'divorc\\p{L}+|(?:break(?:ing)?|broke) up with|leav(?:e|ing) (?:him|her|you|them) for good|ultimatum|last warning|shut up|never (?:speak|talk) to',
  'hass(?:e|t|en)|dumm(?:e[rnms]?|kopf|heit)?|blöd(?:e[rnms]?|sinn)?|faul(?:e[rnms]?|pelz)?|schei(?:ß|ss)\\p{L}*|scheidung|egoist\\p{L}*|widerlich|arschloch|schnauze voll|die nase voll|odio|te odio|estúpid\\p{L}*|divorci\\p{L}+|divorcio|mierda|egoísta|harto de|harta de|déteste|stupide|merde|égoïste|marre de|benci|bodoh|cerai|egois|goblok|muak',
].map((w) => new RegExp(`(?<![\\p{L}\\p{M}])(?:${w})(?![\\p{L}\\p{M}])`, 'giu')).concat(/เกลียด|งี่เง่า|โง่|ขี้เกียจ|หย่า(?!นม)|เห็นแก่ตัว|น่ารังเกียจ|รำคาญ|เหี้ย|ทนไม่ไหว|ไอ้(?=บ้า|โง่|เลว)/gu);
export function heated(text) { const t = String(text ?? ''), out = []; for (const re of HEAT) for (const m of t.matchAll(re)) if (!out.some((x) => x.toLowerCase() === m[0].toLowerCase())) out.push(m[0]); return out.slice(0, 6); }
/** What a message takes over word for word from something its person has only let out. The matter may and has to come through; eight words in a row are a quotation. */
export function echoes(message, raws) { const out = phrases(bare(digits(message)), 8); for (const r of raws) for (const [p] of phrases(bare(digits(r)), 8)) if (out.has(p)) return [`“${p}”`]; return []; }
/** Amounts and other numbers that stand in the original words, and are missing in what was made of them. */
export function lostNumbers(original, text) { const now = numbers(digits(text)); return [...numbers(digits(original))].filter(([v]) => !now.has(v)).map(([, shown]) => shown).slice(0, 6); }
// "Thanks, got it." Two agents could thank each other all night. Such a message arrives, but it wakes nobody.
const NOD = new Set('thanks thank you very so much many again a lot got it that noted received understood ok okay okey alright all right great perfect good sounds super cool nice wonderful lovely excellent cheers clear confirmed acknowledged copy roger have has this the your message messages for update info information letting me us know will do and i we our my is are both welcome youre no problem talk soon bye danke vielen dank verstanden erhalten alles klar gern gerne prima gracias muchas recibido vale perfecto entendido merci beaucoup bien recu daccord compris obrigado obrigada recebido entendi grazie mille ricevuto capito terima kasih oke siap diterima baik dear hi hello'.split(' '));
const CORE = new Set('thanks thank got noted received understood ok okay okey alright great perfect super cool nice wonderful lovely excellent cheers clear confirmed acknowledged copy roger welcome danke verstanden erhalten klar prima gracias recibido vale perfecto entendido merci recu compris obrigado obrigada recebido entendi grazie ricevuto capito terima oke siap diterima'.split(' ')); // a mere hello is none
const NODS = /ขอบคุณ(?:มาก)?|รับทราบ(?:แล้ว)?|ได้รับ(?:ข้อความ)?แล้ว|โอเค|เข้าใจแล้ว|ยินดี|ค่ะ|ครับ|คะ|นะ|谢谢|好的|收到|明白|ありがとう(?:ございます)?|了解(?:しました|です)?|감사합니다|네|알겠습니다/gu;
export function isNod(text, names = []) { const t = squash(String(text)).replace(NODS, ' ').replace(/[’']/g, ''), own = new Set(names.flatMap((n) => squash(n).split(/\s+/))), w = t.match(/[\p{L}\p{M}\p{N}]+/gu) ?? []; return text.length <= 200 && (w.some((x) => CORE.has(x)) || squash(String(text)) !== t) && w.length <= 25 && w.every((x) => NOD.has(x) || own.has(x)); }
export const same = (a, b) => { const f = (s) => squash(digits(s)).replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim(); return f(a) === f(b); }; // the same words, whatever the punctuation
// Words that carry only the asking. Names, days and numbers are not among them.
const ASKING = new Set('a an the i we you he she it they me us my our your his her their its if so and or please kindly could can would will should must like to for of in on at by with also just do does did is are be have has need needs there this that'.split(' '));
/** Is everything that was asked for in what is to be done now, with every name, day and number? Only then are the two one thing, whoever does it. */
export function within(asked, todo, doer = '') {
  if (/[^\x00-\x7f\u00c0-\u024f\s\p{P}\p{S}]/u.test(asked)) return same(asked, todo); // written without spaces, or in letters that are read sign by sign
  const own = words(digits(doer)), f = (s) => words(digits(s)).filter((w, i) => !ASKING.has(w) && !(i < 3 && own.includes(w))), a = new Set(f(asked)), b = new Set(f(todo)); return a.size >= 2 && [...a].every((w) => b.has(w));
}
export function shared(a, b) { const x = heavy(a); let n = 0; for (const w of heavy(b)) if (x.has(w)) n += 1; return n; }

/** How much of an older text comes back in a new one: words of weight, and numbers, dates and times. “Monday 11 January, 8:00 to 10:00” says more than any word. */
export function overlap(text, older) { const all = (s) => new Set([...heavy(s), ...numbers(digits(s)).keys()]), x = all(text), y = all(older); let n = 0; for (const w of y) if (x.has(w)) n += 1; const other = (f) => { const p = f(text), q = f(older); return p.size && q.size && ![...p].some((v) => q.has(v)); }; return { n: other(weekdays) || other((s) => new Set(numbers(digits(s)).keys())) ? 0 : n, all: y.size }; } // another day or another number is another thing
const weekdays = (s) => new Set((squash(String(s)).match(/\b(?:mon|tues|wednes|thurs|fri|satur|sun)day\b/g) ?? []));

/** Returns what an outgoing message repeats from private notes, leaving out what was already said in the open. */
export function privateHits(message, privateTexts, openTexts) {
  const secret = digits(privateTexts.join('\n')), open = digits(openTexts.join('\n'));
  message = digits(message);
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
