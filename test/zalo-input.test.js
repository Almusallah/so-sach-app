import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseMoneyCommand } from '../src/amount.js';
import { matchCommand, matchCommandFuzzy, suggestCommands, suggestionText } from '../src/commands.js';

test('Vietnamese accents, Unicode keyboards and whitespace preserve amounts and descriptions', () => {
  for (const text of ['chi phí 500 nghìn cà phê hôm qua', 'CHỈ PHÍ 500 NGHĨN cà phê hồm quà', 'chi phi 500 nghin cà phê hom qua', 'chi phí 500 nghìn cà phê hôm qua'.normalize('NFD')]) {
    assert.deepEqual(parseMoneyCommand(text,{today:'2026-09-12'}),{type:'chi',amount:500000,date:'2026-09-11',description:'cà phê'});
  }
  assert.equal(parseMoneyCommand('thú   2 triều 4').amount,2400000);
  assert.equal(matchCommand('📊 QUỲ   NÀY'), 'quarter');
  assert.equal(matchCommandFuzzy('menuu'), 'menu');
});
test('typos suggest resending without silently recording an amount', () => {
  for (const [text, suggestion] of [['thuu 500k cà phê','thu 500k cà phê'],['chii 500k','chi 500k'],['chi 500 nghim hôm qua','chi 500 nghin hom qua'],['thu 2 treiu','thu 2 trieu']]) {
    const parsed=parseMoneyCommand(text,{today:'2026-09-12'});
    assert.ok(parsed.suggestions.includes(suggestion),text);
    assert.equal(parsed.amount,undefined);
  }
  assert.deepEqual(suggestCommands('hepl','en'),['help']);
  assert.ok(suggestCommands('suaa').includes('sửa'));
  assert.equal(matchCommandFuzzy('suaa'),null);
  assert.match(suggestionText(['thu 500k'],'en'),/Nothing was recorded or changed/);
});
test('ambiguous quantities, money direction and connection codes remain protected', () => {
  assert.equal(parseMoneyCommand('500k').needsType,true);
  assert.equal(parseMoneyCommand('chi 2 chai nước').needsAmount,true);
  assert.equal(parseMoneyCommand('chi 2 xĩ').ambiguousUnit,'xị');
  for(const word of ['ABC123','summry','spa','khai','thu']) assert.deepEqual(suggestCommands(word),[]);
});
