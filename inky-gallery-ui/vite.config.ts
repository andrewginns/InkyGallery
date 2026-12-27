import path from "path";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const outDir = path.resolve(__dirname, "../src/static/app");

export default defineConfig({
  plugins: [
    react(),
    {
      name: "gallery-offline-shell",
      apply: "build",
      writeBundle(_options, bundle) {
        const source = readFileSync(path.join(__dirname, "sw.js"), "utf8");
        const files = [
          "index.html", "manifest.webmanifest",
          ...readdirSync(path.join(__dirname, "public/icons")).sort().map((name) => "icons/" + name),
          ...Object.keys(bundle).filter((file) => file.startsWith("assets/")).sort(),
        ];
        const hash = createHash("sha256").update(source);
        for (const file of files) hash.update(file).update(readFileSync(path.join(outDir, file)));
        const cache = "inkygallery-shell-" + hash.digest("hex").slice(0, 16);
        const shell = files.map((file) => file === "index.html" ? "/" : "/" + file);
        writeFileSync(path.join(outDir, "sw.js"),
          `const CACHE = ${JSON.stringify(cache)};\nconst SHELL = ${JSON.stringify(shell)};\n${source}`);
      },
    },
  ],
  build: {
    outDir,
    // Some Pi installations serve a local trust certificate beside the app.
    emptyOutDir: !existsSync(path.join(outDir, "certs")),
  },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
  server: {
    proxy: {
      "/api": "http://localhost:8080",
      "/health": "http://localhost:8080",
    },
  },
});
