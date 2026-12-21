CREATE TABLE public.dashboard_members (
    user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE
);

CREATE TABLE public.dashboard_ops (
    id text PRIMARY KEY,
    data jsonb NOT NULL CHECK (jsonb_typeof(data) = 'object'),
    source_metadata jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(source_metadata) = 'object')
);

CREATE TABLE public.dashboard_valores (
    id text PRIMARY KEY,
    data jsonb NOT NULL CHECK (jsonb_typeof(data) = 'object'),
    source_metadata jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(source_metadata) = 'object')
);

CREATE TABLE public.dashboard_lotes (
    id text PRIMARY KEY,
    data jsonb NOT NULL CHECK (jsonb_typeof(data) = 'object'),
    source_metadata jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(source_metadata) = 'object'),
    quando text GENERATED ALWAYS AS (data->>'quando') STORED
);

CREATE INDEX dashboard_lotes_quando_idx ON public.dashboard_lotes (quando DESC, id);

ALTER TABLE public.dashboard_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.dashboard_ops ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.dashboard_valores ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.dashboard_lotes ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.dashboard_members, public.dashboard_ops,
    public.dashboard_valores, public.dashboard_lotes FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.dashboard_members, public.dashboard_ops TO authenticated;
GRANT SELECT, INSERT, UPDATE ON public.dashboard_valores, public.dashboard_lotes TO authenticated;

CREATE POLICY dashboard_own_membership ON public.dashboard_members
    FOR SELECT TO authenticated
    USING (user_id = (SELECT auth.uid()));

CREATE POLICY dashboard_ops_read ON public.dashboard_ops
    FOR SELECT TO authenticated
    USING (EXISTS (SELECT 1 FROM public.dashboard_members WHERE user_id = (SELECT auth.uid())));

CREATE POLICY dashboard_valores_read ON public.dashboard_valores
    FOR SELECT TO authenticated
    USING (EXISTS (SELECT 1 FROM public.dashboard_members WHERE user_id = (SELECT auth.uid())));
CREATE POLICY dashboard_valores_insert ON public.dashboard_valores
    FOR INSERT TO authenticated
    WITH CHECK (EXISTS (SELECT 1 FROM public.dashboard_members WHERE user_id = (SELECT auth.uid())));
CREATE POLICY dashboard_valores_update ON public.dashboard_valores
    FOR UPDATE TO authenticated
    USING (EXISTS (SELECT 1 FROM public.dashboard_members WHERE user_id = (SELECT auth.uid())))
    WITH CHECK (EXISTS (SELECT 1 FROM public.dashboard_members WHERE user_id = (SELECT auth.uid())));

CREATE POLICY dashboard_lotes_read ON public.dashboard_lotes
    FOR SELECT TO authenticated
    USING (EXISTS (SELECT 1 FROM public.dashboard_members WHERE user_id = (SELECT auth.uid())));
CREATE POLICY dashboard_lotes_insert ON public.dashboard_lotes
    FOR INSERT TO authenticated
    WITH CHECK (EXISTS (SELECT 1 FROM public.dashboard_members WHERE user_id = (SELECT auth.uid())));
CREATE POLICY dashboard_lotes_update ON public.dashboard_lotes
    FOR UPDATE TO authenticated
    USING (EXISTS (SELECT 1 FROM public.dashboard_members WHERE user_id = (SELECT auth.uid())))
    WITH CHECK (EXISTS (SELECT 1 FROM public.dashboard_members WHERE user_id = (SELECT auth.uid())));

-- Aplica o lote inteiro ou desfaz a transação caso outro editor altere um documento.
CREATE FUNCTION public.dashboard_commit(p_values jsonb, p_lote jsonb, p_undo_id text DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
    entry jsonb;
    current_data jsonb;
    old_lote jsonb;
    found_row boolean;
    doc_id text;
    lot_id text;
BEGIN
    IF NOT EXISTS (SELECT 1 FROM public.dashboard_members WHERE user_id = (SELECT auth.uid())) THEN
        RAISE EXCEPTION 'Acesso ao dashboard não autorizado.' USING ERRCODE = '42501';
    END IF;

    IF jsonb_typeof(p_values) IS DISTINCT FROM 'array'
        OR jsonb_typeof(p_lote) IS DISTINCT FROM 'object'
        OR jsonb_typeof(p_lote->'id') IS DISTINCT FROM 'string'
        OR jsonb_typeof(p_lote->'data') IS DISTINCT FROM 'object' THEN
        RAISE EXCEPTION 'Lote de alteração inválido.';
    END IF;
    lot_id := p_lote->>'id';
    IF lot_id = '' OR jsonb_array_length(p_values) = 0 OR p_undo_id = lot_id THEN
        RAISE EXCEPTION 'Lote de alteração inválido.';
    END IF;
    IF EXISTS (
        SELECT 1 FROM jsonb_array_elements(p_values) AS value(doc)
        WHERE jsonb_typeof(doc) IS DISTINCT FROM 'object'
            OR jsonb_typeof(doc->'id') IS DISTINCT FROM 'string'
            OR doc->>'id' = ''
            OR NOT (doc ? 'before')
            OR jsonb_typeof(doc->'before') NOT IN ('object', 'null')
            OR jsonb_typeof(doc->'data') IS DISTINCT FROM 'object'
    ) OR EXISTS (
        SELECT 1 FROM jsonb_array_elements(p_values) AS value(doc)
        GROUP BY doc->>'id' HAVING count(*) > 1
    ) THEN
        RAISE EXCEPTION 'Documentos de alteração inválidos.';
    END IF;

    IF p_undo_id IS NOT NULL THEN
        SELECT data INTO old_lote FROM public.dashboard_lotes
        WHERE id = p_undo_id FOR UPDATE;
        IF NOT FOUND OR old_lote->'desfeito' = 'true'::jsonb THEN
            RAISE EXCEPTION 'Alteração já desfeita ou indisponível.' USING ERRCODE = '40001';
        END IF;
    END IF;

    FOR entry IN SELECT doc FROM jsonb_array_elements(p_values) AS value(doc) ORDER BY doc->>'id'
    LOOP
        doc_id := entry->>'id';
        SELECT data INTO current_data FROM public.dashboard_valores WHERE id = doc_id FOR UPDATE;
        found_row := FOUND;
        IF found_row THEN
            IF current_data IS DISTINCT FROM entry->'before' THEN
                RAISE EXCEPTION 'O valor foi atualizado por outro usuário.' USING ERRCODE = '40001';
            END IF;
            UPDATE public.dashboard_valores SET data = entry->'data' WHERE id = doc_id;
        ELSE
            IF entry->'before' IS DISTINCT FROM 'null'::jsonb THEN
                RAISE EXCEPTION 'O valor foi atualizado por outro usuário.' USING ERRCODE = '40001';
            END IF;
            INSERT INTO public.dashboard_valores(id, data) VALUES (doc_id, entry->'data');
        END IF;
    END LOOP;

    INSERT INTO public.dashboard_lotes(id, data) VALUES (lot_id, p_lote->'data');
    IF p_undo_id IS NOT NULL THEN
        UPDATE public.dashboard_lotes
        SET data = jsonb_set(old_lote, '{desfeito}', 'true'::jsonb, true)
        WHERE id = p_undo_id;
    END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.dashboard_commit(jsonb, jsonb, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.dashboard_commit(jsonb, jsonb, text) TO authenticated;
