# 🔔 Notificações e lembretes de prazo — Guia de configuração

Este recurso tem partes que só você consegue fazer (SQL e Cron no Supabase, variáveis na
Vercel, ativar no celular). Siga na ordem.

## Como funciona

```
Tarefa criada ou alterada ──► gatilhos do banco ──► tabela notifications
                                                     (central do sino + fila de lembretes)

Supabase Cron (a cada minuto) ─► publica lembretes que chegaram na hora
                              └► se houver push pendente: chama a Vercel
                                 (/api/dispatch-due-notifications)

Webhook "tarefa nova" ─► Vercel (/api/notify-task-created)

Vercel ─► envia o Web Push só aos aparelhos do destinatário ─► Service Worker ─► aparelho
```

- **Tarefa nova:** todos recebem (na central e, se o aparelho estiver ativado, por push).
- **Lembretes:** 1 hora e 30 minutos antes do prazo, **somente para o responsável atual**.
  Não há lembrete para tarefa concluída, excluída ou cujo horário do lembrete já passou.
- Alterar o prazo ou o responsável cancela os lembretes pendentes e cria novos. Os que já
  chegaram continuam na central. Reabrir uma tarefa cria só os lembretes que ainda estão no futuro.
- Todos os prazos usam o horário de **Brasília** (America/Sao_Paulo).
- A central do sino guarda 30 dias (máximo 100 por pessoa) e funciona mesmo sem push ativado.

---

## 1. Rodar o SQL no Supabase (nesta ordem)

No **SQL Editor** do Supabase:

1. `sql/ADICIONAR_PUSH_NOTIFICATIONS.sql` — só se a tabela `push_subscriptions` ainda não existir.
2. `sql/ADICIONAR_LEMBRETES_NOTIFICACOES.sql` — cria a central, os lembretes, a identidade
   `users.auth_user_id`, o prazo `tasks.deadline_at` e **corrige as permissões** de
   `push_subscriptions` (antes, qualquer pessoa logada podia ver e apagar as inscrições de todos).
   Pode rodar mais de uma vez; não apaga dados.
3. Depois, o agendamento (passo 3 abaixo).

> ⚠️ O app local (`localhost`) e a Vercel usam o **mesmo** Supabase. Rode o SQL na hora de
> publicar o código novo (o app antigo continua funcionando, mas sem a central e os lembretes).

**Não rode de novo** `SUPABASE_SCHEMA_V2_CORRIGIDO.sql`: ele recria políticas públicas.

---

## 2. Variáveis de ambiente na Vercel

Em **Settings → Environment Variables** (ambiente **Production**), confira/adicione:

| Nome | Para que serve | Onde pegar |
|---|---|---|
| `VAPID_PUBLIC_KEY` | chave pública do push | `.env` local (a mesma que está em `src/services/pushNotifications.js`) |
| `VAPID_PRIVATE_KEY` | chave privada do push | `.env` local. **Segredo: nunca no Git nem no navegador** |
| `VAPID_SUBJECT` | `mailto:` de contato | livre |
| `SUPABASE_URL` | endereço do projeto | Supabase → Settings → API |
| `SUPABASE_SECRET_KEY` | chave de servidor | Supabase → Settings → API. **Segredo** |
| `WEBHOOK_SECRET` | protege o webhook de tarefa nova | `.env` local. **Segredo** |
| `CRON_SECRET` | protege o envio dos lembretes (**novo**) | invente um valor longo: `openssl rand -hex 32`. **Diferente do `WEBHOOK_SECRET`** |

Depois de salvar, faça um **Redeploy** (as variáveis só valem no deploy seguinte).

---

## 3. Agendar os lembretes (Supabase Cron)

O plano gratuito da Vercel só permite cron **uma vez por dia**. Por isso quem agenda é o
Supabase, que roda **a cada minuto**; a Vercel só envia os pushes.

1. No SQL Editor, guarde no **Vault** a URL e o segredo (use os SEUS valores; o segredo é o
   mesmo `CRON_SECRET` da Vercel). Os comandos estão comentados no passo 2 de
   `sql/AGENDAR_LEMBRETES_CRON.sql`.
