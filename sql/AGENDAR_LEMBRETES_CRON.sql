-- =============================================================================
-- AGENDAMENTO DOS LEMBRETES (Supabase Cron + pg_net)
--
-- Rode DEPOIS de sql/ADICIONAR_LEMBRETES_NOTIFICACOES.sql, no SQL Editor do Supabase.
-- Por que o Supabase e não o Vercel Cron? No plano Hobby da Vercel o cron só roda
-- 1 vez por dia. O Supabase Cron roda a cada minuto.
--
-- O que acontece a cada minuto:
--   1. publish_due_notifications() publica os lembretes que chegaram na hora
--      (eles já aparecem na central) e diz quantos pushes estão pendentes.
--   2. Só se houver push pendente, o banco chama a Vercel
--      (/api/dispatch-due-notifications) para enviar os pushes.
--
-- SEGREDOS: nada fica escrito neste arquivo. Guarde a URL e o segredo no Vault
-- (passo 2 abaixo) usando os SEUS valores. O mesmo segredo vai na Vercel como
-- variável CRON_SECRET (diferente do WEBHOOK_SECRET). Nunca cole os valores reais
-- neste arquivo nem em conversas.
-- =============================================================================

-- 1. EXTENSÕES ----------------------------------------------------------------
-- (Também dá para ativar em Integrations > Cron e Database > Extensions.)
CREATE EXTENSION IF NOT EXISTS pg_cron;
CREATE EXTENSION IF NOT EXISTS pg_net;

-- 2. SEGREDOS NO VAULT --------------------------------------------------------
-- Rode UMA vez, trocando os valores entre aspas pelos seus. Para trocar depois,
-- use vault.update_secret(...) ou apague o segredo antigo no painel (Vault).
--
--   select vault.create_secret(
--     'https://SEU-DOMINIO.vercel.app/api/dispatch-due-notifications',
--     'taskhub_dispatch_url',
--     'URL da função que envia os pushes'
--   );
--   select vault.create_secret(
--     'COLE_AQUI_UM_SEGREDO_LONGO_E_ALEATORIO',   -- o mesmo valor de CRON_SECRET na Vercel
--     'taskhub_cron_secret',
--     'Segredo do cron de lembretes'
--   );
--
-- Gerar um segredo: no terminal, `openssl rand -hex 32`.

-- 3. JOB POR MINUTO -----------------------------------------------------------
SELECT cron.unschedule('taskhub-lembretes')
 WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'taskhub-lembretes');

SELECT cron.schedule(
  'taskhub-lembretes',
  '* * * * *',
  $job$
    WITH pendentes AS (
      SELECT public.publish_due_notifications() AS qtd
    )
    SELECT net.http_post(
             url     := (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'taskhub_dispatch_url'),
             headers := jsonb_build_object(
                          'Content-Type', 'application/json',
                          'x-cron-secret', (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'taskhub_cron_secret')
                        ),
             body    := '{}'::jsonb,
             timeout_milliseconds := 8000
           )
      FROM pendentes
     WHERE qtd > 0;
  $job$
);

-- 4. LIMPEZA DIÁRIA (03:00 UTC = 00:00 em Brasília) ---------------------------
-- Apaga notificações com mais de 30 dias, mantém no máximo 100 por pessoa
-- e libera envios que ficaram travados.
SELECT cron.unschedule('taskhub-limpeza-notificacoes')
 WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'taskhub-limpeza-notificacoes');

SELECT cron.schedule(
  'taskhub-limpeza-notificacoes',
  '0 3 * * *',
  $job$ SELECT public.cleanup_notifications(); $job$
);

NOTIFY pgrst, 'reload schema';

-- =============================================================================
-- DIAGNÓSTICO (rode quando quiser; nenhuma consulta mostra headers nem segredos)
-- =============================================================================
-- Jobs cadastrados:
--   select jobid, jobname, schedule, active from cron.job where jobname like 'taskhub-%';
--
-- Últimas execuções do cron (deve haver uma por minuto, status 'succeeded'):
--   select jobid, status, return_message, start_time, end_time
--     from cron.job_run_details
--    order by start_time desc limit 10;
--
-- Últimas chamadas à Vercel (200 = ok; 401 = segredo diferente do CRON_SECRET):
--   select id, status_code, timed_out, error_msg, created, left(content, 200) as content
--     from net._http_response
--    order by created desc limit 10;
--
-- Fila: quantos lembretes agendados e quantos pushes pendentes:
--   select count(*) filter (where published_at is null and cancelled_at is null) as agendados,
--          count(*) filter (where published_at is not null and push_processed_at is null and cancelled_at is null) as push_pendente
--     from public.notifications;
--
-- Para pausar: select cron.unschedule('taskhub-lembretes');
