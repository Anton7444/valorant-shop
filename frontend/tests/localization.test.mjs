// Run with node --test tests/localization.test.mjs on Node 22.18+.
import test from 'node:test';
import assert from 'node:assert/strict';
import { messages } from '../src/context/messages.ts';
import { translations, normalizeQueue } from '../src/context/translate.ts';

const { 'zh-TW': tw, 'zh-CN': cn, 'en-US': en } = translations;

test('all translated messages have both scripts and valid placeholders', () => {
  for (const [key, pair] of Object.entries(messages)) {
    assert.equal(pair.length, 2, key);
    for (const value of pair) {
      assert.match(value, /\p{Script=Han}/u, key);
      for (const field of value.match(/\{\d+\}/g) ?? []) assert.ok(key.includes(field), key);
      for (const field of key.match(/\{\d+\}/g) ?? []) {
        // English has an extra plural suffix in the remaining-days message.
        if (field === '{1}' && key === '{0} day{1} left') continue;
        assert.ok(value.includes(field), key);
      }
    }
  }
});

test('store and login use the short bundle name', () => {
  assert.equal(tw('Featured bundle'), '組合包');
  assert.equal(cn('Featured bundle'), '套装');
  assert.equal(en('Featured bundle'), 'Featured bundle');
});

test('mode labels are shared across filters, history and the battle pass', () => {
  assert.equal(normalizeQueue('竞技模式'), normalizeQueue('competitive'));
  assert.equal(tw.mode('竞技模式'), '競技模式');
  assert.equal(en.mode('竞技模式'), 'Competitive');
  assert.equal(tw.mode('hurm'), '團隊死鬥模式');
  assert.equal(cn.mode('Team Deathmatch'), '团队乱斗');
  assert.equal(tw.mode('skirmish2v2'), '火線交鋒 2v2');
  assert.equal(cn.mode('SKIRMISH2V2'), '斗牛 2v2');
  assert.equal(en.mode('skirmish2v2'), 'Skirmish 2v2');
  assert.equal(tw.mode(''), '自訂對戰');
  assert.equal(tw.mode('New queue'), 'New queue');
});

test('game terminology, Tencent messages and substitution respect the locale', () => {
  assert.equal(tw.tier('Exclusive Edition'), '限定');
  assert.equal(cn.tier('exclusive'), '传奇');
  assert.equal(en.tier('Exclusive Edition'), 'Exclusive Edition');
  assert.equal(tw.passName('Season 2026 // Act IV'), '2026賽季 // 第四章');
  assert.equal(tw.qr('等待微信扫码'), '等待微信掃碼');
  assert.equal(en.qr('等待微信扫码'), 'Waiting for WeChat scan');
  assert.equal(tw('Preview {0}', 'Mode {1}'), '預覽 Mode {1}');
});

test('Tencent match cards localize PC agents, maps and skirmish queues', async () => {
  const { matchAgent, matchMap } = await import('../src/utils/matchAssets.ts');
  assert.equal(tw('Recent matches'), '近期戰績');
  assert.equal(tw('Skins'), '造型');
  assert.equal(tw.rank('铂金II'), '白金 II');
  assert.equal(en.rank('黄金III'), 'Gold III');
  assert.equal(tw.mode('斗牛2v2'), '火線交鋒 2v2');
  assert.equal(en.mode('斗牛 2V2'), 'Skirmish 2v2');
  assert.equal(matchAgent('贤者').uuid, '569fdd95-4d10-43ab-ca70-79becc718b46');
  assert.equal(matchAgent('贤者').names['zh-TW'], '聖祈');
  assert.equal(matchAgent('猎枭').names['en-US'], 'Sova');
  assert.equal(matchMap('斗牛 3').names['zh-TW'], '火線交鋒C');
  assert.equal(matchMap('斗牛2').names['en-US'], 'Skirmish B');
  assert.equal(matchMap('Unknown'), undefined);
});
