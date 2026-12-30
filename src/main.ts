// Starts the page and moves between its games.
import "./ui/style.css";
import { createAnswer } from "./game/answer.ts";
import { findPlayer } from "./game/find.ts";
import { mystery } from "./game/mystery.ts";
import { result } from "./game/result.ts";
import { $ } from "./ui/dom.ts";
import { clearScene, globe } from "./ui/scene.ts";
import { setStatus, show } from "./ui/views.ts";

const answer = createAnswer((round, confirmed) => void result.open(round, confirmed));

/** Puts away whatever is on the page, ready for something else. */
function closeAll(): void {
  answer.close();
  result.close();
  mystery.close();
  setStatus("");
}

/** Goes back to the start screen and says what went wrong. */
function giveUp(message: string): void {
  closeAll();
  show("start");
  setStatus(message);
}

async function play(): Promise<void> {
  closeAll();
  const round = await findPlayer();
  if (!round) return giveUp("No servers answered. Check your connection, or an ad blocker may be in the way.");
  result.writeServers(round);
  answer.open(round);
}

const run = $<HTMLButtonElement>("run");
run.addEventListener("click", async () => {
  run.disabled = true;
  try {
    await play();
  } catch (error) {
    console.error(error);
    giveUp("Something went wrong. Try again.");
  }
  run.disabled = false;
});

$("mystery").addEventListener("click", async () => {
  closeAll();
  try {
    await mystery.open();
  } catch (error) {
    console.error(error);
    giveUp("The mystery city didn't load. Try again.");
  }
});

$("home").addEventListener("click", () => {
  closeAll();
  clearScene();
  show("start");
});

globe.onPick = (at) => {
  if (mystery.isOpen()) mystery.pick(at);
  else if (answer.isOpen()) answer.pick(at);
};
