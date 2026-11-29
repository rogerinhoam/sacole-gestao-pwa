// @ts-check
import { DEFAULT_SETTINGS, STORES, isValidSettingValue } from '../db/schema.js';
import { formatDateTimeBR } from '../utils/dates.js';
import { formatCentsPlain } from '../utils/money.js';
import { isSafeEntityId, isValidHexColor, sha256Hex, sha256HexAsync } from '../utils/text.js';

const BACKUP_APP_ID = 'sacole-facil';
export const BACKUP_SCHEMA_VERSION = 2;

const SHA256_HEX_RE = /^[a-f0-9]{64}$/i;
const VALID_MOVEMENT_TYPES = new Set(['PRODUCTION_IN', 'SALE_OUT', 'SALE_REVERSAL', 'LOSS_ADJUST']);
const VALID_PAYMENT_METHODS = new Set(['CASH', 'PIX', 'CREDIT', 'SPLIT']);
const VALID_SIMPLE_METHODS = new Set(['CASH', 'PIX', 'CREDIT']);
const VALID_DEBT_METHODS = new Set(['CASH', 'PIX']);
const VALID_SALE_STATUSES = new Set(['COMPLETED', 'CANCELLED']);
const VALID_DEBT_STATUSES = new Set(['OPEN', 'PARTIAL', 'PAID', 'CANCELLED']);
const VALID_EXPENSE_CATEGORIES = new Set(['INGREDIENT', 'PACKAGING', 'OTHER']);
const VALID_ORDER_STATUSES = new Set(['PENDING', 'READY', 'DELIVERED', 'CANCELLED']);

const ALL_BACKUP_STORES = [
  STORES.FLAVORS,
  STORES.STOCK_MOVEMENTS,
  STORES.SALES,
  STORES.DEBT_ENTRIES,
  STORES.CUSTOMERS,
  STORES.SETTINGS,
  STORES.EXPENSES,
  STORES.ORDERS,
  STORES.COMBOS,
];

/**
 * Verifica se uma string representa uma data válida parseável.
 * @param {unknown} val
 * @returns {boolean}
 */
function isValidIsoDate(val) {
  return typeof val === 'string' && val.length > 0 && Number.isFinite(Date.parse(val));
}

/**
 * Escapa uma célula CSV segundo RFC 4180 para separador ponto e vírgula,
 * neutralizando payloads de CSV/Formula Injection (`=`, `+`, `-`, `@`, `\t`, `\r`).
 * @param {unknown} val
 * @returns {string}
 */
function csvCell(val) {
  let str = String(val ?? '');
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  if (/[;"\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

/**
 * Migra um payload de backup validado da versão 1 ou 2 para a estrutura oficial V2.
 * Deve ser chamado apenas APÓS a validação de integridade (checksum sobre `parsed.data` original).
 * @param {any} parsed
 */
export function migrateBackupPayload(parsed) {
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('Estrutura de backup inválida.');
  }
  if (parsed.schemaVersion !== 1 && parsed.schemaVersion !== 2) {
    throw new Error(`Versão de backup não suportada (${String(parsed.schemaVersion)}).`);
  }

  const rawData = parsed.data || {};
  const flavors = (Array.isArray(rawData.flavors) ? rawData.flavors : []).map((f) => ({
    ...f,
    costPriceCents: Number.isSafeInteger(f.costPriceCents) && f.costPriceCents >= 0 ? f.costPriceCents : 0,
    coolerQty: Number.isSafeInteger(f.coolerQty) && f.coolerQty >= 0 ? f.coolerQty : 0,
  }));

  const debtEntries = (Array.isArray(rawData.debtEntries) ? rawData.debtEntries : []).map((d) => ({
    ...d,
    updatedAt: isValidIsoDate(d.updatedAt) ? d.updatedAt : d.createdAt,
  }));

  return {
    ...parsed,
    schemaVersion: BACKUP_SCHEMA_VERSION,
    data: {
      flavors,
      stockMovements: Array.isArray(rawData.stockMovements) ? rawData.stockMovements : [],
      sales: Array.isArray(rawData.sales) ? rawData.sales : [],
      debtEntries,
      customers: Array.isArray(rawData.customers) ? rawData.customers : [],
      settings: Array.isArray(rawData.settings) ? rawData.settings : [],
      expenses: Array.isArray(rawData.expenses) ? rawData.expenses : [],
      orders: Array.isArray(rawData.orders) ? rawData.orders : [],
      combos: Array.isArray(rawData.combos) ? rawData.combos : [],
    },
  };
}

/**
 * Valida cabeçalho JSON e existência do checksum antes do cálculo de hash.
 * @param {string} rawText
 * @returns {{ ok: true, parsed: any } | { ok: false, error: string }}
 */
function parseAndValidateEnvelope(rawText) {
  let parsed;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return { ok: false, error: 'O arquivo selecionado não é um backup JSON válido.' };
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, error: 'Estrutura de backup inválida.' };
  }

  if (parsed.app !== BACKUP_APP_ID) {
    return { ok: false, error: 'Este arquivo não pertence ao aplicativo Sacolé Fácil.' };
  }

  if (parsed.schemaVersion !== 1 && parsed.schemaVersion !== 2) {
    return {
      ok: false,
      error: `Versão de backup não suportada (${String(parsed.schemaVersion)}).`,
    };
  }

  if (!parsed.data || typeof parsed.data !== 'object' || Array.isArray(parsed.data)) {
    return { ok: false, error: 'O arquivo de backup está sem a seção de dados.' };
  }

  if (typeof parsed.checksum !== 'string' || !SHA256_HEX_RE.test(parsed.checksum)) {
    return {
      ok: false,
      error: 'O arquivo de backup não possui verificação de integridade (checksum SHA-256 obrigatório).',
    };
  }

  return { ok: true, parsed };
}

