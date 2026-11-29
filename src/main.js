// @ts-check
import { createRepository } from './db/repository.js';
import { createStockService } from './services/stockService.js';
import { createSalesService } from './services/salesService.js';
import { createDebtService } from './services/debtService.js';
import { createReportService } from './services/reportService.js';
import { createBackupService } from './services/backupService.js';
import { createExpenseService } from './services/expenseService.js';
import { createOrderService } from './services/orderService.js';
import { createComboService } from './services/comboService.js';
import { createReceiptService } from './services/receiptService.js';
import { createAppStore } from './state/store.js';
import { createAppShell } from './ui/appShell.js';
import { createSellView } from './ui/views/sellView.js';
import { daysSince, getLocalDayKey } from './utils/dates.js';
import { escapeHtml } from './utils/text.js';

/** @type {Record<string, 'sell' | 'stock' | 'debt' | 'summary'>} */
const HASH_TO_TAB = {
  '#vender': 'sell',
  '#estoque': 'stock',
  '#fiado': 'debt',
  '#resumo': 'summary',
};

const SW_UPDATE_THROTTLE_MS = 30 * 60 * 1000;

/**
 * Aplica o tema escolhido na raiz HTML e atualiza as metas de `theme-color` no navegador.
 * @param {'system' | 'light' | 'dark'} theme
 */
function applyTheme(theme) {
  const safeTheme = theme === 'light' || theme === 'dark' ? theme : 'system';
  document.documentElement.setAttribute('data-theme', safeTheme);

  const prefersDark = Boolean(window.matchMedia?.('(prefers-color-scheme: dark)').matches);
  const isDark = safeTheme === 'dark' || (safeTheme === 'system' && prefersDark);
  const activeColor = isDark ? '#0B1120' : '#1D4ED8';

  const metaById = document.getElementById('theme-color');
  if (metaById) {
    metaById.setAttribute('content', activeColor);
  }

  const metas = document.querySelectorAll('meta[name="theme-color"]');
  for (const meta of metas) {
    const media = meta.getAttribute('media') || '';
    if (!media) {
      meta.setAttribute('content', activeColor);
    } else if (safeTheme === 'system') {
      meta.setAttribute('content', media.includes('dark') ? '#0B1120' : '#1D4ED8');
    } else {
      meta.setAttribute('content', activeColor);
    }
  }
}

/**
 * Calcula se o lembrete discreto de backup deve ser exibido, respeitando o adiamento (snooze).
 * @param {any} settings
 * @returns {boolean}
 */
function computeBackupReminderDue(settings) {
  if (!settings) return false;
  if (settings.backupReminderSnoozedUntil) {
    const snoozedMs = Date.parse(settings.backupReminderSnoozedUntil);
    if (Number.isFinite(snoozedMs) && Date.now() < snoozedMs) {
      return false;
    }
  }
  const backupDays = daysSince(settings.lastBackupAt);
  return (
    (settings.lastBackupAt === null && settings.salesSinceLastBackup >= 5) ||
    (backupDays !== null && backupDays >= settings.backupReminderDays) ||
    settings.salesSinceLastBackup >= settings.backupReminderSalesCount
  );
}

/**
 * Inicializa banco local, serviços de domínio, estado compartilhado, App Shell e ciclo de vida PWA.
 */
