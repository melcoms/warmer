import { readFileSync } from "node:fs";
import { defineConfig, type Plugin } from "vite";

const licence = `/*!\n${readFileSync(new URL("./licences/unbounded.txt", import.meta.url), "utf8").trim()}\n*/\n`;

/** Puts the typeface's licence at the top of the finished stylesheet, because every copy has to carry it. */
const addFontLicence: Plugin = {
  name: "add-font-licence",
  generateBundle(_options, bundle) {
    for (const file of Object.values(bundle)) {
      if (file.type === "asset" && file.fileName.endsWith(".css")) file.source = licence + file.source;
    }
  },
};

export default defineConfig({ plugins: [addFontLicence] });
