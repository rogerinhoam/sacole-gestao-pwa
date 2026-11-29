// @ts-check
import { ICONS } from '../utils/icons.js';
import { escapeHtml } from '../utils/text.js';

const TAB_TITLES = {
  sell: 'Vender Sacolés',
  stock: 'Estoque',
  debt: 'Fiado',
  summary: 'Resumo',
};

/**
 * Gerencia o App Shell: cabeçalho, banner offline/atualização, navegação inferior,
 * ponto de lembrete de backup, barra de carrinho sincronizada e toasts.
 * @param {{
 *   store: ReturnType<import('../state/store.js').createAppStore>,
 *   onApplySwUpdate: () => void
 * }} deps
 */
export function createAppShell({ store, onApplySwUpdate }) {
  const headerTitle = /** @type {HTMLElement} */ (document.getElementById('header-title'));
  const statusChip = /** @type {HTMLElement} */ (document.getElementById('network-status-chip'));
  const updateBanner = /** @type {HTMLElement} */ (document.getElementById('update-banner'));
  const updateBtn = /** @type {HTMLButtonElement} */ (document.getElementById('btn-apply-update'));
  const navButtons = Array.from(document.querySelectorAll('[data-tab-btn]'));
  const debtBadge = /** @type {HTMLElement | null} */ (document.getElementById('nav-debt-badge'));
  const summaryDot = /** @type {HTMLElement | null} */ (document.getElementById('nav-summary-dot'));
  const toastRegion = /** @type {HTMLElement} */ (document.getElementById('toast-region'));

  /** @type {number | null} */
  let toastTimer = null;
  /** @type {boolean | null} */
  let lastRenderedOffline = null;

  updateBtn?.addEventListener('click', () => {
    onApplySwUpdate();
  });

  for (const btn of navButtons) {
    btn.addEventListener('click', () => {
      const tab = /** @type {'sell' | 'stock' | 'debt' | 'summary'} */ (btn.getAttribute('data-tab-btn'));
      if (tab) {
        store.setActiveTab(tab);
      }
    });
  }

  /**
   * Sincroniza o estado visual da barra do carrinho para evitar colisão entre toast e botão Finalizar.
   * @param {boolean} visible
   */
  function setHasCartBar(visible) {
    const active = Boolean(visible);
    document.body.classList.toggle('has-cart-bar', active);
    const mainEl = document.getElementById('app-main');
    if (mainEl) {
      mainEl.classList.toggle('app-main--with-cart', active);
    }
  }

  /**
   * Atualiza título, status de rede (somente quando muda), barra de atualização e badges das 4 abas.
   */
  function renderChrome() {
    const {
      activeTab,
      isOffline,
      waitingWorker,
      openDebtCustomerCount,
      backupReminderDue,
    } = store.state;

    if (headerTitle) {
      headerTitle.textContent = TAB_TITLES[activeTab] || 'Sacolé Fácil';
    }

    if (statusChip && isOffline !== lastRenderedOffline) {
      lastRenderedOffline = isOffline;
      statusChip.className = isOffline
        ? 'app-header__status app-header__status--offline'
        : 'app-header__status';
      statusChip.innerHTML = isOffline
        ? `<span class="app-header__dot"></span><span>Offline ativo</span>`
        : `<span class="app-header__dot"></span><span>Salvo no aparelho</span>`;
    }

    if (updateBanner) {
      updateBanner.hidden = !waitingWorker;
    }

    for (const btn of navButtons) {
      const tab = btn.getAttribute('data-tab-btn');
      const isActive = tab === activeTab;
      btn.classList.toggle('bottom-nav__item--active', isActive);
      btn.setAttribute('aria-current', isActive ? 'page' : 'false');
    }

    if (debtBadge) {
      if (openDebtCustomerCount > 0) {
        debtBadge.hidden = false;
        debtBadge.textContent = openDebtCustomerCount > 99 ? '99+' : String(openDebtCustomerCount);
      } else {
        debtBadge.hidden = true;
      }
    }

    if (summaryDot) {
      summaryDot.hidden = !backupReminderDue;
    }

    setHasCartBar(activeTab === 'sell' && store.getCartSummary().totalQty > 0);
  }

  /**
   * Exibe notificação temporária na base da tela com botão opcional de ação (ex.: Desfazer).
   * @param {{
   *   message: string,
   *   actionLabel?: string,
   *   onAction?: () => Promise<void> | void,
   *   tone?: 'default' | 'danger',
   *   durationMs?: number
   * }} opts
   */
  function showToast(opts) {
    if (!toastRegion) return;
    if (toastTimer) {
      clearTimeout(toastTimer);
      toastTimer = null;
    }
    toastRegion.innerHTML = '';

    const el = document.createElement('div');
    el.className = opts.tone === 'danger' ? 'toast toast--danger' : 'toast';
    el.setAttribute('role', 'status');
    el.innerHTML = `
      <span>${escapeHtml(opts.message)}</span>
      ${
        opts.actionLabel
          ? `<button type="button" class="toast__action">${escapeHtml(opts.actionLabel)}</button>`
          : ''
      }
    `;

    toastRegion.appendChild(el);

    if (opts.actionLabel && typeof opts.onAction === 'function') {
      const actionBtn = /** @type {HTMLButtonElement | null} */ (el.querySelector('.toast__action'));
      actionBtn?.addEventListener('click', async () => {
        actionBtn.disabled = true;
        if (toastTimer) {
          clearTimeout(toastTimer);
          toastTimer = null;
        }
        el.remove();
        try {
          await opts.onAction?.();
        } catch (err) {
          showToast({
            message: err instanceof Error ? err.message : 'Não foi possível concluir a ação.',
            tone: 'danger',
          });
        }
      });
    }

    const duration = opts.durationMs ?? (opts.actionLabel ? 6000 : 3200);
    toastTimer = window.setTimeout(() => {
      el.remove();
      toastTimer = null;
    }, duration);
  }

  function renderNavIcons() {
    /** @type {Record<string, string>} */
    const map = {
      sell: ICONS.sell,
      stock: ICONS.stock,
      debt: ICONS.debt,
      summary: ICONS.summary,
    };
    for (const btn of navButtons) {
      const tab = btn.getAttribute('data-tab-btn');
      const iconHost = btn.querySelector('[data-nav-icon]');
      if (tab && iconHost && map[tab]) {
        iconHost.innerHTML = map[tab];
      }
    }
  }

  renderNavIcons();

  return {
    renderChrome,
    showToast,
    setHasCartBar,
  };
}
