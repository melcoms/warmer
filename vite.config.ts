import { readFileSync } from "node:fs";
import { defineConfig, type Plugin } from "vite";

const licence = (name: string) => `/*!\n${readFileSync(new URL(`./licences/${name}.txt`, import.meta.url), "utf8").trim()}\n*/\n`;

/** Puts the licences at the top of the finished files, because every copy has to carry them. */
const addLicences = (): Plugin => ({
  name: "add-licences",
  generateBundle(_options, bundle) {
    for (const file of Object.values(bundle)) {
      if (file.type === "chunk") file.code = licence("roughly-here") + file.code;
      else if (file.fileName.endsWith(".css")) file.source = licence("unbounded") + file.source;
    }
  },
});

export default defineConfig({ plugins: [addLicences()], worker: { plugins: () => [addLicences()] } });
