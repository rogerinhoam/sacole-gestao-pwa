// @ts-check
import { STORES } from '../db/schema.js';
import { formatDateBR, isDateOverdue } from '../utils/dates.js';
import { formatCents } from '../utils/money.js';
import { generateId, normalizeText, sanitizePhoneForWhatsApp } from '../utils/text.js';

/**
 * Serviço de Fiado (Contas a Receber): agrupamento por cliente, saldo anterior,
 * quitação total/parcial FIFO, histórico de recebimentos e mensagens WhatsApp.
 * @param {ReturnType<import('../db/repository.js').createRepository>} repo
 */
export function createDebtService(repo) {
  let paymentWriteLocked = false;

  /**
   * Lista clientes ordenados alfabeticamente.
   */
  async function listCustomers() {
    const customers = await repo.getAll(STORES.CUSTOMERS);
    return customers.sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
  }

  /**
   * Conta rapidamente quantos clientes possuem saldo em aberto sem ler o histórico de vendas.
   * @returns {Promise<number>}
   */
  async function getOpenDebtCustomerCount() {
    const [openDebts, partialDebts] = await Promise.all([
      repo.getAllByIndex(STORES.DEBT_ENTRIES, 'by_status', 'OPEN'),
      repo.getAllByIndex(STORES.DEBT_ENTRIES, 'by_status', 'PARTIAL'),
    ]);
    /** @type {Set<string>} */
    const customerIds = new Set();
    for (const d of [...openDebts, ...partialDebts]) {
      if (Math.max(0, d.originalAmountCents - d.paidAmountCents) > 0) {
        customerIds.add(d.customerId);
      }
    }
    return customerIds.size;
  }

  /**
   * Busca clientes de forma tolerante a acentos, maiúsculas e espaços extras,
   * retornando também o saldo atual em aberto de cada cliente.
   * @param {string} [query]
   */
  async function searchCustomersWithBalance(query = '') {
    const [customers, openDebts, partialDebts] = await Promise.all([
      listCustomers(),
      repo.getAllByIndex(STORES.DEBT_ENTRIES, 'by_status', 'OPEN'),
      repo.getAllByIndex(STORES.DEBT_ENTRIES, 'by_status', 'PARTIAL'),
    ]);

    /** @type {Map<string, number>} */
    const openBalanceByCustomer = new Map();
    for (const debt of [...openDebts, ...partialDebts]) {
      const rem = Math.max(0, debt.originalAmountCents - debt.paidAmountCents);
      if (rem > 0) {
        openBalanceByCustomer.set(
          debt.customerId,
          (openBalanceByCustomer.get(debt.customerId) || 0) + rem
        );
      }
    }

    const normQuery = normalizeText(query);
    return customers
      .filter((c) => !normQuery || c.normalizedName.includes(normQuery))
      .map((c) => ({
        ...c,
        openBalanceCents: openBalanceByCustomer.get(c.id) || 0,
      }))
      .sort((a, b) => {
        if (b.openBalanceCents !== a.openBalanceCents) {
          return b.openBalanceCents - a.openBalanceCents;
        }
        return a.name.localeCompare(b.name, 'pt-BR');
      });
  }

  /**
   * Busca vendas específicas por chave em uma única transação readonly.
   * @param {string[]} saleIds
   * @returns {Promise<Map<string, any>>}
   */
  async function loadSalesByIds(saleIds) {
    const uniqueIds = Array.from(new Set(saleIds.filter((id) => id && !id.startsWith('legacy_'))));
    /** @type {Map<string, any>} */
    const saleMap = new Map();
    if (uniqueIds.length === 0) return saleMap;

    return repo.runTransaction([STORES.SALES], 'readonly', (stores, setResult) => {
      const store = stores[STORES.SALES];
      let pending = uniqueIds.length;
      for (const id of uniqueIds) {
        const req = store.get(id);
        req.onsuccess = () => {
          if (req.result) {
            saleMap.set(id, req.result);
          }
          pending -= 1;
          if (pending === 0) {
            setResult(saleMap);
          }
        };
      }
    });
  }

  /**
   * Agrupa todas as dívidas OPEN e PARTIAL por cliente com detalhamento de itens levados.
   * @param {Date} [now]
   */
  async function getGroupedOpenDebts(now = new Date()) {
    const [customers, openDebts, partialDebts] = await Promise.all([
      repo.getAll(STORES.CUSTOMERS),
      repo.getAllByIndex(STORES.DEBT_ENTRIES, 'by_status', 'OPEN'),
      repo.getAllByIndex(STORES.DEBT_ENTRIES, 'by_status', 'PARTIAL'),
    ]);

    const debts = [...openDebts, ...partialDebts];
    const saleMap = await loadSalesByIds(debts.map((d) => d.saleId));
    const customerMap = new Map(customers.map((c) => [c.id, c]));

    /** @type {Map<string, any>} */
    const groups = new Map();

    for (const debt of debts) {
      const remainingCents = Math.max(0, debt.originalAmountCents - debt.paidAmountCents);
      if (remainingCents <= 0) continue;

      const customer = customerMap.get(debt.customerId) || {
        id: debt.customerId,
        name: 'Cliente não identificado',
        phone: '',
        note: '',
      };
      const isLegacy = Boolean(debt.isLegacy || String(debt.saleId || '').startsWith('legacy_'));
      const sale = isLegacy ? null : saleMap.get(debt.saleId);
      const overdue = isDateOverdue(debt.dueDate, now);

      if (!groups.has(customer.id)) {
        groups.set(customer.id, {
          customer,
          totalOriginalCents: 0,
          totalPaidCents: 0,
          totalRemainingCents: 0,
          oldestCreatedAt: debt.createdAt,
          hasOverdue: false,
          entries: [],
        });
      }

      const g = groups.get(customer.id);
      g.totalOriginalCents += debt.originalAmountCents;
      g.totalPaidCents += debt.paidAmountCents;
      g.totalRemainingCents += remainingCents;
      if (debt.createdAt < g.oldestCreatedAt) {
        g.oldestCreatedAt = debt.createdAt;
      }
      if (overdue) {
        g.hasOverdue = true;
      }

      g.entries.push({
        ...debt,
        isLegacy,
        remainingCents,
        isOverdue: overdue,
        items: sale ? sale.items : [],
        saleNote: isLegacy ? (debt.note || '') : (sale ? sale.note : ''),
      });
    }

    const result = Array.from(groups.values());
    for (const g of result) {
      g.entries.sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0));
    }

    result.sort((a, b) => {
      if (a.hasOverdue !== b.hasOverdue) return a.hasOverdue ? -1 : 1;
      return a.oldestCreatedAt < b.oldestCreatedAt ? -1 : a.oldestCreatedAt > b.oldestCreatedAt ? 1 : 0;
    });

    const totalReceivableCents = result.reduce((sum, g) => sum + g.totalRemainingCents, 0);
    return {
      groups: result,
      totalReceivableCents,
      customerCount: result.length,
      overdueCustomerCount: result.filter((g) => g.hasOverdue).length,
    };
  }

  /**
   * Retorna histórico cronológico de todos os pagamentos recebidos de fiado (mais recentes primeiro).
   * @param {number} [limit]
   */
  async function getPaidHistory(limit = 80) {
    const [customers, debts] = await Promise.all([
      repo.getAll(STORES.CUSTOMERS),
      repo.getAll(STORES.DEBT_ENTRIES),
    ]);

    const debtsWithPayments = debts.filter(
      (d) => d.status !== 'CANCELLED' && Array.isArray(d.payments) && d.payments.length > 0
    );
    const saleMap = await loadSalesByIds(debtsWithPayments.map((d) => d.saleId));
    const customerMap = new Map(customers.map((c) => [c.id, c]));

    /** @type {Array<any>} */
    const history = [];

    for (const debt of debtsWithPayments) {
      const payments = debt.payments || [];
      const customer = customerMap.get(debt.customerId);
      const isLegacy = Boolean(debt.isLegacy || String(debt.saleId || '').startsWith('legacy_'));
      const sale = isLegacy ? null : saleMap.get(debt.saleId);

      for (const p of payments) {
        history.push({
          paymentId: p.id,
          debtId: debt.id,
          saleId: debt.saleId,
          isLegacy,
          customerId: debt.customerId,
          customerName: customer ? customer.name : (sale?.customerName || 'Cliente'),
          customerPhone: customer ? customer.phone || '' : '',
          amountCents: p.amountCents,
          method: p.method,
          paidAt: p.paidAt,
          note: p.note || '',
          debtStatus: debt.status,
          debtOriginalCents: debt.originalAmountCents,
          debtRemainingCents: Math.max(0, debt.originalAmountCents - debt.paidAmountCents),
          items: sale ? sale.items : [],
          saleCreatedAt: debt.createdAt,
        });
      }
    }

    history.sort((a, b) => (a.paidAt > b.paidAt ? -1 : a.paidAt < b.paidAt ? 1 : 0));
    return history.slice(0, limit);
  }

  /**
   * Registra uma dívida pré-existente (migração do caderninho) sem gerar venda nem movimentar estoque.
   * Usa `saleId: 'legacy_' + debtId` e `isLegacy: true`.
   * @param {{
   *   customerName: string,
   *   customerPhone?: string,
   *   amountCents: number,
   *   dueDate?: string | null,
   *   note?: string
   * }} input
   */
  async function createLegacyDebt({ customerName, customerPhone = '', amountCents, dueDate = null, note = '' }) {
    const cleanName = String(customerName ?? '').trim().replace(/\s+/g, ' ');
    if (!cleanName) {
      throw new Error('Informe o nome do cliente.');
    }

    const safeAmount = Math.trunc(amountCents);
    if (!Number.isSafeInteger(safeAmount) || safeAmount <= 0) {
      throw new Error('Informe um valor maior que zero para o saldo anterior.');
    }

    const normalizedName = normalizeText(cleanName);
    const cleanPhone = String(customerPhone ?? '').trim();
    const cleanDueDate = dueDate && /^\d{4}-\d{2}-\d{2}$/.test(dueDate) ? dueDate : null;
    const cleanNote = String(note ?? '').trim();
    const now = new Date().toISOString();
    const debtId = generateId();
    const saleId = `legacy_${debtId}`;

    return repo.runTransaction(
      [STORES.CUSTOMERS, STORES.DEBT_ENTRIES],
      'readwrite',
      (stores, setResult) => {
        const customerStore = stores[STORES.CUSTOMERS];
        const debtStore = stores[STORES.DEBT_ENTRIES];
        const custReq = customerStore.index('by_normalizedName').get(normalizedName);

        custReq.onsuccess = () => {
          let customer = custReq.result;
          if (customer) {
            if (cleanPhone && !customer.phone) {
              customer = { ...customer, phone: cleanPhone, updatedAt: now };
              customerStore.put(customer);
            }
          } else {
            customer = {
              id: generateId(),
              name: cleanName,
              normalizedName,
              phone: cleanPhone,
              note: '',
              createdAt: now,
              updatedAt: now,
            };
            customerStore.put(customer);
          }

          const debt = {
            id: debtId,
            saleId,
            isLegacy: true,
            customerId: customer.id,
            originalAmountCents: safeAmount,
            paidAmountCents: 0,
            status: 'OPEN',
            dueDate: cleanDueDate,
            note: cleanNote,
            payments: [],
            createdAt: now,
            updatedAt: now,
          };
          debtStore.put(debt);
          setResult({ debt, customer });
        };
      }
    );
  }

  /**
   * Registra pagamento total ou parcial de fiado em Dinheiro ou Pix.
   * Quando `debtId` não é informado, abate cronologicamente das compras mais antigas para as mais novas (FIFO).
   * Retorna `remainingCustomerBalanceCents` global (todas as compras abertas do cliente) e
   * `remainingDebtBalanceCents` da compra/alvo específica.
   * @param {{
   *   customerId: string,
   *   amountCents: number,
   *   method: 'CASH' | 'PIX',
   *   note?: string,
   *   debtId?: string | null,
   *   paidAt?: string
   * }} input
   */
  async function registerCustomerPayment(input) {
    if (paymentWriteLocked) {
      throw new Error('Recebimento já está sendo registrado. Aguarde um instante.');
    }

    const amountCents = Math.trunc(input.amountCents);
    if (!Number.isSafeInteger(amountCents) || amountCents <= 0) {
      throw new Error('Informe um valor recebido maior que zero.');
    }

    if (input.method !== 'CASH' && input.method !== 'PIX') {
      throw new Error('Escolha se o pagamento entrou em Dinheiro ou Pix.');
    }

    const now = input.paidAt || new Date().toISOString();
    const cleanNote = String(input.note ?? '').trim();

    paymentWriteLocked = true;
    try {
      return await repo.runTransaction(
        [STORES.DEBT_ENTRIES, STORES.SETTINGS],
        'readwrite',
        (stores, setResult, abortWithError) => {
          const debtStore = stores[STORES.DEBT_ENTRIES];
          const settingsStore = stores[STORES.SETTINGS];
          const idx = debtStore.index('by_customerId');
          const req = idx.getAll(input.customerId);

          req.onsuccess = () => {
            const allOpenCustomerDebts = (req.result || []).filter(
              (d) => d.status === 'OPEN' || d.status === 'PARTIAL'
            );

            const totalCustomerBalanceBefore = allOpenCustomerDebts.reduce(
              (sum, d) => sum + Math.max(0, d.originalAmountCents - d.paidAmountCents),
              0
            );

            const targetDebts = allOpenCustomerDebts
              .filter((d) => !input.debtId || d.id === input.debtId)
              .sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0));

            const targetAvailable = targetDebts.reduce(
              (sum, d) => sum + Math.max(0, d.originalAmountCents - d.paidAmountCents),
              0
            );

            if (targetAvailable <= 0) {
              abortWithError(new Error('Não há saldo pendente para quitar nesta conta.'));
              return;
            }

            if (amountCents > targetAvailable) {
              abortWithError(
                new Error(
                  `O valor informado (${formatCents(amountCents)}) é maior que a dívida atual (${formatCents(targetAvailable)}).`
                )
              );
              return;
            }

            let remainingToApply = amountCents;
            const updatedEntries = [];

            for (const debt of targetDebts) {
              if (remainingToApply <= 0) break;
              const debtRem = Math.max(0, debt.originalAmountCents - debt.paidAmountCents);
              if (debtRem <= 0) continue;

              const slice = Math.min(debtRem, remainingToApply);
              const nextPaid = debt.paidAmountCents + slice;
              const nextStatus = nextPaid >= debt.originalAmountCents ? 'PAID' : 'PARTIAL';
              const paymentRecord = {
                id: generateId(),
                amountCents: slice,
                method: input.method,
                paidAt: now,
                note: cleanNote,
              };

              const updated = {
                ...debt,
                paidAmountCents: nextPaid,
                status: nextStatus,
                payments: [...(debt.payments || []), paymentRecord],
                updatedAt: now,
              };

              debtStore.put(updated);
              updatedEntries.push(updated);
              remainingToApply -= slice;
            }

            // Incrementa contador de lembrete de backup também em quitações de fiado
            const backupReq = settingsStore.get('salesSinceLastBackup');
            backupReq.onsuccess = () => {
              const prev = backupReq.result ? Number(backupReq.result.value) || 0 : 0;
              settingsStore.put({ key: 'salesSinceLastBackup', value: prev + 1 });
            };

            setResult({
              appliedCents: amountCents,
              remainingCustomerBalanceCents: Math.max(0, totalCustomerBalanceBefore - amountCents),
              remainingDebtBalanceCents: Math.max(0, targetAvailable - amountCents),
              updatedEntries,
            });
          };
        }
      );
    } finally {
      paymentWriteLocked = false;
    }
  }

  /**
   * Atualiza dados de contato do cliente sem fragmentar histórico.
   * @param {string} customerId
   * @param {{ name?: string, phone?: string, note?: string }} patch
   */
  async function updateCustomer(customerId, patch) {
    const now = new Date().toISOString();
    return repo.runTransaction([STORES.CUSTOMERS], 'readwrite', (stores, setResult, abortWithError) => {
      const store = stores[STORES.CUSTOMERS];
      const req = store.get(customerId);
      req.onsuccess = () => {
        const current = req.result;
        if (!current) {
          abortWithError(new Error('Cliente não encontrado.'));
          return;
        }

        const nextName =
          patch.name !== undefined
            ? String(patch.name).trim().replace(/\s+/g, ' ')
            : current.name;

        if (!nextName) {
          abortWithError(new Error('O nome do cliente não pode ficar vazio.'));
          return;
        }

        const nextNorm = normalizeText(nextName);
        const save = () => {
          const updated = {
            ...current,
            name: nextName,
            normalizedName: nextNorm,
            phone: patch.phone !== undefined ? String(patch.phone).trim() : (current.phone || ''),
            note: patch.note !== undefined ? String(patch.note).trim() : (current.note || ''),
            updatedAt: now,
          };
          store.put(updated);
          setResult(updated);
        };

        if (nextNorm !== current.normalizedName) {
          const dupReq = store.index('by_normalizedName').get(nextNorm);
          dupReq.onsuccess = () => {
            const dup = dupReq.result;
            if (dup && dup.id !== customerId) {
              abortWithError(new Error(`Já existe outro cliente cadastrado como "${dup.name}".`));
              return;
            }
            save();
          };
        } else {
          save();
        }
      };
    });
  }

  /**
   * Monta mensagem educada e clara pronta para enviar no WhatsApp.
   * Aceita nome do vendedor (`string`) ou objeto `{ sellerName, pixKey }`.
   * @param {any} customerGroup
   * @param {string | { sellerName?: string, pixKey?: string }} [sellerOrSettings]
   * @returns {string}
   */
  function buildWhatsAppDebtMessage(customerGroup, sellerOrSettings = '') {
    const sellerName =
      typeof sellerOrSettings === 'string'
        ? sellerOrSettings.trim()
        : String(sellerOrSettings?.sellerName ?? '').trim();
    const pixKey =
      typeof sellerOrSettings === 'object' && sellerOrSettings !== null
        ? String(sellerOrSettings.pixKey ?? '').trim()
        : '';

    const firstName = customerGroup.customer.name.split(' ')[0];
    const intro = customerGroup.hasOverdue
      ? `Olá, ${firstName}! Tudo bem? Passando para lembrar dos sacolés que já passaram da data combinada:`
      : `Olá, ${firstName}! Tudo bem? Passando para compartilhar o resumo dos sacolés em aberto:`;

    const lines = [intro, ''];

    for (const entry of customerGroup.entries) {
      const dateStr = formatDateBR(entry.createdAt);
      const isLegacy = Boolean(entry.isLegacy || String(entry.saleId || '').startsWith('legacy_'));
      const itemsText = isLegacy
        ? entry.note
          ? `Saldo anterior (${entry.note})`
          : 'Saldo anterior'
        : (entry.items || []).map((it) => `${it.qty}x ${it.flavorNameSnapshot}`).join(', ') || 'Sacolés';

      let line = `• ${dateStr}: ${itemsText} — ${formatCents(entry.originalAmountCents)}`;
      if (entry.paidAmountCents > 0) {
        line += ` (já pago ${formatCents(entry.paidAmountCents)}, falta ${formatCents(entry.remainingCents)})`;
      }
      lines.push(line);
    }

    lines.push('');
    lines.push(`*Total em aberto: ${formatCents(customerGroup.totalRemainingCents)}*`);

    if (pixKey) {
      lines.push(`💳 Chave Pix para pagamento: ${pixKey}`);
    }

    if (sellerName) {
      lines.push(`Obrigada! — ${sellerName}`);
    } else {
      lines.push('Qualquer dúvida estou à disposição. Obrigada!');
    }
    return lines.join('\n');
  }

  /**
   * Monta mensagem de recibo/comprovante de pagamento de fiado para WhatsApp.
   * @param {{
   *   customerName: string,
   *   amountCents: number,
   *   remainingCents?: number,
   *   method?: 'CASH' | 'PIX',
   *   paidAt?: string,
   *   sellerName?: string
   * }} input
   * @returns {string}
   */
  function buildWhatsAppReceiptMessage({
    customerName,
    amountCents,
    remainingCents = 0,
    method = 'CASH',
    paidAt = new Date().toISOString(),
    sellerName = '',
  }) {
    const firstName = String(customerName ?? 'Cliente').trim().split(/\s+/)[0] || 'Cliente';
    const methodLabel = method === 'PIX' ? 'Pix' : 'Dinheiro';
    const dateStr = formatDateBR(paidAt);
    const lines = [
      `Olá, ${firstName}! Confirmando o recebimento de *${formatCents(amountCents)}* via ${methodLabel}${dateStr ? ` em ${dateStr}` : ''}. ✅`,
    ];

    if (remainingCents > 0) {
      lines.push(`Saldo restante em aberto: *${formatCents(remainingCents)}*`);
    } else {
      lines.push('Conta totalmente quitada! Muito obrigada pela preferência.');
    }

    const cleanSeller = String(sellerName ?? '').trim();
    if (cleanSeller) {
      lines.push(`— ${cleanSeller}`);
    }
    return lines.join('\n');
  }

  /**
   * Constrói link HTTPS oficial do WhatsApp com ou sem número cadastrado.
   * @param {string} phone
   * @param {string} text
   * @returns {string}
   */
  function buildWhatsAppUrl(phone, text) {
    const cleanPhone = sanitizePhoneForWhatsApp(phone);
    const encoded = encodeURIComponent(text);
    return cleanPhone
      ? `https://wa.me/${cleanPhone}?text=${encoded}`
      : `https://wa.me/?text=${encoded}`;
  }

  return {
    listCustomers,
    getOpenDebtCustomerCount,
    searchCustomersWithBalance,
    getGroupedOpenDebts,
    getPaidHistory,
    createLegacyDebt,
    registerCustomerPayment,
    updateCustomer,
    buildWhatsAppDebtMessage,
    buildWhatsAppReceiptMessage,
    buildWhatsAppUrl,
  };
}
