// Keeps every test off the network. No server is ever timed, and no game is ever saved for real.
import { beforeEach, vi } from "vitest";

beforeEach(() => {
  vi.stubGlobal("fetch", async (input: unknown) => {
    throw new Error(`Tests stay offline, but something asked for ${input}`);
  });
});
