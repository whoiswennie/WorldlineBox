import { createHash } from 'node:crypto';

const sentences = (text: string) => text.split(/[。！？.!?\r\n]+/u)
  .map(part => part.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')).filter(Boolean);
const fingerprint = (text: string) => createHash('sha256').update(text).digest('hex');

/** Ignore only the host-generated heading and formatting. Preserve dates,
 * numbers, wording and punctuation inside the actual account. */
export function diaryBody(text: string) {
  return text.replace(/^\d{4}-\d{2}-\d{2} (?:时段手记|一日回顾)（[^）\r\n]+）\r?\n/u, '')
    .normalize('NFC').trim().replace(/\s+/gu, ' ');
}

/** Only fingerprints of text actually shown in this turn are needed to reject a
 * verbatim transcript returned as the diary. They disappear with the turn. */
export class PresenceDiaryText {
  private readonly sentences = new Set<string>();

  observe(text: string) {
    for (const part of sentences(text)) if (part.length >= 6) this.sentences.add(fingerprint(part));
  }

  accepts(text: string) {
    if (!text.trim() || text.length > 1600 || /data:(?:image|audio|video)\/|\d{2}:\d{2}(?::\d{2})?[.,]\d{3}\s*(?:–|-->|-)|^\s*(?:\{|"?(?:recordingAudio|observationImages)"?\s*:)/imu.test(text))
      return false;
    return this.isParaphrase(text);
  }

  // Ordinary chat diaries keep their existing format and length limits.
  isParaphrase(text: string) {
    const parts = sentences(text);
    const length = parts.reduce((sum, part) => sum + part.length, 0);
    const copied = parts.reduce((sum, part) => sum + (this.sentences.has(fingerprint(part)) ? part.length : 0), 0);
    return length > 0 && (copied === 0 || copied < length * 0.65);
  }
}
