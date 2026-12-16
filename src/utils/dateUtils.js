// =============================================================================
// UTILITÁRIOS DE FORMATAÇÃO DE DATA, HORÁRIOS E SLAs
// =============================================================================

export function formatDateTime(isoString) {
  if (!isoString) return '-';
  try {
    const d = new Date(isoString);
    if (isNaN(d.getTime())) return isoString;
    const day = String(d.getDate()).padStart(2, '0');
    const month = String(d.getMonth() + 1).padStart(2, '0');
    const year = d.getFullYear();
    const hours = String(d.getHours()).padStart(2, '0');
    const minutes = String(d.getMinutes()).padStart(2, '0');
    return `${day}/${month}/${year} às ${hours}:${minutes}`;
  } catch (e) {
    return isoString;
  }
}

export function formatDateOnly(isoString) {
  if (!isoString) return '-';
  try {
    const d = new Date(isoString);
    if (isNaN(d.getTime())) return isoString;
    const day = String(d.getDate()).padStart(2, '0');
    const month = String(d.getMonth() + 1).padStart(2, '0');
    const year = d.getFullYear();
    return `${day}/${month}/${year}`;
  } catch (e) {
    return isoString;
  }
}

export function formatTimeOnly(isoString) {
  if (!isoString) return '-';
  try {
    const d = new Date(isoString);
    if (isNaN(d.getTime())) return isoString;
    const hours = String(d.getHours()).padStart(2, '0');
    const minutes = String(d.getMinutes()).padStart(2, '0');
    return `${hours}:${minutes}`;
  } catch (e) {
    return isoString;
  }
}

export function timeAgo(isoString) {
  if (!isoString) return '';
  try {
    const d = new Date(isoString);
    const now = new Date();
    const diffMs = now - d;
    const diffSec = Math.floor(diffMs / 1000);
    const diffMin = Math.floor(diffSec / 60);
    const diffHour = Math.floor(diffMin / 60);
    const diffDays = Math.floor(diffHour / 24);

    if (diffMin < 1) return 'agora mesmo';
    if (diffMin < 60) return `há ${diffMin} min`;
    if (diffHour < 24) return `há ${diffHour}h`;
    if (diffDays === 1) return 'ontem';
    return `há ${diffDays} dias`;
  } catch (e) {
    return '';
  }
}

// =============================================================================
// PRAZO (seletor de data + hora) — SEMPRE no horário de Brasília (America/Sao_Paulo)
// O campo de data e hora do formulário representa a hora civil de São Paulo,
// qualquer que seja o fuso do aparelho. No banco, `deadline_at` guarda o instante
// real (UTC) e `deadline` guarda o texto "AAAA-MM-DDTHH:mm" (hora de São Paulo).
// Prazos antigos digitados à mão ("Hoje, 18:00", "18/07/2027") continuam sendo
// exibidos normalmente como texto legado.
// =============================================================================

export const DEADLINE_TIMEZONE = 'America/Sao_Paulo';
const DEFAULT_DEADLINE_TIME = '18:00';
const pad = (n) => String(n).padStart(2, '0');
const ISO_DEADLINE = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?$/;
const BR_DEADLINE = /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:\s+(\d{1,2}):(\d{2}))?$/;

const spFormatter = new Intl.DateTimeFormat('en-US', {
  timeZone: DEADLINE_TIMEZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});

// Partes (ano, mês, dia, hora...) de um instante, vistas no relógio de São Paulo.
function spParts(date) {
  const out = {};
  for (const part of spFormatter.formatToParts(date)) {
    if (part.type !== 'literal') out[part.type] = Number(part.value);
  }
  return { y: out.year, m: out.month, d: out.day, h: out.hour % 24, min: out.minute, s: out.second };
}

// Diferença (ms) entre o relógio de São Paulo e o UTC em um instante.
function spOffsetMs(ts) {
  const p = spParts(new Date(ts));
  const flat = Math.floor(ts / 1000) * 1000;
  return Date.UTC(p.y, p.m - 1, p.d, p.h, p.min, p.s) - flat;
}

