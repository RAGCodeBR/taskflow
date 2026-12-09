// @lovable.dev/vite-tanstack-config already includes the following — do NOT add them manually
// or the app will break with duplicate plugins:
//   - tanstackStart, viteReact, tailwindcss, tsConfigPaths, nitro (build-only using cloudflare as a default target),
//     componentTagger (dev-only), VITE_* env injection, @ path alias, React/TanStack dedupe,
//     error logger plugins, and sandbox detection (port/host/strictPort).
// You can pass additional config via defineConfig({ vite: { ... }, etc... }) if needed.
import { defineConfig } from "@lovable.dev/vite-tanstack-config";
import type { NitroConfig } from "nitro/types";
import { VitePWA } from "vite-plugin-pwa";
import { readFileSync } from "node:fs";
import { deflateSync, inflateSync } from "node:zlib";
import { devRoadmapDrafts } from "./scripts/dev-roadmap-drafts";
import { appUpdatesPlugin } from "./scripts/app-updates-plugin";

function crc32(data: Buffer) {
  let crc = 0xffffffff;
  for (const byte of data) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer) {
  const typeBytes = Buffer.from(type, "ascii");
  const chunk = Buffer.alloc(12 + data.length);
  chunk.writeUInt32BE(data.length, 0);
  typeBytes.copy(chunk, 4);
  data.copy(chunk, 8);
  chunk.writeUInt32BE(crc32(Buffer.concat([typeBytes, data])), 8 + data.length);
  return chunk;
}

function extractTimbradoPng(pdfPath: string) {
  const pdf = readFileSync(pdfPath);
  const objectStart = pdf.indexOf(Buffer.from("4 0 obj"));
  const streamMarker = pdf.indexOf(Buffer.from("stream"), objectStart);
  const dictionary = pdf.subarray(objectStart, streamMarker).toString("ascii");
  const length = Number(dictionary.match(/\/Length\s+(\d+)/)?.[1]);
  if (!Number.isFinite(length)) throw new Error("Não foi possível ler a imagem do papel timbrado.");
  let streamStart = streamMarker + "stream".length;
  if (pdf[streamStart] === 13) streamStart += 1;
  if (pdf[streamStart] === 10) streamStart += 1;
  const rgb = inflateSync(pdf.subarray(streamStart, streamStart + length));
  const width = 1414;
  const height = 2000;
  if (rgb.length !== width * height * 3)
    throw new Error("A imagem do papel timbrado tem um formato inesperado.");
  const scanlines = Buffer.alloc((width * 3 + 1) * height);
  for (let row = 0; row < height; row += 1) {
    rgb.copy(scanlines, row * (width * 3 + 1) + 1, row * width * 3, (row + 1) * width * 3);
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk("IHDR", header),
    pngChunk("IDAT", deflateSync(scanlines)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

const timbradoImagePlugin = {
  name: "timbrado-pdf-to-png",
  enforce: "pre" as const,
  load(id: string) {
    if (!id.endsWith("?timbrado-png")) return null;
    const png = extractTimbradoPng(id.slice(0, -"?timbrado-png".length));
    return `export default ${JSON.stringify(`data:image/png;base64,${png.toString("base64")}`)};`;
  },
};

const nitroConfig = {
  preset: "vercel",
  routeRules: {
    "/app-release.json": { headers: { "cache-control": "no-store" } },
  },
} satisfies NitroConfig;

export default defineConfig({
  plugins: [
    timbradoImagePlugin,
    devRoadmapDrafts(),
    appUpdatesPlugin(),
    VitePWA({
      outDir: ".vercel/output/static",
      // Não substitua o service worker no meio de uma sessão. Com atualização
      // automática, uma página ainda usando chunks antigos podia perder esses
      // arquivos do cache e falhar ao abrir Dashboard/Clientes sem internet.
      registerType: "prompt",
      injectRegister: "auto",
      includeAssets: ["taskflow-mark.png", "push-sw.js"],
      manifest: {
        name: "TaskFlow",
        short_name: "TaskFlow",
        description: "Gestão de tarefas e conversas.",
        theme_color: "#142e63",
        background_color: "#f8fafc",
        display: "standalone",
        icons: [
          {
            src: "/taskflow-mark.png",
            sizes: "512x512",
            type: "image/png",
            purpose: "any maskable",
          },
        ],
      },
      workbox: {
        // Push no celular: o arquivo só trata push/notificationclick.
        importScripts: ["/push-sw.js"],
        // After the user accepts an update, the activated worker must control
        // the open tab before the app reloads into the new cached shell.
        clientsClaim: true,
        // Version checks must reach the published server, not the installed cache.
        globIgnores: ["**/app-release.json"],
        // O HTML raiz é a casca do SPA: ao abrir /clientes, /dashboard etc.
        // sem rede, ele permite que o roteador renderize a rota atual usando
        // os módulos e dados já persistidos no aparelho.
        navigateFallback: "/",
        navigateFallbackDenylist: [/^\/api\//],
        additionalManifestEntries: [{ url: "/", revision: String(Date.now()) }],
        runtimeCaching: [
          {
            urlPattern: ({ request }) => request.mode === "navigate",
            handler: "NetworkFirst",
            options: {
              cacheName: "taskflow-pages",
              networkTimeoutSeconds: 3,
            },
          },
        ],
      },
    }),
  ],
  // Generate Vercel Build Output instead of the previous Cloudflare target.
  vite: { server: { host: "127.0.0.1", port: 5173, strictPort: true } },
  nitro: nitroConfig,
  tanstackStart: {
    // Redirect TanStack Start's bundled server entry to src/server.ts (our SSR error wrapper).
    // nitro/vite builds from this
    server: { entry: "server" },
  },
});
