// @ts-check
import { STORES } from '../db/schema.js';
import { daysSince, getPeriodBounds, isIsoInBounds } from '../utils/dates.js';
import { formatCents } from '../utils/money.js';

/**
 * Rateia exatamente `saleTotalCents` entre os itens da venda mantendo soma inteira idêntica
 * ao valor líquido (método dos maiores restos, sem distorcer centavos por arredondamento).
 * @param {Array<{ lineTotalCents: number }>} items
 * @param {number} saleTotalCents
 * @returns {number[]}
 */
function allocateProratedItemRevenues(items, saleTotalCents) {
  if (items.length === 0) return [];
  const grossSum = items.reduce((sum, it) => sum + (it.lineTotalCents || 0), 0);
  if (grossSum <= 0 || saleTotalCents === grossSum) {
    return items.map((it) => Math.max(0, it.lineTotalCents || 0));
  }

  const shares = items.map((it, idx) => {
    const exact = ((it.lineTotalCents || 0) * saleTotalCents) / grossSum;
    const floored = Math.floor(exact);
    return {
      idx,
      gross: it.lineTotalCents || 0,
      floored,
      remainder: exact - floored,
    };
  });

  const flooredSum = shares.reduce((sum, s) => sum + s.floored, 0);
  let leftover = Math.max(0, saleTotalCents - flooredSum);

  const order = [...shares].sort((a, b) => {
    if (b.remainder !== a.remainder) return b.remainder - a.remainder;
    if (b.gross !== a.gross) return b.gross - a.gross;
    return a.idx - b.idx;
  });

  const out = shares.map((s) => s.floored);
  for (let i = 0; i < order.length && leftover > 0; i += 1) {
    out[order[i].idx] += 1;
    leftover -= 1;
  }
  return out;
}

/**
 * Serviço de Resumo Financeiro, Ranking de Sabores, Gastos e Inteligência de Produção.
 * Separa rigorosamente "Vendido no Período" de "Recebido no Período" (caixa real).
 * @param {ReturnType<import('../db/repository.js').createRepository>} repo
 */
