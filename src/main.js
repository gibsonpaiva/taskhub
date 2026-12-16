// =============================================================================
// TASKHUB — CONTROLADOR PRINCIPAL
// =============================================================================

import { db } from './services/dataServiceV2.js';
import { renderHeader } from './components/Header.js';
import { renderKanbanView, renderBoardContent } from './components/KanbanView.js';
import { renderAuditTimelineView, renderAuditList } from './components/AuditTimelineView.js';
import { renderTaskDetailModal } from './components/TaskDetailModal.js';
import { renderNewTaskModal } from './components/NewTaskModal.js';
import { renderDocumentsView, renderDocumentsContent } from './components/DocumentsView.js';
import { renderNotificationCenter } from './components/NotificationCenter.js';
import { renderDocumentClientModal, renderDocumentLinkModal } from './components/DocumentModal.js';
import { openLightboxFromLink } from './components/Lightbox.js';
import { mountLogin } from './components/LoginView.js';
import { getSessionUser, isRecoveryFlow, signOut } from './services/auth.js';
import { isPushSupported, isIosNotInstalled, registerServiceWorker, verifyPushState, enablePushNotifications, disablePushNotifications, detachPushOnLogout } from './services/pushNotifications.js';
import { escapeHtml } from './utils/markdown.js';
import { snapshotPositions, playFlip, pulseLanding, syncEmptyPlaceholder } from './utils/flip.js';
import { initMotion, syncPills, tabDirection, beginViewLeave, cancelViewLeave, playViewEnter } from './utils/motion.js';

const BLOCKED = 'Bloqueada / Aguardando';
const EMPTY_FILTERS = { search: '', quick: 'all', analyst: 'ALL', client: 'ALL' };

const uiState = {
  currentTab: 'kanban', // 'kanban' | 'audit' | 'documents'
  kanbanFilters: { ...EMPTY_FILTERS },
  kanbanViewMode: localStorage.getItem('taskhub_view_mode') || 'kanban', // 'kanban' | 'table'
  auditFilters: { userId: 'ALL', date: '', action: 'ALL', search: '' },
  activeModal: null, // null | 'task-detail' | 'new-task' | 'doc-client' | 'doc-link'
  selectedTaskId: null,
  documents: null, // { clients, links } da aba Documentos (última carga)
  documentsError: null,
  documentsFilters: { search: '' },
  openDocFolders: new Set(), // pastas abertas, chave "clientId:tipo"
  docModal: null, // contexto do modal de documentos: { clientId, linkType, linkId }
  toast: null,
  newTaskDraft: null, // { title } ao abrir o formulário completo a partir da inclusão rápida
  notifications: [], // central do sino (últimos 30 dias, até 100)
  notificationsLoading: false,
  notificationsError: null,
  unreadCount: 0,
  notificationCenterOpen: false,
  pushStatus: 'unknown', // 'unknown' | 'unsupported' | 'denied' | 'off' | 'on' (este aparelho)
  pushBusy: false,
};

let draggingTaskId = null;
let lastRenderedTab = null; // aba da última renderização (decide se há animação de troca)

// =============================================================================
// UTILITÁRIOS DE UI
// =============================================================================
const refreshIcons = () => window.lucide?.createIcons();

function showToast(message, type = 'success') {
  uiState.toast = { message, type };
  renderToast();
  setTimeout(() => {
    if (uiState.toast?.message === message) {
      uiState.toast = null;
      renderToast();
    }
  }, 3000);
}

function renderToast() {
  let el = document.getElementById('toast-container');
  if (!el) {
    el = document.createElement('div');
    el.id = 'toast-container';
    el.className = 'fixed bottom-5 right-5 z-[90] no-print';
    document.body.appendChild(el);
  }
  if (!uiState.toast) {
    el.innerHTML = '';
    return;
  }
  const isErr = uiState.toast.type === 'error';
  el.innerHTML = `
    <div class="toast flex items-center gap-2 px-4 py-2.5 rounded-xl shadow-floating text-xs font-bold text-white ${isErr ? 'bg-[#E52521]' : 'bg-slate-900'}">
      <span class="w-1.5 h-1.5 rounded-full ${isErr ? 'bg-white' : 'bg-emerald-400'}"></span>
      <span>${escapeHtml(uiState.toast.message)}</span>
    </div>`;
}

// =============================================================================
// RENDERIZAÇÃO
// =============================================================================
// Cartão de erro com botão "Tentar de novo" (usado quando a tela inicial não consegue carregar).
function renderErrorCard(root, title, message, { onRetry, onLogout } = {}) {
  root.innerHTML = `
    <div class="min-h-screen flex items-center justify-center p-6">
      <div class="max-w-sm bg-white rounded-2xl shadow-card p-6 text-center space-y-4">
        <p class="text-sm font-bold text-slate-900">${escapeHtml(title)}</p>
        <p class="text-xs text-slate-500">${escapeHtml(message)}</p>
        <div class="flex justify-center gap-2">
          <button id="error-retry" class="px-4 py-2 rounded-lg bg-slate-900 text-white text-xs font-bold">Tentar de novo</button>
          ${onLogout ? '<button id="error-logout" class="px-4 py-2 rounded-lg text-xs font-bold text-slate-600 hover:bg-slate-100">Sair</button>' : ''}
        </div>
      </div>
    </div>`;
  document.getElementById('error-retry').onclick = onRetry;
  if (onLogout) document.getElementById('error-logout').onclick = onLogout;
}

