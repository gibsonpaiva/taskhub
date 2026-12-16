-- =============================================================================
-- LEMBRETES DE PRAZO + CENTRAL DE NOTIFICAÇÕES
--
-- O que este script faz (tudo aditivo; pode rodar mais de uma vez):
--   1. users.auth_user_id          -> liga o perfil ao usuário do Supabase Auth
--   2. tasks.deadline_at           -> prazo como instante real (America/Sao_Paulo)
--      tasks.notification_revision -> muda quando prazo/responsável/status mudam
--   3. notifications               -> central de cada usuário + fila de lembretes
--   4. Triggers de agenda          -> criam/cancelam lembretes de 1h e 30min
--   5. Funções da fila (service_role) -> publicar, reivindicar e finalizar push
--   6. push_subscriptions          -> políticas por dono + RPCs seguras
--
-- NÃO rode de novo o schema-base (SUPABASE_SCHEMA_V2_CORRIGIDO.sql): ele recria
-- políticas públicas. Este arquivo é só o incremento.
--
-- Depois de rodar: siga sql/AGENDAR_LEMBRETES_CRON.sql (agendamento por minuto).
--
-- MATRIZ DE ACEITAÇÃO dos lembretes (hora civil de America/Sao_Paulo):
--   * Prazo a mais de 1h           -> cria deadline_60 e deadline_30
--   * Prazo entre 30min e 1h       -> cria só deadline_30
--   * Prazo a menos de 30min       -> não cria nenhum
--   * Prazo alterado               -> cancela pendentes, nova revisão, recria os futuros
--   * Responsável alterado         -> idem; o novo responsável recebe, o antigo não
--   * Tarefa concluída / excluída  -> cancela pendentes (os já publicados ficam na central)
--   * Tarefa reaberta              -> nova revisão e recria só os que ainda estão no futuro
--   * Mesmo lembrete nunca duplica -> UNIQUE (task_id, user_id, kind, task_revision)
-- =============================================================================


-- 1. IDENTIDADE: users.auth_user_id -------------------------------------------
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS auth_user_id uuid;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'users_auth_user_id_fkey') THEN
    ALTER TABLE public.users
      ADD CONSTRAINT users_auth_user_id_fkey
      FOREIGN KEY (auth_user_id) REFERENCES auth.users(id) ON DELETE SET NULL;
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS uq_users_auth_user_id
  ON public.users (auth_user_id) WHERE auth_user_id IS NOT NULL;

-- Preenche o vínculo só quando é 1 para 1 (um perfil e uma conta com o mesmo e-mail).
UPDATE public.users u
   SET auth_user_id = a.id
  FROM auth.users a
 WHERE u.auth_user_id IS NULL
   AND lower(btrim(u.email)) = lower(btrim(a.email))
   AND (SELECT count(*) FROM auth.users a2   WHERE lower(btrim(a2.email)) = lower(btrim(u.email))) = 1
   AND (SELECT count(*) FROM public.users u2 WHERE lower(btrim(u2.email)) = lower(btrim(u.email))) = 1
   AND NOT EXISTS (SELECT 1 FROM public.users u3 WHERE u3.auth_user_id = a.id);

-- Quem está logado agora (id do perfil em public.users). Usa o vínculo e, se ele ainda
-- não existir, o e-mail. É a base de todas as políticas abaixo.
CREATE OR REPLACE FUNCTION public.current_profile_id()
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(
    (SELECT u.id FROM public.users u WHERE u.auth_user_id = auth.uid() LIMIT 1),
    (SELECT u.id
       FROM public.users u
       JOIN auth.users a ON lower(btrim(a.email)) = lower(btrim(u.email))
      WHERE a.id = auth.uid()
        AND u.auth_user_id IS NULL
      LIMIT 1)
  );
$$;

-- O navegador não pode escolher a que conta um perfil pertence.
-- Para quem chama pela API (authenticated/anon): INSERT grava o próprio auth.uid()
-- e UPDATE preserva o valor que já estava. Só funções SECURITY DEFINER alteram o vínculo.
CREATE OR REPLACE FUNCTION public.users_protect_auth_link()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF current_user IN ('authenticated', 'anon') THEN
    IF TG_OP = 'INSERT' THEN
      NEW.auth_user_id := auth.uid();
    ELSE
      NEW.auth_user_id := OLD.auth_user_id;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_users_protect_auth_link ON public.users;
