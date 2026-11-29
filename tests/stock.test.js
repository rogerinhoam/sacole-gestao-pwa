// @ts-check
import { createRepository } from '../src/db/repository.js';
import { buildDailyMenuText, createStockService } from '../src/services/stockService.js';
import { generateId } from '../src/utils/text.js';

/**
 * Executa um caso de teste de estoque em um banco IndexedDB temporário e isolado,
 * removendo-o completamente ao finalizar.
 * @param {(repo: ReturnType<typeof createRepository>) => Promise<void>} fn
 */
async function withIsolatedStockRepo(fn) {
  const dbName = `test_stock_${generateId()}`;
  const repo = createRepository(dbName);
  await repo.open();
  try {
    await fn(repo);
  } finally {
    await repo.close();
    await new Promise((resolve) => {
      const del = indexedDB.deleteDatabase(dbName);
      del.onsuccess = () => resolve(undefined);
      del.onerror = () => resolve(undefined);
      del.onblocked = () => resolve(undefined);
    });
  }
}

/**
 * Registra testes de estoque (Freezer, Bolsa Térmica, Lote, Preços e Cardápio).
 * @param {ReturnType<import('./test-runner.js').createTestSuite>} t
 */
export function registerStockTests(t) {
  const S = 'Estoque (Freezer e Bolsa Térmica)';

  t.test(S, 'Cadastra sabor com custo opcional, grava estoque inicial e bloqueia duplicidade', async () => {
    await withIsolatedStockRepo(async (repo) => {
      const stock = createStockService(repo);
      const morango = await stock.createFlavor({
        name: 'Morango com Ninho',
        unitPriceCents: 350,
        costPriceCents: 140,
        initialStockQty: 12,
        minStockAlert: 4,
        colorTag: '#E11D48',
        category: 'Gourmet',
      });

      t.assertEqual(morango.stockQty, 12);
      t.assertEqual(morango.costPriceCents, 140);
      t.assertEqual(morango.coolerQty, 0);
      const movs = await stock.getFlavorMovements(morango.id);
      t.assertEqual(movs.length, 1);
      t.assertEqual(movs[0].type, 'PRODUCTION_IN');
      t.assertEqual(movs[0].qtyDelta, 12);

      await t.assertRejects(
        () =>
          stock.createFlavor({
            name: '  morángo   com ninho ',
            unitPriceCents: 350,
          }),
        'Já existe um sabor ativo'
      );

      await t.assertRejects(
        () =>
          stock.createFlavor({
            name: 'Teste Cor Inválida',
            unitPriceCents: 300,
            colorTag: 'red;background:url(x)',
          }),
        'Cor de etiqueta inválida'
      );
    });
  });

  t.test(S, 'updateFlavor atualiza campos, valida colorTag e bloqueia conflito de nome ativo', async () => {
    await withIsolatedStockRepo(async (repo) => {
      const stock = createStockService(repo);
      const uva = await stock.createFlavor({
        name: 'Uva',
        unitPriceCents: 300,
        initialStockQty: 10,
      });
      await stock.createFlavor({
        name: 'Limão',
        unitPriceCents: 250,
        initialStockQty: 10,
      });

      const updated = await stock.updateFlavor(uva.id, {
        name: 'Uva Roxa',
        unitPriceCents: 350,
        costPriceCents: 110,
        minStockAlert: 3,
        colorTag: '#7C3AED',
        category: 'Frutas',
      });
      t.assertEqual(updated.name, 'Uva Roxa');
      t.assertEqual(updated.unitPriceCents, 350);
      t.assertEqual(updated.costPriceCents, 110);
      t.assertEqual(updated.colorTag, '#7C3AED');

      await t.assertRejects(
        () => stock.updateFlavor(uva.id, { name: '  limão ' }),
        'Já existe outro sabor ativo'
      );

      await t.assertRejects(
        () => stock.updateFlavor(uva.id, { colorTag: '#123' }),
        'Cor de etiqueta inválida'
      );
    });
  });

  t.test(S, 'Reposição PRODUCTION_IN e ajuste LOSS_ADJUST atualizam saldo e rejeitam entradas inválidas', async () => {
    await withIsolatedStockRepo(async (repo) => {
      const stock = createStockService(repo);
      const maracuja = await stock.createFlavor({
        name: 'Maracujá',
        unitPriceCents: 300,
        initialStockQty: 5,
      });

      const rep = await stock.replenishStock(maracuja.id, 20, 'Leva da manhã');
      t.assertEqual(rep.flavor.stockQty, 25);

      const adj = await stock.adjustStock(maracuja.id, -3, 'Consumo próprio');
      t.assertEqual(adj.flavor.stockQty, 22);

      const movs = await stock.getFlavorMovements(maracuja.id);
      t.assertEqual(movs.length, 3);
      t.assert(movs.some((m) => m.type === 'PRODUCTION_IN' && m.qtyDelta === 20));
      t.assert(movs.some((m) => m.type === 'LOSS_ADJUST' && m.qtyDelta === -3));

      await t.assertRejects(() => stock.replenishStock(maracuja.id, 0), 'maior que zero');
      await t.assertRejects(() => stock.replenishStock(maracuja.id, -5), 'maior que zero');
      await t.assertRejects(() => stock.adjustStock(maracuja.id, 0), 'diferente de zero');
    });
  });

  t.test(S, 'Arquivamento bloqueia reposição/ajuste, protege colisão no restore e mantém histórico', async () => {
    await withIsolatedStockRepo(async (repo) => {
      const stock = createStockService(repo);
      const coco = await stock.createFlavor({
        name: 'Coco Queimado',
        unitPriceCents: 400,
        initialStockQty: 8,
      });

      await stock.archiveFlavor(coco.id);
      const ativos = await stock.listFlavors({ includeArchived: false });
      const todos = await stock.listFlavors({ includeArchived: true });
      t.assertEqual(ativos.length, 0);
      t.assertEqual(todos.length, 1);
      t.assertEqual(todos[0].stockQty, 8);

      await t.assertRejects(() => stock.replenishStock(coco.id, 5), 'arquivado');
      await t.assertRejects(() => stock.adjustStock(coco.id, 2), 'arquivado');

      // Reativação sem conflito funciona normalmente
      await stock.restoreFlavor(coco.id);
      t.assertEqual((await stock.listFlavors({ includeArchived: false })).length, 1);

      // Se arquivar novamente e criar outro ativo com mesmo nome, restore deve bloquear colisão
      await stock.archiveFlavor(coco.id);
      await stock.createFlavor({
        name: 'Coco Queimado',
        unitPriceCents: 450,
        initialStockQty: 3,
      });

      await t.assertRejects(() => stock.restoreFlavor(coco.id), 'Já existe um sabor ativo');
    });
  });

  t.test(S, 'replenishBatch repõe múltiplos sabores atomicamente e aborta se houver arquivado', async () => {
    await withIsolatedStockRepo(async (repo) => {
      const stock = createStockService(repo);
      const f1 = await stock.createFlavor({ name: 'Abacaxi', unitPriceCents: 300, initialStockQty: 4 });
      const f2 = await stock.createFlavor({ name: 'Manga', unitPriceCents: 300, initialStockQty: 6 });
      const fArq = await stock.createFlavor({ name: 'Pêssego', unitPriceCents: 300, initialStockQty: 2 });
      await stock.archiveFlavor(fArq.id);

      const batch = await stock.replenishBatch(
        [
          { flavorId: f1.id, qty: 10 },
          { flavorId: f2.id, qty: 15 },
        ],
        'Leva de sexta'
      );
      t.assertEqual(batch.totalAddedQty, 25);
      t.assertEqual(batch.updatedFlavors.length, 2);
      t.assertEqual(batch.movements.length, 2);

      const listAfter = await stock.listFlavors();
      t.assertEqual(listAfter.find((f) => f.id === f1.id)?.stockQty, 14);
      t.assertEqual(listAfter.find((f) => f.id === f2.id)?.stockQty, 21);

      // Se um sabor do lote estiver arquivado, nenhum outro deve ser alterado
      await t.assertRejects(
        () =>
          stock.replenishBatch([
            { flavorId: f1.id, qty: 5 },
            { flavorId: fArq.id, qty: 5 },
          ]),
        'arquivado'
      );
      const afterAbort = await stock.listFlavors();
      t.assertEqual(afterAbort.find((f) => f.id === f1.id)?.stockQty, 14, 'Rollback atômico preservou saldo');

      await t.assertRejects(
        () => stock.replenishBatch([{ flavorId: f1.id, qty: 0 }]),
        'pelo menos 1 sabor'
      );
    });
  });

  t.test(S, 'bulkAdjustPrices aplica reajuste por categoria e respeita piso mínimo de R$ 0,10', async () => {
    await withIsolatedStockRepo(async (repo) => {
      const stock = createStockService(repo);
      const g1 = await stock.createFlavor({
        name: 'Nutella',
        unitPriceCents: 500,
        category: 'Gourmet',
      });
      const c1 = await stock.createFlavor({
        name: 'Limão',
        unitPriceCents: 150,
        category: 'Frutas',
      });
      const arq = await stock.createFlavor({
        name: 'Antigo',
        unitPriceCents: 200,
        category: 'Gourmet',
      });
      await stock.archiveFlavor(arq.id);

      const resCat = await stock.bulkAdjustPrices({ deltaCents: 50, category: 'Gourmet' });
      t.assertEqual(resCat.updatedCount, 1);

      let all = await stock.listFlavors({ includeArchived: true });
      t.assertEqual(all.find((f) => f.id === g1.id)?.unitPriceCents, 550);
      t.assertEqual(all.find((f) => f.id === c1.id)?.unitPriceCents, 150);
      t.assertEqual(all.find((f) => f.id === arq.id)?.unitPriceCents, 200, 'Arquivado não é alterado');

      // Reajuste negativo que deixaria Limão (150 - 145 = 5 < 10) abaixo do piso deve abortar tudo
      await t.assertRejects(
        () => stock.bulkAdjustPrices({ deltaCents: -145, category: 'ALL' }),
        'abaixo de R$ 0,10'
      );
      all = await stock.listFlavors();
      t.assertEqual(all.find((f) => f.id === g1.id)?.unitPriceCents, 550, 'Nutella preservado no rollback');
      t.assertEqual(all.find((f) => f.id === c1.id)?.unitPriceCents, 150);
    });
  });

  t.test(S, 'loadCooler e returnCoolerToFreezer controlam bolsa térmica sem distorcer stockQty', async () => {
    await withIsolatedStockRepo(async (repo) => {
      const stock = createStockService(repo);
      const f = await stock.createFlavor({
        name: 'Ninho com Nutella',
        unitPriceCents: 500,
        initialStockQty: 12,
      });

      const loaded = await stock.loadCooler([{ flavorId: f.id, qty: 8 }]);
      t.assertEqual(loaded.updatedFlavors[0].coolerQty, 8);
      t.assertEqual(loaded.updatedFlavors[0].stockQty, 12);

      // Tentar carregar mais 5 (8 + 5 = 13 > 12) deve falhar
      await t.assertRejects(
        () => stock.loadCooler([{ flavorId: f.id, qty: 5 }]),
        'Saldo insuficiente no freezer'
      );

      // Devolve 3 da bolsa para o freezer
      const ret = await stock.returnCoolerToFreezer(f.id, 3);
      t.assertEqual(ret.returnedQty, 3);
      t.assertEqual(ret.flavor.coolerQty, 5);
      t.assertEqual(ret.flavor.stockQty, 12);

      await t.assertRejects(
        () => stock.returnCoolerToFreezer(f.id, 6),
        'maior que o saldo na bolsa térmica'
      );
      await t.assertRejects(() => stock.returnCoolerToFreezer(f.id, 0), 'maior que zero');
    });
  });

  t.test(S, 'buildDailyMenuText formata apenas sabores ativos disponíveis com alerta e Chave Pix', async () => {
    await withIsolatedStockRepo(async (repo) => {
      const stock = createStockService(repo);
      await stock.createFlavor({
        name: 'Morango',
        unitPriceCents: 350,
        initialStockQty: 10,
        minStockAlert: 4,
      });
      await stock.createFlavor({
        name: 'Maracujá',
        unitPriceCents: 300,
        initialStockQty: 2,
        minStockAlert: 5,
      });
      await stock.createFlavor({
        name: 'Zerado',
        unitPriceCents: 300,
        initialStockQty: 0,
      });
      const arq = await stock.createFlavor({
        name: 'Arquivado',
        unitPriceCents: 400,
        initialStockQty: 10,
      });
      await stock.archiveFlavor(arq.id);

      const allFlavors = await stock.listFlavors({ includeArchived: true });
      const menuText = buildDailyMenuText(allFlavors, {
        sellerName: 'Dona Maria',
        pixKey: 'maria@pix.com.br',
      });

      t.assert(menuText.includes('Cardápio do Dia — Dona Maria'));
      t.assert(menuText.includes('Morango — R$ 3,50'));
      t.assert(menuText.includes('Maracujá — R$ 3,00 _(últimas 2 un!)_'));
      t.assert(menuText.includes('Chave Pix: maria@pix.com.br'));
      t.assert(!menuText.includes('Zerado'), 'Não deve listar sabor zerado');
      t.assert(!menuText.includes('Arquivado'), 'Não deve listar sabor arquivado');

      const emptyMenu = buildDailyMenuText([], {});
      t.assert(emptyMenu.includes('sem sabores disponíveis'));
    });
  });
}