function renderModalOnly() {
  const modalRoot = document.getElementById('modal-root');
  if (!modalRoot) return renderApp();

  const currentUser = db.getCurrentUser();

  // Para tarefas, carregar do banco
  if (uiState.activeModal === 'task-detail' && uiState.selectedTaskId) {
    const taskId = uiState.selectedTaskId;
    db.getTaskById(taskId).then(task => {
      // A pessoa pode ter fechado o modal (ou aberto outra tarefa) enquanto a busca rodava.
      if (uiState.activeModal !== 'task-detail' || uiState.selectedTaskId !== taskId) return;

      if (!task) {
        showToast('Esta tarefa não existe mais.', 'error');
        closeModal();
        return;
      }
      
      const prevScroll = document.getElementById('modal-scroll')?.scrollTop ?? 0;
      const wasOpen = !!modalRoot.querySelector('.modal-backdrop:not(.closing)');

      modalRoot.innerHTML = renderTaskDetailModal({ task, users: db.users, currentUser });

      if (wasOpen) {
        modalRoot.querySelector('.modal-backdrop')?.classList.add('no-anim');
        const scroller = document.getElementById('modal-scroll');
        if (scroller) scroller.scrollTop = prevScroll;
      }

      refreshIcons();
      setupModalListeners();
    }).catch(err => {
      console.error(err);
      showToast(err.message || 'Não foi possível abrir a tarefa.', 'error');
      closeModal();
    });
  } else if (uiState.activeModal === 'doc-client' || uiState.activeModal === 'doc-link') {
    const wasOpen = !!modalRoot.querySelector('.modal-backdrop:not(.closing)');
    const ctx = uiState.docModal || {};
    const docs = uiState.documents || { clients: [], links: [] };
    const client = docs.clients.find((c) => c.id === ctx.clientId) || null;

    if (uiState.activeModal === 'doc-client') {
      modalRoot.innerHTML = renderDocumentClientModal({ client });
    } else {
      const link = ctx.linkId ? docs.links.find((l) => l.id === ctx.linkId) || null : null;
      if (!client || (ctx.linkId && !link)) {
        showToast('Este item não existe mais.', 'error');
        closeModal();
        return;
      }
      modalRoot.innerHTML = renderDocumentLinkModal({ link, client, typeLabel: ctx.linkType === 'procedimento' ? 'procedimento' : 'documento' });
    }

    if (wasOpen) modalRoot.querySelector('.modal-backdrop')?.classList.add('no-anim');
    else modalRoot.querySelector('input')?.focus();
    refreshIcons();
  } else if (uiState.activeModal === 'new-task') {
    const prevScroll = document.getElementById('modal-scroll')?.scrollTop ?? 0;
    const wasOpen = !!modalRoot.querySelector('.modal-backdrop:not(.closing)');

    modalRoot.innerHTML = renderNewTaskModal({ users: db.users, currentUser, defaults: uiState.newTaskDraft || {} });

    if (wasOpen) {
      modalRoot.querySelector('.modal-backdrop')?.classList.add('no-anim');
      const scroller = document.getElementById('modal-scroll');
      if (scroller) scroller.scrollTop = prevScroll;
    }

    refreshIcons();
    setupModalListeners();
  } else {
    modalRoot.innerHTML = '';
  }
}

function closeModal() {
  const finish = () => {
    uiState.activeModal = null;
    uiState.selectedTaskId = null;
    uiState.docModal = null;
    uiState.newTaskDraft = null;
    renderModalOnly();
  };
  const backdrop = document.querySelector('#modal-root .modal-backdrop');
  if (backdrop) {
    backdrop.classList.add('closing');
    setTimeout(finish, 150);
  } else {
    finish();
  }
}

function openModal(name, taskId = null) {
  uiState.activeModal = name;
  uiState.selectedTaskId = taskId;
  renderModalOnly();
}

// Retorna a Promise para quem precisar esperar o DOM terminar de atualizar
// (ex.: animação de troca de coluna). Nunca rejeita: falhas viram aviso na tela.
async function renderApp({ skipModal = false } = {}) {
  const root = document.getElementById('app');
  if (!root) return;

  const currentUser = db.getCurrentUser();
  if (!currentUser) {
    root.innerHTML = `<p class="p-10 text-sm text-slate-500">Carregando usuários...</p>`;
    return;
  }

  try {
    const tasks = await db.getTasks();
    const state = { 
      currentUser, 
      users: db.users, 
      tasks,
      settings: {} 
    };

    // Se estiver na aba audit, carregar também o histórico
    if (uiState.currentTab === 'audit') {
      const auditData = await db.getAuditHistory(uiState.auditFilters);
      state.auditLog = auditData;
    }

    // Aba Documentos: erro de carga (ex.: SQL ainda não aplicado) aparece dentro da própria aba.
    if (uiState.currentTab === 'documents') {
      try {
        uiState.documents = await db.getDocumentsWorkspace();
        uiState.documentsError = null;
      } catch (err) {
        console.error(err);
        uiState.documentsError = err.message || 'Erro desconhecido.';
      }
    }

    if (!document.getElementById('main-view-content')) {
      root.innerHTML = `
        <div id="header-root"></div>
        <main id="main-view-content" class="max-w-[1600px] mx-auto w-full px-4 sm:px-6 py-5"></main>
        <div id="modal-root"></div>`;
    }

    document.getElementById('header-root').innerHTML = renderHeader({ currentTab: uiState.currentTab, state, currentUser, unreadCount: uiState.unreadCount, notificationCenterOpen: uiState.notificationCenterOpen });

    let content;
    if (uiState.currentTab === 'audit') {
      content = renderAuditTimelineView({ state, filters: uiState.auditFilters });
    } else if (uiState.currentTab === 'documents') {
      content = renderDocumentsView({
        documents: uiState.documents,
        error: uiState.documentsError,
        filters: uiState.documentsFilters,
        openKeys: uiState.openDocFolders,
      });
    } else {
      content = renderKanbanView({ state, currentUser, filters: uiState.kanbanFilters, viewMode: uiState.kanbanViewMode });
    }
    const mainEl = document.getElementById('main-view-content');
    mainEl.innerHTML = content;
    if (lastRenderedTab && lastRenderedTab !== uiState.currentTab) {
      playViewEnter(mainEl, tabDirection(lastRenderedTab, uiState.currentTab));
    }
    lastRenderedTab = uiState.currentTab;
    syncPills();

    if (skipModal) refreshIcons();
    else renderModalOnly();
    refreshIcons(); // sempre redesenha os ícones (antes faltavam quando não havia modal aberto)
    renderToast();
  } catch (err) {
    console.error(err);
    cancelViewLeave(document.getElementById('main-view-content'));
    if (document.getElementById('main-view-content')) {
      showToast(err.message || 'Não foi possível atualizar a tela.', 'error');
    } else {
      // Primeira carga falhou: não há tela para manter, então oferece tentar de novo.
      renderErrorCard(root, 'Não foi possível carregar os dados', err.message || 'Erro desconhecido.', {
        onRetry: () => renderApp(),
        onLogout: logout,
      });
    }
  }
}