CREATE TRIGGER trg_users_protect_auth_link
  BEFORE INSERT OR UPDATE ON public.users
  FOR EACH ROW EXECUTE FUNCTION public.users_protect_auth_link();

-- Chamada pelo app depois do login: liga o perfil (achado pelo e-mail) à conta atual.
CREATE OR REPLACE FUNCTION public.link_current_profile()
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_email text;
  v_id    text;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Não autenticado' USING ERRCODE = '42501';
  END IF;

  SELECT id INTO v_id FROM public.users WHERE auth_user_id = auth.uid();
  IF v_id IS NOT NULL THEN
    RETURN v_id;
  END IF;

  SELECT lower(btrim(email)) INTO v_email FROM auth.users WHERE id = auth.uid();
  IF v_email IS NULL THEN
    RETURN NULL;
  END IF;

  UPDATE public.users
     SET auth_user_id = auth.uid()
   WHERE id = (
           SELECT id FROM public.users
            WHERE lower(btrim(email)) = v_email AND auth_user_id IS NULL
            LIMIT 1
         )
  RETURNING id INTO v_id;

  RETURN v_id;
END;
$$;

REVOKE ALL ON FUNCTION public.current_profile_id()  FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.link_current_profile() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.current_profile_id()   TO authenticated;
GRANT EXECUTE ON FUNCTION public.link_current_profile() TO authenticated;


-- 2. PRAZO COMO INSTANTE REAL -------------------------------------------------
ALTER TABLE public.tasks ADD COLUMN IF NOT EXISTS deadline_at timestamptz;
ALTER TABLE public.tasks ADD COLUMN IF NOT EXISTS notification_revision bigint NOT NULL DEFAULT 0;

-- Converte SOMENTE formatos conhecidos, lendo o texto como hora de Brasília:
--   AAAA-MM-DD   AAAA-MM-DDTHH:mm   DD/MM/AAAA   DD/MM/AAAA HH:mm
-- Data sem hora = 18:00. Qualquer outra coisa ("Hoje, 18:00") devolve NULL (legado).
CREATE OR REPLACE FUNCTION public.parse_legacy_deadline(p text)
RETURNS timestamptz
LANGUAGE plpgsql
STABLE
AS $$
DECLARE
  t text := btrim(coalesce(p, ''));
  m text[];
BEGIN
  IF t ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}$' THEN
    RETURN (replace(t, 'T', ' ')::timestamp) AT TIME ZONE 'America/Sao_Paulo';
  ELSIF t ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN
    RETURN ((t || ' 18:00')::timestamp) AT TIME ZONE 'America/Sao_Paulo';
  END IF;

  m := regexp_match(t, '^([0-9]{1,2})/([0-9]{1,2})/([0-9]{4})(?:\s+([0-9]{1,2}):([0-9]{2}))?$');
  IF m IS NOT NULL THEN
    RETURN make_timestamp(m[3]::int, m[2]::int, m[1]::int, COALESCE(m[4], '18')::int, COALESCE(m[5], '0')::int, 0)
           AT TIME ZONE 'America/Sao_Paulo';
  END IF;

  RETURN NULL;
EXCEPTION WHEN others THEN
  RETURN NULL; -- data impossível (ex.: 31/02/2026)
END;
$$;

UPDATE public.tasks
   SET deadline_at = public.parse_legacy_deadline(deadline)
 WHERE deadline_at IS NULL
   AND deadline IS NOT NULL
   AND btrim(deadline) <> ''
   AND public.parse_legacy_deadline(deadline) IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_tasks_deadline_at_open
  ON public.tasks (deadline_at)
  WHERE deleted_at IS NULL AND status <> 'Concluída';


