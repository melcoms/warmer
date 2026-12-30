// Hands timing jobs to a worker, or does them on the page if the browser won't run one.
import { timeRequests, type Job, type Timings } from "./timing.ts";

interface Waiting {
  job: Job;
  done(timings: Timings | PromiseLike<Timings>): void;
  failed(error: Error): void;
}

export class Stopwatch {
  private worker: Worker | null = null;
  private waiting = new Map<number, Waiting>();
  private jobs = 0;

  constructor() {
    try {
      this.worker = new Worker(new URL("./timing.worker.ts", import.meta.url), { type: "module" });
    } catch {
      return; // Everything runs on the page instead.
    }
    this.worker.addEventListener("message", ({ data }: MessageEvent<{ id: number; timings?: Timings }>) => {
      const job = this.waiting.get(data.id);
      this.waiting.delete(data.id);
      if (data.timings) job?.done(data.timings);
      else job?.failed(new Error("No answer"));
    });
    this.worker.addEventListener("error", () => this.carryOnWithoutWorker());
  }

  time(job: Job): Promise<Timings> {
    if (!this.worker) return timeRequests(job);
    const id = this.jobs++;
    this.worker.postMessage({ ...job, id });
    return new Promise((done, failed) => this.waiting.set(id, { job, done, failed }));
  }

  private carryOnWithoutWorker(): void {
    this.stop();
    for (const { job, done } of this.waiting.values()) done(timeRequests(job));
    this.waiting.clear();
  }

  stop(): void {
    this.worker?.terminate();
    this.worker = null;
  }
}