// =============================================================================
// CENTRAL DE NOTIFICAÇÕES (sino)
// =============================================================================
function ensureNotificationRoot() {
  let root = document.getElementById('notification-root');
  if (!root) {
    root = document.createElement('div');
    root.id = 'notification-root';
    root.className = 'no-print';
    document.body.appendChild(root);
  }
  return root;
}

// Desenha (ou limpa) o painel. Só anima na abertura; atualizações com o painel aberto não reanimam.
function renderNotificationRoot() {
  const root = ensureNotificationRoot();
  if (!uiState.notificationCenterOpen) {
    root.innerHTML = '';
    return;
  }
  const wasOpen = !!root.querySelector('.notif-panel');
  const prevScroll = root.querySelector('.notif-scroll')?.scrollTop ?? 0;
  root.innerHTML = renderNotificationCenter({
    items: uiState.notifications,
    loading: uiState.notificationsLoading,
    error: uiState.notificationsError,
    unreadCount: uiState.unreadCount,
    push: {
      status: uiState.pushStatus === 'unknown' ? 'off' : uiState.pushStatus,
      busy: uiState.pushBusy || uiState.pushStatus === 'unknown',
      iosHint: isIosNotInstalled(),
    },
    animate: !wasOpen,
  });
  const scroller = root.querySelector('.notif-scroll');
  if (scroller) scroller.scrollTop = prevScroll;
  refreshIcons();
}

// Atualiza o contador e o estado do sino sem redesenhar o cabeçalho.
function updateBell() {
  const n = uiState.unreadCount;
  const badge = document.getElementById('notif-badge');
  if (badge) {
    badge.textContent = n > 99 ? '99+' : String(n);
    badge.classList.toggle('hidden', n === 0);
  }
  const btn = document.querySelector('[data-action="toggle-notification-center"]');
  if (btn) {
    btn.setAttribute('aria-expanded', String(uiState.notificationCenterOpen));
    btn.setAttribute('aria-label', n > 0 ? `Notificações (${n} não lidas)` : 'Notificações');
    btn.classList.toggle('bg-slate-100', uiState.notificationCenterOpen);
  }
}

// Com o painel aberto busca a lista; fechado, só o contador (mais leve).
// `silent`: falhas da busca automática não incomodam enquanto o painel está fechado.
async function refreshNotifications({ silent = false } = {}) {
  try {
    if (uiState.notificationCenterOpen) {
      uiState.notificationsLoading = uiState.notifications.length === 0;
      const items = await db.getNotifications();
      uiState.notifications = items;
      uiState.unreadCount = Math.min(items.filter((n) => !n.read_at).length, 100);
    } else {
      uiState.unreadCount = await db.getUnreadNotificationCount();
    }
    uiState.notificationsError = null;
  } catch (err) {
    if (!silent || uiState.notificationCenterOpen) uiState.notificationsError = err.message || 'Não foi possível carregar as notificações.';
  } finally {
    uiState.notificationsLoading = false;
    updateBell();
    if (uiState.notificationCenterOpen) renderNotificationRoot();
  }
}

function closeNotificationCenter() {
  if (!uiState.notificationCenterOpen) return;
  uiState.notificationCenterOpen = false;
  updateBell();
  const root = ensureNotificationRoot();
  if (root.firstChild) {
    root.classList.add('notif-closing');
    setTimeout(() => {
      root.classList.remove('notif-closing');
      if (!uiState.notificationCenterOpen) root.innerHTML = '';
    }, 150);
  }
}

// Estado real do push NESTE aparelho (navegador + servidor). Reinscreve sozinho se o servidor perdeu a linha.
async function refreshPushState() {
  try {
    const result = await verifyPushState(db.getCurrentUser());
    uiState.pushStatus = result.status;
  } catch (err) {
    console.error(err);
    uiState.pushStatus = 'off';
  }
  if (uiState.notificationCenterOpen) renderNotificationRoot();
}

let notificationPollTimer = null;
function startNotificationPolling() {
  if (notificationPollTimer) return;
  // Contador atualizado a cada minuto e quando a pessoa volta para a aba.
  notificationPollTimer = setInterval(() => {
    if (!document.hidden) refreshNotifications({ silent: true });
  }, 60000);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) refreshNotifications({ silent: true });
  });
  // O Service Worker avisa quando chega um push ou quando a inscrição muda.
  navigator.serviceWorker?.addEventListener('message', (event) => {
    const type = event.data?.type;
    if (type === 'push-received') refreshNotifications({ silent: true });
    else if (type === 'push-subscription-change') refreshPushState();
  });
}