export function createReportService(repo) {
  /**
   * Gera o consolidado completo para o período selecionado.
   * @param {'today' | 'yesterday' | '7d' | 'month'} [periodKey]
   * @param {Date} [now]
   */
  async function getPeriodSummary(periodKey = 'today', now = new Date()) {
    const bounds = getPeriodBounds(periodKey, now);
    const bounds14d = {
      startMs: new Date(now.getFullYear(), now.getMonth(), now.getDate() - 13, 0, 0, 0, 0).getTime(),
      endMs: new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999).getTime(),
    };

    const minSalesStartIso = new Date(Math.min(bounds.startMs, bounds14d.startMs)).toISOString();
    const expensesStartIso = new Date(bounds.startMs).toISOString();

    const [recentAndPeriodSales, debtEntries, flavors, customers, expensesRaw] = await Promise.all([
      repo.getAllByIndexRange(
        STORES.SALES,
        'by_createdAt',
        IDBKeyRange.lowerBound(minSalesStartIso)
      ),
      repo.getAll(STORES.DEBT_ENTRIES),
      repo.getAll(STORES.FLAVORS),
      repo.getAll(STORES.CUSTOMERS),
      repo.getAllByIndexRange(
        STORES.EXPENSES,
        'by_createdAt',
        IDBKeyRange.lowerBound(expensesStartIso)
      ),
    ]);

    const debtBySaleId = new Map(debtEntries.map((d) => [d.saleId, d]));
    const flavorMap = new Map(flavors.map((f) => [f.id, f]));
    const customerMap = new Map(customers.map((c) => [c.id, c]));

    const salesInPeriod = recentAndPeriodSales
      .filter((s) => isIsoInBounds(s.createdAt, bounds))
      .map((s) => ({
        ...s,
        customerName:
          s.customerId && customerMap.has(s.customerId)
            ? customerMap.get(s.customerId).name
            : s.customerName,
      }))
      .sort((a, b) => (a.createdAt > b.createdAt ? -1 : a.createdAt < b.createdAt ? 1 : 0));

    let salesCount = 0;
    let totalUnitsSold = 0;
    let totalSoldCents = 0;
    let cashSalesCents = 0;
    let pixSalesCents = 0;
    let creditSoldCents = 0;
    let creditSoldStillOpenCents = 0;
    let estimatedCostCents = 0;

    /** @type {Map<string, { flavorId: string, flavorName: string, units: number, revenueCents: number }>} */
    const flavorTotals = new Map();

    for (const sale of salesInPeriod) {
      if (sale.status !== 'COMPLETED') continue;
      salesCount += 1;
      totalSoldCents += sale.totalCents;

      if (sale.paymentMethod === 'CASH') {
        cashSalesCents += sale.totalCents;
      } else if (sale.paymentMethod === 'PIX') {
        pixSalesCents += sale.totalCents;
      } else if (sale.paymentMethod === 'CREDIT') {
        creditSoldCents += sale.totalCents;
        const linkedDebt = debtBySaleId.get(sale.id);
        if (linkedDebt && linkedDebt.status !== 'CANCELLED') {
          creditSoldStillOpenCents += Math.max(0, linkedDebt.originalAmountCents - linkedDebt.paidAmountCents);
        }
      } else if (sale.paymentMethod === 'SPLIT') {
        let hasCreditPart = false;
        for (const part of sale.splitPayments || []) {
          if (part.method === 'CASH') {
            cashSalesCents += part.amountCents;
          } else if (part.method === 'PIX') {
            pixSalesCents += part.amountCents;
          } else if (part.method === 'CREDIT') {
            creditSoldCents += part.amountCents;
            hasCreditPart = true;
          }
        }
        if (hasCreditPart) {
          const linkedDebt = debtBySaleId.get(sale.id);
          if (linkedDebt && linkedDebt.status !== 'CANCELLED') {
            creditSoldStillOpenCents += Math.max(
              0,
              linkedDebt.originalAmountCents - linkedDebt.paidAmountCents
            );
          }
        }
      }

      const items = Array.isArray(sale.items) ? sale.items : [];
      const proratedRevenues = allocateProratedItemRevenues(items, sale.totalCents);

      for (let i = 0; i < items.length; i += 1) {
        const item = items[i];
        const netItemCents = proratedRevenues[i] ?? item.lineTotalCents;
        const unitCost = Number.isSafeInteger(item.unitCostCentsSnapshot)
          ? item.unitCostCentsSnapshot
          : (flavorMap.get(item.flavorId)?.costPriceCents || 0);

        totalUnitsSold += item.qty;
        estimatedCostCents += unitCost * item.qty;

        const existing = flavorTotals.get(item.flavorId) || {
          flavorId: item.flavorId,
          flavorName: item.flavorNameSnapshot,
          units: 0,
          revenueCents: 0,
        };
        existing.units += item.qty;
        existing.revenueCents += netItemCents;
        existing.flavorName = flavorMap.get(item.flavorId)?.name || item.flavorNameSnapshot;
        flavorTotals.set(item.flavorId, existing);
      }
    }

    // Recebimentos de fiado realizados dentro do período
    let debtReceivedCashCents = 0;
    let debtReceivedPixCents = 0;
    let debtReceivedCount = 0;
    let totalOpenDebtAllTimeCents = 0;

    for (const debt of debtEntries) {
      if (debt.status === 'CANCELLED') continue;
      if (debt.status === 'OPEN' || debt.status === 'PARTIAL') {
        totalOpenDebtAllTimeCents += Math.max(0, debt.originalAmountCents - debt.paidAmountCents);
      }

      const payments = Array.isArray(debt.payments) ? debt.payments : [];
      for (const p of payments) {
        if (!isIsoInBounds(p.paidAt, bounds)) continue;
        debtReceivedCount += 1;
        if (p.method === 'CASH') {
          debtReceivedCashCents += p.amountCents;
        } else if (p.method === 'PIX') {
          debtReceivedPixCents += p.amountCents;
        }
      }
    }

    const expensesInPeriod = expensesRaw
      .filter((e) => isIsoInBounds(e.createdAt, bounds))
      .sort((a, b) => (a.createdAt > b.createdAt ? -1 : a.createdAt < b.createdAt ? 1 : 0));

    const expensesTotalCents = expensesInPeriod.reduce(
      (sum, e) => sum + (Number.isSafeInteger(e.amountCents) ? e.amountCents : 0),
      0
    );

    const debtReceivedTotalCents = debtReceivedCashCents + debtReceivedPixCents;
    const totalCashInCents = cashSalesCents + pixSalesCents + debtReceivedTotalCents;
    const totalCashMethodInCents = cashSalesCents + debtReceivedCashCents;
    const totalPixMethodInCents = pixSalesCents + debtReceivedPixCents;
    const netCashCents = totalCashInCents - expensesTotalCents;
    const estimatedProfitCents = totalSoldCents - estimatedCostCents;

    const flavorRanking = Array.from(flavorTotals.values()).sort((a, b) => {
      if (b.units !== a.units) return b.units - a.units;
      return b.revenueCents - a.revenueCents;
    });

    const maxFlavorUnits = flavorRanking[0]?.units || 1;
    const flavorRankingWithShare = flavorRanking.map((row) => ({
      ...row,
      percentOfLeader: Math.max(6, Math.round((row.units / maxFlavorUnits) * 100)),
    }));

    // Inteligência simples de produção (últimos 14 dias x estoque atual)
    /** @type {Map<string, number>} */
    const units14d = new Map();
    for (const s of recentAndPeriodSales) {
      if (s.status !== 'COMPLETED' || !isIsoInBounds(s.createdAt, bounds14d)) continue;
      for (const it of s.items || []) {
        units14d.set(it.flavorId, (units14d.get(it.flavorId) || 0) + it.qty);
      }
    }

    const productionSuggestions = flavors
      .filter((f) => f.isActive !== false && f.stockQty <= f.minStockAlert)
      .map((f) => ({
        flavorId: f.id,
        name: f.name,
        stockQty: f.stockQty,
        minStockAlert: f.minStockAlert,
        soldLast14Days: units14d.get(f.id) || 0,
      }))
      .sort((a, b) => {
        if (b.soldLast14Days !== a.soldLast14Days) return b.soldLast14Days - a.soldLast14Days;
        return a.stockQty - b.stockQty;
      });

    return {
      periodKey,
      periodLabel: bounds.label,
      salesCount,
      totalUnitsSold,
      totalSoldCents,
      cashSalesCents,
      pixSalesCents,
      creditSoldCents,
      creditSalesCents: creditSoldCents,
      creditSoldStillOpenCents,
      debtReceivedCashCents,
      debtReceivedPixCents,
      debtReceivedTotalCents,
      debtReceivedCount,
      totalCashInCents,
      totalCashMethodInCents,
      totalPixMethodInCents,
      expensesTotalCents,
      expensesInPeriod,
      netCashCents,
      estimatedCostCents,
      estimatedProfitCents,
      totalOpenDebtAllTimeCents,
      flavorRanking: flavorRankingWithShare,
      productionSuggestions,
      salesInPeriod,
      recentSales: salesInPeriod,
    };
  }

  /**
   * Mapa de popularidade dos últimos 30 dias para ordenar sabores na tela Vender.
   * Usa intervalo indexado em `by_createdAt` para escalar com histórico longo.
   * @param {Date} [now]
   * @returns {Promise<Map<string, number>>}
   */
  async function getFlavorPopularityMap(now = new Date()) {
    const startMs = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 29, 0, 0, 0, 0).getTime();
    const endMs = now.getTime();
    const startIso = new Date(startMs).toISOString();

    const sales = await repo.getAllByIndexRange(
      STORES.SALES,
      'by_createdAt',
      IDBKeyRange.lowerBound(startIso)
    );
    /** @type {Map<string, number>} */
    const popularity = new Map();

    for (const s of sales) {
      if (s.status !== 'COMPLETED' || !isIsoInBounds(s.createdAt, { startMs, endMs })) continue;
      for (const it of s.items || []) {
        popularity.set(it.flavorId, (popularity.get(it.flavorId) || 0) + it.qty);
      }
    }
    return popularity;
  }

  /**
   * Calcula velocidade de saída de estoque nos últimos 14 dias (ajustado pelos dias desde a 1ª venda),
   * estimativa de dias restantes de estoque e sabores parados (`slowMovers`).
   * @param {Date} [now]
   */
  async function getStockVelocityStats(now = new Date()) {
    const start14dMs = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 13, 0, 0, 0, 0).getTime();
    const endTodayMs = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999).getTime();
    const start14dIso = new Date(start14dMs).toISOString();

    const [firstCompletedSale, recentSales, flavors] = await Promise.all([
      repo.runTransaction([STORES.SALES], 'readonly', (stores, setResult) => {
        const idx = stores[STORES.SALES].index('by_createdAt');
        const req = idx.openCursor(null, 'next');
        req.onsuccess = () => {
          const cursor = req.result;
          if (!cursor) {
            setResult(null);
            return;
          }
          if (cursor.value && cursor.value.status === 'COMPLETED') {
            setResult(cursor.value);
            return;
          }
          cursor.continue();
        };
      }),
      repo.getAllByIndexRange(STORES.SALES, 'by_createdAt', IDBKeyRange.lowerBound(start14dIso)),
      repo.getAll(STORES.FLAVORS),
    ]);

    const daysSinceFirst = firstCompletedSale ? (daysSince(firstCompletedSale.createdAt, now) ?? 0) + 1 : 1;
    const windowDays = Math.max(1, Math.min(14, daysSinceFirst));

    /** @type {Map<string, number>} */
    const units14d = new Map();
    for (const s of recentSales) {
      if (s.status !== 'COMPLETED' || !isIsoInBounds(s.createdAt, { startMs: start14dMs, endMs: endTodayMs })) {
        continue;
      }
      for (const it of s.items || []) {
        units14d.set(it.flavorId, (units14d.get(it.flavorId) || 0) + it.qty);
      }
    }

    /** @type {Record<string, { flavorId: string, name: string, stockQty: number, soldLast14Days: number, dailyAvg: number, estimatedDaysLeft: number | null }>} */
    const byFlavorId = {};
    const items = [];
    const slowMovers = [];

    for (const f of flavors) {
      if (f.isActive === false) continue;
      const soldLast14Days = units14d.get(f.id) || 0;
      const rawDailyAvg = soldLast14Days / windowDays;
      const dailyAvg = Number(rawDailyAvg.toFixed(2));
      const estimatedDaysLeft =
        rawDailyAvg > 0 ? Math.max(0, Math.round(f.stockQty / rawDailyAvg)) : null;

      const stat = {
        flavorId: f.id,
        name: f.name,
        stockQty: f.stockQty,
        soldLast14Days,
        dailyAvg,
        estimatedDaysLeft,
      };

      byFlavorId[f.id] = stat;
      items.push(stat);

      if (f.stockQty > 0 && soldLast14Days === 0) {
        slowMovers.push(stat);
      }
    }

    items.sort((a, b) => b.soldLast14Days - a.soldLast14Days);
    slowMovers.sort((a, b) => b.stockQty - a.stockQty);

    return {
      windowDays,
      byFlavorId,
      items,
      slowMovers,
    };
  }

  /**
   * Gera texto limpo de fechamento pronto para enviar no WhatsApp ou anotar.
   * Inclui gastos e sobra real quando houver despesas lançadas no período.
   * @param {Awaited<ReturnType<typeof getPeriodSummary>>} summary
   * @param {string} [sellerName]
   * @returns {string}
   */
  function buildClosingSummaryText(summary, sellerName = '') {
    const cleanSeller = String(sellerName ?? '').trim();
    const lines = [
      cleanSeller
        ? `Resumo Sacolé Fácil — ${cleanSeller} (${summary.periodLabel})`
        : `Resumo Sacolé Fácil (${summary.periodLabel})`,
      `--------------------------------`,
      `Sacolés vendidos: ${summary.totalUnitsSold} un (${summary.salesCount} vendas)`,
      `Total vendido: ${formatCents(summary.totalSoldCents)}`,
      `  • À vista Dinheiro: ${formatCents(summary.cashSalesCents)}`,
      `  • À vista Pix: ${formatCents(summary.pixSalesCents)}`,
      `  • Vendido no Fiado: ${formatCents(summary.creditSoldCents)}`,
      ``,
      `Fiados recebidos no período: ${formatCents(summary.debtReceivedTotalCents)}`,
      `*Caixa que entrou no período: ${formatCents(summary.totalCashInCents)}*`,
      `  • Total em Dinheiro: ${formatCents(summary.totalCashMethodInCents)}`,
      `  • Total em Pix: ${formatCents(summary.totalPixMethodInCents)}`,
    ];

    if (summary.expensesTotalCents > 0) {
      lines.push('');
      lines.push(`Gastos lançados no período: -${formatCents(summary.expensesTotalCents)}`);
      lines.push(`*Sobra real (Caixa - Gastos): ${formatCents(summary.netCashCents)}*`);
    }

    lines.push('');
    lines.push(`Total geral a receber na rua: ${formatCents(summary.totalOpenDebtAllTimeCents)}`);

    if (summary.flavorRanking.length > 0) {
      lines.push('');
      lines.push('Sabores mais vendidos:');
      for (const item of summary.flavorRanking.slice(0, 5)) {
        lines.push(`  • ${item.flavorName}: ${item.units} un (${formatCents(item.revenueCents)})`);
      }
    }

    return lines.join('\n');
  }

  return {
    getPeriodSummary,
    getFlavorPopularityMap,
    getStockVelocityStats,
    buildClosingSummaryText,
  };
}
