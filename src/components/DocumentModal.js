// =============================================================================
// MODAIS DA ABA DOCUMENTOS: cliente (nome) e link (título, endereço, descrição)
// =============================================================================
import { escapeHtml } from '../utils/markdown.js';

const inputCls =
  'w-full text-xs px-3 py-2 rounded-lg border border-slate-200 bg-white focus:outline-none focus:border-slate-400';
const labelCls = 'text-[10px] font-bold text-slate-400 uppercase tracking-wider block mb-1';

function shell(title, formId, body, submitLabel) {
  return `
    <div class="fixed inset-0 z-50 flex items-center justify-center p-3 modal-backdrop bg-slate-900/40">
      <div role="dialog" aria-modal="true" aria-labelledby="doc-modal-title"
           class="modal-window bg-white w-full max-w-md max-h-[92vh] rounded-2xl shadow-floating flex flex-col overflow-hidden">
        <div class="px-5 py-3.5 border-b border-slate-100 flex items-center justify-between">
          <h2 id="doc-modal-title" class="text-sm font-extrabold">${title}</h2>
          <button type="button" data-action="close-modal" title="Fechar (Esc)" aria-label="Fechar"
                  class="w-7 h-7 rounded-full hover:bg-slate-100 text-slate-500 flex items-center justify-center">
            <i data-lucide="x" class="w-4 h-4"></i>
          </button>
        </div>
        <form id="${formId}" class="p-5 overflow-y-auto space-y-4">
          ${body}
          <div class="flex justify-end gap-2 pt-1">
            <button type="button" data-action="close-modal" class="px-4 py-2 rounded-lg text-xs font-bold text-slate-600 hover:bg-slate-100">Cancelar</button>
            <button type="submit" class="px-4 py-2 rounded-lg bg-slate-900 text-white text-xs font-bold hover:bg-slate-800">${submitLabel}</button>
          </div>
        </form>
      </div>
    </div>`;
}

// client: cliente em edição, ou null para cadastrar um novo.
export function renderDocumentClientModal({ client = null }) {
  return shell(
    client ? 'Renomear cliente' : 'Novo cliente',
    'form-doc-client',
    `<div>
      <label for="doc-client-name" class="${labelCls}">Nome do cliente *</label>
      <input type="text" id="doc-client-name" name="name" required maxlength="120" autocomplete="off"
             value="${escapeHtml(client?.name || '')}" class="${inputCls} !text-sm font-semibold" />
    </div>`,
    client ? 'Salvar' : 'Cadastrar'
  );
}

// link: link em edição, ou null para criar. client e typeLabel mostram onde ele ficará.
export function renderDocumentLinkModal({ link = null, client, typeLabel }) {
  return shell(
    `${link ? 'Editar' : 'Novo'} ${typeLabel}`,
    'form-doc-link',
    `<p class="text-[11px] text-slate-500">Cliente: <strong class="text-slate-800">${escapeHtml(client?.name || '')}</strong></p>
    <div>
      <label for="doc-link-title" class="${labelCls}">Título *</label>
      <input type="text" id="doc-link-title" name="title" required maxlength="200" autocomplete="off"
             value="${escapeHtml(link?.title || '')}" class="${inputCls} !text-sm font-semibold" />
    </div>
    <div>
      <label for="doc-link-url" class="${labelCls}">Link (SharePoint) *</label>
      <input type="url" id="doc-link-url" name="url" required autocomplete="off" placeholder="https://"
             pattern="https://.*" title="O link precisa começar com https://"
             value="${escapeHtml(link?.url || '')}" class="${inputCls}" />
    </div>
    <div>
      <label for="doc-link-description" class="${labelCls}">Descrição (opcional)</label>
      <textarea id="doc-link-description" name="description" rows="2" maxlength="500"
                class="${inputCls} resize-none">${escapeHtml(link?.description || '')}</textarea>
    </div>`,
    link ? 'Salvar' : 'Adicionar'
  );
}
