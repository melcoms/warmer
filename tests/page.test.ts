// @vitest-environment jsdom
// Plays whole games through the page.
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { CITIES, cityKey, findCity } from "../src/data/cities.ts";
import { decodeBase64, haversineKm } from "../src/geo.ts";
import { PLACES } from "./made-up.ts";
import { answer, click, drawGlobe, el, findMe, openPage, outside, press, shared, submit, text, type, until, view } from "./page.ts";

const HELSINKI = findCity("Helsinki, Finland")!;

beforeEach(async () => {
  localStorage.clear();
  shared.mockClear();
  Object.assign(outside, { player: null, learned: [], missing: new Set(), saved: [], device: null });
  outside.save = async () => new Response(null, { status: 204 });
  await openPage();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("a game", () => {
  test("finds the player, asks for the real city and saves it", async () => {
    await findMe(HELSINKI);
    expect(text("place")).toBeTruthy();
    expect(text("margin")).toMatch(/^Give or take [\d,]+ miles, from \d+ servers\.$/);
    expect(text("facts")).toContain("Fastest reply");
    expect(document.querySelectorAll("#servers tbody tr").length).toBeGreaterThan(50);

    answer("Helsinki, Finland");
    await until("result");
    expect(text("truth")).toMatch(/Helsinki, Finland\.$/);
    await vi.waitFor(() => expect(text("verdict")).toContain("Thanks"));

    expect(outside.saved).toHaveLength(1);
    const [game] = outside.saved;
    expect(game).toMatchObject({ city: "Helsinki, Finland", fromDevice: false });
    expect(game.missKm).toBeLessThan(250);
    expect(Object.keys(game).sort()).toEqual(["city", "fromDevice", "missKm", "times"]);
    expect(Object.values(game.times).every((ms) => Math.round(ms * 10) / 10 === ms)).toBe(true);
  });

  test("keeps the game in the player's own history", async () => {
    await findMe(HELSINKI);
    answer("Helsinki, Finland");
    await vi.waitFor(() => expect(text("history-text")).toMatch(/^1 game · best .+ · typical .+$/));
    expect(document.querySelectorAll("#history-rows li")).toHaveLength(1);
    await openPage();
    expect(el("history").hidden).toBe(false);
    document.querySelector<HTMLElement>("#history-rows button")!.click();
    drawGlobe();
  });

  test("doesn't save games on a VPN", async () => {
    await findMe(HELSINKI);
    el<HTMLInputElement>("vpn").checked = true;
    answer("Tokyo, Japan");
    await until("vpn");
    expect(text("vpn-detail")).toMatch(/from Tokyo\. VPN games aren't saved\.$/);
    expect(outside.saved).toEqual([]);
    expect(el("history").hidden).toBe(true);
  });

  test("doesn't believe a city that light couldn't have answered from", async () => {
    outside.save = async () => Response.json({ error: "impossible" }, { status: 400 });
    await findMe(HELSINKI);
    answer("Sydney, Australia");
    await vi.waitFor(() => expect(text("verdict")).toMatch(/^Nice try\. .* in Sydney,/));
    expect(el("history").hidden).toBe(true);
  });

  test.each([
    ["too many games", async () => new Response("", { status: 429 }), /That's a lot of games in a row/],
    ["a broken database", async () => new Response("", { status: 500 }), /couldn't be saved/],
    ["no connection", async () => Promise.reject(new TypeError("Failed to fetch")), /couldn't be saved/],
  ])("says so when saving fails: %s", async (_name, save, message) => {
    outside.save = save;
    await findMe(HELSINKI);
    answer("Helsinki, Finland");
    await vi.waitFor(() => expect(text("verdict")).toMatch(message));
    expect(el("history").hidden).toBe(false);
  });

  test("a late answer doesn't turn up in the next game", async () => {
    let finish = (_: Response) => {};
    outside.save = () => new Promise((done) => (finish = done));
    await findMe(HELSINKI);
    answer("Helsinki, Finland");
    await until("result");
    await findMe(PLACES.tokyo);
    finish(new Response(null, { status: 204 }));
    await vi.waitFor(() => expect(text("history-text")).toMatch(/^1 game/));
    expect(text("verdict")).toBe("");
  });

  test("recognizes a city it has learned", async () => {
    await findMe(HELSINKI);
    answer("Helsinki, Finland");
    await until("result");
    const { extraDistances } = await import("../src/learn/routes.ts");
    const { SERVERS } = await import("../src/data/servers.ts");
    const { times } = outside.saved[0];
    const extra = extraDistances(HELSINKI, SERVERS.filter((s) => s.id in times), times);
    outside.learned = [...extra].map(([id, km]) => ["Helsinki, Finland", id, km, 5, 1]);
    await openPage();
    await vi.waitFor(() => expect(text("known")).toBe("Warmer has learned one city so far. It glows on the globe."));
    drawGlobe();
    await findMe(HELSINKI);
    expect(text("place")).toBe("Helsinki");
  });

  test("works without the maps", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    outside.missing = new Set(["/data/land.json", "/data/people.json", "/data/cables.json", "/api/learned"]);
    await openPage();
    await findMe(PLACES.mumbai);
    expect(text("place")).toBeTruthy();
  });

  test("says so when no server answers", async () => {
    click("run");
    await vi.waitFor(() => expect(text("status")).toMatch(/^No servers answered/));
    expect(view()).toBe("start");
    expect(el<HTMLButtonElement>("run").disabled).toBe(false);
  });

  test("can be shared", async () => {
    await findMe(HELSINKI);
    answer("Tokyo, Japan");
    await until("result");
    click("share");
    const [card, words] = shared.mock.lastCall!;
    expect(card.lead).toBe("Warmer missed me by");
    expect(words).toMatch(/^Warmer missed me by [\d,]+ miles, .*https:\/\/warmer\.test\/$/);
    expect(words).not.toMatch(/Tokyo|Helsinki/);
  });
});

describe("saying where you are", () => {
  beforeEach(() => findMe(HELSINKI));

  test("needs a city from the list", () => {
    answer("Atlantis");
    expect(view()).toBe("answer");
    expect(text("verdict")).toBe("Pick a city from the list, or click the globe.");
  });

  test("the device can fill it in, and only the city is sent", async () => {
    outside.device = { lat: 60.2055, lon: 24.6559 };
    click("locate");
    expect(el<HTMLInputElement>("city").value).toMatch(/Finland$/);
    submit("confirm");
    await vi.waitFor(() => expect(outside.saved).toHaveLength(1));
    expect(outside.saved[0].fromDevice).toBe(true);
    const { city, times, ...rest } = outside.saved[0];
    expect(findCity(city)).toBeDefined();
    expect(Object.keys(rest).sort()).toEqual(["fromDevice", "missKm"]);
    expect(Object.keys(times)).not.toContain("lat");
  });

  test("a city changed by hand didn't come from the device", async () => {
    outside.device = HELSINKI;
    click("locate");
    answer("Tallinn, Estonia");
    await vi.waitFor(() => expect(outside.saved).toHaveLength(1));
    expect(outside.saved[0].fromDevice).toBe(false);
  });

  test.each([
    ["is refused", 1, "No problem. Pick your city instead."],
    ["can't be found", 2, "Your device couldn't tell. Pick your city instead."],
    ["is in the middle of the ocean", { lat: -45, lon: -125 }, "There's no city on our list within 90 miles of there."],
  ])("explains when the location %s", (_name, device, message) => {
    outside.device = device;
    click("locate");
    expect(text("verdict")).toBe(message);
    expect(el<HTMLInputElement>("city").value).toBe("");
  });
});

describe("searching for a city", () => {
  const options = () => [...document.querySelectorAll("#cities li")].map((li) => li.textContent);
  beforeEach(() => findMe(HELSINKI));

  test("doesn't mind accents or capitals", () => {
    type("city", "sao paulo");
    expect(options()[0]).toBe("São Paulo, Brazil");
  });

  test("starts with cities near the guess", () => {
    el("city").focus();
    expect(options()).toHaveLength(8);
    for (const key of options()) expect(haversineKm(findCity(key!)!, HELSINKI)).toBeLessThan(500);
  });

  test("works with the keyboard", () => {
    type("city", "tokyo");
    press("city", "ArrowDown");
    expect(el("city").getAttribute("aria-activedescendant")).toBe("cities-0");
    press("city", "Enter");
    expect(el<HTMLInputElement>("city").value).toBe("Tokyo, Japan");
    expect(el("cities").hidden).toBe(true);
  });

  test("goes around the ends of the list, and closes with Escape", () => {
    el("city").focus();
    press("city", "ArrowUp");
    expect(el("city").getAttribute("aria-activedescendant")).toBe("cities-7");
    press("city", "ArrowDown");
    expect(el("city").getAttribute("aria-activedescendant")).toBe("cities-0");
    press("city", "Escape");
    expect(el("cities").hidden).toBe(true);
  });

  test("a city can be picked with the mouse", () => {
    type("city", "nairobi");
    document.querySelector<HTMLElement>("#cities li")!.click();
    expect(el<HTMLInputElement>("city").value).toBe("Nairobi, Kenya");
  });
});

describe("miles and kilometers", () => {
  const pick = (unit: string) => document.querySelector<HTMLElement>(`[data-unit=${unit}]`)!.click();

  test("switching rewrites what's on the page, and is remembered", async () => {
    await findMe(HELSINKI);
    expect(text("margin")).toContain("miles");
    pick("km");
    expect(text("margin")).toContain(" km,");
    expect(text("how")).toContain("200 km");
    await openPage();
    await findMe(HELSINKI);
    expect(text("margin")).toContain(" km,");
  });

  test("rounds to what's worth saying", async () => {
    const { rounded, roughly } = await import("../src/ui/units.ts");
    pick("km");
    expect([0, 3, 14, 96, 149, 1234].map(rounded)).toEqual([10, 10, 10, 100, 150, 1250]);
    expect(roughly(1234)).toBe("1,250 km");
    pick("mi");
    expect(roughly(1000)).toBe("600 miles");
  });
});

describe("the history", () => {
  const reopenWith = async (saved: unknown) => {
    localStorage.setItem("history", typeof saved === "string" ? saved : JSON.stringify(saved));
    await openPage();
  };

  test("sums up earlier games", async () => {
    await reopenWith([{ km: 2 }, { km: 500 }, { km: 900 }]);
    expect(text("history-text")).toBe("3 games · best spot on · typical 300 miles");
  });

  test("still reads games from before more was kept", async () => {
    await reopenWith([120, { km: 80 }]);
    expect(text("history-text")).toMatch(/^2 games/);
    expect(document.querySelectorAll("#history-rows button:disabled")).toHaveLength(2);
  });

  test("survives anything else in its place", async () => {
    for (const saved of ["{", '"text"', '[null, {"km": -5}, {"km": "far"}]']) {
      await reopenWith(saved);
      expect(el("history").hidden, saved).toBe(true);
    }
  });

  test("keeps the last fifty", async () => {
    await reopenWith(Array(80).fill({ km: 100 }));
    expect(text("history-text")).toMatch(/^50 games/);
  });

  test("asks before clearing", async () => {
    await reopenWith([{ km: 100 }]);
    click("history-clear");
    expect(text("history-clear")).toBe("Clear all games?");
    expect(el("history").hidden).toBe(false);
    click("history-clear");
    expect(el("history").hidden).toBe(true);
    expect(localStorage.getItem("history")).toBe("[]");
  });
});

describe("the mystery city", () => {
  /** The city that hides on a day. Never written out, so that a failing test doesn't give it away. */
  async function hiddenOn(day: number) {
    const puzzles: string[] = await (await fetch("/data/mystery.json")).json();
    const [key] = JSON.parse(new TextDecoder().decode(decodeBase64(puzzles[(day - 1) % puzzles.length])));
    return findCity(key)!;
  }
  const clues = () => document.querySelectorAll("#mystery-clues li").length;
  const guesses = () => document.querySelectorAll("#mystery-box [data-guesses] li").length;
  const guess = (city: string) => {
    type("mystery-city", city);
    submit("mystery-form");
  };
  const open = async (day = 5) => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 11, 29 + day, 12) });
    click("mystery");
    await until("mystery");
  };
  const farFrom = async (day: number, count: number) => {
    const hidden = await hiddenOn(day);
    return CITIES.filter((c) => haversineKm(c, hidden) > 1000).slice(0, count).map(cityKey);
  };

  test("starts with three clues, and gives one more for each wrong guess", async () => {
    await open();
    expect(text("mystery-title")).toBe("Mystery city #5");
    expect(clues()).toBe(3);
    const [wrong] = await farFrom(5, 1);
    guess(wrong);
    expect([clues(), guesses(), text("mystery-left")]).toEqual([4, 1, "5 guesses left"]);
    drawGlobe();
  });

  test("ends when it's found", async () => {
    await open();
    guess(cityKey(await hiddenOn(5)));
    expect(view()).toBe("solved");
    expect(text("mystery-how")).toBe("You found it in one guess.");
    drawGlobe();
    click("mystery-share");
    const [card, words] = shared.mock.lastCall!;
    expect(card.big).toBe("1 guess");
    expect(words.includes((await hiddenOn(5)).name)).toBe(false);
    expect(words).toContain("🔥");
  });

  test("ends after six wrong guesses", async () => {
    await open();
    for (const city of await farFrom(5, 6)) guess(city);
    expect(view()).toBe("solved");
    expect(text("mystery-how")).toMatch(/^Your closest guess was [\d,]+ miles away\.$/);
    click("mystery-share");
    expect(shared.mock.lastCall![0].big).toBe("Got away");
  });

  test("says whether a guess was warmer than the last", async () => {
    await open();
    const hidden = await hiddenOn(5);
    const byDistance = CITIES.filter((c) => haversineKm(c, hidden) > 1500).sort((a, b) => haversineKm(b, hidden) - haversineKm(a, hidden));
    guess(cityKey(byDistance[0]));
    guess(cityKey(byDistance[byDistance.length - 1]));
    guess(cityKey(byDistance[1]));
    const words = [...document.querySelectorAll("#mystery-box [data-guesses] span")].map((s) => s.textContent!.split(", ")[1]);
    expect(words).toEqual([undefined, "warmer", "colder"]);
  });

  test("doesn't count a city twice, or one that isn't on the list", async () => {
    await open();
    const [wrong] = await farFrom(5, 1);
    guess(wrong);
    guess(wrong);
    expect(text("mystery-note")).toMatch(/^You've already tried /);
    guess("Atlantis");
    expect(text("mystery-note")).toMatch(/^Pick a city/);
    expect(guesses()).toBe(1);
  });

  test("remembers today's guesses after a reload, but not tomorrow", async () => {
    await open();
    const [wrong] = await farFrom(5, 1);
    guess(wrong);
    await openPage();
    await open();
    expect(guesses()).toBe(1);
    await openPage();
    await open(6);
    expect([guesses(), text("mystery-title")]).toEqual([0, "Mystery city #6"]);
  });

  test("says so when it doesn't load", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    outside.missing = new Set(["/data/mystery.json"]);
    click("mystery");
    await vi.waitFor(() => expect(text("status")).toBe("The mystery city didn't load. Try again."));
    expect(view()).toBe("start");
  });

  test("goes back to the start", async () => {
    await open();
    click("home");
    expect(view()).toBe("start");
  });
});
