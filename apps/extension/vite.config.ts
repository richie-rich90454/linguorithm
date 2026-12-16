import { defineConfig } from "vite";
import { copyFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL(".", import.meta.url));

// The content script is injected as a classic script, so it must be a single
// self-contained IIFE. background.js and the icons are copied from public/.
export default defineConfig({
    root,
    base: "./",
    publicDir: "public",
    plugins: [
        {
            name: "copy-extension-manifest",
            apply: "build",
            closeBundle() {
                copyFileSync(
                    fileURLToPath(new URL("manifest.json", import.meta.url)),
                    fileURLToPath(new URL("dist/manifest.json", import.meta.url)),
                );
            },
        },
    ],
    build: {
        outDir: "dist",
        emptyOutDir: true,
        target: "chrome110",
        sourcemap: false,
        minify: false,
        lib: {
            entry: fileURLToPath(new URL("src/content.ts", import.meta.url)),
            name: "Linguorithm",
            formats: ["iife"],
            fileName: () => "content.js",
        },
    },
});
