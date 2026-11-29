// @ts-check
import { STORES } from '../src/db/schema.js';
import {
  BACKUP_SCHEMA_VERSION,
  createBackupService,
  migrateBackupPayload,
} from '../src/services/backupService.js';
import { createComboService } from '../src/services/comboService.js';
import { createDebtService } from '../src/services/debtService.js';
import { createExpenseService } from '../src/services/expenseService.js';
import { createOrderService } from '../src/services/orderService.js';
import { createReportService } from '../src/services/reportService.js';
import { createSalesService } from '../src/services/salesService.js';
import { createStockService } from '../src/services/stockService.js';
import { sha256Hex } from '../src/utils/text.js';

/**
 * Monta um JSON de backup com checksum recalculado para testar validações estruturais e de segurança.
 * @param {any} payload
 * @returns {string}
 */
function signPayload(payload) {
  const clone = structuredClone(payload);
  clone.checksum = sha256Hex(JSON.stringify(clone.data));
  return JSON.stringify(clone);
}

/**
 * Registra testes de backup JSON, checksum SHA-256, migração v1->v2, segurança e exportação CSV.
 * @param {ReturnType<import('./test-runner.js').createTestSuite>} t
 */
export function registerBackupTests(t) {
  const S = 'Backup, Checksum, Restauração e CSV';

  t.test(S, 'Ciclo Exportar -> Limpar banco -> Restaurar recupera 100% das 9 stores', async () => {
    await t.withTempRepo(async (repo) => {
      const stock = createStockService(repo);
      const sales = createSalesService(repo);
      const debt = createDebtService(repo);
      const reports = createReportService(repo);
      const expenses = createExpenseService(repo);
      const orders = createOrderService(repo);
      const combos = createComboService(repo);
      const backup = createBackupService(repo);

      const f1 = await stock.createFlavor({ name: 'Morango', unitPriceCents: 350, initialStockQty: 15 });
      await sales.createSale({ items: [{ flavorId: f1.id, qty: 2 }], paymentMethod: 'CASH' });
      await sales.createSale({
        items: [{ flavorId: f1.id, qty: 3 }],
        paymentMethod: 'CREDIT',
        customerName: 'Juliana',
      });
      await expenses.createExpense({
        description: 'Leite condensado',
        category: 'INGREDIENT',
        amountCents: 450,
      });
      await orders.createOrder({
        customerName: 'Festa da Escola',
        deliveryDate: '2026-12-20',
        customDescription: '30 sortidos',
        totalCents: 9000,
        depositCents: 3000,
      });
      await combos.createCombo({
        name: '3 por R$ 9',
        category: 'ALL',
        minQty: 3,
        promoTotalCents: 900,
      });

      const payload = await backup.exportBackupPayload({ markBackupDone: true });
      t.assertEqual(payload.schemaVersion, BACKUP_SCHEMA_VERSION);
      t.assertEqual(payload.counts.expenses, 1);
      t.assertEqual(payload.counts.orders, 1);
      t.assertEqual(payload.counts.combos, 1);

      const rawJson = JSON.stringify(payload);

      // Simula limpeza completa das 9 object stores
      const allStores = Object.values(STORES);
      await repo.runTransaction(allStores, 'readwrite', (stores) => {
        for (const s of allStores) stores[s].clear();
      });

      t.assertEqual((await stock.listFlavors()).length, 0);
      t.assertEqual((await expenses.listExpenses()).length, 0);

      const validation = await backup.validateBackupJsonAsync(rawJson);
      t.assertEqual(validation.ok, true);
      t.assertEqual(validation.preview.flavorCount, 1);
      t.assertEqual(validation.preview.saleCount, 2);
      t.assertEqual(validation.preview.openDebtCents, 1050);
      t.assertEqual(validation.preview.expenseCount, 1);
      t.assertEqual(validation.preview.orderCount, 1);
      t.assertEqual(validation.preview.comboCount, 1);

      await backup.restoreBackupPayload(validation.payload);

      const restoredFlavors = await stock.listFlavors();
      t.assertEqual(restoredFlavors.length, 1);
      t.assertEqual(restoredFlavors[0].stockQty, 10);

      const restoredDebt = await debt.getGroupedOpenDebts();
      t.assertEqual(restoredDebt.totalReceivableCents, 1050);
      t.assertEqual(restoredDebt.groups[0].customer.name, 'Juliana');

      const restoredSummary = await reports.getPeriodSummary('today');
      t.assertEqual(restoredSummary.totalSoldCents, 1750);
      t.assertEqual(restoredSummary.totalCashInCents, 700);
      t.assertEqual(restoredSummary.expensesTotalCents, 450);
      t.assertEqual((await orders.listOrders()).length, 1);
      t.assertEqual((await combos.listCombos()).length, 1);
    });
  });

  t.test(S, 'exportBackupPayload padrão não zera contador até markBackupCompleted ser chamado', async () => {
    await t.withTempRepo(async (repo) => {
      const stock = createStockService(repo);
      const sales = createSalesService(repo);
      const backup = createBackupService(repo);

      const f = await stock.createFlavor({ name: 'Uva', unitPriceCents: 300, initialStockQty: 10 });
      await sales.createSale({ items: [{ flavorId: f.id, qty: 1 }], paymentMethod: 'CASH' });

      let settings = await repo.getSettings();
      t.assertEqual(settings.salesSinceLastBackup, 1);
      t.assertEqual(settings.lastBackupAt, null);

      const payload = await backup.exportBackupPayload();
      t.assert(typeof payload.checksum === 'string' && payload.checksum.length === 64);

      settings = await repo.getSettings();
      t.assertEqual(settings.salesSinceLastBackup, 1, 'Exportar sem markBackupDone não deve zerar contador');
      t.assertEqual(settings.lastBackupAt, null);

      await backup.markBackupCompleted('2026-05-15T18:00:00.000Z');
      settings = await repo.getSettings();
      t.assertEqual(settings.salesSinceLastBackup, 0);
      t.assertEqual(settings.lastBackupAt, '2026-05-15T18:00:00.000Z');
    });
  });

  t.test(S, 'Rejeita backup sem checksum, checksum curto/inválido ou adulterado preservando o banco', async () => {
    await t.withTempRepo(async (repo) => {
      const stock = createStockService(repo);
      const backup = createBackupService(repo);

      await stock.createFlavor({ name: 'Ninho', unitPriceCents: 400, initialStockQty: 9 });
      const payload = await backup.exportBackupPayload();

      // Sem checksum
      const noChecksum = structuredClone(payload);
      delete noChecksum.checksum;
      const checkMissing = backup.validateBackupJson(JSON.stringify(noChecksum));
      t.assertEqual(checkMissing.ok, false);
      t.assert(checkMissing.error.includes('checksum'));

      // Checksum curto / formato inválido
      const shortChecksum = structuredClone(payload);
      shortChecksum.checksum = 'abc123';
      const checkShort = backup.validateBackupJson(JSON.stringify(shortChecksum));
      t.assertEqual(checkShort.ok, false);

      // Dados adulterados sem atualizar checksum
      const tampered = structuredClone(payload);
      tampered.data.flavors[0].stockQty = 999;
      const checkTampered = backup.validateBackupJson(JSON.stringify(tampered));
      t.assertEqual(checkTampered.ok, false);
      t.assert(checkTampered.error.includes('integridade'));

      // JSON quebrado
      const checkBroken = backup.validateBackupJson('{json invalido');
      t.assertEqual(checkBroken.ok, false);

      // Dados locais continuam intactos
      const current = await stock.listFlavors();
      t.assertEqual(current.length, 1);
      t.assertEqual(current[0].stockQty, 9);
    });
  });

  t.test(S, 'Rejeita esquemas malformados, XSS em ID, cor inválida, duplicidades e prototype pollution', async () => {
    await t.withTempRepo(async (repo) => {
      const stock = createStockService(repo);
      const sales = createSalesService(repo);
      const backup = createBackupService(repo);

      const f = await stock.createFlavor({ name: 'Coco', unitPriceCents: 350, initialStockQty: 20 });
      await sales.createSale({
        items: [{ flavorId: f.id, qty: 2 }],
        paymentMethod: 'CREDIT',
        customerName: 'Lucas',
      });

      const base = await backup.exportBackupPayload();

      // 1. stockMovements malformado
      const badMov = structuredClone(base);
      badMov.data.stockMovements[0].type = 'INVALIDO';
      t.assertEqual(backup.validateBackupJson(signPayload(badMov)).ok, false);

      // 2. sales.items vazio
      const badSaleItems = structuredClone(base);
      badSaleItems.data.sales[0].items = [];
      t.assertEqual(backup.validateBackupJson(signPayload(badSaleItems)).ok, false);

      // 3. customers malformado
      const badCustomer = structuredClone(base);
      badCustomer.data.customers[0].normalizedName = '';
      t.assertEqual(backup.validateBackupJson(signPayload(badCustomer)).ok, false);

      // 4. ID malicioso (XSS)
      const xssId = structuredClone(base);
      xssId.data.flavors[0].id = 'id<script>alert(1)</script>';
      t.assertEqual(backup.validateBackupJson(signPayload(xssId)).ok, false);

      // 5. colorTag inválido (CSS injection)
      const badColor = structuredClone(base);
      badColor.data.flavors[0].colorTag = 'red;background:url(x)';
      t.assertEqual(backup.validateBackupJson(signPayload(badColor)).ok, false);

      // 6. Duplicidade de customers.normalizedName
      const dupCustomer = structuredClone(base);
      dupCustomer.data.customers.push({
        ...dupCustomer.data.customers[0],
        id: 'cust_dup_2',
      });
      t.assertEqual(backup.validateBackupJson(signPayload(dupCustomer)).ok, false);

      // 7. Duplicidade de debtEntries.saleId
      const dupDebtSale = structuredClone(base);
      dupDebtSale.data.debtEntries.push({
        ...dupDebtSale.data.debtEntries[0],
        id: 'debt_dup_2',
      });
      t.assertEqual(backup.validateBackupJson(signPayload(dupDebtSale)).ok, false);

      // 8. Prototype pollution em settings (__proto__ e constructor)
      const protoPayload = structuredClone(base);
      protoPayload.data.settings = [{ key: '__proto__', value: 'polluted' }];
      t.assertEqual(backup.validateBackupJson(signPayload(protoPayload)).ok, false);

      const ctorPayload = structuredClone(base);
      ctorPayload.data.settings = [{ key: 'constructor', value: 'polluted' }];
      t.assertEqual(backup.validateBackupJson(signPayload(ctorPayload)).ok, false);
    });
  });

  t.test(S, 'Migra payload schemaVersion 1 -> 2 e restaura atomicamente preservando integridade', async () => {
    await t.withTempRepo(async (repo) => {
      const stock = createStockService(repo);
      const backup = createBackupService(repo);
      const now = '2026-05-10T12:00:00.000Z';

      const v1Data = {
        flavors: [
          {
            id: 'flav_v1_1',
            name: 'Morango V1',
            normalizedName: 'morango v1',
            unitPriceCents: 300,
            stockQty: 14,
            minStockAlert: 5,
            colorTag: '#E11D48',
            isActive: true,
            createdAt: now,
            updatedAt: now,
          },
        ],
        stockMovements: [
          {
            id: 'mov_v1_1',
            flavorId: 'flav_v1_1',
            type: 'PRODUCTION_IN',
            qtyDelta: 14,
            referenceSaleId: null,
            createdAt: now,
            note: 'Inicial',
          },
        ],
        sales: [],
        debtEntries: [
          {
            id: 'debt_v1_1',
            saleId: 'legacy_v1_1',
            isLegacy: true,
            customerId: 'cust_v1_1',
            originalAmountCents: 600,
            paidAmountCents: 0,
            status: 'OPEN',
            payments: [],
            createdAt: now,
          },
        ],
        customers: [
          {
            id: 'cust_v1_1',
            name: 'Cliente V1',
            normalizedName: 'cliente v1',
            phone: '',
            note: '',
            createdAt: now,
            updatedAt: now,
          },
        ],
        settings: [{ key: 'sellerName', value: 'Vendedora V1' }],
      };

      const v1Payload = {
        app: 'sacole-facil',
        schemaVersion: 1,
        exportedAt: now,
        checksum: sha256Hex(JSON.stringify(v1Data)),
        data: v1Data,
      };

      const migratedDirect = migrateBackupPayload(v1Payload);
      t.assertEqual(migratedDirect.schemaVersion, 2);
      t.assertEqual(migratedDirect.data.flavors[0].costPriceCents, 0);
      t.assertEqual(migratedDirect.data.flavors[0].coolerQty, 0);
      t.assertEqual(migratedDirect.data.debtEntries[0].updatedAt, now);
      t.assert(Array.isArray(migratedDirect.data.expenses));
      t.assert(Array.isArray(migratedDirect.data.orders));
      t.assert(Array.isArray(migratedDirect.data.combos));

      const validation = backup.validateBackupJson(JSON.stringify(v1Payload));
      t.assertEqual(validation.ok, true);
      t.assertEqual(validation.preview.sourceSchemaVersion, 1);

      await backup.restoreBackupPayload(validation.payload);
      const list = await stock.listFlavors();
      t.assertEqual(list.length, 1);
      t.assertEqual(list[0].name, 'Morango V1');
      t.assertEqual((await repo.getSettings()).sellerName, 'Vendedora V1');
    });
  });

  t.test(S, 'exportSalesCsv neutraliza fórmulas, exporta centavos somáveis, atualiza cliente e rotula SPLIT', async () => {
    await t.withTempRepo(async (repo) => {
      const stock = createStockService(repo);
      const sales = createSalesService(repo);
      const debt = createDebtService(repo);
      const backup = createBackupService(repo);

      const f1 = await stock.createFlavor({ name: 'Açaí "Especial"; Top', unitPriceCents: 500, initialStockQty: 20 });
      const fFormula = await stock.createFlavor({ name: '=SUM(A1:A5)', unitPriceCents: 350, initialStockQty: 20 });

      // Venda 1: Pix com caractere especial e fórmula na observação
      await sales.createSale({
        items: [{ flavorId: f1.id, qty: 1 }],
        paymentMethod: 'PIX',
        note: '+CMD|calc',
      });

      // Venda 2: Pagamento dividido (SPLIT) com parcela fiado e posterior renomeação do cliente
      const splitCredit = await sales.createSale({
        items: [{ flavorId: fFormula.id, qty: 2 }],
        paymentMethod: 'SPLIT',
        splitPayments: [
          { method: 'CASH', amountCents: 300 },
          { method: 'CREDIT', amountCents: 400 },
        ],
        customerName: '-Ana Antiga',
        note: '@hack',
      });

      await debt.updateCustomer(splitCredit.customer.id, { name: 'Ana Clara Atualizada' });

      const csv = await backup.exportSalesCsv();
      t.assert(csv.startsWith('\uFEFF'), 'Deve incluir BOM UTF-8 para acentos no Excel');
      t.assert(csv.includes('"1x Açaí ""Especial""; Top"'));
      t.assert(csv.includes("'+CMD|calc"), 'Deve neutralizar fórmula iniciada com +');
      t.assert(csv.includes("'@hack"), 'Deve neutralizar fórmula iniciada com @');
      t.assert(csv.includes('2x =SUM(A1:A5)'), 'Contém item da venda');
      t.assert(csv.includes(';Misto (Dividido);'), 'Rótulo oficial para pagamento dividido');
      t.assert(csv.includes(';Ana Clara Atualizada;'), 'Nome atualizado do cliente sincronizado');
      t.assert(csv.includes(';7,00;'), 'Total formatado com vírgula sem prefixo R$ para somar no Excel');
      t.assert(csv.includes(';5,00;'));

      // Também verifica neutralização direta de = e - na célula quando no início do valor
      const formulaCustomer = await sales.createSale({
        items: [{ flavorId: f1.id, qty: 1 }],
        paymentMethod: 'CREDIT',
        customerName: '=1+1',
        note: '-2+3',
      });
      t.assertEqual(formulaCustomer.ok, true);
      const csv2 = await backup.exportSalesCsv();
      t.assert(csv2.includes("'=1+1"), 'Deve prefixar apóstrofo em célula iniciada com =');
      t.assert(csv2.includes("'-2+3"), 'Deve prefixar apóstrofo em célula iniciada com -');
    });
  });
}
