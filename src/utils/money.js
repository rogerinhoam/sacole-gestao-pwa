// @ts-check
/**
 * Utilitários financeiros em centavos inteiros.
 * Elimina erros clássicos de ponto flutuante do JavaScript (ex.: 0.1 + 0.2).
 */

const PT_BR_GROUPED_RE = /^\d{1,3}(\.\d{3})*(,\d{1,2})?$/;
const EN_US_GROUPED_RE = /^\d{1,3}(,\d{3})*(\.\d{1,2})?$/;
const PT_BR_SINGLE_THOUSAND_RE = /^\d{1,3}\.\d{3}$/;
const PT_BR_MULTI_THOUSAND_RE = /^\d{1,3}(\.\d{3}){2,}$/;
const SINGLE_DECIMAL_DOT_RE = /^\d+\.\d{1,2}$/;
const SINGLE_DECIMAL_COMMA_RE = /^\d+,\d{1,2}$/;

/**
 * Formata um valor inteiro em centavos para moeda brasileira (ex.: 350 -> "R$ 3,50").
 * @param {number} cents
 * @returns {string}
 */
export function formatCents(cents) {
  const safe = Number.isFinite(cents) ? Math.trunc(cents) : 0;
  const sign = safe < 0 ? '-' : '';
  const abs = Math.abs(safe);
  const reais = Math.floor(abs / 100);
  const centavos = String(abs % 100).padStart(2, '0');
  const reaisFmt = reais.toLocaleString('pt-BR');
  return `${sign}R$ ${reaisFmt},${centavos}`;
}

/**
 * Formata centavos sem o prefixo "R$" para preenchimento de inputs e planilhas (ex.: 350 -> "3,50").
 * @param {number} cents
 * @returns {string}
 */
export function formatCentsPlain(cents) {
  const safe = Number.isFinite(cents) ? Math.trunc(cents) : 0;
  const abs = Math.abs(safe);
  const reais = Math.floor(abs / 100);
  const centavos = String(abs % 100).padStart(2, '0');
  return `${safe < 0 ? '-' : ''}${reais},${centavos}`;
}

/**
 * Converte uma entrada textual ou numérica de moeda para centavos inteiros com validação estrita
 * de agrupamento de milhar e separador decimal.
 * Retorna `null` quando a entrada for vazia, negativa ou malformada.
 * @param {string | number} raw
 * @returns {number | null}
 */
export function parseCurrencyToCents(raw) {
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw < 0) return null;
    const rounded = Math.round((raw + Number.EPSILON) * 100);
    return Number.isSafeInteger(rounded) ? rounded : null;
  }
  if (typeof raw !== 'string') return null;

  const cleaned = raw
    .trim()
    .replace(/^r\$\s*/i, '')
    .replace(/\s+/g, '');

  if (!cleaned) return null;
  if (cleaned.startsWith('-')) return null;
  if (!/^[0-9.,]+$/.test(cleaned)) return null;

  const hasComma = cleaned.includes(',');
  const hasDot = cleaned.includes('.');
  let intStr = '';
  let decStr = '';

  if (hasComma && hasDot) {
    if (PT_BR_GROUPED_RE.test(cleaned)) {
      const commaIdx = cleaned.indexOf(',');
      intStr = cleaned.slice(0, commaIdx).replace(/\./g, '');
      decStr = cleaned.slice(commaIdx + 1);
    } else if (EN_US_GROUPED_RE.test(cleaned)) {
      const dotIdx = cleaned.indexOf('.');
      intStr = cleaned.slice(0, dotIdx).replace(/,/g, '');
      decStr = cleaned.slice(dotIdx + 1);
    } else {
      return null;
    }
  } else if (hasDot) {
    if (PT_BR_SINGLE_THOUSAND_RE.test(cleaned) || PT_BR_MULTI_THOUSAND_RE.test(cleaned)) {
      intStr = cleaned.replace(/\./g, '');
      decStr = '';
    } else if (SINGLE_DECIMAL_DOT_RE.test(cleaned)) {
      const dotIdx = cleaned.indexOf('.');
      intStr = cleaned.slice(0, dotIdx);
      decStr = cleaned.slice(dotIdx + 1);
    } else {
      return null;
    }
  } else if (hasComma) {
    if (SINGLE_DECIMAL_COMMA_RE.test(cleaned)) {
      const commaIdx = cleaned.indexOf(',');
      intStr = cleaned.slice(0, commaIdx);
      decStr = cleaned.slice(commaIdx + 1);
    } else {
      return null;
    }
  } else {
    if (!/^\d+$/.test(cleaned)) return null;
    intStr = cleaned;
  }

  if (!intStr && !decStr) return null;
  if (decStr.length > 2) return null;

  const reais = intStr ? Number.parseInt(intStr, 10) : 0;
  const centavos = decStr ? Number.parseInt(decStr.padEnd(2, '0'), 10) : 0;

  if (!Number.isSafeInteger(reais) || !Number.isSafeInteger(centavos)) {
    return null;
  }

  const total = reais * 100 + centavos;
  return Number.isSafeInteger(total) ? total : null;
}

/**
 * Calcula o troco (positivo) ou o valor faltante (negativo) em centavos.
 * @param {number} totalCents
 * @param {number} tenderedCents
 * @returns {number}
 */
export function calculateChangeCents(totalCents, tenderedCents) {
  return Math.trunc(tenderedCents) - Math.trunc(totalCents);
}
