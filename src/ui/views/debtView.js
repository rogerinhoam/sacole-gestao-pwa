// @ts-check
import { confirmActionSheet, openBottomSheet } from '../bottomSheet.js';
import { bindCurrencyInput } from '../components/currencyInput.js';
import {
  addDaysToLocalKey,
  formatDateBR,
  formatDateTimeBR,
  formatShortDayBR,
  getNextDayOfMonthKey,
  getNextWeekdayDate,
} from '../../utils/dates.js';
import { vibrate } from '../../utils/haptics.js';
import { ICONS, ILLUSTRATIONS } from '../../utils/icons.js';
import { calculateChangeCents, formatCents } from '../../utils/money.js';
import { escapeHtml, normalizeText } from '../../utils/text.js';
import { ORDER_STATUS_LABELS } from '../../services/orderService.js';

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
 * Dispara download de um Blob no navegador de forma segura.
 * @param {string} filename
 * @param {Blob} blob
 */
function downloadBlob(filename, blob) {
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
 * Verifica se um lançamento de fiado é migração de saldo anterior (caderninho).
 * @param {any} entry
 * @returns {boolean}
 */
function isLegacyEntry(entry) {
  return Boolean(entry?.isLegacy || String(entry?.saleId || '').startsWith('legacy_'));
}

/**
 * Exibe mensagem de erro em elemento `.field__error` e rola suavemente para visibilidade.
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
 * Tela 3 — Controle de Fiado, Saldo Anterior, Recibos e Encomendas Agendadas.
 * @param {any} deps
 */
export function createDebtView(deps) {
  const { store, debtService, orderService, receiptService, shell, refreshAll } = deps;

  /**
   * Abre folha para enviar recibo de pagamento via WhatsApp (texto) ou Comprovante PNG.
   * @param {{
   *   customerName: string,
   *   customerPhone?: string,
   *   amountCents: number,
   *   remainingCents: number,
   *   method: 'CASH' | 'PIX',
   *   paidAt: string,
   *   note?: string
   * }} paymentInfo
   */
  function openPaymentReceiptSheet(paymentInfo) {
    const settings = store.state.settings || {};
    const receiptText = debtService.buildWhatsAppReceiptMessage({
      customerName: paymentInfo.customerName,
      amountCents: paymentInfo.amountCents,
      remainingCents: paymentInfo.remainingCents,
      method: paymentInfo.method,
      paidAt: paymentInfo.paidAt,
      sellerName: settings.sellerName || '',
    });
    const whatsappUrl = debtService.buildWhatsAppUrl(paymentInfo.customerPhone || '', receiptText);
    const methodLabel = paymentInfo.method === 'PIX' ? 'Pix' : 'Dinheiro';

    openBottomSheet({
      title: 'Enviar recibo de pagamento',
      bodyHtml: `
        <div class="card stack-sm" style="padding:12px;">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
            <strong>${escapeHtml(paymentInfo.customerName)}</strong>
            <span class="badge badge--neutral">${escapeHtml(methodLabel)}</span>
          </div>
          <div style="display:flex;justify-content:space-between;align-items:baseline;">
            <span style="font-size:0.88rem;color:var(--text-secondary);">Valor recebido</span>
            <strong class="tabular" style="font-size:1.25rem;color:var(--success-text);">${formatCents(paymentInfo.amountCents)}</strong>
          </div>
          <div style="font-size:0.84rem;color:var(--text-secondary);">
            ${
              paymentInfo.remainingCents === 0
                ? '<strong style="color:var(--success-text);">Conta totalmente quitada!</strong>'
                : `Saldo restante: <strong class="tabular" style="color:var(--warning-text);">${formatCents(paymentInfo.remainingCents)}</strong>`
            }
          </div>
        </div>

        <div class="stack-sm">
          <strong style="font-size:0.9rem;color:var(--text-secondary);">Recibo em texto</strong>
          <div style="display:grid;grid-template-columns:1fr auto;gap:8px;">
            <a href="${escapeHtml(whatsappUrl)}" target="_blank" rel="noopener noreferrer" class="btn btn--secondary" style="text-decoration:none;">
              ${ICONS.whatsapp} Enviar no WhatsApp
            </a>
            <button type="button" id="btn-copy-receipt-txt" class="btn btn--secondary" aria-label="Copiar texto do recibo">
              ${ICONS.copy}
            </button>
          </div>
        </div>

        ${
          receiptService
            ? `
          <div class="stack-sm">
            <strong style="font-size:0.9rem;color:var(--text-secondary);">Comprovante em imagem (PNG)</strong>
            <div id="pay-receipt-png-host" class="stack-sm">
              <p style="font-size:0.86rem;color:var(--text-muted);">Gerando imagem do comprovante...</p>
            </div>
          </div>
        `
            : ''
        }
      `,
      footerHtml: `<button type="button" class="btn btn--secondary btn--full" data-close-receipt>Fechar</button>`,
      onClose: () => {
        // Limpa referências ao fechar
      },
      onMount: ({ body, footer, close }) => {
        footer.querySelector('[data-close-receipt]')?.addEventListener('click', close);

        body.querySelector('#btn-copy-receipt-txt')?.addEventListener('click', async () => {
          const copied = await copyTextSafe(receiptText);
          shell.showToast({
            message: copied ? 'Recibo copiado! Cole no WhatsApp.' : 'Não foi possível copiar automaticamente.',
          });
        });

        const pngHost = /** @type {HTMLElement | null} */ (body.querySelector('#pay-receipt-png-host'));
        if (receiptService && pngHost) {
          receiptService
            .generatePaymentReceiptPng(paymentInfo, settings)
            .then((png) => {
              if (!pngHost.isConnected) return;
              const pngFile = new File([png.blob], png.filename, { type: 'image/png' });
              const canShareFile =
                typeof navigator.share === 'function' &&
                typeof navigator.canShare === 'function' &&
                navigator.canShare({ files: [pngFile] });

              pngHost.innerHTML = `
                <img class="receipt-preview-img" src="${escapeHtml(png.dataUrl)}" alt="Comprovante de pagamento de fiado" />
                <div style="display:grid;grid-template-columns:${canShareFile ? '1fr 1fr' : '1fr'};gap:8px;">
                  ${
                    canShareFile
                      ? `<button type="button" id="btn-share-pay-png" class="btn btn--primary btn--full">${ICONS.share} Compartilhar PNG</button>`
                      : ''
                  }
                  <button type="button" id="btn-dl-pay-png" class="btn btn--secondary btn--full">${ICONS.download} Baixar PNG</button>
                </div>
              `;

              const shareBtn = /** @type {HTMLButtonElement | null} */ (pngHost.querySelector('#btn-share-pay-png'));
              shareBtn?.addEventListener('click', async () => {
                if (shareBtn.disabled) return;
                shareBtn.disabled = true;
                try {
                  await navigator.share({
                    title: `Comprovante — ${paymentInfo.customerName}`,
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

              pngHost.querySelector('#btn-dl-pay-png')?.addEventListener('click', () => {
                try {
                  downloadBlob(png.filename, png.blob);
                  shell.showToast({ message: 'Comprovante PNG baixado!' });
                } catch (err) {
                  shell.showToast({
                    message: err instanceof Error ? err.message : 'Erro ao baixar comprovante.',
                    tone: 'danger',
                  });
                }
              });
            })
            .catch((err) => {
              if (!pngHost.isConnected) return;
              pngHost.innerHTML = `<p class="field__error" role="alert">${escapeHtml(
                err instanceof Error ? err.message : 'Não foi possível gerar o comprovante PNG.'
              )}</p>`;
            });
        }
      },
    });
  }

  /**
   * Abre Bottom Sheet para registrar recebimento total ou parcial (Dinheiro ou Pix) com troco opcional.
   * @param {any} group
   * @param {any | null} [specificEntry]
   */
  function openReceivePaymentSheet(group, specificEntry = null) {
    const maxCents = specificEntry ? specificEntry.remainingCents : group.totalRemainingCents;
    const settings = store.state.settings || {};
    const defaultMethod = settings.defaultPaymentMethod === 'PIX' ? 'PIX' : 'CASH';
    let isPartial = false;
    /** @type {'CASH' | 'PIX'} */
    let selectedMethod = defaultMethod;
    let partialCents = maxCents;
    /** @type {number | null} */
    let cashTenderedCents = null;
    let showChangeBox = false;
    let submitting = false;

    const subtitle = specificEntry
      ? isLegacyEntry(specificEntry)
        ? `Saldo anterior de ${formatDateBR(specificEntry.createdAt)}${specificEntry.saleNote ? ` (${specificEntry.saleNote})` : ''}`
        : `Compra de ${formatDateBR(specificEntry.createdAt)} (${(specificEntry.items || [])
            .map((i) => `${i.qty}x ${i.flavorNameSnapshot}`)
            .join(', ')})`
      : `${group.entries.length} ${group.entries.length === 1 ? 'lançamento em aberto' : 'lançamentos em aberto'} (abatimento do mais antigo ao mais novo)`;

    openBottomSheet({
      title: `Receber de ${group.customer.name}`,
      bodyHtml: `
        <div class="card stack-sm">
          <div style="display:flex;justify-content:space-between;align-items:center;">
            <span style="font-size:0.9rem;color:var(--text-secondary);">Saldo pendente</span>
            <strong class="tabular" style="font-size:1.35rem;color:var(--warning-text);">${formatCents(maxCents)}</strong>
          </div>
          <p style="font-size:0.84rem;color:var(--text-muted);">${escapeHtml(subtitle)}</p>
        </div>

        <div class="segmented" id="rec-mode-seg" role="tablist" aria-label="Tipo de recebimento">
          <button type="button" role="tab" aria-selected="true" class="segmented__btn segmented__btn--active" data-rec-mode="FULL">Quitar tudo</button>
          <button type="button" role="tab" aria-selected="false" class="segmented__btn" data-rec-mode="PARTIAL">Pagamento parcial</button>
        </div>

        <div id="rec-partial-box" class="field" hidden>
          <label class="field__label" for="rec-amount-input">Quanto o cliente pagou agora? (R$)</label>
          <input id="rec-amount-input" class="input input--lg" type="text" placeholder="Ex.: 10,00" enterkeyhint="done" />
          <span id="rec-remaining-hint" class="field__hint tabular"></span>
          <p id="rec-amount-error" class="field__error" role="alert" hidden></p>
        </div>

        <div class="field">
          <span class="field__label">Recebeu em:</span>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;" role="radiogroup" aria-label="Forma de recebimento">
            <button type="button" class="payment-btn ${selectedMethod === 'CASH' ? 'payment-btn--active-cash' : ''}" data-rec-method="CASH" aria-pressed="${selectedMethod === 'CASH' ? 'true' : 'false'}">
              ${ICONS.cash}
              <span>Dinheiro</span>
            </button>
            <button type="button" class="payment-btn ${selectedMethod === 'PIX' ? 'payment-btn--active-pix' : ''}" data-rec-method="PIX" aria-pressed="${selectedMethod === 'PIX' ? 'true' : 'false'}">
              ${ICONS.pix}
              <span>Pix</span>
            </button>
          </div>
        </div>

        <div id="rec-cash-extra" class="stack-sm" ${selectedMethod === 'CASH' ? '' : 'hidden'}>
          <button type="button" id="btn-toggle-rec-change" class="btn btn--secondary btn--sm" style="align-self:flex-start;">
            + Calcular troco (opcional)
          </button>
          <div id="rec-change-panel" class="stack-sm" hidden>
            <div class="field">
              <label class="field__label" for="rec-tendered-input">Dinheiro entregue pelo cliente (R$)</label>
              <input id="rec-tendered-input" class="input" type="text" placeholder="Ex.: 50,00" enterkeyhint="done" />
            </div>
            <div class="quick-chips-row">
              <button type="button" class="chip" id="btn-rec-exact">Valor exato</button>
              <button type="button" class="chip" data-rec-bill="1000">R$ 10</button>
              <button type="button" class="chip" data-rec-bill="2000">R$ 20</button>
              <button type="button" class="chip" data-rec-bill="5000">R$ 50</button>
              <button type="button" class="chip" data-rec-bill="10000">R$ 100</button>
            </div>
            <div id="rec-change-box" class="change-box" hidden></div>
          </div>
        </div>

        ${
          settings.pixKey
            ? `
          <div id="rec-pix-box" class="pix-copy-box" ${selectedMethod === 'PIX' ? '' : 'hidden'}>
            <div class="pix-copy-box__info">
              <span class="pix-copy-box__label">Sua Chave Pix</span>
              <span class="pix-copy-box__key">${escapeHtml(settings.pixKey)}</span>
            </div>
            <button type="button" id="btn-rec-copy-pix" class="btn btn--secondary btn--sm pix-copy-box__btn">
              ${ICONS.copy} Copiar
            </button>
          </div>
        `
            : ''
        }

        <div class="field">
          <label class="field__label" for="rec-note">Observação (opcional)</label>
          <input id="rec-note" class="input" type="text" placeholder="Ex.: Pagou metade hoje" maxlength="80" autocapitalize="sentences" />
        </div>

        <p id="rec-error" class="field__error" role="alert" hidden></p>
      `,
      footerHtml: `
        <button type="button" id="btn-confirm-receive" class="btn btn--success btn--full">Confirmar Recebimento</button>
      `,
      onMount: ({ body, footer, close }) => {
        const partialBox = /** @type {HTMLElement} */ (body.querySelector('#rec-partial-box'));
        const amountInput = /** @type {HTMLInputElement} */ (body.querySelector('#rec-amount-input'));
        const remainingHint = /** @type {HTMLElement} */ (body.querySelector('#rec-remaining-hint'));
        const amountErrEl = /** @type {HTMLElement} */ (body.querySelector('#rec-amount-error'));
        const cashExtra = /** @type {HTMLElement} */ (body.querySelector('#rec-cash-extra'));
        const toggleChangeBtn = /** @type {HTMLButtonElement} */ (body.querySelector('#btn-toggle-rec-change'));
        const changePanel = /** @type {HTMLElement} */ (body.querySelector('#rec-change-panel'));
        const tenderedInput = /** @type {HTMLInputElement} */ (body.querySelector('#rec-tendered-input'));
        const changeBox = /** @type {HTMLElement} */ (body.querySelector('#rec-change-box'));
        const pixBox = /** @type {HTMLElement | null} */ (body.querySelector('#rec-pix-box'));
        const noteInput = /** @type {HTMLInputElement} */ (body.querySelector('#rec-note'));
        const errEl = /** @type {HTMLElement} */ (body.querySelector('#rec-error'));
        const confirmBtn = /** @type {HTMLButtonElement} */ (footer.querySelector('#btn-confirm-receive'));

        const getEffectiveAmount = () => (isPartial ? partialCents : maxCents);

        const updateChangePreview = () => {
          if (selectedMethod !== 'CASH' || !showChangeBox || cashTenderedCents === null) {
            changeBox.hidden = true;
            return;
          }
          const target = getEffectiveAmount();
          if (!target || target <= 0) {
            changeBox.hidden = true;
            return;
          }
          const diff = calculateChangeCents(target, cashTenderedCents);
          changeBox.hidden = false;
          if (diff < 0) {
            changeBox.className = 'change-box change-box--short';
            changeBox.innerHTML = `<span>Ainda falta</span><span class="tabular">${formatCents(Math.abs(diff))}</span>`;
          } else {
            changeBox.className = 'change-box';
            changeBox.innerHTML = `<span>Troco a devolver</span><span class="tabular">${formatCents(diff)}</span>`;
          }
        };

        const updatePartialValidation = () => {
          if (!isPartial) {
            amountInput.classList.remove('input--error');
            amountErrEl.hidden = true;
            return;
          }
          if (!partialCents || partialCents <= 0) {
            remainingHint.textContent = '';
            amountInput.classList.remove('input--error');
            amountErrEl.hidden = true;
            updateChangePreview();
            return;
          }
          const rest = maxCents - partialCents;
          if (rest < 0) {
            remainingHint.textContent = '';
            amountInput.classList.add('input--error');
            amountErrEl.textContent = `Valor maior que o saldo pendente (${formatCents(maxCents)}).`;
            amountErrEl.hidden = false;
          } else {
            amountInput.classList.remove('input--error');
            amountErrEl.hidden = true;
            remainingHint.textContent =
              rest === 0 ? 'Vai quitar todo o saldo pendente!' : `Vai ficar em aberto: ${formatCents(rest)}`;
          }
          updateChangePreview();
        };

        const amountCtrl = bindCurrencyInput(amountInput, {
          onChangeCents: (cents) => {
            partialCents = cents || 0;
            updatePartialValidation();
          },
        });

        const tenderedCtrl = bindCurrencyInput(tenderedInput, {
          onChangeCents: (cents) => {
            cashTenderedCents = cents;
            updateChangePreview();
          },
        });

        for (const btn of Array.from(body.querySelectorAll('[data-rec-mode]'))) {
          btn.addEventListener('click', () => {
            isPartial = btn.getAttribute('data-rec-mode') === 'PARTIAL';
            for (const b of Array.from(body.querySelectorAll('[data-rec-mode]'))) {
              const active = b === btn;
              b.classList.toggle('segmented__btn--active', active);
              b.setAttribute('aria-selected', active ? 'true' : 'false');
            }
            partialBox.hidden = !isPartial;
            errEl.hidden = true;
            amountErrEl.hidden = true;
            amountInput.classList.remove('input--error');

            if (isPartial) {
              amountCtrl.setCents(null);
              partialCents = 0;
              remainingHint.textContent = '';
              setTimeout(() => amountInput.focus(), 40);
            } else {
              partialCents = maxCents;
            }
            updateChangePreview();
          });
        }

        for (const btn of Array.from(body.querySelectorAll('[data-rec-method]'))) {
          btn.addEventListener('click', () => {
            selectedMethod = /** @type {'CASH' | 'PIX'} */ (btn.getAttribute('data-rec-method'));
            for (const b of Array.from(body.querySelectorAll('[data-rec-method]'))) {
              const m = b.getAttribute('data-rec-method');
              const isSelected = m === selectedMethod;
              b.className = 'payment-btn';
              b.setAttribute('aria-pressed', isSelected ? 'true' : 'false');
              if (isSelected) {
                b.classList.add(m === 'CASH' ? 'payment-btn--active-cash' : 'payment-btn--active-pix');
              }
            }
            cashExtra.hidden = selectedMethod !== 'CASH';
            if (pixBox) pixBox.hidden = selectedMethod !== 'PIX';
            updateChangePreview();
          });
        }

        toggleChangeBtn.addEventListener('click', () => {
          showChangeBox = !showChangeBox;
          changePanel.hidden = !showChangeBox;
          toggleChangeBtn.textContent = showChangeBox ? '− Ocultar troco' : '+ Calcular troco (opcional)';
          if (!showChangeBox) {
            tenderedCtrl.setCents(null);
            cashTenderedCents = null;
          }
          updateChangePreview();
        });

        body.querySelector('#btn-rec-exact')?.addEventListener('click', () => {
          const target = getEffectiveAmount();
          if (target > 0) {
            tenderedCtrl.setCents(target);
            cashTenderedCents = target;
            updateChangePreview();
          }
        });

        for (const billBtn of Array.from(body.querySelectorAll('[data-rec-bill]'))) {
          billBtn.addEventListener('click', () => {
            const bill = Number.parseInt(billBtn.getAttribute('data-rec-bill') || '0', 10);
            if (bill > 0) {
              tenderedCtrl.setCents(bill);
              cashTenderedCents = bill;
              updateChangePreview();
            }
          });
        }

        body.querySelector('#btn-rec-copy-pix')?.addEventListener('click', async () => {
          if (!settings.pixKey) return;
          const copied = await copyTextSafe(settings.pixKey);
          shell.showToast({
            message: copied ? 'Chave Pix copiada!' : 'Não foi possível copiar a chave Pix.',
          });
        });

        confirmBtn.addEventListener('click', async () => {
          if (submitting || confirmBtn.disabled) return;
          errEl.hidden = true;
          const amountToPay = getEffectiveAmount();

          if (!amountToPay || amountToPay <= 0) {
            if (isPartial) {
              amountInput.classList.add('input--error');
              showInlineError(amountErrEl, 'Informe quanto o cliente pagou agora.');
              amountInput.focus();
            } else {
              showInlineError(errEl, 'Informe quanto o cliente pagou agora.');
            }
            return;
          }

          if (amountToPay > maxCents) {
            amountInput.classList.add('input--error');
            showInlineError(amountErrEl, `O valor excede o saldo devido (${formatCents(maxCents)}).`);
            return;
          }

          if (
            selectedMethod === 'CASH' &&
            showChangeBox &&
            cashTenderedCents !== null &&
            cashTenderedCents < amountToPay
          ) {
            showInlineError(
              errEl,
              `O valor entregue (${formatCents(cashTenderedCents)}) é menor que o pagamento (${formatCents(amountToPay)}).`
            );
            return;
          }

          submitting = true;
          confirmBtn.disabled = true;
          confirmBtn.textContent = 'Registrando...';

          try {
            const paidAt = new Date().toISOString();
            const res = await debtService.registerCustomerPayment({
              customerId: group.customer.id,
              amountCents: amountToPay,
              method: selectedMethod,
              note: noteInput.value,
              debtId: specificEntry ? specificEntry.id : null,
              paidAt,
            });

            vibrate([15, 25, 15], settings.hapticsEnabled);
            close();
            await refreshAll();

            const msg =
              res.remainingCustomerBalanceCents === 0
                ? `${group.customer.name} quitou tudo (${formatCents(amountToPay)})!`
                : `Recebido ${formatCents(amountToPay)} de ${group.customer.name}. Restam ${formatCents(res.remainingCustomerBalanceCents)}.`;

            const receiptPayload = {
              customerName: group.customer.name,
              customerPhone: group.customer.phone || '',
              amountCents: amountToPay,
              remainingCents: res.remainingCustomerBalanceCents,
              method: selectedMethod,
              paidAt,
              note: noteInput.value.trim(),
            };

            shell.showToast({
              message: msg,
              actionLabel: 'Enviar recibo',
              durationMs: 7500,
              onAction: () => openPaymentReceiptSheet(receiptPayload),
            });
          } catch (err) {
            submitting = false;
            confirmBtn.disabled = false;
            confirmBtn.textContent = 'Confirmar Recebimento';
            showInlineError(
              errEl,
              err instanceof Error ? err.message : 'Não foi possível registrar o recebimento.'
            );
          }
        });
      },
    });
  }

  /**
   * Abre Bottom Sheet para cadastrar saldo anterior do caderninho (sem mexer em estoque ou vendas de hoje).
   */
  async function openLegacyDebtSheet() {
    /** @type {Array<any>} */
    let customers = [];
    try {
      customers = await debtService.listCustomers();
    } catch {
      customers = [];
    }

    openBottomSheet({
      title: 'Lançar saldo anterior',
      bodyHtml: `
        <div class="alert-box alert-box--info">
          <span>Use esta opção para trazer dívidas antigas do caderninho sem alterar seu estoque nem o total vendido hoje.</span>
        </div>

        <form id="legacy-debt-form" class="stack-md">
          <div class="field">
            <label class="field__label" for="leg-name">Nome do cliente (obrigatório)</label>
            <input id="leg-name" class="input" type="text" placeholder="Ex.: Dona Rosa" required maxlength="80" autocomplete="off" autocapitalize="words" enterkeyhint="next" />
            <div id="leg-cust-suggestions" class="autocomplete-list" hidden></div>
          </div>

          <div class="field">
            <label class="field__label" for="leg-amount">Valor em aberto (R$)</label>
            <input id="leg-amount" class="input input--lg" type="text" placeholder="Ex.: 18,00" required enterkeyhint="next" />
            <p id="leg-amount-error" class="field__error" role="alert" hidden></p>
          </div>

          <div class="field">
            <label class="field__label" for="leg-phone">WhatsApp (opcional)</label>
            <input id="leg-phone" class="input" type="tel" inputmode="tel" placeholder="(11) 99999-9999" enterkeyhint="next" />
          </div>

          <div class="field">
            <label class="field__label" for="leg-due-date">Data combinada (opcional)</label>
            <input id="leg-due-date" class="input" type="date" />
            <div class="quick-chips-row">
              <button type="button" class="chip" data-leg-date="friday">Sexta</button>
              <button type="button" class="chip" data-leg-date="7d">+7d</button>
              <button type="button" class="chip" data-leg-date="day5">Dia 5</button>
            </div>
          </div>

          <div class="field">
            <label class="field__label" for="leg-note">Observação (opcional)</label>
            <input id="leg-note" class="input" type="text" placeholder="Ex.: Caderninho da semana passada" maxlength="100" autocapitalize="sentences" enterkeyhint="done" />
          </div>

          <p id="leg-error" class="field__error" role="alert" hidden></p>
        </form>
      `,
      footerHtml: `
        <button type="submit" form="legacy-debt-form" id="btn-save-legacy" class="btn btn--primary btn--full">Salvar Saldo Anterior</button>
      `,
      onMount: ({ body, footer, close }) => {
        const form = /** @type {HTMLFormElement} */ (body.querySelector('#legacy-debt-form'));
        const nameInput = /** @type {HTMLInputElement} */ (body.querySelector('#leg-name'));
        const suggestionsEl = /** @type {HTMLElement} */ (body.querySelector('#leg-cust-suggestions'));
        const amountInput = /** @type {HTMLInputElement} */ (body.querySelector('#leg-amount'));
        const amountErrEl = /** @type {HTMLElement} */ (body.querySelector('#leg-amount-error'));
        const phoneInput = /** @type {HTMLInputElement} */ (body.querySelector('#leg-phone'));
        const dueDateInput = /** @type {HTMLInputElement} */ (body.querySelector('#leg-due-date'));
        const noteInput = /** @type {HTMLInputElement} */ (body.querySelector('#leg-note'));
        const errEl = /** @type {HTMLElement} */ (body.querySelector('#leg-error'));
        const submitBtn = /** @type {HTMLButtonElement} */ (footer.querySelector('#btn-save-legacy'));

        let saving = false;

        const amountCtrl = bindCurrencyInput(amountInput, {
          onChangeCents: (cents) => {
            if (cents && cents > 0) {
              amountInput.classList.remove('input--error');
              amountErrEl.hidden = true;
            }
          },
        });

        const renderSuggestions = (query) => {
          const norm = normalizeText(query);
          if (!norm || customers.length === 0) {
            suggestionsEl.hidden = true;
            suggestionsEl.innerHTML = '';
            return;
          }
          const matches = customers.filter((c) => c.normalizedName.includes(norm)).slice(0, 5);
          if (matches.length === 0) {
            suggestionsEl.hidden = true;
            suggestionsEl.innerHTML = '';
            return;
          }
          suggestionsEl.hidden = false;
          suggestionsEl.innerHTML = matches
            .map(
              (c) => `
              <button type="button" class="autocomplete-item" data-pick-cust="${escapeHtml(c.id)}">
                <span><strong>${escapeHtml(c.name)}</strong></span>
                <span style="font-size:0.82rem;color:var(--text-muted);">${c.phone ? escapeHtml(c.phone) : 'Sem telefone'}</span>
              </button>
            `
            )
            .join('');
        };

        nameInput.addEventListener('input', () => {
          renderSuggestions(nameInput.value);
        });

        suggestionsEl.addEventListener('click', (e) => {
          const target = /** @type {Element | null} */ (e.target);
          const btn = target?.closest('[data-pick-cust]');
          if (!btn) return;
          const id = btn.getAttribute('data-pick-cust');
          const picked = customers.find((c) => c.id === id);
          if (!picked) return;
          nameInput.value = picked.name;
          if (picked.phone && !phoneInput.value) {
            phoneInput.value = picked.phone;
          }
          suggestionsEl.hidden = true;
        });

        for (const chip of Array.from(body.querySelectorAll('[data-leg-date]'))) {
          chip.addEventListener('click', () => {
            const type = chip.getAttribute('data-leg-date');
            if (type === 'friday') dueDateInput.value = getNextWeekdayDate(5);
            else if (type === '7d') dueDateInput.value = addDaysToLocalKey(7);
            else if (type === 'day5') dueDateInput.value = getNextDayOfMonthKey(5);
          });
        }

        form.addEventListener('submit', async (e) => {
          e.preventDefault();
          if (saving || submitBtn.disabled) return;
          errEl.hidden = true;
          amountErrEl.hidden = true;
          amountInput.classList.remove('input--error');

          const amountCents = amountCtrl.getCents();
          if (!amountCents || amountCents <= 0) {
            amountInput.classList.add('input--error');
            showInlineError(amountErrEl, 'Informe um valor maior que zero para o saldo anterior.');
            amountInput.focus();
            return;
          }

          saving = true;
          submitBtn.disabled = true;
          submitBtn.textContent = 'Salvando...';

          try {
            const res = await debtService.createLegacyDebt({
              customerName: nameInput.value,
              customerPhone: phoneInput.value,
              amountCents,
              dueDate: dueDateInput.value || null,
              note: noteInput.value,
            });
            vibrate(14, store.state.settings.hapticsEnabled);
            close();
            await refreshAll();
            shell.showToast({
              message: `Saldo anterior de ${res.customer.name} salvo (${formatCents(amountCents)}).`,
            });
          } catch (err) {
            saving = false;
            submitBtn.disabled = false;
            submitBtn.textContent = 'Salvar Saldo Anterior';
            showInlineError(
              errEl,
              err instanceof Error ? err.message : 'Não foi possível salvar o saldo anterior.'
            );
          }
        });
      },
    });
  }

  /**
   * Abre Bottom Sheet para editar telefone e referência do cliente.
   * @param {any} customer
   */
  function openEditCustomerSheet(customer) {
    openBottomSheet({
      title: 'Contato do cliente',
      bodyHtml: `
        <form id="edit-customer-form" class="stack-md">
          <div class="field">
            <label class="field__label" for="ec-name">Nome</label>
            <input id="ec-name" class="input" type="text" value="${escapeHtml(customer.name)}" required maxlength="80" autocapitalize="words" />
          </div>
          <div class="field">
            <label class="field__label" for="ec-phone">WhatsApp (opcional)</label>
            <input id="ec-phone" class="input" type="tel" inputmode="tel" value="${escapeHtml(customer.phone || '')}" placeholder="(11) 99999-9999" />
          </div>
          <div class="field">
            <label class="field__label" for="ec-note">Referência rápida (opcional)</label>
            <input id="ec-note" class="input" type="text" value="${escapeHtml(customer.note || '')}" placeholder="Ex.: Vizinha do portão verde" maxlength="100" autocapitalize="sentences" />
          </div>
          <p id="ec-error" class="field__error" role="alert" hidden></p>
        </form>
      `,
      footerHtml: `
        <button type="submit" form="edit-customer-form" id="btn-save-edit-cust" class="btn btn--primary btn--full">Salvar Contato</button>
      `,
      onMount: ({ body, footer, close }) => {
        const form = /** @type {HTMLFormElement} */ (body.querySelector('#edit-customer-form'));
        const nameInput = /** @type {HTMLInputElement} */ (body.querySelector('#ec-name'));
        const phoneInput = /** @type {HTMLInputElement} */ (body.querySelector('#ec-phone'));
        const noteInput = /** @type {HTMLInputElement} */ (body.querySelector('#ec-note'));
        const errEl = /** @type {HTMLElement} */ (body.querySelector('#ec-error'));
        const submitBtn = /** @type {HTMLButtonElement} */ (footer.querySelector('#btn-save-edit-cust'));
        let saving = false;

        form.addEventListener('submit', async (e) => {
          e.preventDefault();
          if (saving || submitBtn.disabled) return;
          errEl.hidden = true;
          saving = true;
          submitBtn.disabled = true;
          submitBtn.textContent = 'Salvando...';

          try {
            await debtService.updateCustomer(customer.id, {
              name: nameInput.value,
              phone: phoneInput.value,
              note: noteInput.value,
            });
            close();
            await refreshAll();
            shell.showToast({ message: 'Dados do cliente atualizados.' });
          } catch (err) {
            saving = false;
            submitBtn.disabled = false;
            submitBtn.textContent = 'Salvar Contato';
            showInlineError(errEl, err instanceof Error ? err.message : 'Erro ao atualizar cliente.');
          }
        });
      },
    });
  }

  /**
   * Abre detalhes consolidados do cliente devedor (compras, saldo anterior, parcelas pagas e WhatsApp).
   * @param {any} group
   */
  function openCustomerDetailSheet(group) {
    const settings = store.state.settings || {};
    const whatsappMsg = debtService.buildWhatsAppDebtMessage(group, {
      sellerName: settings.sellerName || '',
      pixKey: settings.pixKey || '',
    });
    const whatsappUrl = debtService.buildWhatsAppUrl(group.customer.phone, whatsappMsg);

    const entriesHtml = group.entries
      .map((entry) => {
        const legacy = isLegacyEntry(entry);
        const itemsHtml = legacy
          ? 'Saldo anterior (caderninho)'
          : (entry.items || [])
              .map((it) => `${it.qty}x ${escapeHtml(it.flavorNameSnapshot)} (${formatCents(it.lineTotalCents)})`)
              .join(', ') || 'Sacolés';

        const paymentsList = Array.isArray(entry.payments) ? entry.payments : [];
        const paymentsHtml =
          paymentsList.length > 0
            ? `
              <div style="margin-top:4px;padding-top:6px;border-top:1px dashed var(--border-subtle);display:flex;flex-direction:column;gap:4px;">
                <span style="font-size:0.78rem;font-weight:700;color:var(--text-muted);">Parcelas recebidas:</span>
                ${paymentsList
                  .map((p) => {
                    const pMethod = p.method === 'PIX' ? 'Pix' : 'Dinheiro';
                    return `
                      <div style="display:flex;justify-content:space-between;gap:8px;font-size:0.8rem;color:var(--text-secondary);">
                        <span>${escapeHtml(formatDateTimeBR(p.paidAt))} · ${escapeHtml(pMethod)}${p.note ? ` (${escapeHtml(p.note)})` : ''}</span>
                        <strong class="tabular" style="color:var(--success-text);">+${formatCents(p.amountCents)}</strong>
                      </div>
                    `;
                  })
                  .join('')}
              </div>
            `
            : '';

        return `
          <div class="card stack-sm" style="padding:12px;">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
              <strong>${escapeHtml(formatDateTimeBR(entry.createdAt))}</strong>
              <div style="display:flex;gap:6px;align-items:center;">
                ${legacy ? '<span class="badge badge--neutral">Saldo anterior</span>' : ''}
                ${entry.isOverdue ? '<span class="badge badge--danger">Vencido</span>' : ''}
              </div>
            </div>
            <div style="font-size:0.92rem;color:var(--text-secondary);">${itemsHtml}</div>
            ${
              entry.saleNote
                ? `<div style="font-size:0.82rem;color:var(--text-muted);">Obs.: ${escapeHtml(entry.saleNote)}</div>`
                : ''
            }
            ${
              entry.dueDate
                ? `<div style="font-size:0.82rem;color:var(--text-muted);">Combinado para: ${escapeHtml(formatDateBR(entry.dueDate))}</div>`
                : ''
            }
            ${paymentsHtml}
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-top:4px;">
              <div style="font-size:0.88rem;">
                ${
                  entry.paidAmountCents > 0
                    ? `<span style="color:var(--success-text);font-weight:700;">Pago ${formatCents(entry.paidAmountCents)}</span> · `
                    : ''
                }
                <strong class="tabular" style="color:var(--warning-text);">Falta ${formatCents(entry.remainingCents)}</strong>
              </div>
              ${
                group.entries.length > 1
                  ? `<button type="button" class="btn btn--secondary btn--sm" data-pay-entry="${escapeHtml(entry.id)}">Receber esta</button>`
                  : ''
              }
            </div>
          </div>
        `;
      })
      .join('');

    openBottomSheet({
      title: group.customer.name,
      bodyHtml: `
        <div class="debt-hero">
          <div>
            <div class="debt-hero__label">Total em aberto</div>
            <div class="debt-hero__amount tabular">${formatCents(group.totalRemainingCents)}</div>
          </div>
          <button type="button" id="btn-edit-cust-contact" class="btn btn--secondary btn--sm">
            ${ICONS.edit} Contato
          </button>
        </div>

        ${
          group.customer.note || group.customer.phone
            ? `<p style="font-size:0.86rem;color:var(--text-secondary);">
                ${group.customer.phone ? `Tel.: ${escapeHtml(group.customer.phone)}` : ''}
                ${group.customer.phone && group.customer.note ? ' · ' : ''}
                ${group.customer.note ? escapeHtml(group.customer.note) : ''}
              </p>`
            : ''
        }

        <div class="stack-sm">
          <strong style="font-size:0.9rem;color:var(--text-secondary);">Lançamentos pendentes</strong>
          ${entriesHtml}
        </div>

        <div style="display:grid;grid-template-columns:1fr auto;gap:8px;">
          <a href="${escapeHtml(whatsappUrl)}" target="_blank" rel="noopener noreferrer" class="btn btn--secondary" style="text-decoration:none;">
            ${ICONS.whatsapp} Enviar resumo no WhatsApp
          </a>
          <button type="button" id="btn-copy-wa" class="btn btn--secondary" aria-label="Copiar texto do resumo">
            ${ICONS.copy}
          </button>
        </div>
      `,
      footerHtml: `
        <button type="button" id="btn-receive-all-cust" class="btn btn--success btn--full">Receber / Quitar</button>
      `,
      onMount: ({ body, footer }) => {
        footer.querySelector('#btn-receive-all-cust')?.addEventListener('click', () => {
          openReceivePaymentSheet(group, null);
        });

        body.querySelector('#btn-edit-cust-contact')?.addEventListener('click', () => {
          openEditCustomerSheet(group.customer);
        });

        body.querySelector('#btn-copy-wa')?.addEventListener('click', async () => {
          const copied = await copyTextSafe(whatsappMsg);
          shell.showToast({
            message: copied ? 'Mensagem copiada! Cole no WhatsApp.' : 'Não foi possível copiar automaticamente.',
          });
        });

        for (const btn of Array.from(body.querySelectorAll('[data-pay-entry]'))) {
          btn.addEventListener('click', () => {
            const entryId = btn.getAttribute('data-pay-entry');
            const entry = group.entries.find((e) => e.id === entryId);
            if (entry) {
              openReceivePaymentSheet(group, entry);
            }
          });
        }
      },
    });
  }

  /**
   * Abre folha para cadastrar uma nova encomenda agendada / reserva de festa.
   */
  function openCreateOrderSheet() {
    if (!orderService) return;
    const defaultDate = addDaysToLocalKey(1);

    openBottomSheet({
      title: 'Nova Encomenda Agendada',
      bodyHtml: `
        <form id="create-order-form" class="stack-md">
          <div class="field">
            <label class="field__label" for="ord-name">Nome do cliente (obrigatório)</label>
            <input id="ord-name" class="input" type="text" placeholder="Ex.: Festa da Juliana" required maxlength="80" autocapitalize="words" enterkeyhint="next" />
          </div>

          <div class="field">
            <label class="field__label" for="ord-phone">WhatsApp (opcional)</label>
            <input id="ord-phone" class="input" type="tel" inputmode="tel" placeholder="(11) 99999-9999" enterkeyhint="next" />
          </div>

          <div class="field">
            <label class="field__label" for="ord-date">Data de entrega</label>
            <input id="ord-date" class="input" type="date" value="${escapeHtml(defaultDate)}" required />
            <div class="quick-chips-row">
              <button type="button" class="chip" data-ord-date="tomorrow">Amanhã</button>
              <button type="button" class="chip" data-ord-date="friday">Sexta</button>
              <button type="button" class="chip" data-ord-date="7d">+7d</button>
            </div>
          </div>

          <div class="field">
            <label class="field__label" for="ord-desc">Sabores e quantidades do pedido</label>
            <textarea id="ord-desc" class="textarea" rows="2" placeholder="Ex.: 20 Morango, 15 Maracujá, 15 Ninho" required maxlength="240"></textarea>
          </div>

          <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;">
            <div class="field">
              <label class="field__label" for="ord-total">Valor total (R$)</label>
              <input id="ord-total" class="input" type="text" placeholder="150,00" required />
            </div>
            <div class="field">
              <label class="field__label" for="ord-deposit">Sinal pago (R$)</label>
              <input id="ord-deposit" class="input" type="text" placeholder="0,00" />
            </div>
          </div>

          <div class="field">
            <label class="field__label" for="ord-note">Observação (opcional)</label>
            <input id="ord-note" class="input" type="text" placeholder="Ex.: Retirar às 15h no portão" maxlength="120" autocapitalize="sentences" />
          </div>

          <p id="ord-error" class="field__error" role="alert" hidden></p>
        </form>
      `,
      footerHtml: `
        <button type="submit" form="create-order-form" id="btn-save-order" class="btn btn--primary btn--full">Salvar Encomenda</button>
        <button type="button" id="btn-back-orders" class="btn btn--secondary btn--full">Voltar para Encomendas</button>
      `,
      onMount: ({ body, footer, close }) => {
        const form = /** @type {HTMLFormElement} */ (body.querySelector('#create-order-form'));
        const nameInput = /** @type {HTMLInputElement} */ (body.querySelector('#ord-name'));
        const phoneInput = /** @type {HTMLInputElement} */ (body.querySelector('#ord-phone'));
        const dateInput = /** @type {HTMLInputElement} */ (body.querySelector('#ord-date'));
        const descInput = /** @type {HTMLTextAreaElement} */ (body.querySelector('#ord-desc'));
        const totalInput = /** @type {HTMLInputElement} */ (body.querySelector('#ord-total'));
        const depositInput = /** @type {HTMLInputElement} */ (body.querySelector('#ord-deposit'));
        const noteInput = /** @type {HTMLInputElement} */ (body.querySelector('#ord-note'));
        const errEl = /** @type {HTMLElement} */ (body.querySelector('#ord-error'));
        const saveBtn = /** @type {HTMLButtonElement} */ (footer.querySelector('#btn-save-order'));

        const totalCtrl = bindCurrencyInput(totalInput);
        const depositCtrl = bindCurrencyInput(depositInput, { initialCents: 0 });
        let saving = false;

        for (const chip of Array.from(body.querySelectorAll('[data-ord-date]'))) {
          chip.addEventListener('click', () => {
            const k = chip.getAttribute('data-ord-date');
            if (k === 'tomorrow') dateInput.value = addDaysToLocalKey(1);
            else if (k === 'friday') dateInput.value = getNextWeekdayDate(5);
            else if (k === '7d') dateInput.value = addDaysToLocalKey(7);
          });
        }

        footer.querySelector('#btn-back-orders')?.addEventListener('click', () => {
          openOrdersSheet();
        });

        form.addEventListener('submit', async (e) => {
          e.preventDefault();
          if (saving || saveBtn.disabled) return;
          errEl.hidden = true;
          totalInput.classList.remove('input--error');

          const totalCents = totalCtrl.getCents();
          const depositCents = depositCtrl.getCents() ?? 0;

          if (!totalCents || totalCents <= 0) {
            totalInput.classList.add('input--error');
            showInlineError(errEl, 'Informe um valor total maior que zero para a encomenda.');
            totalInput.focus();
            return;
          }

          saving = true;
          saveBtn.disabled = true;
          saveBtn.textContent = 'Salvando...';

          try {
            await orderService.createOrder({
              customerName: nameInput.value,
              customerPhone: phoneInput.value,
              deliveryDate: dateInput.value,
              customDescription: descInput.value,
              totalCents,
              depositCents,
              note: noteInput.value,
            });
            vibrate(14, store.state.settings.hapticsEnabled);
            await refreshAll();
            shell.showToast({ message: 'Encomenda agendada com sucesso!' });
            openOrdersSheet();
          } catch (err) {
            saving = false;
            saveBtn.disabled = false;
            saveBtn.textContent = 'Salvar Encomenda';
            showInlineError(errEl, err instanceof Error ? err.message : 'Erro ao salvar encomenda.');
          }
        });
      },
    });
  }

  /**
   * Abre folha de Encomendas Agendadas (reservas futuras e sinal pendente).
   */
  async function openOrdersSheet() {
    if (!orderService) return;
    /** @type {Array<any>} */
    let orders = [];
    try {
      orders = await orderService.listOrders({ status: 'ALL' });
    } catch (err) {
      shell.showToast({
        message: err instanceof Error ? err.message : 'Não foi possível carregar as encomendas.',
        tone: 'danger',
      });
      return;
    }

    /** @type {'ACTIVE' | 'ALL'} */
    let filterMode = 'ACTIVE';

    const renderOrdersHtml = () => {
      const visible =
        filterMode === 'ACTIVE'
          ? orders.filter((o) => o.status === 'PENDING' || o.status === 'READY')
          : orders;

      if (visible.length === 0) {
        return `
          <div class="empty-state">
            <div class="empty-state__art">${ILLUSTRATIONS.partyOrder}</div>
            <div class="empty-state__title">${
              filterMode === 'ACTIVE' ? 'Nenhuma encomenda pendente' : 'Nenhuma encomenda registrada'
            }</div>
            <p class="empty-state__desc">Agende pedidos para festas e entregas futuras com controle de sinal sem misturar com o freezer de hoje.</p>
          </div>
        `;
      }

      return `
        <div class="stack-sm">
          ${visible
            .map((o) => {
              const itemsText =
                (o.items || []).length > 0
                  ? o.items.map((it) => `${it.qty}x ${it.flavorName}`).join(', ')
                  : o.customDescription || 'Encomenda';
              const remaining = Math.max(0, (o.totalCents || 0) - (o.depositCents || 0));
              const badgeCls =
                o.status === 'READY'
                  ? 'badge--primary'
                  : o.status === 'DELIVERED'
                    ? 'badge--success'
                    : o.status === 'CANCELLED'
                      ? 'badge--neutral'
                      : 'badge--warning';

              const waLink = o.customerPhone
                ? debtService.buildWhatsAppUrl(
                    o.customerPhone,
                    `Olá, ${String(o.customerName || '').split(' ')[0]}! Sobre sua encomenda de sacolés para ${formatDateBR(o.deliveryDate)}: ${itemsText}.`
                  )
                : '';

              return `
                <div class="order-card">
                  <div class="order-card__top">
                    <div class="order-card__title">
                      <span class="order-card__customer">${escapeHtml(o.customerName)}</span>
                      <span class="order-card__date">${ICONS.calendar} Entrega: ${escapeHtml(formatDateBR(o.deliveryDate))}</span>
                    </div>
                    <span class="badge ${badgeCls}">${escapeHtml(ORDER_STATUS_LABELS[o.status] || o.status)}</span>
                  </div>
                  <div class="order-card__items">${escapeHtml(itemsText)}</div>
                  ${o.note ? `<div style="font-size:0.8rem;color:var(--text-muted);">Obs.: ${escapeHtml(o.note)}</div>` : ''}
                  <div class="order-card__footer">
                    <div>
                      <div class="order-card__total tabular">${formatCents(o.totalCents)}</div>
                      <div style="font-size:0.78rem;color:var(--text-secondary);">
                        ${
                          o.depositCents > 0
                            ? `Sinal: ${formatCents(o.depositCents)} · Falta ${formatCents(remaining)}`
                            : `Falta receber: ${formatCents(remaining)}`
                        }
                      </div>
                    </div>
                    <div class="order-card__actions">
                      ${
                        o.status === 'PENDING'
                          ? `<button type="button" class="btn btn--primary btn--sm" data-order-set="${escapeHtml(o.id)}" data-order-next="READY">Pronta</button>`
                          : ''
                      }
                      ${
                        o.status === 'READY'
                          ? `<button type="button" class="btn btn--success btn--sm" data-order-set="${escapeHtml(o.id)}" data-order-next="DELIVERED">Entregue</button>`
                          : ''
                      }
                      ${
                        waLink
                          ? `<a href="${escapeHtml(waLink)}" target="_blank" rel="noopener noreferrer" class="btn btn--secondary btn--sm" style="text-decoration:none;" aria-label="WhatsApp de ${escapeHtml(o.customerName)}">${ICONS.whatsapp}</a>`
                          : ''
                      }
                      ${
                        o.status === 'PENDING' || o.status === 'READY'
                          ? `<button type="button" class="btn btn--secondary btn--sm" data-order-set="${escapeHtml(o.id)}" data-order-next="CANCELLED">Cancelar</button>`
                          : ''
                      }
                      <button type="button" class="btn btn--danger-outline btn--sm" data-order-del="${escapeHtml(o.id)}" aria-label="Excluir encomenda de ${escapeHtml(o.customerName)}">${ICONS.trash}</button>
                    </div>
                  </div>
                </div>
              `;
            })
            .join('')}
        </div>
      `;
    };

    const activeOrders = orders.filter((o) => o.status === 'PENDING' || o.status === 'READY');
    const pendingBalanceCents = activeOrders.reduce(
      (sum, o) => sum + Math.max(0, (o.totalCents || 0) - (o.depositCents || 0)),
      0
    );

    openBottomSheet({
      title: 'Encomendas Agendadas',
      bodyHtml: `
        ${
          activeOrders.length > 0
            ? `
          <div class="alert-box alert-box--info">
            <span><strong>${activeOrders.length}</strong> ${activeOrders.length === 1 ? 'encomenda ativa' : 'encomendas ativas'} · Saldo restante a receber: <strong class="tabular">${formatCents(pendingBalanceCents)}</strong></span>
          </div>
        `
            : ''
        }
        <div class="segmented" role="tablist" aria-label="Filtro de encomendas">
          <button type="button" role="tab" aria-selected="true" class="segmented__btn segmented__btn--active" data-ord-filter="ACTIVE">Ativas (${activeOrders.length})</button>
          <button type="button" role="tab" aria-selected="false" class="segmented__btn" data-ord-filter="ALL">Todas (${orders.length})</button>
        </div>
        <div id="orders-list-host">${renderOrdersHtml()}</div>
      `,
      footerHtml: `
        <button type="button" id="btn-new-order-open" class="btn btn--primary btn--full">${ICONS.plus} Nova Encomenda</button>
      `,
      onMount: ({ body, footer, close }) => {
        const host = /** @type {HTMLElement} */ (body.querySelector('#orders-list-host'));
        let actionBusy = false;

        for (const tabBtn of Array.from(body.querySelectorAll('[data-ord-filter]'))) {
          tabBtn.addEventListener('click', () => {
            filterMode = /** @type {'ACTIVE' | 'ALL'} */ (tabBtn.getAttribute('data-ord-filter') || 'ACTIVE');
            for (const b of Array.from(body.querySelectorAll('[data-ord-filter]'))) {
              const active = b === tabBtn;
              b.classList.toggle('segmented__btn--active', active);
              b.setAttribute('aria-selected', active ? 'true' : 'false');
            }
            host.innerHTML = renderOrdersHtml();
          });
        }

        host.addEventListener('click', async (e) => {
          const target = /** @type {Element | null} */ (e.target);
          const statusBtn = /** @type {HTMLButtonElement | null} */ (target?.closest('[data-order-set]'));
          if (statusBtn) {
            if (actionBusy || statusBtn.disabled) return;
            const id = statusBtn.getAttribute('data-order-set');
            const nextStatus = /** @type {'PENDING' | 'READY' | 'DELIVERED' | 'CANCELLED' | null} */ (
              statusBtn.getAttribute('data-order-next')
            );
            if (!id || !nextStatus) return;

            actionBusy = true;
            statusBtn.disabled = true;
            try {
              await orderService.updateOrderStatus(id, nextStatus);
              orders = await orderService.listOrders({ status: 'ALL' });
              host.innerHTML = renderOrdersHtml();
              await refreshAll();
              shell.showToast({
                message: `Encomenda atualizada para "${ORDER_STATUS_LABELS[nextStatus] || nextStatus}".`,
              });
            } catch (err) {
              shell.showToast({
                message: err instanceof Error ? err.message : 'Erro ao atualizar encomenda.',
                tone: 'danger',
              });
            } finally {
              actionBusy = false;
            }
            return;
          }

          const delBtn = /** @type {HTMLButtonElement | null} */ (target?.closest('[data-order-del]'));
          if (delBtn) {
            if (actionBusy || delBtn.disabled) return;
            const id = delBtn.getAttribute('data-order-del');
            const ord = orders.find((o) => o.id === id);
            if (!id || !ord) return;

            const confirmed = await confirmActionSheet({
              title: 'Excluir encomenda?',
              messageHtml: `<p>Deseja remover a encomenda de <strong>${escapeHtml(ord.customerName)}</strong> (${escapeHtml(formatDateBR(ord.deliveryDate))})?</p>`,
              confirmLabel: 'Sim, excluir encomenda',
              tone: 'danger',
            });
            if (!confirmed) {
              openOrdersSheet();
              return;
            }
            try {
              await orderService.deleteOrder(id);
              await refreshAll();
              shell.showToast({ message: 'Encomenda excluída.' });
            } catch (err) {
              shell.showToast({
                message: err instanceof Error ? err.message : 'Erro ao excluir encomenda.',
                tone: 'danger',
              });
            }
            openOrdersSheet();
          }
        });

        footer.querySelector('#btn-new-order-open')?.addEventListener('click', () => {
          openCreateOrderSheet();
        });
      },
    });
  }

  /**
   * Renderiza a tela de Fiado (Em Aberto com busca progressiva e filtros, ou Histórico de Pagos).
   * @param {HTMLElement} container
   * @param {() => boolean} isCurrent
   */
  async function render(container, isCurrent) {
    const mode = store.state.debtTabMode === 'history' ? 'history' : 'open';
    const [openData, paidHistory, orders] = await Promise.all([
      debtService.getGroupedOpenDebts(),
      mode === 'history' ? debtService.getPaidHistory(80) : Promise.resolve([]),
      orderService ? orderService.listOrders({ status: 'ALL' }).catch(() => []) : Promise.resolve([]),
    ]);
    if (!isCurrent()) return;

    const groupById = new Map(openData.groups.map((g) => [g.customer.id, g]));
    const activeOrdersCount = orders.filter((o) => o.status === 'PENDING' || o.status === 'READY').length;
    const showSearch = openData.groups.length >= 6;
    if (!showSearch && store.state.debtSearch) {
      store.state.debtSearch = '';
    }
    if (openData.overdueCustomerCount === 0 && store.state.debtFilter === 'OVERDUE') {
      store.state.debtFilter = 'ALL';
    }

    const searchQuery = showSearch ? String(store.state.debtSearch || '') : '';
    const activeFilter =
      openData.overdueCustomerCount > 0 && store.state.debtFilter === 'OVERDUE' ? 'OVERDUE' : 'ALL';

    const topSummaryHtml = `
      <div class="debt-hero">
        <div>
          <div class="debt-hero__label">Total a Receber</div>
          <div class="debt-hero__amount tabular">${formatCents(openData.totalReceivableCents)}</div>
        </div>
        <div class="debt-hero__count">
          <div>${openData.customerCount} ${openData.customerCount === 1 ? 'cliente' : 'clientes'}</div>
          ${
            openData.overdueCustomerCount > 0
              ? `<span class="badge badge--danger" style="margin-top:4px;">${openData.overdueCustomerCount} em atraso</span>`
              : ''
          }
        </div>
      </div>

      <div class="segmented" role="tablist" aria-label="Visualização do fiado">
        <button type="button" role="tab" aria-selected="${mode === 'open' ? 'true' : 'false'}" class="segmented__btn ${mode === 'open' ? 'segmented__btn--active' : ''}" data-debt-mode="open">Em Aberto</button>
        <button type="button" role="tab" aria-selected="${mode === 'history' ? 'true' : 'false'}" class="segmented__btn ${mode === 'history' ? 'segmented__btn--active' : ''}" data-debt-mode="history">Histórico de Pagos</button>
      </div>

      <div class="quick-chips-row">
        <button type="button" id="btn-add-legacy-debt" class="btn btn--secondary btn--sm">
          ${ICONS.plus} Saldo anterior
        </button>
        ${
          orderService
            ? `
          <button type="button" id="btn-open-orders" class="btn btn--secondary btn--sm">
            ${ICONS.calendar} Encomendas${activeOrdersCount > 0 ? ` <span class="badge badge--primary tabular">${activeOrdersCount}</span>` : ''}
          </button>
        `
            : ''
        }
      </div>
    `;

    /**
     * Monta o HTML da lista de clientes em aberto conforme busca e filtro ativos.
     */
    const buildOpenListHtml = () => {
      if (openData.groups.length === 0) {
        return `
          <div class="empty-state">
            <div class="empty-state__art">${ILLUSTRATIONS.allPaid}</div>
            <div class="empty-state__title">Ninguém devendo no fiado!</div>
            <p class="empty-state__desc">
              Quando você registrar uma venda na opção <strong>Fiado</strong> ou lançar um saldo anterior do caderninho, os clientes aparecerão aqui.
            </p>
          </div>
        `;
      }

      const q = showSearch ? normalizeText(store.state.debtSearch || '') : '';
      const f = openData.overdueCustomerCount > 0 && store.state.debtFilter === 'OVERDUE' ? 'OVERDUE' : 'ALL';

      const filtered = openData.groups.filter((g) => {
        if (f === 'OVERDUE' && !g.hasOverdue) return false;
        if (q && !normalizeText(g.customer.name).includes(q)) return false;
        return true;
      });

      if (filtered.length === 0) {
        return `
          <div class="empty-state">
            <div class="empty-state__art">${ILLUSTRATIONS.allPaid}</div>
            <div class="empty-state__title">Nenhum cliente encontrado</div>
            <p class="empty-state__desc">Tente outro nome ou limpe os filtros para ver todos os clientes em aberto.</p>
            <button type="button" id="btn-reset-debt-filters" class="btn btn--secondary btn--sm">Ver todos</button>
          </div>
        `;
      }

      return `
        <div class="stack-sm">
          ${filtered
            .map((g) => {
              const allLegacy = g.entries.length > 0 && g.entries.every(isLegacyEntry);
              const anyLegacy = g.entries.some(isLegacyEntry);
              let countLabel;
              if (allLegacy) {
                countLabel =
                  g.entries.length === 1
                    ? `Saldo anterior · ${formatShortDayBR(g.oldestCreatedAt)}`
                    : `${g.entries.length} saldos anteriores · desde ${formatShortDayBR(g.oldestCreatedAt)}`;
              } else if (anyLegacy) {
                countLabel = `${g.entries.length} lançamentos (inclui saldo anterior) · desde ${formatShortDayBR(g.oldestCreatedAt)}`;
              } else {
                countLabel =
                  g.entries.length === 1
                    ? `1 compra · ${formatShortDayBR(g.oldestCreatedAt)}`
                    : `${g.entries.length} compras · desde ${formatShortDayBR(g.oldestCreatedAt)}`;
              }

              const safeCustomerId = escapeHtml(g.customer.id);
              return `
                <div class="card debt-card">
                  <button type="button" class="debt-card__tap" data-open-debt-cust="${safeCustomerId}">
                    <span class="debt-card__name">
                      ${escapeHtml(g.customer.name)}
                      ${g.hasOverdue ? '<span class="badge badge--danger" style="margin-left:6px;">Atrasado</span>' : ''}
                    </span>
                    <span class="debt-card__meta">${escapeHtml(countLabel)}</span>
                  </button>
                  <div class="debt-card__right">
                    <span class="debt-card__total tabular">${formatCents(g.totalRemainingCents)}</span>
                    <button type="button" class="btn btn--success btn--sm" data-quick-receive="${safeCustomerId}">Receber</button>
                  </div>
                </div>
              `;
            })
            .join('')}
        </div>
      `;
    };

    let bodyHtml = '';

    if (mode === 'open') {
      const searchHtml = showSearch
        ? `
          <div class="search-box">
            <span class="search-box__icon">${ICONS.search}</span>
            <input
              id="debt-search-input"
              class="input"
              type="search"
              value="${escapeHtml(searchQuery)}"
              placeholder="Buscar cliente no fiado..."
              autocomplete="off"
              enterkeyhint="search"
            />
            <button type="button" id="debt-search-clear" class="search-box__clear" aria-label="Limpar busca" ${searchQuery ? '' : 'hidden'}>
              ${ICONS.close}
            </button>
          </div>
        `
        : '';

      const filterHtml =
        openData.overdueCustomerCount > 0
          ? `
            <div class="chip-row" role="group" aria-label="Filtrar devedores">
              <button type="button" class="chip ${activeFilter === 'ALL' ? 'chip--active' : ''}" data-debt-filter="ALL" aria-pressed="${activeFilter === 'ALL' ? 'true' : 'false'}">
                Todos (${openData.customerCount})
              </button>
              <button type="button" class="chip ${activeFilter === 'OVERDUE' ? 'chip--active' : ''}" data-debt-filter="OVERDUE" aria-pressed="${activeFilter === 'OVERDUE' ? 'true' : 'false'}">
                Atrasados (${openData.overdueCustomerCount})
              </button>
            </div>
          `
          : '';

      bodyHtml = `${searchHtml}${filterHtml}<div id="debt-open-list-wrap">${buildOpenListHtml()}</div>`;
    } else if (paidHistory.length === 0) {
      bodyHtml = `
        <div class="empty-state">
          <div class="empty-state__art">${ILLUSTRATIONS.emptyHistory}</div>
          <div class="empty-state__title">Nenhum pagamento de fiado ainda</div>
          <p class="empty-state__desc">Quando um cliente pagar ou abater parte de um fiado, o comprovante aparecerá aqui.</p>
        </div>
      `;
    } else {
      bodyHtml = `
        <div class="card stack-sm">
          ${paidHistory
            .map((item) => {
              const methodLabel = item.method === 'PIX' ? 'Pix' : 'Dinheiro';
              const statusBadge =
                item.debtStatus === 'PAID'
                  ? '<span class="badge badge--success">Quitado</span>'
                  : '<span class="badge badge--warning">Parcial</span>';
              const safePaymentId = escapeHtml(item.paymentId);
              return `
                <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:10px;padding:10px 0;border-bottom:1px solid var(--border-subtle);">
                  <div style="min-width:0;flex:1;">
                    <div style="font-weight:700;display:flex;flex-wrap:wrap;align-items:center;gap:6px;">
                      <span>${escapeHtml(item.customerName)}</span>
                      ${item.isLegacy ? '<span class="badge badge--neutral">Saldo anterior</span>' : ''}
                    </div>
                    <div style="font-size:0.82rem;color:var(--text-muted);">
                      Pago em ${escapeHtml(formatDateTimeBR(item.paidAt))} · ${escapeHtml(methodLabel)}
                    </div>
                    ${item.note ? `<div style="font-size:0.8rem;color:var(--text-secondary);">${escapeHtml(item.note)}</div>` : ''}
                  </div>
                  <div style="display:flex;flex-direction:column;align-items:flex-end;gap:6px;flex-shrink:0;">
                    <div style="text-align:right;">
                      <div class="tabular" style="font-weight:800;color:var(--success-text);">+${formatCents(item.amountCents)}</div>
                      ${statusBadge}
                    </div>
                    <button type="button" class="btn btn--secondary btn--sm" data-send-receipt="${safePaymentId}">
                      ${ICONS.receipt} Enviar recibo
                    </button>
                  </div>
                </div>
              `;
            })
            .join('')}
        </div>
      `;
    }

    container.innerHTML = `<div class="stack-md">${topSummaryHtml}${bodyHtml}</div>`;

    for (const btn of Array.from(container.querySelectorAll('[data-debt-mode]'))) {
      btn.addEventListener('click', () => {
        const nextMode = /** @type {'open' | 'history'} */ (btn.getAttribute('data-debt-mode'));
        if (nextMode && store.state.debtTabMode !== nextMode) {
          store.state.debtTabMode = nextMode;
          store.notify();
        }
      });
    }

    container.querySelector('#btn-add-legacy-debt')?.addEventListener('click', () => {
      openLegacyDebtSheet();
    });

    container.querySelector('#btn-open-orders')?.addEventListener('click', () => {
      openOrdersSheet();
    });

    if (mode === 'open') {
      const searchInput = /** @type {HTMLInputElement | null} */ (container.querySelector('#debt-search-input'));
      const searchClear = /** @type {HTMLButtonElement | null} */ (container.querySelector('#debt-search-clear'));
      const listWrap = /** @type {HTMLElement | null} */ (container.querySelector('#debt-open-list-wrap'));

      const syncOpenListInPlace = () => {
        if (listWrap) {
          listWrap.innerHTML = buildOpenListHtml();
        }
      };

      if (searchInput) {
        searchInput.addEventListener('input', () => {
          store.state.debtSearch = searchInput.value;
          if (searchClear) searchClear.hidden = !searchInput.value;
          syncOpenListInPlace();
        });
      }

      if (searchClear && searchInput) {
        searchClear.addEventListener('click', () => {
          searchInput.value = '';
          store.state.debtSearch = '';
          searchClear.hidden = true;
          syncOpenListInPlace();
          searchInput.focus();
        });
      }

      for (const filterBtn of Array.from(container.querySelectorAll('[data-debt-filter]'))) {
        filterBtn.addEventListener('click', () => {
          const nextFilter = /** @type {'ALL' | 'OVERDUE'} */ (
            filterBtn.getAttribute('data-debt-filter') === 'OVERDUE' ? 'OVERDUE' : 'ALL'
          );
          store.state.debtFilter = nextFilter;
          for (const b of Array.from(container.querySelectorAll('[data-debt-filter]'))) {
            const active = b.getAttribute('data-debt-filter') === nextFilter;
            b.classList.toggle('chip--active', active);
            b.setAttribute('aria-pressed', active ? 'true' : 'false');
          }
          syncOpenListInPlace();
        });
      }

      listWrap?.addEventListener('click', (e) => {
        const target = /** @type {Element | null} */ (e.target);

        const resetBtn = target?.closest('#btn-reset-debt-filters');
        if (resetBtn) {
          store.state.debtSearch = '';
          store.state.debtFilter = 'ALL';
          if (searchInput) searchInput.value = '';
          if (searchClear) searchClear.hidden = true;
          for (const b of Array.from(container.querySelectorAll('[data-debt-filter]'))) {
            const active = b.getAttribute('data-debt-filter') === 'ALL';
            b.classList.toggle('chip--active', active);
            b.setAttribute('aria-pressed', active ? 'true' : 'false');
          }
          syncOpenListInPlace();
          return;
        }

        const detailBtn = target?.closest('[data-open-debt-cust]');
        if (detailBtn) {
          const custId = detailBtn.getAttribute('data-open-debt-cust') || '';
          const group = groupById.get(custId);
          if (group) openCustomerDetailSheet(group);
          return;
        }

        const receiveBtn = target?.closest('[data-quick-receive]');
        if (receiveBtn) {
          const custId = receiveBtn.getAttribute('data-quick-receive') || '';
          const group = groupById.get(custId);
          if (group) openReceivePaymentSheet(group, null);
        }
      });
    } else {
      const historyById = new Map(paidHistory.map((item) => [item.paymentId, item]));
      for (const btn of Array.from(container.querySelectorAll('[data-send-receipt]'))) {
        btn.addEventListener('click', () => {
          const payId = btn.getAttribute('data-send-receipt') || '';
          const item = historyById.get(payId);
          if (!item) return;
          const openGroup = groupById.get(item.customerId);
          const globalRemainingCents = openGroup ? openGroup.totalRemainingCents : 0;
          openPaymentReceiptSheet({
            customerName: item.customerName,
            customerPhone: item.customerPhone || '',
            amountCents: item.amountCents,
            remainingCents: globalRemainingCents,
            method: item.method === 'PIX' ? 'PIX' : 'CASH',
            paidAt: item.paidAt,
            note: item.note || '',
          });
        });
      }
    }
  }

  return { render };
}