2. Rode `sql/AGENDAR_LEMBRETES_CRON.sql`. Ele ativa `pg_cron` e `pg_net`, cria o job por
   minuto e a limpeza diária (30 dias / 100 por pessoa).

Nenhum valor secreto fica escrito nos arquivos do projeto.

---

## 4. Database Webhook de tarefa nova (já existe)

O webhook **`notify_task_created`** (tabela `tasks`, evento `Insert`, método `POST`) continua
necessário e **não deve ser duplicado**:

- **URL:** `https://SEU-DOMINIO.vercel.app/api/notify-task-created`
- **Cabeçalho:** `x-webhook-secret` com o mesmo valor de `WEBHOOK_SECRET` da Vercel.

Agora ele só dispara o envio; a notificação em si já foi criada pelo banco.

---

## 5. Ativar no celular / computador

1. **iPhone:** abra o TaskHub no **Safari**, toque em **Compartilhar → Adicionar à Tela de Início**
   e abra o TaskHub **pelo ícone** (iOS 16.4 ou mais novo). Em outros navegadores o iPhone não recebe push.
2. Toque no **sino 🔔** no topo e, no rodapé do painel, ligue **Notificações neste aparelho**
   e aceite a permissão.
3. Repita em cada aparelho (cada pessoa ativa o seu).

Dentro do iPhone, confira também **Ajustes → Notificações → TaskHub** (e, se usar o
WhatsApp/outros, o foco/Não perturbe do sistema).

> Depois desta atualização, reative o push uma vez em cada aparelho se o rodapé do painel
> mostrar "Desativadas". O app confere sozinho se o servidor ainda conhece o aparelho e
> regrava a inscrição quando preciso.

---

## 6. Conferir se está funcionando

**Lembretes agendados** (no SQL Editor, sem expor segredos):

```sql
select kind, scheduled_for, published_at, cancelled_at, push_processed_at
  from public.notifications
 where kind in ('deadline_60', 'deadline_30')
 order by scheduled_for desc limit 20;
```

**Cron rodando** (uma linha por minuto, `succeeded`):

```sql
select status, return_message, start_time
  from cron.job_run_details order by start_time desc limit 10;
```

**Chamadas à Vercel** (200 = ok; 401 = `CRON_SECRET` diferente do Vault; 500 = variável faltando):

```sql
select id, status_code, timed_out, error_msg, created, left(content, 200) as content
  from net._http_response order by created desc limit 10;
```

Não consulte nem compartilhe a coluna `headers` (pode conter segredos).

### Se algo não chegar, nesta ordem
1. **Central vazia / mensagem "Falta aplicar o SQL"** → rode o passo 1.
2. **Lembrete na central, mas sem push** → o aparelho está desativado no rodapé do painel, a
   permissão foi negada, ou (no iPhone) o app não foi aberto pelo ícone da Tela de Início.
3. **Nenhum lembrete criado** → a tarefa não tem prazo válido, já passou do horário do aviso,
   está concluída/excluída, ou o prazo é um texto antigo ("Hoje, 18:00"); edite o prazo.
4. **Cron sem execuções** → passo 3. **401 na Vercel** → `CRON_SECRET` diferente do Vault.
5. **Tarefa nova sem push** → webhook do Supabase (URL e `x-webhook-secret`) e variáveis da Vercel.

---

## O que já está pronto no código
- `manifest.json` e `sw.js` — instalável; recebe o push, atualiza o sino das abas abertas e abre a tarefa certa.
- `src/components/NotificationCenter.js` — central do sino.
- `src/services/pushNotifications.js` — ativa/desativa o push e confere o estado real (navegador + servidor).
- `api/notify-task-created.js`, `api/dispatch-due-notifications.js`, `api/_lib/push.js` — envio.
- `sql/ADICIONAR_LEMBRETES_NOTIFICACOES.sql`, `sql/AGENDAR_LEMBRETES_CRON.sql` — banco e agendamento.
