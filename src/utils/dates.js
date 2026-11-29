// @ts-check
/**
 * Utilitários de data e hora sempre baseados no fuso horário local do aparelho.
 * Evita bugs na virada da noite (ex.: vendas após 21h no Brasil caindo no dia UTC seguinte).
 */

const YYYY_MM_DD_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Valida se uma string YYYY-MM-DD corresponde a uma data de calendário real.
 * @param {string} yyyyMmDd
 * @returns {{ year: number, month: number, day: number } | null}
 */
function parseValidYyyyMmDd(yyyyMmDd) {
  if (typeof yyyyMmDd !== 'string' || !YYYY_MM_DD_RE.test(yyyyMmDd)) return null;
  const [yStr, mStr, dStr] = yyyyMmDd.split('-');
  const year = Number.parseInt(yStr, 10);
  const month = Number.parseInt(mStr, 10);
  const day = Number.parseInt(dStr, 10);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const utcCheck = new Date(Date.UTC(year, month - 1, day));
  if (
    utcCheck.getUTCFullYear() !== year ||
    utcCheck.getUTCMonth() !== month - 1 ||
    utcCheck.getUTCDate() !== day
  ) {
    return null;
  }
  return { year, month, day };
}

/**
 * Formata um Date válido no formato local "YYYY-MM-DD".
 * @param {Date} date
 * @returns {string}
 */
function formatDateObjToLocalKey(date) {
  if (Number.isNaN(date.getTime())) return '';
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * Retorna a chave de dia local "YYYY-MM-DD" para uma data ou string ISO.
 * Strings "YYYY-MM-DD" são validadas e retornadas diretamente sem deslocamento UTC.
 * Retorna string vazia (`''`) para entradas inválidas.
 * @param {Date | string | number} [dateInput]
 * @returns {string}
 */
export function getLocalDayKey(dateInput = new Date()) {
  if (typeof dateInput === 'string') {
    const trimmed = dateInput.trim();
    if (!trimmed) return '';
    if (YYYY_MM_DD_RE.test(trimmed)) {
      return parseValidYyyyMmDd(trimmed) ? trimmed : '';
    }
    return formatDateObjToLocalKey(new Date(trimmed));
  }
  if (dateInput instanceof Date) {
    return formatDateObjToLocalKey(dateInput);
  }
  if (typeof dateInput === 'number' && Number.isFinite(dateInput)) {
    return formatDateObjToLocalKey(new Date(dateInput));
  }
  return '';
}

/**
 * Calcula limites de início e fim (em milissegundos locais) para o período selecionado.
 * @param {'today' | 'yesterday' | '7d' | 'month'} periodKey
 * @param {Date} [now]
 * @returns {{ startMs: number, endMs: number, label: string }}
 */
export function getPeriodBounds(periodKey, now = new Date()) {
  let start;
  let end = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999);
  let label;

  if (periodKey === 'yesterday') {
    start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, 0, 0, 0, 0);
    end = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, 23, 59, 59, 999);
    label = 'Ontem';
  } else if (periodKey === '7d') {
    start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 6, 0, 0, 0, 0);
    label = 'Últimos 7 dias';
  } else if (periodKey === 'month') {
    start = new Date(now.getFullYear(), now.getMonth(), 1, 0, 0, 0, 0);
    label = 'Este mês';
  } else {
    start = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0);
    label = 'Hoje';
  }

  return {
    startMs: start.getTime(),
    endMs: end.getTime(),
    label,
  };
}

/**
 * Verifica se uma data ISO está dentro dos limites fornecidos.
 * @param {string} isoString
 * @param {{ startMs: number, endMs: number }} bounds
 * @returns {boolean}
 */
export function isIsoInBounds(isoString, bounds) {
  const ms = Date.parse(isoString);
  if (!Number.isFinite(ms)) return false;
  return ms >= bounds.startMs && ms <= bounds.endMs;
}

/**
 * Verifica se uma data prevista (YYYY-MM-DD) já venceu em relação ao dia local atual.
 * @param {string | null | undefined} yyyyMmDd
 * @param {Date} [now]
 * @returns {boolean}
 */
export function isDateOverdue(yyyyMmDd, now = new Date()) {
  if (!yyyyMmDd || !parseValidYyyyMmDd(yyyyMmDd)) return false;
  const todayKey = getLocalDayKey(now);
  if (!todayKey) return false;
  return yyyyMmDd < todayKey;
}

