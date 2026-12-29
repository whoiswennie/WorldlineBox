'use strict';

// DeepMemo and TopicMemo normally return formatted strings. Across audiences
// we use native search windows / floor numbering only to locate candidates,
// and quote the canonical, receipt-checked source instead of that string.
const { createHash } = require('node:crypto');
const { dispatch } = require('./context.cjs');
const { prepareTurns } = require('../upstream/chat/VCPDistributedServer/Plugin/TopicMemo/TopicMemo.js');

function unavailable() {
  throw Object.assign(new Error('Original history could not be verified in this memory domain'), { code: 'MEMORY_PROVENANCE_UNAVAILABLE' });
}
function positive(value, fallback, max) {
  if (value === undefined) return fallback;
  if (!Number.isSafeInteger(value) || value <= 0 || value > max) throw new TypeError('Invalid history read limit');
  return value;
}

async function readManagedHistory(chat, host, companionId, { name, args = {}, context }) {
  if (!companionId || args.maid !== companionId || context?.agentId && context.agentId !== companionId ||
      chat.home !== host.home || !['TopicMemo', 'DeepMemo'].includes(name)) unavailable();
  await chat.sync();
  const owner = chat.owners.find(item => item.type === 'agent' && item.itemId === companionId);
  if (!owner) return { results: [] };
  const find = host.db.prepare("SELECT hash,topic,episode FROM history_receipts WHERE id=? AND state='done' AND NOT EXISTS(SELECT 1 FROM tombstones WHERE kind='message' AND id=history_receipts.id)");
  const results = [];
  let nextOffset;
  let remaining = positive(args.maxChars, 16000, 16000);
  const full = () => results.length >= 64 || remaining <= 0;
  function quote(topicId, turn, maxChars, position = 0) {
    const { id, role, content, timestamp, senderId } = turn.entry;
    if (typeof id !== 'string' || !id || id.length > 500 || typeof content !== 'string') unavailable();
    const receipt = find.get(id);
    if (!receipt || topicId !== (receipt.topic ?? 'episode-' + String(receipt.episode).padStart(8, '0')) ||
        createHash('sha256').update(JSON.stringify([role, content, timestamp, senderId])).digest('hex') !== receipt.hash) unavailable();
    // Never forward unchecked mirror metadata (including titles and names).
    const cap = Math.min(maxChars, remaining);
    let start = Math.min(Math.max(0, position - Math.floor(cap / 3)), Math.max(0, content.length - cap));
    if (start && /[\uDC00-\uDFFF]/u.test(content[start])) start--;
    let text = content.slice(start, start + cap);
    if (/[\uD800-\uDBFF]$/u.test(text)) text = text.slice(0, -1);
    if (!text) { remaining = 0; return; }
    remaining -= text.length;
    results.push({ topicId, seq: turn.seq, role, senderId, timestamp, content: text, sourceMessageIds: [id],
      ...(text.length < content.length ? { excerpt: true } : {}) });
  }
  async function turnsOf(topic) {
    if (!topic) unavailable();
    const history = await dispatch('session.get', { agent: companionId, session: topic.topicId }, { home: host.home });
    return prepareTurns(history, owner, 'User');
  }

  if (name === 'DeepMemo') {
    const query = args.keyword;
    if (typeof query !== 'string' || !query.trim() || query.length > 4000) throw new TypeError('Invalid history query');
    const size = positive(args.window_size, 4, 12), limit = positive(args.resultLimit, 8, 20);
    // The source room has no current topic in the requesting conversation.
    const { windows } = await chat.facade.client.searchMemories({ ownerType: 'agent', ownerId: owner.storageId,
      query, excludeCurrentTopic: false, windowBefore: size, windowAfter: size, candidateLimit: 50, resultLimit: limit, maxChars: remaining });
    if (!Array.isArray(windows)) unavailable();
    const sources = new Map();
    for (const window of windows.slice(0, limit)) {
      if (full()) break;
      if (window.ownerType !== 'agent' || window.ownerId !== owner.storageId || !Array.isArray(window.messages)) unavailable();
      const topic = owner.topics.find(item => item.storageId === window.topicId);
      if (!topic) unavailable();
      if (!sources.has(topic)) {
        const turns = await turnsOf(topic);
        sources.set(topic, new Map(turns.map(turn => [turn.entry.id, turn])));
      }
      // Native windows can merge adjacent matches. Keep a literal match
      // within the bounded page even when its preceding turns are very long.
      const needle = query.toLowerCase();
      const anchor = window.messages.findIndex(hit => hit.contentRaw?.toLowerCase().includes(needle));
      const count = Math.min(64 - results.length, Math.max(1, Math.floor(remaining / 100)));
      const start = Math.max(0, Math.min(anchor - Math.floor(count / 2), window.messages.length - count));
      const page = window.messages.slice(start, start + count);
      for (const [index, hit] of page.entries()) {
        if (full()) break;
        const turn = sources.get(topic).get(hit.msgId);
        if (!turn || hit.ownerType !== 'agent' || hit.ownerId !== owner.storageId || hit.topicId !== topic.storageId ||
            hit.contentRaw !== turn.entry.content || hit.role !== turn.role) unavailable();
        const position = turn.entry.content.toLowerCase().indexOf(needle);
        quote(topic.topicId, turn, Math.floor(remaining / (page.length - index)), Math.max(0, position));
      }
    }
  } else if (args.command === 'ListTopics') {
    const filter = (args.query || '').toLowerCase();
    const offset = args.offset ?? 0;
    if (!Number.isSafeInteger(offset) || offset < 0) throw new TypeError('Invalid history offset');
    const limit = positive(args.limit, 30, 30);
    const config = chat.ownerConfigs.get(owner.storageId);
    const topics = config.topics.filter(topic => !filter || topic.name.toLowerCase().includes(filter) || topic.id.toLowerCase().includes(filter));
    if (offset + limit < topics.length) nextOffset = offset + limit;
    for (const entry of topics.slice(offset, offset + limit)) {
      const topic = owner.topics.find(item => item.storageId === entry.id);
      const turns = await turnsOf(topic);
      if (turns.length) quote(topic.topicId, turns[0], 160);
    }
  } else {
    const topic = owner.topics.find(item => item.topicId === args.topic_id || item.storageId === args.topic_id);
    const turns = await turnsOf(topic);
    if (args.command === 'SearchTopic') {
      const query = args.query;
      if (typeof query !== 'string' || !query.trim() || query.length > 4000) throw new TypeError('Invalid topic query');
      const normalize = text => args.caseSensitive ? text : text.toLowerCase();
      const needle = normalize(query), limit = positive(args.maxResults, 20, 30);
      for (const turn of turns) {
        if (full() || results.length === limit) break;
        const position = normalize(turn.entry.content).indexOf(needle);
        if (position >= 0) quote(topic.topicId, turn, 500, position);
      }
    } else {
      const outline = args.command === 'OutlineTopic';
      if (!outline && args.command !== 'GetTopicContent') throw new TypeError('Unsupported history command');
      const count = outline ? positive(args.limit, 30, 30) : positive(args.tail, 20, 50);
      const limit = outline ? 160 : positive(args.maxCharsPerTurn, 4000, 8000);
      const explicit = args.startSeq !== undefined || args.endSeq !== undefined;
      const start = explicit ? Math.max(0, (args.startSeq ?? 1) - 1) : Math.max(0, turns.length - count);
      const end = Math.min(start + (outline ? count : 50), args.endSeq ?? turns.length);
      for (const turn of turns.slice(start, end)) {
        if (full()) break;
        quote(topic.topicId, turn, limit);
      }
    }
  }
  host.assertWithdrawalsSettled();
  return { results, ...(nextOffset !== undefined ? { nextOffset } : {}) };
}

module.exports = { readManagedHistory };
