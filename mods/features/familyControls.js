import { configRead } from '../config.js';

export const FAMILY_FILTER_VERSION = 'Pinkfong test 2';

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
      if (['text', 'simpleText', 'label', 'accessibilityData', 'runs'].includes(key)) {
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
  const renderer = item.tileRenderer || item.videoRenderer || item.gridVideoRenderer ||
    item.compactVideoRenderer || item.channelRenderer || item.gridChannelRenderer ||
    item.playlistRenderer || item.gridPlaylistRenderer;
  if (!renderer) return false;

  const videoId = renderer.onSelectCommand?.watchEndpoint?.videoId || renderer.videoId || renderer.contentId;
  if ((configRead('familyBlockedVideoIds') || []).includes(videoId)) return true;

  const channelIds = [];
  collectChannelIds(renderer.metadata, channelIds);
  collectChannelIds(renderer.navigationEndpoint, channelIds);
  collectChannelIds(renderer.onSelectCommand?.browseEndpoint, channelIds);
  collectChannelIds(renderer.shortBylineText, channelIds);
  collectChannelIds(renderer.longBylineText, channelIds);
  collectChannelIds(renderer.ownerText, channelIds);
  if (renderer.channelId) channelIds.push(renderer.channelId);
  if ((configRead('familyBlockedChannelIds') || []).some(id => channelIds.includes(id))) return true;

  const texts = [];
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
        node[key] = child.filter(item => !shouldBlockFamilyItem(item));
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
