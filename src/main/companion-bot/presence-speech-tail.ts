import { BOT_PRESENCE_PREROLL_MS } from '../../shared/companion-bot-media';

/** The recorder receives delayed audio/video. Wait for the last detected sound
 * to reach those tracks before sealing, including after a short pause mid-word. */
export class PresenceSpeechTail {
  private timer?: ReturnType<typeof setTimeout>;
  active = false;

  update(voice: boolean, changed: () => void) {
    if (voice) {
      clearTimeout(this.timer);
      this.timer = undefined;
      if (!this.active) { this.active = true; changed(); }
    } else if (this.active && !this.timer) {
      this.timer = setTimeout(() => { this.timer = undefined; this.active = false; changed(); }, BOT_PRESENCE_PREROLL_MS);
      this.timer.unref();
    }
  }

  reset() {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.active = false;
  }
}