// Busca em Documentos: redesenha só as caixas, a partir dos dados já carregados.
function renderDocumentsOnly() {
  const el = document.getElementById('documents-content');
  if (!el) return;
  el.innerHTML = renderDocumentsContent({
    documents: uiState.documents,
    error: uiState.documentsError,
    filters: uiState.documentsFilters,
    openKeys: uiState.openDocFolders,
  });
  refreshIcons();
}

function openDocModal(name, ctx = {}) {
  uiState.docModal = ctx;
  openModal(name);
}

// Atualiza apenas a lista (quadro/histórico), mantendo o foco do campo de busca.
async function renderListOnly() {
  const currentUser = db.getCurrentUser();

  try {
    if (uiState.currentTab === 'audit') {
      const [auditData, tasks] = await Promise.all([db.getAuditHistory(uiState.auditFilters), db.getTasks()]);
      const state = { users: db.users, tasks, auditLog: auditData };
      const el = document.getElementById('audit-list');
      if (el) el.innerHTML = renderAuditList({ state, filters: uiState.auditFilters });
      refreshIcons();
    } else {
      const tasks = await db.getTasks();
      const state = { currentUser, users: db.users, tasks };
      const el = document.getElementById('board-content');
      if (el) {
        el.innerHTML = renderBoardContent({ state, currentUser, filters: uiState.kanbanFilters, viewMode: uiState.kanbanViewMode });
      }
      refreshIcons();
    }
  } catch (err) {
    console.error(err);
    showToast(err.message || 'Não foi possível atualizar a lista.', 'error');
  }
}

// =============================================================================
// ANEXOS (arquivo, arrastar ou colar print)
// =============================================================================
async function processAndUploadFile(file, taskId) {
  showToast('Enviando anexo...');
  const dataUrl = await new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.readAsDataURL(file);
  });

  const res = await db.uploadFile(dataUrl, file.name);
  if (!res.success) return showToast(res.error || 'Erro ao anexar arquivo', 'error');

  try {
    await db.addAttachment(taskId, {
      fileName: file.name,
      url: res.url,
      size: `${Math.round(file.size / 1024)} KB`,
      storagePath: res.storagePath,
      mimeType: res.mimeType,
    });
  } catch (err) {
    console.error(err);
    return showToast(err.message || 'Erro ao anexar arquivo', 'error');
  }
  showToast(`"${file.name}" anexado`);
  if (uiState.selectedTaskId === taskId) renderModalOnly();
}

function setupModalListeners() {
  const dropzone = document.getElementById('dropzone-attachments');
  const fileInput = document.getElementById('file-input-modal');
  if (!dropzone || !fileInput) return;

  dropzone.onclick = () => fileInput.click();
  fileInput.onchange = (e) => {
    const file = e.target.files?.[0];
    if (file && uiState.selectedTaskId) processAndUploadFile(file, uiState.selectedTaskId);
  };
  dropzone.ondragover = (e) => {
    e.preventDefault();
    dropzone.classList.add('drag-over');
  };
  dropzone.ondragleave = () => dropzone.classList.remove('drag-over');
  dropzone.ondrop = (e) => {
    e.preventDefault();
    dropzone.classList.remove('drag-over');
    const file = e.dataTransfer.files?.[0];
    if (file && uiState.selectedTaskId) processAndUploadFile(file, uiState.selectedTaskId);
  };
}

// Colar print (Ctrl+V / Cmd+V) com o modal da tarefa aberto
window.addEventListener('paste', (e) => {
  if (uiState.activeModal !== 'task-detail' || !uiState.selectedTaskId) return;
  const item = [...(e.clipboardData?.items || [])].find((i) => i.type.startsWith('image'));
  const file = item?.getAsFile();
  if (!file) return;
  e.preventDefault();
  const renamed = new File([file], `print_tela_${Date.now()}.png`, { type: file.type });
  processAndUploadFile(renamed, uiState.selectedTaskId);
});

// =============================================================================
// AÇÕES
// =============================================================================
async function changeStatus(taskId, status, reason = '') {
  const before = snapshotPositions();
  try {
    const task = await db.updateTaskStatus(taskId, status, reason);
    if (task) showToast(`${task.code}: ${status}`);
  } catch (err) {
    console.error(err);
    showToast(err.message || 'Não foi possível alterar o status.', 'error');
  }
  // Redesenha sempre: se falhou, o quadro volta ao estado real (o card arrastado deixa de aparecer na coluna errada).
  await renderApp();
  playFlip(before);
  pulseLanding(taskId);
}

