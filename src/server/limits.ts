import { AppError } from "./errors";

/** Counts what happened under a name, to allow only so much of it in any stretch of time. */
export class Rate {
  private readonly times = new Map<string, number[]>();

  /** Milliseconds until the next one is allowed, 0 when that is now. */
  wait(name: string, { most, ms }: { most: number; ms: number }, now: number): number {
    const recent = (this.times.get(name) ?? []).filter((t) => t > now - ms);
    if (recent.length) this.times.set(name, recent);
    else this.times.delete(name);
    return recent.length < most ? 0 : recent[recent.length - most]! + ms - now;
  }
  add(name: string, now: number): void {
    this.times.set(name, [...(this.times.get(name) ?? []), now]);
  }
  takeBack(name: string, now: number): void {
    const times = this.times.get(name) ?? [];
    const at = times.lastIndexOf(now);
    if (at >= 0) times.splice(at, 1);
  }
  forgetBefore(time: number): void {
    for (const [name, times] of this.times) if (times.every((t) => t < time)) this.times.delete(name);
  }
}

/** The person has tasks one after the other. The network decides whose turn is next, so more copies or accounts give no more turns. */
export interface Who {
  person: string;
  network: string;
}

interface TurnLimits {
  /** Running and waiting tasks. */
  perPerson: number;
  perNetwork: number;
  inAll: number;
}

const LONGEST_REST = 2_000;

/**
 * One heavy task at a time for the whole server, in fair turns: next is the network that was served longest ago.
 * Whoever sends a hundred of them waits for his own, and everybody else waits for one.
 */
export class Turns {
  private running: Who | null = null;
  private readonly waiting: { who: Who; go: () => void }[] = [];
  private readonly served = new Map<string, number>();
  private turn = 0;

  constructor(private readonly limits: TurnLimits, private readonly message: string) {}

  /** With `rest`, the next task starts only after a break as long as this one took, so half of the time stays free for everybody else. */
  async run<T>(who: Who, task: () => Promise<T>, rest = false): Promise<T> {
    const inside = [...(this.running ? [this.running] : []), ...this.waiting.map((w) => w.who)];
    const { perPerson, perNetwork, inAll } = this.limits;
    if (inside.length >= inAll || inside.filter((w) => w.person === who.person).length >= perPerson || inside.filter((w) => w.network === who.network).length >= perNetwork) {
      throw new AppError(429, "busy", this.message, undefined, 2);
    }
    await new Promise<void>((go) => { this.waiting.push({ who, go }); this.next(); });
    const start = performance.now();
    try {
      return await task();
    } finally {
      const done = () => { this.running = null; this.next(); };
      if (rest) setTimeout(done, Math.min(performance.now() - start, LONGEST_REST));
      else done();
    }
  }

  private next(): void {
    if (this.running) return;
    if (this.waiting.length === 0) return this.served.clear();
    const last = ({ who }: { who: Who }) => this.served.get(who.network) ?? 0;
    const first = this.waiting.reduce((a, b) => (last(b) < last(a) ? b : a));
    this.waiting.splice(this.waiting.indexOf(first), 1);
    this.running = first.who;
    this.served.set(first.who.network, ++this.turn);
    first.go();
  }
}

// Pages and routes are separate bundles in one process, and these limits are for the whole process.
const shared = globalThis as { joblineTurns?: { sheets: Turns; heavy: Turns } };
export const turns = (shared.joblineTurns ??= {
  /** Reading uploaded spreadsheets. The worst file takes about 300 MB, and a waiting one is held in memory. */
  sheets: new Turns({ perPerson: 2, perNetwork: 4, inAll: 20 }, "Many files are being read right now. Try again in a moment."),
  /** Previews, imports, exports and PDFs: work on the one thread that answers everybody. */
  heavy: new Turns({ perPerson: 8, perNetwork: 16, inAll: 40 }, "Too many previews and files at once. Try again in a moment."),
});
