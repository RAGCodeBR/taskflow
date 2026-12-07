-- Roadmaps contain internal screenshots. Keep each document behind the same
-- workspace and staff permission for list, read, creation and editing.
CREATE TABLE public.dev_roadmap_members (
  user_id uuid PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE
);
ALTER TABLE public.dev_roadmap_members ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.dev_roadmap_members FROM PUBLIC,anon,authenticated;

CREATE TABLE public.dev_roadmap_projects (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id),
  name text NOT NULL CHECK (name = trim(name) AND length(name) BETWEEN 1 AND 120),
  roadmap jsonb NOT NULL CHECK (
    jsonb_typeof(roadmap) = 'object' AND roadmap ?& ARRAY['v','dir','nodes','edges']
    AND roadmap->>'v' = '1' AND roadmap->>'dir' IN ('h','v')
    AND jsonb_typeof(roadmap->'nodes') = 'array'
    AND jsonb_array_length(roadmap->'nodes') BETWEEN 1 AND 2000
    AND jsonb_typeof(roadmap->'edges') = 'array'
    AND jsonb_array_length(roadmap->'edges') <= 6000
    AND octet_length(roadmap::text) <= 16777216
  ),
  revision integer NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX dev_roadmap_project_names ON public.dev_roadmap_projects(workspace_id, lower(name));
CREATE FUNCTION public.can_use_dev_roadmaps(target_workspace uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.workspace_memberships m
    JOIN public.dev_roadmap_members allowed ON allowed.user_id=m.user_id
    JOIN public.workspaces w ON w.id=m.workspace_id
    JOIN public.profiles p ON p.id=m.user_id
    WHERE m.user_id=(SELECT auth.uid()) AND p.is_active AND w.slug='consultoria'
      AND m.workspace_id=target_workspace AND p.active_workspace_id=m.workspace_id
      AND NOT public.has_role(m.user_id,'client')
      AND m.role IN ('admin','collaborator')
  )
$$;
REVOKE ALL ON FUNCTION public.can_use_dev_roadmaps(uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.can_use_dev_roadmaps(uuid) TO authenticated;
ALTER TABLE public.dev_roadmap_projects ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.dev_roadmap_projects FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT(workspace_id,name,roadmap),UPDATE(roadmap) ON public.dev_roadmap_projects TO authenticated;
CREATE POLICY dev_projects_read ON public.dev_roadmap_projects FOR SELECT TO authenticated
  USING (public.can_use_dev_roadmaps(workspace_id));
CREATE POLICY dev_projects_create ON public.dev_roadmap_projects FOR INSERT TO authenticated
  WITH CHECK (public.can_use_dev_roadmaps(workspace_id));
CREATE POLICY dev_projects_save ON public.dev_roadmap_projects FOR UPDATE TO authenticated
  USING (public.can_use_dev_roadmaps(workspace_id)) WITH CHECK (public.can_use_dev_roadmaps(workspace_id));
CREATE FUNCTION public.dev_roadmap_next_revision() RETURNS trigger LANGUAGE plpgsql SET search_path='' AS $$
BEGIN
  NEW.revision := OLD.revision + 1;
  NEW.updated_at := now();
  RETURN NEW;
END; $$;
REVOKE ALL ON FUNCTION public.dev_roadmap_next_revision() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER dev_roadmap_version BEFORE UPDATE ON public.dev_roadmap_projects
FOR EACH ROW EXECUTE FUNCTION public.dev_roadmap_next_revision();