const actions = {
  'go-tab'(el) {
    const next = el.dataset.tab;
    if (next !== uiState.currentTab) {
      // A tela atual já começa a sair enquanto os dados da nova aba carregam.
      beginViewLeave(document.getElementById('main-view-content'), tabDirection(uiState.currentTab, next));
    }
    uiState.currentTab = next;
    renderApp();
  },

  'set-quick-filter'(el) {
    uiState.kanbanFilters.quick = el.dataset.filter;
    renderApp({ skipModal: true });
  },

  'set-view-mode'(el) {
    uiState.kanbanViewMode = el.dataset.mode;
    localStorage.setItem('taskhub_view_mode', el.dataset.mode);
    renderApp({ skipModal: true });
  },

  'open-new-task-modal'() {
    // Se já havia um título digitado na inclusão rápida, leva para o formulário.
    const typed = document.getElementById('quick-add-input')?.value.trim() || '';
    uiState.newTaskDraft = typed ? { title: typed } : null;
    openModal('new-task');
    document.getElementById('new-task-title')?.focus();
  },

  'open-task-detail'(el) {
    if (el.dataset.taskId) openModal('task-detail', el.dataset.taskId);
  },

  'close-modal': closeModal,

  // --- Documentos ---------------------------------------------------------
  // Abre/fecha a pasta direto no DOM (sem redesenhar), para a animação rodar.
  'toggle-doc-folder'(el) {
    const folder = el.closest('.doc-folder');
    const panel = folder?.querySelector('.doc-folder__panel');
    if (!folder || !panel) return;
    const open = folder.dataset.open !== 'true';
    folder.dataset.open = String(open);
    el.setAttribute('aria-expanded', String(open));
    if (open) {
      panel.removeAttribute('inert');
      uiState.openDocFolders.add(el.dataset.key);
    } else {
      panel.setAttribute('inert', '');
      uiState.openDocFolders.delete(el.dataset.key);
    }
  },

  'open-doc-client-form'() {
    openDocModal('doc-client');
  },

  'edit-doc-client'(el) {
    openDocModal('doc-client', { clientId: el.dataset.clientId });
  },

  async 'delete-doc-client'(el) {
    const docs = uiState.documents;
    const client = docs?.clients.find((c) => c.id === el.dataset.clientId);
    if (!client) return;
    const count = docs.links.filter((l) => l.clientId === client.id).length;
    const warning = count
      ? `Excluir o cliente "${client.name}"? Os ${count} link${count === 1 ? '' : 's'} dele (documentos e procedimentos) também serão excluídos.`
      : `Excluir o cliente "${client.name}"?`;
    if (!confirm(warning)) return;
    await db.deleteDocumentClient(client.id, client.name);
    ['documento', 'procedimento'].forEach((t) => uiState.openDocFolders.delete(`${client.id}:${t}`));
    showToast('Cliente excluído');
    renderApp({ skipModal: true });
  },

  'add-doc-link'(el) {
    uiState.openDocFolders.add(`${el.dataset.clientId}:${el.dataset.type}`);
    openDocModal('doc-link', { clientId: el.dataset.clientId, linkType: el.dataset.type });
  },

  'edit-doc-link'(el) {
    const link = uiState.documents?.links.find((l) => l.id === el.dataset.linkId);
    if (!link) return;
    openDocModal('doc-link', { clientId: link.clientId, linkType: link.linkType, linkId: link.id });
  },

  async 'delete-doc-link'(el) {
    const docs = uiState.documents;
    const link = docs?.links.find((l) => l.id === el.dataset.linkId);
    if (!link) return;
    if (!confirm(`Excluir o link "${link.title}"?`)) return;
    const client = docs.clients.find((c) => c.id === link.clientId);
    await db.deleteDocumentLink(link, client?.name || '');
    showToast('Link excluído');
    renderApp({ skipModal: true });
  },

  'clear-doc-search'() {
    uiState.documentsFilters.search = '';
    const input = document.getElementById('documents-search-input');
    if (input) input.value = '';
    renderDocumentsOnly();
  },

  'reload-documents'() {
    renderApp({ skipModal: true });
  },

  logout,

  // --- Central de notificações ---------------------------------------------
  async 'toggle-notification-center'() {
    if (uiState.notificationCenterOpen) return closeNotificationCenter();
    uiState.notificationCenterOpen = true;
    uiState.notificationsLoading = true;
    renderNotificationRoot();
    updateBell();
    refreshPushState(); // em paralelo: confere o estado real deste aparelho
    await refreshNotifications();
  },

  'close-notification-center'() {
    closeNotificationCenter();
  },

  'reload-notifications'() {
    return refreshNotifications();
  },

  // Clicar numa notificação marca como lida e abre a tarefa.
  'open-notification'(el) {
    const id = el.dataset.notificationId;
    const taskId = el.dataset.taskId;
    const item = uiState.notifications.find((n) => n.id === id);
    if (item && !item.read_at) {
      item.read_at = new Date().toISOString();
      uiState.unreadCount = Math.max(0, uiState.unreadCount - 1);
      updateBell();
      db.markNotificationRead(id).catch((err) => console.error(err));
    }
    closeNotificationCenter();
    if (taskId) openModal('task-detail', taskId);
  },

  async 'mark-all-notifications-read'() {
    await db.markAllNotificationsRead();
    const now = new Date().toISOString();
    uiState.notifications.forEach((n) => {
      if (!n.read_at) n.read_at = now;
    });
    uiState.unreadCount = 0;
    updateBell();
    renderNotificationRoot();
  },

  // Liga/desliga o push SÓ deste aparelho (controle fica no rodapé da central).
  async 'toggle-push'() {
    if (uiState.pushBusy) return;
    if (!isPushSupported()) {
      showToast('Este navegador não suporta notificações push.', 'error');
      return;
    }
    uiState.pushBusy = true;
    renderNotificationRoot();
    try {
      if (uiState.pushStatus === 'on') {
        const result = await disablePushNotifications();
        if (result.ok) showToast('Notificações deste aparelho desativadas');
        else showToast(result.error || 'Não foi possível desativar as notificações', 'error');
      } else {
        const result = await enablePushNotifications(db.getCurrentUser());
        if (result.ok) showToast('Notificações ativadas! 🔔');
        else showToast(result.error || 'Não foi possível ativar notificações', 'error');
      }
    } catch (err) {
      console.error(err);
      showToast('Não foi possível alterar as notificações deste aparelho.', 'error');
    } finally {
      uiState.pushBusy = false;
      await refreshPushState();
    }
  },

  // Imagem anexada: abre em pop-up. Ctrl/⌘/Shift+clique mantém o comportamento normal de link (nova aba).
  'open-attachment'(el, e) {
    if (e.metaKey || e.ctrlKey || e.shiftKey) return;
    e.preventDefault();
    openLightboxFromLink(el);
  },

  async 'takeover-task'(el) {
    const task = await db.takeoverTask(el.dataset.taskId);
    if (task) showToast(`Você assumiu ${task.code}`);
    renderApp();
  },

  async 'set-status'(el) {
    await changeStatus(el.dataset.taskId, el.dataset.status);
  },

  async 'toggle-checklist-item'(el) {
    await db.toggleChecklistItem(el.dataset.taskId, el.dataset.checkId);
    renderApp();
  },

  async 'delete-attachment'(el) {
    if (!confirm('Excluir este anexo? O arquivo também será apagado do armazenamento e não poderá ser recuperado.')) return;
    const result = await db.deleteAttachment(el.dataset.taskId, el.dataset.attachmentId);
    if (!result.success) return showToast(result.error || 'Erro ao excluir anexo', 'error');
    showToast('Anexo excluído');
    renderApp();
  },

  async 'delete-checklist-item'(el) {
    await db.deleteChecklistItem(el.dataset.taskId, el.dataset.checkId);
    renderApp();
  },

  async 'delete-task-prompt'(el) {
    if (!confirm('Excluir esta tarefa? Esta ação não pode ser desfeita.')) return;
    await db.deleteTask(el.dataset.taskId);
    closeModal();
    showToast('Tarefa excluída');
    renderApp({ skipModal: true });
  },

  'reset-audit-filters'() {
    uiState.auditFilters = { userId: 'ALL', date: '', action: 'ALL', search: '' };
    renderApp({ skipModal: true });
  },
};

