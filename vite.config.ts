import { readFileSync } from "node:fs";
import { defineConfig, type Plugin } from "vite";

const license = `/*!\n${readFileSync(new URL("./licenses/unbounded.txt", import.meta.url), "utf8").trim()}\n*/\n`;

/** Puts the typeface's license at the top of the finished stylesheet, because every copy has to carry it. */
const addFontLicense: Plugin = {
  name: "add-font-license",
  generateBundle(_options, bundle) {
    for (const file of Object.values(bundle)) {
      if (file.type === "asset" && file.fileName.endsWith(".css")) file.source = license + file.source;
    }
  },
};

export default defineConfig({ plugins: [addFontLicense] });
