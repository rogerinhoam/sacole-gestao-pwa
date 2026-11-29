// @ts-check
import { FLAVOR_COLORS, STORES } from '../db/schema.js';
import { formatCents } from '../utils/money.js';
import { generateId, isValidHexColor, normalizeText } from '../utils/text.js';

/**
 * Monta o texto do Cardápio do Dia pronto para copiar ou enviar no WhatsApp / Status.
 * Lista apenas sabores ativos com saldo positivo no estoque.
 * @param {Array<any>} flavors
 * @param {{ sellerName?: string, pixKey?: string }} [settings]
 * @returns {string}
 */
export function buildDailyMenuText(flavors, settings = {}) {
  const available = (Array.isArray(flavors) ? flavors : [])
    .filter((f) => f && f.isActive !== false && Number(f.stockQty) > 0)
    .sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'pt-BR'));

  if (available.length === 0) {
    return 'No momento estamos sem sabores disponíveis no freezer. Em breve teremos novidades!';
  }

  const sellerName = String(settings?.sellerName ?? '').trim();
  const pixKey = String(settings?.pixKey ?? '').trim();

  const lines = [
    sellerName ? `🍧 *Cardápio do Dia — ${sellerName}*` : '🍧 *Cardápio do Dia — Sacolés Artesanais*',
    '',
  ];

  for (const f of available) {
    const minAlert = Number.isInteger(f.minStockAlert) ? f.minStockAlert : 5;
    const lowWarn = f.stockQty <= Math.max(1, Math.min(3, minAlert)) ? ` _(últimas ${f.stockQty} un!)_` : '';
    lines.push(`• ${f.name} — ${formatCents(f.unitPriceCents)}${lowWarn}`);
  }

  if (pixKey) {
    lines.push('');
    lines.push(`💳 Chave Pix: ${pixKey}`);
  }

  lines.push('');
  lines.push('Peça o seu pelo WhatsApp!');
  return lines.join('\n');
}

/**
 * Serviço de Estoque (Controle do Freezer e Bolsa Térmica): sabores, reposições, ajustes e preços.
 * @param {ReturnType<import('../db/repository.js').createRepository>} repo
 */
