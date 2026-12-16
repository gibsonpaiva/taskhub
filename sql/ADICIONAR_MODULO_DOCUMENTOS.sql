-- =============================================================================
-- ABA "DOCUMENTOS": clientes e links (documentos / procedimentos)
--
-- Cria:
--   * document_clients  -> clientes da aba Documentos (cadastro próprio)
--   * document_links    -> links (SharePoint etc.) de cada cliente, tipo
--                          'documento' ou 'procedimento'
--   * audit_log.document_client_id / audit_log.document_link_id
--                       -> permitem mostrar essas ações na aba Histórico
--   * soft_delete_document_client / soft_delete_document_link
--                       -> exclusão "de leve" (preenche deleted_at)
--
-- Segurança: só usuários logados (authenticated) leem e alteram. Anônimo não vê nada.
-- Exclusão: nunca apaga linhas; só preenche deleted_at (mesmo padrão de soft_delete_task).
--
-- Execute no SQL Editor do Supabase. Pode rodar mais de uma vez.
-- Não altera nem apaga dados existentes. NÃO rode de novo o schema-base.
-- =============================================================================

-- 1. CLIENTES -----------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.document_clients (
  id            TEXT PRIMARY KEY,
  name          TEXT NOT NULL CHECK (btrim(name) <> ''),
  created_by_id TEXT REFERENCES public.users(id) ON DELETE SET NULL,
  updated_by_id TEXT REFERENCES public.users(id) ON DELETE SET NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at    TIMESTAMPTZ
);

-- Nome único entre os clientes ativos (ignora maiúsculas, minúsculas e espaços nas pontas).
CREATE UNIQUE INDEX IF NOT EXISTS uq_document_clients_name
  ON public.document_clients (lower(btrim(name)))
  WHERE deleted_at IS NULL;

-- 2. LINKS --------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.document_links (
  id            TEXT PRIMARY KEY,
  client_id     TEXT NOT NULL REFERENCES public.document_clients(id) ON DELETE RESTRICT,
  link_type     TEXT NOT NULL CHECK (link_type IN ('documento', 'procedimento')),
  title         TEXT NOT NULL CHECK (btrim(title) <> ''),
  description   TEXT,
  url           TEXT NOT NULL CHECK (url ~* '^https://[^[:space:]]+$'),
  created_by_id TEXT REFERENCES public.users(id) ON DELETE SET NULL,
  updated_by_id TEXT REFERENCES public.users(id) ON DELETE SET NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at    TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_document_links_client_type
  ON public.document_links (client_id, link_type)
  WHERE deleted_at IS NULL;

-- 3. HISTÓRICO ----------------------------------------------------------------
-- Colunas novas e opcionais. Os eventos de tarefa continuam iguais.
ALTER TABLE public.audit_log
  ADD COLUMN IF NOT EXISTS document_client_id TEXT REFERENCES public.document_clients(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS document_link_id   TEXT REFERENCES public.document_links(id)   ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_audit_document_client ON public.audit_log (document_client_id);
CREATE INDEX IF NOT EXISTS idx_audit_document_link   ON public.audit_log (document_link_id);

-- 4. SEGURANÇA (RLS) ----------------------------------------------------------
ALTER TABLE public.document_clients ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.document_links   ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.document_clients FROM anon;
REVOKE ALL ON public.document_links   FROM anon;
REVOKE DELETE ON public.document_clients FROM authenticated;
REVOKE DELETE ON public.document_links   FROM authenticated;
GRANT SELECT, INSERT, UPDATE ON public.document_clients TO authenticated;
GRANT SELECT, INSERT, UPDATE ON public.document_links   TO authenticated;

DROP POLICY IF EXISTS "document_clients_select" ON public.document_clients;
DROP POLICY IF EXISTS "document_clients_insert" ON public.document_clients;
DROP POLICY IF EXISTS "document_clients_update" ON public.document_clients;
CREATE POLICY "document_clients_select" ON public.document_clients
  FOR SELECT TO authenticated USING (deleted_at IS NULL);
CREATE POLICY "document_clients_insert" ON public.document_clients
  FOR INSERT TO authenticated WITH CHECK (deleted_at IS NULL);
CREATE POLICY "document_clients_update" ON public.document_clients
  FOR UPDATE TO authenticated USING (deleted_at IS NULL) WITH CHECK (deleted_at IS NULL);

DROP POLICY IF EXISTS "document_links_select" ON public.document_links;
DROP POLICY IF EXISTS "document_links_insert" ON public.document_links;
DROP POLICY IF EXISTS "document_links_update" ON public.document_links;
CREATE POLICY "document_links_select" ON public.document_links
  FOR SELECT TO authenticated USING (deleted_at IS NULL);
CREATE POLICY "document_links_insert" ON public.document_links
  FOR INSERT TO authenticated WITH CHECK (deleted_at IS NULL);
CREATE POLICY "document_links_update" ON public.document_links
  FOR UPDATE TO authenticated USING (deleted_at IS NULL) WITH CHECK (deleted_at IS NULL);

-- 5. EXCLUSÃO "DE LEVE" -------------------------------------------------------
-- Um UPDATE direto que preenche deleted_at é recusado pela RLS (a linha nova
-- ficaria escondida). Por isso a exclusão passa por funções SECURITY DEFINER.

-- Exclui um link. Devolve false se ele não existe ou já estava excluído.
CREATE OR REPLACE FUNCTION public.soft_delete_document_link(p_link_id text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_rows integer;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Não autenticado' USING ERRCODE = '42501';
  END IF;

  UPDATE public.document_links
     SET deleted_at = now(), updated_at = now()
   WHERE id = p_link_id AND deleted_at IS NULL;
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  RETURN v_rows > 0;
END;
$$;

-- Exclui o cliente e arquiva todos os links dele. Devolve quantos links foram
-- arquivados, ou -1 se o cliente não existe ou já estava excluído.
CREATE OR REPLACE FUNCTION public.soft_delete_document_client(p_client_id text)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_rows  integer;
  v_links integer;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Não autenticado' USING ERRCODE = '42501';
  END IF;

  UPDATE public.document_clients
     SET deleted_at = now(), updated_at = now()
   WHERE id = p_client_id AND deleted_at IS NULL;
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  IF v_rows = 0 THEN
    RETURN -1;
  END IF;

  UPDATE public.document_links
     SET deleted_at = now(), updated_at = now()
   WHERE client_id = p_client_id AND deleted_at IS NULL;
  GET DIAGNOSTICS v_links = ROW_COUNT;
  RETURN v_links;
END;
$$;

REVOKE ALL ON FUNCTION public.soft_delete_document_link(text)   FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.soft_delete_document_client(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.soft_delete_document_link(text)   TO authenticated;
GRANT EXECUTE ON FUNCTION public.soft_delete_document_client(text) TO authenticated;

-- Faz o PostgREST (API do Supabase) enxergar as tabelas e funções novas na hora.
NOTIFY pgrst, 'reload schema';
