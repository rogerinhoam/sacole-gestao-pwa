// @ts-check
import { ICONS } from '../utils/icons.js';
import { escapeHtml } from '../utils/text.js';

/**
 * @typedef {{
 *   sheetId: string,
 *   close: (immediate?: boolean, opts?: { fromPopState?: boolean, replacing?: boolean }) => void
 * }} ActiveSheetHandle
 */

/** @type {ActiveSheetHandle | null} */
let activeSheet = null;
/** @type {string | null} */
let sheetHistoryId = null;
let sheetCounter = 0;
/** @type {HTMLElement | null} */
let savedFocusEl = null;

if (typeof window !== 'undefined') {
  window.addEventListener('popstate', (event) => {
    const currentStateId =
      event.state && typeof event.state === 'object' ? event.state.sheetId : null;

    if (sheetHistoryId && currentStateId !== sheetHistoryId) {
      sheetHistoryId = null;
    }

    if (activeSheet && currentStateId !== activeSheet.sheetId) {
      activeSheet.close(false, { fromPopState: true });
    }
  });
}

/**
 * Define o estado `inert` no container principal do App Shell com segurança entre navegadores.
 * @param {boolean} isInert
 */
function setAppShellInert(isInert) {
  const appShellEl = /** @type {HTMLElement | null} */ (document.querySelector('.app-shell'));
  if (appShellEl) {
    /** @type {any} */ (appShellEl).inert = isInert;
  }
}

/**
 * Abre um Bottom Sheet acessível ancorado na base da tela (Thumb Zone).
 * Integra histórico (`popstate`) preservando `location.hash`, trava rolagem de fundo,
 * aplica `inert` no App Shell e restaura foco ao fechar.
 * @param {{
 *   title: string,
 *   bodyHtml: string,
 *   footerHtml?: string,
 *   onMount?: (ctx: { sheet: HTMLElement, body: HTMLElement, footer: HTMLElement, close: () => void }) => void,
 *   onClose?: () => void
 * }} config
 * @returns {() => void}
 */
