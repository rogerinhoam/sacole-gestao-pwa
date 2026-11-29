// @ts-check
/**
 * Feedback tátil sutil (vibração no Android) respeitando preferência do usuário e acessibilidade.
 */

/**
 * Dispara uma vibração curta quando suportado e habilitado.
 * @param {number | number[]} [pattern]
 * @param {boolean} [enabled]
 */
export function vibrate(pattern = 12, enabled = true) {
  if (!enabled) return;
  if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches) {
    return;
  }
  if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
    try {
      navigator.vibrate(pattern);
    } catch {
      // Ignora silenciosamente se o navegador bloquear vibração antes de gesto
    }
  }
}
