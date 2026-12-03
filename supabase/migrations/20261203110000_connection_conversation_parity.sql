-- Extend the client chat without creating tasks or moving existing messages.
ALTER TABLE public.client_connection_messages
  ADD COLUMN reply_to_id uuid REFERENCES public.client_connection_messages(id) ON DELETE SET NULL,
  ADD COLUMN edited_at timestamptz;
ALTER TABLE public.client_connection_reads ADD COLUMN last_seen_at timestamptz;
ALTER TABLE public.notifications ADD COLUMN connection_client_id uuid REFERENCES public.clients(id) ON DELETE CASCADE;

CREATE OR REPLACE FUNCTION public.guard_connection_message()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF NEW.reply_to_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM client_connection_messages WHERE id = NEW.reply_to_id AND client_id = NEW.client_id
  ) THEN RAISE EXCEPTION 'A resposta deve pertencer à mesma conversa.'; END IF;
  IF TG_OP = 'UPDATE' AND NEW.body IS DISTINCT FROM OLD.body THEN NEW.edited_at := now(); END IF;
  RETURN NEW;
END; $$;
CREATE TRIGGER guard_connection_message BEFORE INSERT OR UPDATE ON public.client_connection_messages
FOR EACH ROW EXECUTE FUNCTION public.guard_connection_message();
GRANT INSERT(reply_to_id) ON public.client_connection_messages TO authenticated;
GRANT UPDATE(body) ON public.client_connection_messages TO authenticated;
GRANT DELETE ON public.client_connection_messages TO authenticated;
CREATE POLICY connection_messages_edit ON public.client_connection_messages FOR UPDATE TO authenticated
  USING (author_id = auth.uid() AND public.can_use_client_connection(client_id) AND EXISTS(SELECT 1 FROM clients c WHERE c.id=client_id AND c.is_active))
  WITH CHECK (author_id = auth.uid() AND public.can_use_client_connection(client_id) AND EXISTS(SELECT 1 FROM clients c WHERE c.id=client_id AND c.is_active));
CREATE POLICY connection_messages_remove ON public.client_connection_messages FOR DELETE TO authenticated
  USING (public.can_use_client_connection(client_id) AND (author_id = auth.uid() OR public.has_role(auth.uid(),'admin'::public.app_role)));

CREATE TABLE public.client_connection_attachments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  comment_id uuid NOT NULL REFERENCES public.client_connection_messages(id) ON DELETE CASCADE,
  client_id uuid NOT NULL REFERENCES public.clients(id) ON DELETE CASCADE,
  file_name text NOT NULL,
  storage_path text NOT NULL UNIQUE,
  mime_type text,
  size_bytes bigint CHECK (size_bytes BETWEEN 0 AND 52428800),
  uploaded_by uuid NOT NULL DEFAULT auth.uid() REFERENCES auth.users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX connection_attachments_message ON public.client_connection_attachments(comment_id);
ALTER TABLE public.client_connection_attachments ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.client_connection_attachments FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT,DELETE ON public.client_connection_attachments TO authenticated;
CREATE POLICY connection_attachments_read ON public.client_connection_attachments FOR SELECT TO authenticated
  USING (public.can_use_client_connection(client_id));
CREATE POLICY connection_attachments_send ON public.client_connection_attachments FOR INSERT TO authenticated
  WITH CHECK (uploaded_by = auth.uid() AND public.can_use_client_connection(client_id)
    AND EXISTS(SELECT 1 FROM public.client_connection_messages m WHERE m.id = comment_id AND m.client_id = client_connection_attachments.client_id AND (m.author_id = auth.uid() OR public.has_role(auth.uid(),'admin'::public.app_role)))
    AND starts_with(storage_path,client_id::text || '/' || auth.uid()::text || '/'));
CREATE POLICY connection_attachments_remove ON public.client_connection_attachments FOR DELETE TO authenticated
  USING (public.can_use_client_connection(client_id) AND (uploaded_by=auth.uid() OR public.has_role(auth.uid(),'admin'::public.app_role)));

CREATE OR REPLACE FUNCTION public.cleanup_legacy_connection_file()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
BEGIN
  UPDATE client_connection_messages SET attachments=coalesce((SELECT jsonb_agg(a) FROM jsonb_array_elements(attachments) a WHERE a->>'path'<>OLD.storage_path),'[]'::jsonb)
  WHERE id=OLD.comment_id AND attachments @> jsonb_build_array(jsonb_build_object('path',OLD.storage_path));
  RETURN OLD;
END; $$;
REVOKE ALL ON FUNCTION public.cleanup_legacy_connection_file() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER cleanup_legacy_connection_file AFTER DELETE ON public.client_connection_attachments
FOR EACH ROW EXECUTE FUNCTION public.cleanup_legacy_connection_file();

