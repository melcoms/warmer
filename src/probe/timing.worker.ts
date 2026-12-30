// Runs the timing away from the page, so that drawing the globe can't delay it.
import { timeRequests, type Job } from "./timing.ts";

addEventListener("message", async ({ data }: MessageEvent<Job & { id: number }>) => {
  try {
    postMessage({ id: data.id, timings: await timeRequests(data) });
  } catch {
    postMessage({ id: data.id });
  }
});
