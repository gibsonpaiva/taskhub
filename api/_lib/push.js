// =============================================================================
// ENVIO DE PUSH (módulo compartilhado das funções da Vercel)
// A pasta começa com "_" para a Vercel NÃO tratar este arquivo como uma rota.
// Nunca registre endpoints, chaves ou segredos em logs ou respostas.
// =============================================================================

const crypto = require('crypto');
const webpush = require('web-push');
const { createClient } = require('@supabase/supabase-js');

// Compara segredos sem vazar informação pelo tempo de resposta.
function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false;
  const ha = crypto.createHash('sha256').update(a).digest();
  const hb = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(ha, hb);
}

// Lê e valida as variáveis de ambiente. Devolve { error } se faltar algo.
function setup() {
  const { VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT, SUPABASE_URL, SUPABASE_SECRET_KEY } = process.env;
  if (!VAPID_PUBLIC_KEY || !VAPID_PRIVATE_KEY || !SUPABASE_URL || !SUPABASE_SECRET_KEY) {
    console.error('Variáveis de ambiente de push não configuradas na Vercel.');
    return { error: 'Configuração incompleta no servidor' };
  }
  webpush.setVapidDetails(VAPID_SUBJECT || 'mailto:contato@taskhub.app', VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY);
  const admin = createClient(SUPABASE_URL, SUPABASE_SECRET_KEY, { auth: { persistSession: false } });
  return { admin };
}

// A migração dos lembretes ainda não foi aplicada? (função inexistente no banco)
function isMissingFunction(error) {
  const code = error && error.code;
  return code === 'PGRST202' || code === '42883' || code === 'PGRST205';
}

// Todas as inscrições de um usuário (ou de todos, se userId for null), paginando.
async function fetchSubscriptions(admin, userId) {
  const pageSize = 1000;
  const all = [];
  for (let from = 0; ; from += pageSize) {
    let query = admin
      .from('push_subscriptions')
      .select('id, endpoint, p256dh, auth')
      .order('id', { ascending: true })
      .range(from, from + pageSize - 1);
    if (userId) query = query.eq('user_id', userId);
    const { data, error } = await query;
    if (error) throw error;
    all.push(...(data || []));
    if (!data || data.length < pageSize) break;
  }
  return all;
}

// Envia um payload para uma lista de inscrições. 404/410 = aparelho expirou: remove do banco.
async function sendToSubscriptions(admin, subscriptions, payload, options = {}) {
  const body = JSON.stringify(payload);
  const result = { total: subscriptions.length, sent: 0, failed: 0, removed: 0, lastStatus: null };

  await Promise.all(
    subscriptions.map(async (sub) => {
      try {
        await webpush.sendNotification(
          { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
          body,
          options
        );
        result.sent += 1;
      } catch (err) {
        if (err.statusCode === 404 || err.statusCode === 410) {
          await admin.from('push_subscriptions').delete().eq('id', sub.id);
          result.removed += 1;
        } else {
          result.failed += 1;
          result.lastStatus = err.statusCode || 'erro';
          // Só o código HTTP vai para o log; o endpoint é um identificador sensível.
          console.error('Falha ao enviar push. Status:', err.statusCode || 'desconhecido');
        }
      }
    })
  );
  return result;
}

// Monta o conteúdo do push a partir de uma notificação reivindicada.
function buildPayload(item) {
  const taskId = item.out_task_id;
  const rev = item.out_revision;
  let tag = `task-${taskId}`;
  if (item.out_kind === 'task_created') tag = `task-${taskId}-created`;
  else if (item.out_kind === 'deadline_60') tag = `task-${taskId}-60-r${rev}`;
  else if (item.out_kind === 'deadline_30') tag = `task-${taskId}-30-r${rev}`;

  const query = new URLSearchParams();
  if (taskId) query.set('task', taskId);
  query.set('n', item.notification_id);

  return {
    title: item.out_title,
    body: item.out_body,
    taskId,
    notificationId: item.notification_id,
    kind: item.out_kind,
    url: `/?${query.toString()}`,
    tag,
  };
}

// Envia as notificações reivindicadas (cada uma só para os aparelhos do destinatário)
// e fecha cada uma no banco. Falha total = libera para nova tentativa (até 3).
async function processClaimed(admin, items) {
  const summary = { processed: 0, sent: 0, failed: 0, removed: 0, retry: 0 };
  const subsCache = new Map();

  for (let i = 0; i < items.length; i += 10) {
    const chunk = items.slice(i, i + 10);
    await Promise.all(
      chunk.map(async (item) => {
        let ok = true;
        let error = null;
        try {
          if (!subsCache.has(item.recipient_id)) {
            subsCache.set(item.recipient_id, await fetchSubscriptions(admin, item.recipient_id));
          }
          const subs = subsCache.get(item.recipient_id);
          const isReminder = item.out_kind !== 'task_created';
          const r = await sendToSubscriptions(admin, subs, buildPayload(item), {
            TTL: isReminder ? 900 : 86400, // lembrete velho (15 min) não serve mais
            urgency: 'high',
          });
          summary.sent += r.sent;
          summary.failed += r.failed;
          summary.removed += r.removed;
          // Havia aparelhos válidos e nenhum aceitou: tenta de novo mais tarde.
          if (r.total - r.removed > 0 && r.sent === 0) {
            ok = false;
            error = `nenhum aparelho aceitou (status ${r.lastStatus || '?'})`;
          }
        } catch (err) {
          ok = false;
          error = 'erro ao buscar inscrições';
          console.error('Erro ao processar notificação:', err && err.message);
        }

        const { error: finishError } = await admin.rpc('finish_push_notification', {
          p_id: item.notification_id,
          p_token: item.out_token,
          p_ok: ok,
          p_error: error,
        });
        if (finishError) console.error('Erro ao fechar notificação:', finishError.code || finishError.message);

        summary.processed += 1;
        if (!ok) summary.retry += 1;
      })
    );
  }
  return summary;
}

module.exports = { safeEqual, setup, isMissingFunction, fetchSubscriptions, sendToSubscriptions, buildPayload, processClaimed };
