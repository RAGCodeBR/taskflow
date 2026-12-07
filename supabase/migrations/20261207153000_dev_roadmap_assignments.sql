-- Recipients are stable per card or checklist item. Reading and confirming an
-- assignment never rewrites the shared map or races another person's edit.
CREATE TABLE public.dev_roadmap_assignments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES public.dev_roadmap_projects(id) ON DELETE CASCADE,
  node_id text NOT NULL,
  check_id text NOT NULL DEFAULT '',
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  read_at timestamptz,
  confirmed_at timestamptz,
  UNIQUE(project_id,node_id,check_id,user_id)
);
CREATE INDEX dev_roadmap_inbox ON public.dev_roadmap_assignments(user_id,created_at DESC);
ALTER TABLE public.dev_roadmap_assignments ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.dev_roadmap_assignments FROM PUBLIC,anon,authenticated;
GRANT SELECT ON public.dev_roadmap_assignments TO authenticated;
CREATE POLICY dev_assignments_read ON public.dev_roadmap_assignments FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.dev_roadmap_projects p WHERE p.id=project_id));

CREATE FUNCTION public.dev_roadmap_team(target_workspace uuid)
RETURNS TABLE(user_id uuid, display_name text) LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT m.user_id,p.full_name FROM public.dev_roadmap_members m
  JOIN public.profiles p ON p.id=m.user_id
  JOIN public.workspace_memberships w ON w.user_id=m.user_id AND w.workspace_id=target_workspace
  WHERE public.can_use_dev_roadmaps(target_workspace) AND p.is_active
    AND NOT public.has_role(m.user_id,'client') AND w.role IN ('admin','collaborator')
  ORDER BY p.full_name,m.user_id
$$;
REVOKE ALL ON FUNCTION public.dev_roadmap_team(uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.dev_roadmap_team(uuid) TO authenticated;

CREATE FUNCTION public.dev_roadmap_ack(assignment_id uuid, confirm_work boolean)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  UPDATE public.dev_roadmap_assignments a
  SET read_at=coalesce(a.read_at,now()),
      confirmed_at=CASE WHEN confirm_work THEN coalesce(a.confirmed_at,now()) ELSE a.confirmed_at END
  FROM public.dev_roadmap_projects p
  WHERE a.id=assignment_id AND a.user_id=(SELECT auth.uid()) AND a.project_id=p.id
    AND public.can_use_dev_roadmaps(p.workspace_id);
  RETURN FOUND;
END; $$;
REVOKE ALL ON FUNCTION public.dev_roadmap_ack(uuid,boolean) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.dev_roadmap_ack(uuid,boolean) TO authenticated;

CREATE FUNCTION public.dev_roadmap_targets(doc jsonb)
RETURNS TABLE(node_id text,check_id text,user_id uuid) LANGUAGE sql IMMUTABLE SET search_path='' AS $$
  SELECT n->>'id','',u::uuid FROM jsonb_array_elements(doc->'nodes') n
    CROSS JOIN LATERAL jsonb_array_elements_text(n->'assignees') u
  UNION ALL
  SELECT n->>'id',nullif(c->>'id',''),u::uuid FROM jsonb_array_elements(doc->'nodes') n
    CROSS JOIN LATERAL jsonb_array_elements(n->'checks') c
    CROSS JOIN LATERAL jsonb_array_elements_text(c->'assignees') u
$$;
REVOKE ALL ON FUNCTION public.dev_roadmap_targets(jsonb) FROM PUBLIC,anon,authenticated;

CREATE FUNCTION public.dev_roadmap_sync_assignments() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  IF TG_OP='UPDATE' AND OLD.roadmap ? 'teamVersion' AND NOT NEW.roadmap ? 'teamVersion' THEN
    RAISE EXCEPTION 'Atualize a página antes de salvar este roadmap.';
  END IF;
  -- Existing clients may continue to save untouched legacy roadmaps.
  IF NOT NEW.roadmap ? 'teamVersion' THEN RETURN NEW; END IF;
  IF NEW.roadmap->>'teamVersion' IS DISTINCT FROM '1' THEN RAISE EXCEPTION 'Versão de roadmap incompatível.'; END IF;
  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(NEW.roadmap->'nodes') n CROSS JOIN LATERAL jsonb_array_elements(n->'checks') c
    WHERE c ? 'id' GROUP BY n->>'id',c->>'id' HAVING count(*)>1
  ) THEN RAISE EXCEPTION 'Os itens do checklist precisam de identificadores distintos.'; END IF;
  DELETE FROM public.dev_roadmap_assignments a WHERE a.project_id=NEW.id AND NOT EXISTS (
    SELECT 1 FROM public.dev_roadmap_targets(NEW.roadmap) t
    WHERE (t.node_id,t.check_id,t.user_id)=(a.node_id,a.check_id,a.user_id)
  );
  IF EXISTS (
    SELECT 1 FROM public.dev_roadmap_targets(NEW.roadmap) t
    LEFT JOIN public.dev_roadmap_assignments a ON a.project_id=NEW.id
      AND (a.node_id,a.check_id,a.user_id)=(t.node_id,t.check_id,t.user_id)
    WHERE a.id IS NULL AND (t.check_id IS NULL OR NOT EXISTS (
      SELECT 1 FROM public.dev_roadmap_team(NEW.workspace_id) m WHERE m.user_id=t.user_id
    ))
  ) THEN RAISE EXCEPTION 'Responsável ou item indisponível neste projeto.'; END IF;
  INSERT INTO public.dev_roadmap_assignments(project_id,node_id,check_id,user_id,read_at)
  SELECT NEW.id,t.node_id,t.check_id,t.user_id,CASE WHEN t.user_id=auth.uid() THEN now() END
  FROM public.dev_roadmap_targets(NEW.roadmap) t
  ON CONFLICT(project_id,node_id,check_id,user_id) DO NOTHING;
  RETURN NEW;
END; $$;
REVOKE ALL ON FUNCTION public.dev_roadmap_sync_assignments() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER dev_roadmap_delegate AFTER INSERT OR UPDATE OF roadmap ON public.dev_roadmap_projects
FOR EACH ROW EXECUTE FUNCTION public.dev_roadmap_sync_assignments();
ALTER PUBLICATION supabase_realtime ADD TABLE public.dev_roadmap_assignments;