// =============================================================================
// EVENTOS GLOBAIS
// =============================================================================
function setupEventListeners() {
  // Cliques em [data-action]
  document.addEventListener('click', async (e) => {
    const el = e.target.closest('[data-action]');
    const handler = el && actions[el.dataset.action];
    if (!handler) return;
    try {
      await handler(el, e);
    } catch (err) {
      console.error(err);
      showToast(err.message || 'Algo deu errado. Tente de novo.', 'error');
      renderApp(); // volta a tela ao estado real do banco
    }
  });

  // Digitação: busca atualiza só a lista, sem perder o foco
  document.addEventListener('input', (e) => {
    if (e.target.id === 'kanban-search-input') {
      uiState.kanbanFilters.search = e.target.value;
      renderListOnly();
    } else if (e.target.id === 'audit-filter-search') {
      uiState.auditFilters.search = e.target.value;
      renderListOnly();
    } else if (e.target.id === 'documents-search-input') {
      uiState.documentsFilters.search = e.target.value;
      renderDocumentsOnly();
    }
  });

  // Campos que salvam ao mudar
  document.addEventListener('change', async (e) => {
    const t = e.target;

    if (t.id === 'filter-analyst-select') {
      uiState.kanbanFilters.analyst = t.value;
      return renderApp({ skipModal: true });
    }
    if (t.id === 'filter-client-select') {
      uiState.kanbanFilters.client = t.value;
      return renderApp({ skipModal: true });
    }
    if (t.id === 'audit-filter-user') {
      uiState.auditFilters.userId = t.value;
      return renderListOnly();
    }
    if (t.id === 'audit-filter-date') {
      uiState.auditFilters.date = t.value;
      return renderListOnly();
    }
    if (t.id === 'audit-filter-action') {
      uiState.auditFilters.action = t.value;
      return renderListOnly();
    }
    // Status no modal: "Bloqueada" pede o motivo antes de salvar
    if (t.id === 'modal-status-select') {
      const box = document.getElementById('modal-blocked-reason-container');
      if (t.value === BLOCKED) {
        box?.classList.remove('hidden');
        document.getElementById('modal-blocked-reason-input')?.focus();
        return;
      }
      box?.classList.add('hidden');
      return changeStatus(t.dataset.taskId, t.value);
    }
    if (t.id === 'modal-blocked-reason-input') {
      return changeStatus(t.dataset.taskId, BLOCKED, t.value);
    }

    // Edição direta dos campos da tarefa
    if (t.dataset.field && t.dataset.taskId) {
      let failed = false;
      try {
        await db.updateTaskField(t.dataset.taskId, t.dataset.field, t.value);
      } catch (err) {
        failed = true;
        console.error(err);
        showToast(err.message || 'Não foi possível salvar a alteração.', 'error');
      }
      // Troca de responsável muda botões do modal; os demais campos não.
      // Se falhou, redesenha também o modal para o campo voltar ao valor salvo.
      renderApp({ skipModal: !failed && t.dataset.field !== 'assignedToId' });
    }
  });

  // Formulários
  document.addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.target;
    const data = new FormData(form);

    try {
      if (form.id === 'form-quick-add') {
        const title = (data.get('title') || '').trim();
        if (!title) return;
        // O prazo (data e hora) é obrigatório: abre o formulário completo com o título já preenchido.
        uiState.newTaskDraft = { title };
        form.reset();
        openModal('new-task');
        document.getElementById('new-task-deadline')?.focus();
      } else if (form.id === 'form-new-task') {
        const checklist = (data.get('checklistLines') || '')
          .split('\n')
          .map((l) => l.trim())
          .filter(Boolean)
          .map((text, i) => ({ id: `chk-${Date.now()}-${i}`, text, done: false }));

        const deadline = (data.get('deadline') || '').trim();
        if (!deadline) {
          showToast('Informe o prazo (data e hora).', 'error');
          return;
        }

        const created = await db.createTask({
          title: data.get('title'),
          system: (data.get('system') || '').trim(),
          client: (data.get('client') || '').trim(),
          ticketNumber: (data.get('ticketNumber') || '').trim(),
          priority: data.get('priority'),
          deadline,
          assignedToId: data.get('assignedToId'),
          description: data.get('description'),
          checklist,
        });
        uiState.kanbanFilters = { ...EMPTY_FILTERS };
        closeModal();
        showToast(`${created.code} criada`);
        renderApp({ skipModal: true });
      } else if (form.id === 'form-doc-client') {
        const ctx = uiState.docModal || {};
        if (ctx.clientId) {
          await db.updateDocumentClient(ctx.clientId, data.get('name'));
          showToast('Cliente atualizado');
        } else {
          await db.createDocumentClient(data.get('name'));
          uiState.documentsFilters.search = ''; // garante que o cliente novo apareça
          showToast('Cliente cadastrado');
        }
        closeModal();
        renderApp({ skipModal: true });
      } else if (form.id === 'form-doc-link') {
        const ctx = uiState.docModal || {};
        const fields = { title: data.get('title'), url: data.get('url'), description: data.get('description') };
        if (ctx.linkId) {
          await db.updateDocumentLink(ctx.linkId, fields);
          showToast('Link atualizado');
        } else {
          await db.createDocumentLink({ clientId: ctx.clientId, linkType: ctx.linkType, ...fields });
          uiState.openDocFolders.add(`${ctx.clientId}:${ctx.linkType}`);
          showToast('Link adicionado');
        }
        closeModal();
        renderApp({ skipModal: true });
      } else if (form.id === 'form-add-checklist-item') {
        const text = data.get('checkText');
        if (!text) return;
        await db.addChecklistItem(form.dataset.taskId, text);
        renderApp();
        document.getElementById('checklist-add-input')?.focus(); // permite adicionar vários em sequência
      } else if (form.id === 'form-add-comment') {
        const text = data.get('commentText');
        if (!text) return;
        await db.addComment(form.dataset.taskId, text);
        renderModalOnly();
      }
    } catch (err) {
      console.error('Erro ao salvar:', err);
      showToast(err.message || 'Não foi possível salvar. Tente de novo.', 'error');
    }
  });

  // Atalhos de teclado
  document.addEventListener('keydown', (e) => {
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName);

    if (e.key === 'Escape' && uiState.notificationCenterOpen) return closeNotificationCenter();
    if (e.key === 'Escape' && uiState.activeModal) return closeModal();

    // ⌘/Ctrl + Enter envia o comentário
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && e.target.name === 'commentText') {
      e.preventDefault();
      return e.target.form?.requestSubmit();
    }

    if (typing || uiState.activeModal || uiState.currentTab !== 'kanban' || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === 'n') {
      e.preventDefault();
      document.getElementById('quick-add-input')?.focus();
    } else if (e.key === '/') {
      e.preventDefault();
      document.getElementById('kanban-search-input')?.focus();
    }
  });

  // Arrastar cards entre colunas, com reordenação em tempo real (estilo Trello)
  const clearDropTargets = () => document.querySelectorAll('.drop-target').forEach((c) => c.classList.remove('drop-target'));

  let dragOrigin = null; // { parent, nextSibling } — para devolver o card ao lugar se o arrasto for cancelado
  let dropHandled = false; // true assim que um 'drop' válido é processado (evita o dragend desfazer o preview)
  let lastOverKey = ''; // evita reordenar o DOM a cada pixel do mouse; só age quando o alvo muda

  document.addEventListener('dragstart', (e) => {
    const card = e.target.closest?.('.task-card');
    if (!card) return;
    draggingTaskId = card.dataset.taskId;
    dropHandled = false;
    lastOverKey = '';
    // `status` é a coluna de onde o card saiu, lida do DOM. Não consulta o banco, pois dragover dispara dezenas de vezes por segundo.
    dragOrigin = {
      parent: card.parentElement,
      nextSibling: card.nextElementSibling,
      status: card.closest('[data-column-status]')?.dataset.columnStatus ?? null,
    };

    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', draggingTaskId);

    // Imagem de arrasto "levantada": um clone estilizado segue o cursor;
    // o card original (dimmed) permanece no lugar até a reordenação ao vivo o mover.
    const rect = card.getBoundingClientRect();
    const ghost = card.cloneNode(true);
    ghost.classList.add('drag-ghost');
    ghost.style.position = 'fixed';
    ghost.style.top = '-9999px';
    ghost.style.left = '-9999px';
    ghost.style.width = `${rect.width}px`;
    ghost.style.pointerEvents = 'none';
    document.body.appendChild(ghost);
    e.dataTransfer.setDragImage(ghost, e.clientX - rect.left, e.clientY - rect.top);
    setTimeout(() => ghost.remove(), 0);

    requestAnimationFrame(() => card.classList.add('dragging'));
  });

  document.addEventListener('dragend', () => {
    if (!dropHandled && dragOrigin) {
      // Arrasto cancelado (Esc, soltou fora de uma coluna válida): devolve o card ao lugar original.
      const card = document.querySelector(`.task-card[data-task-id="${draggingTaskId}"]`);
      if (card) {
        const before = snapshotPositions();
        const prevList = card.parentElement;
        dragOrigin.parent.insertBefore(card, dragOrigin.nextSibling);
        playFlip(before);
        syncEmptyPlaceholder(dragOrigin.parent);
        if (prevList !== dragOrigin.parent) syncEmptyPlaceholder(prevList);
      }
    }
    draggingTaskId = null;
    dragOrigin = null;
    document.querySelectorAll('.dragging').forEach((c) => c.classList.remove('dragging'));
    clearDropTargets();
  });

  document.addEventListener('dragover', (e) => {
    if (!draggingTaskId) return;
    const col = e.target.closest?.('[data-column-status]');
    if (!col) return;
    e.preventDefault();

    if (!col.classList.contains('drop-target')) {
      clearDropTargets();
      col.classList.add('drop-target');
    }

    const card = document.querySelector(`.task-card[data-task-id="${draggingTaskId}"]`);
    if (!dragOrigin || !card) return;

    // Sobre a coluna de origem: devolve o card ao lugar exato (sem reordenação manual persistida).
    if (col.dataset.columnStatus === dragOrigin.status) {
      if (lastOverKey !== 'origin') {
        lastOverKey = 'origin';
        const before = snapshotPositions();
        const prevList = card.parentElement;
        dragOrigin.parent.insertBefore(card, dragOrigin.nextSibling);
        playFlip(before);
        syncEmptyPlaceholder(dragOrigin.parent);
        if (prevList !== dragOrigin.parent) syncEmptyPlaceholder(prevList);
      }
      return;
    }

    // Sobre uma coluna diferente: os cards dela se abrem para mostrar onde o card vai entrar.
    const list = col.querySelector('[data-role="card-list"]');
    if (!list) return;
    const siblings = [...list.querySelectorAll('.task-card')].filter((c) => c !== card);
    let targetIndex = siblings.length;
    for (let i = 0; i < siblings.length; i++) {
      const rect = siblings[i].getBoundingClientRect();
      if (e.clientY < rect.top + rect.height / 2) { targetIndex = i; break; }
    }

    const key = `${col.dataset.columnStatus}:${targetIndex}`;
    if (key === lastOverKey) return;
    lastOverKey = key;

    const refNode = siblings[targetIndex] || null;
    if (card.parentElement !== list || card.nextElementSibling !== refNode) {
      const before = snapshotPositions();
      const prevList = card.parentElement;
      list.insertBefore(card, refNode);
      playFlip(before);
      syncEmptyPlaceholder(list);
      if (prevList !== list) syncEmptyPlaceholder(prevList);
    }
  });

  document.addEventListener('drop', async (e) => {
    if (!draggingTaskId) return;
    const col = e.target.closest?.('[data-column-status]');
    if (!col) return;
    e.preventDefault();

    const taskId = draggingTaskId;
    const status = col.dataset.columnStatus;
    const originStatus = dragOrigin?.status; // lido agora: o dragend (logo após o drop) zera dragOrigin
    dropHandled = true;
    draggingTaskId = null;
    clearDropTargets();

    // Soltou na própria coluna: sem mudança real, o card já voltou ao lugar original.
    if (!originStatus || originStatus === status) return;

    let reason = '';
    if (status === BLOCKED) {
      const answer = prompt('Motivo do bloqueio:', '');
      if (answer === null) {
        // Cancelou o motivo: desfaz o preview e devolve o card à coluna de origem.
        await renderApp();
        return;
      }
      reason = answer;
    }
    await changeStatus(taskId, status, reason);
  });
}

