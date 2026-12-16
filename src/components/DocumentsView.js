// =============================================================================
// DOCUMENTOS — pastas (envelopes) por cliente, com links de documentos e procedimentos
// Duas caixas: "Documentos" e "Procedimentos". Todo cliente aparece nas duas.
// Cada link abre em nova aba (normalmente um link do SharePoint da empresa).
// =============================================================================
import { escapeHtml } from '../utils/markdown.js';

export const DOC_TYPES = [
  {
    id: 'documento',
    title: 'Documentos',
    singular: 'documento',
    plural: 'documentos',
    icon: 'file-text',
    iconBox: 'bg-emerald-100 text-emerald-700',
  },
  {
    id: 'procedimento',
    title: 'Procedimentos',
    singular: 'procedimento',
    plural: 'procedimentos',
    icon: 'list-checks',
    iconBox: 'bg-amber-100 text-amber-700',
  },
];

// Busca sem diferenciar maiúsculas, minúsculas e acentos.
const norm = (s) =>
  String(s ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

// Só links https viram <a href>. Qualquer outra coisa vira "#" (defesa extra; o cadastro já exige https).
const safeHref = (url) => (/^https:\/\//i.test(String(url || '')) ? url : '#');

const iconBtn =
  'w-7 h-7 rounded-md flex items-center justify-center text-slate-400 hover:text-slate-700 hover:bg-slate-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-slate-400';
const iconBtnDanger =
  'w-7 h-7 rounded-md flex items-center justify-center text-slate-400 hover:text-red-600 hover:bg-red-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-red-400';

export const docFolderKey = (clientId, typeId) => `${clientId}:${typeId}`;

// Pastas de um tipo, já filtradas pela busca.
// - Nome do cliente bate: mostra a pasta com todos os links.
// - Só o título de um link bate: mostra a pasta aberta, só com os links que batem.
function foldersFor(type, clients, links, query) {
  const q = norm(query);
  const result = [];
  for (const client of clients) {
    const own = links.filter((l) => l.clientId === client.id && l.linkType === type.id);
    if (!q) {
      result.push({ client, links: own, total: own.length, forceOpen: false });
      continue;
    }
    const matched = own.filter((l) => norm(l.title).includes(q));
    if (norm(client.name).includes(q)) {
      result.push({ client, links: own, total: own.length, forceOpen: matched.length > 0 });
    } else if (matched.length > 0) {
      result.push({ client, links: matched, total: own.length, forceOpen: true });
    }
  }
  return result;
}

function renderLink(link) {
  return `
    <div class="flex items-start gap-1 rounded-lg hover:bg-slate-50">
      <a href="${escapeHtml(safeHref(link.url))}" target="_blank" rel="noopener noreferrer"
         class="flex-1 min-w-0 flex items-start gap-2 px-2 py-1.5 rounded-lg focus-visible:outline focus-visible:outline-2 focus-visible:outline-slate-400">
        <i data-lucide="external-link" class="w-3.5 h-3.5 mt-0.5 text-slate-400 shrink-0"></i>
        <span class="min-w-0">
          <span class="block text-xs font-bold text-slate-800 break-words">${escapeHtml(link.title)}</span>
          ${link.description ? `<span class="block text-[11px] text-slate-500 break-words">${escapeHtml(link.description)}</span>` : ''}
        </span>
      </a>
      <div class="flex shrink-0 pt-0.5 pr-1">
        <button type="button" data-action="edit-doc-link" data-link-id="${escapeHtml(link.id)}" class="${iconBtn}"
                title="Editar" aria-label="Editar ${escapeHtml(link.title)}">
          <i data-lucide="pencil" class="w-3.5 h-3.5"></i>
        </button>
        <button type="button" data-action="delete-doc-link" data-link-id="${escapeHtml(link.id)}" class="${iconBtnDanger}"
                title="Excluir" aria-label="Excluir ${escapeHtml(link.title)}">
          <i data-lucide="trash-2" class="w-3.5 h-3.5"></i>
        </button>
      </div>
    </div>`;
}

function renderFolder({ client, links, total, forceOpen }, type, openKeys) {
  const key = docFolderKey(client.id, type.id);
  const open = forceOpen || openKeys.has(key);
  const panelId = `doc-panel-${client.id}-${type.id}`;
  const name = escapeHtml(client.name);

  return `
    <div class="doc-folder bg-white rounded-xl shadow-card" data-type="${type.id}" data-open="${open}">
      <div class="flex items-stretch">
        <button type="button" data-action="toggle-doc-folder" data-key="${escapeHtml(key)}"
                aria-expanded="${open}" aria-controls="${escapeHtml(panelId)}"
                class="doc-folder__head flex-1 min-w-0 flex items-center gap-3 p-3 text-left rounded-xl focus-visible:outline focus-visible:outline-2 focus-visible:outline-slate-400">
          <span class="doc-envelope" aria-hidden="true">
            <span class="doc-envelope__sheet doc-envelope__sheet--1"></span>
            <span class="doc-envelope__sheet doc-envelope__sheet--2"></span>
            <span class="doc-envelope__body"></span>
            <span class="doc-envelope__flap"></span>
          </span>
          <span class="min-w-0 flex-1">
            <span class="block text-sm font-extrabold text-slate-800 truncate" title="${name}">${name}</span>
            <span class="block text-[11px] text-slate-500">${plural(total, type.singular, type.plural)}</span>
          </span>
          <i data-lucide="chevron-down" class="doc-chevron w-4 h-4 text-slate-400 shrink-0"></i>
        </button>
        <div class="flex items-center pr-2 shrink-0">
          <button type="button" data-action="edit-doc-client" data-client-id="${escapeHtml(client.id)}" class="${iconBtn}"
                  title="Renomear cliente" aria-label="Renomear cliente ${name}">
            <i data-lucide="pencil" class="w-3.5 h-3.5"></i>
          </button>
          <button type="button" data-action="delete-doc-client" data-client-id="${escapeHtml(client.id)}" class="${iconBtnDanger}"
                  title="Excluir cliente" aria-label="Excluir cliente ${name}">
            <i data-lucide="trash-2" class="w-3.5 h-3.5"></i>
          </button>
        </div>
      </div>

      <div id="${escapeHtml(panelId)}" class="doc-folder__panel" ${open ? '' : 'inert'}>
        <div class="doc-folder__panel-inner">
          <div class="px-3 pb-3 pt-1 space-y-0.5">
            ${
              links.length
                ? links.map(renderLink).join('')
                : `<p class="px-2 py-2 text-[11px] text-slate-400">Nenhum ${type.singular} cadastrado.</p>`
            }
            <button type="button" data-action="add-doc-link" data-client-id="${escapeHtml(client.id)}" data-type="${type.id}"
                    class="mt-1 w-full flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg border border-dashed border-slate-300 text-[11px] font-bold text-slate-500 hover:text-slate-800 hover:border-slate-400 hover:bg-slate-50">
              <i data-lucide="plus" class="w-3.5 h-3.5"></i> Adicionar ${type.singular}
            </button>
          </div>
        </div>
      </div>
    </div>`;
}

function renderSection(type, documents, query, openKeys) {
  const folders = foldersFor(type, documents.clients, documents.links, query);
  const totalLinks = documents.links.filter((l) => l.linkType === type.id).length;
  const q = String(query || '').trim();

  let body;
  if (documents.clients.length === 0) {
    body = `
      <div class="text-center py-10 text-xs text-slate-400 space-y-3">
        <p>Nenhum cliente cadastrado ainda.</p>
        <button type="button" data-action="open-doc-client-form" class="px-3 py-1.5 rounded-lg bg-slate-900 text-white font-bold">Cadastrar primeiro cliente</button>
      </div>`;
  } else if (folders.length === 0) {
    body = `<p class="text-center py-10 text-xs text-slate-400">Nada encontrado para “${escapeHtml(q)}”.</p>`;
  } else {
    body = `<div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-1 xl:grid-cols-2 gap-3 items-start">
      ${folders.map((f) => renderFolder(f, type, openKeys)).join('')}
    </div>`;
  }

  return `
    <section aria-labelledby="doc-section-${type.id}" class="doc-box rounded-2xl p-4 bg-slate-200/50 border border-slate-200/80 min-w-0">
      <div class="flex items-center gap-3 mb-3">
        <span class="w-9 h-9 rounded-xl flex items-center justify-center ${type.iconBox}">
          <i data-lucide="${type.icon}" class="w-4 h-4"></i>
        </span>
        <div>
          <h2 id="doc-section-${type.id}" class="text-sm font-extrabold text-slate-900">${type.title}</h2>
          <p class="text-[11px] text-slate-500">${plural(documents.clients.length, 'cliente', 'clientes')} · ${plural(totalLinks, 'link', 'links')}</p>
        </div>
      </div>
      ${body}
    </section>`;
}

// Só o conteúdo (atualizado a cada tecla da busca, sem perder o foco do campo).
export function renderDocumentsContent({ documents, error = null, filters = {}, openKeys = new Set() }) {
  if (error) {
    return `
      <div class="bg-white rounded-xl shadow-card p-6 text-center space-y-3 max-w-lg mx-auto" role="alert">
        <p class="text-sm font-bold text-slate-900">Não foi possível carregar os documentos</p>
        <p class="text-xs text-slate-500">${escapeHtml(error)}</p>
        <button type="button" data-action="reload-documents" class="px-4 py-2 rounded-lg bg-slate-900 text-white text-xs font-bold">Tentar de novo</button>
      </div>`;
  }
  if (!documents) {
    return `<p class="text-center py-12 text-xs text-slate-400">Carregando...</p>`;
  }
  return `
    <div class="grid grid-cols-1 lg:grid-cols-2 gap-4 items-start">
      ${DOC_TYPES.map((type) => renderSection(type, documents, filters.search, openKeys)).join('')}
    </div>`;
}

export function renderDocumentsView({ documents, error = null, filters = {}, openKeys = new Set() }) {
  return `
    <div class="space-y-4">
      <div class="no-print flex flex-wrap items-center gap-2">
        <div class="flex-1 min-w-[200px] max-w-md flex items-center gap-2 bg-white px-3 py-2 rounded-lg border border-slate-200 focus-within:border-slate-400">
          <i data-lucide="search" class="w-3.5 h-3.5 text-slate-400 shrink-0"></i>
          <input type="text" id="documents-search-input" value="${escapeHtml(filters.search || '')}" autocomplete="off"
                 aria-label="Buscar cliente ou documento" placeholder="Buscar cliente ou documento"
                 class="bg-transparent text-xs w-full focus:outline-none placeholder:text-slate-400" />
        </div>
        <button type="button" data-action="clear-doc-search" class="text-xs font-bold text-blue-600 hover:underline">Limpar</button>
        <button type="button" data-action="open-doc-client-form"
                class="ml-auto px-3 py-2 rounded-lg bg-slate-900 text-white text-xs font-bold flex items-center gap-1.5 hover:bg-slate-800">
          <i data-lucide="plus" class="w-3.5 h-3.5"></i> Novo cliente
        </button>
      </div>

      <div id="documents-content">${renderDocumentsContent({ documents, error, filters, openKeys })}</div>
    </div>`;
}
