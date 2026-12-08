import { beforeEach, describe, expect, it, vi } from "vitest";

const fixture = vi.hoisted(() => ({
  slug: "consultoria",
  permission: true,
  isClient: false,
  effects: [] as (() => void | (() => void))[],
  query: vi.fn(),
  invalidate: vi.fn(),
  handlers: [] as { table: string; callback: () => void }[],
  remove: vi.fn(),
}));
vi.mock("react", () => ({
  useEffect: (effect: () => void | (() => void)) => {
    fixture.effects.push(effect);
  },
}));
vi.mock("@/hooks/use-auth", () => ({
  useAuth: () => ({
    user: { id: "user-a" },
    activeWorkspace: { id: "workspace-a", slug: fixture.slug },
    isClient: fixture.isClient,
    hasPermission: () => fixture.permission,
  }),
}));
vi.mock("@tanstack/react-query", () => ({
  useQuery: fixture.query,
  useInfiniteQuery: vi.fn(),
  useQueryClient: () => ({ invalidateQueries: fixture.invalidate }),
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    channel: () => {
      const channel = {
        on: (_event: string, filter: { table: string }, callback: () => void) => {
          fixture.handlers.push({ table: filter.table, callback });
          return channel;
        },
        subscribe: () => channel,
      };
      return channel;
    },
    removeChannel: fixture.remove,
  },
}));

import { useClientConnectionRealtime, useClientConnectionSummary } from "./use-client-connection";

describe("global Conexão alerts", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    fixture.slug = "consultoria";
    fixture.permission = true;
    fixture.isClient = false;
    fixture.effects = [];
    fixture.handlers = [];
    fixture.query.mockReturnValue({ data: [{ client_id: "cached-client", unread_count: 2 }] });
  });

  it.each([
    { slug: "marketing", permission: true, isClient: false },
    { slug: "consultoria", permission: false, isClient: false },
    { slug: "consultoria", permission: true, isClient: true },
  ])(
    "hides cached unread data and disables querying outside the authorized workspace and audience: %j",
    (state) => {
      Object.assign(fixture, state);
      expect(useClientConnectionSummary().data).toBeUndefined();
      expect(fixture.query.mock.lastCall?.[0].enabled).toBe(false);
    },
  );

  it("invalidates alerts when another tab reads messages as well as when messages change", () => {
    vi.useFakeTimers();
    const listeners = new Map<string, () => void>();
    vi.stubGlobal("window", {
      addEventListener: (type: string, fn: () => void) => listeners.set(type, fn),
      removeEventListener: vi.fn(),
    });
    vi.stubGlobal("document", { addEventListener: vi.fn(), removeEventListener: vi.fn() });
    try {
      useClientConnectionRealtime();
      const cleanup = fixture.effects[0]();
      expect(fixture.handlers.map((h) => h.table)).toEqual([
        "client_connection_messages",
        "client_connection_members",
        "client_connection_reads",
      ]);
      for (const handler of fixture.handlers) {
        fixture.invalidate.mockClear();
        handler.callback();
        vi.advanceTimersByTime(100);
        expect(fixture.invalidate).toHaveBeenCalledWith({ queryKey: ["client-connection"] });
        expect(fixture.invalidate).toHaveBeenCalledWith({ queryKey: ["connection-notification"] });
      }
      fixture.invalidate.mockClear();
      listeners.get("online")?.();
      if (typeof cleanup === "function") cleanup();
      vi.advanceTimersByTime(100);
      expect(fixture.invalidate).not.toHaveBeenCalled();
      expect(fixture.remove).toHaveBeenCalledOnce();
    } finally {
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });
});
