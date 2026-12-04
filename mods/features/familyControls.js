import { configRead } from '../config.js';

export const FAMILY_FILTER_VERSION = 'Pinkfong test 5';
export const familyFilterStats = { blocked: 0 };
const parseFamilyJson = JSON.parse;
const stringifyFamilyJson = JSON.stringify;

function normalizeFamilyText(value) {
  return String(value || '')
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function collectText(value, texts) {
  if (typeof value === 'string') {
    texts.push(value);
  } else if (Array.isArray(value)) {
    value.forEach(item => collectText(item, texts));
  } else if (value && typeof value === 'object') {
    for (const key of Object.keys(value)) {
      // Read display text, rather than URLs, thumbnails or tracking data.
      if (['text', 'simpleText', 'label', 'accessibilityData', 'runs', 'content', 'metadata', 'metadataRows', 'metadataParts', 'contentMetadataViewModel'].includes(key)) {
        collectText(value[key], texts);
      }
    }
  }
}

function collectChannelIds(value, ids) {
  if (!value || typeof value !== 'object') return;
  if (typeof value.browseId === 'string' && value.browseId.startsWith('UC')) {
    ids.push(value.browseId);
  }
  for (const key of Object.keys(value)) collectChannelIds(value[key], ids);
}

export function shouldBlockFamilyItem(item) {
  if (!configRead('familyKidsMode') || !item || typeof item !== 'object') return false;
  const renderer = item.lockupViewModel || item.tileRenderer || item.videoRenderer || item.gridVideoRenderer ||
    item.compactVideoRenderer || item.channelRenderer || item.gridChannelRenderer ||
    item.playlistRenderer || item.gridPlaylistRenderer;
  if (!renderer) return false;

  const videoId = renderer.onSelectCommand?.watchEndpoint?.videoId || renderer.videoId || renderer.contentId;
  if ((configRead('familyBlockedVideoIds') || []).includes(videoId)) return true;

  const channelIds = [];
  if (renderer.contentType === 'LOCKUP_CONTENT_TYPE_CHANNEL') channelIds.push(renderer.contentId);
  collectChannelIds(renderer.rendererContext?.commandContext, channelIds);
  collectChannelIds(renderer.metadata, channelIds);
  collectChannelIds(renderer.navigationEndpoint, channelIds);
  collectChannelIds(renderer.onSelectCommand?.browseEndpoint, channelIds);
  collectChannelIds(renderer.shortBylineText, channelIds);
  collectChannelIds(renderer.longBylineText, channelIds);
  collectChannelIds(renderer.ownerText, channelIds);
  if (renderer.channelId) channelIds.push(renderer.channelId);
  if ((configRead('familyBlockedChannelIds') || []).some(id => channelIds.includes(id))) return true;

  const texts = [];
  const lockupMetadata = renderer.metadata?.lockupMetadataViewModel;
  if (lockupMetadata) {
    collectText(lockupMetadata.title, texts);
    collectText(lockupMetadata.metadata, texts);
  }
  const metadata = renderer.metadata?.tileMetadataRenderer;
  if (metadata) {
    collectText(metadata.title, texts);
    // Channel names can be in any metadata line or item.
    for (const line of metadata.lines || []) {
      for (const item of line.lineRenderer?.items || []) {
        collectText(item.lineItemRenderer?.text, texts);
      }
    }
  }
  for (const key of ['title', 'shortBylineText', 'longBylineText', 'ownerText', 'channelName', 'accessibility']) {
    collectText(renderer[key], texts);
  }
  const searchableText = normalizeFamilyText(texts.join(' '));
  return (configRead('familyBlockedKeywords') || []).some(keyword => {
    const normalized = normalizeFamilyText(keyword);
    return normalized && searchableText.includes(normalized);
  });
}

// Cover search, grids, shelves and continuations without depending on their paths.
export function filterFamilyResponse(value) {
  if (!configRead('familyKidsMode')) return value;
  function visit(node) {
    if (!node || typeof node !== 'object') return;
    for (const key of Object.keys(node)) {
      const child = node[key];
      if (Array.isArray(child)) {
        node[key] = child.filter(item => {
          if (!shouldBlockFamilyItem(item)) return true;
          familyFilterStats.blocked++;
          return false;
        });
        node[key].forEach(visit);
      } else {
        visit(child);
      }
    }
  }
  visit(value);
  return value;
}

console.warn('[TizenTube Family Controls]', FAMILY_FILTER_VERSION, {
  kidsMode: configRead('familyKidsMode'),
  blockedKeywords: configRead('familyBlockedKeywords'),
});

// YouTube may retain its JSON parser before the userscript loads. Filter the
// network response too, so those callers cannot bypass the Family filter.
export function filterFamilyJsonText(text) {
  if (!configRead('familyKidsMode') || !text || !text.includes('Renderer')) return text;
  try {
    const prefix = text.startsWith(")]}'") ? text.slice(0, text.indexOf('\n') + 1) : '';
    const value = parseFamilyJson(text.slice(prefix.length));
    const before = familyFilterStats.blocked;
    filterFamilyResponse(value);
    return familyFilterStats.blocked === before ? text : prefix + stringifyFamilyJson(value);
  } catch (_) {
    return text;
  }
}

if (typeof Response !== 'undefined' && Response.prototype.text) {
  const originalResponseText = Response.prototype.text;
  Response.prototype.text = function () {
    return originalResponseText.apply(this, arguments).then(filterFamilyJsonText);
  };
}

if (typeof Response !== 'undefined' && Response.prototype.json) {
  const originalResponseJson = Response.prototype.json;
  Response.prototype.json = function () {
    return originalResponseJson.apply(this, arguments).then(filterFamilyResponse);
  };
}

if (typeof XMLHttpRequest !== 'undefined') {
  const prototype = XMLHttpRequest.prototype;
  const responseText = Object.getOwnPropertyDescriptor(prototype, 'responseText');
  const response = Object.getOwnPropertyDescriptor(prototype, 'response');
  const cache = new WeakMap();
  function filteredText(xhr, text) {
    if (!configRead('familyKidsMode') || !/\/youtubei\//.test(xhr.responseURL || '')) return text;
    const previous = cache.get(xhr);
    if (previous?.original === text) return previous.filtered;
    const filtered = filterFamilyJsonText(text);
    cache.set(xhr, { original: text, filtered });
    return filtered;
  }
  if (responseText?.get && responseText.configurable) {
    Object.defineProperty(prototype, 'responseText', {
      ...responseText,
      get() { return filteredText(this, responseText.get.call(this)); },
    });
  }
  if (response?.get && response.configurable) {
    Object.defineProperty(prototype, 'response', {
      ...response,
      get() {
        const value = response.get.call(this);
        if (!/\/youtubei\//.test(this.responseURL || '')) return value;
        if (this.responseType === 'json') return filterFamilyResponse(value);
        return typeof value === 'string' ? filteredText(this, value) : value;
      },
    });
  }
}
