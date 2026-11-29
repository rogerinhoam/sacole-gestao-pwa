// @ts-check
import { createRepository } from '../src/db/repository.js';
import { DB_VERSION, STORES } from '../src/db/schema.js';
import { createComboService, evaluateCartCombos } from '../src/services/comboService.js';
import { createDebtService } from '../src/services/debtService.js';
import { createExpenseService } from '../src/services/expenseService.js';
import { createOrderService } from '../src/services/orderService.js';
import { createReceiptService } from '../src/services/receiptService.js';
import { createReportService } from '../src/services/reportService.js';
import { createSalesService } from '../src/services/salesService.js';
import { createStockService } from '../src/services/stockService.js';
import { createAppStore } from '../src/state/store.js';
import { generateId } from '../src/utils/text.js';

const CART_DRAFT_KEY = 'sacole_facil_cart_draft_v1';

/**
 * Abre um banco temporário na versão 1 com o esquema legado (incluindo `by_active`)
 * e popula registros de exemplo para testar a migração real `v1 -> v2`.
 * @param {string} dbName
 * @returns {Promise<void>}
 */
function seedLegacyV1Database(dbName) {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(dbName, 1);

    req.onupgradeneeded = () => {
      const db = req.result;
      const flavors = db.createObjectStore(STORES.FLAVORS, { keyPath: 'id' });
      flavors.createIndex('by_normalizedName', 'normalizedName', { unique: false });
      flavors.createIndex('by_active', 'isActive', { unique: false });

      const movs = db.createObjectStore(STORES.STOCK_MOVEMENTS, { keyPath: 'id' });
      movs.createIndex('by_flavorId', 'flavorId', { unique: false });
      movs.createIndex('by_createdAt', 'createdAt', { unique: false });
      movs.createIndex('by_referenceSaleId', 'referenceSaleId', { unique: false });
      movs.createIndex('by_type', 'type', { unique: false });

      const sales = db.createObjectStore(STORES.SALES, { keyPath: 'id' });
      sales.createIndex('by_createdAt', 'createdAt', { unique: false });
      sales.createIndex('by_status', 'status', { unique: false });
      sales.createIndex('by_paymentMethod', 'paymentMethod', { unique: false });
      sales.createIndex('by_customerId', 'customerId', { unique: false });

      const debts = db.createObjectStore(STORES.DEBT_ENTRIES, { keyPath: 'id' });
      debts.createIndex('by_customerId', 'customerId', { unique: false });
      debts.createIndex('by_saleId', 'saleId', { unique: true });
      debts.createIndex('by_status', 'status', { unique: false });
      debts.createIndex('by_createdAt', 'createdAt', { unique: false });

      const customers = db.createObjectStore(STORES.CUSTOMERS, { keyPath: 'id' });
      customers.createIndex('by_normalizedName', 'normalizedName', { unique: true });

      db.createObjectStore(STORES.SETTINGS, { keyPath: 'key' });
    };

    req.onsuccess = () => {
      const db = req.result;
      const now = '2026-05-01T12:00:00.000Z';
      const tx = db.transaction(
        [STORES.FLAVORS, STORES.SALES, STORES.DEBT_ENTRIES, STORES.CUSTOMERS, STORES.SETTINGS],
        'readwrite'
      );

      tx.objectStore(STORES.FLAVORS).put({
        id: 'flav_v1',
        name: 'Morango Antigo',
        normalizedName: 'morango antigo',
        unitPriceCents: 350,
        stockQty: 18,
        minStockAlert: 5,
        colorTag: '#E11D48',
        category: 'Frutas',
        isActive: true,
        createdAt: now,
        updatedAt: now,
      });

      tx.objectStore(STORES.CUSTOMERS).put({
        id: 'cust_v1',
        name: 'Cliente Antiga',
        normalizedName: 'cliente antiga',
        phone: '11999990000',
        note: 'Observação v1',
        createdAt: now,
        updatedAt: now,
      });

      tx.objectStore(STORES.SALES).put({
        id: 'sale_v1',
        items: [
          {
            flavorId: 'flav_v1',
            flavorNameSnapshot: 'Morango Antigo',
            qty: 2,
            unitPriceCentsSnapshot: 350,
            lineTotalCents: 700,
          },
        ],
        subtotalCents: 700,
        discountCents: 0,
        totalCents: 700,
        paymentMethod: 'CREDIT',
        amountTenderedCents: null,
        changeCents: null,
        customerId: 'cust_v1',
        customerName: 'Cliente Antiga',
        status: 'COMPLETED',
        createdAt: now,
        note: '',
      });

      tx.objectStore(STORES.DEBT_ENTRIES).put({
        id: 'debt_v1',
        saleId: 'sale_v1',
        customerId: 'cust_v1',
        originalAmountCents: 700,
        paidAmountCents: 0,
        status: 'OPEN',
        dueDate: null,
        payments: [],
        createdAt: now,
        updatedAt: now,
      });

      tx.objectStore(STORES.SETTINGS).put({ key: 'sellerName', value: 'Dona Rosa' });

      tx.oncomplete = () => {
        db.close();
        resolve(undefined);
      };
      tx.onerror = () => {
        db.close();
        reject(tx.error || new Error('Falha ao semear banco v1.'));
      };
    };

    req.onerror = () => {
      reject(req.error || new Error('Falha ao abrir banco v1.'));
    };
  });
}