async function bootstrap() {
  // Reserva área inferior livre em hospedagem gratuita Netlify para o selo não cobrir a navegação
  if (window.location.hostname.endsWith('.netlify.app')) {
    document.documentElement.classList.add('has-host-badge');
  }

  const store = createAppStore();
  let renderCurrentView = async () => {};

  // Captura o prompt de instalação PWA sincronamente no topo antes do primeiro await
  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    store.state.installPromptEvent = event;
    if (store.state.activeTab === 'summary') {
      renderCurrentView().catch(() => undefined);
    }
  });

  const repo = createRepository();
  await repo.open();

  const stockService = createStockService(repo);
  const salesService = createSalesService(repo);
  const debtService = createDebtService(repo);
  const reportService = createReportService(repo);
  const backupService = createBackupService(repo);
  const expenseService = createExpenseService(repo);
  const orderService = createOrderService(repo);
  const comboService = createComboService(repo);
  const receiptService = createReceiptService();

  // Solicita armazenamento persistente para proteger dados contra limpeza automática no Android
  if (navigator.storage?.persist) {
    navigator.storage.persist().catch(() => undefined);
  }

  // Carrega configurações iniciais e define aba de entrada
  const settings = await repo.getSettings();
  store.state.settings = settings;
  applyTheme(settings.theme);

  const hashTab = HASH_TO_TAB[window.location.hash];
  if (hashTab) {
    store.state.activeTab = hashTab;
  } else if (settings.defaultTab === 'stock') {
    store.state.activeTab = 'stock';
  }

  let refreshingAfterSwUpdate = false;
  let userAcceptedSwUpdate = false;

  const shell = createAppShell({
    store,
    onApplySwUpdate: () => {
      const worker = store.state.waitingWorker;
      if (worker) {
        userAcceptedSwUpdate = true;
        worker.postMessage({ type: 'SKIP_WAITING' });
      }
    },
  });

  /**
   * Atualiza os dados compartilhados em memória a partir do IndexedDB sem leitura pesada de vendas.
   */
  async function refreshSharedData() {
    const [flavors, popularity, openDebtCustomerCount, activeCombos, freshSettings] = await Promise.all([
      stockService.listFlavors({ includeArchived: true }),
      reportService.getFlavorPopularityMap(),
      debtService.getOpenDebtCustomerCount(),
      comboService.listCombos({ activeOnly: true }),
      repo.getSettings(),
    ]);
    store.setFlavors(flavors);
    store.state.popularityMap = popularity;
    store.state.openDebtCustomerCount = openDebtCustomerCount;
    store.state.activeCombos = activeCombos;
    store.state.settings = freshSettings;
    store.state.backupReminderDue = computeBackupReminderDue(freshSettings);
    if (!freshSettings.coolerModeEnabled && store.state.sellSource !== 'FREEZER') {
      store.state.sellSource = 'FREEZER';
    }
    applyTheme(freshSettings.theme);
  }

  const mainEl = /** @type {HTMLElement} */ (document.getElementById('app-main'));
  const cartBarRoot = /** @type {HTMLElement} */ (document.getElementById('cart-bar-root'));

  const deps = {
    repo,
    store,
    shell,
    stockService,
    salesService,
    debtService,
    reportService,
    backupService,
    expenseService,
    orderService,
    comboService,
    receiptService,
    applyTheme,
    refreshAll: async () => {
      await refreshSharedData();
      shell.renderChrome();
      await renderCurrentView();
    },
  };

  // Tela principal com import estático para abertura instantânea no Android
  const sellView = createSellView(deps);

  /** @type {Map<string, Promise<any>>} */
  const lazyViews = new Map();

  /**
   * Carrega e instancia sob demanda as abas secundárias na 1ª visita com cache em memória.
   * @param {'stock' | 'debt' | 'summary'} tab
   */
  function getSecondaryView(tab) {
    let cached = lazyViews.get(tab);
    if (!cached) {
      cached = (async () => {
        if (tab === 'stock') {
          const mod = await import('./ui/views/stockView.js');
          return mod.createStockView(deps);
        }
        if (tab === 'debt') {
          const mod = await import('./ui/views/debtView.js');
          return mod.createDebtView(deps);
        }
        const mod = await import('./ui/views/summaryView.js');
        return mod.createSummaryView(deps);
      })().catch((err) => {
        lazyViews.delete(tab);
        throw err;
      });
      lazyViews.set(tab, cached);
    }
    return cached;
  }

  let renderToken = 0;
  renderCurrentView = async () => {
    const token = ++renderToken;
    const tab = store.state.activeTab;

    if (tab !== 'sell' && cartBarRoot) {
      cartBarRoot.innerHTML = '';
    }
    const hasCartBar = tab === 'sell' && store.getCartSummary().totalQty > 0;
    document.body.classList.toggle('has-cart-bar', hasCartBar);
    mainEl.classList.toggle('app-main--with-cart', hasCartBar);
    shell.setHasCartBar(hasCartBar);

    if (tab === 'sell') {
      await sellView.render(mainEl, cartBarRoot, () => token === renderToken);
      return;
    }

    const view = await getSecondaryView(tab);
    if (token !== renderToken) return;
    await view.render(mainEl, () => token === renderToken);
  };

  await refreshSharedData();
  shell.renderChrome();
  await renderCurrentView();

  store.subscribe(() => {
    shell.renderChrome();
    renderCurrentView().catch((err) => {
      shell.showToast({
        message: err?.message || 'Erro ao atualizar tela.',
        tone: 'danger',
      });
    });
  });

  // Monitoramento de conectividade (apenas informativo; tudo funciona 100% offline)
  window.addEventListener('online', () => {
    store.state.isOffline = false;
    shell.renderChrome();
  });
  window.addEventListener('offline', () => {
    store.state.isOffline = true;
    shell.renderChrome();
  });

  // Navegação por hash (atalhos do manifest.webmanifest e links diretos)
  window.addEventListener('hashchange', () => {
    const nextTab = HASH_TO_TAB[window.location.hash];
    if (nextTab) {
      store.setActiveTab(nextTab);
    }
  });

  // Atualiza barra de status e tema automaticamente quando o sistema altera claro/escuro
  const colorSchemeMedia = window.matchMedia?.('(prefers-color-scheme: dark)');
  colorSchemeMedia?.addEventListener?.('change', () => {
    applyTheme(store.state.settings.theme);
  });

  window.addEventListener('appinstalled', () => {
    store.state.installPromptEvent = null;
    store.state.isStandalone = true;
    if (navigator.storage?.persist) {
      navigator.storage.persist().catch(() => undefined);
    }
    shell.showToast({ message: 'Aplicativo instalado na tela inicial!' });
    if (store.state.activeTab === 'summary') {
      renderCurrentView().catch((err) => {
        shell.showToast({
          message: err?.message || 'Erro ao atualizar tela.',
          tone: 'danger',
        });
      });
    }
  });

  let lastKnownDayKey = getLocalDayKey(new Date());
  let lastSwCheckAt = Date.now();
  /** @type {ServiceWorkerRegistration | null} */
  let swRegistration = null;

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;

    const currentDayKey = getLocalDayKey(new Date());
    if (currentDayKey && currentDayKey !== lastKnownDayKey) {
      lastKnownDayKey = currentDayKey;
      deps.refreshAll().catch((err) => {
        shell.showToast({
          message: err?.message || 'Erro ao atualizar dados do dia.',
          tone: 'danger',
        });
      });
    }

    const nowMs = Date.now();
    if (swRegistration && nowMs - lastSwCheckAt >= SW_UPDATE_THROTTLE_MS) {
      lastSwCheckAt = nowMs;
      swRegistration.update().catch(() => undefined);
    }
  });

  // Registro e atualização controlada do Service Worker (sem reload na 1ª visita)
  if ('serviceWorker' in navigator) {
    const hadController = Boolean(navigator.serviceWorker.controller);

    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadController && !userAcceptedSwUpdate) return;
      if (refreshingAfterSwUpdate) return;
      refreshingAfterSwUpdate = true;
      window.location.reload();
    });

    try {
      const reg = await navigator.serviceWorker.register('./sw.js', { scope: './' });
      swRegistration = reg;

      if (reg.waiting) {
        store.state.waitingWorker = reg.waiting;
        shell.renderChrome();
      }
      reg.addEventListener('updatefound', () => {
        const installing = reg.installing;
        if (!installing) return;
        installing.addEventListener('statechange', () => {
          if (installing.state === 'installed' && navigator.serviceWorker.controller) {
            store.state.waitingWorker = installing;
            shell.renderChrome();
          }
        });
      });
    } catch {
      // Registro SW pode falhar em contextos não suportados sem impedir o uso local
    }
  }
}

bootstrap().catch((err) => {
  const mainEl = document.getElementById('app-main');
  if (mainEl) {
    const safeMessage = escapeHtml(err instanceof Error ? err.message : String(err));
    mainEl.innerHTML = `
      <div class="alert-box alert-box--danger">
        <div>
          <strong>Não foi possível iniciar o aplicativo.</strong>
          <p>${safeMessage}</p>
        </div>
      </div>
    `;
  }
});
