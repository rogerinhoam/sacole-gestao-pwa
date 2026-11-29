// @ts-check
import { STORES } from '../db/schema.js';
import { getLocalDayKey } from '../utils/dates.js';
import { generateId } from '../utils/text.js';

export const ORDER_STATUSES = ['PENDING', 'READY', 'DELIVERED', 'CANCELLED'];

/** @type {Record<string, string>} */
export const ORDER_STATUS_LABELS = {
  PENDING: 'Pendente',
  READY: 'Pronta',
  DELIVERED: 'Entregue',
  CANCELLED: 'Cancelada',
};

/**
 * Serviço de Encomendas Agendadas e Reservas de Festas.
 * Mantém encomendas futuras separadas da pronta-entrega do freezer até a entrega.
 * @param {ReturnType<import('../db/repository.js').createRepository>} repo
 */
export function createOrderService(repo) {
  /**
   * Cadastra uma nova encomenda agendada.
   * @param {{
   *   customerName: string,
   *   customerPhone?: string,
   *   deliveryDate: string,
   *   items?: Array<{ flavorId?: string | null, flavorName: string, qty: number, unitPriceCents?: number }>,
   *   customDescription?: string,
   *   totalCents?: number,
   *   depositCents?: number,
   *   note?: string
   * }} input
   */
  async function createOrder(input) {
    const cleanName = String(input.customerName ?? '').trim().replace(/\s+/g, ' ');
    if (!cleanName) {
      throw new Error('Informe o nome do cliente da encomenda.');
    }

    const rawDelivery = String(input.deliveryDate ?? '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(rawDelivery) || getLocalDayKey(rawDelivery) !== rawDelivery) {
      throw new Error('Informe uma data de entrega válida (AAAA-MM-DD).');
    }

    const rawItems = Array.isArray(input.items) ? input.items : [];
    const items = [];
    let itemsSumCents = 0;

    for (const item of rawItems) {
      if (!item) continue;
      const qty = Math.trunc(item.qty);
      const flavorName = String(item.flavorName ?? '').trim();
      if (!flavorName || !Number.isSafeInteger(qty) || qty <= 0) continue;
      const unitPriceCents =
        item.unitPriceCents !== undefined && item.unitPriceCents !== null
          ? Math.trunc(item.unitPriceCents)
          : 0;
      if (!Number.isSafeInteger(unitPriceCents) || unitPriceCents < 0) {
        throw new Error('Preço unitário inválido nos itens da encomenda.');
      }
      itemsSumCents += unitPriceCents * qty;
      items.push({
        flavorId: item.flavorId ? String(item.flavorId) : null,
        flavorName,
        qty,
        unitPriceCents,
      });
    }

    const cleanCustomDesc = String(input.customDescription ?? '').trim();
    if (items.length === 0 && !cleanCustomDesc) {
      throw new Error('Informe os sabores ou uma descrição do pedido.');
    }

    const totalCents =
      input.totalCents !== undefined && input.totalCents !== null
        ? Math.trunc(input.totalCents)
        : itemsSumCents;

    if (!Number.isSafeInteger(totalCents) || totalCents <= 0) {
      throw new Error('Informe um valor total maior que zero para a encomenda.');
    }

    const depositCents = Math.trunc(input.depositCents ?? 0);
    if (!Number.isSafeInteger(depositCents) || depositCents < 0) {
      throw new Error('O valor de sinal não pode ser negativo.');
    }
    if (depositCents > totalCents) {
      throw new Error('O sinal não pode ser maior que o total da encomenda.');
    }

    const now = new Date().toISOString();
    const order = {
      id: generateId(),
      customerName: cleanName,
      customerPhone: String(input.customerPhone ?? '').trim(),
      deliveryDate: rawDelivery,
      items,
      customDescription: cleanCustomDesc,
      totalCents,
      depositCents,
      status: 'PENDING',
      note: String(input.note ?? '').trim(),
      createdAt: now,
      updatedAt: now,
    };

    return repo.runTransaction([STORES.ORDERS], 'readwrite', (stores, setResult) => {
      stores[STORES.ORDERS].put(order);
      setResult(order);
    });
  }

  /**
   * Lista encomendas filtrando opcionalmente por status, ordenadas por data de entrega crescente.
   * @param {{ status?: 'ALL' | 'PENDING' | 'READY' | 'DELIVERED' | 'CANCELLED' }} [options]
   */
  async function listOrders({ status = 'ALL' } = {}) {
    let rows;
    if (status && status !== 'ALL') {
      if (!ORDER_STATUSES.includes(status)) {
        throw new Error('Status de encomenda inválido.');
      }
      rows = await repo.getAllByIndex(STORES.ORDERS, 'by_status', status);
    } else {
      rows = await repo.getAll(STORES.ORDERS);
    }

    return rows.sort((a, b) => {
      if (a.deliveryDate !== b.deliveryDate) {
        return a.deliveryDate < b.deliveryDate ? -1 : 1;
      }
      return a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0;
    });
  }

  /**
   * Atualiza o status de uma encomenda (`PENDING`, `READY`, `DELIVERED` ou `CANCELLED`).
   * @param {string} id
   * @param {'PENDING' | 'READY' | 'DELIVERED' | 'CANCELLED'} status
   */
  async function updateOrderStatus(id, status) {
    if (!ORDER_STATUSES.includes(status)) {
      throw new Error('Status de encomenda inválido.');
    }

    const now = new Date().toISOString();
    return repo.runTransaction([STORES.ORDERS], 'readwrite', (stores, setResult, abortWithError) => {
      const store = stores[STORES.ORDERS];
      const req = store.get(id);
      req.onsuccess = () => {
        const current = req.result;
        if (!current) {
          abortWithError(new Error('Encomenda não encontrada.'));
          return;
        }
        const updated = {
          ...current,
          status,
          updatedAt: now,
        };
        store.put(updated);
        setResult(updated);
      };
    });
  }

  /**
   * Remove uma encomenda pelo identificador.
   * @param {string} id
   */
  async function deleteOrder(id) {
    if (!id || typeof id !== 'string') {
      throw new Error('Identificador de encomenda inválido.');
    }

    return repo.runTransaction([STORES.ORDERS], 'readwrite', (stores, setResult, abortWithError) => {
      const store = stores[STORES.ORDERS];
      const req = store.get(id);
      req.onsuccess = () => {
        if (!req.result) {
          abortWithError(new Error('Encomenda não encontrada.'));
          return;
        }
        store.delete(id);
        setResult(true);
      };
    });
  }

  return {
    createOrder,
    listOrders,
    updateOrderStatus,
    deleteOrder,
  };
}
