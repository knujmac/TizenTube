import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

// Sanitized public YouTube TV search cards, captured December 4, 2026.
const fixtures = JSON.parse(fs.readFileSync(new URL('./fixtures/tv-search-lockups.json', import.meta.url)));
const source = fs.readFileSync(new URL('../features/familyControls.js', import.meta.url), 'utf8')
  .replace(/^import .*;\n/gm, '').replaceAll('export ', '');
const clone = value => JSON.parse(JSON.stringify(value));

function setup(extra = {}) {
  const settings = { familyKidsMode: true, familyBlockedKeywords: ['pinkfong', 'pink fong'],
    familyBlockedChannelIds: [], familyBlockedVideoIds: [], ...extra };
  class Response {
    text() { return Promise.resolve(JSON.stringify({ items: [fixtures.video, safeCard()] })); }
    json() { return this.text().then(JSON.parse); }
  }
  class XHR {
    constructor() {
      this.responseURL = 'https://www.youtube.com/youtubei/v1/search';
      this.responseType = '';
      this.raw = JSON.stringify({ items: [fixtures.video, safeCard()] });
    }
    get responseText() { return this.raw; }
    get response() { return this.responseType === 'json' ? JSON.parse(this.raw) : this.raw; }
  }
  const context = vm.createContext({ configRead: key => settings[key], console: { warn() {} }, Response, XMLHttpRequest: XHR });
  vm.runInContext(source + '\nglobalThis.api = { shouldBlockFamilyItem, filterFamilyResponse, filterFamilyJsonText, familyFilterStats };', context);
  return { ...context.api, settings, Response, XHR };
}

function safeCard() {
  const card = clone(fixtures.video);
  card.lockupViewModel.metadata.lockupMetadataViewModel.title.content = 'Nature documentary';
  card.lockupViewModel.metadata.lockupMetadataViewModel.metadata.contentMetadataViewModel.metadataRows = [
    { metadataParts: [{ text: { content: 'Nature Channel' } }] }
  ];
  return card;
}

test('actual TV lockup title and channel cards are blocked', () => {
  const api = setup();
  assert.equal(api.shouldBlockFamilyItem(clone(fixtures.video)), true);
  assert.equal(api.shouldBlockFamilyItem(clone(fixtures.channel)), true);
  assert.equal(api.shouldBlockFamilyItem(safeCard()), false);
});

test('channel metadata blocks a video even when its title does not match', () => {
  const api = setup();
  const card = clone(fixtures.video);
  card.lockupViewModel.metadata.lockupMetadataViewModel.title.content = 'Songs for children';
  assert.equal(api.shouldBlockFamilyItem(card), true);
});

test('channel IDs from modern action menus and channel cards are respected', () => {
  const card = safeCard();
  const menu = card.lockupViewModel.rendererContext.commandContext.onLongPress.innertubeCommand.showMenuCommand.menu.menuRenderer.items;
  const id = menu[0].menuNavigationItemRenderer.navigationEndpoint.browseEndpoint.browseId;
  assert.equal(setup({ familyBlockedKeywords: [], familyBlockedChannelIds: [id] }).shouldBlockFamilyItem(card), true);
  const channel = clone(fixtures.channel);
  assert.equal(setup({ familyBlockedKeywords: [], familyBlockedChannelIds: [channel.lockupViewModel.contentId] }).shouldBlockFamilyItem(channel), true);
});

test('search layouts and continuations remove blocked cards and preserve unrelated results', () => {
  const api = setup();
  for (const path of ['contents', 'continuationContents']) {
    const response = { [path]: { gridRenderer: { items: [clone(fixtures.video), safeCard(), clone(fixtures.channel)] } }, header: 'Search results for pinkfong' };
    api.filterFamilyResponse(response);
    assert.equal(response[path].gridRenderer.items.length, 1);
    assert.equal(response.header, 'Search results for pinkfong');
  }
});

test('legacy tiles and exact video IDs remain supported', () => {
  const api = setup({ familyBlockedVideoIds: ['video-id'] });
  assert.equal(api.shouldBlockFamilyItem({ tileRenderer: { metadata: { tileMetadataRenderer: { title: { simpleText: 'Pink Fong songs' } } } } }), true);
  assert.equal(api.shouldBlockFamilyItem({ videoRenderer: { videoId: 'video-id' } }), true);
});

test('Kids Mode off preserves every result and original network text', () => {
  const api = setup({ familyKidsMode: false });
  const response = { items: [clone(fixtures.video), clone(fixtures.channel)] };
  api.filterFamilyResponse(response);
  assert.equal(response.items.length, 2);
  const xhr = new api.XHR();
  assert.equal(xhr.responseText, xhr.raw);
});

test('fetch and XHR readers filter results for callers retaining the native JSON parser', async () => {
  const api = setup();
  assert.equal(JSON.parse(await new api.Response().text()).items.length, 1);
  assert.equal((await new api.Response().json()).items.length, 1);
  const xhr = new api.XHR();
  assert.equal(JSON.parse(xhr.responseText).items.length, 1);
  const count = api.familyFilterStats.blocked;
  assert.equal(xhr.response, xhr.responseText);
  assert.equal(api.familyFilterStats.blocked, count);
  xhr.responseType = 'json';
  assert.equal(xhr.response.items.length, 1);
  xhr.responseURL = 'https://example.com/data';
  assert.equal(xhr.responseText, xhr.raw);
});

test('invalid network text remains unchanged and XSSI prefixes are preserved', () => {
  const api = setup();
  assert.equal(api.filterFamilyJsonText('not JSON'), 'not JSON');
  const text = ")]}'\n" + JSON.stringify({ items: [fixtures.video] });
  const filtered = api.filterFamilyJsonText(text);
  assert.equal(filtered.slice(0, 5), ")]}'\n");
  assert.equal(JSON.parse(filtered.slice(5)).items.length, 0);
});