-- 3. NOTIFICAÇÕES -------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.notifications (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id           text NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  task_id           text REFERENCES public.tasks(id) ON DELETE CASCADE,
  kind              text NOT NULL CHECK (kind IN ('task_created', 'deadline_60', 'deadline_30')),
  task_revision     bigint NOT NULL DEFAULT 0,
  title             text NOT NULL DEFAULT '',
  body              text NOT NULL DEFAULT '',
  scheduled_for     timestamptz NOT NULL DEFAULT now(),
  published_at      timestamptz,
  read_at           timestamptz,
  cancelled_at      timestamptz,
  push_claim_token  uuid,
  push_claimed_at   timestamptz,
  push_processed_at timestamptz,
  push_attempts     integer NOT NULL DEFAULT 0,
  last_error        text,
  created_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_notifications_task_user_kind_rev UNIQUE (task_id, user_id, kind, task_revision)
);

-- Fila de lembretes ainda não publicados
CREATE INDEX IF NOT EXISTS idx_notifications_queue
  ON public.notifications (scheduled_for)
  WHERE published_at IS NULL AND cancelled_at IS NULL;
-- Central do usuário
CREATE INDEX IF NOT EXISTS idx_notifications_center
  ON public.notifications (user_id, published_at DESC)
  WHERE published_at IS NOT NULL;
-- Não lidas (contador do sino)
CREATE INDEX IF NOT EXISTS idx_notifications_unread
  ON public.notifications (user_id, published_at DESC)
  WHERE read_at IS NULL AND published_at IS NOT NULL;
-- Push pendente de envio
CREATE INDEX IF NOT EXISTS idx_notifications_push_pending
  ON public.notifications (published_at)
  WHERE push_processed_at IS NULL AND cancelled_at IS NULL;

-- Segurança: cada pessoa lê só as próprias, e só pode marcar como lida pelas RPCs.
-- O navegador nunca insere nem apaga notificações.
ALTER TABLE public.notifications ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.notifications FROM anon, authenticated;
GRANT SELECT ON public.notifications TO authenticated;

DROP POLICY IF EXISTS "notifications_select_own" ON public.notifications;
CREATE POLICY "notifications_select_own" ON public.notifications
  FOR SELECT TO authenticated
  USING (
    user_id = (SELECT public.current_profile_id())
    AND published_at IS NOT NULL
    AND cancelled_at IS NULL
  );

CREATE OR REPLACE FUNCTION public.mark_notification_read(p_id uuid)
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
  UPDATE public.notifications
     SET read_at = COALESCE(read_at, now())
   WHERE id = p_id
     AND user_id = public.current_profile_id()
     AND published_at IS NOT NULL;
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  RETURN v_rows > 0;
END;
$$;

CREATE OR REPLACE FUNCTION public.mark_all_notifications_read()
RETURNS integer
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
  UPDATE public.notifications
     SET read_at = now()
   WHERE user_id = public.current_profile_id()
     AND read_at IS NULL
     AND published_at IS NOT NULL
     AND cancelled_at IS NULL;
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  RETURN v_rows;
END;
$$;

REVOKE ALL ON FUNCTION public.mark_notification_read(uuid)    FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.mark_all_notifications_read()   FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.mark_notification_read(uuid)  TO authenticated;
GRANT EXECUTE ON FUNCTION public.mark_all_notifications_read() TO authenticated;


-- 4. AGENDA DE LEMBRETES (triggers em tasks) ----------------------------------

-- Cria os lembretes futuros (1h e 30min) para o responsável atual, na revisão atual.
-- Só chamada por triggers/funções internas.
CREATE OR REPLACE FUNCTION public.schedule_task_reminders(t public.tasks)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_hhmm text;
BEGIN
  IF t.deleted_at IS NOT NULL
     OR t.status = 'Concluída'
     OR t.deadline_at IS NULL
     OR t.assigned_to_id IS NULL THEN
    RETURN;
  END IF;

  v_hhmm := to_char(t.deadline_at AT TIME ZONE 'America/Sao_Paulo', 'HH24:MI');

  IF t.deadline_at - interval '1 hour' > now() THEN
    INSERT INTO public.notifications (user_id, task_id, kind, task_revision, title, body, scheduled_for)
    VALUES (
      t.assigned_to_id, t.id, 'deadline_60', t.notification_revision,
      'Prazo em 1 hora: ' || t.code,
      '“' || t.title || '” vence às ' || v_hhmm,
      t.deadline_at - interval '1 hour'
    )
    ON CONFLICT DO NOTHING;
  END IF;

  IF t.deadline_at - interval '30 minutes' > now() THEN
    INSERT INTO public.notifications (user_id, task_id, kind, task_revision, title, body, scheduled_for)
    VALUES (
      t.assigned_to_id, t.id, 'deadline_30', t.notification_revision,
      'Prazo em 30 minutos: ' || t.code,
      '“' || t.title || '” vence às ' || v_hhmm,
      t.deadline_at - interval '30 minutes'
    )
    ON CONFLICT DO NOTHING;
  END IF;
