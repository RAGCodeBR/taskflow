-- Participation is opt-in through sending a message or receiving a valid mention.
-- Opening/reading a conversation does not subscribe the viewer to notifications.
CREATE TABLE public.client_connection_members (
  client_id uuid NOT NULL REFERENCES public.clients(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  joined_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(client_id,user_id)
);
CREATE INDEX client_connection_members_user ON public.client_connection_members(user_id,client_id);
ALTER TABLE public.client_connection_members ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.client_connection_members FROM PUBLIC,anon,authenticated;
GRANT SELECT ON public.client_connection_members TO authenticated;
CREATE POLICY connection_members_read ON public.client_connection_members FOR SELECT TO authenticated
  USING (public.can_use_client_connection(client_id));

CREATE FUNCTION public.join_client_connection_members()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  INSERT INTO public.client_connection_members(client_id,user_id,joined_at)
  SELECT NEW.client_id,p.id,NEW.created_at
  FROM public.clients c
  JOIN public.workspaces w ON w.id=c.workspace_id AND w.slug='consultoria'
  JOIN public.workspace_memberships wm ON wm.workspace_id=c.workspace_id
  JOIN public.profiles p ON p.id=wm.user_id
  WHERE c.id=NEW.client_id AND p.is_active IS DISTINCT FROM false
    AND (p.id=NEW.author_id OR p.id=ANY(NEW.mentioned_user_ids))
    AND NOT public.has_role(p.id,'client'::public.app_role)
    AND (public.has_role(p.id,'admin'::public.app_role)
      OR ('clients'=ANY(wm.permissions) AND public.has_role(p.id,'collaborator'::public.app_role)))
  ON CONFLICT(client_id,user_id) DO NOTHING;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.join_client_connection_members() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER join_client_connection_members AFTER INSERT ON public.client_connection_messages
FOR EACH ROW EXECUTE FUNCTION public.join_client_connection_members();

-- Restore actual participation from the existing history, never from reads.
INSERT INTO public.client_connection_members(client_id,user_id,joined_at)
SELECT m.client_id,p.id,min(m.created_at)
FROM public.client_connection_messages m
JOIN public.clients c ON c.id=m.client_id
JOIN public.workspaces w ON w.id=c.workspace_id AND w.slug='consultoria'
JOIN public.workspace_memberships wm ON wm.workspace_id=c.workspace_id
JOIN public.profiles p ON p.id=wm.user_id
WHERE p.is_active IS DISTINCT FROM false
  AND (p.id=m.author_id OR p.id=ANY(m.mentioned_user_ids))
  AND NOT public.has_role(p.id,'client'::public.app_role)
  AND (public.has_role(p.id,'admin'::public.app_role)
    OR ('clients'=ANY(wm.permissions) AND public.has_role(p.id,'collaborator'::public.app_role)))
GROUP BY m.client_id,p.id
ON CONFLICT(client_id,user_id) DO NOTHING;

CREATE OR REPLACE FUNCTION public.client_connection_summary()
RETURNS TABLE(client_id uuid,unread_count bigint,last_message_at timestamptz)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $$
  SELECT m.client_id,
    count(*) FILTER(WHERE m.author_id<>auth.uid()
      AND m.created_at>=member.joined_at
      AND m.created_at>coalesce(r.read_at,'-infinity'::timestamptz)),
    max(m.created_at)
  FROM public.client_connection_messages m
  JOIN public.client_connection_members member ON member.client_id=m.client_id AND member.user_id=auth.uid()
  LEFT JOIN public.client_connection_reads r ON r.client_id=m.client_id AND r.user_id=auth.uid()
  GROUP BY m.client_id;
$$;
REVOKE ALL ON FUNCTION public.client_connection_summary() FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.client_connection_summary() TO authenticated;

CREATE OR REPLACE FUNCTION public.client_connection_participants(target_client uuid)
RETURNS TABLE(id uuid,name text,avatar_url text,last_read_at timestamptz,last_seen_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT p.id,p.full_name,p.avatar_url,r.read_at,r.last_seen_at
  FROM public.clients c
  JOIN public.client_connection_members member ON member.client_id=c.id
  JOIN public.workspace_memberships wm ON wm.workspace_id=c.workspace_id AND wm.user_id=member.user_id
  JOIN public.profiles p ON p.id=member.user_id
  LEFT JOIN public.client_connection_reads r ON r.client_id=c.id AND r.user_id=p.id
  WHERE c.id=target_client AND public.can_use_client_connection(c.id)
    AND p.is_active IS DISTINCT FROM false
    AND NOT public.has_role(p.id,'client'::public.app_role)
    AND (public.has_role(p.id,'admin'::public.app_role)
      OR ('clients'=ANY(wm.permissions) AND public.has_role(p.id,'collaborator'::public.app_role)))
  ORDER BY member.joined_at,p.id;
$$;
REVOKE ALL ON FUNCTION public.client_connection_participants(uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.client_connection_participants(uuid) TO authenticated;

ALTER PUBLICATION supabase_realtime ADD TABLE public.client_connection_members;
NOTIFY pgrst,'reload schema';
