import { describe, expect, it } from "vitest";
import {
  APP_UPDATES,
  formatAppUpdateDate,
  getVisibleAppUpdates,
} from "./app-updates";

describe("application release catalogue", () => {
  it("requires a unique version, date, explanation and preview for every release", () => {
    expect(APP_UPDATES).toHaveLength(42);
    expect(new Set(APP_UPDATES.map((update) => update.id)).size).toBe(APP_UPDATES.length);
    for (const update of APP_UPDATES) {
      expect(update.id.trim()).not.toBe("");
      expect(update.title.trim()).not.toBe("");
      expect(update.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(new Date(`${update.date}T12:00:00`).toISOString().slice(0, 10)).toBe(update.date);
      expect(update.preview).toBeTruthy();
      expect(update.details.length).toBeGreaterThan(0);
      expect(update.details.every((detail) => detail.trim().length > 0)).toBe(true);
      expect(update.workspaces.length).toBeGreaterThan(0);
    }
    const dates = APP_UPDATES.map((update) => update.date);
    expect(dates).toEqual([...dates].sort().reverse());
  });

  it("shows the completed history correction in both workspaces", () => {
    const marketing = getVisibleAppUpdates(false, "marketing");
    const consultoria = getVisibleAppUpdates(false, "consultoria");
    const ownerMarketing = getVisibleAppUpdates(true, "marketing", "reinangrupoahouse@gmail.com");
    const ownerConsultoria = getVisibleAppUpdates(true, "consultoria", "reinangrupoahouse@gmail.com");
    expect(marketing).toHaveLength(5);
    expect(consultoria).toHaveLength(5);
    expect(marketing[0].id).toBe("manutencao-2026-12-03");
    expect(marketing[1].id).toBe("historico-concluidas-lista-2026-12-02");
    for (const feed of [marketing, consultoria, ownerMarketing, ownerConsultoria]) {
      expect(feed.filter((update) => update.date === "2026-11-24")).toEqual([APP_UPDATES.find((update) => update.id === "manutencao-2026-11-24")]);
    }
    expect(consultoria[0].id).toBe("conexao-notificacoes-2026-12-08");
    expect(consultoria[1].title).toBe("Correção de bugs e erros");
    expect(consultoria[2].id).toBe("conexao-clientes-consultoria-2026-12-03");
    expect(consultoria[3].title).toBe("Lista com todas as tarefas concluídas");
    expect(consultoria[4].id).toBe("manutencao-2026-11-24");
    expect(marketing.some(update => update.preview === "connection-notifications")).toBe(false);
    expect(marketing.some(update => update.preview === "client-connection")).toBe(false);
    expect(consultoria.some((update) => update.id === marketing[3].id)).toBe(false);
    expect(APP_UPDATES.find((update) => update.id === "painel-lateral-de-criacao-marketing-2026-10-22")?.workspaces).toContain("marketing");
    expect(consultoria.some((update) => update.id === "painel-lateral-de-criacao-marketing-2026-10-22")).toBe(false);
    expect(ownerMarketing[0].id).toBe(marketing[0].id);
    expect(ownerConsultoria[0].id).toBe(consultoria[0].id);
    // This older private release is now outside the five most recent updates.
    expect(ownerMarketing).toHaveLength(5);
    expect(marketing.some((update) => update.id === "whatsapp-varias-conversas-2026-11-10")).toBe(false);
    expect(ownerConsultoria).toHaveLength(5);
    expect(APP_UPDATES.find((update) => update.id === "whatsapp-varias-conversas-2026-11-10")?.audience).toBe("owner");
    expect(consultoria.some((update) => update.audience === "owner")).toBe(false);
    expect(APP_UPDATES.find((update) => update.id === "painel-de-tarefas-consultoria-reinan-2026-10-22")?.audience).toBe("owner");
  });

  it("shows a recent private release only to the owner in each permitted workspace", () => {
    const releases = APP_UPDATES as unknown as Array<(typeof APP_UPDATES)[number]>;
    const privateRelease = APP_UPDATES.find((update) => update.id === "whatsapp-varias-conversas-2026-11-10")!;
    releases.unshift(privateRelease);
    try {
      for (const workspace of ["marketing", "consultoria"]) {
        expect(getVisibleAppUpdates(true, workspace, "reinangrupoahouse@gmail.com")[0]).toBe(privateRelease);
        expect(getVisibleAppUpdates(true, workspace, "other@example.com").some((update) => update.id === privateRelease.id)).toBe(false);
        expect(getVisibleAppUpdates(false, workspace).some((update) => update.id === privateRelease.id)).toBe(false);
      }
    } finally { releases.shift(); }
  });

  it("shows the phone release only on phones, never on the desktop", () => {
    for (const workspace of ["marketing", "consultoria"]) {
      const phone = getVisibleAppUpdates(false, workspace, undefined, true);
      const latestId = workspace === "consultoria" ? "conexao-notificacoes-2026-12-08" : "manutencao-2026-12-03";
      expect(phone[0].id).toBe(latestId);
      expect(phone[workspace === "consultoria" ? 3 : 1].id).toBe("historico-concluidas-lista-2026-12-02");
      const mobileRelease = phone.find(update => update.id === "tarefas-no-celular-2026-11-24")!;
      expect(mobileRelease.title).toContain("celular");
      // Push ainda depende de configuração no servidor: não anunciar antes.
      expect(mobileRelease.details.join(" ")).not.toMatch(/notifica|avisos no celular/i);
      expect(phone).toHaveLength(5);
      const desktop = getVisibleAppUpdates(false, workspace);
      expect(desktop.some((update) => update.id === "tarefas-no-celular-2026-11-24")).toBe(false);
      expect(desktop[0].id).toBe(latestId);
    }
  });

  it("removes older history entries from the release catalogue", () => {
    expect(APP_UPDATES.some((update) => update.date < "2026-10-14")).toBe(false);
  });

  it("does not show notices outside a permitted workspace", () => {
    expect(getVisibleAppUpdates(true, "unknown")).toEqual([]);
    expect(getVisibleAppUpdates(true)).toEqual([]);
  });

  it("formats the published day in Portuguese without UTC date-only parsing", () => {
    expect(formatAppUpdateDate("2026-10-07")).toBe("07 de outubro de 2026");
  });
});
