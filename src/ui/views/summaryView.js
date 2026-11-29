// @ts-check
import { STORES } from '../../db/schema.js';
import { EXPENSE_CATEGORIES, EXPENSE_CATEGORY_LABELS } from '../../services/expenseService.js';
import { confirmActionSheet, openBottomSheet } from '../bottomSheet.js';
import { bindCurrencyInput } from '../components/currencyInput.js';
import { daysSince, formatDateTimeBR, formatShortDayBR, formatTimeBR, getLocalDayKey } from '../../utils/dates.js';
import { vibrate } from '../../utils/haptics.js';
import { ICONS, ILLUSTRATIONS } from '../../utils/icons.js';
import { calculateChangeCents, formatCents } from '../../utils/money.js';
import { escapeHtml } from '../../utils/text.js';

const MAX_BACKUP_FILE_BYTES = 15 * 1024 * 1024; // 15 MB

/** @type {Record<string, string>} */
const PAYMENT_LABELS = {
  CASH: 'Dinheiro',
  PIX: 'Pix',
  CREDIT: 'Fiado',
  SPLIT: 'Misto (Dividido)',
};

/**
 * Dispara download de um Blob no navegador de forma segura.
 * @param {string} filename
 * @param {Blob} blob
 */
function triggerBlobDownload(filename, blob) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

/**
 * Entrega arquivo de backup JSON via Web Share (quando permitido) ou download direto.
 * Retorna `'cancelled'` quando o usuário cancela a janela de compartilhamento (`AbortError`).
 * @param {string} filename
 * @param {string} content
 * @param {string} mimeType
 * @param {boolean} tryWebShare
 * @returns {Promise<'shared' | 'downloaded' | 'cancelled'>}
 */
async function deliverBackupFile(filename, content, mimeType, tryWebShare) {
  const blob = new Blob([content], { type: mimeType });
  const file = new File([blob], filename, { type: mimeType });

  if (
    tryWebShare &&
    typeof navigator.share === 'function' &&
    typeof navigator.canShare === 'function' &&
    navigator.canShare({ files: [file] })
  ) {
    try {
      await navigator.share({
        title: 'Backup Sacolé Fácil',
        text: 'Cópia de segurança dos dados do Sacolé Fácil',
        files: [file],
      });
      return 'shared';
    } catch (err) {
      if (err && typeof err === 'object' && 'name' in err && err.name === 'AbortError') {
        return 'cancelled';
      }
      // Se o navegador recusar Web Share neste contexto, usa fallback de download abaixo
    }
  }

  triggerBlobDownload(filename, blob);
  return 'downloaded';
}

/**
 * Copia texto para área de transferência com fallback seguro.
 * @param {string} text
 * @returns {Promise<boolean>}
 */
