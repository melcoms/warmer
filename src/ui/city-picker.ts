import { CITIES, cityKey } from "../data/cities.ts";
import { haversineKm } from "../geo.ts";
import type { LatLon } from "../types.ts";
import { PHONE } from "./dom.ts";
import { centerGlobe } from "./scene.ts";

const SHOWN = 8;

/** Lower case without accents, so "sao" finds "São Paulo". */
const plain = (text: string) =>
  text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .trim();

const searchable = CITIES.map((city) => ({ city, key: cityKey(city), text: plain(cityKey(city)) }));

export interface CityPickerOptions {
  /** Suggestions start with the cities nearest to this, or the biggest ones if it's null. */
  near?: () => LatLon | null;
  /** The player typed something or picked a city. */
  onEdit(): void;
}

/** Adds city suggestions to the text box in a `.picker`. On phones, the search takes over the screen while it's in use. */
export function createCityPicker(picker: Element, { near = () => null, onEdit }: CityPickerOptions): HTMLInputElement {
  const input = picker.querySelector("input")!;
  const list = picker.querySelector("ul")!;
  let active = -1;

  const close = () => {
    list.hidden = true;
    active = -1;
    input.setAttribute("aria-expanded", "false");
    input.removeAttribute("aria-activedescendant");
  };

  const suggestions = (): string[] => {
    const query = plain(input.value);
    const from = near();
    const matches = searchable.filter((c) => c.text.includes(query));
    const rank = (c: (typeof searchable)[number]) => (c.text.startsWith(query) ? 0 : 1);
    return matches
      .map((c) => ({ key: c.key, rank: rank(c), km: from ? haversineKm(from, c.city) : 0 }))
      .sort((a, b) => a.rank - b.rank || a.km - b.km)
      .slice(0, SHOWN)
      .map((c) => c.key);
  };

  const choose = (key: string) => {
    input.value = key;
    onEdit();
    close();
    leaveSearch(input);
  };

  const open = () => {
    const keys = suggestions();
    active = -1;
    input.removeAttribute("aria-activedescendant");
    list.replaceChildren(
      ...keys.map((key, i) => {
        const li = document.createElement("li");
        li.id = `${list.id}-${i}`;
        li.role = "option";
        li.textContent = key;
        // Keep focus in the box, so the list doesn't close before the tap lands.
        li.addEventListener("pointerdown", (e) => e.preventDefault());
        li.addEventListener("click", () => choose(key));
        return li;
      }),
    );
    list.hidden = keys.length === 0;
    input.setAttribute("aria-expanded", String(keys.length > 0));
  };

  const highlight = (index: number) => {
    const items = [...list.children] as HTMLLIElement[];
    if (items.length === 0) return;
    active = (index + items.length) % items.length;
    items.forEach((li, i) => (li.ariaSelected = String(i === active)));
    items[active].scrollIntoView({ block: "nearest" });
    input.setAttribute("aria-activedescendant", items[active].id);
  };

  input.addEventListener("focus", () => {
    document.body.classList.toggle("searching", PHONE.matches);
    open();
  });
  input.addEventListener("click", open);
  input.addEventListener("input", () => {
    onEdit();
    open();
  });
  input.addEventListener("blur", () => {
    document.body.classList.remove("searching");
    centerGlobe();
    close();
  });
  picker.querySelector(".cancel")!.addEventListener("click", () => input.blur());
  input.addEventListener("keydown", (e) => {
    if (e.key === "Escape") close();
    else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (list.hidden) open();
      highlight(e.key === "ArrowDown" ? active + 1 : active < 0 ? -1 : active - 1);
    } else if (e.key === "Enter" && !list.hidden && active >= 0) {
      e.preventDefault();
      choose(list.children[active].textContent ?? "");
    }
  });
  return input;
}

/** Closes the full-screen search on phones. Elsewhere the text box keeps the focus. */
export function leaveSearch(input: HTMLInputElement): void {
  if (PHONE.matches) input.blur();
}
