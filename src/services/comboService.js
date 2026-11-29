// @ts-check
import { STORES } from '../db/schema.js';
import { generateId, normalizeText } from '../utils/text.js';

/**
 * Avalia automaticamente os combos promocionais ativos sobre os itens do carrinho.
 * Aplica pacotes completos de maior economia sem jamais aumentar o preço normal.
 * Aceita itens no formato `{ flavor: { unitPriceCents, category }, qty }` ou `{ unitPriceCents, category, qty }`.
 * @param {Array<any>} cartItems
 * @param {Array<any>} activeCombos
 * @returns {{
 *   discountCents: number,
 *   label: string,
 *   appliedCombos: Array<{ comboId: string, name: string, count: number, discountCents: number }>
 * }}
 */
export function evaluateCartCombos(cartItems, activeCombos) {
  const safeItems = Array.isArray(cartItems) ? cartItems : [];
  const safeCombos = (Array.isArray(activeCombos) ? activeCombos : []).filter(
    (c) =>
      c &&
      c.isActive !== false &&
      Number.isSafeInteger(c.minQty) &&
      c.minQty >= 2 &&
      Number.isSafeInteger(c.promoTotalCents) &&
      c.promoTotalCents >= 0
  );

  if (safeItems.length === 0 || safeCombos.length === 0) {
    return { discountCents: 0, label: '', appliedCombos: [] };
  }

  // Expande unidades individuais para alocação ótima em pacotes sem dupla contagem
  /** @type {Array<{ unitPriceCents: number, normCategory: string, used: boolean }>} */
  const units = [];
  for (const item of safeItems) {
    if (!item) continue;
    const qty = Math.trunc(item.qty ?? 0);
    if (!Number.isSafeInteger(qty) || qty <= 0) continue;
    const unitPriceCents = Math.trunc(
      item.flavor ? item.flavor.unitPriceCents : item.unitPriceCents
    );
    if (!Number.isSafeInteger(unitPriceCents) || unitPriceCents <= 0) continue;
    const rawCat = item.flavor ? item.flavor.category : item.category;
    const normCategory = normalizeText(rawCat || '');
    for (let i = 0; i < qty; i += 1) {
      units.push({ unitPriceCents, normCategory, used: false });
    }
  }

  // Ordena do maior preço para o menor para maximizar a economia do cliente
  units.sort((a, b) => b.unitPriceCents - a.unitPriceCents);

  /** @type {Map<string, { comboId: string, name: string, count: number, discountCents: number }>} */
  const appliedMap = new Map();
  let totalDiscountCents = 0;

  while (true) {
    let bestCombo = null;
    /** @type {number[]} */
    let bestIndices = [];
    let bestSaving = 0;

    for (const combo of safeCombos) {
      const comboCat = String(combo.category ?? 'ALL').trim();
      const normComboCat = comboCat.toUpperCase() === 'ALL' || !comboCat ? '' : normalizeText(comboCat);

      /** @type {number[]} */
      const eligibleIndices = [];
      for (let i = 0; i < units.length; i += 1) {
        if (units[i].used) continue;
        if (!normComboCat || units[i].normCategory === normComboCat) {
          eligibleIndices.push(i);
          if (eligibleIndices.length === combo.minQty) break;
        }
      }

      if (eligibleIndices.length < combo.minQty) continue;

      const normalSum = eligibleIndices.reduce((sum, idx) => sum + units[idx].unitPriceCents, 0);
      const saving = normalSum - combo.promoTotalCents;
      if (saving > bestSaving) {
        bestSaving = saving;
        bestCombo = combo;
        bestIndices = eligibleIndices;
      }
    }

    if (!bestCombo || bestSaving <= 0) {
      break;
    }

    for (const idx of bestIndices) {
      units[idx].used = true;
    }
    totalDiscountCents += bestSaving;

    const prev = appliedMap.get(bestCombo.id) || {
      comboId: bestCombo.id,
      name: bestCombo.name,
      count: 0,
      discountCents: 0,
    };
    prev.count += 1;
    prev.discountCents += bestSaving;
    appliedMap.set(bestCombo.id, prev);
  }

  const appliedCombos = Array.from(appliedMap.values());
  const label = appliedCombos
    .map((a) => (a.count > 1 ? `${a.name} (${a.count}x)` : a.name))
    .join(' + ');

  return {
    discountCents: totalDiscountCents,
    label,
    appliedCombos,
  };
}