async function copyText(text) {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fallback abaixo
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
 * Exibe erro inline com rolagem suave para acessibilidade em Bottom Sheets.
 * @param {HTMLElement | null} errEl
 * @param {string} message
 */
function showInlineError(errEl, message) {
  if (!errEl) return;
  errEl.textContent = message;
  errEl.hidden = false;
  errEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

/**
 * Tela 4 — Resumo Financeiro, Gastos e Sobra Real, Combos, Comprovante PNG, Backup e Preferências.
 * @param {any} deps
 */
export function createSummaryView(deps) {
  const {
    repo,
    store,
    salesService,
    debtService,
    reportService,
    backupService,
    expenseService,
    comboService,
    receiptService,
    applyTheme,
    shell,
    refreshAll,
  } = deps;

  let historyVisibleLimit = 20;
  let exportingBackup = false;
  let exportingCsv = false;
  let restoringBackup = false;

  /**
   * Abre folha com pré-visualização de Comprovante PNG de uma venda + Compartilhar / Baixar.
   * @param {any} sale
   */
  async function openSaleReceiptSheet(sale) {
    if (!receiptService) {
      shell.showToast({ message: 'Serviço de comprovante PNG indisponível.', tone: 'danger' });
      return;
    }

    let png;
    try {
      png = await receiptService.generateSaleReceiptPng(sale, store.state.settings || {});
    } catch (err) {
      shell.showToast({
        message: err instanceof Error ? err.message : 'Não foi possível gerar o comprovante PNG.',
        tone: 'danger',
      });
      return;
    }

    const pngFile = new File([png.blob], png.filename, { type: 'image/png' });
    const canShareImage =
      typeof navigator.share === 'function' &&
      typeof navigator.canShare === 'function' &&
      navigator.canShare({ files: [pngFile] });

    openBottomSheet({
      title: 'Comprovante da Venda (PNG)',
      bodyHtml: `
        <img class="receipt-preview-img" src="${escapeHtml(png.dataUrl)}" alt="Comprovante da venda em PNG" />
      `,
      footerHtml: `
        ${
          canShareImage
            ? `<button type="button" id="btn-share-sale-png" class="btn btn--primary btn--full">${ICONS.share} Compartilhar imagem</button>`
            : ''
        }
        <button type="button" id="btn-download-sale-png" class="btn ${canShareImage ? 'btn--secondary' : 'btn--primary'} btn--full">
          ${ICONS.download} Baixar PNG
        </button>
      `,
      onMount: ({ footer }) => {
        const shareBtn = /** @type {HTMLButtonElement | null} */ (footer.querySelector('#btn-share-sale-png'));
        shareBtn?.addEventListener('click', async () => {
          if (shareBtn.disabled) return;
          shareBtn.disabled = true;
          try {
            await navigator.share({
              title: 'Comprovante Sacolé Fácil',
              files: [pngFile],
            });
          } catch (err) {
            if (!(err && typeof err === 'object' && 'name' in err && err.name === 'AbortError')) {
              shell.showToast({
                message: 'Não foi possível compartilhar a imagem. Use "Baixar PNG".',
                tone: 'danger',
              });
            }
          } finally {
            shareBtn.disabled = false;
          }
        });

        footer.querySelector('#btn-download-sale-png')?.addEventListener('click', () => {
          try {
            triggerBlobDownload(png.filename, png.blob);
            shell.showToast({ message: 'Comprovante PNG baixado!' });
          } catch (err) {
            shell.showToast({
              message: err instanceof Error ? err.message : 'Erro ao baixar comprovante PNG.',
              tone: 'danger',
            });
          }
        });
      },
    });
  }

  /**
   * Abre detalhes da venda selecionada, comprovante PNG e estorno seguro com devolução ao estoque.
   * @param {string} saleId
   */
  async function openSaleDetailSheet(saleId) {
    let details;
    try {
      details = await salesService.getSaleDetails(saleId);
    } catch (err) {
      shell.showToast({
        message: err instanceof Error ? err.message : 'Erro ao carregar detalhes da venda.',
        tone: 'danger',
      });
      return;
    }
    if (!details) return;
    const { sale, debt } = details;

    const itemsHtml = (sale.items || [])
      .map(
        (it) => `
          <div style="display:flex;justify-content:space-between;gap:8px;font-size:0.93rem;">
            <span><strong>${it.qty}x</strong> ${escapeHtml(it.flavorNameSnapshot)} (${formatCents(it.unitPriceCentsSnapshot)})</span>
            <span class="tabular">${formatCents(it.lineTotalCents)}</span>
          </div>
        `
      )
      .join('');

    const splitHtml =
      sale.paymentMethod === 'SPLIT' && Array.isArray(sale.splitPayments) && sale.splitPayments.length > 0
        ? `
          <div style="display:flex;flex-direction:column;gap:4px;font-size:0.84rem;color:var(--text-secondary);">
            <strong>Parcelas do pagamento dividido:</strong>
            ${sale.splitPayments
              .map(
                (p) => `
                <div style="display:flex;justify-content:space-between;">
                  <span>• ${escapeHtml(PAYMENT_LABELS[p.method] || p.method)}</span>
                  <span class="tabular">${formatCents(p.amountCents)}</span>
                </div>
              `
              )
              .join('')}
          </div>
        `
        : '';

    openBottomSheet({
      title: `Venda · ${formatDateTimeBR(sale.createdAt)}`,
      bodyHtml: `
        <div class="card stack-sm">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;flex-wrap:wrap;">
            <span class="badge ${sale.status === 'CANCELLED' ? 'badge--danger' : 'badge--success'}">
              ${sale.status === 'CANCELLED' ? 'Estornada' : 'Concluída'}
            </span>
            <div style="display:flex;gap:6px;align-items:center;">
              ${sale.saleSource === 'COOLER' ? '<span class="badge badge--primary">Bolsa térmica</span>' : ''}
              <span class="badge badge--neutral">${escapeHtml(PAYMENT_LABELS[sale.paymentMethod] || sale.paymentMethod)}</span>
            </div>
          </div>
          ${
            sale.customerName
              ? `<div style="font-size:0.92rem;">Cliente: <strong>${escapeHtml(sale.customerName)}</strong></div>`
              : ''
          }
          <div class="divider-line"></div>
          ${itemsHtml}
          <div class="divider-line"></div>
          ${
            sale.discountCents > 0
              ? `<div style="display:flex;justify-content:space-between;font-size:0.88rem;color:var(--text-secondary);"><span>${
                  sale.comboLabel ? `Desconto (${escapeHtml(sale.comboLabel)})` : 'Desconto'
                }</span><span class="tabular">-${formatCents(sale.discountCents)}</span></div>`
              : ''
          }
          <div style="display:flex;justify-content:space-between;align-items:baseline;">
            <strong>Total</strong>
            <strong class="tabular" style="font-size:1.25rem;">${formatCents(sale.totalCents)}</strong>
          </div>
          ${splitHtml}
          ${
            sale.changeCents !== null && sale.changeCents !== undefined
              ? `<div style="font-size:0.84rem;color:var(--text-muted);">Entregue ${formatCents(sale.amountTenderedCents)} · Troco ${formatCents(sale.changeCents)}</div>`
              : ''
          }
          ${
            debt
              ? `<div style="font-size:0.85rem;color:var(--warning-text);font-weight:600;">
                  Fiado: pago ${formatCents(debt.paidAmountCents)} · restante ${formatCents(Math.max(0, debt.originalAmountCents - debt.paidAmountCents))}
                </div>`
              : ''
          }
          ${
            sale.note
              ? `<div style="font-size:0.84rem;color:var(--text-muted);">Obs.: ${escapeHtml(sale.note)}</div>`
              : ''
          }
          ${
            sale.status === 'CANCELLED' && sale.cancelNote
              ? `<div class="alert-box alert-box--danger"><span>Motivo do estorno: ${escapeHtml(sale.cancelNote)}</span></div>`
              : ''
          }
        </div>
      `,
      footerHtml: `
        ${
          receiptService
            ? `<button type="button" id="btn-detail-receipt-png" class="btn btn--secondary btn--full">${ICONS.receipt} Comprovante PNG</button>`
            : ''
        }
        ${
          sale.status === 'COMPLETED'
            ? `<button type="button" id="btn-reverse-sale" class="btn btn--danger-outline btn--full">${ICONS.undo} Estornar Venda e Devolver Estoque</button>`
            : ''
        }
      `,
      onMount: ({ footer }) => {
        const receiptBtn = /** @type {HTMLButtonElement | null} */ (footer.querySelector('#btn-detail-receipt-png'));
        receiptBtn?.addEventListener('click', async () => {
          if (receiptBtn.disabled) return;
          receiptBtn.disabled = true;
          try {
            await openSaleReceiptSheet(sale);
          } finally {
            receiptBtn.disabled = false;
          }
        });

        const reverseBtn = /** @type {HTMLButtonElement | null} */ (footer.querySelector('#btn-reverse-sale'));
        reverseBtn?.addEventListener('click', async () => {
          if (reverseBtn.disabled) return;
          reverseBtn.disabled = true;
          const confirmed = await confirmActionSheet({
            title: 'Estornar esta venda?',
            messageHtml: `
              <p>O status da venda de <strong>${formatCents(sale.totalCents)}</strong> será marcado como <strong>Estornada</strong>.</p>
              <p>Todos os sacolés vendidos voltarão automaticamente para o estoque do freezer.</p>
            `,
            confirmLabel: 'Sim, estornar venda',
            tone: 'danger',
          });
          if (!confirmed) {
            reverseBtn.disabled = false;
            return;
          }

          try {
            const res = await salesService.cancelSale(sale.id);
            if (res.ok) {
              vibrate(20, store.state.settings.hapticsEnabled);
              await refreshAll();
              shell.showToast({ message: 'Venda estornada e sacolés devolvidos ao estoque.' });
              return;
            }

            if (res.code === 'DEBT_HAS_PAYMENTS') {
              const forceRefund = await confirmActionSheet({
                title: 'Atenção: este fiado já teve pagamento',
                messageHtml: `
                  <div class="alert-box alert-box--warning">
                    <span>Este cliente já pagou <strong>${formatCents(res.paidAmountCents)}</strong> desta compra (restam ${formatCents(res.remainingCents)}).</span>
                  </div>
                  <p>Para não gerar saldo negativo, cancelar esta venda irá cancelar a dívida por completo (incluindo o valor já recebido nos relatórios) e devolver os sacolés ao estoque.</p>
                `,
                confirmLabel: 'Cancelar venda e reverter pagamentos',
                tone: 'danger',
              });
              if (!forceRefund) return;
              const forced = await salesService.cancelSale(sale.id, {
                creditResolution: 'CANCEL_AND_REFUND_PAYMENTS',
                cancelNote: 'Estorno confirmado de venda fiado com pagamento parcial',
              });
              if (forced.ok) {
                vibrate(20, store.state.settings.hapticsEnabled);
                await refreshAll();
                shell.showToast({ message: 'Venda fiado estornada e estoque devolvido.' });
              } else {
                shell.showToast({
                  message: forced.error || 'Não foi possível estornar a venda.',
                  tone: 'danger',
                });
              }
              return;
            }

            shell.showToast({
              message: res.error || 'Não foi possível estornar a venda.',
              tone: 'danger',
            });
          } catch (err) {
            shell.showToast({
              message: err instanceof Error ? err.message : 'Erro ao estornar venda.',
              tone: 'danger',
            });
          }
        });
      },
    });
  }

  /**
   * Abre modal opcional "Conferir caixa físico" para comparar o dinheiro contado com o esperado no período.
   * @param {any} summary
   */
  function openCashCheckSheet(summary) {
    const expectedCashCents = summary.totalCashMethodInCents || 0;

    openBottomSheet({
      title: 'Conferir caixa físico',
      bodyHtml: `
        <div class="card stack-sm" style="padding:12px;">
          <div style="display:flex;justify-content:space-between;align-items:baseline;">
            <span style="font-size:0.88rem;color:var(--text-secondary);">Dinheiro esperado (${escapeHtml(summary.periodLabel)})</span>
            <strong class="tabular" style="font-size:1.3rem;">${formatCents(expectedCashCents)}</strong>
          </div>
          <span style="font-size:0.8rem;color:var(--text-muted);">
            Inclui vendas à vista em dinheiro (${formatCents(summary.cashSalesCents)}) e fiados recebidos em dinheiro (${formatCents(summary.debtReceivedCashCents)}).
          </span>
        </div>

        <div class="field">
          <label class="field__label" for="cc-counted-input">Quanto dinheiro você contou na carteira/caixa? (R$)</label>
          <input id="cc-counted-input" class="input input--lg" type="text" placeholder="Ex.: 85,00" enterkeyhint="done" />
        </div>

        <div id="cc-result-box" class="alert-box alert-box--info">
          <span>Digite o valor contado acima para comparar automaticamente.</span>
        </div>
      `,
      footerHtml: `<button type="button" class="btn btn--primary btn--full" data-close-cc>Concluir conferência</button>`,
      onMount: ({ body, footer, close }) => {
        const countedInput = /** @type {HTMLInputElement} */ (body.querySelector('#cc-counted-input'));
        const resultBox = /** @type {HTMLElement} */ (body.querySelector('#cc-result-box'));

        footer.querySelector('[data-close-cc]')?.addEventListener('click', close);

        bindCurrencyInput(countedInput, {
          onChangeCents: (cents) => {
            if (cents === null) {
              resultBox.className = 'alert-box alert-box--info';
              resultBox.innerHTML = '<span>Digite o valor contado acima para comparar automaticamente.</span>';
              return;
            }
            const diff = calculateChangeCents(expectedCashCents, cents);
            if (diff === 0) {
              resultBox.className = 'change-box';
              resultBox.innerHTML = `<span>Bateu exato!</span><span class="tabular">${formatCents(cents)}</span>`;
            } else if (diff > 0) {
              resultBox.className = 'alert-box alert-box--info';
              resultBox.innerHTML = `<span><strong>Sobrou ${formatCents(diff)}</strong> em relação ao esperado (${formatCents(expectedCashCents)}).</span>`;
            } else {
              resultBox.className = 'change-box change-box--short';
              resultBox.innerHTML = `<span>Faltou ${formatCents(Math.abs(diff))}</span><span class="tabular">${formatCents(cents)}</span>`;
            }
          },
        });
      },
    });
  }

  /**
   * Abre folha para lançar um novo gasto operacional (Ingredientes, Embalagens ou Outros).
   */
  function openAddExpenseSheet() {
    if (!expenseService) return;
    /** @type {'INGREDIENT' | 'PACKAGING' | 'OTHER'} */
    let selectedCategory = 'INGREDIENT';

    openBottomSheet({
      title: 'Lançar gasto',
      bodyHtml: `
        <form id="add-expense-form" class="stack-md">
          <div class="field">
            <span class="field__label">Categoria</span>
            <div class="chip-row" role="radiogroup" aria-label="Categoria do gasto">
              ${EXPENSE_CATEGORIES.map(
                (cat) => `
                  <button
                    type="button"
                    class="chip ${cat === selectedCategory ? 'chip--active' : ''}"
                    data-exp-cat="${escapeHtml(cat)}"
                    aria-pressed="${cat === selectedCategory ? 'true' : 'false'}"
                  >
                    ${escapeHtml(EXPENSE_CATEGORY_LABELS[cat] || cat)}
                  </button>
                `
              ).join('')}
            </div>
          </div>

          <div class="field">
            <label class="field__label" for="exp-desc">Descrição do gasto</label>
            <input id="exp-desc" class="input" type="text" placeholder="Ex.: Leite condensado, morango e saquinhos" required maxlength="80" autocapitalize="sentences" enterkeyhint="next" />
          </div>

          <div class="field">
            <label class="field__label" for="exp-amount">Valor gasto (R$)</label>
            <input id="exp-amount" class="input input--lg" type="text" placeholder="Ex.: 35,50" required enterkeyhint="done" />
            <p id="exp-amount-error" class="field__error" role="alert" hidden></p>
          </div>

          <p id="exp-error" class="field__error" role="alert" hidden></p>
        </form>
      `,
      footerHtml: `
        <button type="submit" form="add-expense-form" id="btn-save-expense" class="btn btn--primary btn--full">Salvar Gasto</button>
      `,
      onMount: ({ body, footer, close }) => {
        const form = /** @type {HTMLFormElement} */ (body.querySelector('#add-expense-form'));
        const descInput = /** @type {HTMLInputElement} */ (body.querySelector('#exp-desc'));
        const amountInput = /** @type {HTMLInputElement} */ (body.querySelector('#exp-amount'));
        const amountErrEl = /** @type {HTMLElement} */ (body.querySelector('#exp-amount-error'));
        const errEl = /** @type {HTMLElement} */ (body.querySelector('#exp-error'));
        const saveBtn = /** @type {HTMLButtonElement} */ (footer.querySelector('#btn-save-expense'));

        let saving = false;
        const amountCtrl = bindCurrencyInput(amountInput, {
          onChangeCents: (cents) => {
            if (cents && cents > 0) {
              amountInput.classList.remove('input--error');
              amountErrEl.hidden = true;
            }
          },
        });

        for (const chip of Array.from(body.querySelectorAll('[data-exp-cat]'))) {
          chip.addEventListener('click', () => {
            const cat = chip.getAttribute('data-exp-cat');
            if (cat === 'INGREDIENT' || cat === 'PACKAGING' || cat === 'OTHER') {
              selectedCategory = cat;
              for (const c of Array.from(body.querySelectorAll('[data-exp-cat]'))) {
                const active = c.getAttribute('data-exp-cat') === cat;
                c.classList.toggle('chip--active', active);
                c.setAttribute('aria-pressed', active ? 'true' : 'false');
              }
            }
          });
        }

        form.addEventListener('submit', async (e) => {
          e.preventDefault();
          if (saving || saveBtn.disabled) return;
          errEl.hidden = true;
          amountErrEl.hidden = true;
          amountInput.classList.remove('input--error');

          const amountCents = amountCtrl.getCents();
          if (!amountCents || amountCents <= 0) {
            amountInput.classList.add('input--error');
            showInlineError(amountErrEl, 'Informe um valor de gasto maior que zero.');
            amountInput.focus();
            return;
          }

          saving = true;
          saveBtn.disabled = true;
          saveBtn.textContent = 'Salvando...';

          try {
            await expenseService.createExpense({
              category: selectedCategory,
              description: descInput.value,
              amountCents,
            });
            vibrate(12, store.state.settings.hapticsEnabled);
            close();
            await refreshAll();
            shell.showToast({ message: `Gasto de ${formatCents(amountCents)} lançado!` });
          } catch (err) {
            saving = false;
            saveBtn.disabled = false;
            saveBtn.textContent = 'Salvar Gasto';
            showInlineError(errEl, err instanceof Error ? err.message : 'Não foi possível salvar o gasto.');
          }
        });
      },
    });
  }

  /**
   * Abre folha para criar combo promocional ("N un por R$ X").
   */
  function openAddComboSheet() {
    if (!comboService) return;
    const categories = Array.from(
      new Set(
        (store.state.flavors || [])
          .filter((f) => f && f.isActive !== false && typeof f.category === 'string' && f.category.trim())
          .map((f) => f.category.trim())
      )
    ).sort((a, b) => a.localeCompare(b, 'pt-BR'));

    openBottomSheet({
      title: 'Novo Combo / Promoção',
      bodyHtml: `
        <form id="add-combo-form" class="stack-md">
          <div class="field">
            <label class="field__label" for="cb-name">Nome da promoção</label>
            <input id="cb-name" class="input" type="text" placeholder="Ex.: 3 por R$ 10,00" required maxlength="60" autocapitalize="sentences" enterkeyhint="next" />
          </div>

          <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;">
            <div class="field">
              <label class="field__label" for="cb-min-qty">Quantidade (un)</label>
              <input id="cb-min-qty" class="input" type="number" inputmode="numeric" min="2" step="1" value="3" required />
            </div>
            <div class="field">
              <label class="field__label" for="cb-promo-total">Preço do combo (R$)</label>
              <input id="cb-promo-total" class="input" type="text" placeholder="10,00" required />
            </div>
          </div>

          <div class="field">
            <label class="field__label" for="cb-category">Vale para</label>
            <select id="cb-category" class="select">
              <option value="ALL">Todos os sabores</option>
              ${categories
                .map((cat) => `<option value="${escapeHtml(cat)}">Categoria: ${escapeHtml(cat)}</option>`)
                .join('')}
            </select>
          </div>

          <p id="cb-error" class="field__error" role="alert" hidden></p>
        </form>
      `,
      footerHtml: `
        <button type="submit" form="add-combo-form" id="btn-save-combo" class="btn btn--primary btn--full">Salvar Combo</button>
      `,
      onMount: ({ body, footer, close }) => {
        const form = /** @type {HTMLFormElement} */ (body.querySelector('#add-combo-form'));
        const nameInput = /** @type {HTMLInputElement} */ (body.querySelector('#cb-name'));
        const minQtyInput = /** @type {HTMLInputElement} */ (body.querySelector('#cb-min-qty'));
        const promoInput = /** @type {HTMLInputElement} */ (body.querySelector('#cb-promo-total'));
        const catSelect = /** @type {HTMLSelectElement} */ (body.querySelector('#cb-category'));
        const errEl = /** @type {HTMLElement} */ (body.querySelector('#cb-error'));
        const saveBtn = /** @type {HTMLButtonElement} */ (footer.querySelector('#btn-save-combo'));

        let saving = false;
        const promoCtrl = bindCurrencyInput(promoInput, {
          onChangeCents: (cents) => {
            if (cents && cents > 0) promoInput.classList.remove('input--error');
          },
        });

        form.addEventListener('submit', async (e) => {
          e.preventDefault();
          if (saving || saveBtn.disabled) return;
          errEl.hidden = true;
          promoInput.classList.remove('input--error');
          minQtyInput.classList.remove('input--error');

          const minQty = Number.parseInt(minQtyInput.value || '0', 10);
          if (!Number.isSafeInteger(minQty) || minQty < 2) {
            minQtyInput.classList.add('input--error');
            showInlineError(errEl, 'A quantidade do combo deve ser de pelo menos 2 unidades.');
            minQtyInput.focus();
            return;
          }

          const promoTotalCents = promoCtrl.getCents();
          if (promoTotalCents === null || promoTotalCents <= 0) {
            promoInput.classList.add('input--error');
            showInlineError(errEl, 'Informe um preço fechado válido maior que zero.');
            promoInput.focus();
            return;
          }

          saving = true;
          saveBtn.disabled = true;
          saveBtn.textContent = 'Salvando...';

          try {
            await comboService.createCombo({
              name: nameInput.value,
              category: catSelect.value || 'ALL',
              minQty,
              promoTotalCents,
            });
            vibrate(12, store.state.settings.hapticsEnabled);
            close();
            await refreshAll();
            shell.showToast({ message: 'Combo promocional criado!' });
          } catch (err) {
            saving = false;
            saveBtn.disabled = false;
            saveBtn.textContent = 'Salvar Combo';
            showInlineError(errEl, err instanceof Error ? err.message : 'Erro ao criar combo.');
          }
        });
      },
    });
  }

  /**
   * Executa backup JSON (Web Share ou Download) e só marca backup concluído após entrega real.
   * @param {boolean} allowShare
   * @param {HTMLButtonElement[]} [lockButtons]
   */
  async function handleExportBackup(allowShare = true, lockButtons = []) {
    if (exportingBackup) return;
    exportingBackup = true;
    for (const b of lockButtons) b.disabled = true;

    try {
      const payload = await backupService.exportBackupPayload({ markBackupDone: false });
      const now = new Date();
      const pad = (n) => String(n).padStart(2, '0');
      const stamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}_${pad(now.getHours())}h${pad(now.getMinutes())}`;
      const filename = `backup-sacole-facil-${stamp}.json`;
      const jsonText = JSON.stringify(payload, null, 2);

      const mode = await deliverBackupFile(filename, jsonText, 'application/json;charset=utf-8', allowShare);
      if (mode === 'cancelled') {
        shell.showToast({ message: 'Compartilhamento cancelado. Seu lembrete de backup continua ativo.' });
        return;
      }

      await backupService.markBackupCompleted(payload.exportedAt);
      await refreshAll();
      shell.showToast({
        message:
          mode === 'shared'
            ? 'Backup compartilhado! Guarde no WhatsApp ou Google Drive.'
            : 'Arquivo de backup salvo no aparelho!',
      });
    } catch (err) {
      shell.showToast({
        message: err instanceof Error ? err.message : 'Não foi possível gerar ou salvar o backup.',
        tone: 'danger',
      });
    } finally {
      exportingBackup = false;
      for (const b of lockButtons) b.disabled = false;
    }
  }

  /**
   * Valida backup JSON assincronamente, compara com o banco atual e pede confirmação segura.
   * @param {string} rawText
   */
  async function handleBackupFileText(rawText) {
    let validation;
    try {
      validation = await backupService.validateBackupJsonAsync(rawText);
    } catch (err) {
      shell.showToast({
        message: err instanceof Error ? err.message : 'Erro ao validar o arquivo de backup.',
        tone: 'danger',
      });
      return;
    }

    if (!validation.ok) {
      openBottomSheet({
        title: 'Arquivo de backup inválido',
        bodyHtml: `
          <div class="alert-box alert-box--danger">
            <div>
              <strong>Não foi possível restaurar o backup</strong>
              <p style="margin-top:6px;">${escapeHtml(validation.error)}</p>
            </div>
          </div>
          <p style="font-size:0.9rem;color:var(--text-secondary);">Seus dados atuais continuam 100% intactos e nada foi apagado.</p>
        `,
        footerHtml: `<button type="button" class="btn btn--primary btn--full" data-err-ok>Entendi</button>`,
        onMount: ({ footer, close }) => {
          footer.querySelector('[data-err-ok]')?.addEventListener('click', close);
        },
      });
      return;
    }

    const p = validation.preview;

    let currentFlavors = [];
    let currentSales = [];
    let currentCustomers = [];
    let currentDebts = [];
    try {
      [currentFlavors, currentSales, currentCustomers, currentDebts] = await Promise.all([
        repo.getAll(STORES.FLAVORS),
        repo.getAll(STORES.SALES),
        repo.getAll(STORES.CUSTOMERS),
        repo.getAll(STORES.DEBT_ENTRIES),
      ]);
    } catch {
      currentFlavors = store.state.flavors || [];
    }

    const curFlavorCount = currentFlavors.length;
    const curSaleCount = currentSales.length;
    const curCustomerCount = currentCustomers.length;
    const curOpenDebtCount = currentDebts.filter((d) => d.status === 'OPEN' || d.status === 'PARTIAL').length;

    let latestLocalDataMs = 0;
    for (const s of currentSales) {
      const ms = Date.parse(s.createdAt);
      if (Number.isFinite(ms) && ms > latestLocalDataMs) {
        latestLocalDataMs = ms;
      }
    }
    for (const f of currentFlavors) {
      const ms = Date.parse(f.updatedAt || f.createdAt);
      if (Number.isFinite(ms) && ms > latestLocalDataMs) {
        latestLocalDataMs = ms;
      }
    }
    for (const d of currentDebts) {
      const ms = Date.parse(d.updatedAt || d.createdAt);
      if (Number.isFinite(ms) && ms > latestLocalDataMs) {
        latestLocalDataMs = ms;
      }
    }

    const backupMs = p.exportedAt ? Date.parse(p.exportedAt) : NaN;
    const lastBackupMs = store.state.settings.lastBackupAt ? Date.parse(store.state.settings.lastBackupAt) : NaN;
    const isOlderThanLocalData = Number.isFinite(backupMs) && latestLocalDataMs > 0 && backupMs < latestLocalDataMs;
    const isOlderThanLastBackup = Number.isFinite(backupMs) && Number.isFinite(lastBackupMs) && backupMs < lastBackupMs;

    /** @type {string[]} */
    const regressionWarnings = [];
    if (isOlderThanLocalData || isOlderThanLastBackup) {
      regressionWarnings.push('Este arquivo foi gerado antes de registros mais recentes presentes neste aparelho.');
    }
    if (p.saleCount < curSaleCount) {
      regressionWarnings.push(
        `O backup tem menos vendas (${p.saleCount}) que o aparelho atual (${curSaleCount}).`
      );
    }
    if (p.flavorCount < curFlavorCount) {
      regressionWarnings.push(
        `O backup tem menos sabores (${p.flavorCount}) que o aparelho atual (${curFlavorCount}).`
      );
    }

    const hasRegressionRisk = regressionWarnings.length > 0;

    const confirmed = await confirmActionSheet({
      title: 'Conferir e Restaurar Backup',
      messageHtml: `
        ${
          hasRegressionRisk
            ? `
          <div class="alert-box alert-box--danger">
            <div>
              <strong>Cuidado: risco de perda de dados recentes!</strong>
              <ul class="stack-sm" style="margin-top:6px;font-size:0.86rem;">
                ${regressionWarnings.map((w) => `<li>• ${escapeHtml(w)}</li>`).join('')}
              </ul>
            </div>
          </div>
        `
            : ''
        }
        <div class="card stack-sm" style="padding:12px;">
          <div style="font-size:0.86rem;color:var(--text-muted);">
            Gerado em: <strong>${escapeHtml(p.exportedAt ? formatDateTimeBR(p.exportedAt) : 'Data não informada')}</strong>
          </div>
          <div class="divider-line"></div>
          <div>Sabores no backup: <strong>${p.flavorCount}</strong> (${p.activeFlavorCount} ativos) · <em>Atual: ${curFlavorCount}</em></div>
          <div>Vendas no backup: <strong>${p.saleCount}</strong> · <em>Atual: ${curSaleCount}</em></div>
          <div>Clientes no backup: <strong>${p.customerCount}</strong> · <em>Atual: ${curCustomerCount}</em></div>
          <div>Fiados em aberto: <strong>${p.openDebtCount}</strong> (${formatCents(p.openDebtCents)}) · <em>Atual: ${curOpenDebtCount}</em></div>
          ${
            p.expenseCount || p.orderCount || p.comboCount
              ? `<div>Extras V2.0: <strong>${p.expenseCount}</strong> gastos · <strong>${p.orderCount}</strong> encomendas · <strong>${p.comboCount}</strong> combos</div>`
              : ''
          }
        </div>
        <div class="alert-box alert-box--warning">
          <span>Ao confirmar, todos os dados atuais deste aparelho serão substituídos pelos dados deste backup.</span>
        </div>
      `,
      confirmLabel: hasRegressionRisk ? 'Entendi o risco, Restaurar Assim Mesmo' : 'Confirmar e Restaurar Agora',
      tone: hasRegressionRisk ? 'danger' : 'warning',
    });

    if (!confirmed) return;

    try {
      await backupService.restoreBackupPayload(validation.payload);
      store.clearCart();
      await refreshAll();
      vibrate([15, 25, 15], store.state.settings.hapticsEnabled);
      shell.showToast({ message: 'Backup restaurado com sucesso!' });
    } catch (err) {
      shell.showToast({
        message: err instanceof Error ? err.message : 'Não foi possível restaurar o backup.',
        tone: 'danger',
      });
    }
  }

  /**
   * Abre modal de configurações enxutas do aplicativo com validação estrita e switches acessíveis.
   */
  function openSettingsSheet() {
    const s = store.state.settings;
    openBottomSheet({
      title: 'Preferências do Aplicativo',
      bodyHtml: `
        <form id="app-settings-form" class="stack-md">
          <div class="field">
            <label class="field__label" for="set-price">Preço padrão sugerido ao criar sabor (R$)</label>
            <input id="set-price" class="input" type="text" required />
            <p id="set-price-error" class="field__error" role="alert" hidden></p>
          </div>

          <div class="field">
            <label class="field__label" for="set-alert">Alerta padrão de estoque baixo (un)</label>
            <input id="set-alert" class="input" type="number" inputmode="numeric" min="0" step="1" value="${escapeHtml(String(s.defaultMinStockAlert))}" required />
          </div>

          <div class="field">
            <label class="field__label" for="set-default-pay">Pagamento padrão ao finalizar venda</label>
            <select id="set-default-pay" class="select">
              <option value="CASH" ${s.defaultPaymentMethod !== 'PIX' ? 'selected' : ''}>Dinheiro</option>
              <option value="PIX" ${s.defaultPaymentMethod === 'PIX' ? 'selected' : ''}>Pix</option>
            </select>
          </div>

          <div class="field">
            <label class="field__label" for="set-pix-key">Sua Chave Pix (opcional)</label>
            <input id="set-pix-key" class="input" type="text" value="${escapeHtml(s.pixKey || '')}" placeholder="CPF, celular, e-mail ou chave aleatória" maxlength="160" autocomplete="off" />
            <span class="field__hint">Aparece na etapa Pix, nas cobranças de fiado e no cardápio.</span>
          </div>

          <div class="field">
            <label class="field__label" for="set-tab">Tela inicial ao abrir o aplicativo</label>
            <select id="set-tab" class="select">
              <option value="sell" ${s.defaultTab === 'sell' ? 'selected' : ''}>Vender (PDV rápido)</option>
              <option value="stock" ${s.defaultTab === 'stock' ? 'selected' : ''}>Estoque (Freezer)</option>
            </select>
          </div>

          <div class="field">
            <label class="field__label" for="set-theme">Aparência / Tema</label>
            <select id="set-theme" class="select">
              <option value="system" ${s.theme === 'system' ? 'selected' : ''}>Automático (seguir celular)</option>
              <option value="light" ${s.theme === 'light' ? 'selected' : ''}>Sempre claro (melhor sob o sol)</option>
              <option value="dark" ${s.theme === 'dark' ? 'selected' : ''}>Sempre escuro</option>
            </select>
          </div>

          <div class="field">
            <label class="field__label" for="set-seller">Seu nome para assinar cobranças e recibos (opcional)</label>
            <input id="set-seller" class="input" type="text" value="${escapeHtml(s.sellerName || '')}" placeholder="Ex.: Maria dos Sacolés" maxlength="120" autocapitalize="words" />
          </div>

          <label class="toggle-switch" for="set-haptics">
            <span class="toggle-switch__label">
              Vibração tátil
              <span class="toggle-switch__hint">Resposta sutil ao registrar vendas e recebimentos</span>
            </span>
            <span class="toggle-switch__control">
              <input id="set-haptics" type="checkbox" class="toggle-switch__input" ${s.hapticsEnabled ? 'checked' : ''} />
              <span class="toggle-switch__track" aria-hidden="true"></span>
            </span>
          </label>

          <label class="toggle-switch" for="set-cooler-mode">
            <span class="toggle-switch__label">
              Modo Bolsa Térmica / Isopor
              <span class="toggle-switch__hint">Controla quantos sacolés estão na bolsa de rua separados do freezer</span>
            </span>
            <span class="toggle-switch__control">
              <input id="set-cooler-mode" type="checkbox" class="toggle-switch__input" ${s.coolerModeEnabled ? 'checked' : ''} />
              <span class="toggle-switch__track" aria-hidden="true"></span>
            </span>
          </label>

          <p id="set-error" class="field__error" role="alert" hidden></p>
        </form>
      `,
      footerHtml: `
        <button type="submit" form="app-settings-form" id="btn-save-settings" class="btn btn--primary btn--full">Salvar Preferências</button>
      `,
      onMount: ({ body, footer, close }) => {
        const form = /** @type {HTMLFormElement} */ (body.querySelector('#app-settings-form'));
        const priceInput = /** @type {HTMLInputElement} */ (body.querySelector('#set-price'));
        const priceErrEl = /** @type {HTMLElement} */ (body.querySelector('#set-price-error'));
        const alertInput = /** @type {HTMLInputElement} */ (body.querySelector('#set-alert'));
        const defaultPaySelect = /** @type {HTMLSelectElement} */ (body.querySelector('#set-default-pay'));
        const pixKeyInput = /** @type {HTMLInputElement} */ (body.querySelector('#set-pix-key'));
        const tabSelect = /** @type {HTMLSelectElement} */ (body.querySelector('#set-tab'));
        const themeSelect = /** @type {HTMLSelectElement} */ (body.querySelector('#set-theme'));
        const sellerInput = /** @type {HTMLInputElement} */ (body.querySelector('#set-seller'));
        const hapticsCheck = /** @type {HTMLInputElement} */ (body.querySelector('#set-haptics'));
        const coolerCheck = /** @type {HTMLInputElement} */ (body.querySelector('#set-cooler-mode'));
        const errEl = /** @type {HTMLElement} */ (body.querySelector('#set-error'));
        const saveBtn = /** @type {HTMLButtonElement} */ (footer.querySelector('#btn-save-settings'));

        let saving = false;

        const priceCtrl = bindCurrencyInput(priceInput, {
          initialCents: s.defaultPriceCents,
          onChangeCents: (cents) => {
            if (cents !== null && cents > 0) {
              priceInput.classList.remove('input--error');
              priceErrEl.hidden = true;
            }
          },
        });

        form.addEventListener('submit', async (e) => {
          e.preventDefault();
          if (saving || saveBtn.disabled) return;
          errEl.hidden = true;
          priceErrEl.hidden = true;
          priceInput.classList.remove('input--error');

          const defaultPriceCents = priceCtrl.getCents();
          if (defaultPriceCents === null || !Number.isSafeInteger(defaultPriceCents) || defaultPriceCents <= 0) {
            priceInput.classList.add('input--error');
            showInlineError(priceErrEl, 'Informe um preço padrão válido maior que zero (ex.: 3,00).');
            priceInput.focus();
            return;
          }

          const parsedAlert = Number.parseInt(alertInput.value, 10);
          if (!Number.isSafeInteger(parsedAlert) || parsedAlert < 0) {
            showInlineError(errEl, 'Informe um alerta de estoque mínimo igual ou maior que zero.');
            alertInput.focus();
            return;
          }

          const nextTheme = /** @type {'system' | 'light' | 'dark'} */ (themeSelect.value);
          saving = true;
          saveBtn.disabled = true;
          saveBtn.textContent = 'Salvando...';

          try {
            await repo.updateSettings({
              defaultPriceCents,
              defaultMinStockAlert: parsedAlert,
              defaultPaymentMethod: defaultPaySelect.value === 'PIX' ? 'PIX' : 'CASH',
              pixKey: pixKeyInput.value.trim(),
              defaultTab: tabSelect.value === 'stock' ? 'stock' : 'sell',
              theme: nextTheme,
              sellerName: sellerInput.value.trim(),
              hapticsEnabled: hapticsCheck.checked,
              coolerModeEnabled: coolerCheck.checked,
            });
            applyTheme(nextTheme);
            close();
            await refreshAll();
            shell.showToast({ message: 'Preferências salvas!' });
          } catch (err) {
            saving = false;
            saveBtn.disabled = false;
            saveBtn.textContent = 'Salvar Preferências';
            showInlineError(
              errEl,
              err instanceof Error ? err.message : 'Não foi possível salvar as preferências.'
            );
          }
        });
      },
    });
  }

  /**
   * Renderiza a tela completa de Resumo Financeiro, Gastos, Combos, Histórico, Backup e Preferências.
   * @param {HTMLElement} container
   * @param {() => boolean} isCurrent
   */
  async function render(container, isCurrent) {
    const period = store.state.summaryPeriod || 'today';
    const [summary, combos] = await Promise.all([
      reportService.getPeriodSummary(period),
      comboService ? comboService.listCombos().catch(() => []) : Promise.resolve([]),
    ]);
    if (!isCurrent()) return;

    const settings = store.state.settings;
    const backupDays = daysSince(settings.lastBackupAt);
    const snoozeMs = settings.backupReminderSnoozedUntil
      ? Date.parse(settings.backupReminderSnoozedUntil)
      : NaN;
    const isSnoozed = Number.isFinite(snoozeMs) && Date.now() < snoozeMs;
    const needsBackupReminder =
      !isSnoozed &&
      ((settings.lastBackupAt === null && settings.salesSinceLastBackup >= 5) ||
        (backupDays !== null && backupDays >= settings.backupReminderDays) ||
        settings.salesSinceLastBackup >= settings.backupReminderSalesCount);

    let backupStatusText = 'Nenhum backup salvo ainda';
    if (settings.lastBackupAt) {
      if (backupDays === 0) backupStatusText = 'Último backup feito hoje';
      else if (backupDays === 1) backupStatusText = 'Último backup feito ontem';
      else backupStatusText = `Último backup há ${backupDays} dias`;
    }

    let persistedLabel = 'Verificando proteção local...';
    if (navigator.storage?.persisted) {
      try {
        const persisted = await navigator.storage.persisted();
        persistedLabel = persisted
          ? 'Armazenamento protegido pelo Android'
          : 'Armazenamento padrão do navegador';
      } catch {
        persistedLabel = 'Armazenamento local ativo';
      }
    }
    if (!isCurrent()) return;

    const salesInPeriod = summary.salesInPeriod || summary.recentSales || [];
    const saleById = new Map(salesInPeriod.map((s) => [s.id, s]));
    const visibleSales = salesInPeriod.slice(0, historyVisibleLimit);
    const hasMoreSales = salesInPeriod.length > historyVisibleLimit;

    // Agrupa vendas do período por dia local
    /** @type {Array<{ dayLabel: string, rows: Array<any> }>} */
    const dayGroups = [];
    const now = new Date();
    for (const s of visibleSales) {
      const label = formatShortDayBR(s.createdAt, now);
      const lastGroup = dayGroups[dayGroups.length - 1];
      if (!lastGroup || lastGroup.dayLabel !== label) {
        dayGroups.push({ dayLabel: label, rows: [s] });
      } else {
        lastGroup.rows.push(s);
      }
    }

    const closingText = reportService.buildClosingSummaryText(summary, settings.sellerName || '');
    const waClosingUrl = debtService?.buildWhatsAppUrl
      ? debtService.buildWhatsAppUrl('', closingText)
      : `https://wa.me/?text=${encodeURIComponent(closingText)}`;

    const expensesInPeriod = summary.expensesInPeriod || [];
    const expensesHtml =
      expensesInPeriod.length === 0
        ? `<p style="font-size:0.88rem;color:var(--text-muted);">Nenhum gasto lançado neste período.</p>`
        : `
          <div class="stack-sm">
            ${expensesInPeriod
              .map((exp) => {
                const catLabel = EXPENSE_CATEGORY_LABELS[exp.category] || exp.category;
                const safeId = escapeHtml(exp.id);
                return `
                  <div class="expense-card">
                    <div class="expense-card__info">
                      <span class="expense-card__title">${escapeHtml(exp.description)}</span>
                      <span class="expense-card__meta">
                        <span class="badge badge--neutral">${escapeHtml(catLabel)}</span>
                        <span>${escapeHtml(formatShortDayBR(exp.createdAt, now))} · ${escapeHtml(formatTimeBR(exp.createdAt))}</span>
                      </span>
                    </div>
                    <div class="expense-card__right">
                      <strong class="expense-card__amount tabular">-${formatCents(exp.amountCents)}</strong>
                      <button type="button" class="expense-card__delete" data-delete-expense="${safeId}" aria-label="Excluir gasto ${escapeHtml(exp.description)}">
                        ${ICONS.trash}
                      </button>
                    </div>
                  </div>
                `;
              })
              .join('')}
          </div>
        `;

    const combosHtml =
      combos.length === 0
        ? `<p style="font-size:0.88rem;color:var(--text-muted);">Nenhum combo ativo. Crie promoções como <strong>3 por R$ 10,00</strong> para aplicar desconto automático ao vender.</p>`
        : `
          <div class="stack-sm">
            ${combos
              .map((cb) => {
                const isActive = cb.isActive !== false;
                const safeId = escapeHtml(cb.id);
                const catText = cb.category && cb.category !== 'ALL' ? cb.category : 'Todos os sabores';
                return `
                  <div class="expense-card">
                    <div class="expense-card__info">
                      <span class="expense-card__title">${escapeHtml(cb.name)}</span>
                      <span class="expense-card__meta">
                        <span class="badge ${isActive ? 'badge--success' : 'badge--neutral'}">${isActive ? 'Ativo' : 'Pausado'}</span>
                        <span>${cb.minQty} un por <strong class="tabular">${formatCents(cb.promoTotalCents)}</strong> · ${escapeHtml(catText)}</span>
                      </span>
                    </div>
                    <div class="expense-card__right">
                      <label class="toggle-switch" style="padding:0;" title="${isActive ? 'Desativar combo' : 'Ativar combo'}">
                        <span class="toggle-switch__control">
                          <input
                            type="checkbox"
                            class="toggle-switch__input"
                            data-toggle-combo="${safeId}"
                            aria-label="Ativar ou pausar combo ${escapeHtml(cb.name)}"
                            ${isActive ? 'checked' : ''}
                          />
                          <span class="toggle-switch__track" aria-hidden="true"></span>
                        </span>
                      </label>
                      <button type="button" class="expense-card__delete" data-delete-combo="${safeId}" aria-label="Excluir combo ${escapeHtml(cb.name)}">
                        ${ICONS.trash}
                      </button>
                    </div>
                  </div>
                `;
              })
              .join('')}
          </div>
        `;

    const rankingHtml =
      summary.flavorRanking.length === 0
        ? `<p style="font-size:0.9rem;color:var(--text-muted);">Nenhuma venda concluída neste período.</p>`
        : summary.flavorRanking
            .map(
              (row) => `
              <div class="ranking-row">
                <div class="ranking-row__top">
                  <strong style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(row.flavorName)}</strong>
                  <span class="tabular" style="flex-shrink:0;">
                    <strong>${row.units} un</strong> · ${formatCents(row.revenueCents)}
                  </span>
                </div>
                <div class="ranking-bar">
                  <div class="ranking-bar__fill" style="width:${row.percentOfLeader}%;"></div>
                </div>
              </div>
            `
            )
            .join('');

    const historyHtml =
      dayGroups.length === 0
        ? `
          <div class="empty-state">
            <div class="empty-state__art">${ILLUSTRATIONS.emptyHistory}</div>
            <div class="empty-state__title">Sem vendas registradas neste período</div>
            <p class="empty-state__desc">Quando você concluir vendas em <strong>Vender</strong>, elas aparecerão organizadas aqui por dia.</p>
          </div>
        `
        : dayGroups
            .map(
              (grp) => `
              <div class="stack-sm">
                <div style="font-size:0.82rem;font-weight:800;color:var(--text-muted);text-transform:uppercase;letter-spacing:0.03em;margin-top:4px;">
                  ${escapeHtml(grp.dayLabel)}
                </div>
                ${grp.rows
                  .map((s) => {
                    const summaryItems = (s.items || [])
                      .map((it) => `${it.qty}x ${it.flavorNameSnapshot}`)
                      .join(', ');
                    const safeSaleId = escapeHtml(s.id);
                    return `
                      <div style="border-bottom:1px solid var(--border-subtle);padding-bottom:6px;">
                        <button type="button" class="sale-history-item ${s.status === 'CANCELLED' ? 'sale-history-item--cancelled' : ''}" style="border-bottom:0;padding-bottom:6px;" data-open-sale="${safeSaleId}">
                          <div style="min-width:0;">
                            <div style="font-weight:700;font-size:0.95rem;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">
                              ${escapeHtml(summaryItems || 'Venda')}
                            </div>
                            <div style="font-size:0.82rem;color:var(--text-muted);">
                              ${escapeHtml(formatTimeBR(s.createdAt))} · ${escapeHtml(PAYMENT_LABELS[s.paymentMethod] || s.paymentMethod)}
                              ${s.customerName ? ` (${escapeHtml(s.customerName)})` : ''}
                              ${s.status === 'CANCELLED' ? ' · <strong>Estornada</strong>' : ''}
                            </div>
                          </div>
                          <div style="display:flex;align-items:center;gap:6px;flex-shrink:0;">
                            <strong class="tabular">${formatCents(s.totalCents)}</strong>
                            ${ICONS.chevronRight}
                          </div>
                        </button>
                        ${
                          receiptService
                            ? `
                          <div style="display:flex;justify-content:flex-end;padding:0 4px 2px;">
                            <button type="button" class="btn btn--ghost" style="font-size:0.84rem;" data-sale-receipt="${safeSaleId}">
                              ${ICONS.receipt} Comprovante PNG
                            </button>
                          </div>
                        `
                            : ''
                        }
                      </div>
                    `;
                  })
                  .join('')}
              </div>
            `
            )
            .join('');

    const installBtnHtml = store.state.isStandalone
      ? `<span class="badge badge--success">Aplicativo instalado no celular</span>`
      : store.state.installPromptEvent
        ? `<button type="button" id="btn-install-pwa" class="btn btn--primary btn--full">${ICONS.install} Instalar aplicativo no celular</button>`
        : `<button type="button" id="btn-install-help" class="btn btn--secondary btn--full">${ICONS.install} Como instalar na tela inicial</button>`;

    container.innerHTML = `
      <div class="stack-lg">
        ${
          needsBackupReminder
            ? `
          <div class="alert-box alert-box--warning">
            <div>
              <strong>Hora de fazer uma cópia de segurança</strong>
              <div style="font-size:0.84rem;margin-top:2px;">${escapeHtml(backupStatusText)}. Guarde no WhatsApp ou Google Drive.</div>
            </div>
            <div class="alert-box__actions">
              <button type="button" id="btn-reminder-backup" class="btn btn--primary btn--sm">Fazer backup agora</button>
              <button type="button" id="btn-reminder-snooze" class="btn btn--secondary btn--sm">Adiar 1 dia</button>
            </div>
          </div>
        `
            : ''
        }

        <div class="segmented segmented--4" role="tablist" aria-label="Período do resumo">
          <button type="button" role="tab" aria-selected="${period === 'today' ? 'true' : 'false'}" class="segmented__btn ${period === 'today' ? 'segmented__btn--active' : ''}" data-period="today">Hoje</button>
          <button type="button" role="tab" aria-selected="${period === 'yesterday' ? 'true' : 'false'}" class="segmented__btn ${period === 'yesterday' ? 'segmented__btn--active' : ''}" data-period="yesterday">Ontem</button>
          <button type="button" role="tab" aria-selected="${period === '7d' ? 'true' : 'false'}" class="segmented__btn ${period === '7d' ? 'segmented__btn--active' : ''}" data-period="7d">7d</button>
          <button type="button" role="tab" aria-selected="${period === 'month' ? 'true' : 'false'}" class="segmented__btn ${period === 'month' ? 'segmented__btn--active' : ''}" data-period="month">Mês</button>
        </div>

        <section class="kpi-grid" aria-label="Indicadores financeiros">
          <div class="kpi-card kpi-card--wide kpi-card--success">
            <span class="kpi-card__label">Caixa que entrou (${escapeHtml(summary.periodLabel)})</span>
            <strong class="kpi-card__value tabular">${formatCents(summary.totalCashInCents)}</strong>
            <span class="kpi-card__sub tabular">
              Dinheiro: ${formatCents(summary.totalCashMethodInCents)} · Pix: ${formatCents(summary.totalPixMethodInCents)}
            </span>
          </div>

          ${
            summary.expensesTotalCents > 0
              ? `
            <div class="kpi-card kpi-card--wide ${summary.netCashCents < 0 ? 'kpi-card--danger' : 'kpi-card--success'}">
              <span class="kpi-card__label">Sobra real (Entrou − Gastos)</span>
              <strong class="kpi-card__value tabular">${formatCents(summary.netCashCents)}</strong>
              <span class="kpi-card__sub tabular">
                Entrou ${formatCents(summary.totalCashInCents)} · Gastos -${formatCents(summary.expensesTotalCents)}
              </span>
            </div>
          `
              : ''
          }

          <div class="kpi-card">
            <span class="kpi-card__label">Total vendido</span>
            <strong class="kpi-card__value tabular">${formatCents(summary.totalSoldCents)}</strong>
            <span class="kpi-card__sub tabular">
              ${summary.totalUnitsSold} ${summary.totalUnitsSold === 1 ? 'sacolé' : 'sacolés'} (${summary.salesCount} ${summary.salesCount === 1 ? 'venda' : 'vendas'})
            </span>
          </div>

          <div class="kpi-card">
            <span class="kpi-card__label">À vista (Dinheiro/Pix)</span>
            <strong class="kpi-card__value tabular">${formatCents(summary.cashSalesCents + summary.pixSalesCents)}</strong>
            <span class="kpi-card__sub tabular">Din ${formatCents(summary.cashSalesCents)} · Pix ${formatCents(summary.pixSalesCents)}</span>
          </div>

          <div class="kpi-card">
            <span class="kpi-card__label">Recebido de fiados</span>
            <strong class="kpi-card__value tabular" style="color:var(--success-text);">${formatCents(summary.debtReceivedTotalCents)}</strong>
            <span class="kpi-card__sub">${summary.debtReceivedCount} ${summary.debtReceivedCount === 1 ? 'pagamento' : 'pagamentos'} (inclui antigos)</span>
          </div>

          <div class="kpi-card">
            <span class="kpi-card__label">Vendido no fiado</span>
            <strong class="kpi-card__value tabular" style="color:var(--warning-text);">${formatCents(summary.creditSoldCents)}</strong>
            <span class="kpi-card__sub tabular">Na rua: <span style="white-space:nowrap;">${formatCents(summary.totalOpenDebtAllTimeCents)}</span></span>
          </div>

          ${
            summary.estimatedCostCents > 0
              ? `
            <div class="kpi-card kpi-card--wide ${summary.estimatedProfitCents < 0 ? 'kpi-card--danger' : ''}">
              <span class="kpi-card__label">Margem estimada das vendas</span>
              <strong class="kpi-card__value tabular">${formatCents(summary.estimatedProfitCents)}</strong>
              <span class="kpi-card__sub tabular">
                Vendido ${formatCents(summary.totalSoldCents)} − Custo estimado ${formatCents(summary.estimatedCostCents)}
              </span>
            </div>
          `
              : ''
          }
        </section>

        <section class="card stack-sm" aria-label="Fechamento e conferência">
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
            <a href="${escapeHtml(waClosingUrl)}" target="_blank" rel="noopener noreferrer" class="btn btn--primary btn--full" style="text-decoration:none;">
              ${ICONS.whatsapp} Enviar no WhatsApp
            </a>
            <button type="button" id="btn-copy-closing" class="btn btn--secondary btn--full">
              ${ICONS.copy} Copiar fechamento
            </button>
          </div>
          <button type="button" id="btn-cash-check" class="btn btn--secondary btn--full">
            ${ICONS.wallet} Conferir caixa físico
          </button>
        </section>

        ${
          expenseService
            ? `
          <section class="card stack-md" id="expenses-section">
            <div class="view-section-head">
              <h2 class="view-section-title">Gastos e Sobra Real</h2>
              <button type="button" id="btn-add-expense" class="btn btn--secondary btn--sm">${ICONS.plus} Lançar gasto</button>
            </div>
            <div class="alert-box ${summary.netCashCents < 0 ? 'alert-box--danger' : 'alert-box--success'}">
              <span>
                Sobra real (${escapeHtml(summary.periodLabel)}): <strong class="tabular">${formatCents(summary.netCashCents)}</strong>
                ${
                  summary.expensesTotalCents > 0
                    ? ` · Gastos: <strong class="tabular">-${formatCents(summary.expensesTotalCents)}</strong>`
                    : ''
                }
              </span>
            </div>
            ${expensesHtml}
          </section>
        `
            : ''
        }

        <section class="card stack-sm">
          <div class="view-section-head">
            <h2 class="view-section-title">Sabores mais vendidos</h2>
            <span style="font-size:0.8rem;color:var(--text-muted);">${escapeHtml(summary.periodLabel)}</span>
          </div>
          ${rankingHtml}
        </section>

        <section class="card stack-sm">
          <div class="view-section-head">
            <h2 class="view-section-title">Histórico de vendas</h2>
            <span class="badge badge--neutral tabular">${salesInPeriod.length}</span>
          </div>
          ${historyHtml}
          ${
            hasMoreSales
              ? `<button type="button" id="btn-load-more-sales" class="btn btn--secondary btn--sm">Mostrar mais vendas</button>`
              : ''
          }
        </section>

        ${
          comboService
            ? `
          <section class="card stack-md" id="combos-section">
            <div class="view-section-head">
              <h2 class="view-section-title">Combos / Promoções</h2>
              <button type="button" id="btn-add-combo" class="btn btn--secondary btn--sm">${ICONS.plus} Novo combo</button>
            </div>
            ${combosHtml}
          </section>
        `
            : ''
        }

        <section class="card stack-md" id="backup-section">
          <div class="view-section-head">
            <h2 class="view-section-title">Backup e Segurança</h2>
            <span style="font-size:0.8rem;color:var(--text-muted);">${escapeHtml(backupStatusText)}</span>
          </div>
          <div class="empty-state__art" style="width:96px;margin:0 auto;">${ILLUSTRATIONS.backupShield}</div>
          <p style="font-size:0.84rem;color:var(--text-secondary);">
            ${escapeHtml(persistedLabel)}. Salve uma cópia no aparelho ou envie para seu próprio WhatsApp / Google Drive.
          </p>
          <div class="backup-actions-grid">
            <button type="button" id="btn-share-backup" class="btn btn--primary btn--full">${ICONS.share} Compartilhar backup (Drive / WhatsApp)</button>
            <button type="button" id="btn-backup-now" class="btn btn--secondary btn--full">${ICONS.download} Salvar Backup Agora (JSON)</button>
            <button type="button" id="btn-restore-backup" class="btn btn--secondary btn--full">${ICONS.upload} Restaurar Backup</button>
            <button type="button" id="btn-export-csv" class="btn btn--secondary btn--full">${ICONS.download} Exportar Planilha de Vendas (CSV)</button>
          </div>
          <input id="input-restore-file" type="file" accept=".json,application/json" hidden />
        </section>

        <section class="card stack-md">
          <div class="view-section-head">
            <h2 class="view-section-title">Aplicativo e Preferências</h2>
          </div>
          ${installBtnHtml}
          <button type="button" id="btn-open-settings" class="btn btn--secondary btn--full">
            ${ICONS.settings} Ajustar Pix, preço padrão, isopor e tema
          </button>
        </section>
      </div>
    `;

    for (const btn of Array.from(container.querySelectorAll('[data-period]'))) {
      btn.addEventListener('click', () => {
        const nextPeriod = /** @type {'today' | 'yesterday' | '7d' | 'month'} */ (
          btn.getAttribute('data-period')
        );
        if (nextPeriod && store.state.summaryPeriod !== nextPeriod) {
          historyVisibleLimit = 20;
          store.state.summaryPeriod = nextPeriod;
          store.notify();
        }
      });
    }

    const shareBackupBtn = /** @type {HTMLButtonElement | null} */ (container.querySelector('#btn-share-backup'));
    const backupNowBtn = /** @type {HTMLButtonElement | null} */ (container.querySelector('#btn-backup-now'));
    const reminderBackupBtn = /** @type {HTMLButtonElement | null} */ (container.querySelector('#btn-reminder-backup'));
    const backupButtons = /** @type {HTMLButtonElement[]} */ (
      [shareBackupBtn, backupNowBtn, reminderBackupBtn].filter(Boolean)
    );

    reminderBackupBtn?.addEventListener('click', () => {
      handleExportBackup(true, backupButtons);
    });

    const snoozeBtn = /** @type {HTMLButtonElement | null} */ (container.querySelector('#btn-reminder-snooze'));
    snoozeBtn?.addEventListener('click', async () => {
      if (snoozeBtn.disabled) return;
      snoozeBtn.disabled = true;
      try {
        await repo.updateSettings({
          backupReminderSnoozedUntil: new Date(Date.now() + 86400000).toISOString(),
        });
        await refreshAll();
        shell.showToast({ message: 'Lembrete de backup adiado por 1 dia.' });
      } catch (err) {
        snoozeBtn.disabled = false;
        shell.showToast({
          message: err instanceof Error ? err.message : 'Não foi possível adiar o lembrete.',
          tone: 'danger',
        });
      }
    });

    container.querySelector('#btn-copy-closing')?.addEventListener('click', async () => {
      const ok = await copyText(closingText);
      shell.showToast({
        message: ok ? 'Fechamento copiado! Agora pode colar no WhatsApp.' : 'Não foi possível copiar automaticamente.',
      });
    });

    container.querySelector('#btn-cash-check')?.addEventListener('click', () => {
      openCashCheckSheet(summary);
    });

    container.querySelector('#btn-add-expense')?.addEventListener('click', openAddExpenseSheet);

    for (const delExpBtn of Array.from(container.querySelectorAll('[data-delete-expense]'))) {
      delExpBtn.addEventListener('click', async () => {
        const btn = /** @type {HTMLButtonElement} */ (delExpBtn);
        if (btn.disabled) return;
        const id = btn.getAttribute('data-delete-expense');
        const exp = expensesInPeriod.find((e) => e.id === id);
        if (!id || !exp) return;

        btn.disabled = true;
        const confirmed = await confirmActionSheet({
          title: 'Excluir gasto?',
          messageHtml: `<p>Remover o gasto <strong>${escapeHtml(exp.description)}</strong> (${formatCents(exp.amountCents)})?</p>`,
          confirmLabel: 'Sim, excluir gasto',
          tone: 'danger',
        });
        if (!confirmed) {
          btn.disabled = false;
          return;
        }

        try {
          await expenseService.deleteExpense(id);
          await refreshAll();
          shell.showToast({ message: 'Gasto removido.' });
        } catch (err) {
          btn.disabled = false;
          shell.showToast({
            message: err instanceof Error ? err.message : 'Erro ao excluir gasto.',
            tone: 'danger',
          });
        }
      });
    }

    container.querySelector('#btn-add-combo')?.addEventListener('click', openAddComboSheet);

    for (const toggleInput of Array.from(container.querySelectorAll('[data-toggle-combo]'))) {
      toggleInput.addEventListener('change', async () => {
        const input = /** @type {HTMLInputElement} */ (toggleInput);
        const id = input.getAttribute('data-toggle-combo');
        if (!id || input.disabled) return;
        input.disabled = true;
        try {
          const updated = await comboService.toggleCombo(id);
          await refreshAll();
          shell.showToast({
            message: updated.isActive !== false ? `Combo "${updated.name}" ativado!` : `Combo "${updated.name}" pausado.`,
          });
        } catch (err) {
          input.checked = !input.checked;
          input.disabled = false;
          shell.showToast({
            message: err instanceof Error ? err.message : 'Erro ao alterar status do combo.',
            tone: 'danger',
          });
        }
      });
    }

    for (const delComboBtn of Array.from(container.querySelectorAll('[data-delete-combo]'))) {
      delComboBtn.addEventListener('click', async () => {
        const btn = /** @type {HTMLButtonElement} */ (delComboBtn);
        if (btn.disabled) return;
        const id = btn.getAttribute('data-delete-combo');
        const cb = combos.find((c) => c.id === id);
        if (!id || !cb) return;

        btn.disabled = true;
        const confirmed = await confirmActionSheet({
          title: 'Excluir combo?',
          messageHtml: `<p>Remover a promoção <strong>${escapeHtml(cb.name)}</strong>?</p>`,
          confirmLabel: 'Sim, excluir combo',
          tone: 'danger',
        });
        if (!confirmed) {
          btn.disabled = false;
          return;
        }

        try {
          await comboService.deleteCombo(id);
          await refreshAll();
          shell.showToast({ message: 'Combo removido.' });
        } catch (err) {
          btn.disabled = false;
          shell.showToast({
            message: err instanceof Error ? err.message : 'Erro ao excluir combo.',
            tone: 'danger',
          });
        }
      });
    }

    for (const btn of Array.from(container.querySelectorAll('[data-open-sale]'))) {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-open-sale');
        if (id) openSaleDetailSheet(id);
      });
    }

    for (const btn of Array.from(container.querySelectorAll('[data-sale-receipt]'))) {
      btn.addEventListener('click', async () => {
        const el = /** @type {HTMLButtonElement} */ (btn);
        if (el.disabled) return;
        const id = el.getAttribute('data-sale-receipt');
        const sale = id ? saleById.get(id) : null;
        if (!sale) return;
        el.disabled = true;
        try {
          await openSaleReceiptSheet(sale);
        } finally {
          el.disabled = false;
        }
      });
    }

    container.querySelector('#btn-load-more-sales')?.addEventListener('click', () => {
      historyVisibleLimit += 25;
      store.notify();
    });

    shareBackupBtn?.addEventListener('click', () => {
      handleExportBackup(true, backupButtons);
    });

    backupNowBtn?.addEventListener('click', () => {
      handleExportBackup(false, backupButtons);
    });

    const restoreBtn = /** @type {HTMLButtonElement | null} */ (container.querySelector('#btn-restore-backup'));
    const restoreInput = /** @type {HTMLInputElement | null} */ (container.querySelector('#input-restore-file'));
    restoreBtn?.addEventListener('click', () => {
      if (restoringBackup) return;
      if (restoreInput) {
        restoreInput.value = '';
        restoreInput.click();
      }
    });

    restoreInput?.addEventListener('change', async () => {
      const file = restoreInput.files?.[0];
      if (!file || restoringBackup) return;

      if (file.size > MAX_BACKUP_FILE_BYTES) {
        restoreInput.value = '';
        shell.showToast({
          message: 'Arquivo muito grande (máximo 15 MB). Selecione o arquivo .json gerado pelo Sacolé Fácil.',
          tone: 'danger',
        });
        return;
      }

      restoringBackup = true;
      if (restoreBtn) {
        restoreBtn.disabled = true;
        restoreBtn.textContent = 'Validando backup...';
      }

      try {
        const text = await file.text();
        await handleBackupFileText(text);
      } catch (err) {
        shell.showToast({
          message: err instanceof Error ? err.message : 'Não foi possível ler o arquivo selecionado.',
          tone: 'danger',
        });
      } finally {
        restoringBackup = false;
        restoreInput.value = '';
        if (restoreBtn) {
          restoreBtn.disabled = false;
          restoreBtn.innerHTML = `${ICONS.upload} Restaurar Backup`;
        }
      }
    });

    const exportCsvBtn = /** @type {HTMLButtonElement | null} */ (container.querySelector('#btn-export-csv'));
    exportCsvBtn?.addEventListener('click', async () => {
      if (exportingCsv || exportCsvBtn.disabled) return;
      exportingCsv = true;
      exportCsvBtn.disabled = true;
      exportCsvBtn.textContent = 'Gerando planilha...';

      try {
        const csv = await backupService.exportSalesCsv();
        const nowStr = getLocalDayKey(new Date()) || 'hoje';
        triggerBlobDownload(
          `vendas-sacole-facil-${nowStr}.csv`,
          new Blob([csv], { type: 'text/csv;charset=utf-8' })
        );
        shell.showToast({ message: 'Planilha CSV gerada!' });
      } catch (err) {
        shell.showToast({
          message: err instanceof Error ? err.message : 'Erro ao exportar planilha CSV.',
          tone: 'danger',
        });
      } finally {
        exportingCsv = false;
        exportCsvBtn.disabled = false;
        exportCsvBtn.innerHTML = `${ICONS.download} Exportar Planilha de Vendas (CSV)`;
      }
    });

    container.querySelector('#btn-install-pwa')?.addEventListener('click', async () => {
      const promptEv = store.state.installPromptEvent;
      if (!promptEv) return;
      try {
        promptEv.prompt();
        await promptEv.userChoice;
      } catch {
        // Ignora caso o usuário ou navegador feche o prompt
      } finally {
        store.state.installPromptEvent = null;
        store.notify();
      }
    });

    container.querySelector('#btn-install-help')?.addEventListener('click', () => {
      openBottomSheet({
        title: 'Instalar na tela inicial do Android',
        bodyHtml: `
          <div class="stack-md">
            <p>Para abrir em tela cheia como aplicativo nativo e funcionar sem internet:</p>
            <ol class="stack-sm" style="padding-left:18px;list-style:decimal;">
              <li>Abra este endereço no <strong>Google Chrome</strong> do seu Android.</li>
              <li>Toque nos <strong>três pontinhos (⋮)</strong> no canto superior direito.</li>
              <li>Toque em <strong>"Adicionar à tela inicial"</strong> ou <strong>"Instalar aplicativo"</strong>.</li>
            </ol>
          </div>
        `,
        footerHtml: `<button type="button" class="btn btn--primary btn--full" data-close-help>Entendi</button>`,
        onMount: ({ footer, close }) => {
          footer.querySelector('[data-close-help]')?.addEventListener('click', close);
        },
      });
    });

    container.querySelector('#btn-open-settings')?.addEventListener('click', openSettingsSheet);
  }

  return { render };
}
