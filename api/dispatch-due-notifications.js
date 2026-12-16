// =============================================================================
// FUNÇÃO SERVERLESS (Vercel) — envia os pushes de lembrete de prazo
// Chamada a cada minuto pelo Supabase Cron (pg_cron + pg_net), SOMENTE quando há
// push pendente. Veja sql/AGENDAR_LEMBRETES_CRON.sql.
//
// A publicação dos lembretes (e o que aparece na central) acontece no banco.
// Aqui só reivindicamos um lote, enviamos aos aparelhos do destinatário e fechamos.
// =============================================================================

const { safeEqual, setup, processClaimed } = require('./_lib/push');

const BATCH = 50;
const MAX_BATCHES = 4;
const BUDGET_MS = 7000; // sobra folga para o tempo máximo da função

module.exports = async (req, res) => {
  if (req.method !== 'POST') {
    res.status(405).json({ error: 'Método não permitido' });
    return;
  }

  // Segredo próprio do cron (CRON_SECRET), separado do WEBHOOK_SECRET.
  if (!safeEqual(req.headers['x-cron-secret'], process.env.CRON_SECRET)) {
    res.status(401).json({ error: 'Não autorizado' });
    return;
  }

  const config = setup();
  if (config.error) {
    res.status(500).json({ error: config.error });
    return;
  }
  const { admin } = config;

  const started = Date.now();
  const total = { processed: 0, sent: 0, failed: 0, removed: 0, retry: 0 };

  for (let i = 0; i < MAX_BATCHES && Date.now() - started < BUDGET_MS; i += 1) {
    const { data: claimed, error } = await admin.rpc('claim_push_notifications', { p_limit: BATCH });
    if (error) {
      console.error('Erro ao reivindicar notificações:', error.code || error.message);
      res.status(500).json({ error: 'Erro ao preparar as notificações', ...total });
      return;
    }
    const items = claimed || [];
    if (items.length === 0) break;

    const summary = await processClaimed(admin, items);
    Object.keys(total).forEach((k) => {
      total[k] += summary[k];
    });
    if (items.length < BATCH) break;
  }

  res.status(200).json({ ok: true, ...total });
};
