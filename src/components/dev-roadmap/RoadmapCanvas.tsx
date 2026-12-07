import { useEffect, useRef, useState } from "react";
import { ArrowLeft, Maximize, Minimize, Palette } from "lucide-react";
import { Link, useBlocker } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";
import { RoadmapColorFields } from "./RoadmapColorFields";
import {
  getRoadmapColors,
  roadmapColorsSchema,
  roadmapSchema,
  type Roadmap,
} from "@/lib/dev-roadmap";
import html from "./canvas.html?raw";
import css from "./canvas.css?raw";
import js from "./canvas.js?raw";

function makeFrame(roadmap: Roadmap) {
  const channel = crypto.randomUUID();
  const nonce = crypto.randomUUID();
  const config = JSON.stringify({
    roadmap,
    channel,
    parentOrigin: window.location.origin,
    defaultColors: getRoadmapColors({ logo: roadmap.logo }),
  }).replace(/</g, "\\u003c");
  const policy = `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; img-src data: blob:; base-uri 'none'; form-action 'none'`;
  return {
    channel,
    src: `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy}"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body>${html}<script type="application/json" id="config">${config}</script><script nonce="${nonce}">${js}</script></body></html>`,
  };
}

export function RoadmapCanvas({
  name,
  initial,
  onSave,
}: {
  name: string;
  initial: Roadmap;
  onSave: (roadmap: Roadmap) => Promise<void>;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const surface = useRef<HTMLElement>(null);
  const fullscreenButton = useRef<HTMLButtonElement>(null);
  const colorMenu = useRef<HTMLDetailsElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [colors, setColors] = useState(() => getRoadmapColors(initial));
  const [draft, setDraft] = useState(colors);
  const [frameDocument] = useState(() => makeFrame(initial));
  const [dirty, setDirty] = useState(false);
  const leaveFullscreen = () => {
    if (document.fullscreenElement === surface.current) {
      void document.exitFullscreen().catch(() => setExpanded(false));
    } else {
      setExpanded(false);
    }
    fullscreenButton.current?.focus();
  };
  const toggleFullscreen = () => {
    if (expanded) return leaveFullscreen();
    setExpanded(true);
    // Alguns navegadores móveis permitem expandir somente dentro da janela.
    if (document.fullscreenEnabled) void surface.current?.requestFullscreen?.().catch(() => {});
  };
  useEffect(() => {
    const sync = () => setExpanded(document.fullscreenElement === surface.current);
    document.addEventListener("fullscreenchange", sync);
    return () => document.removeEventListener("fullscreenchange", sync);
  }, []);
  useEffect(() => {
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (colorMenu.current?.open) {
        colorMenu.current.open = false;
        colorMenu.current.querySelector("summary")?.focus();
      } else if (expanded) leaveFullscreen();
    };
    const closeColors = (event: PointerEvent) => {
      if (colorMenu.current?.open && !colorMenu.current.contains(event.target as Node))
        colorMenu.current.open = false;
    };
    document.addEventListener("keydown", closeOnEscape);
    document.addEventListener("pointerdown", closeColors);
    return () => {
      document.removeEventListener("keydown", closeOnEscape);
      document.removeEventListener("pointerdown", closeColors);
    };
  }, [expanded]);
  useBlocker({
    shouldBlockFn: () =>
      dirty && !window.confirm("Sair e descartar as alterações ainda não salvas?"),
    enableBeforeUnload: dirty,
  });
  useEffect(() => {
    let disposed = false;
    const receive = async (event: MessageEvent) => {
      const child = frame.current?.contentWindow;
      const data = event.data;
      if (
        !child ||
        event.source !== child ||
        event.origin !== "null" ||
        data?.channel !== frameDocument.channel
      )
        return;
      if (data.type === "colors") {
        const result = roadmapColorsSchema.safeParse(data.colors);
        if (result.success) setColors(result.data);
        return;
      }
      if (data.type === "canvas-focus" || data.type === "escape") {
        if (colorMenu.current?.open) colorMenu.current.open = false;
        else if (data.type === "escape") {
          // Escape nativo já é tratado pelo navegador; aqui sai do modo janela.
          if (!window.document.fullscreenElement) setExpanded(false);
        }
        return;
      }
      if (data.type === "dirty") {
        setDirty(true);
        return;
      }
      if (data.type === "clean") {
        setDirty(false);
        return;
      }
      if (data.type !== "save" && data.type !== "pdf") return;
      let message = "";
      try {
        const parsed = roadmapSchema.safeParse(data.roadmap);
        if (!parsed.success) throw new Error("Revise os cartões e as imagens antes de salvar.");
        if (data.type === "pdf") {
          const { exportRoadmapPdf } = await import("./export-roadmap-pdf");
          await exportRoadmapPdf(name, parsed.data);
        } else {
          await onSave(parsed.data);
        }
      } catch (error) {
        message = error instanceof Error ? error.message : "Falha ao salvar. Tente novamente.";
      }
      if (!disposed)
        child.postMessage(
          {
            channel: frameDocument.channel,
            type: data.type === "pdf" ? "pdf-result" : "result",
            changes: data.changes,
            ok: !message,
            message,
          },
          "*",
        );
    };
    window.addEventListener("message", receive);
    return () => {
      disposed = true;
      window.removeEventListener("message", receive);
    };
  }, [frameDocument, name, onSave]);
  return (
    <section
      ref={surface}
      aria-label={`Roadmap de ${name}`}
      className={`flex w-full flex-col overflow-hidden bg-background ${expanded ? "fixed inset-0 z-[90] h-dvh" : "h-[calc(100dvh-3.5rem-env(safe-area-inset-top))] md:h-[calc(100dvh-3.375rem)]"}`}
    >
      <header className="relative z-10 flex shrink-0 items-center gap-2 border-b bg-background px-2 py-1.5 sm:px-4">
        <Link
          to="/dev"
          search={{ projeto: undefined }}
          aria-label="Projetos"
          title="Voltar para projetos"
          className="inline-flex shrink-0 items-center gap-1 rounded-md p-1.5 text-sm text-muted-foreground hover:bg-muted"
        >
          <ArrowLeft size={16} />
          <span className="hidden lg:inline">Projetos</span>
        </Link>
        <h1 className="min-w-0 flex-1 truncate font-semibold" title={name}>
          {name}
        </h1>
        <details ref={colorMenu} className="relative shrink-0">
          <summary
            onClick={() => {
              if (!colorMenu.current?.open) setDraft(colors);
            }}
            className="flex h-9 cursor-pointer list-none items-center gap-1.5 rounded-md border px-3 text-sm font-medium hover:bg-muted [&::-webkit-details-marker]:hidden"
          >
            <Palette size={16} />
            Cores
          </summary>
          <form
            aria-label="Cores do projeto"
            className="absolute -right-11 top-full z-10 mt-1 w-[min(24rem,calc(100vw-2rem))] space-y-4 rounded-lg border bg-background p-4 shadow-lg sm:right-0"
            onSubmit={(event) => {
              event.preventDefault();
              const result = roadmapColorsSchema.safeParse(draft);
              if (!result.success) return;
              frame.current?.contentWindow?.postMessage(
                { channel: frameDocument.channel, type: "set-colors", colors: result.data },
                "*",
              );
              if (colorMenu.current) {
                colorMenu.current.open = false;
                colorMenu.current.querySelector("summary")?.focus();
              }
            }}
          >
            <RoadmapColorFields colors={draft} onChange={setDraft} />
            <Button type="submit" size="sm">
              Aplicar ao mapa
            </Button>
          </form>
        </details>
        <Button
          ref={fullscreenButton}
          type="button"
          size="sm"
          variant="outline"
          className="shrink-0"
          aria-label={expanded ? "Sair da tela cheia" : "Tela cheia"}
          title={expanded ? "Sair da tela cheia" : "Tela cheia"}
          aria-pressed={expanded}
          onClick={toggleFullscreen}
        >
          {expanded ? <Minimize size={16} /> : <Maximize size={16} />}
          <span className="hidden sm:inline">{expanded ? "Sair da tela cheia" : "Tela cheia"}</span>
        </Button>
      </header>
      <iframe
        ref={frame}
        data-unsaved-roadmap={dirty || undefined}
        title={`Roadmap de ${name}`}
        sandbox="allow-scripts"
        srcDoc={frameDocument.src}
        className="block min-h-0 w-full flex-1 border-0 bg-background"
      />
    </section>
  );
}
