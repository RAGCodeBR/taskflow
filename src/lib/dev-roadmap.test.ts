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
  it("preserva a cor individual e o padrão dos próximos cartões ao salvar", () => {
    const map = emptyRoadmap("Mapa");
    map.defaultCardBackground = "#eadcff";
    map.nodes.push({
      id: "filho",
      type: "card",
      t: "Etapa",
      x: 40,
      y: 60,
      background: "#304977",
      completed: true,
    });
    expect(roadmapSchema.parse(JSON.parse(JSON.stringify(map)))).toEqual(map);
    expect(roadmapSchema.safeParse({ ...map, defaultCardBackground: "red" }).success).toBe(false);
    map.nodes[1].background = "url(arquivo)";
    expect(roadmapSchema.safeParse(map).success).toBe(false);
  });
  it("preserva a posição dos prints no briefing e no checklist", () => {
    const map = emptyRoadmap("Teste");
    const card = map.nodes[0];
    const src = "data:image/png;base64,YQ==";
    card.d = "Olá 👋 mundo";
    card.inlinePrints = [
      { at: 6, src },
      { at: 6, src },
    ];
    card.checks = [{ t: "", done: false, inlinePrints: [{ at: 0, src }] }];
    expect(roadmapSchema.parse(JSON.parse(JSON.stringify(map)))).toEqual(map);
    for (const invalid of [
      [{ at: 100, src }],
      [
        { at: 2, src },
        { at: 1, src },
      ],
      [{ at: 0, src: "blob:pendente" }],
    ]) {
      expect(
        roadmapSchema.safeParse({ ...map, nodes: [{ ...card, inlinePrints: invalid }] }).success,
      ).toBe(false);
    }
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

describe("delegação do roadmap", () => {
  const user = "11111111-1111-4111-8111-111111111111";
  const map = {
    ...emptyRoadmap("Equipe"),
    teamVersion: 1,
    nodes: [
      {
        id: "root",
        type: "root",
        t: "Escopo",
        x: 0,
        y: 0,
        d: "Briefing",
        completed: true,
        assignees: [user],
        checks: [{ id: "passo1", t: "Revisar o acesso", done: false, assignees: [user] }],
      },
    ],
  };
  it("preserva delegações independentes e o conteúdo ao salvar e reabrir", () => {
    expect(roadmapSchema.parse(JSON.parse(JSON.stringify(map)))).toEqual(map);
  });
  it("exige uma identidade estável e única por item delegado", () => {
    const node = map.nodes[0],
      item = node.checks[0];
    for (const checks of [
      [{ ...item, id: undefined }],
      [item, item],
      [{ ...item, assignees: [user, user] }],
    ])
      expect(roadmapSchema.safeParse({ ...map, nodes: [{ ...node, checks }] }).success).toBe(false);
  });
});
