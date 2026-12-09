import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import type { Plugin } from "vite";
import { roadmapSchema } from "../src/lib/dev-roadmap";

export function devRoadmapDrafts(): Plugin {
  return {
    name: "local-dev-roadmap-drafts",
    apply: "serve",
    configureServer(server) {
      const { VITE_SUPABASE_URL: url, VITE_SUPABASE_PUBLISHABLE_KEY: key } = server.config.env;
      server.middlewares.use("/api/local-roadmaps", async (req, res) => {
        res.setHeader("Cache-Control", "private, no-store");
        const reply = (status: number, body?: unknown) => {
          res.statusCode = status;
          if (body !== undefined) res.setHeader("Content-Type", "application/json");
          res.end(body === undefined ? undefined : JSON.stringify(body));
        };
        const id = req.url?.match(/^\/([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/i)?.[1];
        const host = req.headers.host ?? "";
        if (
          !id ||
          !/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host) ||
          !["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress ?? "")
        )
          return reply(404);
        if (req.method !== "GET" && req.method !== "PUT") return reply(405);
        if (req.method === "PUT" && req.headers.origin !== "http://" + host) return reply(403);
        try {
          if (!url || !key) return reply(503);
          const path = join(
            homedir(),
            "Library",
            "Application Support",
            "TaskFlow",
            "Dev",
            new URL(url).hostname,
            id + ".json",
          );
          if (!existsSync(path)) return reply(req.method === "GET" ? 204 : 404);
          if (!req.headers.authorization) return reply(401);
          // Only the normal user session may read this private local copy.
          const access = await fetch(
            new URL("/rest/v1/dev_roadmap_projects?select=id&id=eq." + id, url),
            {
              headers: { Authorization: req.headers.authorization, apikey: key },
              signal: AbortSignal.timeout(12000),
            },
          );
          if (!access.ok) return reply(access.status);
          const allowed = await access.json();
          if (!Array.isArray(allowed) || allowed[0]?.id !== id) return reply(403);
          let next;
          if (req.method === "PUT") {
            const chunks: Buffer[] = [];
            let length = 0;
            for await (const chunk of req) {
              length += chunk.length;
              if (length > 16 * 1024 * 1024) return reply(413);
              chunks.push(chunk);
            }
            const parsed = roadmapSchema.safeParse(
              JSON.parse(Buffer.concat(chunks).toString("utf8")),
            );
            if (!parsed.success) return reply(400);
            next = parsed.data;
          }
          const raw = readFileSync(path, "utf8");
          const tag = (s: string) => '"' + createHash("sha256").update(s).digest("hex") + '"';
          if (next) {
            if (req.headers["if-match"] !== tag(raw)) return reply(409);
            const json = JSON.stringify(next);
            const temp = path + "." + randomUUID() + ".tmp";
            writeFileSync(temp, json, { mode: 0o600, flag: "wx" });
            renameSync(temp, path);
            res.setHeader("ETag", tag(json));
            return reply(204);
          }
          res.setHeader("ETag", tag(raw));
          res.setHeader("Content-Type", "application/json");
          res.end(raw);
        } catch {
          return reply(503);
        }
      });
    },
  };
}