/**
 * Registra testes para todas as funcionalidades da Versão 2.0.
 * @param {ReturnType<import('./test-runner.js').createTestSuite>} t
 */
export function registerV2FeaturesTests(t) {
  const S = 'Recursos V2.0 (Migração, SPLIT, Combos, Gastos, Encomendas e PNG)';

  t.test(S, 'Migração real IndexedDB v1 -> v2 preserva dados, remove by_active e cria stores V2', async () => {
    const dbName = `test_v1_mig_${generateId()}`;
    await seedLegacyV1Database(dbName);

    const repo = createRepository(dbName);
    try {
      const db = await repo.open();
      t.assertEqual(db.version, DB_VERSION);
      t.assert(db.objectStoreNames.contains(STORES.EXPENSES), 'Store expenses criada');
      t.assert(db.objectStoreNames.contains(STORES.ORDERS), 'Store orders criada');
      t.assert(db.objectStoreNames.contains(STORES.COMBOS), 'Store combos criada');

      // Verifica remoção de by_active e criação dos novos índices em uma transação readonly
      const idxCheck = await repo.runTransaction(
        [STORES.FLAVORS, STORES.STOCK_MOVEMENTS, STORES.DEBT_ENTRIES],
        'readonly',
        (stores, setResult) => {
          setResult({
            hasByActive: stores[STORES.FLAVORS].indexNames.contains('by_active'),
            hasFlavorCreatedAt: stores[STORES.STOCK_MOVEMENTS].indexNames.contains('by_flavor_createdAt'),
            hasDebtUpdatedAt: stores[STORES.DEBT_ENTRIES].indexNames.contains('by_updatedAt'),
          });
        }
      );
      t.assertEqual(idxCheck.hasByActive, false, 'Índice booleano legado by_active deve ser removido');
      t.assertEqual(idxCheck.hasFlavorCreatedAt, true, 'Índice composto by_flavor_createdAt deve existir');
      t.assertEqual(idxCheck.hasDebtUpdatedAt, true, 'Índice by_updatedAt deve existir');

      // Verifica preservação integral dos dados v1
      const flavors = await repo.getAll(STORES.FLAVORS);
      const sales = await repo.getAll(STORES.SALES);
      const debts = await repo.getAll(STORES.DEBT_ENTRIES);
      const settings = await repo.getSettings();
      t.assertEqual(flavors.length, 1);
      t.assertEqual(flavors[0].name, 'Morango Antigo');
      t.assertEqual(sales.length, 1);
      t.assertEqual(debts.length, 1);
      t.assertEqual(settings.sellerName, 'Dona Rosa');

      // Verifica que as novas stores funcionam plenamente após migração
      const expenseService = createExpenseService(repo);
      const orderService = createOrderService(repo);
      const comboService = createComboService(repo);

      await expenseService.createExpense({
        description: 'Saquinhos',
        category: 'PACKAGING',
        amountCents: 300,
      });
      await orderService.createOrder({
        customerName: 'Festa',
        deliveryDate: '2026-12-10',
        customDescription: '20 un',
        totalCents: 7000,
      });
      await comboService.createCombo({
        name: '3 por 10',
        minQty: 3,
        promoTotalCents: 1000,
      });

      t.assertEqual((await expenseService.listExpenses()).length, 1);
      t.assertEqual((await orderService.listOrders()).length, 1);
      t.assertEqual((await comboService.listCombos()).length, 1);
    } finally {
      await repo.close();
      await new Promise((resolve) => {
        const del = indexedDB.deleteDatabase(dbName);
        del.onsuccess = () => resolve(undefined);
        del.onerror = () => resolve(undefined);
        del.onblocked = () => resolve(undefined);
      });
    }
  });

  t.test(S, 'expenseService + reportService calculam gastos, sobra real, margem estimada e texto de fechamento', async () => {
    await t.withTempRepo(async (repo) => {
      const stock = createStockService(repo);
      const sales = createSalesService(repo);
      const expenses = createExpenseService(repo);
      const reports = createReportService(repo);

      const now = new Date(2026, 4, 15, 16, 0, 0);
      const nowIso = now.toISOString();

      const f = await stock.createFlavor({
        name: 'Ninho',
        unitPriceCents: 400,
        costPriceCents: 120,
        initialStockQty: 20,
      });

      await sales.createSale({
        items: [{ flavorId: f.id, qty: 3 }],
        paymentMethod: 'PIX',
        createdAt: nowIso,
      });

      const e1 = await expenses.createExpense({
        description: 'Leite condensado',
        category: 'INGREDIENT',
        amountCents: 500,
        createdAt: nowIso,
      });
      const e2 = await expenses.createExpense({
        description: 'Saquinhos',
        category: 'PACKAGING',
        amountCents: 150,
        createdAt: nowIso,
      });
      const eTemp = await expenses.createExpense({
        description: 'Gasto errado',
        category: 'OTHER',
        amountCents: 999,
        createdAt: nowIso,
      });

      t.assertEqual((await expenses.listExpenses({ periodKey: 'today', category: 'INGREDIENT', now })).length, 1);
      await expenses.deleteExpense(eTemp.id);
      t.assertEqual((await expenses.listExpenses({ periodKey: 'today', now })).length, 2);
      t.assert(e1.id && e2.id);

      const summary = await reports.getPeriodSummary('today', now);
      t.assertEqual(summary.totalCashInCents, 1200);
      t.assertEqual(summary.expensesTotalCents, 650);
      t.assertEqual(summary.netCashCents, 1200 - 650);
      t.assertEqual(summary.estimatedCostCents, 360);
      t.assertEqual(summary.estimatedProfitCents, 1200 - 360);

      const closingText = reports.buildClosingSummaryText(summary, 'Dona Maria');
      t.assert(closingText.includes('Gastos lançados no período: -R$ 6,50'));
      t.assert(closingText.includes('Sobra real (Caixa - Gastos): R$ 5,50'));
    });
  });

  t.test(S, 'Pagamento dividido (SPLIT) contabiliza parcelas, cria fiado parcial, valida soma e estorna corretamente', async () => {
    await t.withTempRepo(async (repo) => {
      const stock = createStockService(repo);
      const sales = createSalesService(repo);
      const debt = createDebtService(repo);
      const reports = createReportService(repo);

      const f = await stock.createFlavor({
        name: 'Pistache',
        unitPriceCents: 500,
        initialStockQty: 20,
        coolerQty: 10,
      });

      const now = new Date(2026, 4, 15, 14, 0, 0);

      // Validação: soma das parcelas diferente do total deve falhar
      const badSum = await sales.createSale({
        items: [{ flavorId: f.id, qty: 2 }],
        paymentMethod: 'SPLIT',
        splitPayments: [
          { method: 'CASH', amountCents: 300 },
          { method: 'PIX', amountCents: 400 },
        ],
      });
      t.assertEqual(badSum.ok, false);
      t.assertEqual(badSum.code, 'VALIDATION_ERROR');

      // Venda 1: CASH + PIX (2 un = R$ 10,00 -> R$ 4,00 Dinheiro + R$ 6,00 Pix, entregou R$ 5,00)
      const splitCashPix = await sales.createSale({
        items: [{ flavorId: f.id, qty: 2 }],
        paymentMethod: 'SPLIT',
        splitPayments: [
          { method: 'CASH', amountCents: 400 },
          { method: 'PIX', amountCents: 600 },
        ],
        amountTenderedCents: 500,
        createdAt: now.toISOString(),
      });
      t.assertEqual(splitCashPix.ok, true);
      t.assertEqual(splitCashPix.sale.paymentMethod, 'SPLIT');
      t.assertEqual(splitCashPix.sale.changeCents, 100);
      t.assertEqual(splitCashPix.debt, null);

      // Venda 2: PIX + CREDIT saindo da bolsa térmica (3 un = R$ 15,00 -> R$ 5,00 Pix + R$ 10,00 Fiado)
      const splitPixCredit = await sales.createSale({
        items: [{ flavorId: f.id, qty: 3 }],
        paymentMethod: 'SPLIT',
        saleSource: 'COOLER',
        splitPayments: [
          { method: 'PIX', amountCents: 500 },
          { method: 'CREDIT', amountCents: 1000 },
        ],
        customerName: 'Bruno Souza',
        createdAt: now.toISOString(),
      });
      t.assertEqual(splitPixCredit.ok, true);
      t.assertEqual(splitPixCredit.debt?.originalAmountCents, 1000, 'DebtEntry apenas para parcela CREDIT');
      t.assertEqual((await stock.listFlavors())[0].coolerQty, 7);

      let summary = await reports.getPeriodSummary('today', now);
      t.assertEqual(summary.totalSoldCents, 2500);
      t.assertEqual(summary.cashSalesCents, 400);
      t.assertEqual(summary.pixSalesCents, 1100);
      t.assertEqual(summary.creditSoldCents, 1000);
      t.assertEqual(summary.totalCashInCents, 1500);
      t.assertEqual(summary.creditSoldStillOpenCents, 1000);
      t.assertEqual(await debt.getOpenDebtCustomerCount(), 1);

      // Estorno da venda PIX + CREDIT devolve estoque (inclusive bolsa térmica) e cancela dívida
      const cancelled = await sales.cancelSale(splitPixCredit.sale.id);
      t.assertEqual(cancelled.ok, true);

      const flavorAfter = (await stock.listFlavors())[0];
      t.assertEqual(flavorAfter.stockQty, 18);
      t.assertEqual(flavorAfter.coolerQty, 10);
      t.assertEqual(await debt.getOpenDebtCustomerCount(), 0);

      summary = await reports.getPeriodSummary('today', now);
      t.assertEqual(summary.totalSoldCents, 1000);
      t.assertEqual(summary.creditSoldStillOpenCents, 0);
    });
  });

  t.test(S, 'comboService aplica múltiplas vezes, prioriza maior economia, filtra categoria e integra com createSale', async () => {
    await t.withTempRepo(async (repo) => {
      const stock = createStockService(repo);
      const combos = createComboService(repo);
      const sales = createSalesService(repo);

      const fGourmet = await stock.createFlavor({
        name: 'Ferrero',
        unitPriceCents: 400,
        category: 'Gourmet',
        initialStockQty: 30,
      });
      const fFruta = await stock.createFlavor({
        name: 'Limão',
        unitPriceCents: 400,
        category: 'Frutas',
        initialStockQty: 30,
      });

      const cAllBetter = await combos.createCombo({
        name: '3 por R$ 10',
        category: 'ALL',
        minQty: 3,
        promoTotalCents: 1000,
      });
      const cAllWorse = await combos.createCombo({
        name: '3 por R$ 11',
        category: 'ALL',
        minQty: 3,
        promoTotalCents: 1100,
      });
      const cGourmet = await combos.createCombo({
        name: '2 Gourmet por R$ 6,50',
        category: 'Gourmet',
        minQty: 2,
        promoTotalCents: 650,
      });

      // Teste de avaliação múltipla + escolha de maior economia
      const activeList = await combos.listCombos({ activeOnly: true });
      const evalMulti = evaluateCartCombos(
        [{ flavor: fFruta, qty: 6 }],
        activeList
      );
      t.assertEqual(evalMulti.discountCents, 400, '6 un de R$ 4 (R$ 24) com 2x "3 por 10" economiza R$ 4');
      t.assertEqual(evalMulti.appliedCombos.length, 1);
      t.assertEqual(evalMulti.appliedCombos[0].comboId, cAllBetter.id);
      t.assertEqual(evalMulti.appliedCombos[0].count, 2);
      t.assert(evalMulti.label.includes('2x'));

      // Teste categoria específica vs ALL: 2 Gourmet (800 -> 650 = 150 economia) + 1 Fruta
      // Nota: 3 itens em ALL economizaria 200 (1200 -> 1000) que é maior que 150;
      // se desativarmos cAllBetter e cAllWorse, apenas cGourmet atua nos 2 Gourmet e ignora Fruta
      await combos.toggleCombo(cAllBetter.id);
      await combos.toggleCombo(cAllWorse.id);

      const onlyActive = await combos.listCombos({ activeOnly: true });
      t.assertEqual(onlyActive.length, 1);
      t.assertEqual(onlyActive[0].id, cGourmet.id);

      const evalCat = evaluateCartCombos(
        [
          { flavor: fGourmet, qty: 2 },
          { flavor: fFruta, qty: 2 },
        ],
        onlyActive
      );
      t.assertEqual(evalCat.discountCents, 150, 'Aplica apenas nos 2 sabores da categoria Gourmet');

      // Integração na venda com comboDiscountCents + manualDiscountCents
      const saleRes = await sales.createSale({
        items: [
          { flavorId: fGourmet.id, qty: 2 },
          { flavorId: fFruta.id, qty: 2 },
        ],
        paymentMethod: 'PIX',
        comboDiscountCents: evalCat.discountCents,
        comboLabel: evalCat.label,
        manualDiscountCents: 50,
      });
      t.assertEqual(saleRes.ok, true);
      t.assertEqual(saleRes.sale.subtotalCents, 1600);
      t.assertEqual(saleRes.sale.comboDiscountCents, 150);
      t.assertEqual(saleRes.sale.manualDiscountCents, 50);
      t.assertEqual(saleRes.sale.discountCents, 200);
      t.assertEqual(saleRes.sale.totalCents, 1400);

      await combos.deleteCombo(cAllWorse.id);
      t.assertEqual((await combos.listCombos()).length, 2);
    });
  });

  t.test(S, 'orderService cria encomenda com sinal, lista por status, avança fluxo e exclui', async () => {
    await t.withTempRepo(async (repo) => {
      const orders = createOrderService(repo);

      await t.assertRejects(
        () =>
          orders.createOrder({
            customerName: 'Teste',
            deliveryDate: '2026-02-31',
            customDescription: '10 un',
            totalCents: 3000,
          }),
        'data de entrega válida'
      );

      await t.assertRejects(
        () =>
          orders.createOrder({
            customerName: 'Teste',
            deliveryDate: '2026-06-20',
            customDescription: '10 un',
            totalCents: 3000,
            depositCents: 3500,
          }),
        'sinal não pode ser maior'
      );

      const o1 = await orders.createOrder({
        customerName: 'Festa da Julia',
        customerPhone: '11988887777',
        deliveryDate: '2026-06-20',
        items: [{ flavorName: 'Morango', qty: 30, unitPriceCents: 350 }],
        depositCents: 5000,
        note: 'Entregar às 14h',
      });
      t.assertEqual(o1.status, 'PENDING');
      t.assertEqual(o1.totalCents, 10500);
      t.assertEqual(o1.depositCents, 5000);

      t.assertEqual((await orders.listOrders({ status: 'PENDING' })).length, 1);
      t.assertEqual((await orders.listOrders({ status: 'READY' })).length, 0);

      const ready = await orders.updateOrderStatus(o1.id, 'READY');
      t.assertEqual(ready.status, 'READY');
      t.assertEqual((await orders.listOrders({ status: 'READY' })).length, 1);

      const delivered = await orders.updateOrderStatus(o1.id, 'DELIVERED');
      t.assertEqual(delivered.status, 'DELIVERED');
      t.assertEqual((await orders.listOrders({ status: 'DELIVERED' })).length, 1);

      await orders.deleteOrder(o1.id);
      t.assertEqual((await orders.listOrders()).length, 0);
    });
  });

  t.test(S, 'receiptService gera comprovantes PNG válidos para venda e pagamento de fiado', async () => {
    const receipts = createReceiptService();

    const salePng = await receipts.generateSaleReceiptPng(
      {
        id: 'sale_12345678',
        createdAt: '2026-05-15T15:30:00.000Z',
        paymentMethod: 'SPLIT',
        splitPayments: [
          { method: 'CASH', amountCents: 500 },
          { method: 'PIX', amountCents: 500 },
        ],
        items: [
          { flavorNameSnapshot: 'Morango com Ninho', qty: 2, lineTotalCents: 800 },
          { flavorNameSnapshot: 'Maracujá', qty: 1, lineTotalCents: 400 },
        ],
        subtotalCents: 1200,
        discountCents: 200,
        comboLabel: 'Combo Trio',
        totalCents: 1000,
        amountTenderedCents: 1000,
        changeCents: 500,
        customerName: 'Mariana',
        status: 'COMPLETED',
      },
      { sellerName: 'Sacolés da Dona Ana', pixKey: 'ana@pix.com.br' }
    );

    t.assert(salePng.dataUrl.startsWith('data:image/png;base64,'), 'Data URL PNG de venda');
    t.assert(salePng.blob instanceof Blob, 'Blob de venda é instância de Blob');
    t.assertEqual(salePng.blob.type, 'image/png');
    t.assert(salePng.blob.size > 0, 'Blob PNG de venda não vazio');
    t.assert(salePng.filename.endsWith('.png'), 'Filename de venda termina com .png');

    const payPng = await receipts.generatePaymentReceiptPng(
      {
        customerName: 'Mariana Silva',
        amountCents: 1500,
        remainingCents: 0,
        method: 'PIX',
        paidAt: '2026-05-15T16:00:00.000Z',
        note: 'Quitado com desconto',
      },
      { sellerName: 'Sacolés da Dona Ana' }
    );

    t.assert(payPng.dataUrl.startsWith('data:image/png;base64,'), 'Data URL PNG de pagamento');
    t.assert(payPng.blob instanceof Blob, 'Blob de pagamento é instância de Blob');
    t.assertEqual(payPng.blob.type, 'image/png');
    t.assert(payPng.blob.size > 0, 'Blob PNG de pagamento não vazio');
    t.assert(payPng.filename.endsWith('.png'), 'Filename de pagamento termina com .png');
  });

  t.test(S, 'store.pruneCart remove apenas sabores arquivados ou inexistentes preservando ativos e sessionStorage', () => {
    const previousDraft = sessionStorage.getItem(CART_DRAFT_KEY);
    try {
      sessionStorage.removeItem(CART_DRAFT_KEY);
      const store = createAppStore();

      const activeFlavor = {
        id: 'flav_ativo',
        name: 'Morango',
        unitPriceCents: 350,
        stockQty: 10,
        isActive: true,
      };
      const archivedFlavor = {
        id: 'flav_arq',
        name: 'Jaca',
        unitPriceCents: 300,
        stockQty: 5,
        isActive: false,
      };

      store.setCart({
        [activeFlavor.id]: 2,
        [archivedFlavor.id]: 3,
        flav_removido: 4,
      });

      store.state.flavors = [activeFlavor, archivedFlavor];
      const changed = store.pruneCart();
      t.assertEqual(changed, true, 'Deve sinalizar que itens inválidos foram removidos');
      t.assertEqual(store.state.cart[activeFlavor.id], 2, 'Sabor ativo permanece intacto');
      t.assertEqual(store.state.cart[archivedFlavor.id], undefined, 'Sabor arquivado removido');
      t.assertEqual(store.state.cart.flav_removido, undefined, 'Sabor inexistente removido');

      const draft = JSON.parse(sessionStorage.getItem(CART_DRAFT_KEY) || '{}');
      t.assertEqual(Object.keys(draft).length, 1);
      t.assertEqual(draft[activeFlavor.id], 2);

      const summary = store.getCartSummary();
      t.assertEqual(summary.totalQty, 2);
      t.assertEqual(summary.totalCents, 700);

      // Segunda chamada não deve acusar alterações
      t.assertEqual(store.pruneCart(), false);
    } finally {
      if (previousDraft === null) {
        sessionStorage.removeItem(CART_DRAFT_KEY);
      } else {
        sessionStorage.setItem(CART_DRAFT_KEY, previousDraft);
      }
    }
  });
}
