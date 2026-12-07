import { jsPDF } from "jspdf";
import { getRoadmapColors, roadmapInk, type Roadmap } from "@/lib/dev-roadmap";

export async function exportRoadmapPdf(name: string, map: Roadmap) {
  const doc = new jsPDF({ unit: "mm", format: "a4", orientation: "landscape", compress: true });
  doc.setProperties({ title: name, subject: "Roadmap do projeto" });
  const colors = getRoadmapColors(map);
  const custom = Boolean(map.colors) || !map.logo;
  const backgroundInk = roadmapInk(colors.background);
  const accentInk = roadmapInk(colors.accent);
  if (custom) {
    doc.setFillColor(colors.background);
    doc.rect(0, 0, doc.internal.pageSize.getWidth(), doc.internal.pageSize.getHeight(), "F");
  }
  doc.setFont("helvetica", "bold");
  doc.setFontSize(16);
  doc.setTextColor(custom ? backgroundInk : "#294f34");
  doc.text(name, 12, 14, { maxWidth: 240 });
  if (map.logo) {
    const logo = doc.getImageProperties(map.logo);
    const ratio = Math.min(32 / logo.width, 10 / logo.height);
    doc.addImage(map.logo, logo.fileType, 252, 6, logo.width * ratio, logo.height * ratio);
  }

  const left = Math.min(...map.nodes.map((n) => n.x));
  const top = Math.min(...map.nodes.map((n) => n.y));
  const width = Math.max(...map.nodes.map((n) => n.x + (n.w ?? 280))) - left;
  const height = Math.max(...map.nodes.map((n) => n.y + 95)) - top;
  const scale = Math.min(270 / width, 170 / height);
  const boxes = new Map(
    map.nodes.map((n) => [
      n.id,
      {
        x: 13 + (270 - width * scale) / 2 + (n.x - left) * scale,
        y: 27 + (n.y - top) * scale,
        w: (n.w ?? 280) * scale,
        h: 88 * scale,
      },
    ]),
  );
  doc.setDrawColor(custom ? backgroundInk : "#8caa88");
  for (const edge of map.edges) {
    const a = boxes.get(edge.a)!;
    const b = boxes.get(edge.b)!;
    doc.line(a.x + a.w / 2, a.y + a.h / 2, b.x + b.w / 2, b.y + b.h / 2);
  }
  for (const n of map.nodes) {
    const b = boxes.get(n.id)!;
    const root = n.type === "root";
    const defaultFill = root
      ? custom
        ? colors.accent
        : "#31583c"
      : custom
        ? "#ffffff"
        : "#edf4e9";
    const fill = n.completed ? "#d5f2df" : (n.background ?? defaultFill);
    doc.setFillColor(fill);
    doc.roundedRect(
      b.x,
      b.y,
      b.w,
      b.h,
      Math.min(1, b.h / 4),
      Math.min(1, b.h / 4),
      custom ? "FD" : "F",
    );
    const defaultInk = root ? (custom ? accentInk : "#ffffff") : "#202923";
    doc.setTextColor(
      n.completed ? "#155638" : n.background ? roadmapInk(n.background) : defaultInk,
    );
    doc.setFontSize(Math.min(16, b.h * 1.1));
    const lines = doc.splitTextToSize(n.t || "Sem título", b.w * 0.91).slice(0, 2);
    doc.text(lines, b.x + b.w / 2, b.y + b.h * 0.45, { align: "center" });
  }

  const titles = new Map(map.nodes.map((n) => [n.id, n.t || "Sem título"]));
  for (const n of map.nodes) {
    doc.addPage("a4", "portrait");
    let y = 17;
    const ensure = (space: number) => {
      if (y + space > 280) {
        doc.addPage("a4", "portrait");
        y = 17;
      }
    };
    const text = (value: string, title = false) => {
      if (!value) return;
      doc.setFont("helvetica", title ? "bold" : "normal");
      doc.setFontSize(title ? 17 : 11);
      doc.setTextColor(title && !custom ? "#294f34" : "#202923");
      for (const line of doc.splitTextToSize(value, 178)) {
        ensure(title ? 9 : 6);
        doc.text(line, 16, y);
        y += title ? 9 : 6;
      }
      y += 2;
    };
    const drawImage = (src: string) => {
      const img = doc.getImageProperties(src);
      const ratio = Math.min(178 / img.width, 135 / img.height);
      const w = img.width * ratio,
        h = img.height * ratio;
      ensure(h + 5);
      doc.addImage(src, img.fileType, 16, y, w, h);
      y += h + 5;
    };
    const drawInline = (
      value: string,
      prints?: { at: number; src: string }[],
      prefix = "",
      title = false,
    ) => {
      let start = 0;
      for (const print of prints ?? []) {
        text(prefix + value.slice(start, print.at), title);
        drawImage(print.src);
        prefix = "";
        start = print.at;
      }
      text(prefix + value.slice(start), title);
    };
    drawInline(
      n.t || (n.titlePrints?.length ? "" : "Sem título"),
      n.type === "lock" ? undefined : n.titlePrints,
      "",
      true,
    );
    if (n.completed) text("Concluído");
    if (n.type === "lock") {
      text("Conteúdo bloqueado");
      continue;
    }
    drawInline(n.d ?? "", n.inlinePrints);
    text(n.chip ?? "");
    for (const item of n.items ?? []) text("• " + item);
    for (const check of n.checks ?? [])
      drawInline(check.t, check.inlinePrints, check.done ? "[x] " : "[ ] ");
    for (const item of n.legend ?? []) {
      ensure(8);
      doc.setFillColor(item.c);
      doc.circle(13, y - 1, 1.2, "F");
      text(item.t);
    }
    for (const src of n.imgs ?? []) drawImage(src);
    for (const edge of map.edges.filter((e) => e.a === n.id)) {
      text((edge.l ? edge.l + " · " : "Ligação · ") + titles.get(edge.b));
    }
  }
  await doc.save(name.replace(/[\\/:*?"<>|]/g, "-") + ".pdf", { returnPromise: true });
}
