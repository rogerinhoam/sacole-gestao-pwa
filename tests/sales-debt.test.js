// @ts-check
import { STORES } from '../src/db/schema.js';
import { createDebtService } from '../src/services/debtService.js';
import { createReportService } from '../src/services/reportService.js';
import { createSalesService } from '../src/services/salesService.js';
import { createStockService } from '../src/services/stockService.js';

/**
 * Registra testes de vendas, descontos, estornos, fiado, caderninho e relatórios.
 * @param {ReturnType<import('./test-runner.js').createTestSuite>} t
 */
export function registerSalesAndDebtTests(t) {
  const S = 'Vendas, Estorno, Fiado e Relatórios';

  t.test(S, 'Venda multi-sabor subtrai atomicamente e estorno devolve exatamente ao estoque', async () => {
    await t.withTempRepo(async (repo) => {
      const stock = createStockService(repo);
      const sales = createSalesService(repo);

      const f1 = await stock.createFlavor({ name: 'Uva', unitPriceCents: 250, initialStockQty: 10 });
      const f2 = await stock.createFlavor({ name: 'Limão', unitPriceCents: 300, initialStockQty: 7 });

      const res = await sales.createSale({
        items: [
          { flavorId: f1.id, qty: 3 },
          { flavorId: f2.id, qty: 2 },
        ],
        paymentMethod: 'CASH',
        amountTenderedCents: 2000,
      });

      t.assertEqual(res.ok, true);
      t.assertEqual(res.sale.totalCents, 1350);
      t.assertEqual(res.sale.changeCents, 650);

      let list = await stock.listFlavors();
      t.assertEqual(list.find((f) => f.id === f1.id)?.stockQty, 7);
      t.assertEqual(list.find((f) => f.id === f2.id)?.stockQty, 5);

      const rev = await sales.cancelSale(res.sale.id);
      t.assertEqual(rev.ok, true);
      t.assertEqual(rev.sale.status, 'CANCELLED');

      list = await stock.listFlavors();
      t.assertEqual(list.find((f) => f.id === f1.id)?.stockQty, 10);
      t.assertEqual(list.find((f) => f.id === f2.id)?.stockQty, 7);

      // Estorno duplicado deve ser bloqueado
      await t.assertRejects(() => sales.cancelSale(res.sale.id), 'já foi estornada');
    });
  });

  t.test(S, 'Valida descontos, bloqueia CASH insuficiente, 100% em CREDIT e venda de sabor arquivado', async () => {
    await t.withTempRepo(async (repo) => {
      const stock = createStockService(repo);
      const sales = createSalesService(repo);

      const f1 = await stock.createFlavor({ name: 'Morango', unitPriceCents: 400, initialStockQty: 20 });
      const fArq = await stock.createFlavor({ name: 'Amendoim', unitPriceCents: 400, initialStockQty: 5 });
      await stock.archiveFlavor(fArq.id);

      // Desconto parcial válido
      const partialDisc = await sales.createSale({
        items: [{ flavorId: f1.id, qty: 3 }],
        paymentMethod: 'PIX',
        discountCents: 200,
      });
      t.assertEqual(partialDisc.ok, true);
      t.assertEqual(partialDisc.sale.subtotalCents, 1200);
      t.assertEqual(partialDisc.sale.discountCents, 200);
      t.assertEqual(partialDisc.sale.manualDiscountCents, 200);
      t.assertEqual(partialDisc.sale.totalCents, 1000);

      // Desconto maior que o subtotal deve ser rejeitado (nunca clampado silenciosamente)
      const overDisc = await sales.createSale({
        items: [{ flavorId: f1.id, qty: 2 }],
        paymentMethod: 'PIX',
        discountCents: 1500,
      });
      t.assertEqual(overDisc.ok, false);
      t.assertEqual(overDisc.code, 'VALIDATION_ERROR');

      // Desconto de 100% no Fiado (total R$ 0,00) deve ser rejeitado
      const zeroCredit = await sales.createSale({
        items: [{ flavorId: f1.id, qty: 2 }],
        paymentMethod: 'CREDIT',
        customerName: 'Pedro',
        discountCents: 800,
      });
      t.assertEqual(zeroCredit.ok, false);
      t.assertEqual(zeroCredit.code, 'VALIDATION_ERROR');

      // Dinheiro entregue menor que o total deve ser rejeitado
      const shortCash = await sales.createSale({
        items: [{ flavorId: f1.id, qty: 2 }],
        paymentMethod: 'CASH',
        amountTenderedCents: 500,
      });
      t.assertEqual(shortCash.ok, false);
      t.assertEqual(shortCash.code, 'VALIDATION_ERROR');

      // Sabor arquivado deve ser rejeitado
      const archivedSale = await sales.createSale({
        items: [{ flavorId: fArq.id, qty: 1 }],
        paymentMethod: 'CASH',
      });
      t.assertEqual(archivedSale.ok, false);
      t.assertEqual(archivedSale.code, 'VALIDATION_ERROR');
    });
  });

  t.test(S, 'Alterar preço futuro não modifica vendas antigas nem fiados em aberto', async () => {
    await t.withTempRepo(async (repo) => {
      const stock = createStockService(repo);
      const sales = createSalesService(repo);
      const debt = createDebtService(repo);
      const reports = createReportService(repo);

      const ninho = await stock.createFlavor({
        name: 'Leite Ninho',
        unitPriceCents: 350,
        initialStockQty: 20,
      });

      const creditRes = await sales.createSale({
        items: [{ flavorId: ninho.id, qty: 2 }],
        paymentMethod: 'CREDIT',
        customerName: 'Ana Paula',
      });
      t.assertEqual(creditRes.ok, true);
      t.assertEqual(creditRes.sale.totalCents, 700);

      await stock.updateFlavor(ninho.id, { unitPriceCents: 500 });

      const grouped = await debt.getGroupedOpenDebts();
      t.assertEqual(grouped.totalReceivableCents, 700, 'Fiado antigo permanece R$ 7,00');
      t.assertEqual(grouped.groups[0].entries[0].items[0].unitPriceCentsSnapshot, 350);

      const summary = await reports.getPeriodSummary('today');
      t.assertEqual(summary.totalSoldCents, 700, 'Relatório passado mantém preço original');
    });
  });

  t.test(S, 'Política flexível de estoque insuficiente e proteção contra clique duplo', async () => {
    await t.withTempRepo(async (repo) => {
      const stock = createStockService(repo);
      const sales = createSalesService(repo);

      const choc = await stock.createFlavor({
        name: 'Chocolate',
        unitPriceCents: 300,
        initialStockQty: 2,
      });

      const blocked = await sales.createSale({
        items: [{ flavorId: choc.id, qty: 4 }],
        paymentMethod: 'PIX',
      });
      t.assertEqual(blocked.ok, false);
      t.assertEqual(blocked.code, 'INSUFFICIENT_STOCK');
      t.assertEqual(blocked.shortages[0].resultingQty, -2);

      let list = await stock.listFlavors();
      t.assertEqual(list[0].stockQty, 2);

      const [first, second] = await Promise.all([
        sales.createSale({
          items: [{ flavorId: choc.id, qty: 4 }],
          paymentMethod: 'PIX',
          allowNegativeStock: true,
        }),
        sales.createSale({
          items: [{ flavorId: choc.id, qty: 4 }],
          paymentMethod: 'PIX',
          allowNegativeStock: true,
        }),
      ]);

      t.assertEqual(first.ok, true);
      t.assertEqual(second.ok, false);
      t.assertEqual(second.code, 'SUBMISSION_LOCKED');

      list = await stock.listFlavors();
      t.assertEqual(list[0].stockQty, -2, 'Estoque descontado apenas 1 vez');
    });
  });

  t.test(S, '2ª compra fiado preserva customer.note permanente, FIFO funciona e pagamento por debtId retorna saldo global', async () => {
    await t.withTempRepo(async (repo) => {
      const stock = createStockService(repo);
      const sales = createSalesService(repo);
      const debt = createDebtService(repo);

      const sabor = await stock.createFlavor({ name: 'Coco', unitPriceCents: 300, initialStockQty: 30 });

      const t1 = '2026-05-10T10:00:00.000Z';
      const t2 = '2026-05-11T10:00:00.000Z';

      // Compra 1: R$ 9,00 para "Maria Silva"
      const s1 = await sales.createSale({
        items: [{ flavorId: sabor.id, qty: 3 }],
        paymentMethod: 'CREDIT',
        customerName: 'Maria Silva',
        note: 'Primeira compra',
        createdAt: t1,
      });

      // Define observação permanente do cliente
      await debt.updateCustomer(s1.customer.id, { note: 'Vizinha do portão verde' });

      // Compra 2: R$ 6,00 para " maria  silva " com observação pontual da venda
      const s2 = await sales.createSale({
        items: [{ flavorId: sabor.id, qty: 2 }],
        paymentMethod: 'CREDIT',
        customerName: ' maria  silva ',
        note: 'Paga sexta-feira',
        createdAt: t2,
      });

      let grouped = await debt.getGroupedOpenDebts();
      t.assertEqual(grouped.customerCount, 1, 'Deve consolidar no mesmo cadastro');
      t.assertEqual(grouped.totalReceivableCents, 1500);
      t.assertEqual(grouped.groups[0].entries.length, 2);
      t.assertEqual(
        grouped.groups[0].customer.note,
        'Vizinha do portão verde',
        '2ª compra fiado não deve sobrescrever customer.note'
      );
      t.assertEqual(grouped.groups[0].entries[1].saleNote, 'Paga sexta-feira');

      // Pagamento direcionado para debtId da Compra 2 (R$ 6,00) quando há 2 dívidas abertas
      const specificPay = await debt.registerCustomerPayment({
        customerId: s1.customer.id,
        debtId: s2.debt.id,
        amountCents: 600,
        method: 'CASH',
      });
      t.assertEqual(specificPay.remainingDebtBalanceCents, 0, 'Compra 2 foi totalmente quitada');
      t.assertEqual(
        specificPay.remainingCustomerBalanceCents,
        900,
        'Saldo GLOBAL restante do cliente deve continuar R$ 9,00'
      );

      // Compra 3 (R$ 6,00) para validar bloqueio de pagamento excedente e FIFO
      const s3 = await sales.createSale({
        items: [{ flavorId: sabor.id, qty: 2 }],
        paymentMethod: 'CREDIT',
        customerName: 'Maria Silva',
        createdAt: '2026-05-12T10:00:00.000Z',
      });

      // Pagamento excedendo saldo total (R$ 15,00) deve ser rejeitado
      await t.assertRejects(
        () =>
          debt.registerCustomerPayment({
            customerId: s1.customer.id,
            amountCents: 1600,
            method: 'PIX',
          }),
        'maior que a dívida atual'
      );

      // Recebe R$ 11,00 em FIFO -> quita compra 1 (R$ 9,00) e abate R$ 2,00 da compra 3 (sobra R$ 4,00)
      const fifoPay = await debt.registerCustomerPayment({
        customerId: s1.customer.id,
        amountCents: 1100,
        method: 'PIX',
      });
      t.assertEqual(fifoPay.remainingCustomerBalanceCents, 400);

      grouped = await debt.getGroupedOpenDebts();
      t.assertEqual(grouped.groups[0].entries.length, 1);
      t.assertEqual(grouped.groups[0].entries[0].saleId, s3.sale.id);
      t.assertEqual(grouped.groups[0].entries[0].paidAmountCents, 200);

      // Tentar estornar compra 3 (já paga parcialmente) bloqueia sem resolução explícita
      const blockedCancel = await sales.cancelSale(s3.sale.id);
      t.assertEqual(blockedCancel.ok, false);
      t.assertEqual(blockedCancel.code, 'DEBT_HAS_PAYMENTS');
      t.assertEqual(blockedCancel.paidAmountCents, 200);

      // Com confirmação explícita, cancela e devolve os 2 sacolés ao freezer
      const forcedCancel = await sales.cancelSale(s3.sale.id, {
        creditResolution: 'CANCEL_AND_REFUND_PAYMENTS',
      });
      t.assertEqual(forcedCancel.ok, true);
      t.assertEqual((await stock.listFlavors())[0].stockQty, 25);
    });
  });

  t.test(S, 'updateCustomer bloqueia colisão, getPaidHistory, createLegacyDebt e getOpenDebtCustomerCount', async () => {
    await t.withTempRepo(async (repo) => {
      const debt = createDebtService(repo);
      const reports = createReportService(repo);

      const legacy1 = await debt.createLegacyDebt({
        customerName: 'Carla Dias',
        customerPhone: '(11) 99999-1111',
        amountCents: 1800,
        dueDate: '2026-05-01',
        note: 'Caderninho de abril',
      });
      const legacy2 = await debt.createLegacyDebt({
        customerName: 'Roberto Lima',
        amountCents: 700,
      });

      t.assert(legacy1.debt.saleId.startsWith('legacy_'));
      t.assertEqual(legacy1.debt.isLegacy, true);
      t.assertEqual(await debt.getOpenDebtCustomerCount(), 2);

      // Saldo anterior não deve inflar totalSoldCents
      const todayReport = await reports.getPeriodSummary('today');
      t.assertEqual(todayReport.totalSoldCents, 0);
      t.assertEqual(todayReport.totalOpenDebtAllTimeCents, 2500);

      // Colisão de nome no updateCustomer deve falhar
      await t.assertRejects(
        () => debt.updateCustomer(legacy2.customer.id, { name: '  carla  dias ' }),
        'Já existe outro cliente cadastrado'
      );

      // Pagar saldo anterior entra no caixa recebido e no histórico com isLegacy
      const nowIso = new Date().toISOString();
      await debt.registerCustomerPayment({
        customerId: legacy1.customer.id,
        amountCents: 1800,
        method: 'PIX',
        paidAt: nowIso,
      });

      t.assertEqual(await debt.getOpenDebtCustomerCount(), 1);
      const history = await debt.getPaidHistory();
      t.assertEqual(history.length, 1);
      t.assertEqual(history[0].customerName, 'Carla Dias');
      t.assertEqual(history[0].customerPhone, '(11) 99999-1111');
      t.assertEqual(history[0].isLegacy, true);
      t.assertEqual(history[0].amountCents, 1800);

      const reportAfterPay = await reports.getPeriodSummary('today');
      t.assertEqual(reportAfterPay.totalSoldCents, 0);
      t.assertEqual(reportAfterPay.debtReceivedTotalCents, 1800);
      t.assertEqual(reportAfterPay.totalCashInCents, 1800);
    });
  });

  t.test(S, 'Separa Vendido de Recebido e estorno de fiado PAID remove recebimento do caixa e histórico', async () => {
    await t.withTempRepo(async (repo) => {
      const stock = createStockService(repo);
      const sales = createSalesService(repo);
      const debt = createDebtService(repo);
      const reports = createReportService(repo);

      const abacaxi = await stock.createFlavor({
        name: 'Abacaxi',
        unitPriceCents: 400,
        initialStockQty: 20,
      });

      const now = new Date(2026, 4, 15, 15, 0, 0);
      const yesterday = new Date(2026, 4, 14, 15, 0, 0);

      // Ontem vendeu 2 sacolés no fiado (R$ 8,00)
      const oldCredit = await sales.createSale({
        items: [{ flavorId: abacaxi.id, qty: 2 }],
        paymentMethod: 'CREDIT',
        customerName: 'Carlos',
        createdAt: yesterday.toISOString(),
      });

      // Hoje vendeu 1 sacolé à vista no Pix (R$ 4,00)
      await sales.createSale({
        items: [{ flavorId: abacaxi.id, qty: 1 }],
        paymentMethod: 'PIX',
        createdAt: now.toISOString(),
      });

      // Hoje recebeu integralmente o fiado de ontem (R$ 8,00 em Dinheiro -> status PAID)
      await debt.registerCustomerPayment({
        customerId: oldCredit.customer.id,
        amountCents: 800,
        method: 'CASH',
        paidAt: now.toISOString(),
      });

      let summaryToday = await reports.getPeriodSummary('today', now);
      t.assertEqual(summaryToday.totalUnitsSold, 1, 'Apenas 1 sacolé vendido hoje');
      t.assertEqual(summaryToday.totalSoldCents, 400, 'Vendido hoje é R$ 4,00');
      t.assertEqual(summaryToday.debtReceivedTotalCents, 800, 'Recebido de fiado hoje é R$ 8,00');
      t.assertEqual(summaryToday.totalCashInCents, 1200, 'Caixa que entrou hoje soma R$ 12,00');
      t.assertEqual(summaryToday.totalCashMethodInCents, 800);
      t.assertEqual(summaryToday.totalPixMethodInCents, 400);
      t.assertEqual(summaryToday.totalOpenDebtAllTimeCents, 0);

      // Estorna a compra fiado PAID: deve sumir do histórico de pagos e do caixa recebido hoje
      const rev = await sales.cancelSale(oldCredit.sale.id, {
        creditResolution: 'CANCEL_AND_REFUND_PAYMENTS',
      });
      t.assertEqual(rev.ok, true);
      t.assertEqual(rev.reversedPaymentsCents, 800);

      const historyAfter = await debt.getPaidHistory();
      t.assertEqual(historyAfter.length, 0, 'Pagamento de fiado estornado deve sumir do histórico');

      summaryToday = await reports.getPeriodSummary('today', now);
      t.assertEqual(summaryToday.debtReceivedTotalCents, 0);
      t.assertEqual(summaryToday.totalCashInCents, 400, 'Caixa deve refletir apenas os R$ 4,00 no Pix');
    });
  });

  t.test(S, 'Estorno com flavorId repetido nos itens devolve soma completa sem lost update', async () => {
    await t.withTempRepo(async (repo) => {
      const stock = createStockService(repo);
      const sales = createSalesService(repo);

      const f = await stock.createFlavor({
        name: 'Maracujá Cremoso',
        unitPriceCents: 350,
        initialStockQty: 20,
      });

      // Cria venda normal com 5 unidades (estoque cai para 15) e simula registro legado com flavorId duplicado
      const saleRes = await sales.createSale({
        items: [{ flavorId: f.id, qty: 5 }],
        paymentMethod: 'CASH',
      });
      t.assertEqual(saleRes.ok, true);

      await repo.runTransaction([STORES.SALES], 'readwrite', (stores) => {
        stores[STORES.SALES].put({
          ...saleRes.sale,
          items: [
            {
              flavorId: f.id,
              flavorNameSnapshot: f.name,
              qty: 2,
              unitPriceCentsSnapshot: 350,
              unitCostCentsSnapshot: 0,
              lineTotalCents: 700,
            },
            {
              flavorId: f.id,
              flavorNameSnapshot: f.name,
              qty: 3,
              unitPriceCentsSnapshot: 350,
              unitCostCentsSnapshot: 0,
              lineTotalCents: 1050,
            },
          ],
        });
      });

      await sales.cancelSale(saleRes.sale.id);
      const updated = (await stock.listFlavors()).find((it) => it.id === f.id);
      t.assertEqual(updated?.stockQty, 20, 'Deve devolver 2 + 3 = 5 unidades sem lost update');
    });
  });

  t.test(S, 'Mensagens WhatsApp (cobrança com Pix/atraso + recibo) e getLastCompletedSale em O(1)', async () => {
    await t.withTempRepo(async (repo) => {
      const stock = createStockService(repo);
      const sales = createSalesService(repo);
      const debt = createDebtService(repo);

      const f = await stock.createFlavor({ name: 'Uva', unitPriceCents: 300, initialStockQty: 30 });
      const s1 = await sales.createSale({
        items: [{ flavorId: f.id, qty: 1 }],
        paymentMethod: 'CASH',
        createdAt: '2026-05-15T10:00:00.000Z',
      });
      const s2 = await sales.createSale({
        items: [{ flavorId: f.id, qty: 2 }],
        paymentMethod: 'PIX',
        createdAt: '2026-05-15T11:00:00.000Z',
      });
      await sales.cancelSale(s2.sale.id);

      const lastCompleted = await sales.getLastCompletedSale();
      t.assertEqual(lastCompleted?.id, s1.sale.id, 'Deve pular a venda estornada e retornar a última concluída');

      await debt.createLegacyDebt({
        customerName: 'Fernanda Alves',
        amountCents: 1500,
        dueDate: '2026-05-10',
        note: 'Caderninho',
      });
      const grouped = await debt.getGroupedOpenDebts(new Date(2026, 4, 15, 12, 0, 0));
      const msgOverdue = debt.buildWhatsAppDebtMessage(grouped.groups[0], {
        sellerName: 'Dona Lúcia',
        pixKey: 'lucia@pix.br',
      });

      t.assert(msgOverdue.includes('passaram da data combinada'));
      t.assert(msgOverdue.includes('Saldo anterior (Caderninho)'));
      t.assert(msgOverdue.includes('Chave Pix para pagamento: lucia@pix.br'));
      t.assert(msgOverdue.includes('Dona Lúcia'));

      const receiptMsg = debt.buildWhatsAppReceiptMessage({
        customerName: 'Fernanda Alves',
        amountCents: 1000,
        remainingCents: 500,
        method: 'PIX',
        paidAt: '2026-05-15T14:00:00.000Z',
        sellerName: 'Dona Lúcia',
      });
      t.assert(receiptMsg.includes('Olá, Fernanda!'));
      t.assert(receiptMsg.includes('R$ 10,00'));
      t.assert(receiptMsg.includes('via Pix'));
      t.assert(receiptMsg.includes('Saldo restante em aberto: *R$ 5,00*'));
    });
  });

  t.test(S, 'getPeriodSummary suporta yesterday/7d/month com rateio e getFlavorPopularityMap indexado', async () => {
    await t.withTempRepo(async (repo) => {
      const stock = createStockService(repo);
      const sales = createSalesService(repo);
      const reports = createReportService(repo);

      const f1 = await stock.createFlavor({ name: 'Morango', unitPriceCents: 400, initialStockQty: 50 });
      const f2 = await stock.createFlavor({ name: 'Ninho', unitPriceCents: 400, initialStockQty: 50 });

      const now = new Date(2026, 4, 15, 16, 0, 0);
      const yesterday = new Date(2026, 4, 14, 11, 0, 0);
      const fourDaysAgo = new Date(2026, 4, 11, 11, 0, 0);
      const monthBeginning = new Date(2026, 4, 2, 11, 0, 0);

      await sales.createSale({
        items: [{ flavorId: f1.id, qty: 2 }],
        paymentMethod: 'CASH',
        createdAt: yesterday.toISOString(),
      });
      await sales.createSale({
        items: [{ flavorId: f2.id, qty: 3 }],
        paymentMethod: 'PIX',
        createdAt: fourDaysAgo.toISOString(),
      });
      await sales.createSale({
        items: [{ flavorId: f1.id, qty: 1 }],
        paymentMethod: 'CASH',
        createdAt: monthBeginning.toISOString(),
      });
      await sales.createSale({
        items: [
          { flavorId: f1.id, qty: 1 },
          { flavorId: f2.id, qty: 1 },
        ],
        paymentMethod: 'PIX',
        discountCents: 100,
        createdAt: now.toISOString(),
      });

      const sumYesterday = await reports.getPeriodSummary('yesterday', now);
      t.assertEqual(sumYesterday.periodLabel, 'Ontem');
      t.assertEqual(sumYesterday.totalUnitsSold, 2);
      t.assertEqual(sumYesterday.totalSoldCents, 800);

      const sum7d = await reports.getPeriodSummary('7d', now);
      t.assertEqual(sum7d.totalUnitsSold, 7);
      t.assertEqual(sum7d.totalSoldCents, 800 + 1200 + 700);

      const sumMonth = await reports.getPeriodSummary('month', now);
      t.assertEqual(sumMonth.totalUnitsSold, 8);
      t.assertEqual(sumMonth.totalSoldCents, 800 + 1200 + 400 + 700);
      const rankingRevenueSum = sumMonth.flavorRanking.reduce((s, r) => s + r.revenueCents, 0);
      t.assertEqual(rankingRevenueSum, sumMonth.totalSoldCents, 'Rateio de desconto mantém soma exata');

      const pop = await reports.getFlavorPopularityMap(now);
      t.assertEqual(pop.get(f1.id), 4);
      t.assertEqual(pop.get(f2.id), 4);
    });
  });
}
