// @ts-check
/**
 * Definição oficial do esquema IndexedDB (Versão 2) e constantes de domínio.
 */

export const DB_NAME = 'sacole_facil_db';
export const DB_VERSION = 2;

export const STORES = {
  FLAVORS: 'flavors',
  STOCK_MOVEMENTS: 'stockMovements',
  SALES: 'sales',
  DEBT_ENTRIES: 'debtEntries',
  CUSTOMERS: 'customers',
  SETTINGS: 'settings',
  EXPENSES: 'expenses',
  ORDERS: 'orders',
  COMBOS: 'combos',
};

export const FLAVOR_COLORS = [
  '#2563EB', // Azul
  '#E11D48', // Morango / Framboesa
  '#EA580C', // Manga / Maracujá
  '#D97706', // Doce de leite / Ninho
  '#16A34A', // Limão / Menta
  '#0D9488', // Coco / Hortelã
  '#7C3AED', // Uva / Açaí
  '#78350F', // Chocolate / Café
];

/** @type {Record<string, string>} */
export const FLAVOR_COLOR_LABELS = {
  '#2563EB': 'Azul',
  '#E11D48': 'Morango / Vermelho',
  '#EA580C': 'Laranja / Maracujá',
  '#D97706': 'Dourado / Ninho',
  '#16A34A': 'Verde / Limão',
  '#0D9488': 'Turquesa / Coco',
  '#7C3AED': 'Roxo / Açaí',
  '#78350F': 'Marrom / Chocolate',
};

export const DEFAULT_SETTINGS = {
  defaultPriceCents: 300,
  defaultMinStockAlert: 5,
  defaultTab: 'sell',
  theme: 'system',
  hapticsEnabled: true,
  lastBackupAt: null,
  salesSinceLastBackup: 0,
  backupReminderDays: 7,
  backupReminderSalesCount: 25,
  sellerName: '',
  pixKey: '',
  defaultPaymentMethod: 'CASH',
  backupReminderSnoozedUntil: null,
  coolerModeEnabled: false,
};

/**
 * Valida se uma chave pertence às configurações oficiais e se o valor respeita o tipo/domínio esperado.
 * Protege contra poluição de protótipo (`__proto__`, `constructor`) e dados corrompidos.
 * @param {string} key
 * @param {unknown} value
 * @returns {boolean}
 */
export function isValidSettingValue(key, value) {
  if (typeof key !== 'string' || !Object.hasOwn(DEFAULT_SETTINGS, key)) {
    return false;
  }

  switch (key) {
    case 'defaultPriceCents':
      return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
    case 'defaultMinStockAlert':
    case 'salesSinceLastBackup':
    case 'backupReminderDays':
    case 'backupReminderSalesCount':
      return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
    case 'defaultTab':
      return value === 'sell' || value === 'stock';
    case 'theme':
      return value === 'system' || value === 'light' || value === 'dark';
    case 'defaultPaymentMethod':
      return value === 'CASH' || value === 'PIX';
    case 'hapticsEnabled':
    case 'coolerModeEnabled':
      return typeof value === 'boolean';
    case 'lastBackupAt':
    case 'backupReminderSnoozedUntil':
      return value === null || (typeof value === 'string' && Number.isFinite(Date.parse(value)));
    case 'sellerName':
      return typeof value === 'string' && value.length <= 120;
    case 'pixKey':
      return typeof value === 'string' && value.length <= 160;
    default:
      return false;
  }
}

/**
 * Aplica migrações estruturadas do esquema IndexedDB por versão.
 * @param {IDBDatabase} db
 * @param {number} oldVersion
 * @param {IDBTransaction | null} [tx]
 */
