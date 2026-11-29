// @ts-check
import { openBottomSheet } from '../bottomSheet.js';
import { bindCurrencyInput } from '../components/currencyInput.js';
import { evaluateCartCombos } from '../../services/comboService.js';
import {
  addDaysToLocalKey,
  getLocalDayKey,
  getNextDayOfMonthKey,
  getNextWeekdayDate,
} from '../../utils/dates.js';
import { vibrate } from '../../utils/haptics.js';
import { ICONS, ILLUSTRATIONS } from '../../utils/icons.js';
import { calculateChangeCents, formatCents, formatCentsPlain } from '../../utils/money.js';
import { escapeHtml, isValidHexColor, normalizeText } from '../../utils/text.js';

const SMART_BILLS_CENTS = [500, 1000, 2000, 5000, 10000];
const DEFAULT_COLOR_TAG = '#2563EB';

/**
 * Garante uma cor hexadecimal válida para evitar injeção em `style="background:..."`.
 * @param {unknown} hex
 * @returns {string}
 */
function safeHexColor(hex) {
  return isValidHexColor(hex) ? /** @type {string} */ (hex) : DEFAULT_COLOR_TAG;
}

/**
 * Copia texto para área de transferência com fallback para contextos sem Clipboard API.
 * @param {string} text
 * @returns {Promise<boolean>}
 */
async function copyTextSafe(text) {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Usa fallback abaixo
    }
  }
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  }
  ta.remove();
  return ok;
}

/**
 * Entrega arquivo PNG gerado (compartilhamento nativo com fallback de download).
 * @param {Blob} blob
 * @param {string} filename
 * @param {string} title
 * @returns {Promise<'shared' | 'downloaded' | 'cancelled'>}
 */
async function deliverImageFile(blob, filename, title) {
  if (
    typeof File !== 'undefined' &&
    typeof navigator.share === 'function' &&
    typeof navigator.canShare === 'function'
  ) {
    try {
      const file = new File([blob], filename, { type: 'image/png' });
      if (navigator.canShare({ files: [file] })) {
        await navigator.share({
          title,
          files: [file],
        });
        return 'shared';
      }
    } catch (err) {
      if (err && typeof err === 'object' && 'name' in err && err.name === 'AbortError') {
        return 'cancelled';
      }
    }
  }

  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
  return 'downloaded';
}

/**
 * Exibe mensagem de erro acessível com scroll suave e destaque opcional no input.
 * @param {HTMLElement} errEl
 * @param {string} message
 * @param {HTMLElement | null} [inputEl]
 */
