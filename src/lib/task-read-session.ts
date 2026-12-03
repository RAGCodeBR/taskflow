import { createClient, type Session, type SupabaseClient } from "@supabase/supabase-js";
import { supabase } from "@/integrations/supabase/client";
import type { Database } from "@/integrations/supabase/types";

type Reader = SupabaseClient<Database>;
const renewing = new Map<string, Promise<Session>>();

function checkAccount(session: Session | null, userId: string | undefined): Session {
  if (!userId || !session || session.user.id !== userId) {
    throw new Error("Aguarde a reconexão da sua sessão.");
  }
  return session;
}

function clientFor(session: Session): Reader {
  const url = import.meta.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL;
  const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY || process.env.SUPABASE_PUBLISHABLE_KEY;
  return url && key ? createClient<Database>(url, key, { accessToken: async () => session.access_token }) : supabase;
}

async function refreshAccount(userId: string) {
  const { data, error } = await supabase.auth.refreshSession();
  if (error) throw error;
  return checkAccount(data.session, userId);
}

function renew(session: Session) {
  const inFlight = renewing.get(session.access_token);
  if (inFlight) return inFlight;
  const renewal = refreshAccount(session.user.id).finally(() => renewing.delete(session.access_token));
  renewing.set(session.access_token, renewal);
  return renewal;
}

/** Only for reads. A rejected JWT retries once; a denied permission is returned to the caller. */
export async function readWithTaskSession<Result extends { data: unknown; error: unknown }>(
  userId: string | undefined,
  read: (client: Reader) => PromiseLike<Result>,
): Promise<Result | { data: null; error: Error }> {
  try {
    const session = checkAccount((await supabase.auth.getSession()).data.session, userId);
    const result = await read(clientFor(session));
    const error = result.error as { code?: string; message?: string } | null;
    if (error?.code !== "PGRST303" && !(error?.code === "PGRST301" && /jwt.*expir/i.test(error.message ?? ""))) {
      return result;
    }
    // Another tab or a simultaneous read may already have renewed the session.
    const current = checkAccount((await supabase.auth.getSession()).data.session, userId);
    const fresh = current.access_token === session.access_token ? await renew(current) : current;
    return await read(clientFor(fresh));
  } catch (error) {
    return { data: null, error: error instanceof Error ? error : new Error("Não foi possível carregar as tarefas.") };
  }
}
