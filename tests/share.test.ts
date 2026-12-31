// @vitest-environment jsdom
// The picture people share, and the box around it.
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { Card } from "../src/ui/share-card.ts";

let written: string[];
const card: Card = { lead: "Warmer missed me by", big: "40 miles", sub: "just from how long servers took to answer", heat: 0.9, ask: "Can it find you?" };

beforeEach(() => {
  written = [];
  const pen = new Proxy({} as Record<string | symbol, unknown>, {
    get: (made, key) => {
      if (key in made) return made[key];
      if (key === "measureText") return (text: string) => ({ width: text.length * 20 });
      if (key === "fillText") return (text: string) => void written.push(text);
      if (String(key).startsWith("create")) return () => ({ addColorStop() {} });
      return () => {};
    },
    set: (made, key, value) => ((made[key] = value), true),
  });
  document.body.innerHTML = `<dialog id="share-box"><canvas id="share-card"></canvas><button id="share-send"></button>
    <button id="share-save"></button><button id="share-copy"></button><p id="share-note"></p></dialog>`;
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  vi.stubGlobal("Path2D", class {});
  Object.defineProperty(document, "fonts", { configurable: true, value: { load: async () => [] } });
  HTMLCanvasElement.prototype.getContext = (() => pen) as never;
  HTMLCanvasElement.prototype.toBlob = (done) => done(new Blob(["picture"], { type: "image/png" }));
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
});

const el = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
async function open(browser: object = {}) {
  vi.stubGlobal("navigator", { clipboard: { writeText: async () => {} }, ...browser });
  vi.resetModules();
  const { openShare } = await import("../src/ui/share-box.ts");
  await openShare(card, "the text", null);
}

describe("the picture", () => {
  test("says what happened, and nothing else", async () => {
    await open();
    const words = written.join(" ");
    for (const part of ["Warmer missed me by", "40 miles", "Can it find you?"]) expect(words).toContain(part);
    expect(el<HTMLCanvasElement>("share-card").width).toBe(1080);
  });
});

describe("the box", () => {
  test("opens with the picture ready to save", async () => {
    await open();
    expect(el<HTMLDialogElement>("share-box").open).toBe(true);
    expect(el<HTMLButtonElement>("share-save").disabled).toBe(false);
    expect(el("share-card").getAttribute("aria-label")).toBe("the text");
  });

  test("only offers to share where that works", async () => {
    await open();
    expect(el("share-send").hidden).toBe(true);
    const share = vi.fn(async () => {});
    await open({ canShare: () => true, share });
    expect(el("share-send").hidden).toBe(false);
    el("share-send").click();
    expect(share).toHaveBeenCalledWith({ files: [expect.any(File)], text: "the text" });
  });

  test.each([
    ["AbortError", ""],
    ["NotAllowedError", "Sharing didn't work here. Save the picture instead."],
  ])("after a %s, says %j", async (name, message) => {
    const share = async () => Promise.reject(Object.assign(new Error(), { name }));
    await open({ canShare: () => true, share });
    el("share-send").click();
    await new Promise((resolve) => setTimeout(resolve));
    expect(el("share-note").textContent).toBe(message);
  });

  test.each([
    [async () => {}, "Copied."],
    [async () => Promise.reject(new Error()), "Your browser didn't allow copying."],
  ])("copies the text, or says that it couldn't", async (writeText, message) => {
    await open({ clipboard: { writeText } });
    el("share-copy").click();
    await vi.waitFor(() => expect(el("share-note").textContent).toBe(message));
  });
});