function showFieldError(errEl, message, inputEl = null) {
  errEl.setAttribute('role', 'alert');
  errEl.textContent = message;
  errEl.hidden = false;
  if (inputEl) {
    inputEl.classList.add('input--error');
    inputEl.focus();
  }
  errEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

/**
 * Oculta mensagem de erro e remove destaque de campos inválidos.
 * @param {HTMLElement} errEl
 * @param {Array<HTMLElement | null>} [inputs]
 */
function clearFieldError(errEl, inputs = []) {
  errEl.hidden = true;
  errEl.textContent = '';
  for (const el of inputs) {
    el?.classList.remove('input--error');
  }
}

/**
 * Retorna o saldo disponível do sabor considerando a origem ativa (`FREEZER` ou `COOLER`).
 * @param {any} flavor
 * @param {'FREEZER' | 'COOLER'} sellSource
 * @returns {number}
 */
function getAvailableStockForSource(flavor, sellSource) {
  if (sellSource === 'COOLER') {
    return Math.max(0, Math.trunc(flavor?.coolerQty ?? 0));
  }
  return Math.trunc(flavor?.stockQty ?? 0);
}

/**
 * Tela 1 — PDV Rápido de Vendas com baixa automática, combos, pagamento dividido e bolsa térmica.
 * @param {any} deps
 */
export function createSellView(deps) {
  const { store, stockService, salesService, debtService, receiptService, shell, refreshAll } = deps;

  /** @type {any | null} */
  let currentLastSale = null;
  let openingPaymentSheet = false;
  let renderedListKey = '';

  /**
   * Monta o HTML do badge de estoque do sabor no PDV conforme origem (`FREEZER` ou `COOLER`).
   * @param {any} flavor
   * @param {'FREEZER' | 'COOLER'} sellSource
   * @returns {string}
   */
  function buildStockBadgeHtml(flavor, sellSource) {
    if (sellSource === 'COOLER') {
      const coolerQty = Math.max(0, Math.trunc(flavor.coolerQty ?? 0));
      if (coolerQty === 0) {
        return `<span class="badge badge--danger" data-stock-badge>0 na bolsa</span>`;
      }
      if (coolerQty <= Math.min(3, Math.max(1, flavor.minStockAlert || 5))) {
        return `<span class="badge badge--warning tabular" data-stock-badge>${coolerQty} na bolsa</span>`;
      }
      return `<span class="badge badge--success tabular" data-stock-badge>${coolerQty} na bolsa</span>`;
    }

    if (flavor.stockQty < 0) {
      return `<span class="badge badge--danger tabular" data-stock-badge>Conferir (${flavor.stockQty})</span>`;
    }
    if (flavor.stockQty === 0) {
      return `<span class="badge badge--danger" data-stock-badge>Zerado</span>`;
    }
    if (flavor.stockQty <= flavor.minStockAlert) {
      return `<span class="badge badge--warning tabular" data-stock-badge>Restam ${flavor.stockQty}</span>`;
    }
    return `<span class="badge badge--success tabular" data-stock-badge>${flavor.stockQty} no freezer</span>`;
  }

  /**
   * Atualiza o card discreto de "Repetir última venda" + atalho de comprovante PNG com estado vivo.
   * @param {HTMLElement | null} repeatWrap
   * @param {boolean} canRepeatLast
   * @param {any | null} lastSale
   */
  function renderRepeatWrap(repeatWrap, canRepeatLast, lastSale) {
    if (!repeatWrap) return;
    const show = Boolean(canRepeatLast && lastSale);
    repeatWrap.hidden = !show;
    if (!show) {
      repeatWrap.innerHTML = '';
      return;
    }

    const itemsSummary = (lastSale.items || [])
      .map((it) => `${it.qty}x ${it.flavorNameSnapshot}`)
      .join(', ');

    repeatWrap.innerHTML = `
      <div style="display:flex;align-items:stretch;gap:8px;">
        <button type="button" id="btn-repeat-last-sale" class="btn sell-repeat-btn" style="flex:1;min-width:0;">
          <span style="font-size:0.88rem;font-weight:700;text-align:left;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">
            Repetir última: ${escapeHtml(itemsSummary)}
          </span>
          <span class="badge badge--primary tabular">${formatCents(lastSale.totalCents)}</span>
        </button>
        ${
          receiptService
            ? `<button type="button" id="btn-last-sale-receipt" class="btn btn--secondary btn--sm" aria-label="Gerar comprovante PNG da última venda" title="Comprovante PNG" style="flex-shrink:0;">${ICONS.receipt}</button>`
            : ''
        }
      </div>
    `;
  }

  /**
   * Abre folha rápida de visualização, compartilhamento e download de comprovante PNG da venda.
   * @param {any} sale
   */
  async function openReceiptPreviewSheet(sale) {
    if (!receiptService || !sale) return;
    try {
      const receipt = await receiptService.generateSaleReceiptPng(sale, store.state.settings);
      openBottomSheet({
        title: 'Comprovante da Venda',
        bodyHtml: `
          <img class="receipt-preview-img" src="${escapeHtml(receipt.dataUrl)}" alt="Comprovante visual da venda" />
        `,
        footerHtml: `
          <button type="button" id="btn-share-receipt-png" class="btn btn--primary btn--full">${ICONS.share} Compartilhar imagem</button>
          <button type="button" id="btn-download-receipt-png" class="btn btn--secondary btn--full">${ICONS.download} Baixar PNG</button>
        `,
        onMount: ({ footer, close }) => {
          const shareBtn = /** @type {HTMLButtonElement} */ (footer.querySelector('#btn-share-receipt-png'));
          const dlBtn = /** @type {HTMLButtonElement} */ (footer.querySelector('#btn-download-receipt-png'));

          shareBtn.addEventListener('click', async () => {
            if (shareBtn.disabled) return;
            shareBtn.disabled = true;
            try {
              const mode = await deliverImageFile(
                receipt.blob,
                receipt.filename,
                'Comprovante de Venda — Sacolé Fácil'
              );
              if (mode === 'shared') {
                close();
                shell.showToast({ message: 'Comprovante compartilhado!' });
              } else if (mode === 'downloaded') {
                close();
                shell.showToast({ message: 'Comprovante PNG salvo no aparelho!' });
              }
            } catch (err) {
              shell.showToast({
                message: err instanceof Error ? err.message : 'Erro ao compartilhar imagem.',
                tone: 'danger',
              });
            } finally {
              shareBtn.disabled = false;
            }
          });

          dlBtn.addEventListener('click', () => {
            const url = URL.createObjectURL(receipt.blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = receipt.filename;
            document.body.appendChild(a);
            a.click();
            a.remove();
            setTimeout(() => URL.revokeObjectURL(url), 4000);
            close();
            shell.showToast({ message: 'Comprovante PNG baixado!' });
          });
        },
      });
    } catch (err) {
      shell.showToast({
        message: err instanceof Error ? err.message : 'Não foi possível gerar o comprovante PNG.',
        tone: 'danger',
      });
    }
  }

  /**
   * Abre atalho rápido na tela Vender para carregar unidades do freezer para a bolsa térmica.
   */
  function openQuickCoolerLoadSheet() {
    const activeFlavors = store.state.flavors.filter((f) => f.isActive !== false);
    const availableFlavors = activeFlavors.filter(
      (f) => Math.max(0, Math.trunc(f.stockQty) - Math.trunc(f.coolerQty ?? 0)) > 0
    );

    if (availableFlavors.length === 0) {
      openBottomSheet({
        title: 'Carregar Bolsa Térmica',
        bodyHtml: `
          <div class="empty-state">
            <div class="empty-state__art">${ILLUSTRATIONS.coolerBag}</div>
            <div class="empty-state__title">Sem saldo livre no freezer</div>
            <p class="empty-state__desc">
              Todos os sacolés disponíveis já estão na bolsa térmica ou o estoque está zerado no momento.
            </p>
          </div>
        `,
        footerHtml: `<button type="button" id="btn-go-stock-cooler" class="btn btn--primary btn--full">Gerenciar no Estoque</button>`,
        onMount: ({ footer, close }) => {
          footer.querySelector('#btn-go-stock-cooler')?.addEventListener('click', () => {
            close();
            store.setActiveTab('stock');
          });
        },
      });
      return;
    }

    const rowsHtml = availableFlavors
      .map((f) => {
        const coolerQty = Math.max(0, Math.trunc(f.coolerQty ?? 0));
        const freeInFreezer = Math.max(0, Math.trunc(f.stockQty) - coolerQty);
        const safeId = escapeHtml(f.id);
        return `
          <div class="card" style="padding:10px 12px;display:flex;align-items:center;justify-content:space-between;gap:10px;">
            <div style="min-width:0;flex:1;">
              <div style="display:flex;align-items:center;gap:8px;">
                <span class="flavor-dot" style="background:${safeHexColor(f.colorTag)};"></span>
                <strong style="word-break:break-word;">${escapeHtml(f.name)}</strong>
              </div>
              <div style="font-size:0.8rem;color:var(--text-muted);margin-top:2px;">
                Na bolsa: ${coolerQty} un · Livre no freezer: ${freeInFreezer} un
              </div>
            </div>
            <input
              type="number"
              class="input tabular"
              style="width:84px;text-align:center;"
              data-load-cooler-id="${safeId}"
              inputmode="numeric"
              min="0"
              max="${freeInFreezer}"
              step="1"
              placeholder="0"
              aria-label="Quantidade de ${escapeHtml(f.name)} para colocar na bolsa"
            />
          </div>
        `;
      })
      .join('');

    openBottomSheet({
      title: 'Carregar Bolsa Térmica',
      bodyHtml: `
        <form id="quick-cooler-form" class="stack-sm">
          <p style="font-size:0.88rem;color:var(--text-secondary);">
            Informe quantas unidades de cada sabor vão do freezer para sua bolsa térmica agora:
          </p>
          ${rowsHtml}
          <p id="qc-error" class="field__error" hidden></p>
        </form>
      `,
      footerHtml: `
        <button type="submit" form="quick-cooler-form" id="btn-submit-quick-cooler" class="btn btn--primary btn--full">Confirmar Carga na Bolsa</button>
      `,
      onMount: ({ body, footer, close }) => {
        const form = /** @type {HTMLFormElement} */ (body.querySelector('#quick-cooler-form'));
        const errEl = /** @type {HTMLElement} */ (body.querySelector('#qc-error'));
        const submitBtn = /** @type {HTMLButtonElement} */ (footer.querySelector('#btn-submit-quick-cooler'));

        form.addEventListener('submit', async (e) => {
          e.preventDefault();
          if (submitBtn.disabled) return;
          clearFieldError(errEl);

          /** @type {Array<{ flavorId: string, qty: number }>} */
          const entries = [];
          for (const input of Array.from(body.querySelectorAll('[data-load-cooler-id]'))) {
            const el = /** @type {HTMLInputElement} */ (input);
            const raw = el.value.trim();
            if (!raw) continue;
            const qty = Number.parseInt(raw, 10);
            if (!Number.isInteger(qty) || qty < 0) {
              showFieldError(errEl, 'Informe quantidades inteiras válidas.', el);
              return;
            }
            if (qty > 0) {
              const id = el.getAttribute('data-load-cooler-id') || '';
              entries.push({ flavorId: id, qty });
            }
          }

          if (entries.length === 0) {
            showFieldError(errEl, 'Informe pelo menos 1 sabor para colocar na bolsa.');
            return;
          }

          submitBtn.disabled = true;
          submitBtn.textContent = 'Carregando...';
          try {
            await stockService.loadCooler(entries);
            vibrate(12, store.state.settings.hapticsEnabled);
            store.state.sellSource = 'COOLER';
            close();
            await refreshAll();
            shell.showToast({ message: 'Bolsa térmica carregada!' });
          } catch (err) {
            submitBtn.disabled = false;
            submitBtn.textContent = 'Confirmar Carga na Bolsa';
            showFieldError(errEl, err instanceof Error ? err.message : 'Erro ao carregar bolsa térmica.');
          }
        });
      },
    });
  }

  /**
   * Abre cadastro rápido de primeiro sabor direto da tela Vender para zero atrito no primeiro uso.
   */
  function openQuickNewFlavorSheet() {
    openBottomSheet({
      title: 'Cadastrar primeiro sabor',
      bodyHtml: `
        <form id="quick-flavor-form" class="stack-md">
          <div class="field">
            <label class="field__label" for="qf-name">Nome do sabor</label>
            <input id="qf-name" class="input" type="text" placeholder="Ex.: Morango com Leite Ninho" required maxlength="60" autocapitalize="words" enterkeyhint="next" />
          </div>
          <div class="field">
            <label class="field__label" for="qf-price">Preço unitário (R$)</label>
            <input id="qf-price" class="input input--lg" type="text" placeholder="3,00" required enterkeyhint="next" />
          </div>
          <div class="field">
            <label class="field__label" for="qf-qty">Quantidade no freezer</label>
            <input id="qf-qty" class="input input--lg" type="number" inputmode="numeric" min="0" step="1" value="10" required enterkeyhint="done" />
          </div>
          <p id="qf-error" class="field__error" hidden></p>
        </form>
      `,
      footerHtml: `
        <button type="submit" form="quick-flavor-form" id="btn-qf-submit" class="btn btn--primary btn--full">Salvar Sabor</button>
      `,
      onMount: ({ body, footer, close }) => {
        const form = /** @type {HTMLFormElement} */ (body.querySelector('#quick-flavor-form'));
        const nameInput = /** @type {HTMLInputElement} */ (body.querySelector('#qf-name'));
        const priceInput = /** @type {HTMLInputElement} */ (body.querySelector('#qf-price'));
        const qtyInput = /** @type {HTMLInputElement} */ (body.querySelector('#qf-qty'));
        const errEl = /** @type {HTMLElement} */ (body.querySelector('#qf-error'));
        const submitBtn = /** @type {HTMLButtonElement} */ (footer.querySelector('#btn-qf-submit'));

        const priceCtrl = bindCurrencyInput(priceInput, {
          initialCents: store.state.settings.defaultPriceCents,
        });

        setTimeout(() => nameInput.focus(), 80);

        form.addEventListener('submit', async (e) => {
          e.preventDefault();
          if (submitBtn.disabled) return;
          clearFieldError(errEl, [nameInput, priceInput, qtyInput]);

          const unitPriceCents = priceCtrl.getCents();
          const initialStockQty = Number.parseInt(qtyInput.value || '0', 10);

          submitBtn.disabled = true;
          submitBtn.textContent = 'Salvando...';

          try {
            if (!nameInput.value.trim()) {
              throw new Error('Informe o nome do sabor.');
            }
            if (!unitPriceCents || unitPriceCents <= 0) {
              throw new Error('Informe um preço válido maior que zero.');
            }
            await stockService.createFlavor({
              name: nameInput.value,
              unitPriceCents,
              initialStockQty: Number.isNaN(initialStockQty) ? 0 : initialStockQty,
              minStockAlert: store.state.settings.defaultMinStockAlert,
            });
            vibrate(12, store.state.settings.hapticsEnabled);
            close();
            await refreshAll();
            shell.showToast({ message: 'Sabor cadastrado! Toque nele para vender.' });
          } catch (err) {
            submitBtn.disabled = false;
            submitBtn.textContent = 'Salvar Sabor';
            showFieldError(errEl, err instanceof Error ? err.message : 'Erro ao salvar sabor.');
          }
        });
      },
    });
  }

  /**
   * Abre Bottom Sheet rápido para escolher quantidade grande (chips 5, 10, 15 ou digitar).
   * @param {any} flavor
   */
  function openQtyPickerSheet(flavor) {
    const sellSource =
      store.state.settings.coolerModeEnabled && store.state.sellSource === 'COOLER'
        ? 'COOLER'
        : 'FREEZER';
    const currentQty = store.state.cart[flavor.id] || 0;
    const availQty = getAvailableStockForSource(flavor, sellSource);

    /**
     * @param {number} targetQty
     */
    const applyFlavorQty = (targetQty) => {
      const nextCart = { ...store.state.cart };
      if (targetQty <= 0) {
        delete nextCart[flavor.id];
      } else {
        nextCart[flavor.id] = targetQty;
      }
      vibrate(targetQty > 0 ? 10 : 6, store.state.settings.hapticsEnabled);
      store.setCart(nextCart);
    };

    openBottomSheet({
      title: `Quantidade — ${flavor.name}`,
      bodyHtml: `
        <div class="card" style="display:flex;justify-content:space-between;align-items:center;gap:10px;">
          <span style="color:var(--text-secondary);font-weight:600;">
            ${sellSource === 'COOLER' ? 'Saldo na bolsa térmica' : 'Saldo no freezer'}
          </span>
          <strong class="tabular" style="font-size:1.15rem;">${availQty} un</strong>
        </div>

        <div class="field">
          <span class="field__label">Atalhos rápidos de quantidade</span>
          <div class="quick-chips-row">
            <button type="button" class="chip" data-qp-preset="5">5 un</button>
            <button type="button" class="chip" data-qp-preset="10">10 un</button>
            <button type="button" class="chip" data-qp-preset="15">15 un</button>
            <button type="button" class="chip" data-qp-preset="20">20 un</button>
            <button type="button" class="chip" data-qp-preset="0">Zerar (0)</button>
          </div>
        </div>

        <form id="qty-picker-form" class="stack-sm">
          <div class="field">
            <label class="field__label" for="qp-qty">Ou digite a quantidade desejada</label>
            <input id="qp-qty" class="input input--lg tabular" type="number" inputmode="numeric" min="0" step="1" value="${currentQty}" enterkeyhint="done" />
            <span id="qp-preview" class="field__hint tabular"></span>
          </div>
          <p id="qp-error" class="field__error" hidden></p>
        </form>
      `,
      footerHtml: `
        <button type="submit" form="qty-picker-form" class="btn btn--primary btn--full">Aplicar Quantidade</button>
      `,
      onMount: ({ body, close }) => {
        const form = /** @type {HTMLFormElement} */ (body.querySelector('#qty-picker-form'));
        const qtyInput = /** @type {HTMLInputElement} */ (body.querySelector('#qp-qty'));
        const previewEl = /** @type {HTMLElement} */ (body.querySelector('#qp-preview'));
        const errEl = /** @type {HTMLElement} */ (body.querySelector('#qp-error'));

        const updatePreview = () => {
          const val = Number.parseInt(qtyInput.value || '', 10);
          if (Number.isNaN(val) || val < 0) {
            previewEl.textContent = '';
            return;
          }
          const lineTotal = val * flavor.unitPriceCents;
          const overMsg = val > availQty ? ' · Acima do saldo' : '';
          previewEl.textContent = `${val} un = ${formatCents(lineTotal)}${overMsg}`;
        };

        updatePreview();

        for (const btn of Array.from(body.querySelectorAll('[data-qp-preset]'))) {
          btn.addEventListener('click', () => {
            const preset = Number.parseInt(btn.getAttribute('data-qp-preset') || '0', 10);
            applyFlavorQty(preset);
            close();
          });
        }

        qtyInput.addEventListener('input', () => {
          clearFieldError(errEl, [qtyInput]);
          updatePreview();
        });

        form.addEventListener('submit', (e) => {
          e.preventDefault();
          clearFieldError(errEl, [qtyInput]);
          const val = Number.parseInt(qtyInput.value || '', 10);
          if (!Number.isInteger(val) || val < 0) {
            showFieldError(errEl, 'Informe uma quantidade inteira maior ou igual a zero.', qtyInput);
            return;
          }
          applyFlavorQty(val);
          close();
        });
      },
    });
  }

  /**
   * Abre Bottom Sheet para confirmação quando estoque registrado for menor que a venda.
   * @param {any} salePayload
   * @param {Array<any>} shortages
   * @param {(res: any) => Promise<void>} onSuccess
   */
  function openShortageConfirmSheet(salePayload, shortages, onSuccess) {
    const listHtml = shortages
      .map(
        (s) =>
          `<li><strong>${escapeHtml(s.flavorName)}</strong>: registrado ${s.availableQty} un, vendendo ${s.requestedQty} un (saldo ficará ${s.resultingQty}).</li>`
      )
      .join('');

    openBottomSheet({
      title: 'Estoque registrado menor que a venda',
      bodyHtml: `
        <div class="alert-box alert-box--warning">
          <div>
            <strong>Estoque registrado menor que a venda — continuar e ajustar saldo?</strong>
            <p style="margin-top:6px;">Você pode concluir o atendimento agora sem perder o cliente e conferir a leva no Estoque depois.</p>
          </div>
        </div>
        <ul class="stack-sm" style="font-size:0.94rem;color:var(--text-secondary);padding-left:4px;">${listHtml}</ul>
      `,
      footerHtml: `
        <button type="button" class="btn btn--primary btn--full" data-shortage-confirm>Confirmar venda mesmo assim</button>
        <button type="button" class="btn btn--secondary btn--full" data-shortage-cancel>Voltar e ajustar pedido</button>
      `,
      onMount: ({ footer, close }) => {
        const confirmBtn = /** @type {HTMLButtonElement} */ (footer.querySelector('[data-shortage-confirm]'));
        const cancelBtn = /** @type {HTMLButtonElement} */ (footer.querySelector('[data-shortage-cancel]'));

        confirmBtn.addEventListener('click', async () => {
          if (confirmBtn.disabled) return;
          confirmBtn.disabled = true;
          confirmBtn.textContent = 'Salvando...';
          try {
            const res = await salesService.createSale({ ...salePayload, allowNegativeStock: true });
            if (res.ok) {
              close();
              await onSuccess(res);
            } else {
              confirmBtn.disabled = false;
              confirmBtn.textContent = 'Confirmar venda mesmo assim';
              shell.showToast({ message: res.error || 'Erro ao confirmar venda.', tone: 'danger' });
            }
          } catch (err) {
            confirmBtn.disabled = false;
            confirmBtn.textContent = 'Confirmar venda mesmo assim';
            shell.showToast({
              message: err instanceof Error ? err.message : 'Erro ao confirmar venda.',
              tone: 'danger',
            });
          }
        });

        cancelBtn.addEventListener('click', () => close());
      },
    });
  }

  /**
   * Abre Bottom Sheet da etapa de pagamento (Dinheiro, Pix, Fiado ou Pagamento Dividido).
   */
  async function openPaymentSheet() {
    if (openingPaymentSheet) return;
    const summary = store.getCartSummary();
    if (summary.totalQty === 0) return;

    openingPaymentSheet = true;
    /** @type {Array<any>} */
    let customersWithBalance = [];
    try {
      customersWithBalance = await debtService.searchCustomersWithBalance('');
    } catch (err) {
      openingPaymentSheet = false;
      shell.showToast({
        message: err instanceof Error ? err.message : 'Não foi possível carregar os clientes.',
        tone: 'danger',
      });
      return;
    } finally {
      openingPaymentSheet = false;
    }

    const settings = store.state.settings;
    const activeCombos = Array.isArray(store.state.activeCombos) ? store.state.activeCombos : [];
    const comboEval = evaluateCartCombos(summary.items, activeCombos);
    const comboDiscountCents = Math.min(summary.totalCents, comboEval.discountCents || 0);
    const comboLabel = comboEval.label || '';
    const subtotalAfterCombo = Math.max(0, summary.totalCents - comboDiscountCents);
    const pixKey = String(settings.pixKey || '').trim();
    const sellSource =
      settings.coolerModeEnabled && store.state.sellSource === 'COOLER' ? 'COOLER' : 'FREEZER';

    /** @type {'CASH' | 'PIX' | 'CREDIT'} */
    let selectedMethod = settings.defaultPaymentMethod === 'PIX' ? 'PIX' : 'CASH';
    let isSplitMode = false;
    let manualDiscountCents = 0;
    let rawDiscountMalformed = false;
    let rawCloseAtExceeded = false;
    /** @type {number | null} */
    let tenderedCents = null;
    let showDiscount = false;
    let showCreditExtra = false;
    let showNoteField = false;

    /** @type {Array<{ method: 'CASH' | 'PIX' | 'CREDIT', amountCents: number }>} */
    let splitRows = [
      { method: 'CASH', amountCents: Math.floor(subtotalAfterCombo / 2) },
      { method: 'PIX', amountCents: subtotalAfterCombo - Math.floor(subtotalAfterCombo / 2) },
    ];

    const itemsSummaryHtml = summary.items
      .map(
        (it) => `
          <div style="display:flex;justify-content:space-between;gap:8px;font-size:0.93rem;">
            <span><strong>${it.qty}x</strong> ${escapeHtml(it.flavor.name)}</span>
            <span class="tabular">${formatCents(it.lineTotalCents)}</span>
          </div>
        `
      )
      .join('');

    const pixCopyBoxHtml = pixKey
      ? `
        <div class="pix-copy-box">
          <div class="pix-copy-box__info">
            <span class="pix-copy-box__label">Chave Pix para receber</span>
            <span class="pix-copy-box__key">${escapeHtml(pixKey)}</span>
          </div>
          <button type="button" class="btn btn--secondary btn--sm pix-copy-box__btn" data-copy-pix>
            ${ICONS.copy} Copiar Pix
          </button>
        </div>
      `
      : '';

    const fridayKey = getNextWeekdayDate(5);
    const plus7Key = addDaysToLocalKey(7);
    const day5Key = getNextDayOfMonthKey(5);

    openBottomSheet({
      title: 'Finalizar Venda',
      bodyHtml: `
        <div class="card stack-sm" style="padding:12px;">
          ${itemsSummaryHtml}
          <div class="divider-line"></div>
          <div id="pay-discount-toggle-row" style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
            <span style="font-size:0.9rem;color:var(--text-secondary);">Subtotal (${summary.totalQty} un)</span>
            <button type="button" id="btn-toggle-discount" class="btn--ghost" style="font-size:0.86rem;">+ Dar desconto</button>
          </div>
          ${
            comboDiscountCents > 0
              ? `
            <div class="combo-banner" id="pay-combo-banner">
              <span class="combo-banner__left">${ICONS.combo}<span>Combo aplicado: ${escapeHtml(comboLabel || 'Promocional')}</span></span>
              <span class="tabular">-${formatCents(comboDiscountCents)}</span>
            </div>
          `
              : ''
          }
          <div id="pay-discount-box" class="stack-sm" hidden>
            <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
              <div class="field">
                <label class="field__label" for="pay-discount-input">Desconto (R$)</label>
                <input id="pay-discount-input" class="input" type="text" placeholder="0,00" enterkeyhint="done" />
              </div>
              <div class="field">
                <label class="field__label" for="pay-close-at-input">Fechar em (R$)</label>
                <input id="pay-close-at-input" class="input" type="text" placeholder="${escapeHtml(formatCentsPlain(subtotalAfterCombo))}" enterkeyhint="done" />
              </div>
            </div>
            <div class="quick-chips-row">
              <button type="button" class="chip" id="btn-round-total">${ICONS.percent} Arredondar</button>
            </div>
          </div>
          <div style="display:flex;justify-content:space-between;align-items:baseline;">
            <strong style="font-size:1.05rem;">Total a pagar</strong>
            <strong id="pay-final-total" class="tabular" style="font-size:1.45rem;color:var(--primary-fg);">${formatCents(subtotalAfterCombo)}</strong>
          </div>
        </div>

        <div id="pay-single-method-block" class="field">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
            <span class="field__label">Como o cliente vai pagar?</span>
            <button type="button" id="btn-toggle-split" class="btn--ghost" style="font-size:0.84rem;">+ Dividir pagamento</button>
          </div>
          <div class="payment-methods" role="radiogroup" aria-label="Forma de pagamento">
            <button type="button" class="payment-btn" data-pay-method="CASH" aria-pressed="false">
              ${ICONS.cash}
              <span>Dinheiro</span>
            </button>
            <button type="button" class="payment-btn" data-pay-method="PIX" aria-pressed="false">
              ${ICONS.pix}
              <span>Pix</span>
            </button>
            <button type="button" class="payment-btn" data-pay-method="CREDIT" aria-pressed="false">
              ${ICONS.debt}
              <span>Fiado</span>
            </button>
          </div>
        </div>

        <div id="pay-split-section" class="stack-sm" hidden>
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
            <span class="field__label">Pagamento dividido</span>
            <button type="button" id="btn-cancel-split" class="btn--ghost" style="font-size:0.84rem;">Usar 1 forma</button>
          </div>
          <div id="split-payment-list" class="split-payment-list"></div>
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
            <button type="button" id="btn-add-split-row" class="btn btn--secondary btn--sm">+ Adicionar parcela</button>
            <span id="split-balance-hint" class="field__hint tabular" style="font-weight:700;"></span>
          </div>
        </div>

        <div id="pay-cash-section" class="stack-sm">
          <div class="field">
            <label class="field__label" for="pay-tendered-input" id="pay-tendered-label">Valor entregue pelo cliente (opcional)</label>
            <input id="pay-tendered-input" class="input input--lg" type="text" placeholder="Ex.: 20,00" enterkeyhint="done" />
          </div>
          <div class="chip-row" id="pay-quick-bills"></div>
          <div id="pay-change-box" class="change-box" hidden></div>
        </div>

        <div id="pay-pix-section" class="stack-sm" hidden>
          ${pixCopyBoxHtml}
          <div class="alert-box alert-box--info">
            <span>Pagamento em <strong>Pix</strong> entra direto no caixa de hoje ao confirmar.</span>
          </div>
        </div>

        <div id="pay-credit-section" class="stack-sm" hidden>
          <div class="field">
            <label class="field__label" for="pay-customer-name">Nome do cliente (obrigatório)</label>
            <input id="pay-customer-name" class="input" type="text" placeholder="Digite o nome para buscar ou criar..." autocomplete="off" autocapitalize="words" enterkeyhint="next" maxlength="80" />
            <span id="pay-customer-balance-hint" class="field__hint tabular" style="font-weight:700;color:var(--warning-text);" hidden></span>
          </div>
          <div id="pay-customer-suggestions" class="autocomplete-list" hidden></div>
          <button type="button" id="btn-credit-extra" class="btn btn--secondary btn--sm" style="align-self:flex-start;">
            ${ICONS.calendar} + Data combinada / WhatsApp
          </button>
          <div id="pay-credit-extra-fields" class="stack-sm" hidden>
            <div class="field">
              <label class="field__label" for="pay-customer-phone">WhatsApp do cliente (opcional)</label>
              <input id="pay-customer-phone" class="input" type="tel" inputmode="tel" placeholder="(11) 99999-9999" enterkeyhint="next" />
            </div>
            <div class="field">
              <label class="field__label" for="pay-due-date">Data combinada para pagar (opcional)</label>
              <input id="pay-due-date" class="input" type="date" />
              <div class="quick-chips-row" style="margin-top:4px;">
                <button type="button" class="chip" data-due-preset="${escapeHtml(fridayKey)}">Sexta</button>
                <button type="button" class="chip" data-due-preset="${escapeHtml(plus7Key)}">+7d</button>
                <button type="button" class="chip" data-due-preset="${escapeHtml(day5Key)}">Dia 5</button>
              </div>
            </div>
          </div>
        </div>

        <div class="stack-sm">
          <button type="button" id="btn-toggle-note" class="btn btn--secondary btn--sm" style="align-self:flex-start;">
            + Observação (opcional)
          </button>
          <div id="pay-note-box" class="field" hidden>
            <label class="field__label" for="pay-sale-note">Observação da venda (opcional)</label>
            <input id="pay-sale-note" class="input" type="text" placeholder="Ex.: Sem cobertura, entregar na portaria..." maxlength="120" autocapitalize="sentences" enterkeyhint="done" />
          </div>
        </div>

        <p id="pay-error" class="field__error" hidden></p>
      `,
      footerHtml: `
        <button type="button" id="btn-confirm-sale" class="btn btn--success btn--full">Confirmar Venda</button>
      `,
      onMount: ({ body, footer, close }) => {
        const finalTotalEl = /** @type {HTMLElement} */ (body.querySelector('#pay-final-total'));
        const toggleDiscountBtn = /** @type {HTMLButtonElement} */ (body.querySelector('#btn-toggle-discount'));
        const discountBox = /** @type {HTMLElement} */ (body.querySelector('#pay-discount-box'));
        const discountInput = /** @type {HTMLInputElement} */ (body.querySelector('#pay-discount-input'));
        const closeAtInput = /** @type {HTMLInputElement} */ (body.querySelector('#pay-close-at-input'));
        const roundBtn = /** @type {HTMLButtonElement} */ (body.querySelector('#btn-round-total'));

        const singleMethodBlock = /** @type {HTMLElement} */ (body.querySelector('#pay-single-method-block'));
        const toggleSplitBtn = /** @type {HTMLButtonElement} */ (body.querySelector('#btn-toggle-split'));
        const cancelSplitBtn = /** @type {HTMLButtonElement} */ (body.querySelector('#btn-cancel-split'));
        const splitSection = /** @type {HTMLElement} */ (body.querySelector('#pay-split-section'));
        const splitListEl = /** @type {HTMLElement} */ (body.querySelector('#split-payment-list'));
        const addSplitBtn = /** @type {HTMLButtonElement} */ (body.querySelector('#btn-add-split-row'));
        const splitBalanceHint = /** @type {HTMLElement} */ (body.querySelector('#split-balance-hint'));

        const methodBtns = Array.from(body.querySelectorAll('[data-pay-method]'));
        const cashSection = /** @type {HTMLElement} */ (body.querySelector('#pay-cash-section'));
        const tenderedLabel = /** @type {HTMLElement} */ (body.querySelector('#pay-tendered-label'));
        const quickBillsEl = /** @type {HTMLElement} */ (body.querySelector('#pay-quick-bills'));
        const pixSection = /** @type {HTMLElement} */ (body.querySelector('#pay-pix-section'));
        const creditSection = /** @type {HTMLElement} */ (body.querySelector('#pay-credit-section'));

        const tenderedInput = /** @type {HTMLInputElement} */ (body.querySelector('#pay-tendered-input'));
        const changeBox = /** @type {HTMLElement} */ (body.querySelector('#pay-change-box'));

        const customerNameInput = /** @type {HTMLInputElement} */ (body.querySelector('#pay-customer-name'));
        const customerBalanceHint = /** @type {HTMLElement} */ (body.querySelector('#pay-customer-balance-hint'));
        const suggestionsEl = /** @type {HTMLElement} */ (body.querySelector('#pay-customer-suggestions'));
        const creditExtraBtn = /** @type {HTMLButtonElement} */ (body.querySelector('#btn-credit-extra'));
        const creditExtraFields = /** @type {HTMLElement} */ (body.querySelector('#pay-credit-extra-fields'));
        const customerPhoneInput = /** @type {HTMLInputElement} */ (body.querySelector('#pay-customer-phone'));
        const dueDateInput = /** @type {HTMLInputElement} */ (body.querySelector('#pay-due-date'));

        const toggleNoteBtn = /** @type {HTMLButtonElement} */ (body.querySelector('#btn-toggle-note'));
        const noteBox = /** @type {HTMLElement} */ (body.querySelector('#pay-note-box'));
        const noteInput = /** @type {HTMLInputElement} */ (body.querySelector('#pay-sale-note'));

        const errorEl = /** @type {HTMLElement} */ (body.querySelector('#pay-error'));
        const confirmBtn = /** @type {HTMLButtonElement} */ (footer.querySelector('#btn-confirm-sale'));

        const getRawFinalTotalCents = () => subtotalAfterCombo - manualDiscountCents;
        const getFinalTotalCents = () => Math.max(0, getRawFinalTotalCents());

        const getCashTargetCents = () => {
          if (!isSplitMode) return getFinalTotalCents();
          return splitRows
            .filter((r) => r.method === 'CASH' && r.amountCents > 0)
            .reduce((sum, r) => sum + r.amountCents, 0);
        };

        const getCreditTargetCents = () => {
          if (!isSplitMode) return selectedMethod === 'CREDIT' ? getFinalTotalCents() : 0;
          return splitRows
            .filter((r) => r.method === 'CREDIT' && r.amountCents > 0)
            .reduce((sum, r) => sum + r.amountCents, 0);
        };

        const hasPixInSplit = () =>
          isSplitMode && splitRows.some((r) => r.method === 'PIX' && r.amountCents > 0);

        const updateCustomerBalanceHint = () => {
          const creditTarget = getCreditTargetCents();
          const normTyped = normalizeText(customerNameInput.value);
          if (!normTyped || creditTarget <= 0) {
            customerBalanceHint.hidden = true;
            customerBalanceHint.textContent = '';
            return;
          }
          const matched = customersWithBalance.find((c) => c.normalizedName === normTyped);
          if (!matched || matched.openBalanceCents <= 0) {
            customerBalanceHint.hidden = true;
            customerBalanceHint.textContent = '';
            return;
          }
          const nextBalance = matched.openBalanceCents + creditTarget;
          customerBalanceHint.hidden = false;
          customerBalanceHint.textContent = `Já deve ${formatCents(matched.openBalanceCents)} → ficará ${formatCents(nextBalance)}`;
        };

        const updateSmartBills = () => {
          const target = getCashTargetCents();
          const eligibleBills = SMART_BILLS_CENTS.filter((bill) => bill >= target && target > 0);
          quickBillsEl.innerHTML = `
            <button type="button" class="chip" data-quick-exact>Valor exato</button>
            ${eligibleBills
              .map(
                (bill) =>
                  `<button type="button" class="chip" data-quick-bill="${bill}">R$ ${Math.trunc(bill / 100)}</button>`
              )
              .join('')}
          `;
        };

        const updateChangeDisplay = () => {
          const cashTarget = getCashTargetCents();
          const showCash = isSplitMode ? cashTarget > 0 : selectedMethod === 'CASH';
          if (!showCash || tenderedCents === null) {
            changeBox.hidden = true;
            changeBox.innerHTML = '';
            return;
          }
          const diff = calculateChangeCents(cashTarget, tenderedCents);
          changeBox.hidden = false;
          if (diff >= 0) {
            changeBox.className = 'change-box';
            changeBox.innerHTML = `<span>Troco a devolver</span><span class="tabular">${formatCents(diff)}</span>`;
          } else {
            changeBox.className = 'change-box change-box--short';
            changeBox.innerHTML = `
              <span>Ainda falta <strong class="tabular">${formatCents(Math.abs(diff))}</strong></span>
              ${
                !isSplitMode && tenderedCents > 0
                  ? `<button type="button" class="btn btn--secondary btn--sm" data-split-remaining>Dividir restante</button>`
                  : ''
              }
            `;
          }
        };

        const syncVisibilityByMode = () => {
          const cashTarget = getCashTargetCents();
          const creditTarget = getCreditTargetCents();
          const showCash = isSplitMode ? cashTarget > 0 : selectedMethod === 'CASH';
          const showPix = isSplitMode ? hasPixInSplit() : selectedMethod === 'PIX';
          const showCredit = isSplitMode ? creditTarget > 0 : selectedMethod === 'CREDIT';

          singleMethodBlock.hidden = isSplitMode;
          splitSection.hidden = !isSplitMode;

          cashSection.hidden = !showCash;
          tenderedLabel.textContent = isSplitMode
            ? `Valor entregue para a parte em dinheiro (${formatCents(cashTarget)})`
            : 'Valor entregue pelo cliente (opcional)';

          pixSection.hidden = !showPix;
          creditSection.hidden = !showCredit;

          updateSmartBills();
          updateChangeDisplay();
          updateCustomerBalanceHint();
        };

        const updateSplitBalanceHint = () => {
          const finalTotal = getFinalTotalCents();
          const sum = splitRows.reduce((acc, r) => acc + Math.max(0, r.amountCents), 0);
          const diff = finalTotal - sum;
          if (diff === 0) {
            splitBalanceHint.style.color = 'var(--success-text)';
            splitBalanceHint.textContent = `Parcelas fecham em ${formatCents(finalTotal)}`;
          } else if (diff > 0) {
            splitBalanceHint.style.color = 'var(--warning-text)';
            splitBalanceHint.textContent = `Falta dividir: ${formatCents(diff)}`;
          } else {
            splitBalanceHint.style.color = 'var(--danger-text)';
            splitBalanceHint.textContent = `Passou ${formatCents(Math.abs(diff))} do total`;
          }
        };

        const renderSplitRows = () => {
          splitListEl.innerHTML = splitRows
            .map(
              (row, idx) => `
              <div class="split-payment-row" data-split-idx="${idx}">
                <select class="select" data-split-method="${idx}" aria-label="Forma da parcela ${idx + 1}">
                  <option value="CASH" ${row.method === 'CASH' ? 'selected' : ''}>Dinheiro</option>
                  <option value="PIX" ${row.method === 'PIX' ? 'selected' : ''}>Pix</option>
                  <option value="CREDIT" ${row.method === 'CREDIT' ? 'selected' : ''}>Fiado</option>
                </select>
                <input class="input tabular" type="text" data-split-amount="${idx}" placeholder="0,00" aria-label="Valor da parcela ${idx + 1}" enterkeyhint="done" />
                <button type="button" class="split-payment-row__remove" data-split-remove="${idx}" aria-label="Remover parcela ${idx + 1}" ${splitRows.length <= 2 ? 'disabled' : ''}>
                  ${ICONS.trash}
                </button>
              </div>
            `
            )
            .join('');

          addSplitBtn.hidden = splitRows.length >= 3;

          for (let i = 0; i < splitRows.length; i += 1) {
            const methodEl = /** @type {HTMLSelectElement | null} */ (
              splitListEl.querySelector(`[data-split-method="${i}"]`)
            );
            const amtEl = /** @type {HTMLInputElement | null} */ (
              splitListEl.querySelector(`[data-split-amount="${i}"]`)
            );
            const removeEl = /** @type {HTMLButtonElement | null} */ (
              splitListEl.querySelector(`[data-split-remove="${i}"]`)
            );

            methodEl?.addEventListener('change', () => {
              const nextM = /** @type {'CASH' | 'PIX' | 'CREDIT'} */ (methodEl.value);
              splitRows[i].method = nextM;
              clearFieldError(errorEl);
              syncVisibilityByMode();
            });

            if (amtEl) {
              bindCurrencyInput(amtEl, {
                initialCents: splitRows[i].amountCents,
                onChangeCents: (cents) => {
                  splitRows[i].amountCents = cents === null ? 0 : Math.max(0, cents);
                  clearFieldError(errorEl, [amtEl]);
                  updateSplitBalanceHint();
                  syncVisibilityByMode();
                },
              });
            }

            removeEl?.addEventListener('click', () => {
              if (splitRows.length <= 2) return;
              splitRows.splice(i, 1);
              renderSplitRows();
              updateSplitBalanceHint();
              syncVisibilityByMode();
            });
          }

          updateSplitBalanceHint();
        };

        const updateRoundChipState = () => {
          const centRemainder = subtotalAfterCombo % 100;
          if (centRemainder > 0) {
            roundBtn.disabled = false;
            roundBtn.textContent = `Arredondar (-${formatCents(centRemainder)})`;
          } else {
            roundBtn.disabled = true;
            roundBtn.textContent = 'Sem centavos para arredondar';
          }
        };

        const updateTotalsDisplay = () => {
          const finalTotal = getFinalTotalCents();
          finalTotalEl.textContent = formatCents(finalTotal);
          if (isSplitMode && splitRows.length >= 2) {
            const firstAmount = Math.min(finalTotal, Math.max(0, splitRows[0].amountCents));
            splitRows[0].amountCents = firstAmount;
            const secondEl = /** @type {HTMLInputElement | null} */ (
              splitListEl.querySelector('[data-split-amount="1"]')
            );
            const firstEl = /** @type {HTMLInputElement | null} */ (
              splitListEl.querySelector('[data-split-amount="0"]')
            );
            if (firstEl) firstEl.value = formatCentsPlain(firstAmount);
            if (splitRows.length === 2) {
              splitRows[1].amountCents = Math.max(0, finalTotal - firstAmount);
              if (secondEl) secondEl.value = formatCentsPlain(splitRows[1].amountCents);
            }
            updateSplitBalanceHint();
          }
          syncVisibilityByMode();
        };

        const discountCtrl = bindCurrencyInput(discountInput, {
          onChangeCents: (cents) => {
            const rawText = discountInput.value.trim();
            rawCloseAtExceeded = false;
            clearFieldError(errorEl, [discountInput, closeAtInput]);
            if (!rawText) {
              rawDiscountMalformed = false;
              manualDiscountCents = 0;
              closeAtInput.value = '';
            } else if (cents === null) {
              rawDiscountMalformed = true;
              manualDiscountCents = 0;
            } else {
              rawDiscountMalformed = false;
              manualDiscountCents = cents;
              const resulting = subtotalAfterCombo - manualDiscountCents;
              closeAtInput.value = resulting >= 0 ? formatCentsPlain(resulting) : '';
              if (manualDiscountCents > subtotalAfterCombo) {
                errorEl.setAttribute('role', 'alert');
                errorEl.textContent = 'O desconto total não pode ser maior que o subtotal da venda.';
                errorEl.hidden = false;
                discountInput.classList.add('input--error');
              }
            }
            updateTotalsDisplay();
          },
        });

        const closeAtCtrl = bindCurrencyInput(closeAtInput, {
          onChangeCents: (targetCents) => {
            const rawText = closeAtInput.value.trim();
            rawDiscountMalformed = false;
            clearFieldError(errorEl, [discountInput, closeAtInput]);
            if (!rawText) {
              rawCloseAtExceeded = false;
              manualDiscountCents = 0;
              discountInput.value = '';
            } else if (targetCents === null) {
              rawCloseAtExceeded = true;
              manualDiscountCents = 0;
            } else if (targetCents > subtotalAfterCombo) {
              rawCloseAtExceeded = true;
              manualDiscountCents = 0;
              discountInput.value = '';
              errorEl.setAttribute('role', 'alert');
              errorEl.textContent = `O valor fechado deve ser menor ou igual a ${formatCents(subtotalAfterCombo)}.`;
              errorEl.hidden = false;
              closeAtInput.classList.add('input--error');
            } else {
              rawCloseAtExceeded = false;
              manualDiscountCents = subtotalAfterCombo - targetCents;
              discountInput.value = formatCentsPlain(manualDiscountCents);
            }
            updateTotalsDisplay();
          },
        });

        const tenderedCtrl = bindCurrencyInput(tenderedInput, {
          onChangeCents: (cents) => {
            tenderedCents = cents;
            clearFieldError(errorEl, [tenderedInput]);
            updateChangeDisplay();
          },
        });

        updateRoundChipState();

        roundBtn.addEventListener('click', () => {
          const centRemainder = subtotalAfterCombo % 100;
          if (centRemainder <= 0) return;
          rawDiscountMalformed = false;
          rawCloseAtExceeded = false;
          clearFieldError(errorEl, [discountInput, closeAtInput]);
          manualDiscountCents = centRemainder;
          discountCtrl.setCents(manualDiscountCents);
          closeAtCtrl.setCents(subtotalAfterCombo - manualDiscountCents);
        });

        toggleDiscountBtn.addEventListener('click', () => {
          showDiscount = !showDiscount;
          discountBox.hidden = !showDiscount;
          toggleDiscountBtn.textContent = showDiscount ? 'Ocultar desconto' : '+ Dar desconto';
          if (showDiscount) {
            discountInput.focus();
          } else {
            manualDiscountCents = 0;
            rawDiscountMalformed = false;
            rawCloseAtExceeded = false;
            discountInput.value = '';
            closeAtInput.value = '';
            clearFieldError(errorEl, [discountInput, closeAtInput]);
            updateTotalsDisplay();
          }
        });

        quickBillsEl.addEventListener('click', (e) => {
          const target = /** @type {HTMLElement} */ (e.target);
          const exactBtn = target.closest('[data-quick-exact]');
          if (exactBtn) {
            tenderedCtrl.setCents(getCashTargetCents());
            return;
          }
          const billBtn = target.closest('[data-quick-bill]');
          if (billBtn) {
            const cents = Number.parseInt(billBtn.getAttribute('data-quick-bill') || '0', 10);
            tenderedCtrl.setCents(cents);
          }
        });

        changeBox.addEventListener('click', (e) => {
          const target = /** @type {HTMLElement} */ (e.target);
          if (!target.closest('[data-split-remaining]')) return;
          const total = getFinalTotalCents();
          const cashPart = Math.min(total, Math.max(0, tenderedCents || 0));
          const remPart = Math.max(0, total - cashPart);
          if (cashPart <= 0 || remPart <= 0) return;
          isSplitMode = true;
          splitRows = [
            { method: 'CASH', amountCents: cashPart },
            { method: 'PIX', amountCents: remPart },
          ];
          renderSplitRows();
          syncVisibilityByMode();
        });

        body.querySelector('[data-copy-pix]')?.addEventListener('click', async (e) => {
          if (!pixKey) return;
          const btn = /** @type {HTMLButtonElement} */ (e.currentTarget);
          const copied = await copyTextSafe(pixKey);
          if (copied) {
            btn.innerHTML = `${ICONS.check} Copiada!`;
            setTimeout(() => {
              btn.innerHTML = `${ICONS.copy} Copiar Pix`;
            }, 1800);
            shell.showToast({ message: 'Chave Pix copiada!' });
          } else {
            shell.showToast({ message: 'Não foi possível copiar a chave Pix.', tone: 'danger' });
          }
        });

        const renderCustomerSuggestions = (query) => {
          const norm = normalizeText(query);
          const matches = customersWithBalance
            .filter((c) => !norm || c.normalizedName.includes(norm))
            .slice(0, 6);

          if (matches.length === 0) {
            suggestionsEl.hidden = true;
            suggestionsEl.innerHTML = '';
            return;
          }

          suggestionsEl.hidden = false;
          suggestionsEl.innerHTML = matches
            .map(
              (c) => `
                <button type="button" class="autocomplete-item" data-pick-customer="${escapeHtml(c.name)}" data-pick-phone="${escapeHtml(c.phone || '')}">
                  <span style="font-weight:700;">${escapeHtml(c.name)}</span>
                  <span class="badge ${c.openBalanceCents > 0 ? 'badge--warning' : 'badge--neutral'} tabular">
                    ${c.openBalanceCents > 0 ? `Deve ${formatCents(c.openBalanceCents)}` : 'Sem pendência'}
                  </span>
                </button>
              `
            )
            .join('');
        };

        suggestionsEl.addEventListener('click', (e) => {
          const target = /** @type {HTMLElement} */ (e.target);
          const itemBtn = target.closest('[data-pick-customer]');
          if (!itemBtn) return;
          customerNameInput.value = itemBtn.getAttribute('data-pick-customer') || '';
          const phone = itemBtn.getAttribute('data-pick-phone') || '';
          if (phone && !customerPhoneInput.value) {
            customerPhoneInput.value = phone;
          }
          suggestionsEl.hidden = true;
          clearFieldError(errorEl, [customerNameInput]);
          updateCustomerBalanceHint();
        });

        customerNameInput.addEventListener('focus', () => {
          renderCustomerSuggestions(customerNameInput.value);
        });
        customerNameInput.addEventListener('input', () => {
          clearFieldError(errorEl, [customerNameInput]);
          renderCustomerSuggestions(customerNameInput.value);
          updateCustomerBalanceHint();
        });

        creditExtraBtn.addEventListener('click', () => {
          showCreditExtra = !showCreditExtra;
          creditExtraFields.hidden = !showCreditExtra;
        });

        for (const chip of Array.from(body.querySelectorAll('[data-due-preset]'))) {
          chip.addEventListener('click', () => {
            const presetDate = chip.getAttribute('data-due-preset') || '';
            if (presetDate) {
              dueDateInput.value = presetDate;
              for (const c of Array.from(body.querySelectorAll('[data-due-preset]'))) {
                c.classList.toggle('chip--active', c === chip);
              }
            }
          });
        }

        dueDateInput.addEventListener('input', () => {
          for (const c of Array.from(body.querySelectorAll('[data-due-preset]'))) {
            c.classList.toggle('chip--active', c.getAttribute('data-due-preset') === dueDateInput.value);
          }
        });

        toggleNoteBtn.addEventListener('click', () => {
          showNoteField = !showNoteField;
          noteBox.hidden = !showNoteField;
          toggleNoteBtn.textContent = showNoteField ? 'Ocultar observação' : '+ Observação (opcional)';
          if (showNoteField) {
            noteInput.focus();
          }
        });

        toggleSplitBtn.addEventListener('click', () => {
          const finalTotal = getFinalTotalCents();
          isSplitMode = true;
          clearFieldError(errorEl);
          const half = Math.floor(finalTotal / 2);
          splitRows = [
            { method: selectedMethod === 'PIX' ? 'PIX' : 'CASH', amountCents: half },
            { method: selectedMethod === 'PIX' ? 'CASH' : 'PIX', amountCents: finalTotal - half },
          ];
          renderSplitRows();
          syncVisibilityByMode();
        });

        cancelSplitBtn.addEventListener('click', () => {
          isSplitMode = false;
          clearFieldError(errorEl);
          syncVisibilityByMode();
        });

        addSplitBtn.addEventListener('click', () => {
          if (splitRows.length >= 3) return;
          const used = new Set(splitRows.map((r) => r.method));
          /** @type {'CASH' | 'PIX' | 'CREDIT'} */
          const nextMethod = !used.has('CREDIT') ? 'CREDIT' : !used.has('PIX') ? 'PIX' : 'CASH';
          const remaining = Math.max(
            0,
            getFinalTotalCents() - splitRows.reduce((s, r) => s + r.amountCents, 0)
          );
          splitRows.push({ method: nextMethod, amountCents: remaining });
          renderSplitRows();
          syncVisibilityByMode();
        });

        const applyMethod = (method) => {
          selectedMethod = method;
          clearFieldError(errorEl);
          for (const btn of methodBtns) {
            const m = btn.getAttribute('data-pay-method');
            const active = m === method;
            btn.setAttribute('aria-pressed', active ? 'true' : 'false');
            btn.className = 'payment-btn';
            if (active) {
              if (m === 'CASH') btn.classList.add('payment-btn--active-cash');
              if (m === 'PIX') btn.classList.add('payment-btn--active-pix');
              if (m === 'CREDIT') btn.classList.add('payment-btn--active-credit');
            }
          }
          syncVisibilityByMode();
          if (method === 'CREDIT' && !isSplitMode) {
            renderCustomerSuggestions(customerNameInput.value);
            setTimeout(() => customerNameInput.focus(), 40);
          }
        };

        for (const btn of methodBtns) {
          btn.addEventListener('click', () => {
            const m = /** @type {'CASH' | 'PIX' | 'CREDIT'} */ (btn.getAttribute('data-pay-method'));
            if (m) applyMethod(m);
          });
        }

        // Aplica pagamento padrão inicial (Dinheiro ou Pix)
        applyMethod(selectedMethod);

        const handleSaleSuccess = async (res) => {
          vibrate([15, 30, 15], store.state.settings.hapticsEnabled);
          store.clearCart();
          await refreshAll();
          shell.showToast({
            message: `Venda de ${formatCents(res.sale.totalCents)} registrada!`,
            actionLabel: 'Desfazer',
            onAction: async () => {
              try {
                const rev = await salesService.cancelSale(res.sale.id, {
                  cancelNote: 'Desfeito logo após registrar',
                });
                if (rev.ok) {
                  vibrate(20, store.state.settings.hapticsEnabled);
                  await refreshAll();
                  shell.showToast({ message: 'Venda desfeita e estoque devolvido.' });
                } else {
                  shell.showToast({
                    message: rev.error || 'Não foi possível desfazer a venda.',
                    tone: 'danger',
                  });
                }
              } catch (err) {
                shell.showToast({
                  message: err instanceof Error ? err.message : 'Erro ao desfazer a venda.',
                  tone: 'danger',
                });
              }
            },
          });
        };

        confirmBtn.addEventListener('click', async () => {
          if (confirmBtn.disabled) return;
          clearFieldError(errorEl, [discountInput, closeAtInput, tenderedInput, customerNameInput]);

          if (rawDiscountMalformed) {
            showFieldError(errorEl, 'Informe um valor de desconto válido.', discountInput);
            return;
          }
          if (rawCloseAtExceeded) {
            showFieldError(
              errorEl,
              `O valor fechado deve ser válido e menor ou igual a ${formatCents(subtotalAfterCombo)}.`,
              closeAtInput
            );
            return;
          }
          if (comboDiscountCents + manualDiscountCents > summary.totalCents) {
            showFieldError(
              errorEl,
              'O desconto total não pode ser maior que o subtotal da venda.',
              discountInput
            );
            return;
          }

          const finalTotal = getFinalTotalCents();
          const creditTarget = getCreditTargetCents();
          const cashTarget = getCashTargetCents();

          if (isSplitMode) {
            if (finalTotal <= 0) {
              showFieldError(errorEl, 'Pagamento dividido exige valor total maior que zero.');
              return;
            }
            const activeSplits = splitRows.filter((r) => r.amountCents > 0);
            if (activeSplits.length < 2) {
              showFieldError(errorEl, 'Informe pelo menos duas parcelas maiores que zero para dividir.');
              return;
            }
            const splitSum = activeSplits.reduce((sum, r) => sum + r.amountCents, 0);
            if (splitSum !== finalTotal) {
              showFieldError(
                errorEl,
                `A soma das parcelas (${formatCents(splitSum)}) deve fechar em ${formatCents(finalTotal)}.`
              );
              return;
            }
          } else {
            if (selectedMethod === 'CREDIT' && finalTotal <= 0) {
              showFieldError(errorEl, 'Não é possível lançar fiado com total R$ 0,00.');
              return;
            }
          }

          if (creditTarget > 0 && !customerNameInput.value.trim()) {
            showFieldError(
              errorEl,
              'Digite ou escolha o nome do cliente para lançar no fiado.',
              customerNameInput
            );
            return;
          }

          if (cashTarget > 0 && tenderedCents !== null && tenderedCents < cashTarget) {
            showFieldError(
              errorEl,
              `O valor entregue (${formatCents(tenderedCents)}) é menor que ${formatCents(cashTarget)}. Ajuste ou use "+ Dividir pagamento".`,
              tenderedInput
            );
            return;
          }

          confirmBtn.disabled = true;
          confirmBtn.textContent = 'Salvando...';

          const activeSplits = isSplitMode
            ? splitRows
                .filter((r) => r.amountCents > 0)
                .map((r) => ({ method: r.method, amountCents: r.amountCents }))
            : undefined;

          const payload = {
            items: summary.items.map((it) => ({ flavorId: it.flavor.id, qty: it.qty })),
            paymentMethod: isSplitMode ? 'SPLIT' : selectedMethod,
            splitPayments: activeSplits,
            comboDiscountCents,
            comboLabel,
            manualDiscountCents,
            saleSource: sellSource,
            amountTenderedCents: cashTarget > 0 ? tenderedCents : null,
            customerName: creditTarget > 0 ? customerNameInput.value.trim() : '',
            customerPhone: creditTarget > 0 ? customerPhoneInput.value.trim() : '',
            dueDate: creditTarget > 0 ? dueDateInput.value || null : null,
            note: noteInput.value.trim(),
            allowNegativeStock: false,
          };

          try {
            const res = await salesService.createSale(payload);

            if (res.ok) {
              close();
              await handleSaleSuccess(res);
              return;
            }

            if (res.code === 'INSUFFICIENT_STOCK') {
              close();
              openShortageConfirmSheet(payload, res.shortages, handleSaleSuccess);
              return;
            }

            confirmBtn.disabled = false;
            confirmBtn.textContent = 'Confirmar Venda';
            showFieldError(errorEl, res.error || 'Não foi possível concluir a venda.');
          } catch (err) {
            confirmBtn.disabled = false;
            confirmBtn.textContent = 'Confirmar Venda';
            showFieldError(
              errorEl,
              err instanceof Error ? err.message : 'Não foi possível concluir a venda.'
            );
          }
        });
      },
    });
  }

  /**
   * Atualiza os cards de sabor in-place quando a estrutura não mudou ou reconstrói com foco preservado.
   * @param {HTMLElement} listHost
   */
  function renderFlavorCards(listHost) {
    const activeFlavors = store.state.flavors.filter((f) => f.isActive !== false);
    const normQuery = normalizeText(store.state.sellSearch);
    const catFilter = store.state.sellCategory;
    const popMap = store.state.popularityMap;
    const sellSource =
      store.state.settings.coolerModeEnabled && store.state.sellSource === 'COOLER'
        ? 'COOLER'
        : 'FREEZER';

    const filtered = activeFlavors
      .filter((f) => {
        if (normQuery && !f.normalizedName.includes(normQuery)) return false;
        if (catFilter !== 'ALL' && (f.category || '') !== catFilter) return false;
        return true;
      })
      .sort((a, b) => {
        const aAvail = getAvailableStockForSource(a, sellSource) > 0 ? 1 : 0;
        const bAvail = getAvailableStockForSource(b, sellSource) > 0 ? 1 : 0;
        if (bAvail !== aAvail) return bAvail - aAvail;
        const aPop = popMap.get(a.id) || 0;
        const bPop = popMap.get(b.id) || 0;
        if (bPop !== aPop) return bPop - aPop;
        return a.name.localeCompare(b.name, 'pt-BR');
      });

    if (filtered.length === 0) {
      renderedListKey = '__EMPTY__';
      listHost.innerHTML = `
        <div class="empty-state">
          <div class="empty-state__art">${ILLUSTRATIONS.emptyFreezer}</div>
          <div class="empty-state__title">Nenhum sabor encontrado</div>
          <p class="empty-state__desc">Limpe a busca ou troque o filtro para ver todos os sabores disponíveis.</p>
          <button type="button" class="btn btn--secondary btn--sm" data-clear-sell-filters>Ver todos os sabores</button>
        </div>
      `;
      return;
    }

    const nextKey = `${sellSource}|${filtered
      .map((f) => `${f.id}:${f.name}:${f.unitPriceCents}:${f.stockQty}:${f.coolerQty ?? 0}:${f.minStockAlert}:${f.colorTag || ''}`)
      .join('|')}`;

    if (renderedListKey === nextKey && listHost.querySelector('[data-flavor-card]')) {
      /** @type {Map<string, Element>} */
      const cardsById = new Map();
      for (const el of Array.from(listHost.querySelectorAll('[data-flavor-card]'))) {
        const cid = el.getAttribute('data-flavor-card');
        if (cid) cardsById.set(cid, el);
      }

      for (const f of filtered) {
        const card = cardsById.get(f.id);
        if (!card) continue;
        const qty = store.state.cart[f.id] || 0;
        const availQty = getAvailableStockForSource(f, sellSource);
        const isOut = availQty <= 0;

        card.classList.toggle('flavor-sell-card--selected', qty > 0);
        card.classList.toggle('flavor-sell-card--empty', isOut && qty === 0);

        const stepper = card.querySelector('[data-stepper]');
        if (stepper) {
          stepper.classList.toggle('qty-stepper--zero', qty === 0);
        }

        const minusBtn = /** @type {HTMLButtonElement | null} */ (
          card.querySelector('[data-qty-minus]')
        );
        if (minusBtn) {
          minusBtn.disabled = qty === 0;
        }

        const valueBtn = card.querySelector('[data-qty-pick]');
        if (valueBtn) {
          valueBtn.textContent = String(qty);
          valueBtn.setAttribute('aria-label', `Ajustar quantidade de ${f.name}, atual ${qty}`);
        }

        const overstockBadge = /** @type {HTMLElement | null} */ (
          card.querySelector('[data-overstock-badge]')
        );
        if (overstockBadge) {
          overstockBadge.hidden = !(qty > availQty);
        }
      }
      return;
    }

    renderedListKey = nextKey;
    listHost.innerHTML = filtered
      .map((f) => {
        const safeId = escapeHtml(f.id);
        const safeColor = safeHexColor(f.colorTag);
        const qty = store.state.cart[f.id] || 0;
        const availQty = getAvailableStockForSource(f, sellSource);
        const isOut = availQty <= 0;
        const stockBadge = buildStockBadgeHtml(f, sellSource);

        return `
          <div class="flavor-sell-card ${qty > 0 ? 'flavor-sell-card--selected' : ''} ${isOut && qty === 0 ? 'flavor-sell-card--empty' : ''}" data-flavor-card="${safeId}">
            <button type="button" class="flavor-sell-card__tap" data-tap-add="${safeId}" aria-label="Adicionar 1 ${escapeHtml(f.name)}">
              <span class="flavor-dot" style="background:${safeColor};"></span>
              <span class="flavor-sell-card__meta">
                <span class="flavor-sell-card__name">${escapeHtml(f.name)}</span>
                <span class="flavor-sell-card__sub">
                  <span class="flavor-sell-card__price tabular">${formatCents(f.unitPriceCents)}</span>
                  ${stockBadge}
                  <span class="badge badge--overstock" data-overstock-badge ${qty > availQty ? '' : 'hidden'}>Acima do saldo</span>
                </span>
              </span>
            </button>
            <div class="qty-stepper ${qty === 0 ? 'qty-stepper--zero' : ''}" data-stepper>
              <button type="button" class="qty-stepper__btn qty-stepper__btn--minus" data-qty-minus="${safeId}" aria-label="Remover 1 ${escapeHtml(f.name)}" ${qty === 0 ? 'disabled' : ''}>−</button>
              <button type="button" class="qty-stepper__value-btn tabular" data-qty-pick="${safeId}" aria-label="Ajustar quantidade de ${escapeHtml(f.name)}, atual ${qty}" aria-live="polite">${qty}</button>
              <button type="button" class="qty-stepper__btn qty-stepper__btn--plus" data-qty-plus="${safeId}" aria-label="Somar 1 ${escapeHtml(f.name)}">+</button>
            </div>
          </div>
        `;
      })
      .join('');
  }

  /**
   * Renderiza a barra flutuante do carrinho acima da barra de navegação.
   * @param {HTMLElement} cartBarRoot
   */
  function renderCartBar(cartBarRoot) {
    const summary = store.getCartSummary();
    if (summary.totalQty === 0) {
      cartBarRoot.innerHTML = '';
      if (typeof shell.setHasCartBar === 'function') {
        shell.setHasCartBar(false);
      }
      return;
    }

    const activeCombos = Array.isArray(store.state.activeCombos) ? store.state.activeCombos : [];
    const comboEval = evaluateCartCombos(summary.items, activeCombos);
    const comboDiscountCents = Math.min(summary.totalCents, comboEval.discountCents || 0);
    const netTotalCents = Math.max(0, summary.totalCents - comboDiscountCents);

    const qtyText = summary.totalQty === 1 ? '1 sacolé' : `${summary.totalQty} sacolés`;
    const subLabel =
      comboDiscountCents > 0
        ? `${qtyText} · Combo (-${formatCents(comboDiscountCents)})`
        : qtyText;

    cartBarRoot.innerHTML = `
      <div class="cart-bar" role="region" aria-label="Resumo do pedido atual">
        <div class="cart-bar__info">
          <span class="cart-bar__qty tabular">${escapeHtml(subLabel)}</span>
          <span class="cart-bar__total tabular">${formatCents(netTotalCents)}</span>
        </div>
        <div class="cart-bar__actions">
          <button type="button" class="cart-bar__clear" data-clear-cart aria-label="Limpar carrinho">${ICONS.trash}</button>
          <button type="button" class="cart-bar__submit" data-open-payment>Finalizar Venda</button>
        </div>
      </div>
    `;

    if (typeof shell.setHasCartBar === 'function') {
      shell.setHasCartBar(true);
    }

    cartBarRoot.querySelector('[data-clear-cart]')?.addEventListener('click', () => {
      const snapshot = { ...store.state.cart };
      if (Object.keys(snapshot).length === 0) return;
      vibrate(8, store.state.settings.hapticsEnabled);
      store.clearCart();
      shell.showToast({
        message: 'Pedido limpo.',
        actionLabel: 'Desfazer',
        onAction: () => {
          store.setCart(snapshot);
        },
      });
    });

    cartBarRoot.querySelector('[data-open-payment]')?.addEventListener('click', () => {
      openPaymentSheet();
    });
  }

  /**
   * Atualiza a faixa da Bolsa Térmica quando o modo está habilitado nas Preferências.
   * @param {HTMLElement | null} coolerWrap
   * @param {Array<any>} activeFlavors
   */
  function renderCoolerStrip(coolerWrap, activeFlavors) {
    if (!coolerWrap) return;
    const enabled = Boolean(store.state.settings.coolerModeEnabled);
    coolerWrap.hidden = !enabled;
    if (!enabled) {
      coolerWrap.innerHTML = '';
      return;
    }

    const sellSource = store.state.sellSource === 'COOLER' ? 'COOLER' : 'FREEZER';
    const totalCooler = activeFlavors.reduce((s, f) => s + Math.max(0, Math.trunc(f.coolerQty ?? 0)), 0);
    const totalFreezer = activeFlavors.reduce((s, f) => s + Math.max(0, Math.trunc(f.stockQty ?? 0)), 0);

    coolerWrap.innerHTML = `
      <div class="cooler-strip">
        <div class="cooler-strip__info">
          ${ICONS.cooler}
          <div class="cooler-strip__text">
            <span class="cooler-strip__title">
              ${sellSource === 'COOLER' ? 'Vendendo da Bolsa Térmica' : 'Vendendo do Freezer'}
            </span>
            <span class="cooler-strip__sub tabular">
              Na bolsa: ${totalCooler} un · Total estoque: ${totalFreezer} un
            </span>
          </div>
        </div>
        <div class="cooler-strip__actions">
          <button type="button" class="chip ${sellSource === 'FREEZER' ? 'chip--active' : ''}" data-sell-source="FREEZER" aria-pressed="${sellSource === 'FREEZER' ? 'true' : 'false'}">Freezer</button>
          <button type="button" class="chip ${sellSource === 'COOLER' ? 'chip--active' : ''}" data-sell-source="COOLER" aria-pressed="${sellSource === 'COOLER' ? 'true' : 'false'}">Bolsa (${totalCooler})</button>
          <button type="button" class="btn btn--secondary btn--sm" id="btn-sell-load-cooler">Carregar bolsa</button>
        </div>
      </div>
    `;
  }

  /**
   * Atualiza os chips de categoria incrementalmente sem perder estado da view.
   * @param {HTMLElement | null} catWrap
   * @param {string[]} categories
   */
  function renderCategoryChips(catWrap, categories) {
    if (!catWrap) return;
    if (categories.length === 0) {
      if (store.state.sellCategory !== 'ALL') {
        store.state.sellCategory = 'ALL';
      }
      catWrap.hidden = true;
      catWrap.innerHTML = '';
      return;
    }

    if (store.state.sellCategory !== 'ALL' && !categories.includes(store.state.sellCategory)) {
      store.state.sellCategory = 'ALL';
    }

    catWrap.hidden = false;
    catWrap.innerHTML = `
      <div class="chip-row" id="sell-category-chips">
        <button type="button" class="chip ${store.state.sellCategory === 'ALL' ? 'chip--active' : ''}" data-cat="ALL" aria-pressed="${store.state.sellCategory === 'ALL' ? 'true' : 'false'}">Todos</button>
        ${categories
          .map((c) => {
            const active = store.state.sellCategory === c;
            return `<button type="button" class="chip ${active ? 'chip--active' : ''}" data-cat="${escapeHtml(c)}" aria-pressed="${active ? 'true' : 'false'}">${escapeHtml(c)}</button>`;
          })
          .join('')}
      </div>
    `;
  }

  /**
   * Renderiza a tela completa de Vendas.
   * @param {HTMLElement} container
   * @param {HTMLElement} cartBarRoot
   * @param {() => boolean} isCurrent
   */
  async function render(container, cartBarRoot, isCurrent) {
    const activeFlavors = store.state.flavors.filter((f) => f.isActive !== false);
    const archivedCount = store.state.flavors.length - activeFlavors.length;

    if (activeFlavors.length === 0) {
      currentLastSale = null;
      renderedListKey = '';
      cartBarRoot.innerHTML = '';
      if (typeof shell.setHasCartBar === 'function') {
        shell.setHasCartBar(false);
      }
      container.innerHTML = `
        <div class="empty-state" style="margin-top:16px;">
          <div class="empty-state__art">${ILLUSTRATIONS.emptyFreezer}</div>
          <div class="empty-state__title">Seu freezer ainda está vazio</div>
          <p class="empty-state__desc">
            Cadastre os sabores de sacolé e a quantidade no freezer para começar a registrar vendas em segundos.
          </p>
          <button type="button" id="btn-first-flavor" class="btn btn--primary">+ Cadastrar primeiro sabor</button>
          ${
            archivedCount > 0
              ? `<button type="button" id="btn-go-archived" class="btn btn--secondary btn--sm">Ver sabores arquivados (${archivedCount})</button>`
              : ''
          }
        </div>
      `;
      container.querySelector('#btn-first-flavor')?.addEventListener('click', openQuickNewFlavorSheet);
      container.querySelector('#btn-go-archived')?.addEventListener('click', () => {
        store.state.stockFilter = 'ARCHIVED';
        store.setActiveTab('stock');
      });
      return;
    }

    const cartSummary = store.getCartSummary();
    /** @type {any | null} */
    let lastSale = null;
    if (cartSummary.totalQty === 0) {
      lastSale = await salesService.getLastCompletedSale();
      if (!isCurrent()) return;
      currentLastSale = lastSale;
    } else {
      currentLastSale = null;
    }

    const todayKey = getLocalDayKey(new Date());
    const canRepeatLast =
      cartSummary.totalQty === 0 &&
      Boolean(lastSale) &&
      getLocalDayKey(lastSale.createdAt) === todayKey &&
      Array.isArray(lastSale.items) &&
      lastSale.items.some((it) => activeFlavors.some((f) => f.id === it.flavorId));

    const categories = Array.from(
      new Set(activeFlavors.map((f) => f.category).filter(Boolean))
    ).sort((a, b) => a.localeCompare(b, 'pt-BR'));

    const showSearch = activeFlavors.length >= 6 || Boolean(store.state.sellSearch);

    const existingList = /** @type {HTMLElement | null} */ (container.querySelector('#sell-flavor-list'));
    const existingSearchWrap = /** @type {HTMLElement | null} */ (container.querySelector('#sell-search-wrap'));

    if (existingList && existingSearchWrap) {
      existingSearchWrap.hidden = !showSearch;
      renderCoolerStrip(container.querySelector('#sell-cooler-wrap'), activeFlavors);
      renderCategoryChips(container.querySelector('#sell-categories-wrap'), categories);
      renderRepeatWrap(container.querySelector('#sell-repeat-wrap'), canRepeatLast, lastSale);
      renderFlavorCards(existingList);
      renderCartBar(cartBarRoot);
      return;
    }

    renderedListKey = '';
    container.innerHTML = `
      <div class="stack-md">
        <div id="sell-cooler-wrap" ${store.state.settings.coolerModeEnabled ? '' : 'hidden'}></div>

        <div class="sell-toolbar">
          <div id="sell-search-wrap" ${showSearch ? '' : 'hidden'}>
            <div class="search-box">
              <span class="search-box__icon">${ICONS.search}</span>
              <input id="sell-search-input" class="input" type="search" placeholder="Buscar sabor..." value="${escapeHtml(store.state.sellSearch)}" autocomplete="off" enterkeyhint="search" />
              <button type="button" id="sell-search-clear" class="search-box__clear" aria-label="Limpar busca" ${store.state.sellSearch ? '' : 'hidden'}>${ICONS.close}</button>
            </div>
          </div>

          <div id="sell-categories-wrap"></div>

          <div id="sell-repeat-wrap" hidden></div>
        </div>

        <p style="font-size:0.84rem;color:var(--text-muted);">
          Toque no sabor para somar +1, use −/+ ou toque no número para escolher a quantidade.
        </p>

        <div id="sell-flavor-list" class="flavor-sell-list"></div>
      </div>
    `;

    const listEl = /** @type {HTMLElement} */ (container.querySelector('#sell-flavor-list'));
    const searchInput = /** @type {HTMLInputElement} */ (container.querySelector('#sell-search-input'));
    const clearBtn = /** @type {HTMLButtonElement | null} */ (container.querySelector('#sell-search-clear'));
    const coolerWrap = /** @type {HTMLElement | null} */ (container.querySelector('#sell-cooler-wrap'));
    const categoriesWrap = /** @type {HTMLElement | null} */ (container.querySelector('#sell-categories-wrap'));
    const repeatWrap = /** @type {HTMLElement | null} */ (container.querySelector('#sell-repeat-wrap'));

    renderCoolerStrip(coolerWrap, activeFlavors);
    renderCategoryChips(categoriesWrap, categories);
    renderRepeatWrap(repeatWrap, canRepeatLast, lastSale);
    renderFlavorCards(listEl);
    renderCartBar(cartBarRoot);

    searchInput.addEventListener('input', () => {
      store.state.sellSearch = searchInput.value;
      if (clearBtn) clearBtn.hidden = !searchInput.value;
      renderFlavorCards(listEl);
    });

    clearBtn?.addEventListener('click', () => {
      store.state.sellSearch = '';
      searchInput.value = '';
      clearBtn.hidden = true;
      renderFlavorCards(listEl);
      searchInput.focus();
    });

    coolerWrap?.addEventListener('click', (e) => {
      const target = /** @type {HTMLElement} */ (e.target);
      const srcBtn = target.closest('[data-sell-source]');
      if (srcBtn) {
        const nextSource = srcBtn.getAttribute('data-sell-source') === 'COOLER' ? 'COOLER' : 'FREEZER';
        if (store.state.sellSource !== nextSource) {
          vibrate(8, store.state.settings.hapticsEnabled);
          store.state.sellSource = nextSource;
          store.notify();
        }
        return;
      }
      if (target.closest('#btn-sell-load-cooler')) {
        openQuickCoolerLoadSheet();
      }
    });

    categoriesWrap?.addEventListener('click', (e) => {
      const target = /** @type {HTMLElement} */ (e.target);
      const chip = target.closest('[data-cat]');
      if (!chip) return;
      store.state.sellCategory = chip.getAttribute('data-cat') || 'ALL';
      for (const c of Array.from(categoriesWrap.querySelectorAll('[data-cat]'))) {
        const isAct = c === chip;
        c.classList.toggle('chip--active', isAct);
        c.setAttribute('aria-pressed', isAct ? 'true' : 'false');
      }
      renderFlavorCards(listEl);
    });

    // Evento delegado usando estado vivo `currentLastSale` (nunca closure velha!)
    repeatWrap?.addEventListener('click', (e) => {
      const target = /** @type {HTMLElement} */ (e.target);
      if (target.closest('#btn-last-sale-receipt')) {
        if (currentLastSale) {
          openReceiptPreviewSheet(currentLastSale);
        }
        return;
      }
      if (target.closest('#btn-repeat-last-sale')) {
        if (!currentLastSale) return;
        const liveActiveIds = new Set(
          store.state.flavors.filter((f) => f.isActive !== false).map((f) => f.id)
        );
        /** @type {Record<string, number>} */
        const nextCart = {};
        for (const it of currentLastSale.items || []) {
          if (liveActiveIds.has(it.flavorId) && it.qty > 0) {
            nextCart[it.flavorId] = (nextCart[it.flavorId] || 0) + it.qty;
          }
        }
        if (Object.keys(nextCart).length === 0) return;
        vibrate(10, store.state.settings.hapticsEnabled);
        store.setCart(nextCart);
      }
    });

    // Delegação de eventos na lista de sabores (preserva foco e evita re-bind em cada +1)
    listEl.addEventListener('click', (e) => {
      const target = /** @type {HTMLElement} */ (e.target);

      const clearFiltersBtn = target.closest('[data-clear-sell-filters]');
      if (clearFiltersBtn) {
        store.state.sellSearch = '';
        store.state.sellCategory = 'ALL';
        searchInput.value = '';
        if (clearBtn) clearBtn.hidden = true;
        const liveCategories = Array.from(
          new Set(
            store.state.flavors
              .filter((f) => f.isActive !== false)
              .map((f) => f.category)
              .filter(Boolean)
          )
        ).sort((a, b) => a.localeCompare(b, 'pt-BR'));
        renderCategoryChips(categoriesWrap, liveCategories);
        renderFlavorCards(listEl);
        return;
      }

      const pickBtn = target.closest('[data-qty-pick]');
      if (pickBtn) {
        const id = pickBtn.getAttribute('data-qty-pick');
        const flavor = id ? store.state.flavors.find((f) => f.id === id) : null;
        if (flavor) openQtyPickerSheet(flavor);
        return;
      }

      const minusBtn = target.closest('[data-qty-minus]');
      if (minusBtn) {
        const id = minusBtn.getAttribute('data-qty-minus');
        if (!id) return;
        vibrate(6, store.state.settings.hapticsEnabled);
        store.addToCart(id, -1);
        return;
      }

      const addBtn = target.closest('[data-tap-add], [data-qty-plus]');
      if (addBtn) {
        const id = addBtn.getAttribute('data-tap-add') || addBtn.getAttribute('data-qty-plus');
        if (!id) return;
        vibrate(8, store.state.settings.hapticsEnabled);
        store.addToCart(id, 1);
      }
    });
  }

  return { render };
}
