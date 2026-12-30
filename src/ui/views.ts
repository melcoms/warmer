// The page shows one view at a time. Parts of the page list the views they belong to in data-on.
import { $ } from "./dom.ts";

export type View = "start" | "measuring" | "answer" | "result" | "vpn" | "mystery" | "solved";

/** What the main button says. */
const RUN_LABEL: Partial<Record<View, string>> = {
  answer: "Skip and play again",
  result: "Play again",
  vpn: "Play again",
};

export function show(view: View): void {
  document.body.dataset.view = view;
  for (const part of document.querySelectorAll<HTMLElement>("[data-on]")) {
    part.hidden = !part.dataset.on!.split(" ").includes(view);
  }
  $("run").textContent = RUN_LABEL[view] ?? "Find me";
  $("panel").scrollTop = 0;
}

/** The line under the title: progress, or what went wrong. */
export function setStatus(text: string): void {
  $("status").textContent = text;
}
