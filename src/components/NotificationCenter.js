// =============================================================================
// CENTRAL DE NOTIFICAÇÕES (painel aberto pelo sino)
// Mostra as notificações dos últimos 30 dias (até 100) da pessoa logada, com
// lidas/não lidas, e o controle de push DESTE aparelho no rodapé.
// =============================================================================
import { escapeHtml } from '../utils/markdown.js';
import { timeAgo } from '../utils/dateUtils.js';

const KIND = {
  task_created: { icon: 'clipboard-list', box: 'bg-blue-50 text-blue-600', label: 'Nova tarefa' },
  deadline_60: { icon: 'clock', box: 'bg-amber-50 text-amber-600', label: 'Prazo em 1 hora' },
  deadline_30: { icon: 'alarm-clock', box: 'bg-red-50 text-[#E52521]', label: 'Prazo em 30 minutos' },
};

function renderItem(n) {
  const kind = KIND[n.kind] || KIND.task_created;
  const unread = !n.read_at;
  return `
    <li>
      <button type="button" data-action="open-notification" data-notification-id="${escapeHtml(n.id)}" data-task-id="${escapeHtml(n.task_id || '')}"
              class="w-full text-left flex items-start gap-3 px-4 py-3 hover:bg-slate-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-slate-400 ${unread ? 'bg-white' : 'opacity-70'}">
        <span class="w-8 h-8 rounded-lg flex items-center justify-center shrink-0 ${kind.box}" aria-hidden="true">
          <i data-lucide="${kind.icon}" class="w-4 h-4"></i>
        </span>
        <span class="min-w-0 flex-1">
          <span class="block text-xs ${unread ? 'font-extrabold text-slate-900' : 'font-semibold text-slate-700'} break-words">${escapeHtml(n.title)}</span>
          <span class="block text-[11px] text-slate-500 break-words">${escapeHtml(n.body)}</span>
          <span class="block text-[10px] text-slate-400 mt-0.5">${escapeHtml(timeAgo(n.published_at))}</span>
        </span>
        ${unread ? '<span class="w-2 h-2 rounded-full bg-[#E52521] mt-1.5 shrink-0" title="Não lida" aria-label="Não lida"></span>' : ''}
      </button>
    </li>`;
}

// Controle de push do aparelho: ativado, desativado, bloqueado ou sem suporte.
function renderPushRow({ status, busy, iosHint }) {
  const row = (label, hint, control) => `
    <div class="flex items-center gap-3 px-4 py-3 border-t border-slate-100 bg-slate-50/70">
      <i data-lucide="smartphone" class="w-4 h-4 text-slate-400 shrink-0" aria-hidden="true"></i>
      <div class="min-w-0 flex-1">
        <p class="text-xs font-bold text-slate-800">${label}</p>
        <p class="text-[11px] text-slate-500">${hint}</p>
      </div>
      ${control}
    </div>`;

  if (status === 'unsupported') {
    return row(
      'Notificações neste aparelho',
      iosHint
        ? 'No iPhone, toque em Compartilhar e “Adicionar à Tela de Início”. Depois abra o TaskHub pelo ícone.'
        : 'Este navegador não suporta notificações push.',
      ''
    );
  }
  if (status === 'denied') {
    return row('Notificações neste aparelho', 'Bloqueadas. Libere nas configurações do navegador ou do sistema.', '');
  }
  const on = status === 'on';
  return row(
    'Notificações neste aparelho',
    on ? 'Ativadas. Você recebe avisos mesmo com o app fechado.' : 'Desativadas. Ative para receber avisos com o app fechado.',
    `<button type="button" data-action="toggle-push" role="switch" aria-checked="${on}" aria-label="Notificações neste aparelho" ${busy ? 'disabled' : ''}
            class="relative w-11 h-6 rounded-full shrink-0 transition-colors ${on ? 'bg-emerald-500' : 'bg-slate-300'} ${busy ? 'opacity-60 cursor-wait' : ''}">
       <span class="absolute top-0.5 left-0.5 w-5 h-5 rounded-full bg-white shadow transition-transform ${on ? 'translate-x-5' : ''}"></span>
     </button>`
  );
}

// `animate`: só anima na abertura; atualizações com o painel aberto não reanimam.
export function renderNotificationCenter({ items, loading, error, unreadCount, push, animate = true }) {
  let body;
  if (loading && items.length === 0) {
    body = '<p class="px-4 py-10 text-center text-xs text-slate-400" role="status">Carregando...</p>';
  } else if (error) {
    body = `<div class="px-4 py-8 text-center space-y-2" role="alert">
        <p class="text-xs text-slate-600">${escapeHtml(error)}</p>
        <button type="button" data-action="reload-notifications" class="text-xs font-bold text-blue-600 hover:underline">Tentar de novo</button>
      </div>`;
  } else if (items.length === 0) {
    body = `<div class="px-4 py-10 text-center text-xs text-slate-400">
        <i data-lucide="bell-off" class="w-5 h-5 mx-auto mb-2 text-slate-300" aria-hidden="true"></i>
        Nenhuma notificação nos últimos 30 dias.
      </div>`;
  } else {
    body = `<ul class="divide-y divide-slate-100">${items.map(renderItem).join('')}</ul>`;
  }

  return `
    <div class="notif-backdrop" data-action="close-notification-center"></div>
    <section class="notif-panel ${animate ? '' : 'no-anim'}" role="dialog" aria-label="Notificações">
      <header class="flex items-center gap-2 px-4 py-3 border-b border-slate-100">
        <h2 class="text-sm font-extrabold text-slate-900">Notificações</h2>
        ${unreadCount > 0 ? `<span class="font-mono text-[10px] px-1.5 rounded-full bg-[#E52521] text-white">${unreadCount > 99 ? '99+' : unreadCount}</span>` : ''}
        <button type="button" data-action="mark-all-notifications-read" ${unreadCount > 0 ? '' : 'disabled'}
                class="ml-auto text-[11px] font-bold ${unreadCount > 0 ? 'text-blue-600 hover:underline' : 'text-slate-300 cursor-default'}">Marcar todas como lidas</button>
        <button type="button" data-action="close-notification-center" aria-label="Fechar"
                class="w-7 h-7 rounded-full hover:bg-slate-100 text-slate-500 flex items-center justify-center">
          <i data-lucide="x" class="w-4 h-4"></i>
        </button>
      </header>
      <div class="notif-scroll">${body}</div>
      ${renderPushRow(push)}
    </section>`;
}