export function applySchemaMigrations(db, oldVersion, tx = null) {
  /** @type {IDBObjectStore | null} */
  let flavorsStore = null;
  /** @type {IDBObjectStore | null} */
  let movementsStore = null;
  /** @type {IDBObjectStore | null} */
  let debtsStore = null;

  if (oldVersion < 1) {
    if (!db.objectStoreNames.contains(STORES.FLAVORS)) {
      flavorsStore = db.createObjectStore(STORES.FLAVORS, { keyPath: 'id' });
      flavorsStore.createIndex('by_normalizedName', 'normalizedName', { unique: false });
    }

    if (!db.objectStoreNames.contains(STORES.STOCK_MOVEMENTS)) {
      movementsStore = db.createObjectStore(STORES.STOCK_MOVEMENTS, { keyPath: 'id' });
      movementsStore.createIndex('by_flavorId', 'flavorId', { unique: false });
      movementsStore.createIndex('by_createdAt', 'createdAt', { unique: false });
      movementsStore.createIndex('by_referenceSaleId', 'referenceSaleId', { unique: false });
      movementsStore.createIndex('by_type', 'type', { unique: false });
    }

    if (!db.objectStoreNames.contains(STORES.SALES)) {
      const sales = db.createObjectStore(STORES.SALES, { keyPath: 'id' });
      sales.createIndex('by_createdAt', 'createdAt', { unique: false });
      sales.createIndex('by_status', 'status', { unique: false });
      sales.createIndex('by_paymentMethod', 'paymentMethod', { unique: false });
      sales.createIndex('by_customerId', 'customerId', { unique: false });
    }

    if (!db.objectStoreNames.contains(STORES.DEBT_ENTRIES)) {
      debtsStore = db.createObjectStore(STORES.DEBT_ENTRIES, { keyPath: 'id' });
      debtsStore.createIndex('by_customerId', 'customerId', { unique: false });
      debtsStore.createIndex('by_saleId', 'saleId', { unique: true });
      debtsStore.createIndex('by_status', 'status', { unique: false });
      debtsStore.createIndex('by_createdAt', 'createdAt', { unique: false });
    }

    if (!db.objectStoreNames.contains(STORES.CUSTOMERS)) {
      const customers = db.createObjectStore(STORES.CUSTOMERS, { keyPath: 'id' });
      customers.createIndex('by_normalizedName', 'normalizedName', { unique: true });
    }

    if (!db.objectStoreNames.contains(STORES.SETTINGS)) {
      db.createObjectStore(STORES.SETTINGS, { keyPath: 'key' });
    }
  }

  if (oldVersion < 2) {
    const fStore = flavorsStore || (tx ? tx.objectStore(STORES.FLAVORS) : null);
    if (fStore && fStore.indexNames.contains('by_active')) {
      fStore.deleteIndex('by_active');
    }

    const mStore = movementsStore || (tx ? tx.objectStore(STORES.STOCK_MOVEMENTS) : null);
    if (mStore && !mStore.indexNames.contains('by_flavor_createdAt')) {
      mStore.createIndex('by_flavor_createdAt', ['flavorId', 'createdAt'], { unique: false });
    }

    const dStore = debtsStore || (tx ? tx.objectStore(STORES.DEBT_ENTRIES) : null);
    if (dStore && !dStore.indexNames.contains('by_updatedAt')) {
      dStore.createIndex('by_updatedAt', 'updatedAt', { unique: false });
    }

    if (!db.objectStoreNames.contains(STORES.EXPENSES)) {
      const expenses = db.createObjectStore(STORES.EXPENSES, { keyPath: 'id' });
      expenses.createIndex('by_createdAt', 'createdAt', { unique: false });
      expenses.createIndex('by_category', 'category', { unique: false });
    }

    if (!db.objectStoreNames.contains(STORES.ORDERS)) {
      const orders = db.createObjectStore(STORES.ORDERS, { keyPath: 'id' });
      orders.createIndex('by_deliveryDate', 'deliveryDate', { unique: false });
      orders.createIndex('by_status', 'status', { unique: false });
    }

    if (!db.objectStoreNames.contains(STORES.COMBOS)) {
      const combos = db.createObjectStore(STORES.COMBOS, { keyPath: 'id' });
      combos.createIndex('by_name', 'name', { unique: false });
    }
  }
}