export function openBottomSheet(config) {
  const root = document.getElementById('sheet-root');
  if (!root) return () => {};

  const hasExistingBackdrop = root.querySelectorAll('.sheet-backdrop').length > 0;
  if (!activeSheet && !hasExistingBackdrop) {
    savedFocusEl = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  } else if (activeSheet) {
    activeSheet.close(true, { replacing: true });
  }

  const sheetId = `sheet_${++sheetCounter}`;
  const backdrop = document.createElement('div');
  backdrop.className = 'sheet-backdrop';
  backdrop.setAttribute('role', 'dialog');
  backdrop.setAttribute('aria-modal', 'true');
  backdrop.setAttribute('aria-label', config.title);

  backdrop.innerHTML = `
    <div class="sheet" tabindex="-1">
      <div class="sheet__handle" aria-hidden="true"></div>
      <div class="sheet__header">
        <h2 class="sheet__title">${escapeHtml(config.title)}</h2>
        <button type="button" class="sheet__close" aria-label="Fechar janela">${ICONS.close}</button>
      </div>
      <div class="sheet__body">${config.bodyHtml}</div>
      ${config.footerHtml ? `<div class="sheet__footer">${config.footerHtml}</div>` : ''}
    </div>
  `;

  root.appendChild(backdrop);
  document.body.classList.add('sheet-open');
  setAppShellInert(true);

  if (typeof window !== 'undefined' && window.history) {
    const targetUrl = window.location.pathname + window.location.search + window.location.hash;
    const baseState =
      window.history.state && typeof window.history.state === 'object' ? window.history.state : {};
    try {
      if (sheetHistoryId) {
        window.history.replaceState({ ...baseState, sheetId }, '', targetUrl);
      } else {
        window.history.pushState({ ...baseState, sheetId }, '', targetUrl);
      }
      sheetHistoryId = sheetId;
    } catch {
      sheetHistoryId = null;
    }
  }

  const sheet = /** @type {HTMLElement} */ (backdrop.querySelector('.sheet'));
  const body = /** @type {HTMLElement} */ (backdrop.querySelector('.sheet__body'));
  const footer = /** @type {HTMLElement | null} */ (backdrop.querySelector('.sheet__footer'));
  const closeBtn = /** @type {HTMLButtonElement} */ (backdrop.querySelector('.sheet__close'));

  let closed = false;

  /**
   * @param {KeyboardEvent} e
   */
  const onKeyDown = (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      close(false);
    }
  };

  /**
   * Fecha a folha atual e limpa DOM/histórico/foco apenas quando não houver outra folha aberta.
   * @param {boolean} [immediate]
   * @param {{ fromPopState?: boolean, replacing?: boolean }} [opts]
   */
  const close = (immediate = false, opts = {}) => {
    if (closed) return;
    closed = true;
    document.removeEventListener('keydown', onKeyDown);
    if (activeSheet && activeSheet.sheetId === sheetId) {
      activeSheet = null;
    }

    const finalize = () => {
      backdrop.remove();
      if (typeof config.onClose === 'function') {
        config.onClose();
      }

      if (opts.replacing) {
        return;
      }

      const hasAnotherSheet =
        Boolean(activeSheet) || root.querySelectorAll('.sheet-backdrop').length > 0;

      if (!hasAnotherSheet) {
        document.body.classList.remove('sheet-open');
        setAppShellInert(false);

        const focusTarget = savedFocusEl;
        savedFocusEl = null;
        if (focusTarget && focusTarget.isConnected) {
          try {
            focusTarget.focus({ preventScroll: true });
          } catch {
            // Ignora elementos que não aceitam foco programático
          }
        }

        if (!opts.fromPopState && sheetHistoryId === sheetId) {
          sheetHistoryId = null;
          if (
            typeof window !== 'undefined' &&
            window.history?.state &&
            typeof window.history.state === 'object' &&
            window.history.state.sheetId === sheetId
          ) {
            try {
              window.history.back();
            } catch {
              // Ignora caso histórico não permita voltar
            }
          }
        } else if (opts.fromPopState && sheetHistoryId === sheetId) {
          sheetHistoryId = null;
        }
      }
    };

    if (immediate) {
      finalize();
    } else {
      backdrop.classList.remove('sheet-backdrop--open');
      setTimeout(finalize, 170);
    }
  };

  activeSheet = { sheetId, close };

  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop) close(false);
  });
  closeBtn.addEventListener('click', () => close(false));
  document.addEventListener('keydown', onKeyDown);

  requestAnimationFrame(() => {
    backdrop.classList.add('sheet-backdrop--open');
  });

  try {
    sheet.focus({ preventScroll: true });
  } catch {
    // Ignora falha de foco em ambientes restritos
  }

  if (typeof config.onMount === 'function') {
    config.onMount({
      sheet,
      body,
      footer: footer || document.createElement('div'),
      close: () => close(false),
    });
  }

  return () => close(false);
}

/**
 * Diálogo de confirmação explícita em Bottom Sheet para ações destrutivas ou de grande impacto.
 * @param {{
 *   title: string,
 *   messageHtml: string,
 *   confirmLabel: string,
 *   cancelLabel?: string,
 *   tone?: 'danger' | 'primary' | 'warning'
 * }} options
 * @returns {Promise<boolean>}
 */
export function confirmActionSheet(options) {
  return new Promise((resolve) => {
    let resolved = false;
    const toneClass =
      options.tone === 'danger'
        ? 'btn--danger'
        : options.tone === 'warning'
          ? 'btn--primary'
          : 'btn--primary';

    openBottomSheet({
      title: options.title,
      bodyHtml: `<div class="stack-md">${options.messageHtml}</div>`,
      footerHtml: `
        <button type="button" class="btn ${toneClass} btn--full" data-confirm-yes>${escapeHtml(options.confirmLabel)}</button>
        <button type="button" class="btn btn--secondary btn--full" data-confirm-no>${escapeHtml(options.cancelLabel || 'Cancelar')}</button>
      `,
      onMount: ({ footer, close }) => {
        footer.querySelector('[data-confirm-yes]')?.addEventListener('click', () => {
          resolved = true;
          close();
          resolve(true);
        });
        footer.querySelector('[data-confirm-no]')?.addEventListener('click', () => {
          resolved = true;
          close();
          resolve(false);
        });
      },
      onClose: () => {
        if (!resolved) resolve(false);
      },
    });
  });
}