END;
$$;

-- BEFORE: valida o prazo e decide se a revisão de notificações muda.
CREATE OR REPLACE FUNCTION public.tasks_before_write()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    -- Clientes antigos mandam só o texto: deriva deadline_at dele.
    IF NEW.deadline_at IS NULL AND NEW.deadline IS NOT NULL AND btrim(NEW.deadline) <> '' THEN
      NEW.deadline_at := public.parse_legacy_deadline(NEW.deadline);
    END IF;
    IF NEW.deadline_at IS NULL THEN
      RAISE EXCEPTION 'O prazo (data e hora) é obrigatório.' USING ERRCODE = '23514';
    END IF;
    NEW.notification_revision := 0;
    RETURN NEW;
  END IF;

  -- UPDATE: o texto mudou e o instante não -> cliente antigo; recalcula a partir do texto.
  IF NEW.deadline IS DISTINCT FROM OLD.deadline
     AND NEW.deadline_at IS NOT DISTINCT FROM OLD.deadline_at THEN
    NEW.deadline_at := public.parse_legacy_deadline(NEW.deadline);
  END IF;

  -- Mudar o prazo exige um prazo válido. Editar outros campos de tarefa legada continua livre.
  IF (NEW.deadline_at IS DISTINCT FROM OLD.deadline_at OR NEW.deadline IS DISTINCT FROM OLD.deadline)
     AND NEW.deadline_at IS NULL THEN
    RAISE EXCEPTION 'O prazo (data e hora) é obrigatório.' USING ERRCODE = '23514';
  END IF;

  IF NEW.assigned_to_id IS DISTINCT FROM OLD.assigned_to_id
     OR NEW.deadline_at IS DISTINCT FROM OLD.deadline_at
     OR NEW.deleted_at  IS DISTINCT FROM OLD.deleted_at
     OR (OLD.status = 'Concluída') IS DISTINCT FROM (NEW.status = 'Concluída') THEN
    NEW.notification_revision := OLD.notification_revision + 1;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_tasks_before_write ON public.tasks;
CREATE TRIGGER trg_tasks_before_write
  BEFORE INSERT OR UPDATE ON public.tasks
  FOR EACH ROW EXECUTE FUNCTION public.tasks_before_write();

-- AFTER: cria "tarefa nova" para todos e agenda/cancela lembretes.
CREATE OR REPLACE FUNCTION public.tasks_after_write()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_creator text;
BEGIN
  IF TG_OP = 'INSERT' THEN
    SELECT name INTO v_creator FROM public.users WHERE id = NEW.created_by_id;

    -- Tarefa nova continua avisando TODOS (e entra na central de cada um).
    INSERT INTO public.notifications
      (user_id, task_id, kind, task_revision, title, body, scheduled_for, published_at)
    SELECT u.id, NEW.id, 'task_created', 0,
           'Nova Tarefa: ' || NEW.title,
           'de ' || COALESCE(v_creator, 'Alguém') || ' · ' || NEW.code,
           now(), now()
      FROM public.users u
    ON CONFLICT DO NOTHING;

    PERFORM public.schedule_task_reminders(NEW);
    RETURN NEW;
  END IF;

  -- UPDATE: a revisão mudou (prazo, responsável, conclusão/reabertura, exclusão).
  IF NEW.notification_revision IS DISTINCT FROM OLD.notification_revision THEN
    UPDATE public.notifications
       SET cancelled_at = now()
     WHERE task_id = NEW.id
       AND kind IN ('deadline_60', 'deadline_30')
       AND published_at IS NULL
       AND cancelled_at IS NULL;

    PERFORM public.schedule_task_reminders(NEW);
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_tasks_after_insert ON public.tasks;
CREATE TRIGGER trg_tasks_after_insert
  AFTER INSERT ON public.tasks
  FOR EACH ROW EXECUTE FUNCTION public.tasks_after_write();

