// The box for sending a result: the picture, and ways to share it.
import type { LandMask } from "../land.ts";
import { $ } from "./dom.ts";
import { drawCard, type Card } from "./share-card.ts";

export const LINK = "https://warmer.melcomsmit.com/";

/** Shows the card with ways to send it. The picture is made ready first, so the share sheet opens at once. */
export async function openShare(card: Card, text: string, land: LandMask | null): Promise<void> {
  const box = $<HTMLDialogElement>("share-box");
  const canvas = $<HTMLCanvasElement>("share-card");
  const send = $<HTMLButtonElement>("share-send");
  const save = $<HTMLButtonElement>("share-save");
  const copy = $<HTMLButtonElement>("share-copy");
  const note = $("share-note");
  note.textContent = "";
  send.hidden = true;
  save.disabled = true;
  canvas.setAttribute("aria-label", text);
  await drawCard(canvas, card, land);
  box.showModal();
  const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, "image/png"));
  const file = blob && new File([blob], "warmer.png", { type: "image/png" });
  save.disabled = !file;
  send.hidden = !(file && navigator.canShare?.({ files: [file] }));
  send.onclick = () => {
    navigator.share({ files: [file!], text }).catch((error: Error) => {
      if (error.name !== "AbortError") note.textContent = "Sharing didn't work here. Save the picture instead.";
    });
  };
  save.onclick = () => {
    const link = document.createElement("a");
    link.href = URL.createObjectURL(file!);
    link.download = "warmer.png";
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
  };
  copy.onclick = () => {
    navigator.clipboard.writeText(text).then(
      () => (note.textContent = "Copied."),
      () => (note.textContent = "Your browser didn't allow copying."),
    );
  };
}