export function createStockService(repo) {
  let stockWriteLocked = false;

  /**
   * Trava anti-duplo-toque para operações mutáveis de estoque.
   * @template T
   * @param {() => Promise<T>} fn
   * @returns {Promise<T>}
   */
  async function withStockLock(fn) {
    if (stockWriteLocked) {
      throw new Error('Operação de estoque já está em andamento. Aguarde um instante.');
    }
    stockWriteLocked = true;
    try {
      return await fn();
    } finally {
      stockWriteLocked = false;
    }
  }

  /**
   * Lista sabores ordenados alfabeticamente (ou incluindo arquivados).
   * @param {{ includeArchived?: boolean }} [options]
   */
  async function listFlavors({ includeArchived = false } = {}) {
    const all = await repo.getAll(STORES.FLAVORS);
    const filtered = includeArchived ? all : all.filter((f) => f.isActive !== false);
    return filtered
      .map((f) => ({
        ...f,
        costPriceCents: Number.isSafeInteger(f.costPriceCents) && f.costPriceCents >= 0 ? f.costPriceCents : 0,
        coolerQty: Number.isSafeInteger(f.coolerQty) && f.coolerQty >= 0 ? f.coolerQty : 0,
      }))
      .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
  }

  /**
   * Cadastra um novo sabor e registra estoque inicial (se > 0) como PRODUCTION_IN.
   * @param {{
   *   name: string,
   *   unitPriceCents: number,
   *   costPriceCents?: number,
   *   initialStockQty?: number,
   *   coolerQty?: number,
   *   minStockAlert?: number,
   *   colorTag?: string,
   *   category?: string
   * }} input
   */
  async function createFlavor(input) {
    const cleanName = String(input.name ?? '').trim().replace(/\s+/g, ' ');
    if (!cleanName) {
      throw new Error('Informe o nome do sabor.');
    }

    const normalizedName = normalizeText(cleanName);
    const unitPriceCents = Math.trunc(input.unitPriceCents);
    if (!Number.isSafeInteger(unitPriceCents) || unitPriceCents <= 0) {
      throw new Error('Informe um preço unitário maior que zero.');
    }

    const costPriceCents = Math.trunc(input.costPriceCents ?? 0);
    if (!Number.isSafeInteger(costPriceCents) || costPriceCents < 0) {
      throw new Error('O custo unitário não pode ser negativo.');
    }

    const initialStockQty = Math.trunc(input.initialStockQty ?? 0);
    if (!Number.isSafeInteger(initialStockQty) || initialStockQty < 0) {
      throw new Error('A quantidade inicial não pode ser negativa.');
    }

    const coolerQty = Math.trunc(input.coolerQty ?? 0);
    if (!Number.isSafeInteger(coolerQty) || coolerQty < 0 || coolerQty > initialStockQty) {
      throw new Error('A quantidade na bolsa térmica deve estar entre 0 e o estoque inicial.');
    }

    const minStockAlert = Math.trunc(input.minStockAlert ?? 5);
    if (!Number.isSafeInteger(minStockAlert) || minStockAlert < 0) {
      throw new Error('O alerta de estoque mínimo não pode ser negativo.');
    }

    const colorTag = input.colorTag !== undefined ? input.colorTag : FLAVOR_COLORS[0];
    if (!isValidHexColor(colorTag)) {
      throw new Error('Cor de etiqueta inválida. Selecione uma cor válida.');
    }

    const category = String(input.category ?? '').trim();
    const now = new Date().toISOString();
    const id = generateId();

    return repo.runTransaction(
      [STORES.FLAVORS, STORES.STOCK_MOVEMENTS],
      'readwrite',
      (stores, setResult, abortWithError) => {
        const flavorStore = stores[STORES.FLAVORS];
        const movStore = stores[STORES.STOCK_MOVEMENTS];
        const idx = flavorStore.index('by_normalizedName');
        const checkReq = idx.getAll(normalizedName);

        checkReq.onsuccess = () => {
          const matches = checkReq.result || [];
          const activeDup = matches.find((item) => item.isActive !== false);
          if (activeDup) {
            abortWithError(new Error(`Já existe um sabor ativo chamado "${activeDup.name}".`));
            return;
          }

          const flavor = {
            id,
            name: cleanName,
            normalizedName,
            unitPriceCents,
            costPriceCents,
            stockQty: initialStockQty,
            coolerQty,
            minStockAlert,
            colorTag,
            category,
            isActive: true,
            createdAt: now,
            updatedAt: now,
          };

          flavorStore.put(flavor);

          if (initialStockQty > 0) {
            movStore.put({
              id: generateId(),
              flavorId: id,
              type: 'PRODUCTION_IN',
              qtyDelta: initialStockQty,
              referenceSaleId: null,
              createdAt: now,
              note: 'Estoque inicial no cadastro',
            });
          }

          setResult(flavor);
        };
      }
    );
  }

  /**
   * Atualiza dados cadastrais do sabor sem modificar vendas ou fiados anteriores.
   * @param {string} id
   * @param {{
   *   name?: string,
   *   unitPriceCents?: number,
   *   costPriceCents?: number,
   *   minStockAlert?: number,
   *   colorTag?: string,
   *   category?: string
   * }} patch
   */
  async function updateFlavor(id, patch) {
    const now = new Date().toISOString();
    return repo.runTransaction([STORES.FLAVORS], 'readwrite', (stores, setResult, abortWithError) => {
      const store = stores[STORES.FLAVORS];
      const getReq = store.get(id);

      getReq.onsuccess = () => {
        const current = getReq.result;
        if (!current) {
          abortWithError(new Error('Sabor não encontrado.'));
          return;
        }

        const nextName =
          patch.name !== undefined
            ? String(patch.name).trim().replace(/\s+/g, ' ')
            : current.name;

        if (!nextName) {
          abortWithError(new Error('Informe o nome do sabor.'));
          return;
        }

        const nextNorm = normalizeText(nextName);
        const nextPrice =
          patch.unitPriceCents !== undefined
            ? Math.trunc(patch.unitPriceCents)
            : current.unitPriceCents;

        if (!Number.isSafeInteger(nextPrice) || nextPrice <= 0) {
          abortWithError(new Error('Informe um preço unitário maior que zero.'));
          return;
        }

        const nextCost =
          patch.costPriceCents !== undefined
            ? Math.trunc(patch.costPriceCents)
            : (current.costPriceCents ?? 0);

        if (!Number.isSafeInteger(nextCost) || nextCost < 0) {
          abortWithError(new Error('O custo unitário não pode ser negativo.'));
          return;
        }

        const nextAlert =
          patch.minStockAlert !== undefined
            ? Math.trunc(patch.minStockAlert)
            : current.minStockAlert;

        if (!Number.isSafeInteger(nextAlert) || nextAlert < 0) {
          abortWithError(new Error('O alerta de estoque mínimo não pode ser negativo.'));
          return;
        }

        const nextColor = patch.colorTag !== undefined ? patch.colorTag : current.colorTag;
        if (!isValidHexColor(nextColor)) {
          abortWithError(new Error('Cor de etiqueta inválida. Selecione uma cor válida.'));
          return;
        }

        const saveUpdated = () => {
          const updated = {
            ...current,
            name: nextName,
            normalizedName: nextNorm,
            unitPriceCents: nextPrice,
            costPriceCents: nextCost,
            coolerQty: Number.isSafeInteger(current.coolerQty) ? current.coolerQty : 0,
            minStockAlert: nextAlert,
            colorTag: nextColor,
            category: patch.category !== undefined ? String(patch.category).trim() : (current.category || ''),
            updatedAt: now,
          };
          store.put(updated);
          setResult(updated);
        };

        if (nextNorm !== current.normalizedName) {
          const checkReq = store.index('by_normalizedName').getAll(nextNorm);
          checkReq.onsuccess = () => {
            const dup = (checkReq.result || []).find(
              (item) => item.id !== id && item.isActive !== false
            );
            if (dup) {
              abortWithError(new Error(`Já existe outro sabor ativo chamado "${dup.name}".`));
              return;
            }
            saveUpdated();
          };
        } else {
          saveUpdated();
        }
      };
    });
  }

  /**
   * Arquiva (soft-delete) um sabor preservando histórico de vendas e movimentações.
   * @param {string} id
   */
  async function archiveFlavor(id) {
    const now = new Date().toISOString();
    return repo.runTransaction([STORES.FLAVORS], 'readwrite', (stores, setResult, abortWithError) => {
      const store = stores[STORES.FLAVORS];
      const req = store.get(id);
      req.onsuccess = () => {
        const flavor = req.result;
        if (!flavor) {
          abortWithError(new Error('Sabor não encontrado.'));
          return;
        }
        const updated = { ...flavor, isActive: false, coolerQty: 0, updatedAt: now };
        store.put(updated);
        setResult(updated);
      };
    });
  }

  /**
   * Reativa um sabor arquivado caso não exista outro ativo com o mesmo nome.
   * @param {string} id
   */
  async function restoreFlavor(id) {
    const now = new Date().toISOString();
    return repo.runTransaction([STORES.FLAVORS], 'readwrite', (stores, setResult, abortWithError) => {
      const store = stores[STORES.FLAVORS];
      const req = store.get(id);
      req.onsuccess = () => {
        const flavor = req.result;
        if (!flavor) {
          abortWithError(new Error('Sabor não encontrado.'));
          return;
        }
        const dupReq = store.index('by_normalizedName').getAll(flavor.normalizedName);
        dupReq.onsuccess = () => {
          const dup = (dupReq.result || []).find(
            (item) => item.id !== id && item.isActive !== false
          );
          if (dup) {
            abortWithError(new Error(`Já existe um sabor ativo chamado "${dup.name}".`));
            return;
          }
          const updated = {
            ...flavor,
            isActive: true,
            coolerQty: Number.isSafeInteger(flavor.coolerQty) ? flavor.coolerQty : 0,
            updatedAt: now,
          };
          store.put(updated);
          setResult(updated);
        };
      };
    });
  }

  /**
   * Repõe nova leva produzida no freezer (PRODUCTION_IN).
   * Rejeita sabores arquivados.
   * @param {string} flavorId
   * @param {number} qty
   * @param {string} [note]
   */
  async function replenishStock(flavorId, qty, note = '') {
    const addQty = Math.trunc(qty);
    if (!Number.isSafeInteger(addQty) || addQty <= 0) {
      throw new Error('Informe uma quantidade maior que zero para repor.');
    }

    const now = new Date().toISOString();
    const cleanNote = String(note ?? '').trim() || 'Reposição de leva';

    return withStockLock(() =>
      repo.runTransaction(
        [STORES.FLAVORS, STORES.STOCK_MOVEMENTS],
        'readwrite',
        (stores, setResult, abortWithError) => {
          const flavorStore = stores[STORES.FLAVORS];
          const movStore = stores[STORES.STOCK_MOVEMENTS];
          const req = flavorStore.get(flavorId);

          req.onsuccess = () => {
            const flavor = req.result;
            if (!flavor) {
              abortWithError(new Error('Sabor não encontrado.'));
              return;
            }
            if (flavor.isActive === false) {
              abortWithError(new Error('Este sabor está arquivado. Reative-o antes de repor estoque.'));
              return;
            }
            const updated = {
              ...flavor,
              stockQty: flavor.stockQty + addQty,
              coolerQty: Number.isSafeInteger(flavor.coolerQty) ? flavor.coolerQty : 0,
              updatedAt: now,
            };
            flavorStore.put(updated);

            const movement = {
              id: generateId(),
              flavorId,
              type: 'PRODUCTION_IN',
              qtyDelta: addQty,
              referenceSaleId: null,
              createdAt: now,
              note: cleanNote,
            };
            movStore.put(movement);
            setResult({ flavor: updated, movement });
          };
        }
      )
    );
  }

  /**
   * Ajuste manual ou baixa sem venda (consumo próprio, brinde, avaria ou acerto).
   * Rejeita sabores arquivados.
   * @param {string} flavorId
   * @param {number} qtyDelta
   * @param {string} [note]
   */
  async function adjustStock(flavorId, qtyDelta, note = '') {
    const delta = Math.trunc(qtyDelta);
    if (!Number.isSafeInteger(delta) || delta === 0) {
      throw new Error('Informe uma quantidade diferente de zero para o ajuste.');
    }

    const now = new Date().toISOString();
    const cleanNote = String(note ?? '').trim() || (delta < 0 ? 'Baixa manual' : 'Acerto de contagem');

    return withStockLock(() =>
      repo.runTransaction(
        [STORES.FLAVORS, STORES.STOCK_MOVEMENTS],
        'readwrite',
        (stores, setResult, abortWithError) => {
          const flavorStore = stores[STORES.FLAVORS];
          const movStore = stores[STORES.STOCK_MOVEMENTS];
          const req = flavorStore.get(flavorId);

          req.onsuccess = () => {
            const flavor = req.result;
            if (!flavor) {
              abortWithError(new Error('Sabor não encontrado.'));
              return;
            }
            if (flavor.isActive === false) {
              abortWithError(new Error('Este sabor está arquivado. Reative-o antes de ajustar o estoque.'));
              return;
            }
            const nextStockQty = flavor.stockQty + delta;
            const currentCooler = Math.max(0, Math.trunc(flavor.coolerQty ?? 0));
            const nextCoolerQty = Math.min(currentCooler, Math.max(0, nextStockQty));
            const updated = {
              ...flavor,
              stockQty: nextStockQty,
              coolerQty: nextCoolerQty,
              updatedAt: now,
            };
            flavorStore.put(updated);

            const movement = {
              id: generateId(),
              flavorId,
              type: 'LOSS_ADJUST',
              qtyDelta: delta,
              referenceSaleId: null,
              createdAt: now,
              note: cleanNote,
            };
            movStore.put(movement);
            setResult({ flavor: updated, movement });
          };
        }
      )
    );
  }

  /**
   * Reposição em lote ("Leva do Dia") em uma única transação atômica.
   * @param {Array<{ flavorId: string, qty: number }>} entries
   * @param {string} [note]
   */
  async function replenishBatch(entries, note = '') {
    if (!Array.isArray(entries)) {
      throw new Error('Lista de reposição em lote inválida.');
    }

    /** @type {Map<string, number>} */
    const qtyByFlavor = new Map();
    for (const entry of entries) {
      if (!entry || !entry.flavorId) continue;
      const numeric = Number(entry.qty);
      if (!Number.isFinite(numeric)) {
        throw new Error('Quantidade inválida na reposição em lote.');
      }
      const qty = Math.trunc(numeric);
      if (qty < 0) {
        throw new Error('A quantidade de reposição em lote não pode ser negativa.');
      }
      if (qty === 0) continue;
      if (!Number.isSafeInteger(qty)) {
        throw new Error('Quantidade inválida na reposição em lote.');
      }
      qtyByFlavor.set(entry.flavorId, (qtyByFlavor.get(entry.flavorId) || 0) + qty);
    }

    if (qtyByFlavor.size === 0) {
      throw new Error('Informe pelo menos 1 sabor com quantidade maior que zero para repor.');
    }

    const now = new Date().toISOString();
    const cleanNote = String(note ?? '').trim() || 'Leva do Dia (reposição em lote)';
    const flavorIds = Array.from(qtyByFlavor.keys());

    return withStockLock(() =>
      repo.runTransaction(
        [STORES.FLAVORS, STORES.STOCK_MOVEMENTS],
        'readwrite',
        (stores, setResult, abortWithError) => {
          const flavorStore = stores[STORES.FLAVORS];
          const movStore = stores[STORES.STOCK_MOVEMENTS];
          /** @type {Record<string, any>} */
          const loaded = {};
          let pending = flavorIds.length;

          for (const flavorId of flavorIds) {
            const req = flavorStore.get(flavorId);
            req.onsuccess = () => {
              loaded[flavorId] = req.result;
              pending -= 1;
              if (pending > 0) return;

              for (const id of flavorIds) {
                const flavor = loaded[id];
                if (!flavor) {
                  abortWithError(new Error('Um dos sabores selecionados não foi encontrado.'));
                  return;
                }
                if (flavor.isActive === false) {
                  abortWithError(new Error(`O sabor "${flavor.name}" está arquivado e não pode ser reposto.`));
                  return;
                }
              }

              const updatedFlavors = [];
              const movements = [];
              let totalAddedQty = 0;

              for (const id of flavorIds) {
                const flavor = loaded[id];
                const addQty = qtyByFlavor.get(id) || 0;
                const updated = {
                  ...flavor,
                  stockQty: flavor.stockQty + addQty,
                  coolerQty: Number.isSafeInteger(flavor.coolerQty) ? flavor.coolerQty : 0,
                  updatedAt: now,
                };
                flavorStore.put(updated);
                updatedFlavors.push(updated);

                const mov = {
                  id: generateId(),
                  flavorId: id,
                  type: 'PRODUCTION_IN',
                  qtyDelta: addQty,
                  referenceSaleId: null,
                  createdAt: now,
                  note: cleanNote,
                };
                movStore.put(mov);
                movements.push(mov);
                totalAddedQty += addQty;
              }

              setResult({ updatedFlavors, movements, totalAddedQty });
            };
          }
        }
      )
    );
  }

  /**
   * Reajusta o preço unitário de sabores ativos em lote (opcionalmente filtrando por categoria).
   * Garante que nenhum sabor fique abaixo de R$ 0,10 (10 centavos).
   * @param {{ deltaCents: number, category?: string }} input
   */
  async function bulkAdjustPrices({ deltaCents, category = 'ALL' }) {
    const delta = Math.trunc(deltaCents);
    if (!Number.isSafeInteger(delta) || delta === 0) {
      throw new Error('Informe um valor de reajuste diferente de zero.');
    }

    const cleanCat = String(category ?? 'ALL').trim();
    const normCat = cleanCat && cleanCat.toUpperCase() !== 'ALL' ? normalizeText(cleanCat) : '';
    const now = new Date().toISOString();

    return repo.runTransaction([STORES.FLAVORS], 'readwrite', (stores, setResult, abortWithError) => {
      const store = stores[STORES.FLAVORS];
      const req = store.getAll();
      req.onsuccess = () => {
        const all = req.result || [];
        const targets = all.filter((f) => {
          if (f.isActive === false) return false;
          if (!normCat) return true;
          return normalizeText(f.category || '') === normCat;
        });

        for (const f of targets) {
          if (f.unitPriceCents + delta < 10) {
            abortWithError(
              new Error(`O reajuste deixaria "${f.name}" com preço abaixo de R$ 0,10.`)
            );
            return;
          }
        }

        const updatedFlavors = [];
        for (const f of targets) {
          const updated = {
            ...f,
            unitPriceCents: f.unitPriceCents + delta,
            updatedAt: now,
          };
          store.put(updated);
          updatedFlavors.push(updated);
        }

        setResult({ updatedCount: updatedFlavors.length, updatedFlavors });
      };
    });
  }

  /**
   * Separa unidades do freezer para a bolsa térmica (isopor), mantendo `0 <= coolerQty <= stockQty`.
   * Não altera o saldo total (`stockQty`).
   * @param {Array<{ flavorId: string, qty: number }>} entries
   */
  async function loadCooler(entries) {
    if (!Array.isArray(entries)) {
      throw new Error('Lista de carga para bolsa térmica inválida.');
    }

    /** @type {Map<string, number>} */
    const qtyByFlavor = new Map();
    for (const entry of entries) {
      if (!entry || !entry.flavorId) continue;
      const numeric = Number(entry.qty);
      if (!Number.isFinite(numeric)) {
        throw new Error('Quantidade inválida para bolsa térmica.');
      }
      const qty = Math.trunc(numeric);
      if (qty < 0) {
        throw new Error('A quantidade para a bolsa térmica não pode ser negativa.');
      }
      if (qty === 0) continue;
      if (!Number.isSafeInteger(qty)) {
        throw new Error('Quantidade inválida para bolsa térmica.');
      }
      qtyByFlavor.set(entry.flavorId, (qtyByFlavor.get(entry.flavorId) || 0) + qty);
    }

    if (qtyByFlavor.size === 0) {
      throw new Error('Informe pelo menos 1 sabor para colocar na bolsa térmica.');
    }

    const now = new Date().toISOString();
    const flavorIds = Array.from(qtyByFlavor.keys());

    return withStockLock(() =>
      repo.runTransaction([STORES.FLAVORS], 'readwrite', (stores, setResult, abortWithError) => {
        const flavorStore = stores[STORES.FLAVORS];
        /** @type {Record<string, any>} */
        const loaded = {};
        let pending = flavorIds.length;

        for (const flavorId of flavorIds) {
          const req = flavorStore.get(flavorId);
          req.onsuccess = () => {
            loaded[flavorId] = req.result;
            pending -= 1;
            if (pending > 0) return;

            for (const id of flavorIds) {
              const flavor = loaded[id];
              if (!flavor) {
                abortWithError(new Error('Um dos sabores selecionados não foi encontrado.'));
                return;
              }
              if (flavor.isActive === false) {
                abortWithError(new Error(`O sabor "${flavor.name}" está arquivado.`));
                return;
              }
              const addCooler = qtyByFlavor.get(id) || 0;
              const currentCooler = Math.max(0, Math.trunc(flavor.coolerQty ?? 0));
              const availableInFreezer = Math.max(0, flavor.stockQty - currentCooler);
              if (currentCooler + addCooler > flavor.stockQty) {
                abortWithError(
                  new Error(
                    `Saldo insuficiente no freezer para "${flavor.name}" (disponível fora da bolsa: ${availableInFreezer} un).`
                  )
                );
                return;
              }
            }

            const updatedFlavors = [];
            for (const id of flavorIds) {
              const flavor = loaded[id];
              const addCooler = qtyByFlavor.get(id) || 0;
              const currentCooler = Math.max(0, Math.trunc(flavor.coolerQty ?? 0));
              const updated = {
                ...flavor,
                coolerQty: currentCooler + addCooler,
                updatedAt: now,
              };
              flavorStore.put(updated);
              updatedFlavors.push(updated);
            }

            setResult({ updatedFlavors });
          };
        }
      })
    );
  }

  /**
   * Devolve unidades da bolsa térmica para o freezer sem alterar `stockQty`.
   * @param {string} flavorId
   * @param {number} qty
   */
  async function returnCoolerToFreezer(flavorId, qty) {
    const returnQty = Math.trunc(qty);
    if (!Number.isSafeInteger(returnQty) || returnQty <= 0) {
      throw new Error('Informe uma quantidade maior que zero para devolver ao freezer.');
    }

    const now = new Date().toISOString();
    return withStockLock(() =>
      repo.runTransaction([STORES.FLAVORS], 'readwrite', (stores, setResult, abortWithError) => {
        const flavorStore = stores[STORES.FLAVORS];
        const req = flavorStore.get(flavorId);
        req.onsuccess = () => {
          const flavor = req.result;
          if (!flavor) {
            abortWithError(new Error('Sabor não encontrado.'));
            return;
          }
          const currentCooler = Math.max(0, Math.trunc(flavor.coolerQty ?? 0));
          if (returnQty > currentCooler) {
            abortWithError(
              new Error(`Quantidade maior que o saldo na bolsa térmica (${currentCooler} un).`)
            );
            return;
          }
          const updated = {
            ...flavor,
            coolerQty: currentCooler - returnQty,
            updatedAt: now,
          };
          flavorStore.put(updated);
          setResult({ flavor: updated, returnedQty: returnQty });
        };
      })
    );
  }

  /**
   * Lista movimentações recentes de um sabor específico (mais novas primeiro) usando índice composto.
   * @param {string} flavorId
   * @param {number} [limit]
   */
  async function getFlavorMovements(flavorId, limit = 30) {
    const safeLimit = Math.max(1, Math.trunc(limit));
    return repo.runTransaction([STORES.STOCK_MOVEMENTS], 'readonly', (stores, setResult) => {
      const store = stores[STORES.STOCK_MOVEMENTS];
      if (store.indexNames.contains('by_flavor_createdAt')) {
        const idx = store.index('by_flavor_createdAt');
        const range = IDBKeyRange.bound([flavorId, ''], [flavorId, '\uffff']);
        const req = idx.openCursor(range, 'prev');
        /** @type {Array<any>} */
        const collected = [];
        req.onsuccess = () => {
          const cursor = req.result;
          if (!cursor || collected.length >= safeLimit) {
            setResult(collected);
            return;
          }
          collected.push(cursor.value);
          cursor.continue();
        };
      } else {
        const req = store.index('by_flavorId').getAll(flavorId);
        req.onsuccess = () => {
          const list = req.result || [];
          list.sort((a, b) => (a.createdAt > b.createdAt ? -1 : a.createdAt < b.createdAt ? 1 : 0));
          setResult(list.slice(0, safeLimit));
        };
      }
    });
  }

  return {
    listFlavors,
    createFlavor,
    updateFlavor,
    archiveFlavor,
    restoreFlavor,
    replenishStock,
    adjustStock,
    replenishBatch,
    bulkAdjustPrices,
    loadCooler,
    returnCoolerToFreezer,
    getFlavorMovements,
    buildDailyMenuText,
  };
}