-- WHEN é avaliado depois do trigger BEFORE, então vale também quando o BEFORE
-- recalculou deadline_at a partir do texto (clientes antigos).
DROP TRIGGER IF EXISTS trg_tasks_after_update ON public.tasks;
CREATE TRIGGER trg_tasks_after_update
  AFTER UPDATE ON public.tasks
  FOR EACH ROW
  WHEN (OLD.notification_revision IS DISTINCT FROM NEW.notification_revision)
  EXECUTE FUNCTION public.tasks_after_write();

REVOKE ALL ON FUNCTION public.schedule_task_reminders(public.tasks) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.tasks_after_write()                    FROM PUBLIC, anon, authenticated;

-- Tarefas abertas que já existem e têm prazo futuro passam a ter lembretes.
DO $$
DECLARE
  r public.tasks;
BEGIN
  FOR r IN
    SELECT * FROM public.tasks
     WHERE deleted_at IS NULL
       AND status <> 'Concluída'
       AND deadline_at IS NOT NULL
       AND deadline_at > now() + interval '30 minutes'
  LOOP
    PERFORM public.schedule_task_reminders(r);
  END LOOP;
END $$;


-- 5. FILA DE ENVIO (só service_role / pg_cron) --------------------------------

-- Publica os lembretes que chegaram na hora. Antes, cancela os que ficaram obsoletos.
-- Devolve quantas notificações ainda precisam de push.
CREATE OR REPLACE FUNCTION public.publish_due_notifications()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_pending integer;
BEGIN
  UPDATE public.notifications n
     SET cancelled_at = now()
    FROM public.tasks t
   WHERE n.task_id = t.id
     AND n.kind IN ('deadline_60', 'deadline_30')
     AND n.published_at IS NULL
     AND n.cancelled_at IS NULL
     AND n.scheduled_for <= now()
     AND (
          t.deleted_at IS NOT NULL
       OR t.status = 'Concluída'
       OR t.assigned_to_id IS DISTINCT FROM n.user_id
       OR t.notification_revision <> n.task_revision
       OR t.deadline_at IS NULL
       OR t.deadline_at <= now()
       -- "1 hora" atrasada demais (cron parado): já passou da hora do aviso de 30 min
       OR (n.kind = 'deadline_60' AND t.deadline_at - interval '30 minutes' <= now())
     );

  UPDATE public.notifications
     SET published_at = now()
   WHERE kind IN ('deadline_60', 'deadline_30')
     AND published_at IS NULL
     AND cancelled_at IS NULL
     AND scheduled_for <= now();

  SELECT count(*) INTO v_pending
    FROM public.notifications
   WHERE published_at IS NOT NULL
     AND cancelled_at IS NULL
     AND push_processed_at IS NULL
     AND push_attempts < 3
     AND (push_claimed_at IS NULL OR push_claimed_at < now() - interval '2 minutes');

  RETURN v_pending;
END;
$$;

