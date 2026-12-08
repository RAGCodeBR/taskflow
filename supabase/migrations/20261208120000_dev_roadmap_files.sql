-- Card files live outside the roadmap JSON and its revision history.
INSERT INTO storage.buckets(id,name,public,file_size_limit)
VALUES ('dev-roadmap-files','dev-roadmap-files',false,26214400);

CREATE FUNCTION public.dev_roadmap_file_allowed(object_name text, require_card boolean)
RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.dev_roadmap_projects p
    WHERE p.id::text=split_part(object_name,'/',1)
      AND split_part(object_name,'/',2) ~ '^[a-zA-Z0-9_-]{1,100}$'
      AND array_length(string_to_array(object_name,'/'),1)=3
      AND split_part(object_name,'/',3) ~ '^[0-9a-f-]{36}$'
      AND (NOT require_card OR p.roadmap->'nodes' @>
        jsonb_build_array(jsonb_build_object('id',split_part(object_name,'/',2))))
  )
$$;
REVOKE ALL ON FUNCTION public.dev_roadmap_file_allowed(text,boolean) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.dev_roadmap_file_allowed(text,boolean) TO authenticated;
CREATE POLICY dev_files_read ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id='dev-roadmap-files' AND public.dev_roadmap_file_allowed(name,false));
CREATE POLICY dev_files_add ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id='dev-roadmap-files' AND public.dev_roadmap_file_allowed(name,true));
CREATE POLICY dev_files_remove ON storage.objects FOR DELETE TO authenticated
  USING (bucket_id='dev-roadmap-files' AND public.dev_roadmap_file_allowed(name,false));

CREATE FUNCTION public.dev_roadmap_files(target_project uuid)
RETURNS TABLE(node_id text,object_key text,file_name text,size_bytes bigint,attached boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  WITH project AS MATERIALIZED (
    SELECT p.roadmap FROM public.dev_roadmap_projects p WHERE p.id=target_project
      AND public.can_use_dev_roadmaps(p.workspace_id)
  ), nodes AS (
    SELECT n->>'id' AS id FROM project,jsonb_array_elements(roadmap->'nodes') n
  )
  SELECT split_part(o.name,'/',2),o.name,coalesce(nullif(o.user_metadata->>'name',''),'Arquivo'),
         (o.metadata->>'size')::bigint,nodes.id IS NOT NULL
  FROM project CROSS JOIN storage.objects o LEFT JOIN nodes ON nodes.id=split_part(o.name,'/',2)
  WHERE o.bucket_id='dev-roadmap-files' AND o.name LIKE target_project::text || '/%'
  ORDER BY o.created_at,o.name
$$;
REVOKE ALL ON FUNCTION public.dev_roadmap_files(uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.dev_roadmap_files(uuid) TO authenticated;