-- Backfill the original JSON attachments, preserving the same private objects.
INSERT INTO public.client_connection_attachments(comment_id,client_id,file_name,storage_path,mime_type,size_bytes,uploaded_by)
SELECT m.id,m.client_id,a->>'name',a->>'path',
  CASE WHEN a->>'name' ~* '[.]png$' THEN 'image/png' WHEN a->>'name' ~* '[.]jpe?g$' THEN 'image/jpeg'
       WHEN a->>'name' ~* '[.]webp$' THEN 'image/webp' WHEN a->>'name' ~* '[.]gif$' THEN 'image/gif'
       WHEN a->>'name' ~* '[.]pdf$' THEN 'application/pdf' ELSE 'application/octet-stream' END,
  (a->>'size')::bigint,m.author_id
FROM public.client_connection_messages m CROSS JOIN LATERAL jsonb_array_elements(m.attachments) a
ON CONFLICT(storage_path) DO NOTHING;

-- Reads are visible only to members who can open this client conversation.
DROP POLICY connection_reads_own ON public.client_connection_reads;
CREATE POLICY connection_reads_team ON public.client_connection_reads FOR SELECT TO authenticated
  USING (public.can_use_client_connection(client_id));
CREATE OR REPLACE FUNCTION public.mark_client_connection_read(target_client uuid, through_time timestamptz)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT public.can_use_client_connection(target_client) THEN RAISE EXCEPTION 'Acesso negado'; END IF;
  INSERT INTO client_connection_reads(client_id,user_id,read_at,last_seen_at)
  VALUES(target_client,auth.uid(),least(through_time,now()),now())
  ON CONFLICT(client_id,user_id) DO UPDATE SET read_at=greatest(client_connection_reads.read_at,EXCLUDED.read_at),last_seen_at=now();
  UPDATE notifications SET is_read=true WHERE user_id=auth.uid() AND connection_client_id=target_client AND created_at<=least(through_time,now()) AND NOT is_read;
END; $$;
CREATE OR REPLACE FUNCTION public.client_connection_participants(target_client uuid)
RETURNS TABLE(id uuid,name text,avatar_url text,last_read_at timestamptz,last_seen_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT p.id,p.full_name,p.avatar_url,r.read_at,r.last_seen_at
  FROM clients c JOIN workspace_memberships wm ON wm.workspace_id=c.workspace_id
  JOIN profiles p ON p.id=wm.user_id
  LEFT JOIN client_connection_reads r ON r.client_id=c.id AND r.user_id=p.id
  WHERE c.id=target_client AND public.can_use_client_connection(c.id)
    AND p.is_active IS DISTINCT FROM false
    AND NOT public.has_role(p.id,'client'::public.app_role)
    AND (public.has_role(p.id,'admin'::public.app_role) OR ('clients'=ANY(wm.permissions) AND public.has_role(p.id,'collaborator'::public.app_role)));
$$;
REVOKE ALL ON FUNCTION public.client_connection_participants(uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.client_connection_participants(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.notify_connection_mentions()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
BEGIN
  INSERT INTO notifications(user_id,type,title,body,connection_client_id)
  SELECT DISTINCT p.id,'connection_mention','Você foi mencionado na Conexão de ' || c.name,left(NEW.body,200),c.id
  FROM clients c JOIN workspace_memberships wm ON wm.workspace_id=c.workspace_id
  JOIN profiles p ON p.id=wm.user_id
  WHERE c.id=NEW.client_id AND p.id=ANY(NEW.mentioned_user_ids) AND p.id<>NEW.author_id
    AND p.is_active IS DISTINCT FROM false
    AND NOT public.has_role(p.id,'client'::public.app_role)
    AND (public.has_role(p.id,'admin'::public.app_role) OR ('clients'=ANY(wm.permissions) AND public.has_role(p.id,'collaborator'::public.app_role)));
  RETURN NEW;
END; $$;
REVOKE ALL ON FUNCTION public.notify_connection_mentions() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER notify_connection_mentions AFTER INSERT ON public.client_connection_messages
FOR EACH ROW EXECUTE FUNCTION public.notify_connection_mentions();

-- Keep existing JSON attachments safe and allow removal of unreferenced new files.
DROP POLICY connection_files_cleanup ON storage.objects;
CREATE POLICY connection_files_cleanup ON storage.objects FOR DELETE TO authenticated
  USING (bucket_id='client-connections' AND public.can_use_client_connection(((storage.foldername(name))[1])::uuid)
    AND ((storage.foldername(name))[2]=auth.uid()::text OR public.has_role(auth.uid(),'admin'::public.app_role))
    AND NOT EXISTS(SELECT 1 FROM public.client_connection_attachments a WHERE a.storage_path=name)
    AND NOT EXISTS(SELECT 1 FROM public.client_connection_messages m,jsonb_array_elements(m.attachments) a WHERE a->>'path'=name));
ALTER PUBLICATION supabase_realtime ADD TABLE public.client_connection_reads, public.client_connection_attachments;
NOTIFY pgrst,'reload schema';