-- Reivindica um lote para enviar o push. FOR UPDATE SKIP LOCKED + "lease" de 2 minutos:
-- duas execuções ao mesmo tempo nunca pegam a mesma notificação.
CREATE OR REPLACE FUNCTION public.claim_push_notifications(
  p_limit   integer DEFAULT 50,
  p_kinds   text[]  DEFAULT NULL,
  p_task_id text    DEFAULT NULL
)
RETURNS TABLE (
  notification_id uuid,
  recipient_id    text,
  out_task_id     text,
  out_kind        text,
  out_revision    bigint,
  out_title       text,
  out_body        text,
  out_token       uuid,
  task_code       text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_token uuid := gen_random_uuid();
BEGIN
  -- Lembretes que viraram obsoletos depois de publicados (reatribuição, conclusão...): não enviar.
  UPDATE public.notifications n
     SET push_processed_at = now(),
         last_error = 'obsoleta'
    FROM public.tasks t
   WHERE n.task_id = t.id
     AND n.kind IN ('deadline_60', 'deadline_30')
     AND n.published_at IS NOT NULL
     AND n.push_processed_at IS NULL
     AND n.cancelled_at IS NULL
     AND (
          t.deleted_at IS NOT NULL
       OR t.status = 'Concluída'
       OR t.assigned_to_id IS DISTINCT FROM n.user_id
       OR t.notification_revision <> n.task_revision
     );

  RETURN QUERY
  WITH picked AS (
    SELECT n.id
      FROM public.notifications n
     WHERE n.published_at IS NOT NULL
       AND n.cancelled_at IS NULL
       AND n.push_processed_at IS NULL
       AND n.push_attempts < 3
       AND (n.push_claimed_at IS NULL OR n.push_claimed_at < now() - interval '2 minutes')
       AND (p_kinds IS NULL OR n.kind = ANY (p_kinds))
       AND (p_task_id IS NULL OR n.task_id = p_task_id)
     ORDER BY n.published_at
     LIMIT LEAST(GREATEST(COALESCE(p_limit, 50), 1), 200)
     FOR UPDATE SKIP LOCKED
  ),
  upd AS (
    UPDATE public.notifications n
       SET push_claim_token = v_token,
           push_claimed_at  = now(),
           push_attempts    = n.push_attempts + 1
      FROM picked
     WHERE n.id = picked.id
    RETURNING n.id, n.user_id, n.task_id, n.kind, n.task_revision, n.title, n.body, n.push_claim_token
  )
  SELECT upd.id, upd.user_id, upd.task_id, upd.kind, upd.task_revision,
         upd.title, upd.body, upd.push_claim_token, t.code
    FROM upd
    LEFT JOIN public.tasks t ON t.id = upd.task_id;
END;
$$;

-- Fecha o envio. ok=true encerra. ok=false libera para nova tentativa (até 3).
CREATE OR REPLACE FUNCTION public.finish_push_notification(
  p_id    uuid,
  p_token uuid,
  p_ok    boolean,
  p_error text DEFAULT NULL
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_rows integer;
BEGIN
  UPDATE public.notifications
     SET push_processed_at = CASE WHEN p_ok OR push_attempts >= 3 THEN now() ELSE NULL END,
         push_claimed_at   = CASE WHEN p_ok OR push_attempts >= 3 THEN push_claimed_at ELSE NULL END,
         push_claim_token  = NULL,
         last_error        = CASE WHEN p_ok THEN NULL ELSE left(coalesce(p_error, 'falha'), 200) END
   WHERE id = p_id
     AND push_claim_token = p_token;
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  RETURN v_rows > 0;
END;
$$;

-- Limpeza: 30 dias, no máximo 100 por usuário, e libera claims abandonados.
CREATE OR REPLACE FUNCTION public.cleanup_notifications()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_total integer := 0;
  v_rows  integer;
BEGIN
  DELETE FROM public.notifications
   WHERE (published_at IS NOT NULL AND published_at < now() - interval '30 days')
      OR (cancelled_at IS NOT NULL AND cancelled_at < now() - interval '7 days');
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  v_total := v_total + v_rows;

  DELETE FROM public.notifications n
   USING (
     SELECT id
       FROM (
         SELECT id, row_number() OVER (PARTITION BY user_id ORDER BY published_at DESC) AS rn
           FROM public.notifications
          WHERE published_at IS NOT NULL AND cancelled_at IS NULL
       ) ranked
      WHERE rn > 100
   ) excedentes
   WHERE n.id = excedentes.id;
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  v_total := v_total + v_rows;

  UPDATE public.notifications
     SET push_claim_token = NULL, push_claimed_at = NULL
   WHERE push_processed_at IS NULL
     AND push_claimed_at IS NOT NULL
     AND push_claimed_at < now() - interval '10 minutes';

  RETURN v_total;
END;
$$;

REVOKE ALL ON FUNCTION public.publish_due_notifications()                               FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.claim_push_notifications(integer, text[], text)           FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.finish_push_notification(uuid, uuid, boolean, text)       FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cleanup_notifications()                                   FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.publish_due_notifications()                            TO service_role;
GRANT EXECUTE ON FUNCTION public.claim_push_notifications(integer, text[], text)        TO service_role;
GRANT EXECUTE ON FUNCTION public.finish_push_notification(uuid, uuid, boolean, text)    TO service_role;
GRANT EXECUTE ON FUNCTION public.cleanup_notifications()                                TO service_role;


-- 6. INSCRIÇÕES PUSH: cada pessoa só mexe nas próprias -----------------------
-- Antes, as políticas usavam USING (true): qualquer usuário logado lia, alterava e
-- apagava as inscrições de todos. Agora valem só as do próprio perfil.
DROP POLICY IF EXISTS "push_subscriptions_insert_own" ON public.push_subscriptions;
DROP POLICY IF EXISTS "push_subscriptions_update_own" ON public.push_subscriptions;
DROP POLICY IF EXISTS "push_subscriptions_delete_own" ON public.push_subscriptions;
DROP POLICY IF EXISTS "push_subscriptions_select_own" ON public.push_subscriptions;

CREATE POLICY "push_subscriptions_select_own" ON public.push_subscriptions
  FOR SELECT TO authenticated
  USING (user_id = (SELECT public.current_profile_id()));
CREATE POLICY "push_subscriptions_insert_own" ON public.push_subscriptions
  FOR INSERT TO authenticated
  WITH CHECK (user_id = (SELECT public.current_profile_id()));
CREATE POLICY "push_subscriptions_update_own" ON public.push_subscriptions
  FOR UPDATE TO authenticated
  USING (user_id = (SELECT public.current_profile_id()))
  WITH CHECK (user_id = (SELECT public.current_profile_id()));
CREATE POLICY "push_subscriptions_delete_own" ON public.push_subscriptions
  FOR DELETE TO authenticated
  USING (user_id = (SELECT public.current_profile_id()));

-- Registra o aparelho para quem está logado. O usuário vem de auth.uid(), nunca do navegador.
-- Se o mesmo aparelho já estava ligado a outra pessoa (aparelho compartilhado), transfere.
CREATE OR REPLACE FUNCTION public.register_push_subscription(
  p_endpoint   text,
  p_p256dh     text,
  p_auth       text,
  p_user_agent text DEFAULT NULL
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user text := public.current_profile_id();
BEGIN
  IF auth.uid() IS NULL OR v_user IS NULL THEN
    RAISE EXCEPTION 'Não autenticado' USING ERRCODE = '42501';
  END IF;
  IF coalesce(p_endpoint, '') = '' OR coalesce(p_p256dh, '') = '' OR coalesce(p_auth, '') = '' THEN
    RAISE EXCEPTION 'Inscrição inválida' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.push_subscriptions (user_id, endpoint, p256dh, auth, user_agent)
  VALUES (v_user, p_endpoint, p_p256dh, p_auth, left(p_user_agent, 400))
  ON CONFLICT (endpoint) DO UPDATE
    SET user_id    = EXCLUDED.user_id,
        p256dh     = EXCLUDED.p256dh,
        auth       = EXCLUDED.auth,
        user_agent = EXCLUDED.user_agent;

  RETURN true;
END;
$$;

-- Remove a inscrição do aparelho, só se for do usuário atual.
CREATE OR REPLACE FUNCTION public.unregister_push_subscription(p_endpoint text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user text := public.current_profile_id();
  v_rows integer;
BEGIN
  IF auth.uid() IS NULL OR v_user IS NULL THEN
    RAISE EXCEPTION 'Não autenticado' USING ERRCODE = '42501';
  END IF;
  DELETE FROM public.push_subscriptions WHERE endpoint = p_endpoint AND user_id = v_user;
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  RETURN v_rows > 0;
END;
$$;

REVOKE ALL ON FUNCTION public.register_push_subscription(text, text, text, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.unregister_push_subscription(text)               FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.register_push_subscription(text, text, text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.unregister_push_subscription(text)                 TO authenticated;

-- Faz a API do Supabase enxergar as tabelas e funções novas na hora.
NOTIFY pgrst, 'reload schema';
