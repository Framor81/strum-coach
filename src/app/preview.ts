import { PatternClock } from '../core/timing';
import type { AudioEngine } from './audio';
import type { Settings } from './settings';

export interface GuideEvent {
  kind: 'countin' | 'slot';
  time: number; // scheduled (click) time
  pos: number; // slot position, or count-in beat
  bar: number;
}

/**
 * Free-running metronome + pattern guide (no recording). Uses a lookahead scheduler so
 * tempo changes apply immediately and smoothly. Pause remembers the position; reset rewinds.
 */
export class PreviewMetronome {
  state: 'stopped' | 'running' | 'paused' = 'stopped';
  events: GuideEvent[] = [];
  private clock: PatternClock | null = null;
  private timer = 0;
  private group: GainNode | null = null;
  private resumePos = 0;
  /** Called as each pattern slot is scheduled (about 0.12 s ahead), e.g. to schedule a guitar stroke with it. */
  onSlot: ((e: { time: number; pos: number; bar: number }) => void) | null = null;
  /** Called when the guide starts, pauses or resets. */
  onRestart: (() => void) | null = null;

  constructor(
    private engine: AudioEngine,
    private settings: () => Settings,
  ) {}

  async start(): Promise<void> {
    await this.engine.init();
    if (this.state === 'running') return;
    const s = this.settings();
    this.group = this.engine.newClickGroup(s.clickSound ? s.clickVolume : 0);
    this.clock = new PatternClock(this.engine.ctx.currentTime + 0.15, this.resumePos);
    this.events = [];
    this.state = 'running';
    this.onRestart?.();
    this.tick();
    this.timer = window.setInterval(() => this.tick(), 25);
  }

  private tick() {
    if (!this.clock || !this.group) return;
    const s = this.settings();
    this.group.gain.value = s.clickSound ? s.clickVolume : 0;
    const horizon = this.engine.ctx.currentTime + 0.12;
    while (this.clock.peekTime() < horizon) {
      const e = this.clock.next(s.bpm);
      if (e.kind === 'countin') {
        this.engine.click(this.group, e.time, e.beat === 0 ? 'bar' : 'beat', s.clickPitch);
        this.events.push({ kind: 'countin', time: e.time, pos: e.beat, bar: -1 });
      } else {
        if (e.pos % 2 === 0) this.engine.click(this.group, e.time, e.pos === 0 ? 'bar' : 'beat', s.clickPitch);
        else if (s.clickOnAnd) this.engine.click(this.group, e.time, 'and', s.clickPitch);
        this.events.push({ kind: 'slot', time: e.time, pos: e.pos, bar: e.bar });
        this.onSlot?.({ time: e.time, pos: e.pos, bar: e.bar });
      }
    }
    if (this.events.length > 64) this.events.splice(0, this.events.length - 64);
  }

  /** The event to show at visual time `now` (defaults to the audible clock), or null. */
  current(now = this.engine.audibleNow()): GuideEvent | null {
    if (this.state !== 'running') return null;
    let cur: GuideEvent | null = null;
    for (const e of this.events) if (e.time <= now) cur = e;
    return cur;
  }

  pause(): void {
    if (this.state !== 'running') return;
    const cur = this.current();
    // Remember the bar too (mod 2), so a 2-bar pattern resumes in the right bar.
    this.resumePos = cur && cur.kind === 'slot' ? ((cur.bar % 2) * 8 + cur.pos + 1) % 16 : this.resumePos;
    this.halt();
    this.state = 'paused';
  }

  reset(): void {
    this.halt();
    this.resumePos = 0;
    this.state = 'stopped';
  }

  private halt() {
    this.onRestart?.();
    clearInterval(this.timer);
    this.group?.disconnect(); // silences every click already scheduled
    this.group = null;
    this.clock = null;
    this.events = [];
  }
}
