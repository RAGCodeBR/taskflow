-- Internal client conversations, initially available only in Consultoria.
CREATE OR REPLACE FUNCTION public.can_use_client_connection(target_client uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (
    SELECT 1 FROM clients c JOIN workspaces w ON w.id = c.workspace_id
    JOIN workspace_memberships membership ON membership.workspace_id = w.id
    WHERE c.id = target_client AND w.slug = 'consultoria'
      AND membership.user_id = auth.uid()
      AND public.has_workspace_access(w.id)
      AND NOT public.has_role(auth.uid(), 'client'::public.app_role)
      AND (public.has_role(auth.uid(), 'admin'::public.app_role)
        OR ('clients' = ANY(membership.permissions)
          AND public.has_role(auth.uid(), 'collaborator'::public.app_role)))
  );
$$;
REVOKE ALL ON FUNCTION public.can_use_client_connection(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_use_client_connection(uuid) TO authenticated;

CREATE TABLE public.client_connection_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id uuid NOT NULL REFERENCES public.clients(id) ON DELETE CASCADE,
  author_id uuid NOT NULL DEFAULT auth.uid() REFERENCES auth.users(id),
  body text NOT NULL DEFAULT '' CHECK (length(body) <= 10000),
  attachments jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(attachments) = 'array' AND jsonb_array_length(attachments) <= 10),
  mentioned_user_ids uuid[] NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (length(trim(body)) > 0 OR jsonb_array_length(attachments) > 0)
);
CREATE INDEX client_connection_messages_client_time ON public.client_connection_messages(client_id, created_at DESC, id DESC);
CREATE OR REPLACE FUNCTION public.validate_connection_files()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE file jsonb;
BEGIN
  FOR file IN SELECT value FROM jsonb_array_elements(NEW.attachments) LOOP
    IF nullif(file->>'name', '') IS NULL OR file->>'path' IS NULL
      OR NOT starts_with(file->>'path', NEW.client_id::text || '/' || NEW.author_id::text || '/')
      OR NOT EXISTS (SELECT 1 FROM storage.objects o WHERE o.bucket_id = 'client-connections' AND o.name = file->>'path') THEN
      RAISE EXCEPTION 'Anexo inválido. Envie o arquivo novamente.';
    END IF;
  END LOOP;
  RETURN NEW;
END; $$;
REVOKE ALL ON FUNCTION public.validate_connection_files() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER validate_connection_files BEFORE INSERT ON public.client_connection_messages
FOR EACH ROW EXECUTE FUNCTION public.validate_connection_files();
CREATE TABLE public.client_connection_reads (
  client_id uuid NOT NULL REFERENCES public.clients(id) ON DELETE CASCADE,
  user_id uuid NOT NULL DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE CASCADE,
  read_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(client_id, user_id)
);
ALTER TABLE public.client_connection_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.client_connection_reads ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.client_connection_messages, public.client_connection_reads FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.client_connection_messages TO authenticated;
GRANT INSERT(id,client_id,author_id,body,attachments,mentioned_user_ids) ON public.client_connection_messages TO authenticated;
GRANT SELECT ON public.client_connection_reads TO authenticated;
CREATE POLICY connection_messages_read ON public.client_connection_messages FOR SELECT TO authenticated
  USING (public.can_use_client_connection(client_id));
CREATE POLICY connection_messages_send ON public.client_connection_messages FOR INSERT TO authenticated
  WITH CHECK (author_id = auth.uid() AND public.can_use_client_connection(client_id)
    AND EXISTS (SELECT 1 FROM public.clients c WHERE c.id = client_id AND c.is_active));
CREATE POLICY connection_reads_own ON public.client_connection_reads FOR SELECT TO authenticated
  USING (user_id = auth.uid() AND public.can_use_client_connection(client_id));

CREATE OR REPLACE FUNCTION public.mark_client_connection_read(target_client uuid, through_time timestamptz)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT public.can_use_client_connection(target_client) THEN RAISE EXCEPTION 'Acesso negado'; END IF;
  INSERT INTO client_connection_reads(client_id, user_id, read_at)
  VALUES (target_client, auth.uid(), least(through_time, now()))
  ON CONFLICT(client_id, user_id) DO UPDATE SET read_at = greatest(client_connection_reads.read_at, EXCLUDED.read_at);
END; $$;
REVOKE ALL ON FUNCTION public.mark_client_connection_read(uuid,timestamptz) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.mark_client_connection_read(uuid,timestamptz) TO authenticated;

CREATE OR REPLACE FUNCTION public.client_connection_summary()
RETURNS TABLE(client_id uuid, unread_count bigint, last_message_at timestamptz)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = public AS $$
  SELECT m.client_id, count(*) FILTER (WHERE m.author_id <> auth.uid() AND m.created_at > coalesce(r.read_at, '-infinity'::timestamptz)), max(m.created_at)
  FROM client_connection_messages m LEFT JOIN client_connection_reads r ON r.client_id = m.client_id AND r.user_id = auth.uid()
  GROUP BY m.client_id;
$$;
REVOKE ALL ON FUNCTION public.client_connection_summary() FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.client_connection_summary() TO authenticated;

INSERT INTO storage.buckets(id,name,public,file_size_limit)
VALUES ('client-connections','client-connections',false,52428800) ON CONFLICT(id) DO NOTHING;
CREATE POLICY connection_files_read ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id = 'client-connections' AND public.can_use_client_connection(((storage.foldername(name))[1])::uuid));
CREATE POLICY connection_files_upload ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'client-connections' AND (storage.foldername(name))[2] = auth.uid()::text
    AND public.can_use_client_connection(((storage.foldername(name))[1])::uuid)
    AND EXISTS (SELECT 1 FROM public.clients c WHERE c.id = ((storage.foldername(name))[1])::uuid AND c.is_active));
CREATE POLICY connection_files_cleanup ON storage.objects FOR DELETE TO authenticated
  USING (bucket_id = 'client-connections' AND (storage.foldername(name))[2] = auth.uid()::text
    AND public.can_use_client_connection(((storage.foldername(name))[1])::uuid)
    AND NOT EXISTS (SELECT 1 FROM public.client_connection_messages m,
      jsonb_array_elements(m.attachments) a WHERE a->>'path' = name));

ALTER PUBLICATION supabase_realtime ADD TABLE public.client_connection_messages;
