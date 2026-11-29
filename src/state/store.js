// @ts-check
import { DEFAULT_SETTINGS } from '../db/schema.js';

const CART_DRAFT_STORAGE_KEY = 'sacole_facil_cart_draft_v1';

/**
 * Lê o rascunho de carrinho salvo em sessionStorage para não perder itens
 * caso o navegador/app seja alternado durante o atendimento.
 * @returns {Record<string, number>}
 */
function loadCartDraft() {
  try {
    const raw = sessionStorage.getItem(CART_DRAFT_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return {};
    /** @type {Record<string, number>} */
    const clean = {};
    for (const [k, v] of Object.entries(parsed)) {
      const qty = Math.trunc(Number(v));
      if (k && Number.isSafeInteger(qty) && qty > 0) {
        clean[k] = qty;
      }
    }
    return clean;
  } catch {
    return {};
  }
}

/**
 * Persiste o carrinho temporário da sessão sem bloquear caso o storage esteja indisponível.
 * @param {Record<string, number>} cart
 */
function saveCartDraft(cart) {
  try {
    if (Object.keys(cart).length === 0) {
      sessionStorage.removeItem(CART_DRAFT_STORAGE_KEY);
    } else {
      sessionStorage.setItem(CART_DRAFT_STORAGE_KEY, JSON.stringify(cart));
    }
  } catch {
    // Ignora caso sessionStorage esteja indisponível
  }
}

/**
 * Store reativo central do aplicativo V2.0.
 */
export function createAppStore() {
  const state = {
    /** @type {'sell' | 'stock' | 'debt' | 'summary'} */
    activeTab: 'sell',
    /** @type {Record<string, number>} */
    cart: loadCartDraft(),
    /** @type {Array<any>} */
    flavors: [],
    /** @type {Map<string, any>} */
    flavorById: new Map(),
    /** @type {Map<string, number>} */
    popularityMap: new Map(),
    /** @type {number} */
    openDebtCustomerCount: 0,
    /** @type {typeof DEFAULT_SETTINGS} */
    settings: { ...DEFAULT_SETTINGS },
    /** @type {'today' | 'yesterday' | '7d' | 'month'} */
    summaryPeriod: 'today',
    /** @type {'FREEZER' | 'COOLER'} */
    sellSource: 'FREEZER',
    /** @type {Array<any>} */
    activeCombos: [],
    /** @type {boolean} */
    backupReminderDue: false,
    /** @type {'open' | 'history'} */
    debtTabMode: 'open',
    /** @type {string} */
    debtSearch: '',
    /** @type {'ALL' | 'OVERDUE'} */
    debtFilter: 'ALL',
    /** @type {boolean} */
    isOffline: typeof navigator !== 'undefined' ? !navigator.onLine : false,
    /** @type {any} */
    installPromptEvent: null,
    /** @type {boolean} */
    isStandalone:
      typeof window !== 'undefined' &&
      (window.matchMedia?.('(display-mode: standalone)').matches ||
        /** @type {any} */ (window.navigator).standalone === true),
    /** @type {ServiceWorker | null} */
    waitingWorker: null,
    /** @type {string} */
    sellSearch: '',
    /** @type {string} */
    sellCategory: 'ALL',
    /** @type {string} */
    stockSearch: '',
    /** @type {'ALL' | 'AVAILABLE' | 'LOW' | 'EMPTY' | 'ARCHIVED'} */
    stockFilter: 'ALL',
  };

  /** @type {Set<() => void>} */
  const listeners = new Set();
  /** @type {Array<any> | null} */
  let lastIndexedFlavors = null;

  /**
   * Garante que `state.flavorById` acompanhe `state.flavors` mesmo se mutado diretamente.
   * @param {boolean} [force]
   */
  function syncFlavorMap(force = false) {
    if (force || lastIndexedFlavors !== state.flavors) {
      const list = Array.isArray(state.flavors) ? state.flavors : [];
      state.flavorById = new Map(list.map((f) => [f.id, f]));
      lastIndexedFlavors = state.flavors;
    }
  }

  function notify() {
    for (const listener of listeners) {
      listener();
    }
  }

  /**
   * Inscreve um ouvinte de mudanças de estado e retorna função de cancelamento.
   * @param {() => void} fn
   */
  function subscribe(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  }

  /**
   * Altera a aba ativa entre as 4 telas oficiais do app.
   * @param {'sell' | 'stock' | 'debt' | 'summary'} tab
   */
  function setActiveTab(tab) {
    if (state.activeTab === tab) return;
    state.activeTab = tab;
    notify();
  }

  /**
   * Remove do carrinho (e do sessionStorage) sabores inexistentes ou arquivados (`isActive === false`),
   * mantendo `flavorById` sincronizado.
   * @returns {boolean} Verdadeiro se algum item obsoleto foi removido.
   */
  function pruneCart() {
    syncFlavorMap(true);
    let changed = false;
    /** @type {Record<string, number>} */
    const nextCart = {};

    for (const [flavorId, rawQty] of Object.entries(state.cart)) {
      const qty = Math.trunc(Number(rawQty));
      const flavor = state.flavorById.get(flavorId);
      if (flavor && flavor.isActive !== false && Number.isSafeInteger(qty) && qty > 0) {
        nextCart[flavorId] = qty;
      } else {
        changed = true;
      }
    }

    if (changed) {
      state.cart = nextCart;
      saveCartDraft(state.cart);
    }
    return changed;
  }

  /**
   * Atualiza a lista de sabores, reconstrói o mapa `flavorById` e limpa itens inválidos do carrinho.
   * @param {Array<any>} flavors
   */
  function setFlavors(flavors) {
    state.flavors = Array.isArray(flavors) ? flavors : [];
    pruneCart();
  }

  /**
   * Soma ou subtrai unidades de um sabor no carrinho atual.
   * @param {string} flavorId
   * @param {number} [delta]
   */
  function addToCart(flavorId, delta = 1) {
    const safeDelta = Math.trunc(Number(delta));
    if (!Number.isFinite(safeDelta)) return;
    const current = state.cart[flavorId] || 0;
    const next = Math.max(0, current + safeDelta);
    if (next === 0) {
      delete state.cart[flavorId];
    } else {
      state.cart[flavorId] = next;
    }
    saveCartDraft(state.cart);
    notify();
  }

  /**
   * Substitui o conteúdo do carrinho por um mapa validado e notifica os ouvintes.
   * @param {Record<string, number>} nextCart
   */
  function setCart(nextCart) {
    /** @type {Record<string, number>} */
    const clean = {};
    for (const [k, v] of Object.entries(nextCart || {})) {
      const qty = Math.trunc(Number(v));
      if (k && Number.isSafeInteger(qty) && qty > 0) {
        clean[k] = qty;
      }
    }
    state.cart = clean;
    saveCartDraft(state.cart);
    notify();
  }

  /**
   * Esvazia completamente o carrinho atual e o rascunho da sessão.
   */
  function clearCart() {
    state.cart = {};
    saveCartDraft(state.cart);
    notify();
  }

  /**
   * Calcula os itens ativos, quantidade total e subtotal bruto do carrinho.
   */
  function getCartSummary() {
    syncFlavorMap();
    let totalQty = 0;
    let totalCents = 0;
    /** @type {Array<{ flavor: any, qty: number, lineTotalCents: number }>} */
    const items = [];

    for (const [flavorId, qty] of Object.entries(state.cart)) {
      const flavor = state.flavorById.get(flavorId);
      if (!flavor || flavor.isActive === false || qty <= 0) continue;
      const lineTotalCents = flavor.unitPriceCents * qty;
      totalQty += qty;
      totalCents += lineTotalCents;
      items.push({ flavor, qty, lineTotalCents });
    }

    return { items, totalQty, totalCents };
  }

  return {
    state,
    subscribe,
    notify,
    setActiveTab,
    setFlavors,
    pruneCart,
    addToCart,
    setCart,
    clearCart,
    getCartSummary,
  };
}
