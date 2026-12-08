-- A delegated action has its own title and state, independently of mentions
-- and the completion of its source card.
CREATE TABLE public.dev_roadmap_tasks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES public.dev_roadmap_projects(id) ON DELETE CASCADE,
  node_id text CHECK (node_id ~ '^[a-zA-Z0-9_-]{1,100}$'),
  title text NOT NULL CHECK (title = trim(title) AND length(title) BETWEEN 1 AND 500),
  assigned_to uuid NOT NULL REFERENCES public.profiles(id),
  done boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX dev_tasks_by_project ON public.dev_roadmap_tasks(project_id,node_id);
CREATE INDEX dev_tasks_by_person ON public.dev_roadmap_tasks(assigned_to,done,created_at DESC);
ALTER TABLE public.dev_roadmap_tasks ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.dev_roadmap_tasks FROM PUBLIC,anon,authenticated;
GRANT SELECT, INSERT(id,project_id,node_id,title,assigned_to), UPDATE(done) ON public.dev_roadmap_tasks TO authenticated;
CREATE POLICY dev_tasks_read ON public.dev_roadmap_tasks FOR SELECT TO authenticated
  USING (EXISTS (SELECT FROM public.dev_roadmap_projects p WHERE p.id=project_id));
CREATE POLICY dev_tasks_create ON public.dev_roadmap_tasks FOR INSERT TO authenticated
  WITH CHECK (EXISTS (
    SELECT FROM public.dev_roadmap_projects p, LATERAL public.dev_roadmap_team(p.workspace_id) m
    WHERE p.id=project_id AND m.user_id=assigned_to
      AND p.roadmap->'nodes' @> jsonb_build_array(jsonb_build_object('id',node_id))
  ));
CREATE POLICY dev_tasks_complete ON public.dev_roadmap_tasks FOR UPDATE TO authenticated
  USING (EXISTS (SELECT FROM public.dev_roadmap_projects p WHERE p.id=project_id))
  WITH CHECK (EXISTS (SELECT FROM public.dev_roadmap_projects p WHERE p.id=project_id));

-- Serialize assignment creation with an edit that might remove its source card.
CREATE FUNCTION public.dev_task_require_card() RETURNS trigger LANGUAGE plpgsql SET search_path='' AS $$
BEGIN
  PERFORM 1 FROM public.dev_roadmap_projects p WHERE p.id=NEW.project_id
    AND p.roadmap->'nodes' @> jsonb_build_array(jsonb_build_object('id',NEW.node_id)) FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Este balão não está mais disponível.'; END IF;
  RETURN NEW;
END; $$;
CREATE TRIGGER dev_task_require_card BEFORE INSERT ON public.dev_roadmap_tasks
FOR EACH ROW EXECUTE FUNCTION public.dev_task_require_card();
CREATE FUNCTION public.dev_task_unlink_removed_cards() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  UPDATE public.dev_roadmap_tasks t SET node_id=NULL WHERE t.project_id=NEW.id AND t.node_id IS NOT NULL
    AND NOT (NEW.roadmap->'nodes' @> jsonb_build_array(jsonb_build_object('id',t.node_id)));
  RETURN NEW;
END; $$;
CREATE TRIGGER dev_task_unlink_removed_cards AFTER UPDATE OF roadmap ON public.dev_roadmap_projects
FOR EACH ROW EXECUTE FUNCTION public.dev_task_unlink_removed_cards();
REVOKE ALL ON FUNCTION public.dev_task_require_card(),public.dev_task_unlink_removed_cards() FROM PUBLIC,anon,authenticated;
