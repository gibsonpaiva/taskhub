// =============================================================================
// MOVIMENTO ESTILO iOS
// 1) "Pílula" deslizante nos seletores (abas do topo, filtros rápidos, quadro/lista).
//    Marcação: contêiner .pill-group[data-pill-group="nome"] com itens .pill-item;
//    o item ativo leva data-active="true". O indicador é criado aqui, não nos templates.
//    Como a tela é redesenhada com innerHTML, guardamos a última posição de cada grupo
//    e deslizamos a partir dela (em vez de a pílula "pular" para o novo lugar).
// 2) Transição entre abas: a tela antiga sai e a nova entra deslizando para o lado certo.
// =============================================================================

const lastRects = new Map(); // nome do grupo -> { x, y, w, h }
const TAB_ORDER = ['kanban', 'audit', 'documents'];

function measure(item) {
  return { x: item.offsetLeft, y: item.offsetTop, w: item.offsetWidth, h: item.offsetHeight };
}

function applyRect(indicator, r) {
  indicator.style.width = `${r.w}px`;
  indicator.style.height = `${r.h}px`;
  indicator.style.transform = `translate3d(${r.x}px, ${r.y}px, 0)`;
  indicator.style.opacity = '1';
}

function ensureIndicator(group) {
  let indicator = group.querySelector(':scope > .pill-indicator');
  const created = !indicator;
  if (created) {
    indicator = document.createElement('span');
    indicator.className = 'pill-indicator';
    indicator.setAttribute('aria-hidden', 'true');
    group.prepend(indicator);
  }
  return { indicator, created };
}

// Posiciona a pílula de todos os grupos na tela. Chamar depois de redesenhar o HTML.
export function syncPills({ animate = true } = {}) {
  document.querySelectorAll('.pill-group').forEach((group) => {
    const key = group.dataset.pillGroup || 'pill';
    const item = group.querySelector('.pill-item[data-active="true"]');
    const { indicator, created } = ensureIndicator(group);

    if (!item || item.offsetWidth === 0) {
      indicator.style.opacity = '0';
      return;
    }

    const target = measure(item);
    const prev = lastRects.get(key);

    if (created || !animate) {
      // Começa sem transição, no lugar onde a pílula estava, e só então desliza até o novo.
      indicator.style.transition = 'none';
      applyRect(indicator, animate && prev ? prev : target);
      void indicator.offsetWidth; // aplica o estilo antes de ligar a transição
      indicator.style.transition = '';
    }
    applyRect(indicator, target);
    lastRects.set(key, target);
  });
}

// Clique em um item: a pílula começa a deslizar na hora, sem esperar os dados chegarem.
function activatePill(item) {
  const group = item.closest('.pill-group');
  if (!group) return;
  group.querySelectorAll('.pill-item').forEach((el) => {
    el.dataset.active = String(el === item);
  });
  const { indicator } = ensureIndicator(group);
  const target = measure(item);
  applyRect(indicator, target);
  lastRects.set(group.dataset.pillGroup || 'pill', target);
  // Em telas estreitas as abas rolam na horizontal: mantém a ativa à vista.
  item.scrollIntoView?.({ inline: 'nearest', block: 'nearest', behavior: 'smooth' });
}

// ---------------------------------------------------------------------------
// Transição entre abas
// ---------------------------------------------------------------------------
const reduceMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

export function tabDirection(from, to) {
  return TAB_ORDER.indexOf(to) >= TAB_ORDER.indexOf(from) ? 'forward' : 'back';
}

const VIEW_CLASSES = ['view-leave-forward', 'view-leave-back', 'view-enter-forward', 'view-enter-back'];

// A tela atual sai deslizando enquanto os dados da nova aba carregam.
export function beginViewLeave(el, direction) {
  if (!el || reduceMotion()) return;
  el.classList.remove(...VIEW_CLASSES);
  void el.offsetWidth;
  el.classList.add(`view-leave-${direction}`);
}

export function cancelViewLeave(el) {
  el?.classList.remove(...VIEW_CLASSES);
}

// A nova tela entra deslizando pelo lado oposto.
export function playViewEnter(el, direction) {
  if (!el) return;
  el.classList.remove(...VIEW_CLASSES);
  if (reduceMotion()) return;
  void el.offsetWidth;
  el.classList.add(`view-enter-${direction}`);
  el.addEventListener('animationend', () => el.classList.remove(...VIEW_CLASSES), { once: true });
}

let ready = false;
export function initMotion() {
  if (ready) return;
  ready = true;
  document.addEventListener('click', (e) => {
    const item = e.target.closest?.('.pill-item');
    if (item) activatePill(item);
  });
  window.addEventListener('resize', () => syncPills({ animate: false }));
  // Quando a fonte termina de carregar, a largura dos itens muda: reposiciona sem animar.
  document.fonts?.ready.then(() => syncPills({ animate: false }));
}