/**
 * Formata data ISO ou YYYY-MM-DD para padrão brasileiro DD/MM/AAAA.
 * @param {string} dateStr
 * @returns {string}
 */
export function formatDateBR(dateStr) {
  if (!dateStr) return '';
  if (YYYY_MM_DD_RE.test(dateStr)) {
    const parsed = parseValidYyyyMmDd(dateStr);
    if (!parsed) return '';
    return `${String(parsed.day).padStart(2, '0')}/${String(parsed.month).padStart(2, '0')}/${parsed.year}`;
  }
  const date = new Date(dateStr);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleDateString('pt-BR');
}

/**
 * Formata data curta "DD/MM" (ou "Hoje" / "Ontem" quando aplicável).
 * @param {string} isoString
 * @param {Date} [now]
 * @returns {string}
 */
export function formatShortDayBR(isoString, now = new Date()) {
  const dayKey = getLocalDayKey(isoString);
  if (!dayKey) return '';
  const todayKey = getLocalDayKey(now);
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  const yesterdayKey = getLocalDayKey(yesterday);

  if (dayKey === todayKey) return 'Hoje';
  if (dayKey === yesterdayKey) return 'Ontem';
  const [, m, d] = dayKey.split('-');
  return `${d}/${m}`;
}

/**
 * Formata horário local HH:mm.
 * @param {string} isoString
 * @returns {string}
 */
export function formatTimeBR(isoString) {
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
}

/**
 * Formata data e hora locais DD/MM/AAAA HH:mm.
 * @param {string} isoString
 * @returns {string}
 */
export function formatDateTimeBR(isoString) {
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return '';
  return `${date.toLocaleDateString('pt-BR')} ${formatTimeBR(isoString)}`;
}

/**
 * Calcula quantos dias inteiros locais se passaram desde uma data ISO ou YYYY-MM-DD.
 * Usa Date.UTC sobre as datas locais extraídas para evitar distorções por horário de verão.
 * @param {string | null | undefined} isoString
 * @param {Date} [now]
 * @returns {number | null}
 */
export function daysSince(isoString, now = new Date()) {
  if (!isoString) return null;
  const targetKey = getLocalDayKey(isoString);
  const nowKey = getLocalDayKey(now);
  if (!targetKey || !nowKey) return null;

  const tParsed = parseValidYyyyMmDd(targetKey);
  const nParsed = parseValidYyyyMmDd(nowKey);
  if (!tParsed || !nParsed) return null;

  const utcNow = Date.UTC(nParsed.year, nParsed.month - 1, nParsed.day);
  const utcTarget = Date.UTC(tParsed.year, tParsed.month - 1, tParsed.day);
  return Math.max(0, Math.round((utcNow - utcTarget) / 86400000));
}

/**
 * Adiciona N dias à data base e retorna a chave local "YYYY-MM-DD".
 * @param {number} days
 * @param {Date} [now]
 * @returns {string}
 */
export function addDaysToLocalKey(days, now = new Date()) {
  const safeDays = Number.isFinite(days) ? Math.trunc(days) : 0;
  const target = new Date(now.getFullYear(), now.getMonth(), now.getDate() + safeDays);
  return getLocalDayKey(target);
}

/**
 * Retorna a data "YYYY-MM-DD" da próxima ocorrência futura do dia da semana (0=Dom .. 6=Sáb).
 * @param {number} weekday
 * @param {Date} [now]
 * @returns {string}
 */
export function getNextWeekdayDate(weekday, now = new Date()) {
  const normalizedTarget = ((Math.trunc(weekday) % 7) + 7) % 7;
  const diff = (normalizedTarget - now.getDay() + 7) % 7 || 7;
  return addDaysToLocalKey(diff, now);
}

/**
 * Retorna a chave "YYYY-MM-DD" da próxima ocorrência do dia do mês informado (ex.: dia 5).
 * @param {number} day
 * @param {Date} [now]
 * @returns {string}
 */
export function getNextDayOfMonthKey(day, now = new Date()) {
  const targetDay = Math.max(1, Math.min(31, Math.trunc(day)));
  let year = now.getFullYear();
  let month = now.getMonth();
  if (now.getDate() >= targetDay) {
    month += 1;
    if (month > 11) {
      month = 0;
      year += 1;
    }
  }
  const lastDayOfMonth = new Date(year, month + 1, 0).getDate();
  const clampedDay = Math.min(targetDay, lastDayOfMonth);
  return getLocalDayKey(new Date(year, month, clampedDay));
}
