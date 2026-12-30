import { defineConfig } from "vite";

export default defineConfig({
  // Keeps the licence comments (those starting with /*!) in the finished files, as the licences require.
  build: { rolldownOptions: { output: { comments: { legal: true, annotation: false, jsdoc: false } } } },
});