/**
 * Valida todas as tabelas, tipos, IDs seguros, cores, unicidade e configurações
 * após a verificação do checksum SHA-256.
 * @param {any} parsed
 * @param {string} computedChecksum
 */
function validateParsedBackupWithChecksum(parsed, computedChecksum) {
  if (computedChecksum.toLowerCase() !== parsed.checksum.toLowerCase()) {
    return {
      ok: false,
      error: 'O arquivo de backup parece estar corrompido ou alterado (falha na verificação de integridade).',
    };
  }

  const data = parsed.data;
  const requiredV1Tables = ['flavors', 'stockMovements', 'sales', 'debtEntries', 'customers', 'settings'];
  for (const table of requiredV1Tables) {
    if (!Array.isArray(data[table])) {
      return { ok: false, error: `Tabela obrigatória ausente ou inválida no backup: ${table}.` };
    }
  }

  if (parsed.schemaVersion === 2) {
    for (const table of ['expenses', 'orders', 'combos']) {
      if (!Array.isArray(data[table])) {
        return { ok: false, error: `Tabela V2 ausente ou inválida no backup: ${table}.` };
      }
    }
  }

  // 1. Sabores
  const flavorIds = new Set();
  for (const f of data.flavors) {
    if (
      !f ||
      typeof f !== 'object' ||
      !isSafeEntityId(f.id) ||
      flavorIds.has(f.id) ||
      typeof f.name !== 'string' ||
      !f.name.trim() ||
      typeof f.normalizedName !== 'string' ||
      !f.normalizedName ||
      !Number.isSafeInteger(f.unitPriceCents) ||
      f.unitPriceCents <= 0 ||
      !Number.isSafeInteger(f.stockQty) ||
      (f.minStockAlert !== undefined && (!Number.isSafeInteger(f.minStockAlert) || f.minStockAlert < 0)) ||
      (f.costPriceCents !== undefined && (!Number.isSafeInteger(f.costPriceCents) || f.costPriceCents < 0)) ||
      (f.coolerQty !== undefined && (!Number.isSafeInteger(f.coolerQty) || f.coolerQty < 0)) ||
      (f.colorTag !== undefined && !isValidHexColor(f.colorTag)) ||
      !isValidIsoDate(f.createdAt)
    ) {
      return { ok: false, error: 'Dados de sabores inválidos dentro do arquivo de backup.' };
    }
    flavorIds.add(f.id);
  }

  // 2. Movimentações de Estoque
  const movIds = new Set();
  for (const m of data.stockMovements) {
    if (
      !m ||
      typeof m !== 'object' ||
      !isSafeEntityId(m.id) ||
      movIds.has(m.id) ||
      !isSafeEntityId(m.flavorId) ||
      !VALID_MOVEMENT_TYPES.has(m.type) ||
      !Number.isSafeInteger(m.qtyDelta) ||
      (m.referenceSaleId !== null && m.referenceSaleId !== undefined && !isSafeEntityId(m.referenceSaleId)) ||
      !isValidIsoDate(m.createdAt)
    ) {
      return { ok: false, error: 'Movimentações de estoque inválidas dentro do arquivo de backup.' };
    }
    movIds.add(m.id);
  }

  // 3. Vendas
  const saleIds = new Set();
  for (const s of data.sales) {
    if (
      !s ||
      typeof s !== 'object' ||
      !isSafeEntityId(s.id) ||
      saleIds.has(s.id) ||
      !Array.isArray(s.items) ||
      s.items.length === 0 ||
      !Number.isSafeInteger(s.totalCents) ||
      s.totalCents < 0 ||
      (s.subtotalCents !== undefined && (!Number.isSafeInteger(s.subtotalCents) || s.subtotalCents < 0)) ||
      (s.discountCents !== undefined && (!Number.isSafeInteger(s.discountCents) || s.discountCents < 0)) ||
      !VALID_PAYMENT_METHODS.has(s.paymentMethod) ||
      !VALID_SALE_STATUSES.has(s.status) ||
      (s.customerId !== null && s.customerId !== undefined && !isSafeEntityId(s.customerId)) ||
      !isValidIsoDate(s.createdAt)
    ) {
      return { ok: false, error: 'Dados de vendas inválidos dentro do arquivo de backup.' };
    }

    for (const it of s.items) {
      if (
        !it ||
        typeof it !== 'object' ||
        !isSafeEntityId(it.flavorId) ||
        typeof it.flavorNameSnapshot !== 'string' ||
        !Number.isSafeInteger(it.qty) ||
        it.qty <= 0 ||
        !Number.isSafeInteger(it.unitPriceCentsSnapshot) ||
        it.unitPriceCentsSnapshot < 0 ||
        !Number.isSafeInteger(it.lineTotalCents) ||
        it.lineTotalCents < 0
      ) {
        return { ok: false, error: 'Itens de venda inválidos dentro do arquivo de backup.' };
      }
    }

    if (s.paymentMethod === 'SPLIT') {
      if (!Array.isArray(s.splitPayments) || s.splitPayments.length < 2) {
        return { ok: false, error: 'Parcelas de pagamento dividido inválidas no backup.' };
      }
      for (const sp of s.splitPayments) {
        if (
          !sp ||
          !VALID_SIMPLE_METHODS.has(sp.method) ||
          !Number.isSafeInteger(sp.amountCents) ||
          sp.amountCents <= 0
        ) {
          return { ok: false, error: 'Parcelas de pagamento dividido inválidas no backup.' };
        }
      }
    }

    saleIds.add(s.id);
  }

  // 4. Clientes
  const customerIds = new Set();
  const customerNormNames = new Set();
  for (const c of data.customers) {
    if (
      !c ||
      typeof c !== 'object' ||
      !isSafeEntityId(c.id) ||
      customerIds.has(c.id) ||
      typeof c.name !== 'string' ||
      !c.name.trim() ||
      typeof c.normalizedName !== 'string' ||
      !c.normalizedName ||
      customerNormNames.has(c.normalizedName)
    ) {
      return { ok: false, error: 'Dados de clientes inválidos ou duplicados dentro do arquivo de backup.' };
    }
    customerIds.add(c.id);
    customerNormNames.add(c.normalizedName);
  }

  // 5. Fiados
  const debtIds = new Set();
  const debtSaleIds = new Set();
  for (const d of data.debtEntries) {
    if (
      !d ||
      typeof d !== 'object' ||
      !isSafeEntityId(d.id) ||
      debtIds.has(d.id) ||
      !isSafeEntityId(d.saleId) ||
      debtSaleIds.has(d.saleId) ||
      !isSafeEntityId(d.customerId) ||
      !Number.isSafeInteger(d.originalAmountCents) ||
      d.originalAmountCents < 0 ||
      !Number.isSafeInteger(d.paidAmountCents) ||
      d.paidAmountCents < 0 ||
      !VALID_DEBT_STATUSES.has(d.status) ||
      !Array.isArray(d.payments) ||
      !isValidIsoDate(d.createdAt)
    ) {
      return { ok: false, error: 'Dados de fiados inválidos ou duplicados dentro do arquivo de backup.' };
    }

    for (const p of d.payments) {
      if (
        !p ||
        typeof p !== 'object' ||
        !isSafeEntityId(p.id) ||
        !Number.isSafeInteger(p.amountCents) ||
        p.amountCents <= 0 ||
        !VALID_DEBT_METHODS.has(p.method) ||
        !isValidIsoDate(p.paidAt)
      ) {
        return { ok: false, error: 'Pagamentos de fiado inválidos dentro do arquivo de backup.' };
      }
    }

    debtIds.add(d.id);
    debtSaleIds.add(d.saleId);
  }

  // 6. Configurações (proteção estrita contra prototype pollution e tipos inválidos)
  for (const setting of data.settings) {
    if (
      !setting ||
      typeof setting !== 'object' ||
      typeof setting.key !== 'string' ||
      !Object.hasOwn(DEFAULT_SETTINGS, setting.key) ||
      !isValidSettingValue(setting.key, setting.value)
    ) {
      return { ok: false, error: 'Configurações inválidas dentro do arquivo de backup.' };
    }
  }

  // 7. Tabelas V2.0 opcionais/obrigatórias na v2
  const expenseIds = new Set();
  for (const e of data.expenses || []) {
    if (
      !e ||
      typeof e !== 'object' ||
      !isSafeEntityId(e.id) ||
      expenseIds.has(e.id) ||
      typeof e.description !== 'string' ||
      !e.description.trim() ||
      !VALID_EXPENSE_CATEGORIES.has(e.category) ||
      !Number.isSafeInteger(e.amountCents) ||
      e.amountCents <= 0 ||
      !isValidIsoDate(e.createdAt)
    ) {
      return { ok: false, error: 'Dados de gastos inválidos dentro do arquivo de backup.' };
    }
    expenseIds.add(e.id);
  }

  const orderIds = new Set();
  for (const o of data.orders || []) {
    if (
      !o ||
      typeof o !== 'object' ||
      !isSafeEntityId(o.id) ||
      orderIds.has(o.id) ||
      typeof o.customerName !== 'string' ||
      !o.customerName.trim() ||
      !Array.isArray(o.items) ||
      !Number.isSafeInteger(o.totalCents) ||
      o.totalCents < 0 ||
      (o.depositCents !== undefined && (!Number.isSafeInteger(o.depositCents) || o.depositCents < 0)) ||
      !VALID_ORDER_STATUSES.has(o.status)
    ) {
      return { ok: false, error: 'Dados de encomendas inválidos dentro do arquivo de backup.' };
    }
    orderIds.add(o.id);
  }

  const comboIds = new Set();
  for (const cb of data.combos || []) {
    if (
      !cb ||
      typeof cb !== 'object' ||
      !isSafeEntityId(cb.id) ||
      comboIds.has(cb.id) ||
      typeof cb.name !== 'string' ||
      !cb.name.trim() ||
      !Number.isSafeInteger(cb.minQty) ||
      cb.minQty < 2 ||
      !Number.isSafeInteger(cb.promoTotalCents) ||
      cb.promoTotalCents < 0
    ) {
      return { ok: false, error: 'Dados de combos inválidos dentro do arquivo de backup.' };
    }
    comboIds.add(cb.id);
  }

  const migrated = migrateBackupPayload(parsed);
  const mData = migrated.data;
  const openDebts = mData.debtEntries.filter((d) => d.status === 'OPEN' || d.status === 'PARTIAL');
  const openDebtCents = openDebts.reduce(
    (sum, d) => sum + Math.max(0, d.originalAmountCents - d.paidAmountCents),
    0
  );

  return {
    ok: true,
    preview: {
      exportedAt: typeof parsed.exportedAt === 'string' ? parsed.exportedAt : '',
      sourceSchemaVersion: parsed.schemaVersion,
      flavorCount: mData.flavors.length,
      activeFlavorCount: mData.flavors.filter((f) => f.isActive !== false).length,
      saleCount: mData.sales.length,
      completedSaleCount: mData.sales.filter((s) => s.status === 'COMPLETED').length,
      openDebtCount: openDebts.length,
      openDebtCents,
      customerCount: mData.customers.length,
      expenseCount: mData.expenses.length,
      orderCount: mData.orders.length,
      comboCount: mData.combos.length,
    },
    payload: migrated,
  };
}

