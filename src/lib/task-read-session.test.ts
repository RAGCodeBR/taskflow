import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readWithTaskSession } from "./task-read-session";

const auth = vi.hoisted(() => ({ getSession: vi.fn(), refreshSession: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { auth } }));
vi.mock("@supabase/supabase-js", () => ({ createClient: vi.fn(() => ({})) }));

const response = (id: string, token: string) => ({
  data: { session: { user: { id }, access_token: token } }, error: null,
});
const stale = { data: null, error: { code: "PGRST303", message: "JWT expired" } };
const ok = { data: ["tarefa"], error: null };

describe("session recovery for task reads", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    auth.getSession.mockResolvedValue(response("reader", "old"));
    auth.refreshSession.mockResolvedValue(response("reader", "new"));
  });
  afterEach(() => vi.restoreAllMocks());

  it("renews once for simultaneous rejected task and notification reads and retries both", async () => {
    const task = vi.fn().mockResolvedValueOnce(stale).mockResolvedValueOnce(ok);
    const notice = vi.fn().mockResolvedValueOnce(stale).mockResolvedValueOnce(ok);
    expect(await Promise.all([readWithTaskSession("reader", task), readWithTaskSession("reader", notice)])).toEqual([ok, ok]);
    expect(auth.refreshSession).toHaveBeenCalledTimes(1);
  });

  it("uses a session already renewed by another tab", async () => {
    auth.getSession.mockResolvedValueOnce(response("reader", "old")).mockResolvedValueOnce(response("reader", "new"));
    const read = vi.fn().mockResolvedValueOnce(stale).mockResolvedValueOnce(ok);
    expect(await readWithTaskSession("reader", read)).toEqual(ok);
    expect(auth.refreshSession).not.toHaveBeenCalled();
  });

  it("does not retry a denied permission and does not loop on an invalid token", async () => {
    const denied = { data: null, error: { code: "42501" } };
    const read = vi.fn().mockResolvedValue(denied);
    expect(await readWithTaskSession("reader", read)).toEqual(denied);
    expect(auth.refreshSession).not.toHaveBeenCalled();
    const rejected = vi.fn().mockResolvedValue(stale);
    expect(await readWithTaskSession("reader", rejected)).toEqual(stale);
    expect(rejected).toHaveBeenCalledTimes(2);
  });

  it("does not continue a read under a different account", async () => {
    auth.getSession.mockResolvedValueOnce(response("reader", "old")).mockResolvedValueOnce(response("other", "new"));
    const read = vi.fn().mockResolvedValue(stale);
    expect((await readWithTaskSession("reader", read)).error).toBeInstanceOf(Error);
    expect(read).toHaveBeenCalledTimes(1);
    expect(auth.refreshSession).not.toHaveBeenCalled();
  });
});