/**
 * Serviço de Combos e Preços Promocionais Automáticos.
 * @param {ReturnType<import('../db/repository.js').createRepository>} repo
 */
export function createComboService(repo) {
  /**
   * Lista combos cadastrados ordenados por nome.
   * @param {{ activeOnly?: boolean }} [options]
   */
  async function listCombos({ activeOnly = false } = {}) {
    const all = await repo.getAll(STORES.COMBOS);
    const filtered = activeOnly ? all.filter((c) => c.isActive !== false) : all;
    return filtered.sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
  }

  /**
   * Cadastra uma nova regra de combo promocional por quantidade.
   * @param {{
   *   name: string,
   *   category?: string,
   *   minQty: number,
   *   promoTotalCents: number,
   *   isActive?: boolean
   * }} input
   */
  async function createCombo(input) {
    const cleanName = String(input.name ?? '').trim().replace(/\s+/g, ' ');
    if (!cleanName) {
      throw new Error('Informe o nome do combo (ex.: 3 por R$ 10,00).');
    }

    const minQty = Math.trunc(input.minQty);
    if (!Number.isSafeInteger(minQty) || minQty < 2) {
      throw new Error('A quantidade mínima do combo deve ser pelo menos 2 unidades.');
    }

    const promoTotalCents = Math.trunc(input.promoTotalCents);
    if (!Number.isSafeInteger(promoTotalCents) || promoTotalCents <= 0) {
      throw new Error('Informe o preço fechado do combo maior que zero.');
    }

    const category = String(input.category ?? 'ALL').trim() || 'ALL';
    const now = new Date().toISOString();
    const combo = {
      id: generateId(),
      name: cleanName,
      category,
      minQty,
      promoTotalCents,
      isActive: input.isActive !== false,
      createdAt: now,
      updatedAt: now,
    };

    return repo.runTransaction([STORES.COMBOS], 'readwrite', (stores, setResult) => {
      stores[STORES.COMBOS].put(combo);
      setResult(combo);
    });
  }

  /**
   * Ativa ou desativa um combo promocional.
   * @param {string} id
   */
  async function toggleCombo(id) {
    const now = new Date().toISOString();
    return repo.runTransaction([STORES.COMBOS], 'readwrite', (stores, setResult, abortWithError) => {
      const store = stores[STORES.COMBOS];
      const req = store.get(id);
      req.onsuccess = () => {
        const current = req.result;
        if (!current) {
          abortWithError(new Error('Combo não encontrado.'));
          return;
        }
        const updated = {
          ...current,
          isActive: current.isActive === false,
          updatedAt: now,
        };
        store.put(updated);
        setResult(updated);
      };
    });
  }

  /**
   * Remove um combo pelo identificador.
   * @param {string} id
   */
  async function deleteCombo(id) {
    if (!id || typeof id !== 'string') {
      throw new Error('Identificador de combo inválido.');
    }

    return repo.runTransaction([STORES.COMBOS], 'readwrite', (stores, setResult, abortWithError) => {
      const store = stores[STORES.COMBOS];
      const req = store.get(id);
      req.onsuccess = () => {
        if (!req.result) {
          abortWithError(new Error('Combo não encontrado.'));
          return;
        }
        store.delete(id);
        setResult(true);
      };
    });
  }

  return {
    listCombos,
    createCombo,
    toggleCombo,
    deleteCombo,
  };
}
