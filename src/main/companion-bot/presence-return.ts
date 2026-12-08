const absenceMs = 10 * 60_000;
const greetingCooldownMs = 60 * 60_000;
const greetingVisibleMs = 10_000;

/** One quiet, local greeting when the user actually returns during this meeting. */
export class DailyPresenceReturn {
  private awaySince?: number;
  private greetedAt?: number;

  away(now = Date.now()) {
    this.awaySince ??= now;
  }

  update(idleSeconds: number, interacting: boolean, now = Date.now()): number | undefined {
    if (!Number.isFinite(idleSeconds) || idleSeconds < 0) return;
    if (idleSeconds >= 10) {
      const lastInput = now - idleSeconds * 1000;
      this.awaySince = Math.min(this.awaySince ?? lastInput, lastInput);
      return;
    }
    const awaySince = this.awaySince;
    this.awaySince = undefined;
    if (interacting) return;
    if (awaySince !== undefined && now - awaySince >= absenceMs
      && (this.greetedAt === undefined || now - this.greetedAt >= greetingCooldownMs)) this.greetedAt = now;
    if (this.greetedAt !== undefined && now >= this.greetedAt && now - this.greetedAt < greetingVisibleMs) return this.greetedAt;
  }
}
