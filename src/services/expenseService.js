// @ts-check
import { STORES } from '../db/schema.js';
import { getPeriodBounds, isIsoInBounds } from '../utils/dates.js';
import { generateId } from '../utils/text.js';

export const EXPENSE_CATEGORIES = ['INGREDIENT', 'PACKAGING', 'OTHER'];

/** @type {Record<string, string>} */
export const EXPENSE_CATEGORY_LABELS = {
  INGREDIENT: 'Ingredientes',
  PACKAGING: 'Embalagens / Saquinhos',
  OTHER: 'Outros gastos',
};

/**
 * Serviço de Gastos Operacionais (compras de mercado, ingredientes, saquinhos, gás, etc.).
 * Permite calcular a sobra real no período (`Caixa que entrou - Gastos`).
 * @param {ReturnType<import('../db/repository.js').createRepository>} repo
 */
export function createExpenseService(repo) {
  /**
   * Registra um novo gasto operacional.
   * @param {{
   *   description: string,
   *   category?: 'INGREDIENT' | 'PACKAGING' | 'OTHER',
   *   amountCents: number,
   *   note?: string,
   *   createdAt?: string
   * }} input
   */
  async function createExpense(input) {
    const cleanDescription = String(input.description ?? '').trim().replace(/\s+/g, ' ');
    if (!cleanDescription) {
      throw new Error('Informe a descrição do gasto.');
    }

    const category = input.category || 'OTHER';
    if (!EXPENSE_CATEGORIES.includes(category)) {
      throw new Error('Categoria de gasto inválida.');
    }

    const amountCents = Math.trunc(input.amountCents);
    if (!Number.isSafeInteger(amountCents) || amountCents <= 0) {
      throw new Error('Informe um valor de gasto maior que zero.');
    }

    const cleanNote = String(input.note ?? '').trim();
    const createdAt = input.createdAt && Number.isFinite(Date.parse(input.createdAt))
      ? input.createdAt
      : new Date().toISOString();

    const expense = {
      id: generateId(),
      description: cleanDescription,
      category,
      amountCents,
      note: cleanNote,
      createdAt,
    };

    return repo.runTransaction([STORES.EXPENSES], 'readwrite', (stores, setResult) => {
      stores[STORES.EXPENSES].put(expense);
      setResult(expense);
    });
  }

  /**
   * Lista gastos filtrando opcionalmente por período ou categoria (mais recentes primeiro).
   * @param {{
   *   periodKey?: 'today' | 'yesterday' | '7d' | 'month',
   *   startMs?: number,
   *   endMs?: number,
   *   category?: 'ALL' | 'INGREDIENT' | 'PACKAGING' | 'OTHER',
   *   now?: Date
   * }} [options]
   */
  async function listExpenses(options = {}) {
    const { periodKey, startMs, endMs, category = 'ALL', now = new Date() } = options;

    /** @type {{ startMs: number, endMs: number } | null} */
    let bounds = null;
    if (periodKey) {
      bounds = getPeriodBounds(periodKey, now);
    } else if (typeof startMs === 'number' && typeof endMs === 'number') {
      bounds = { startMs, endMs };
    }

    let rows;
    if (bounds) {
      rows = await repo.getAllByIndexRange(
        STORES.EXPENSES,
        'by_createdAt',
        IDBKeyRange.lowerBound(new Date(bounds.startMs).toISOString())
      );
      rows = rows.filter((e) => isIsoInBounds(e.createdAt, bounds));
    } else if (category && category !== 'ALL') {
      rows = await repo.getAllByIndex(STORES.EXPENSES, 'by_category', category);
    } else {
      rows = await repo.getAll(STORES.EXPENSES);
    }

    if (category && category !== 'ALL') {
      rows = rows.filter((e) => e.category === category);
    }

    return rows.sort((a, b) => (a.createdAt > b.createdAt ? -1 : a.createdAt < b.createdAt ? 1 : 0));
  }

  /**
   * Remove um gasto lançado.
   * @param {string} id
   */
  async function deleteExpense(id) {
    if (!id || typeof id !== 'string') {
      throw new Error('Identificador de gasto inválido.');
    }

    return repo.runTransaction([STORES.EXPENSES], 'readwrite', (stores, setResult, abortWithError) => {
      const store = stores[STORES.EXPENSES];
      const req = store.get(id);
      req.onsuccess = () => {
        if (!req.result) {
          abortWithError(new Error('Gasto não encontrado.'));
          return;
        }
        store.delete(id);
        setResult(true);
      };
    });
  }

  return {
    createExpense,
    listExpenses,
    deleteExpense,
  };
}
