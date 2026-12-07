-- Card credentials live outside the shared map, its history, offline cache and PDF.
-- Hosted Supabase provides vault.create_secret/update_secret and encrypted storage.
CREATE TABLE public.dev_roadmap_card_access (
  project_id uuid NOT NULL REFERENCES public.dev_roadmap_projects(id) ON DELETE CASCADE,
  node_id text NOT NULL,
  secret_id uuid NOT NULL UNIQUE REFERENCES vault.secrets(id),
  revision bigint NOT NULL DEFAULT 1,
  PRIMARY KEY(project_id,node_id)
);
ALTER TABLE public.dev_roadmap_card_access ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.dev_roadmap_card_access FROM PUBLIC,anon,authenticated;

CREATE FUNCTION public.dev_read_card_access(target_project uuid,target_node text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE card public.dev_roadmap_card_access%ROWTYPE; payload jsonb;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.dev_roadmap_projects p WHERE p.id=target_project
    AND public.can_use_dev_roadmaps(p.workspace_id)
    AND p.roadmap->'nodes' @> jsonb_build_array(jsonb_build_object('id',target_node))) THEN
    RAISE EXCEPTION 'Salve o cartão em um projeto Dev autorizado antes de abrir o acesso.';
  END IF;
  SELECT * INTO card FROM public.dev_roadmap_card_access WHERE project_id=target_project AND node_id=target_node;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT v.decrypted_secret::jsonb INTO STRICT payload FROM vault.decrypted_secrets v WHERE v.id=card.secret_id;
  RETURN payload || jsonb_build_object('revision',card.revision);
END; $$;

CREATE FUNCTION public.dev_save_card_access(target_project uuid,target_node text,expected_revision bigint,login_name text,login_password text)
RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE card public.dev_roadmap_card_access%ROWTYPE; payload text; secret uuid;
BEGIN
  PERFORM p.id FROM public.dev_roadmap_projects p WHERE p.id=target_project
    AND public.can_use_dev_roadmaps(p.workspace_id)
    AND p.roadmap->'nodes' @> jsonb_build_array(jsonb_build_object('id',target_node)) FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Este cartão está indisponível.'; END IF;
  IF login_name IS NULL OR login_password IS NULL OR length(trim(login_name)) NOT BETWEEN 1 AND 500
    OR length(login_password) NOT BETWEEN 1 AND 4096 THEN RAISE EXCEPTION 'Preencha o login e a senha.'; END IF;
  SELECT * INTO card FROM public.dev_roadmap_card_access WHERE project_id=target_project AND node_id=target_node;
  IF coalesce(card.revision,0) IS DISTINCT FROM expected_revision THEN RAISE EXCEPTION 'O acesso mudou. Feche e abra novamente.'; END IF;
  payload:=jsonb_build_object('login',trim(login_name),'password',login_password)::text;
  IF card.secret_id IS NULL THEN
    secret:=vault.create_secret(payload);
    INSERT INTO public.dev_roadmap_card_access(project_id,node_id,secret_id) VALUES(target_project,target_node,secret);
    RETURN 1;
  END IF;
  PERFORM vault.update_secret(card.secret_id,payload);
  UPDATE public.dev_roadmap_card_access SET revision=revision+1 WHERE project_id=target_project AND node_id=target_node;
  RETURN card.revision+1;
END; $$;
REVOKE ALL ON FUNCTION public.dev_read_card_access(uuid,text),public.dev_save_card_access(uuid,text,bigint,text,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.dev_read_card_access(uuid,text),public.dev_save_card_access(uuid,text,bigint,text,text) TO authenticated;

CREATE FUNCTION public.dev_remove_card_secret() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN DELETE FROM vault.secrets WHERE id=OLD.secret_id; RETURN OLD; END; $$;
REVOKE ALL ON FUNCTION public.dev_remove_card_secret() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER dev_remove_card_secret AFTER DELETE ON public.dev_roadmap_card_access
FOR EACH ROW EXECUTE FUNCTION public.dev_remove_card_secret();
CREATE FUNCTION public.dev_prune_card_access() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  DELETE FROM public.dev_roadmap_card_access a WHERE a.project_id=NEW.id
    AND NOT (NEW.roadmap->'nodes' @> jsonb_build_array(jsonb_build_object('id',a.node_id)));
  RETURN NEW;
END; $$;
REVOKE ALL ON FUNCTION public.dev_prune_card_access() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER dev_prune_card_access AFTER UPDATE OF roadmap ON public.dev_roadmap_projects
FOR EACH ROW EXECUTE FUNCTION public.dev_prune_card_access();