// =============================================================================
// INICIALIZAÇÃO (login → app)
// =============================================================================
let listenersReady = false;

function showLogin(mode = 'login') {
  mountLogin(document.getElementById('app'), { initialMode: mode, onSuccess: startApp });
}

async function startApp(authUser) {
  const root = document.getElementById('app');
  root.innerHTML = '<p class="p-10 text-sm text-slate-500">Carregando...</p>';

  try {
    await db.init(authUser);
  } catch (err) {
    console.error(err);
    renderErrorCard(root, 'Não foi possível abrir o TaskHub', err.message, {
      onRetry: () => startApp(authUser),
      onLogout: logout,
    });
    return;
  }

  // Estado real do push deste aparelho e contador do sino (a central funciona mesmo sem push).
  refreshPushState();
  refreshNotifications({ silent: true });
  startNotificationPolling();

  if (!listenersReady) {
    initMotion();
    setupEventListeners();
    listenersReady = true;
  }
  renderApp();

  // Veio de um toque em notificação push (?task=ID&n=NOTIFICAÇÃO)? Abre a tarefa e marca como lida.
  const params = new URLSearchParams(location.search);
  const deepLinkTaskId = params.get('task');
  const deepLinkNotificationId = params.get('n');
  if (deepLinkTaskId || deepLinkNotificationId) history.replaceState(null, '', location.pathname);
  if (deepLinkNotificationId && /^[0-9a-f-]{36}$/i.test(deepLinkNotificationId)) {
    db.markNotificationRead(deepLinkNotificationId)
      .then(() => refreshNotifications({ silent: true }))
      .catch(() => {});
  }
  if (deepLinkTaskId) openModal('task-detail', deepLinkTaskId);
}

async function logout() {
  await detachPushOnLogout(); // o servidor para de mandar push deste aparelho para quem saiu
  await signOut();
  location.reload(); // volta limpo para a tela de login
}

async function bootstrap() {
  const user = await getSessionUser();
  // O link de "esqueci a senha" cria uma sessão; antes de abrir o app, a pessoa define a nova senha.
  if (isRecoveryFlow()) return showLogin('recovery');
  if (!user) return showLogin();
  await startApp(user);
}

bootstrap();
registerServiceWorker();