/**
 * Serviço de Backup, Restauração Segura com Checksum SHA-256 e Exportação CSV.
 * @param {ReturnType<import('../db/repository.js').createRepository>} repo
 */
export function createBackupService(repo) {
  /**
   * Marca nas configurações que um backup foi entregue com sucesso e zera o contador de pendência.
   * @param {string} [exportedAt]
   */
  async function markBackupCompleted(exportedAt = new Date().toISOString()) {
    return repo.updateSettings({
      lastBackupAt: exportedAt,
      salesSinceLastBackup: 0,
      backupReminderSnoozedUntil: null,
    });
  }

  /**
   * Gera snapshot completo e atômico das 9 stores em 1 única transação `readonly`
   * com checksum SHA-256 de integridade.
   * Por segurança, `markBackupDone` tem padrão `false` para ser confirmado apenas após entrega do arquivo.
   * @param {{ markBackupDone?: boolean }} [options]
   */
  async function exportBackupPayload({ markBackupDone = false } = {}) {
    const exportedAt = new Date().toISOString();

    if (markBackupDone) {
      await markBackupCompleted(exportedAt);
    }

    const data = await repo.runTransaction(ALL_BACKUP_STORES, 'readonly', (stores, setResult) => {
      /** @type {Record<string, any[]>} */
      const snapshot = {};
      let pending = ALL_BACKUP_STORES.length;
      for (const storeName of ALL_BACKUP_STORES) {
        const req = stores[storeName].getAll();
        req.onsuccess = () => {
          snapshot[storeName] = req.result || [];
          pending -= 1;
          if (pending === 0) {
            setResult({
              flavors: snapshot[STORES.FLAVORS],
              stockMovements: snapshot[STORES.STOCK_MOVEMENTS],
              sales: snapshot[STORES.SALES],
              debtEntries: snapshot[STORES.DEBT_ENTRIES],
              customers: snapshot[STORES.CUSTOMERS],
              settings: snapshot[STORES.SETTINGS],
              expenses: snapshot[STORES.EXPENSES],
              orders: snapshot[STORES.ORDERS],
              combos: snapshot[STORES.COMBOS],
            });
          }
        };
      }
    });

    const checksum = await sha256HexAsync(JSON.stringify(data));
    const openDebts = data.debtEntries.filter((d) => d.status === 'OPEN' || d.status === 'PARTIAL');
    const openDebtCents = openDebts.reduce(
      (sum, d) => sum + Math.max(0, d.originalAmountCents - d.paidAmountCents),
      0
    );

    return {
      app: BACKUP_APP_ID,
      schemaVersion: BACKUP_SCHEMA_VERSION,
      exportedAt,
      checksum,
      counts: {
        flavors: data.flavors.length,
        activeFlavors: data.flavors.filter((f) => f.isActive !== false).length,
        stockMovements: data.stockMovements.length,
        sales: data.sales.length,
        debtEntries: data.debtEntries.length,
        openDebts: openDebts.length,
        openDebtCents,
        customers: data.customers.length,
        expenses: data.expenses.length,
        orders: data.orders.length,
        combos: data.combos.length,
      },
      data,
    };
  }

  /**
   * Valida completamente o texto JSON de forma síncrona ANTES de tocar no IndexedDB.
   * Exige checksum SHA-256 obrigatório e esquema completo.
   * @param {string} rawText
   */
  function validateBackupJson(rawText) {
    const env = parseAndValidateEnvelope(rawText);
    if (!env.ok) return env;
    const computed = sha256Hex(JSON.stringify(env.parsed.data));
    return validateParsedBackupWithChecksum(env.parsed, computed);
  }

  /**
   * Versão assíncrona de validação usando `sha256HexAsync` (`crypto.subtle`) para arquivos grandes.
   * @param {string} rawText
   */
  async function validateBackupJsonAsync(rawText) {
    const env = parseAndValidateEnvelope(rawText);
    if (!env.ok) return env;
    const computed = await sha256HexAsync(JSON.stringify(env.parsed.data));
    return validateParsedBackupWithChecksum(env.parsed, computed);
  }

  /**
   * Restaura um payload já validado (v1 ou v2) em uma única transação atômica sobre todas as 9 stores.
   * @param {any} validatedPayload
   */
  async function restoreBackupPayload(validatedPayload) {
    const migrated = migrateBackupPayload(validatedPayload);
    const data = migrated.data;

    await repo.runTransaction(ALL_BACKUP_STORES, 'readwrite', (stores) => {
      for (const storeName of ALL_BACKUP_STORES) {
        stores[storeName].clear();
      }

      for (const item of data.flavors) stores[STORES.FLAVORS].put(item);
      for (const item of data.stockMovements) stores[STORES.STOCK_MOVEMENTS].put(item);
      for (const item of data.sales) stores[STORES.SALES].put(item);
      for (const item of data.debtEntries) stores[STORES.DEBT_ENTRIES].put(item);
      for (const item of data.customers) stores[STORES.CUSTOMERS].put(item);
      for (const item of data.expenses) stores[STORES.EXPENSES].put(item);
      for (const item of data.orders) stores[STORES.ORDERS].put(item);
      for (const item of data.combos) stores[STORES.COMBOS].put(item);
      for (const item of data.settings) {
        if (
          item &&
          typeof item.key === 'string' &&
          Object.hasOwn(DEFAULT_SETTINGS, item.key) &&
          isValidSettingValue(item.key, item.value)
        ) {
          stores[STORES.SETTINGS].put({ key: item.key, value: item.value });
        }
      }
    });

    return true;
  }

  /**
   * Gera texto CSV tabular de vendas (com BOM UTF-8, proteção contra CSV injection,
   * números planos somáveis no Excel e nomes de clientes sincronizados).
   * @returns {Promise<string>}
   */
  async function exportSalesCsv() {
    const [sales, customers] = await Promise.all([
      repo.getAll(STORES.SALES),
      repo.getAll(STORES.CUSTOMERS),
    ]);
    const customerMap = new Map(customers.map((c) => [c.id, c]));
    const ordered = sales.sort((a, b) => (a.createdAt > b.createdAt ? -1 : a.createdAt < b.createdAt ? 1 : 0));

    const header = [
      'Data e Hora',
      'Status',
      'Forma de Pagamento',
      'Cliente',
      'Sabores e Quantidades',
      'Subtotal (R$)',
      'Desconto (R$)',
      'Total (R$)',
      'Observação',
    ]
      .map(csvCell)
      .join(';');

    /** @type {Record<string, string>} */
    const methodLabels = {
      CASH: 'Dinheiro',
      PIX: 'Pix',
      CREDIT: 'Fiado',
      SPLIT: 'Misto (Dividido)',
    };

    const rows = ordered.map((s) => {
      const itemsSummary = (s.items || [])
        .map((it) => `${it.qty}x ${it.flavorNameSnapshot}`)
        .join(', ');

      const customerName =
        s.customerId && customerMap.has(s.customerId)
          ? customerMap.get(s.customerId).name
          : (s.customerName || '');

      return [
        formatDateTimeBR(s.createdAt),
        s.status === 'CANCELLED' ? 'Estornada' : 'Concluída',
        methodLabels[s.paymentMethod] || s.paymentMethod,
        customerName,
        itemsSummary,
        formatCentsPlain(s.subtotalCents ?? s.totalCents),
        formatCentsPlain(s.discountCents ?? 0),
        formatCentsPlain(s.totalCents),
        s.note || '',
      ]
        .map(csvCell)
        .join(';');
    });

    return '\uFEFF' + [header, ...rows].join('\r\n');
  }

  return {
    exportBackupPayload,
    markBackupCompleted,
    migrateBackupPayload,
    validateBackupJson,
    validateBackupJsonAsync,
    restoreBackupPayload,
    exportSalesCsv,
  };
}
