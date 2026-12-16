// =============================================================================
// FUNÇÃO SERVERLESS (Vercel) — push de "tarefa nova"
// Chamada pelo Database Webhook do Supabase (INSERT em "tasks").
//
// Fluxo novo: o banco já criou uma notificação "task_created" para cada usuário
// (trigger). Esta função reivindica essas notificações e envia o push só para os
// aparelhos de cada destinatário. Se a migração ainda não foi aplicada, cai no
// comportamento antigo (envia para todas as inscrições).
// =============================================================================

const { safeEqual, setup, isMissingFunction, fetchSubscriptions, sendToSubscriptions, processClaimed } = require('./_lib/push');

module.exports = async (req, res) => {
  if (req.method !== 'POST') {
    res.status(405).json({ error: 'Método não permitido' });
    return;
  }

  // Segurança: só aceita chamadas que conhecem o segredo configurado no webhook do Supabase.
  if (!safeEqual(req.headers['x-webhook-secret'], process.env.WEBHOOK_SECRET)) {
    res.status(401).json({ error: 'Não autorizado' });
    return;
  }

  const config = setup();
  if (config.error) {
    res.status(500).json({ error: config.error });
    return;
  }
  const { admin } = config;

  const body = req.body || {};
  const record = body.record || body; // aceita tanto o formato do webhook quanto uma chamada manual de teste
  if (!record || !record.id) {
    res.status(400).json({ error: 'Payload sem a tarefa criada (record)' });
    return;
  }

  // Caminho novo: notificações individuais já criadas pelo banco.
  const { data: claimed, error: claimError } = await admin.rpc('claim_push_notifications', {
    p_limit: 200,
    p_kinds: ['task_created'],
    p_task_id: record.id,
  });

  if (!claimError) {
    const items = claimed || [];
    if (items.length === 0) {
      // Já foi enviada por outra execução (ou nenhum usuário): nada a fazer.
      res.status(200).json({ ok: true, processed: 0 });
      return;
    }
    const summary = await processClaimed(admin, items);
    const allFailed = summary.sent === 0 && summary.failed > 0;
    res.status(allFailed ? 502 : 200).json({ ok: !allFailed, ...summary });
    return;
  }

  if (!isMissingFunction(claimError)) {
    console.error('Erro ao reivindicar notificações:', claimError.code || claimError.message);
    res.status(500).json({ error: 'Erro ao preparar as notificações' });
    return;
  }

  // ---- Compatibilidade: migração dos lembretes ainda não aplicada ----
  let creatorName = 'Alguém';
  if (record.created_by_id) {
    const { data: creator } = await admin.from('users').select('name').eq('id', record.created_by_id).maybeSingle();
    if (creator && creator.name) creatorName = creator.name;
  }

  let subscriptions;
  try {
    subscriptions = await fetchSubscriptions(admin, null);
  } catch (err) {
    console.error('Erro ao buscar inscrições push:', err && (err.code || err.message));
    res.status(500).json({ error: 'Erro ao buscar inscrições' });
    return;
  }

  const result = await sendToSubscriptions(
    admin,
    subscriptions,
    {
      title: `Nova Tarefa: ${record.title || ''}`.trim(),
      body: `de ${creatorName} · ${record.code || ''}`.trim(),
      taskId: record.id,
      url: `/?task=${record.id}`,
      tag: `task-${record.id}-created`,
    },
    { urgency: 'high' }
  );

  const allFailed = result.total > 0 && result.sent === 0 && result.failed > 0;
  res.status(allFailed ? 502 : 200).json({ ok: !allFailed, legacy: true, ...result });
};
