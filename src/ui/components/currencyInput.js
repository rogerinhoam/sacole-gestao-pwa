// @ts-check
import { formatCentsPlain, parseCurrencyToCents } from '../../utils/money.js';

/**
 * Conecta um input de valor monetário em Reais (`inputmode="decimal"`),
 * permitindo dígitos, agrupamento de milhar pt-BR (`.`) e separador decimal (`,` ou `.`)
 * compatíveis com `parseCurrencyToCents`, formatando limpo ao sair do foco.
 * @param {HTMLInputElement} input
 * @param {{
 *   initialCents?: number | null,
 *   onChangeCents?: (cents: number | null) => void
 * }} [options]
 */
export function bindCurrencyInput(input, options = {}) {
  if (
    typeof options.initialCents === 'number' &&
    Number.isFinite(options.initialCents) &&
    options.initialCents >= 0
  ) {
    input.value = formatCentsPlain(options.initialCents);
  }

  input.setAttribute('inputmode', 'decimal');
  input.setAttribute('autocomplete', 'off');
  input.setAttribute('autocorrect', 'off');
  input.setAttribute('spellcheck', 'false');

  input.addEventListener('focus', () => {
    setTimeout(() => {
      try {
        input.select();
      } catch {
        // Alguns navegadores móveis ignoram select() em certos estados
      }
    }, 10);
  });

  input.addEventListener('input', () => {
    const raw = input.value;
    let selStart = null;
    try {
      selStart = input.selectionStart;
    } catch {
      selStart = null;
    }
    // Permite múltiplos pontos de milhar pt-BR, vírgula/ponto decimal e dígitos
    const filtered = raw.replace(/[^0-9.,]/g, '');

    if (filtered !== raw) {
      input.value = filtered;
      if (typeof selStart === 'number') {
        const removedBefore = raw.slice(0, selStart).replace(/[0-9.,]/g, '').length;
        const nextPos = Math.max(0, selStart - removedBefore);
        try {
          input.setSelectionRange(nextPos, nextPos);
        } catch {
          // Ignora caso o tipo de input não suporte seleção programática
        }
      }
    }

    if (typeof options.onChangeCents === 'function') {
      options.onChangeCents(parseCurrencyToCents(input.value));
    }
  });

  input.addEventListener('blur', () => {
    const cents = parseCurrencyToCents(input.value);
    if (cents !== null) {
      input.value = formatCentsPlain(cents);
    }
    if (typeof options.onChangeCents === 'function') {
      options.onChangeCents(cents);
    }
  });

  return {
    /**
     * Lê o valor atual convertido em centavos inteiros ou `null` se vazio/inválido.
     * @returns {number | null}
     */
    getCents: () => parseCurrencyToCents(input.value),
    /**
     * Define o valor do campo a partir de centavos inteiros (ou limpa se `null`/`undefined`).
     * @param {number | null | undefined} cents
     */
    setCents: (cents) => {
      if (typeof cents === 'number' && Number.isFinite(cents) && cents >= 0) {
        input.value = formatCentsPlain(cents);
      } else {
        input.value = '';
      }
      if (typeof options.onChangeCents === 'function') {
        options.onChangeCents(parseCurrencyToCents(input.value));
      }
    },
  };
}
