import "./style.css";
import servers from "./servers.json";
import { MAX_KM_PER_RTT_MS, median, pingAll, type PingResult } from "./ping";

const runButton = document.querySelector<HTMLButtonElement>("#run")!;
const copyButton = document.querySelector<HTMLButtonElement>("#copy")!;
const status = document.querySelector<HTMLParagraphElement>("#status")!;
const tbody = document.querySelector<HTMLTableSectionElement>("tbody")!;

let results: PingResult[] = [];

function toRow({ server, samples }: PingResult): string[] {
  if (samples.length === 0) return [server.city, server.id, "no reply", "", "", "0"];
  const min = Math.min(...samples);
  return [
    server.city,
    server.id,
    min.toFixed(1),
    median(samples).toFixed(1),
    Math.round(min * MAX_KM_PER_RTT_MS).toString(),
    samples.length.toString(),
  ];
}

function render() {
  results.sort((a, b) => Math.min(...a.samples) - Math.min(...b.samples) || 0);
  tbody.replaceChildren(
    ...results.map((result) => {
      const tr = document.createElement("tr");
      for (const text of toRow(result)) tr.insertCell().textContent = text;
      return tr;
    }),
  );
}

async function run() {
  runButton.disabled = copyButton.disabled = true;
  results = [];
  render();
  status.textContent = `Pinging 0 of ${servers.length}…`;
  const start = performance.now();
  await pingAll(servers, (result) => {
    results.push(result);
    render();
    status.textContent = `Pinging ${results.length} of ${servers.length}…`;
  });
  const seconds = ((performance.now() - start) / 1000).toFixed(1);
  const answered = results.filter((r) => r.samples.length > 0).length;
  status.textContent = `${answered} of ${servers.length} servers answered in ${seconds} s.`;
  runButton.disabled = copyButton.disabled = false;
}

async function copy() {
  const header = ["city", "region", "min_ms", "median_ms", "max_km", "samples"];
  const text = [header, ...results.map(toRow)].map((row) => row.join("\t")).join("\n");
  try {
    await navigator.clipboard.writeText(text);
    status.textContent = "Results copied.";
  } catch {
    status.textContent = "Couldn't copy: the browser blocked clipboard access.";
  }
}

runButton.addEventListener("click", run);
copyButton.addEventListener("click", copy);
