import { z } from "zod";

const id = z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/);
const text = z.string().max(60000);
const image = z
  .string()
  .max(8000000)
  .regex(/^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/);
const inlinePrints = z
  .array(z.object({ at: z.number().int().nonnegative(), src: image }))
  .optional();
function validPrintPositions(value: string, prints: z.infer<typeof inlinePrints>) {
  return (
    !prints || prints.every((p, i) => p.at <= value.length && (!i || p.at >= prints[i - 1].at))
  );
}
const hexColor = z.string().regex(/^#[0-9a-f]{6}$/i);
export const roadmapColorsSchema = z.object({ background: hexColor, accent: hexColor });
export type RoadmapColors = z.infer<typeof roadmapColorsSchema>;
export const neutralRoadmapColors: RoadmapColors = { background: "#f4f5f7", accent: "#475569" };
const importedRoadmapColors: RoadmapColors = { background: "#eef5ea", accent: "#5c8a55" };

export function getRoadmapColors(map: Pick<Roadmap, "colors" | "logo">): RoadmapColors {
  return map.colors ?? (map.logo ? importedRoadmapColors : neutralRoadmapColors);
}

export function roadmapInk(hex: string) {
  const [r, g, b] = hex
    .slice(1)
    .match(/../g)!
    .map((part) => {
      const channel = parseInt(part, 16) / 255;
      return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
    });
  return r * 0.2126 + g * 0.7152 + b * 0.0722 > 0.179 ? "#000000" : "#ffffff";
}

const assignees = z
  .array(z.string().uuid())
  .max(100)
  .refine((ids) => new Set(ids).size === ids.length);
const check = z
  .object({
    id: id.optional(),
    t: text,
    done: z.boolean(),
    inlinePrints,
    assignees: assignees.optional(),
  })
  .refine((item) => validPrintPositions(item.t, item.inlinePrints))
  .refine((item) => !item.assignees?.length || !!item.id);
const kind = z.enum(["root", "card", "tela", "nota", "lock"]);
const coordinate = z.number().finite().min(-10000000).max(10000000);
const node = z
  .object({
    id,
    type: kind,
    t: text,
    d: text.optional(),
    inlinePrints,
    titlePrints: inlinePrints,
    chip: text.optional(),
    x: coordinate,
    y: coordinate,
    w: z.number().positive().max(5000).optional(),
    was: kind.optional(),
    items: z.array(text).optional(),
    background: hexColor.optional(),
    completed: z.boolean().optional(),
    assignees: assignees.optional(),
    checks: z
      .array(check)
      .refine((items) => {
        const ids = items.flatMap((item) => (item.id ? [item.id] : []));
        return new Set(ids).size === ids.length;
      })
      .optional(),
    legend: z.array(z.object({ c: z.string().regex(/^#[0-9a-f]{6}$/i), t: text })).optional(),
    imgs: z.array(image).optional(),
  })
  .refine(
    (n) =>
      validPrintPositions(n.d ?? "", n.inlinePrints) && validPrintPositions(n.t, n.titlePrints),
  );
export const roadmapSchema = z
  .object({
    v: z.literal(1),
    teamVersion: z.literal(1).optional(),
    dir: z.enum(["v", "h"]),
    logo: image.optional(),
    colors: roadmapColorsSchema.optional(),
    defaultCardBackground: hexColor.optional(),
    nodes: z.array(node).min(1).max(2000),
    edges: z
      .array(z.object({ a: id, b: id, k: z.enum(["seq", "br", "rel"]), l: text.optional() }))
      .max(6000),
  })
  .refine((map) => {
    const ids = new Set(map.nodes.map((n) => n.id));
    return (
      ids.has("root") &&
      ids.size === map.nodes.length &&
      map.edges.every((e) => ids.has(e.a) && ids.has(e.b))
    );
  }, "Cartões e ligações inconsistentes.");

export type Roadmap = z.infer<typeof roadmapSchema>;
export function emptyRoadmap(name: string, colors = neutralRoadmapColors): Roadmap {
  return {
    v: 1,
    dir: "v",
    colors: { ...colors },
    nodes: [{ id: "root", type: "root", t: name, d: "", x: 0, y: 0, items: [] }],
    edges: [],
  };
}

export type RoadmapFile = {
  node_id: string;
  object_key: string;
  file_name: string;
  size_bytes: number;
  attached: boolean;
};
