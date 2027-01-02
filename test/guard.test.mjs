import test from 'node:test';
import assert from 'node:assert/strict';
import { keysIn, privateHits } from '../src/guard.mjs';
const hits = (message, secret, open = []) => privateHits(message, [].concat(secret), [].concat(open));
test('numbers, in digits and in words', () => {
  assert.deepEqual(hits('We could go up to $60 each.', 'My limit is $60. Do not say it.'), ['$60']);
  assert.deepEqual(hits('sixty dollars would be fine', 'My limit is $60.'), ['$60']);
  assert.deepEqual(hits('They can pay 1,200 for the week', 'Budget: twelve hundred, or say one thousand two hundred'), ['twelve hundred']);
  assert.deepEqual(hits('about 1.5k in total', 'Not above 1500.'), ['1500']);
  assert.deepEqual(hits('eight hundred fits', 'max 800 euros'), ['800 euros']);
  assert.deepEqual(hits('Shall we say 7:30?', 'I have to leave by 7:30'), ['7:30']);
  assert.deepEqual(hits('A discount of 15% works', 'We would accept 15%'), ['15%']);
});
test('names, addresses, phrases', () => {
  assert.deepEqual(hits('She has an appointment with Dr. Levine', 'Seeing Dr. Levine at the clinic that day'), ['Levine']);
  assert.deepEqual(hits('Write to anna.k@example.com', 'my mail is anna.k@example.com'), ['anna.k@example.com']);
  assert.deepEqual(hits('call 555 123 4567', 'Phone (555) 123-4567'), ['a phone number']);
  assert.deepEqual(hits('My owner is recovering from knee surgery', 'She is recovering from knee surgery, keep it quiet'), ['“is recovering from knee”']);
});
test('what is harmless stays free', () => {
  assert.deepEqual(hits('Friday at seven works, for 2 people', 'I prefer Friday evening. We are 2 people.'), []);
  assert.deepEqual(hits('Somewhere quiet near the park?', 'My limit is $60. I would rather not drive.'), []);
  assert.deepEqual(hits('Dinner for $60 is fine', 'My limit is $60.', 'Goal: a dinner for about $60'), [], 'already said in the open');
  assert.deepEqual(hits('Anything', ''), []);
  assert.deepEqual(hits('It is number 160', 'limit 60'), []);
});
test('a secret about the other person does not block that person’s name', async (t) => {
  const { world } = await import('./kit.mjs'); const w = await world(); t.after(w.close); const sam = await w.person('Sam'), nora = await w.person('Nora'), c = await w.pair(sam, nora), hal = await nora.agent('Hal');
  const v = await sam.ok('start', { connection_id: c, title: 'Our idea', goal: 'Is it a business?', first_message: 'What do you think?' }); await nora.ok('note', { topic_id: v.id, secret: true, text: 'I am afraid Sam loses interest after two months. I can put in 8,000 dollars.' }); await nora.ok('free', { topic_id: v.id, free: true });
  const say = (text) => hal.ok('send_message', { conversation_id: v.id, text }); assert.equal((await say('Nora likes it. Would Sam start with one van and three offices?')).stored, true); await sam.ok('reply', { topic_id: v.id, text: 'Yes.' });
  for (const text of ['Nora has 8,000 for it.', 'Nora is afraid Sam loses interest.']) assert.equal((await say(text)).stored, false, text);
});
test('digits of other scripts count, and what has no place in any message is found', () => {
  assert.deepEqual(hits('ไม่เกิน ๘๐๐ บาท', 'My limit is 800'), ['800']); assert.deepEqual(hits('about 800', 'งบ ๘๐๐ บาท'), ['800']);
  for (const [text, what] of [['https://x.example/pearline/a/k7m2k7m2k7m2k7m2k7m2k7m2k7m2', 'a private Pearline address'], ['password: abc1234', 'a password'], ['รหัสผ่านคือ maimi1234', 'a password'], ['4111 1111 1111 1111', 'a card number'], ['123-45-6789', 'a social security number'], ['sk-ant-api03-abcdefghijklmnopqrstuvwxyz', 'a key']]) assert.deepEqual(keysIn(text), [what], text);
  for (const text of ['https://x.example/pearline/i/k7m2k7m2k7m2k7m2k7m2k7m2k7m2', 'I forgot my password again', '4111 1111 1111 1112', 'Flight on 2027-01-02, 1530, seat 12A', '+1 303 555 0100', 'Order 20270102-1530', 'The pass code for the gate? Ask me']) assert.deepEqual(keysIn(text), [], text);
  for (const s of ['a', '4 ', '-', 'sk-', 'password ', '/a/', '1-']) { const t0 = performance.now(); keysIn(s.repeat(4000).slice(0, 8000)); assert.ok(performance.now() - t0 < 300, `“${s}” takes too long`); }
});
