// @ts-check
import { STORES } from '../db/schema.js';
import { generateId, normalizeText } from '../utils/text.js';

/**
 * Serviço de Vendas (PDV Rápido): gravação atômica multi-sabor, pagamento dividido,
 * bolsa térmica, proteção contra clique duplo, estoque flexível e estorno seguro.
 * @param {ReturnType<import('../db/repository.js').createRepository>} repo
 */
export function createSalesService(repo) {
  let submittingSale = false;
  /** @type {Set<string>} */
  const cancellingSaleIds = new Set();

  /**
   * Registra uma venda completa em uma única transação IndexedDB.
   * @param {{
   *   items: Array<{ flavorId: string, qty: number }>,
   *   paymentMethod: 'CASH' | 'PIX' | 'CREDIT' | 'SPLIT',
   *   splitPayments?: Array<{ method: 'CASH' | 'PIX' | 'CREDIT', amountCents: number }>,
   *   discountCents?: number,
   *   comboDiscountCents?: number,
   *   comboLabel?: string,
   *   manualDiscountCents?: number,
   *   saleSource?: 'FREEZER' | 'COOLER',
   *   amountTenderedCents?: number | null,
   *   customerName?: string,
   *   customerPhone?: string,
   *   dueDate?: string | null,
   *   note?: string,
   *   allowNegativeStock?: boolean,
   *   createdAt?: string
   * }} input
   */
  async function createSale(input) {
    if (submittingSale) {
      return { ok: false, code: 'SUBMISSION_LOCKED', error: 'Venda já está sendo salva...' };
    }

    const rawItems = Array.isArray(input.items) ? input.items : [];
    /** @type {Map<string, number>} */
    const qtyByFlavor = new Map();
    for (const item of rawItems) {
      if (!item || !item.flavorId) continue;
      const qty = Math.trunc(item.qty);
      if (Number.isSafeInteger(qty) && qty > 0) {
        qtyByFlavor.set(item.flavorId, (qtyByFlavor.get(item.flavorId) || 0) + qty);
      }
    }

    if (qtyByFlavor.size === 0) {
      return { ok: false, code: 'VALIDATION_ERROR', error: 'Selecione pelo menos 1 sacolé para vender.' };
    }

    // Validação de pagamento dividido (V2.0) mantendo compatibilidade com vendas simples
    /** @type {Array<{ method: 'CASH' | 'PIX' | 'CREDIT', amountCents: number }>} */
    let validSplits = [];
    if (Array.isArray(input.splitPayments) && input.splitPayments.length > 0) {
      for (const part of input.splitPayments) {
        if (!part || (part.method !== 'CASH' && part.method !== 'PIX' && part.method !== 'CREDIT')) {
          return { ok: false, code: 'VALIDATION_ERROR', error: 'Forma de pagamento inválida na divisão.' };
        }
        const amt = Math.trunc(part.amountCents);
        if (!Number.isSafeInteger(amt) || amt < 0) {
          return { ok: false, code: 'VALIDATION_ERROR', error: 'Valor inválido em uma das parcelas do pagamento.' };
        }
        if (amt > 0) {
          validSplits.push({ method: part.method, amountCents: amt });
        }
      }
    }

    /** @type {'CASH' | 'PIX' | 'CREDIT' | 'SPLIT'} */
    let effectivePaymentMethod;
    if (validSplits.length >= 2) {
      effectivePaymentMethod = 'SPLIT';
    } else if (input.paymentMethod === 'SPLIT') {
      return {
        ok: false,
        code: 'VALIDATION_ERROR',
        error: 'Informe pelo menos duas parcelas maiores que zero para dividir o pagamento.',
      };
    } else {
      if (input.paymentMethod !== 'CASH' && input.paymentMethod !== 'PIX' && input.paymentMethod !== 'CREDIT') {
        return { ok: false, code: 'VALIDATION_ERROR', error: 'Escolha a forma de pagamento: Dinheiro, Pix ou Fiado.' };
      }
      effectivePaymentMethod = input.paymentMethod;
      validSplits = [];
    }

    const comboDiscountCents = Math.trunc(input.comboDiscountCents ?? 0);
    if (!Number.isSafeInteger(comboDiscountCents) || comboDiscountCents < 0) {
      return { ok: false, code: 'VALIDATION_ERROR', error: 'O desconto de combo não pode ser negativo.' };
    }

    let manualDiscountCents = 0;
    let discountCents = 0;

    if (input.manualDiscountCents !== undefined && input.manualDiscountCents !== null) {
      manualDiscountCents = Math.trunc(input.manualDiscountCents);
      if (!Number.isSafeInteger(manualDiscountCents) || manualDiscountCents < 0) {
        return { ok: false, code: 'VALIDATION_ERROR', error: 'O desconto não pode ser negativo.' };
      }
      discountCents = comboDiscountCents + manualDiscountCents;
    } else {
      const rawDiscount = Math.trunc(input.discountCents ?? 0);
      if (!Number.isSafeInteger(rawDiscount) || rawDiscount < 0) {
        return { ok: false, code: 'VALIDATION_ERROR', error: 'O desconto não pode ser negativo.' };
      }
      if (input.discountCents !== undefined && input.discountCents !== null) {
        if (rawDiscount < comboDiscountCents) {
          return { ok: false, code: 'VALIDATION_ERROR', error: 'Desconto total menor que o desconto de combo.' };
        }
        manualDiscountCents = rawDiscount - comboDiscountCents;
        discountCents = rawDiscount;
      } else {
        manualDiscountCents = 0;
        discountCents = comboDiscountCents;
      }
    }

    if (!Number.isSafeInteger(discountCents) || discountCents < 0) {
      return { ok: false, code: 'VALIDATION_ERROR', error: 'O valor de desconto é inválido.' };
    }

    const amountTenderedCents =
      input.amountTenderedCents !== null && input.amountTenderedCents !== undefined
        ? Math.trunc(input.amountTenderedCents)
        : null;

    if (amountTenderedCents !== null && (!Number.isSafeInteger(amountTenderedCents) || amountTenderedCents < 0)) {
      return { ok: false, code: 'VALIDATION_ERROR', error: 'O valor entregue pelo cliente é inválido.' };
    }

    const creditSplitCents =
      effectivePaymentMethod === 'SPLIT'
        ? validSplits
            .filter((p) => p.method === 'CREDIT')
            .reduce((sum, p) => sum + p.amountCents, 0)
        : 0;

    const cashSplitCents =
      effectivePaymentMethod === 'SPLIT'
        ? validSplits
            .filter((p) => p.method === 'CASH')
            .reduce((sum, p) => sum + p.amountCents, 0)
        : 0;

    const needsCustomer = effectivePaymentMethod === 'CREDIT' || creditSplitCents > 0;
    const cleanCustomerName = String(input.customerName ?? '').trim().replace(/\s+/g, ' ');
    const normalizedCustomerName = normalizeText(cleanCustomerName);

    if (needsCustomer && !cleanCustomerName) {
      return { ok: false, code: 'VALIDATION_ERROR', error: 'Informe o nome do cliente para registrar no fiado.' };
    }

    const saleSource = input.saleSource === 'COOLER' ? 'COOLER' : 'FREEZER';
    const comboLabel = String(input.comboLabel ?? '').trim();
    const cleanPhone = String(input.customerPhone ?? '').trim();
    const cleanDueDate = input.dueDate && /^\d{4}-\d{2}-\d{2}$/.test(input.dueDate) ? input.dueDate : null;
    const cleanNote = String(input.note ?? '').trim();
    const allowNegativeStock = Boolean(input.allowNegativeStock);
    const now = input.createdAt || new Date().toISOString();
    const saleId = generateId();

    submittingSale = true;
    try {
      const txResult = await repo.runTransaction(
        [
          STORES.FLAVORS,
          STORES.STOCK_MOVEMENTS,
          STORES.SALES,
          STORES.DEBT_ENTRIES,
          STORES.CUSTOMERS,
          STORES.SETTINGS,
        ],
        'readwrite',
        (stores, setResult, abortWithError) => {
          const flavorStore = stores[STORES.FLAVORS];
          const movStore = stores[STORES.STOCK_MOVEMENTS];
          const saleStore = stores[STORES.SALES];
          const debtStore = stores[STORES.DEBT_ENTRIES];
          const customerStore = stores[STORES.CUSTOMERS];
          const settingsStore = stores[STORES.SETTINGS];

          const flavorIds = Array.from(qtyByFlavor.keys());
          /** @type {Record<string, any>} */
          const loadedFlavors = {};
          let pendingGets = flavorIds.length;

          const proceedAfterFlavorsLoaded = () => {
            /** @type {Array<{ flavorId: string, flavorName: string, availableQty: number, requestedQty: number, resultingQty: number }>} */
            const shortages = [];
            /** @type {Array<{ flavorId: string, flavorNameSnapshot: string, qty: number, unitPriceCentsSnapshot: number, unitCostCentsSnapshot: number, lineTotalCents: number }>} */
            const saleItems = [];
            let subtotalCents = 0;

            for (const flavorId of flavorIds) {
              const flavor = loadedFlavors[flavorId];
              if (!flavor) {
                abortWithError(new Error('Um dos sabores selecionados não foi encontrado.'));
                return;
              }
              if (flavor.isActive === false) {
                setResult({
                  ok: false,
                  code: 'VALIDATION_ERROR',
                  error: `O sabor "${flavor.name}" está arquivado e não pode ser vendido.`,
                });
                return;
              }
              if (!Number.isSafeInteger(flavor.unitPriceCents) || flavor.unitPriceCents <= 0) {
                abortWithError(new Error(`Preço inválido cadastrado para o sabor "${flavor.name}".`));
                return;
              }

              const qty = qtyByFlavor.get(flavorId) || 0;
              const resultingQty = flavor.stockQty - qty;
              if (resultingQty < 0) {
                shortages.push({
                  flavorId,
                  flavorName: flavor.name,
                  availableQty: flavor.stockQty,
                  requestedQty: qty,
                  resultingQty,
                });
              }

              const lineTotalCents = flavor.unitPriceCents * qty;
              if (!Number.isSafeInteger(lineTotalCents)) {
                setResult({
                  ok: false,
                  code: 'VALIDATION_ERROR',
                  error: 'O total do item excede o limite numérico seguro.',
                });
                return;
              }

              subtotalCents += lineTotalCents;
              if (!Number.isSafeInteger(subtotalCents)) {
                setResult({
                  ok: false,
                  code: 'VALIDATION_ERROR',
                  error: 'O subtotal da venda excede o limite numérico seguro.',
                });
                return;
              }

              saleItems.push({
                flavorId: flavor.id,
                flavorNameSnapshot: flavor.name,
                qty,
                unitPriceCentsSnapshot: flavor.unitPriceCents,
                unitCostCentsSnapshot: Number.isSafeInteger(flavor.costPriceCents)
                  ? flavor.costPriceCents
                  : 0,
                lineTotalCents,
              });
            }

            if (shortages.length > 0 && !allowNegativeStock) {
              setResult({ ok: false, code: 'INSUFFICIENT_STOCK', shortages });
              return;
            }

            if (discountCents > subtotalCents) {
              setResult({
                ok: false,
                code: 'VALIDATION_ERROR',
                error: 'O desconto não pode ser maior que o valor total da venda.',
              });
              return;
            }

            const totalCents = subtotalCents - discountCents;
            if (!Number.isSafeInteger(totalCents) || totalCents < 0) {
              setResult({
                ok: false,
                code: 'VALIDATION_ERROR',
                error: 'O valor total da venda é inválido.',
              });
              return;
            }

            if (effectivePaymentMethod === 'CREDIT' && totalCents <= 0) {
              setResult({
                ok: false,
                code: 'VALIDATION_ERROR',
                error: 'Não é possível registrar fiado com valor total R$ 0,00.',
              });
              return;
            }

            if (
              effectivePaymentMethod === 'CASH' &&
              amountTenderedCents !== null &&
              amountTenderedCents < totalCents
            ) {
              setResult({
                ok: false,
                code: 'VALIDATION_ERROR',
                error: 'O valor entregue em dinheiro é menor que o total da venda.',
              });
              return;
            }

            if (effectivePaymentMethod === 'SPLIT') {
              if (totalCents <= 0) {
                setResult({
                  ok: false,
                  code: 'VALIDATION_ERROR',
                  error: 'Pagamento dividido exige total maior que zero.',
                });
                return;
              }
              const splitSum = validSplits.reduce((sum, p) => sum + p.amountCents, 0);
              if (splitSum !== totalCents) {
                setResult({
                  ok: false,
                  code: 'VALIDATION_ERROR',
                  error: 'A soma das parcelas do pagamento dividido deve ser igual ao total da venda.',
                });
                return;
              }
              if (
                cashSplitCents > 0 &&
                amountTenderedCents !== null &&
                amountTenderedCents < cashSplitCents
              ) {
                setResult({
                  ok: false,
                  code: 'VALIDATION_ERROR',
                  error: 'O valor entregue em dinheiro é menor que a parcela em dinheiro.',
                });
                return;
              }
            }

            const cashReferenceCents = effectivePaymentMethod === 'SPLIT' ? cashSplitCents : totalCents;
            const changeCents =
              (effectivePaymentMethod === 'CASH' || (effectivePaymentMethod === 'SPLIT' && cashSplitCents > 0)) &&
              amountTenderedCents !== null &&
              amountTenderedCents >= cashReferenceCents
                ? amountTenderedCents - cashReferenceCents
                : null;

            const finalizeWrite = (customerRecord) => {
              // 1. Baixa atômica de estoque (e bolsa térmica quando aplicável) + movimentações SALE_OUT
              for (const item of saleItems) {
                const flavor = loadedFlavors[item.flavorId];
                const nextStockQty = flavor.stockQty - item.qty;
                const currentCooler = Math.max(0, Math.trunc(flavor.coolerQty ?? 0));
                const nextCoolerQty =
                  saleSource === 'COOLER'
                    ? Math.max(0, Math.min(Math.max(0, nextStockQty), currentCooler - item.qty))
                    : Math.min(currentCooler, Math.max(0, nextStockQty));

                flavorStore.put({
                  ...flavor,
                  stockQty: nextStockQty,
                  coolerQty: nextCoolerQty,
                  updatedAt: now,
                });
                movStore.put({
                  id: generateId(),
                  flavorId: item.flavorId,
                  type: 'SALE_OUT',
                  qtyDelta: -item.qty,
                  referenceSaleId: saleId,
                  createdAt: now,
                  note: shortages.some((s) => s.flavorId === item.flavorId)
                    ? 'Venda com saldo ajustado (estoque registrado menor)'
                    : saleSource === 'COOLER'
                      ? 'Venda registrada (bolsa térmica)'
                      : 'Venda registrada',
                });
              }

              // 2. Registro da venda com snapshot de nomes, preços e custos
              const saleRecord = {
                id: saleId,
                items: saleItems,
                subtotalCents,
                discountCents,
                comboDiscountCents,
                manualDiscountCents,
                comboLabel,
                totalCents,
                paymentMethod: effectivePaymentMethod,
                splitPayments: effectivePaymentMethod === 'SPLIT' ? validSplits : [],
                saleSource,
                amountTenderedCents:
                  effectivePaymentMethod === 'CASH' || (effectivePaymentMethod === 'SPLIT' && cashSplitCents > 0)
                    ? amountTenderedCents
                    : null,
                changeCents,
                customerId: customerRecord ? customerRecord.id : null,
                customerName: customerRecord ? customerRecord.name : null,
                status: 'COMPLETED',
                createdAt: now,
                note: cleanNote,
              };
              saleStore.put(saleRecord);

              // 3. Lançamento de fiado se CREDIT ou parcela CREDIT no SPLIT
              let debtRecord = null;
              const debtOriginalCents =
                effectivePaymentMethod === 'CREDIT' ? totalCents : creditSplitCents;
              if (debtOriginalCents > 0 && customerRecord) {
                debtRecord = {
                  id: generateId(),
                  saleId,
                  customerId: customerRecord.id,
                  originalAmountCents: debtOriginalCents,
                  paidAmountCents: 0,
                  status: 'OPEN',
                  dueDate: cleanDueDate,
                  payments: [],
                  createdAt: now,
                  updatedAt: now,
                };
                debtStore.put(debtRecord);
              }

              // 4. Contador discreto para lembrete de backup
              const backupCountReq = settingsStore.get('salesSinceLastBackup');
              backupCountReq.onsuccess = () => {
                const prev = backupCountReq.result ? Number(backupCountReq.result.value) || 0 : 0;
                settingsStore.put({ key: 'salesSinceLastBackup', value: prev + 1 });
              };

              setResult({
                ok: true,
                sale: saleRecord,
                debt: debtRecord,
                customer: customerRecord,
                hadStockShortage: shortages.length > 0,
              });
            };

            if (needsCustomer) {
              const custIdx = customerStore.index('by_normalizedName');
              const custReq = custIdx.get(normalizedCustomerName);
              custReq.onsuccess = () => {
                let customer = custReq.result;
                if (customer) {
                  // Nunca sobrescreve customer.note com a observação pontual da venda
                  if (cleanPhone && !customer.phone) {
                    customer = {
                      ...customer,
                      phone: cleanPhone,
                      updatedAt: now,
                    };
                    customerStore.put(customer);
                  }
                } else {
                  customer = {
                    id: generateId(),
                    name: cleanCustomerName,
                    normalizedName: normalizedCustomerName,
                    phone: cleanPhone,
                    note: '',
                    createdAt: now,
                    updatedAt: now,
                  };
                  customerStore.put(customer);
                }
                finalizeWrite(customer);
              };
            } else {
              finalizeWrite(null);
            }
          };

          for (const flavorId of flavorIds) {
            const req = flavorStore.get(flavorId);
            req.onsuccess = () => {
              loadedFlavors[flavorId] = req.result;
              pendingGets -= 1;
              if (pendingGets === 0) {
                proceedAfterFlavorsLoaded();
              }
            };
          }
        }
      );

      return txResult;
    } catch (err) {
      return {
        ok: false,
        code: 'ERROR',
        error: err instanceof Error ? err.message : 'Não foi possível salvar a venda.',
      };
    } finally {
      submittingSale = false;
    }
  }

  /**
   * Estorna uma venda concluída devolvendo as quantidades ao estoque de forma agrupada e rastreável.
   * Se a venda saiu da bolsa térmica (`COOLER`), devolve também ao `coolerQty`.
   * Se houver fiado já pago parcialmente, bloqueia estorno simples até confirmação explícita.
   * @param {string} saleId
   * @param {{ creditResolution?: 'CANCEL_AND_REFUND_PAYMENTS' | null, cancelNote?: string }} [options]
   */
  async function cancelSale(saleId, { creditResolution = null, cancelNote = '' } = {}) {
    if (cancellingSaleIds.has(saleId)) {
      return { ok: false, code: 'SUBMISSION_LOCKED', error: 'Estorno já está em andamento...' };
    }

    const now = new Date().toISOString();
    const cleanCancelNote = String(cancelNote ?? '').trim() || 'Venda estornada';

    cancellingSaleIds.add(saleId);
    try {
      return await repo.runTransaction(
        [STORES.SALES, STORES.FLAVORS, STORES.STOCK_MOVEMENTS, STORES.DEBT_ENTRIES],
        'readwrite',
        (stores, setResult, abortWithError) => {
          const saleStore = stores[STORES.SALES];
          const flavorStore = stores[STORES.FLAVORS];
          const movStore = stores[STORES.STOCK_MOVEMENTS];
          const debtStore = stores[STORES.DEBT_ENTRIES];

          const saleReq = saleStore.get(saleId);
          saleReq.onsuccess = () => {
            const sale = saleReq.result;
            if (!sale) {
              abortWithError(new Error('Venda não encontrada.'));
              return;
            }
            if (sale.status === 'CANCELLED') {
              abortWithError(new Error('Esta venda já foi estornada anteriormente.'));
              return;
            }

            const performReversal = (debtEntry) => {
              const rawItems = Array.isArray(sale.items) ? sale.items : [];
              /** @type {Map<string, number>} */
              const groupedQtyByFlavor = new Map();
              for (const item of rawItems) {
                if (!item || !item.flavorId) continue;
                const q = Math.trunc(item.qty);
                if (Number.isSafeInteger(q) && q > 0) {
                  groupedQtyByFlavor.set(item.flavorId, (groupedQtyByFlavor.get(item.flavorId) || 0) + q);
                }
              }

              const entries = Array.from(groupedQtyByFlavor.entries());
              let pending = entries.length;

              const finishSaleAndDebt = () => {
                const updatedSale = {
                  ...sale,
                  status: 'CANCELLED',
                  cancelledAt: now,
                  cancelNote: cleanCancelNote,
                };
                saleStore.put(updatedSale);

                if (debtEntry) {
                  debtStore.put({
                    ...debtEntry,
                    status: 'CANCELLED',
                    cancelledAt: now,
                    updatedAt: now,
                  });
                }

                setResult({
                  ok: true,
                  sale: updatedSale,
                  reversedPaymentsCents: debtEntry ? debtEntry.paidAmountCents : 0,
                });
              };

              if (pending === 0) {
                finishSaleAndDebt();
                return;
              }

              for (const [flavorId, totalQty] of entries) {
                const fReq = flavorStore.get(flavorId);
                fReq.onsuccess = () => {
                  const flavor = fReq.result;
                  if (flavor) {
                    const nextStockQty = flavor.stockQty + totalQty;
                    const currentCooler = Math.max(0, Math.trunc(flavor.coolerQty ?? 0));
                    const nextCoolerQty =
                      sale.saleSource === 'COOLER'
                        ? Math.min(Math.max(0, nextStockQty), currentCooler + totalQty)
                        : currentCooler;
                    flavorStore.put({
                      ...flavor,
                      stockQty: nextStockQty,
                      coolerQty: nextCoolerQty,
                      updatedAt: now,
                    });
                  }
                  movStore.put({
                    id: generateId(),
                    flavorId,
                    type: 'SALE_REVERSAL',
                    qtyDelta: totalQty,
                    referenceSaleId: sale.id,
                    createdAt: now,
                    note: cleanCancelNote,
                  });
                  pending -= 1;
                  if (pending === 0) {
                    finishSaleAndDebt();
                  }
                };
              }
            };

            const hasCreditPortion =
              sale.paymentMethod === 'CREDIT' ||
              (sale.paymentMethod === 'SPLIT' &&
                Array.isArray(sale.splitPayments) &&
                sale.splitPayments.some((p) => p.method === 'CREDIT' && p.amountCents > 0));

            if (hasCreditPortion) {
              const debtReq = debtStore.index('by_saleId').get(sale.id);
              debtReq.onsuccess = () => {
                const debtEntry = debtReq.result;
                if (
                  debtEntry &&
                  debtEntry.paidAmountCents > 0 &&
                  creditResolution !== 'CANCEL_AND_REFUND_PAYMENTS'
                ) {
                  setResult({
                    ok: false,
                    code: 'DEBT_HAS_PAYMENTS',
                    paidAmountCents: debtEntry.paidAmountCents,
                    remainingCents: Math.max(0, debtEntry.originalAmountCents - debtEntry.paidAmountCents),
                    payments: debtEntry.payments || [],
                  });
                  return;
                }
                performReversal(debtEntry);
              };
            } else {
              performReversal(null);
            }
          };
        }
      );
    } finally {
      cancellingSaleIds.delete(saleId);
    }
  }

  /**
   * Retorna a última venda concluída em O(1) percorrendo o índice `by_createdAt` de trás para frente.
   */
  async function getLastCompletedSale() {
    return repo.getLatestByIndex(STORES.SALES, 'by_createdAt', (s) => s.status === 'COMPLETED');
  }

  /**
   * Retorna detalhes completos de uma venda e eventual registro de fiado vinculado.
   * @param {string} saleId
   */
  async function getSaleDetails(saleId) {
    const sale = await repo.getByKey(STORES.SALES, saleId);
    if (!sale) return null;
    let debt = null;
    if (sale.paymentMethod === 'CREDIT' || sale.paymentMethod === 'SPLIT') {
      const list = await repo.getAllByIndex(STORES.DEBT_ENTRIES, 'by_saleId', saleId);
      debt = list[0] || null;
    }
    return { sale, debt };
  }

  return {
    createSale,
    cancelSale,
    getLastCompletedSale,
    getSaleDetails,
    isSubmitting: () => submittingSale,
  };
}
