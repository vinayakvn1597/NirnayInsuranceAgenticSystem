// The work queue (P1 surge). Jobs run a few at a time so a monsoon spike waits in line
// instead of overloading the API, people waiting on the claim go first, and no two jobs
// ever touch the same claim at once.

interface Job {
  key: string; // claim id: jobs with the same key run one after another
  priority: number; // lower runs first
  seq: number; // first in, first out within a priority
  run: () => Promise<void>;
}

export class WorkQueue {
  private waiting: Job[] = [];
  private activeKeys = new Set<string>();
  private running = 0;
  private seq = 0;
  private idleWaiters: (() => void)[] = [];

  constructor(private concurrency: number) {}

  /** Jobs waiting plus jobs running: the brain's measure of load. */
  get depth() {
    return this.waiting.length + this.running;
  }

  push<T>(key: string, priority: number, fn: () => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      this.waiting.push({ key, priority, seq: this.seq++, run: () => fn().then(resolve, reject) });
      this.pump();
    });
  }

  /** Resolves once nothing is waiting or running. */
  idle(): Promise<void> {
    if (this.depth === 0) return Promise.resolve();
    return new Promise((resolve) => this.idleWaiters.push(resolve));
  }

  private next(): number {
    let best = -1;
    for (let i = 0; i < this.waiting.length; i++) {
      const job = this.waiting[i];
      if (this.activeKeys.has(job.key)) continue;
      const b = this.waiting[best];
      if (best < 0 || job.priority < b.priority || (job.priority === b.priority && job.seq < b.seq)) best = i;
    }
    return best;
  }

  private pump() {
    while (this.running < this.concurrency) {
      const i = this.next();
      if (i < 0) break;
      const [job] = this.waiting.splice(i, 1);
      this.running++;
      this.activeKeys.add(job.key);
      void job.run().finally(() => {
        this.running--;
        this.activeKeys.delete(job.key);
        this.pump();
        if (this.depth === 0) this.idleWaiters.splice(0).forEach((resolve) => resolve());
      });
    }
  }
}