// "AAAA-MM-DDTHH:mm" (hora de São Paulo) -> Date (instante real). null se inválido.
function civilToDate(value) {
  const m = String(value || '').trim().match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/);
  if (!m) return null;
  const [y, mo, d, h, min] = m.slice(1).map(Number);
  const check = new Date(Date.UTC(y, mo - 1, d, h, min));
  // Rejeita datas impossíveis (ex.: 31/02) que o Date "arruma" sozinho.
  if (check.getUTCFullYear() !== y || check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== d) return null;
  if (h > 23 || min > 59) return null;
  const guess = Date.UTC(y, mo - 1, d, h, min);
  let ts = guess - spOffsetMs(guess);
  const second = guess - spOffsetMs(ts); // reajusta se cruzou uma mudança de horário
  if (second !== ts) ts = second;
  return new Date(ts);
}

// Valor do <input type="datetime-local"> (hora de São Paulo) -> ISO em UTC. null se inválido.
export function deadlineInputToIso(value) {
  const date = civilToDate(value);
  return date ? date.toISOString() : null;
}

// ISO (UTC) -> valor do <input type="datetime-local"> na hora de São Paulo.
export function isoToDeadlineInput(iso) {
  if (!iso) return '';
  const date = new Date(iso);
  if (isNaN(date.getTime())) return '';
  const p = spParts(date);
  return `${p.y}-${pad(p.m)}-${pad(p.d)}T${pad(p.h)}:${pad(p.min)}`;
}

// ISO (UTC) -> "18/07/2027 14:30" na hora de São Paulo.
export function formatDeadlineAt(iso) {
  const v = isoToDeadlineInput(iso);
  if (!v) return '';
  const [d, t] = v.split('T');
  const [y, mo, day] = d.split('-');
  return `${day}/${mo}/${y} ${t}`;
}

// "HH:mm" de um instante, na hora de São Paulo.
export function formatTimeBrasilia(iso) {
  const v = isoToDeadlineInput(iso);
  return v ? v.split('T')[1] : '';
}

// Valor aceito por <input type="datetime-local">; '' se o texto antigo não for uma data.
export function toDeadlineInputValue(deadline) {
  const text = (deadline || '').trim();
  let m = text.match(ISO_DEADLINE);
  if (m) return `${m[1]}-${m[2]}-${m[3]}T${m[4] ? `${m[4]}:${m[5]}` : DEFAULT_DEADLINE_TIME}`;
  m = text.match(BR_DEADLINE);
  if (m) {
    const time = m[4] ? `${pad(m[4])}:${m[5]}` : DEFAULT_DEADLINE_TIME;
    return `${m[3]}-${pad(m[2])}-${pad(m[1])}T${time}`;
  }
  return '';
}

// Texto para exibir: "18/07/2027 14:30". Textos antigos voltam como estão.
export function formatDeadline(deadline) {
  const text = (deadline || '').trim();
  const m = text.match(ISO_DEADLINE);
  if (!m) return text;
  return `${m[3]}/${m[2]}/${m[1]}${m[4] ? ` ${m[4]}:${m[5]}` : ''}`;
}

// Prazo de uma tarefa para exibir: usa o instante real quando existe; senão o texto legado.
export function formatTaskDeadline(task) {
  if (task?.deadlineAt) return formatDeadlineAt(task.deadlineAt);
  return formatDeadline(task?.deadline);
}

// Valor do campo de edição da tarefa ('' se o prazo for um texto antigo sem data).
export function toTaskDeadlineInput(task) {
  if (task?.deadlineAt) return isoToDeadlineInput(task.deadlineAt);
  return toDeadlineInputValue(task?.deadline);
}

// Sugestão para tarefa nova: próximo 18:00 de São Paulo (hoje, ou amanhã se já passou).
export function defaultDeadlineValue() {
  const now = spParts(new Date());
  const [h, min] = DEFAULT_DEADLINE_TIME.split(':').map(Number);
  const passed = now.h > h || (now.h === h && now.min >= min);
  // Soma um dia no calendário puro (UTC), sem depender do fuso do aparelho.
  const day = new Date(Date.UTC(now.y, now.m - 1, now.d + (passed ? 1 : 0)));
  return `${day.getUTCFullYear()}-${pad(day.getUTCMonth() + 1)}-${pad(day.getUTCDate())}T${DEFAULT_DEADLINE_TIME}`;
}
