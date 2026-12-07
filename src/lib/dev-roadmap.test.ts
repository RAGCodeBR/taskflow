import { describe, expect, it } from "vitest";
import {
  emptyRoadmap,
  getRoadmapColors,
  neutralRoadmapColors,
  roadmapInk,
  roadmapSchema,
} from "./dev-roadmap";

describe("roadmaps por projeto", () => {
  it("mantém cartões, posições, ligações, checklist e imagens ao salvar e reabrir", () => {
    const project = emptyRoadmap("Projeto de teste");
    project.nodes.push({
      id: "tela-1",
      type: "tela",
      t: "Tela inicial",
      x: -250,
      y: 120,
      checks: [{ t: "Revisar", done: true }],
      imgs: ["data:image/png;base64,YQ=="],
    });
    project.edges.push({ a: "root", b: "tela-1", k: "seq", l: "Primeira etapa" });
    expect(roadmapSchema.parse(JSON.parse(JSON.stringify(project)))).toEqual(project);
    expect(emptyRoadmap("Outro").nodes).toHaveLength(1);
  });
  it("mantém as cores por projeto e lê mapas criados antes dessa opção", () => {
    const custom = { background: "#200f36", accent: "#c29bf4" };
    const project = emptyRoadmap("Exemplo", custom);
    expect(getRoadmapColors(roadmapSchema.parse(project))).toEqual(custom);
    expect(getRoadmapColors(emptyRoadmap("Outro"))).toEqual(neutralRoadmapColors);
    expect(getRoadmapColors({})).toEqual(neutralRoadmapColors);
    expect(getRoadmapColors({ logo: "data:image/png;base64,YQ==" }).background).toBe("#eef5ea");
    expect(
      roadmapSchema.safeParse({ ...project, colors: { ...custom, background: "red" } }).success,
    ).toBe(false);
    expect(roadmapInk("#200f36")).toBe("#ffffff");
    expect(roadmapInk("#ffffff")).toBe("#000000");
  });
  it("recusa mapas com uma ligação órfã ou cartões duplicados", () => {
    const project = emptyRoadmap("Mapa");
    expect(
      roadmapSchema.safeParse({ ...project, edges: [{ a: "root", b: "ausente", k: "br" }] })
        .success,
    ).toBe(false);
    expect(
      roadmapSchema.safeParse({ ...project, nodes: [...project.nodes, ...project.nodes] }).success,
    ).toBe(false);
  });
  it("aceita imagens incorporadas ao projeto e rejeita referências externas", () => {
    expect(
      roadmapSchema.safeParse({ ...emptyRoadmap("Mapa"), logo: "https://example.test/logo.png" })
        .success,
    ).toBe(false);
  });
});
