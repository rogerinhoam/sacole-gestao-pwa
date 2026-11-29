// @ts-check
import { FLAVOR_COLORS, FLAVOR_COLOR_LABELS } from '../../db/schema.js';
import { ORDER_STATUS_LABELS } from '../../services/orderService.js';
import { confirmActionSheet, openBottomSheet } from '../bottomSheet.js';
import { bindCurrencyInput } from '../components/currencyInput.js';
import {
  addDaysToLocalKey,
  formatDateBR,
  formatDateTimeBR,
  getNextWeekdayDate,
} from '../../utils/dates.js';
import { vibrate } from '../../utils/haptics.js';
import { ICONS, ILLUSTRATIONS } from '../../utils/icons.js';
import { formatCents } from '../../utils/money.js';
import {
  escapeHtml,
  isValidHexColor,
  normalizeText,
  sanitizePhoneForWhatsApp,
} from '../../utils/text.js';

const MOVEMENT_LABELS = {
  PRODUCTION_IN: 'Reposição / Leva',
  SALE_OUT: 'Venda',
  SALE_REVERSAL: 'Estorno de venda',
  LOSS_ADJUST: 'Ajuste / Perda',
};

/** @type {Record<string, string>} */
const ORDER_BADGE_CLASSES = {
  PENDING: 'badge--warning',
  READY: 'badge--primary',
  DELIVERED: 'badge--success',
  CANCELLED: 'badge--danger',
};

/**
 * Garante cor hexadecimal válida para evitar CSS injection.
 * @param {unknown} hex
 * @returns {string}
 */
function safeHexColor(hex) {
  return isValidHexColor(hex) ? /** @type {string} */ (hex) : FLAVOR_COLORS[0];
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
 * Exibe erro acessível com `role="alert"`, destaque no campo e rolagem suave.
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
 * Oculta mensagem de erro e limpa destaque dos inputs.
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
 * Formata a linha de velocidade de giro para cartões ativos.
 * @param {{ soldLast14Days: number, dailyAvg: number, estimatedDaysLeft: number | null } | undefined} stat
 * @param {number} stockQty
 * @returns {string}
 */
function formatVelocityLabel(stat, stockQty) {
  if (!stat || stat.soldLast14Days <= 0 || stat.dailyAvg <= 0) return '';
  const avgStr = stat.dailyAvg.toFixed(1).replace('.', ',');
  if (stockQty <= 0) {
    return `média ${avgStr}/dia · sem saldo`;
  }
  if (stat.estimatedDaysLeft === null) {
    return `média ${avgStr}/dia`;
  }
  const dayUnit = stat.estimatedDaysLeft === 1 ? 'dia' : 'dias';
  return `média ${avgStr}/dia · dura ~${stat.estimatedDaysLeft} ${dayUnit}`;
}

/**
 * Tela 2 — Estoque (Freezer, Cardápio do Dia, Leva do Dia, Velocidade, Encomendas, Combos e Bolsa Térmica).
 * @param {any} deps
 */
export function createStockView(deps) {
  const { store, stockService, reportService, orderService, comboService, shell, refreshAll } = deps;

  /** @type {any} */
  let latestVelocityStats = { windowDays: 14, byFlavorId: {}, items: [], slowMovers: [] };
  /** @type {Array<any>} */
  let latestSuggestions = [];
  let restoringFlavorId = '';
  let openingAsyncSheet = false;

  /**
   * Abre Bottom Sheet "+ Repor" com atalhos rápidos (+5, +10, +15, +20) sem autofocus forçado.
   * @param {any} flavor
   */
  function openReplenishSheet(flavor) {
    openBottomSheet({
      title: `Repor ${flavor.name}`,
      bodyHtml: `
        <div class="card" style="display:flex;justify-content:space-between;align-items:center;">
          <span style="color:var(--text-secondary);font-weight:600;">No freezer agora</span>
          <strong class="tabular" style="font-size:1.25rem;">${flavor.stockQty} un</strong>
        </div>

        <div class="field">
          <span class="field__label">Atalhos rápidos de soma</span>
          <div class="quick-add-grid">
            <button type="button" class="chip" data-add-qty="5">+5</button>
            <button type="button" class="chip" data-add-qty="10">+10</button>
            <button type="button" class="chip" data-add-qty="15">+15</button>
            <button type="button" class="chip" data-add-qty="20">+20</button>
          </div>
        </div>

        <form id="replenish-form" class="stack-md">
          <div class="field">
            <label class="field__label" for="rep-qty">Quantidade feita nesta leva</label>
            <input id="rep-qty" class="input input--lg" type="number" inputmode="numeric" min="1" step="1" placeholder="Ex.: 24" required enterkeyhint="next" />
            <span id="rep-preview" class="field__hint tabular"></span>
          </div>
          <div class="field">
            <label class="field__label" for="rep-note">Observação (opcional)</label>
            <input id="rep-note" class="input" type="text" placeholder="Ex.: Leva da tarde" maxlength="80" autocapitalize="sentences" enterkeyhint="done" />
          </div>
          <p id="rep-error" class="field__error" hidden></p>
        </form>
      `,
      footerHtml: `
        <button type="submit" form="replenish-form" id="btn-rep-submit" class="btn btn--primary btn--full">Salvar Reposição</button>
      `,
      onMount: ({ body, footer, close }) => {
        const form = /** @type {HTMLFormElement} */ (body.querySelector('#replenish-form'));
        const qtyInput = /** @type {HTMLInputElement} */ (body.querySelector('#rep-qty'));
        const previewEl = /** @type {HTMLElement} */ (body.querySelector('#rep-preview'));
        const noteInput = /** @type {HTMLInputElement} */ (body.querySelector('#rep-note'));
        const errEl = /** @type {HTMLElement} */ (body.querySelector('#rep-error'));
        const submitBtn = /** @type {HTMLButtonElement} */ (footer.querySelector('#btn-rep-submit'));

        const updatePreview = () => {
          const val = Number.parseInt(qtyInput.value || '0', 10);
          if (Number.isInteger(val) && val > 0) {
            previewEl.textContent = `Novo saldo: ${flavor.stockQty + val} unidades`;
          } else {
            previewEl.textContent = '';
          }
        };

        for (const btn of Array.from(body.querySelectorAll('[data-add-qty]'))) {
          btn.addEventListener('click', () => {
            const add = Number.parseInt(btn.getAttribute('data-add-qty') || '0', 10);
            const cur = Number.parseInt(qtyInput.value || '0', 10) || 0;
            qtyInput.value = String(cur + add);
            clearFieldError(errEl, [qtyInput]);
            updatePreview();
          });
        }

        qtyInput.addEventListener('input', () => {
          clearFieldError(errEl, [qtyInput]);
          updatePreview();
        });

        form.addEventListener('submit', async (e) => {
          e.preventDefault();
          if (submitBtn.disabled) return;
          clearFieldError(errEl, [qtyInput]);

          const qty = Number.parseInt(qtyInput.value || '0', 10);
          if (!Number.isInteger(qty) || qty <= 0) {
            showFieldError(errEl, 'Informe uma quantidade maior que zero para repor.', qtyInput);
            return;
          }

          submitBtn.disabled = true;
          submitBtn.textContent = 'Salvando...';
          try {
            const res = await stockService.replenishStock(flavor.id, qty, noteInput.value);
            vibrate(14, store.state.settings.hapticsEnabled);
            close();
            await refreshAll();
            shell.showToast({
              message: `+${qty} de ${flavor.name} adicionado! Agora tem ${res.flavor.stockQty} un.`,
            });
          } catch (err) {
            submitBtn.disabled = false;
            submitBtn.textContent = 'Salvar Reposição';
            showFieldError(errEl, err instanceof Error ? err.message : 'Erro ao repor estoque.');
          }
        });
      },
    });
  }

  /**
   * Abre Bottom Sheet para baixa manual, perda ou contagem real (`REMOVE` ou `COUNT`).
   * @param {any} flavor
   * @param {'REMOVE' | 'COUNT'} [initialMode]
   */
  function openAdjustStockSheet(flavor, initialMode = 'REMOVE') {
    /** @type {'REMOVE' | 'COUNT'} */
    let mode = initialMode === 'COUNT' ? 'COUNT' : 'REMOVE';
    const isCountInit = mode === 'COUNT';

    openBottomSheet({
      title: `${isCountInit ? 'Conferir saldo' : 'Ajuste / Perda'} — ${flavor.name}`,
      bodyHtml: `
        <div class="card" style="display:flex;justify-content:space-between;align-items:center;">
          <span style="color:var(--text-secondary);font-weight:600;">Saldo registrado</span>
          <strong class="tabular" style="font-size:1.2rem;">${flavor.stockQty} un</strong>
        </div>

        <div class="segmented" id="adj-mode-seg">
          <button type="button" class="segmented__btn ${!isCountInit ? 'segmented__btn--active' : ''}" data-adj-mode="REMOVE" aria-pressed="${!isCountInit ? 'true' : 'false'}">Registrar perda / baixa</button>
          <button type="button" class="segmented__btn ${isCountInit ? 'segmented__btn--active' : ''}" data-adj-mode="COUNT" aria-pressed="${isCountInit ? 'true' : 'false'}">Contagem real</button>
        </div>

        <form id="adj-form" class="stack-md">
          <div class="field">
            <label class="field__label" id="adj-qty-label" for="adj-qty">
              ${isCountInit ? 'Quantos sacolés existem de verdade no freezer?' : 'Quantos sacolés saíram sem venda?'}
            </label>
            <input
              id="adj-qty"
              class="input input--lg tabular"
              type="number"
              inputmode="numeric"
              min="${isCountInit ? '0' : '1'}"
              step="1"
              value="${isCountInit ? String(Math.max(0, flavor.stockQty)) : ''}"
              placeholder="${isCountInit ? '0' : 'Ex.: 2'}"
              required
              enterkeyhint="next"
            />
            <span id="adj-preview" class="field__hint tabular"></span>
          </div>

          <div class="field" id="adj-reason-chips">
            <span class="field__label">Motivo rápido</span>
            <div class="chip-row">
              <button type="button" class="chip ${!isCountInit ? 'chip--active' : ''}" data-reason="Consumo próprio">Consumo próprio</button>
              <button type="button" class="chip" data-reason="Brinde / Cortesia">Brinde</button>
              <button type="button" class="chip" data-reason="Avaria / Derretimento">Avaria</button>
              <button type="button" class="chip ${isCountInit ? 'chip--active' : ''}" data-reason="Acerto de contagem no freezer">Contagem</button>
            </div>
          </div>

          <div class="field">
            <label class="field__label" for="adj-note">Motivo / observação</label>
            <input id="adj-note" class="input" type="text" value="${isCountInit ? 'Acerto de contagem no freezer' : 'Consumo próprio'}" maxlength="80" autocapitalize="sentences" enterkeyhint="done" />
          </div>
          <p id="adj-error" class="field__error" hidden></p>
        </form>
      `,
      footerHtml: `
        <button type="submit" form="adj-form" id="btn-adj-submit" class="btn btn--primary btn--full">Salvar Ajuste</button>
      `,
      onMount: ({ body, footer, close }) => {
        const form = /** @type {HTMLFormElement} */ (body.querySelector('#adj-form'));
        const qtyLabel = /** @type {HTMLElement} */ (body.querySelector('#adj-qty-label'));
        const qtyInput = /** @type {HTMLInputElement} */ (body.querySelector('#adj-qty'));
        const previewEl = /** @type {HTMLElement} */ (body.querySelector('#adj-preview'));
        const noteInput = /** @type {HTMLInputElement} */ (body.querySelector('#adj-note'));
        const errEl = /** @type {HTMLElement} */ (body.querySelector('#adj-error'));
        const submitBtn = /** @type {HTMLButtonElement} */ (footer.querySelector('#btn-adj-submit'));

        const updatePreview = () => {
          const val = Number.parseInt(qtyInput.value || '', 10);
          if (Number.isNaN(val)) {
            previewEl.textContent = '';
            return;
          }
          const finalQty = mode === 'REMOVE' ? flavor.stockQty - Math.abs(val) : val;
          previewEl.textContent = `Saldo após ajuste: ${finalQty} unidades`;
        };

        const selectReasonChip = (reasonText) => {
          for (const c of Array.from(body.querySelectorAll('[data-reason]'))) {
            c.classList.toggle('chip--active', c.getAttribute('data-reason') === reasonText);
          }
        };

        updatePreview();

        for (const btn of Array.from(body.querySelectorAll('[data-adj-mode]'))) {
          btn.addEventListener('click', () => {
            mode = btn.getAttribute('data-adj-mode') === 'COUNT' ? 'COUNT' : 'REMOVE';
            clearFieldError(errEl, [qtyInput]);
            for (const b of Array.from(body.querySelectorAll('[data-adj-mode]'))) {
              const active = b === btn;
              b.classList.toggle('segmented__btn--active', active);
              b.setAttribute('aria-pressed', active ? 'true' : 'false');
            }
            if (mode === 'REMOVE') {
              qtyLabel.textContent = 'Quantos sacolés saíram sem venda?';
              qtyInput.min = '1';
              qtyInput.value = '';
              noteInput.value = 'Consumo próprio';
              selectReasonChip('Consumo próprio');
            } else {
              qtyLabel.textContent = 'Quantos sacolés existem de verdade no freezer?';
              qtyInput.min = '0';
              qtyInput.value = String(Math.max(0, flavor.stockQty));
              noteInput.value = 'Acerto de contagem no freezer';
              selectReasonChip('Acerto de contagem no freezer');
            }
            updatePreview();
          });
        }

        for (const chip of Array.from(body.querySelectorAll('[data-reason]'))) {
          chip.addEventListener('click', () => {
            for (const c of Array.from(body.querySelectorAll('[data-reason]'))) {
              c.classList.toggle('chip--active', c === chip);
            }
            noteInput.value = chip.getAttribute('data-reason') || '';
          });
        }

        qtyInput.addEventListener('input', () => {
          clearFieldError(errEl, [qtyInput]);
          updatePreview();
        });

        form.addEventListener('submit', async (e) => {
          e.preventDefault();
          if (submitBtn.disabled) return;
          clearFieldError(errEl, [qtyInput]);

          const val = Number.parseInt(qtyInput.value || '', 10);
          if (Number.isNaN(val) || (mode === 'REMOVE' && val <= 0) || (mode === 'COUNT' && val < 0)) {
            showFieldError(
              errEl,
              mode === 'REMOVE'
                ? 'Informe uma quantidade maior que zero para a baixa.'
                : 'A contagem real não pode ser negativa.',
              qtyInput
            );
            return;
          }

          const delta = mode === 'REMOVE' ? -Math.abs(val) : val - flavor.stockQty;
          if (delta === 0) {
            showFieldError(errEl, 'O saldo já está igual ao valor informado.', qtyInput);
            return;
          }

          submitBtn.disabled = true;
          submitBtn.textContent = 'Salvando...';
          try {
            await stockService.adjustStock(flavor.id, delta, noteInput.value);
            vibrate(12, store.state.settings.hapticsEnabled);
            close();
            await refreshAll();
            shell.showToast({ message: `Estoque de ${flavor.name} atualizado.` });
          } catch (err) {
            submitBtn.disabled = false;
            submitBtn.textContent = 'Salvar Ajuste';
            showFieldError(errEl, err instanceof Error ? err.message : 'Erro ao ajustar estoque.');
          }
        });
      },
    });
  }

  /**
   * Abre histórico de movimentações de um sabor específico.
   * @param {any} flavor
   */
  async function openMovementsSheet(flavor) {
    if (openingAsyncSheet) return;
    openingAsyncSheet = true;
    /** @type {Array<any>} */
    let movements = [];
    try {
      movements = await stockService.getFlavorMovements(flavor.id, 40);
    } catch (err) {
      openingAsyncSheet = false;
      shell.showToast({
        message: err instanceof Error ? err.message : 'Erro ao carregar movimentações.',
        tone: 'danger',
      });
      return;
    } finally {
      openingAsyncSheet = false;
    }

    const rowsHtml =
      movements.length === 0
        ? `<p style="color:var(--text-secondary);">Nenhuma movimentação registrada ainda.</p>`
        : movements
            .map((m) => {
              const sign = m.qtyDelta > 0 ? `+${m.qtyDelta}` : String(m.qtyDelta);
              const badgeCls = m.qtyDelta > 0 ? 'badge--success' : 'badge--neutral';
              return `
                <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;padding:10px 0;border-bottom:1px solid var(--border-subtle);">
                  <div style="min-width:0;">
                    <div style="font-weight:700;font-size:0.94rem;">${escapeHtml(MOVEMENT_LABELS[m.type] || m.type)}</div>
                    <div style="font-size:0.8rem;color:var(--text-muted);">${formatDateTimeBR(m.createdAt)}${m.note ? ` · ${escapeHtml(m.note)}` : ''}</div>
                  </div>
                  <span class="badge ${badgeCls} tabular">${sign} un</span>
                </div>
              `;
            })
            .join('');

    openBottomSheet({
      title: `Histórico — ${flavor.name}`,
      bodyHtml: `<div class="stack-sm">${rowsHtml}</div>`,
    });
  }

  /**
   * Abre formulário enxuto de cadastro ou edição de sabor (com custo unitário opcional e margem).
   * @param {any | null} [existingFlavor]
   */
  function openFlavorFormSheet(existingFlavor = null) {
    const isEdit = Boolean(existingFlavor);
    let selectedColor = safeHexColor(existingFlavor?.colorTag);

    const swatchesHtml = FLAVOR_COLORS.map((hex) => {
      const label = FLAVOR_COLOR_LABELS[hex] || `Cor ${hex}`;
      const isSelected = hex === selectedColor;
      return `
        <button
          type="button"
          class="color-swatch ${isSelected ? 'color-swatch--active' : ''}"
          data-color="${hex}"
          style="background:${hex};"
          aria-label="${escapeHtml(label)}"
          aria-pressed="${isSelected ? 'true' : 'false'}"
        ></button>
      `;
    }).join('');

    openBottomSheet({
      title: isEdit ? `Editar ${existingFlavor.name}` : 'Novo Sabor',
      bodyHtml: `
        <form id="flavor-form" class="stack-md">
          <div class="field">
            <label class="field__label" for="fl-name">Nome do sabor</label>
            <input id="fl-name" class="input" type="text" value="${escapeHtml(existingFlavor?.name || '')}" placeholder="Ex.: Maracujá Cremoso" required maxlength="60" autocapitalize="words" enterkeyhint="next" />
          </div>

          <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;">
            <div class="field">
              <label class="field__label" for="fl-price">Preço de venda (R$)</label>
              <input id="fl-price" class="input" type="text" required enterkeyhint="next" />
            </div>
            <div class="field">
              <label class="field__label" for="fl-cost">Custo unitário (opcional)</label>
              <input id="fl-cost" class="input" type="text" placeholder="0,00" enterkeyhint="next" />
            </div>
          </div>

          <span id="fl-margin-hint" class="field__hint tabular" hidden></span>

          <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;">
            ${
              !isEdit
                ? `
              <div class="field">
                <label class="field__label" for="fl-initial-qty">Estoque inicial</label>
                <input id="fl-initial-qty" class="input" type="number" inputmode="numeric" min="0" step="1" value="0" required enterkeyhint="next" />
              </div>
            `
                : ''
            }
            <div class="field" ${isEdit ? 'style="grid-column:1 / -1;"' : ''}>
              <label class="field__label" for="fl-alert">${isEdit ? 'Alerta mínimo (un)' : 'Avisar até (un)'}</label>
              <input id="fl-alert" class="input" type="number" inputmode="numeric" min="0" step="1" value="${isEdit ? existingFlavor.minStockAlert : store.state.settings.defaultMinStockAlert}" required enterkeyhint="next" />
            </div>
          </div>

          <div class="field">
            <label class="field__label" for="fl-category">Categoria (opcional)</label>
            <input id="fl-category" class="input" type="text" value="${escapeHtml(existingFlavor?.category || '')}" placeholder="Ex.: Tradicional, Gourmet..." maxlength="30" autocapitalize="words" enterkeyhint="done" />
          </div>

          <div class="field">
            <span class="field__label">Cor de identificação rápida</span>
            <div class="color-swatches">${swatchesHtml}</div>
          </div>

          <p id="fl-error" class="field__error" hidden></p>
        </form>

        ${
          isEdit
            ? `
          <div class="divider-line"></div>
          <div class="stack-sm">
            ${
              existingFlavor.isActive !== false
                ? `<button type="button" id="btn-fl-adjust" class="btn btn--secondary btn--full">Baixa manual / Perda / Contagem</button>`
                : ''
            }
            <button type="button" id="btn-fl-history" class="btn btn--secondary btn--full">Ver histórico deste sabor</button>
            ${
              existingFlavor.isActive !== false
                ? `<button type="button" id="btn-fl-archive" class="btn btn--danger-outline btn--full">Arquivar sabor (saiu de linha)</button>`
                : `<button type="button" id="btn-fl-restore" class="btn btn--success btn--full">Reativar sabor para venda</button>`
            }
          </div>
        `
            : ''
        }
      `,
      footerHtml: `
        <button type="submit" form="flavor-form" id="btn-fl-submit" class="btn btn--primary btn--full">
          ${isEdit ? 'Salvar Alterações' : 'Cadastrar Sabor'}
        </button>
      `,
      onMount: ({ body, footer, close }) => {
        const form = /** @type {HTMLFormElement} */ (body.querySelector('#flavor-form'));
        const nameInput = /** @type {HTMLInputElement} */ (body.querySelector('#fl-name'));
        const priceInput = /** @type {HTMLInputElement} */ (body.querySelector('#fl-price'));
        const costInput = /** @type {HTMLInputElement} */ (body.querySelector('#fl-cost'));
        const marginHint = /** @type {HTMLElement} */ (body.querySelector('#fl-margin-hint'));
        const initialInput = /** @type {HTMLInputElement | null} */ (body.querySelector('#fl-initial-qty'));
        const alertInput = /** @type {HTMLInputElement} */ (body.querySelector('#fl-alert'));
        const categoryInput = /** @type {HTMLInputElement} */ (body.querySelector('#fl-category'));
        const errEl = /** @type {HTMLElement} */ (body.querySelector('#fl-error'));
        const submitBtn = /** @type {HTMLButtonElement} */ (footer.querySelector('#btn-fl-submit'));

        const updateMarginHint = (priceCents, costCents) => {
          if (!priceCents || priceCents <= 0 || !costCents || costCents <= 0) {
            marginHint.hidden = true;
            marginHint.textContent = '';
            return;
          }
          const margin = priceCents - costCents;
          const pct = Math.round((margin / priceCents) * 100);
          marginHint.hidden = false;
          if (margin >= 0) {
            marginHint.style.color = 'var(--success-text)';
            marginHint.textContent = `Margem estimada: ${formatCents(margin)} por unidade (${pct}%)`;
          } else {
            marginHint.style.color = 'var(--danger-text)';
            marginHint.textContent = `Atenção: custo está ${formatCents(Math.abs(margin))} acima do preço de venda`;
          }
        };

        const priceCtrl = bindCurrencyInput(priceInput, {
          initialCents: isEdit
            ? existingFlavor.unitPriceCents
            : store.state.settings.defaultPriceCents,
          onChangeCents: (cents) => {
            clearFieldError(errEl, [priceInput]);
            updateMarginHint(cents, costCtrl.getCents());
          },
        });

        const costCtrl = bindCurrencyInput(costInput, {
          initialCents:
            isEdit && Number.isSafeInteger(existingFlavor.costPriceCents) && existingFlavor.costPriceCents > 0
              ? existingFlavor.costPriceCents
              : null,
          onChangeCents: (cents) => {
            clearFieldError(errEl, [costInput]);
            updateMarginHint(priceCtrl.getCents(), cents);
          },
        });

        updateMarginHint(priceCtrl.getCents(), costCtrl.getCents());

        for (const sw of Array.from(body.querySelectorAll('[data-color]'))) {
          sw.addEventListener('click', () => {
            selectedColor = safeHexColor(sw.getAttribute('data-color'));
            for (const other of Array.from(body.querySelectorAll('[data-color]'))) {
              const isAct = other === sw;
              other.classList.toggle('color-swatch--active', isAct);
              other.setAttribute('aria-pressed', isAct ? 'true' : 'false');
            }
          });
        }

        if (!isEdit) {
          setTimeout(() => nameInput.focus(), 60);
        }

        form.addEventListener('submit', async (e) => {
          e.preventDefault();
          if (submitBtn.disabled) return;
          clearFieldError(errEl, [nameInput, priceInput, costInput]);

          const unitPriceCents = priceCtrl.getCents();
          const rawCostText = costInput.value.trim();
          const parsedCostCents = costCtrl.getCents();
          const minStockAlert = Number.parseInt(alertInput.value || '0', 10);

          if (!nameInput.value.trim()) {
            showFieldError(errEl, 'Informe o nome do sabor.', nameInput);
            return;
          }
          if (!unitPriceCents || unitPriceCents <= 0) {
            showFieldError(errEl, 'Informe um preço válido maior que zero.', priceInput);
            return;
          }
          if (rawCostText && parsedCostCents === null) {
            showFieldError(errEl, 'Informe um custo unitário válido ou deixe em branco.', costInput);
            return;
          }

          const costPriceCents = rawCostText && parsedCostCents !== null ? parsedCostCents : 0;

          submitBtn.disabled = true;
          submitBtn.textContent = 'Salvando...';

          try {
            if (isEdit) {
              await stockService.updateFlavor(existingFlavor.id, {
                name: nameInput.value,
                unitPriceCents,
                costPriceCents,
                minStockAlert: Number.isNaN(minStockAlert) ? 5 : minStockAlert,
                colorTag: selectedColor,
                category: categoryInput.value,
              });
              shell.showToast({ message: 'Sabor atualizado!' });
            } else {
              const initialStockQty = Number.parseInt(initialInput?.value || '0', 10);
              await stockService.createFlavor({
                name: nameInput.value,
                unitPriceCents,
                costPriceCents,
                initialStockQty: Number.isNaN(initialStockQty) ? 0 : initialStockQty,
                minStockAlert: Number.isNaN(minStockAlert) ? 5 : minStockAlert,
                colorTag: selectedColor,
                category: categoryInput.value,
              });
              shell.showToast({ message: 'Sabor cadastrado!' });
            }
            vibrate(12, store.state.settings.hapticsEnabled);
            close();
            await refreshAll();
          } catch (err) {
            submitBtn.disabled = false;
            submitBtn.textContent = isEdit ? 'Salvar Alterações' : 'Cadastrar Sabor';
            showFieldError(errEl, err instanceof Error ? err.message : 'Erro ao salvar sabor.');
          }
        });

        if (isEdit) {
          body.querySelector('#btn-fl-adjust')?.addEventListener('click', () => {
            close();
            openAdjustStockSheet(existingFlavor, 'REMOVE');
          });

          body.querySelector('#btn-fl-history')?.addEventListener('click', () => {
            close();
            openMovementsSheet(existingFlavor);
          });

          const archiveBtn = /** @type {HTMLButtonElement | null} */ (body.querySelector('#btn-fl-archive'));
          archiveBtn?.addEventListener('click', async () => {
            if (archiveBtn.disabled) return;
            archiveBtn.disabled = true;
            try {
              const ok = await confirmActionSheet({
                title: `Arquivar ${existingFlavor.name}?`,
                messageHtml: `
                  <p>O sabor sairá da tela de Vendas, mas todo o histórico de vendas e fiados passados continuará preservado.</p>
                  <p>Você pode reativá-lo a qualquer momento no filtro <strong>Arquivados</strong>.</p>
                `,
                confirmLabel: 'Arquivar sabor',
                tone: 'danger',
              });
              if (!ok) {
                archiveBtn.disabled = false;
                return;
              }
              await stockService.archiveFlavor(existingFlavor.id);
              await refreshAll();
              shell.showToast({ message: `${existingFlavor.name} arquivado.` });
            } catch (err) {
              archiveBtn.disabled = false;
              shell.showToast({
                message: err instanceof Error ? err.message : 'Erro ao arquivar sabor.',
                tone: 'danger',
              });
            }
          });

          const restoreBtn = /** @type {HTMLButtonElement | null} */ (body.querySelector('#btn-fl-restore'));
          restoreBtn?.addEventListener('click', async () => {
            if (restoreBtn.disabled) return;
            restoreBtn.disabled = true;
            restoreBtn.textContent = 'Reativando...';
            try {
              await stockService.restoreFlavor(existingFlavor.id);
              close();
              store.state.stockFilter = 'ALL';
              await refreshAll();
              shell.showToast({ message: `${existingFlavor.name} reativado!` });
            } catch (err) {
              restoreBtn.disabled = false;
              restoreBtn.textContent = 'Reativar sabor para venda';
              showFieldError(errEl, err instanceof Error ? err.message : 'Erro ao reativar sabor.');
            }
          });
        }
      },
    });
  }

  /**
   * Abre folha do "Cardápio do Dia" com banner, texto pronto, cópia e compartilhamento no WhatsApp.
   */
  function openDailyMenuSheet() {
    const activeFlavors = store.state.flavors.filter((f) => f.isActive !== false);
    const menuText = stockService.buildDailyMenuText(activeFlavors, store.state.settings);
    const waUrl = `https://wa.me/?text=${encodeURIComponent(menuText)}`;

    openBottomSheet({
      title: 'Cardápio do Dia',
      bodyHtml: `
        <img id="daily-menu-banner-img" src="./assets/banner-cardapio.png" alt="Ilustração do Cardápio do Dia" class="menu-banner-img" />
        <div class="field">
          <label class="field__label" for="daily-menu-textarea">Texto pronto para WhatsApp e Status</label>
          <textarea id="daily-menu-textarea" class="textarea" rows="8" autocapitalize="sentences">${escapeHtml(menuText)}</textarea>
          <span class="field__hint">Inclui apenas sabores ativos com saldo positivo no freezer. Você pode editar antes de enviar.</span>
        </div>
      `,
      footerHtml: `
        <button type="button" id="btn-copy-daily-menu" class="btn btn--primary btn--full">${ICONS.copy} Copiar cardápio</button>
        <a href="${escapeHtml(waUrl)}" id="btn-wa-daily-menu" target="_blank" rel="noopener noreferrer" class="btn btn--success btn--full">${ICONS.whatsapp} Enviar no WhatsApp</a>
      `,
      onMount: ({ body, footer }) => {
        const bannerImg = /** @type {HTMLImageElement | null} */ (body.querySelector('#daily-menu-banner-img'));
        const textarea = /** @type {HTMLTextAreaElement} */ (body.querySelector('#daily-menu-textarea'));
        const copyBtn = /** @type {HTMLButtonElement} */ (footer.querySelector('#btn-copy-daily-menu'));
        const waLink = /** @type {HTMLAnchorElement} */ (footer.querySelector('#btn-wa-daily-menu'));

        bannerImg?.addEventListener('error', () => {
          bannerImg.hidden = true;
        });

        textarea.addEventListener('input', () => {
          waLink.href = `https://wa.me/?text=${encodeURIComponent(textarea.value)}`;
        });

        copyBtn.addEventListener('click', async () => {
          const ok = await copyTextSafe(textarea.value);
          if (ok) {
            vibrate(10, store.state.settings.hapticsEnabled);
            shell.showToast({ message: 'Cardápio copiado! Agora cole no WhatsApp ou Status.' });
          } else {
            shell.showToast({ message: 'Não foi possível copiar o cardápio.', tone: 'danger' });
          }
        });
      },
    });
  }

  /**
   * Abre folha de reposição em lote ("Leva do Dia") em uma única transação.
   * @param {Set<string> | null} [priorityIds]
   */
  function openBatchReplenishSheet(priorityIds = null) {
    const activeFlavors = store.state.flavors
      .filter((f) => f.isActive !== false)
      .sort((a, b) => {
        const aPrio = priorityIds?.has(a.id) ? 1 : 0;
        const bPrio = priorityIds?.has(b.id) ? 1 : 0;
        if (bPrio !== aPrio) return bPrio - aPrio;
        const aLow = a.stockQty <= a.minStockAlert ? 1 : 0;
        const bLow = b.stockQty <= b.minStockAlert ? 1 : 0;
        if (bLow !== aLow) return bLow - aLow;
        return a.name.localeCompare(b.name, 'pt-BR');
      });

    if (activeFlavors.length === 0) {
      shell.showToast({ message: 'Cadastre pelo menos 1 sabor ativo primeiro.' });
      return;
    }

    const rowsHtml = activeFlavors
      .map((f) => {
        const safeId = escapeHtml(f.id);
        const isPriority = Boolean(priorityIds?.has(f.id)) || f.stockQty <= f.minStockAlert;
        return `
          <div class="card" style="padding:10px 12px;display:flex;align-items:center;justify-content:space-between;gap:8px;${isPriority ? 'border-color:var(--warning-border);' : ''}">
            <div style="min-width:0;flex:1;">
              <div style="display:flex;align-items:center;gap:8px;">
                <span class="flavor-dot" style="background:${safeHexColor(f.colorTag)};"></span>
                <strong style="word-break:break-word;">${escapeHtml(f.name)}</strong>
              </div>
              <div style="font-size:0.8rem;color:var(--text-muted);margin-top:2px;">
                Saldo atual: <span class="tabular">${f.stockQty} un</span>
                ${isPriority ? ' · <strong style="color:var(--warning-text);">Repor</strong>' : ''}
              </div>
            </div>
            <div style="display:flex;align-items:center;gap:6px;flex-shrink:0;">
              <button type="button" class="chip" style="padding:8px 10px;font-size:0.82rem;" data-batch-add="${safeId}" data-batch-step="10" aria-label="Somar 10 em ${escapeHtml(f.name)}">+10</button>
              <input
                type="number"
                class="input tabular"
                style="width:76px;text-align:center;"
                data-batch-qty="${safeId}"
                inputmode="numeric"
                min="0"
                step="1"
                placeholder="0"
                aria-label="Quantidade produzida de ${escapeHtml(f.name)}"
              />
            </div>
          </div>
        `;
      })
      .join('');

    openBottomSheet({
      title: 'Leva do Dia (Reposição em lote)',
      bodyHtml: `
        <form id="batch-replenish-form" class="stack-sm">
          <p style="font-size:0.88rem;color:var(--text-secondary);">
            Digite ou toque em +10 nos sabores feitos nesta leva para somar tudo de uma vez:
          </p>
          ${rowsHtml}
          <div class="field" style="margin-top:4px;">
            <label class="field__label" for="batch-note">Observação da leva (opcional)</label>
            <input id="batch-note" class="input" type="text" placeholder="Ex.: Leva da manhã" maxlength="80" autocapitalize="sentences" enterkeyhint="done" />
          </div>
          <p id="batch-error" class="field__error" hidden></p>
        </form>
      `,
      footerHtml: `
        <div id="batch-total-summary" style="font-size:0.88rem;font-weight:700;color:var(--text-secondary);text-align:center;" class="tabular">
          Nenhuma unidade preenchida ainda
        </div>
        <button type="submit" form="batch-replenish-form" id="btn-batch-submit" class="btn btn--primary btn--full">Salvar Leva do Dia</button>
      `,
      onMount: ({ body, footer, close }) => {
        const form = /** @type {HTMLFormElement} */ (body.querySelector('#batch-replenish-form'));
        const noteInput = /** @type {HTMLInputElement} */ (body.querySelector('#batch-note'));
        const errEl = /** @type {HTMLElement} */ (body.querySelector('#batch-error'));
        const summaryEl = /** @type {HTMLElement} */ (footer.querySelector('#batch-total-summary'));
        const submitBtn = /** @type {HTMLButtonElement} */ (footer.querySelector('#btn-batch-submit'));

        const qtyInputs = Array.from(body.querySelectorAll('[data-batch-qty]')).map(
          (el) => /** @type {HTMLInputElement} */ (el)
        );
        const inputById = new Map(
          qtyInputs.map((el) => [el.getAttribute('data-batch-qty') || '', el])
        );

        const updateSummary = () => {
          let totalUnits = 0;
          let flavorCount = 0;
          for (const input of qtyInputs) {
            const val = Number.parseInt(input.value || '0', 10);
            if (Number.isInteger(val) && val > 0) {
              totalUnits += val;
              flavorCount += 1;
            }
          }
          summaryEl.textContent =
            totalUnits > 0
              ? `Total da leva: +${totalUnits} unidades em ${flavorCount} ${flavorCount === 1 ? 'sabor' : 'sabores'}`
              : 'Nenhuma unidade preenchida ainda';
        };

        for (const btn of Array.from(body.querySelectorAll('[data-batch-add]'))) {
          btn.addEventListener('click', () => {
            const id = btn.getAttribute('data-batch-add') || '';
            const step = Number.parseInt(btn.getAttribute('data-batch-step') || '10', 10);
            const targetInput = inputById.get(id);
            if (!targetInput) return;
            const current = Number.parseInt(targetInput.value || '0', 10) || 0;
            targetInput.value = String(current + step);
            clearFieldError(errEl, [targetInput]);
            updateSummary();
          });
        }

        for (const input of qtyInputs) {
          input.addEventListener('input', () => {
            clearFieldError(errEl, [input]);
            updateSummary();
          });
        }

        form.addEventListener('submit', async (e) => {
          e.preventDefault();
          if (submitBtn.disabled) return;
          clearFieldError(errEl, qtyInputs);

          /** @type {Array<{ flavorId: string, qty: number }>} */
          const entries = [];
          for (const input of qtyInputs) {
            const raw = input.value.trim();
            if (!raw) continue;
            const qty = Number.parseInt(raw, 10);
            if (!Number.isInteger(qty) || qty < 0) {
              showFieldError(errEl, 'Informe quantidades inteiras maiores ou iguais a zero.', input);
              return;
            }
            if (qty > 0) {
              const id = input.getAttribute('data-batch-qty') || '';
              entries.push({ flavorId: id, qty });
            }
          }

          if (entries.length === 0) {
            showFieldError(errEl, 'Preencha pelo menos 1 sabor para salvar a leva.');
            return;
          }

          submitBtn.disabled = true;
          submitBtn.textContent = 'Salvando leva...';
          try {
            const res = await stockService.replenishBatch(entries, noteInput.value);
            vibrate([12, 24, 12], store.state.settings.hapticsEnabled);
            close();
            await refreshAll();
            shell.showToast({
              message: `Leva registrada: +${res.totalAddedQty} sacolés no freezer!`,
            });
          } catch (err) {
            submitBtn.disabled = false;
            submitBtn.textContent = 'Salvar Leva do Dia';
            showFieldError(errEl, err instanceof Error ? err.message : 'Erro ao salvar reposição em lote.');
          }
        });
      },
    });
  }

  /**
   * Abre folha para reajuste de preços em lote (`stockService.bulkAdjustPrices`).
   */
  function openBulkPriceSheet() {
    const activeFlavors = store.state.flavors.filter((f) => f.isActive !== false);
    if (activeFlavors.length === 0) {
      shell.showToast({ message: 'Nenhum sabor ativo para reajustar preço.' });
      return;
    }

    const categories = Array.from(
      new Set(activeFlavors.map((f) => f.category).filter(Boolean))
    ).sort((a, b) => a.localeCompare(b, 'pt-BR'));

    let direction = 1; // 1 = Aumentar, -1 = Reduzir

    openBottomSheet({
      title: 'Reajustar Preços em Lote',
      bodyHtml: `
        <form id="bulk-price-form" class="stack-md">
          <div class="field">
            <label class="field__label" for="bp-category">Aplicar em qual grupo?</label>
            <select id="bp-category" class="select">
              <option value="ALL">Todos os sabores ativos (${activeFlavors.length})</option>
              ${categories
                .map((c) => {
                  const count = activeFlavors.filter((f) => f.category === c).length;
                  return `<option value="${escapeHtml(c)}">${escapeHtml(c)} (${count})</option>`;
                })
                .join('')}
            </select>
          </div>

          <div class="segmented" id="bp-dir-seg">
            <button type="button" class="segmented__btn segmented__btn--active" data-bp-dir="1" aria-pressed="true">Aumentar (+)</button>
            <button type="button" class="segmented__btn" data-bp-dir="-1" aria-pressed="false">Reduzir (−)</button>
          </div>

          <div class="field">
            <label class="field__label" for="bp-amount">Valor do reajuste por sacolé (R$)</label>
            <input id="bp-amount" class="input input--lg" type="text" placeholder="0,50" required enterkeyhint="done" />
            <div class="quick-chips-row" style="margin-top:4px;">
              <button type="button" class="chip" data-bp-preset="50">R$ 0,50</button>
              <button type="button" class="chip" data-bp-preset="100">R$ 1,00</button>
              <button type="button" class="chip" data-bp-preset="200">R$ 2,00</button>
            </div>
          </div>

          <div id="bp-preview" class="alert-box alert-box--info" hidden></div>
          <p id="bp-error" class="field__error" hidden></p>
        </form>
      `,
      footerHtml: `
        <button type="submit" form="bulk-price-form" id="btn-bp-submit" class="btn btn--primary btn--full">Aplicar Reajuste</button>
      `,
      onMount: ({ body, footer, close }) => {
        const form = /** @type {HTMLFormElement} */ (body.querySelector('#bulk-price-form'));
        const catSelect = /** @type {HTMLSelectElement} */ (body.querySelector('#bp-category'));
        const amountInput = /** @type {HTMLInputElement} */ (body.querySelector('#bp-amount'));
        const previewEl = /** @type {HTMLElement} */ (body.querySelector('#bp-preview'));
        const errEl = /** @type {HTMLElement} */ (body.querySelector('#bp-error'));
        const submitBtn = /** @type {HTMLButtonElement} */ (footer.querySelector('#btn-bp-submit'));

        const updatePreview = (cents) => {
          if (!cents || cents <= 0) {
            previewEl.hidden = true;
            return;
          }
          const cat = catSelect.value;
          const targets = activeFlavors.filter((f) => cat === 'ALL' || f.category === cat);
          const delta = cents * direction;
          const sample = targets[0];
          const minViolation = targets.find((f) => f.unitPriceCents + delta < 10);

          previewEl.hidden = false;
          if (minViolation) {
            previewEl.className = 'alert-box alert-box--danger';
            previewEl.innerHTML = `<span>O sabor <strong>${escapeHtml(minViolation.name)}</strong> ficaria abaixo de R$ 0,10.</span>`;
          } else if (sample) {
            previewEl.className = 'alert-box alert-box--info';
            previewEl.innerHTML = `<span><strong>${targets.length}</strong> ${targets.length === 1 ? 'sabor será atualizado' : 'sabores serão atualizados'} (ex.: ${escapeHtml(sample.name)} de ${formatCents(sample.unitPriceCents)} para ${formatCents(sample.unitPriceCents + delta)}).</span>`;
          }
        };

        const amountCtrl = bindCurrencyInput(amountInput, {
          initialCents: 50,
          onChangeCents: (cents) => {
            clearFieldError(errEl, [amountInput]);
            updatePreview(cents);
          },
        });

        updatePreview(amountCtrl.getCents());

        for (const btn of Array.from(body.querySelectorAll('[data-bp-dir]'))) {
          btn.addEventListener('click', () => {
            direction = btn.getAttribute('data-bp-dir') === '-1' ? -1 : 1;
            for (const b of Array.from(body.querySelectorAll('[data-bp-dir]'))) {
              const active = b === btn;
              b.classList.toggle('segmented__btn--active', active);
              b.setAttribute('aria-pressed', active ? 'true' : 'false');
            }
            updatePreview(amountCtrl.getCents());
          });
        }

        for (const chip of Array.from(body.querySelectorAll('[data-bp-preset]'))) {
          chip.addEventListener('click', () => {
            const cents = Number.parseInt(chip.getAttribute('data-bp-preset') || '50', 10);
            amountCtrl.setCents(cents);
          });
        }

        catSelect.addEventListener('change', () => updatePreview(amountCtrl.getCents()));

        form.addEventListener('submit', async (e) => {
          e.preventDefault();
          if (submitBtn.disabled) return;
          clearFieldError(errEl, [amountInput]);

          const cents = amountCtrl.getCents();
          if (!cents || cents <= 0) {
            showFieldError(errEl, 'Informe um valor de reajuste maior que zero.', amountInput);
            return;
          }

          const deltaCents = cents * direction;
          submitBtn.disabled = true;
          submitBtn.textContent = 'Atualizando...';
          try {
            const res = await stockService.bulkAdjustPrices({
              deltaCents,
              category: catSelect.value,
            });
            vibrate(12, store.state.settings.hapticsEnabled);
            close();
            await refreshAll();
            shell.showToast({
              message: `Preço atualizado em ${res.updatedCount} ${res.updatedCount === 1 ? 'sabor' : 'sabores'}!`,
            });
          } catch (err) {
            submitBtn.disabled = false;
            submitBtn.textContent = 'Aplicar Reajuste';
            showFieldError(errEl, err instanceof Error ? err.message : 'Erro ao reajustar preços.');
          }
        });
      },
    });
  }

  /**
   * Abre folha de gerenciamento de Combos Promocionais (`comboService`).
   */
  async function openCombosSheet() {
    if (!comboService || openingAsyncSheet) return;
    openingAsyncSheet = true;
    /** @type {Array<any>} */
    let combos = [];
    try {
      combos = await comboService.listCombos();
    } catch (err) {
      openingAsyncSheet = false;
      shell.showToast({
        message: err instanceof Error ? err.message : 'Erro ao carregar combos.',
        tone: 'danger',
      });
      return;
    } finally {
      openingAsyncSheet = false;
    }

    const activeFlavors = store.state.flavors.filter((f) => f.isActive !== false);
    const categories = Array.from(
      new Set(activeFlavors.map((f) => f.category).filter(Boolean))
    ).sort((a, b) => a.localeCompare(b, 'pt-BR'));

    const renderComboListHtml = (list) => {
      if (list.length === 0) {
        return `<p style="font-size:0.9rem;color:var(--text-muted);">Nenhum combo promocional criado ainda.</p>`;
      }
      return list
        .map((c) => {
          const safeId = escapeHtml(c.id);
          const isActive = c.isActive !== false;
          const catLabel = !c.category || c.category === 'ALL' ? 'Qualquer sabor' : c.category;
          return `
            <div class="card stack-sm" style="padding:12px;">
              <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px;">
                <div style="min-width:0;">
                  <strong style="word-break:break-word;">${escapeHtml(c.name)}</strong>
                  <div style="font-size:0.82rem;color:var(--text-muted);">
                    ${c.minQty} un por <strong class="tabular">${formatCents(c.promoTotalCents)}</strong> · ${escapeHtml(catLabel)}
                  </div>
                </div>
                <span class="badge ${isActive ? 'badge--success' : 'badge--neutral'}">${isActive ? 'Ativo' : 'Pausado'}</span>
              </div>
              <div style="display:flex;gap:8px;flex-wrap:wrap;">
                <button type="button" class="btn btn--secondary btn--sm" data-combo-toggle="${safeId}" style="flex:1;">
                  ${isActive ? 'Pausar combo' : 'Ativar combo'}
                </button>
                <button type="button" class="btn btn--danger-outline btn--sm" data-combo-delete="${safeId}" aria-label="Excluir combo ${escapeHtml(c.name)}">
                  ${ICONS.trash} Excluir
                </button>
              </div>
            </div>
          `;
        })
        .join('');
    };

    openBottomSheet({
      title: 'Combos Promocionais',
      bodyHtml: `
        <div class="alert-box alert-box--info">
          <span>Combos ativos são aplicados automaticamente na tela <strong>Vender</strong> ao atingir a quantidade mínima.</span>
        </div>

        <div id="combos-list-host" class="stack-sm">
          ${renderComboListHtml(combos)}
        </div>

        <div class="divider-line"></div>

        <form id="new-combo-form" class="stack-md">
          <strong style="font-size:0.96rem;">Criar novo combo</strong>
          <div class="field">
            <label class="field__label" for="cb-name">Nome do combo</label>
            <input id="cb-name" class="input" type="text" placeholder="Ex.: 3 por R$ 10" required maxlength="50" autocapitalize="sentences" enterkeyhint="next" />
          </div>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;">
            <div class="field">
              <label class="field__label" for="cb-qty">Quantidade (un)</label>
              <input id="cb-qty" class="input tabular" type="number" inputmode="numeric" min="2" step="1" value="3" required enterkeyhint="next" />
            </div>
            <div class="field">
              <label class="field__label" for="cb-price">Preço fechado (R$)</label>
              <input id="cb-price" class="input tabular" type="text" placeholder="10,00" required enterkeyhint="done" />
            </div>
          </div>
          <div class="field">
            <label class="field__label" for="cb-category">Categoria participante</label>
            <select id="cb-category" class="select">
              <option value="ALL">Qualquer sabor ativo</option>
              ${categories.map((c) => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join('')}
            </select>
          </div>
          <p id="cb-error" class="field__error" hidden></p>
          <button type="submit" id="btn-cb-submit" class="btn btn--primary btn--full">Salvar Novo Combo</button>
        </form>
      `,
      onMount: ({ body }) => {
        const listHost = /** @type {HTMLElement} */ (body.querySelector('#combos-list-host'));
        const form = /** @type {HTMLFormElement} */ (body.querySelector('#new-combo-form'));
        const nameInput = /** @type {HTMLInputElement} */ (body.querySelector('#cb-name'));
        const qtyInput = /** @type {HTMLInputElement} */ (body.querySelector('#cb-qty'));
        const priceInput = /** @type {HTMLInputElement} */ (body.querySelector('#cb-price'));
        const catSelect = /** @type {HTMLSelectElement} */ (body.querySelector('#cb-category'));
        const errEl = /** @type {HTMLElement} */ (body.querySelector('#cb-error'));
        const submitBtn = /** @type {HTMLButtonElement} */ (body.querySelector('#btn-cb-submit'));

        const priceCtrl = bindCurrencyInput(priceInput, { initialCents: 1000 });

        const reloadCombos = async () => {
          const fresh = await comboService.listCombos();
          listHost.innerHTML = renderComboListHtml(fresh);
          await refreshAll();
        };

        listHost.addEventListener('click', async (e) => {
          const target = /** @type {HTMLElement} */ (e.target);
          const toggleBtn = /** @type {HTMLButtonElement | null} */ (target.closest('[data-combo-toggle]'));
          if (toggleBtn && !toggleBtn.disabled) {
            const id = toggleBtn.getAttribute('data-combo-toggle') || '';
            toggleBtn.disabled = true;
            try {
              await comboService.toggleCombo(id);
              await reloadCombos();
              shell.showToast({ message: 'Status do combo atualizado.' });
            } catch (err) {
              toggleBtn.disabled = false;
              shell.showToast({
                message: err instanceof Error ? err.message : 'Erro ao atualizar combo.',
                tone: 'danger',
              });
            }
            return;
          }

          const delBtn = /** @type {HTMLButtonElement | null} */ (target.closest('[data-combo-delete]'));
          if (delBtn && !delBtn.disabled) {
            const id = delBtn.getAttribute('data-combo-delete') || '';
            delBtn.disabled = true;
            try {
              await comboService.deleteCombo(id);
              await reloadCombos();
              shell.showToast({ message: 'Combo removido.' });
            } catch (err) {
              delBtn.disabled = false;
              shell.showToast({
                message: err instanceof Error ? err.message : 'Erro ao excluir combo.',
                tone: 'danger',
              });
            }
          }
        });

        form.addEventListener('submit', async (e) => {
          e.preventDefault();
          if (submitBtn.disabled) return;
          clearFieldError(errEl, [nameInput, qtyInput, priceInput]);

          const minQty = Number.parseInt(qtyInput.value || '0', 10);
          const promoTotalCents = priceCtrl.getCents();

          if (!nameInput.value.trim()) {
            showFieldError(errEl, 'Informe o nome do combo.', nameInput);
            return;
          }
          if (!Number.isInteger(minQty) || minQty < 2) {
            showFieldError(errEl, 'A quantidade mínima deve ser pelo menos 2.', qtyInput);
            return;
          }
          if (!promoTotalCents || promoTotalCents <= 0) {
            showFieldError(errEl, 'Informe o preço fechado maior que zero.', priceInput);
            return;
          }

          submitBtn.disabled = true;
          submitBtn.textContent = 'Salvando...';
          try {
            await comboService.createCombo({
              name: nameInput.value,
              category: catSelect.value,
              minQty,
              promoTotalCents,
            });
            vibrate(12, store.state.settings.hapticsEnabled);
            nameInput.value = '';
            await reloadCombos();
            shell.showToast({ message: 'Combo promocional criado!' });
          } catch (err) {
            showFieldError(errEl, err instanceof Error ? err.message : 'Erro ao criar combo.');
          } finally {
            submitBtn.disabled = false;
            submitBtn.textContent = 'Salvar Novo Combo';
          }
        });
      },
    });
  }

  /**
   * Abre formulário de cadastro de nova Encomenda Agendada (`orderService.createOrder`).
   */
  function openNewOrderSheet() {
    const activeFlavors = store.state.flavors.filter((f) => f.isActive !== false);
    const tomorrowKey = addDaysToLocalKey(1);
    const plus7Key = addDaysToLocalKey(7);
    const fridayKey = getNextWeekdayDate(5);

    const flavorPickerHtml =
      activeFlavors.length > 0
        ? `
        <div class="field">
          <span class="field__label">Sabores da encomenda (opcional)</span>
          <div class="stack-sm">
            ${activeFlavors
              .map((f) => {
                const safeId = escapeHtml(f.id);
                return `
                  <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 10px;border:1px solid var(--border-subtle);border-radius:var(--radius-sm);">
                    <div style="min-width:0;flex:1;">
                      <div style="font-weight:700;font-size:0.9rem;word-break:break-word;">${escapeHtml(f.name)}</div>
                      <div style="font-size:0.78rem;color:var(--text-muted);" class="tabular">${formatCents(f.unitPriceCents)}/un</div>
                    </div>
                    <input type="number" class="input tabular" style="width:76px;text-align:center;" data-ord-flavor-qty="${safeId}" min="0" step="1" inputmode="numeric" placeholder="0" aria-label="Quantidade de ${escapeHtml(f.name)}" />
                  </div>
                `;
              })
              .join('')}
          </div>
        </div>
      `
        : '';

    openBottomSheet({
      title: 'Nova Encomenda / Reserva',
      bodyHtml: `
        <form id="new-order-form" class="stack-md">
          <div class="field">
            <label class="field__label" for="ord-customer">Nome do cliente (obrigatório)</label>
            <input id="ord-customer" class="input" type="text" placeholder="Ex.: Ana Paula (Festa)" required maxlength="80" autocapitalize="words" enterkeyhint="next" />
          </div>

          <div class="field">
            <label class="field__label" for="ord-phone">WhatsApp (opcional)</label>
            <input id="ord-phone" class="input" type="tel" inputmode="tel" placeholder="(11) 99999-9999" enterkeyhint="next" />
          </div>

          <div class="field">
            <label class="field__label" for="ord-date">Data de entrega (obrigatória)</label>
            <input id="ord-date" class="input" type="date" value="${escapeHtml(tomorrowKey)}" required />
            <div class="quick-chips-row" style="margin-top:4px;">
              <button type="button" class="chip chip--active" data-ord-date-preset="${escapeHtml(tomorrowKey)}">Amanhã</button>
              <button type="button" class="chip" data-ord-date-preset="${escapeHtml(fridayKey)}">Sexta</button>
              <button type="button" class="chip" data-ord-date-preset="${escapeHtml(plus7Key)}">+7d</button>
            </div>
          </div>

          ${flavorPickerHtml}

          <div class="field">
            <label class="field__label" for="ord-desc">Descrição do pedido (opcional se marcou sabores)</label>
            <input id="ord-desc" class="input" type="text" placeholder="Ex.: 50 mini sacolés sortidos" maxlength="140" autocapitalize="sentences" enterkeyhint="next" />
          </div>

          <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;">
            <div class="field">
              <label class="field__label" for="ord-total">Valor total (R$)</label>
              <input id="ord-total" class="input tabular" type="text" placeholder="0,00" required enterkeyhint="next" />
            </div>
            <div class="field">
              <label class="field__label" for="ord-deposit">Sinal pago (R$)</label>
              <input id="ord-deposit" class="input tabular" type="text" placeholder="0,00" enterkeyhint="next" />
            </div>
          </div>

          <div class="field">
            <label class="field__label" for="ord-note">Observação (opcional)</label>
            <input id="ord-note" class="input" type="text" placeholder="Ex.: Retira às 14h" maxlength="120" autocapitalize="sentences" enterkeyhint="done" />
          </div>

          <p id="ord-error" class="field__error" hidden></p>
        </form>
      `,
      footerHtml: `
        <button type="submit" form="new-order-form" id="btn-ord-submit" class="btn btn--primary btn--full">Salvar Encomenda</button>
        <button type="button" id="btn-ord-back" class="btn btn--secondary btn--full">${ICONS.arrowBack} Voltar para lista</button>
      `,
      onMount: ({ body, footer, close }) => {
        const form = /** @type {HTMLFormElement} */ (body.querySelector('#new-order-form'));
        const customerInput = /** @type {HTMLInputElement} */ (body.querySelector('#ord-customer'));
        const phoneInput = /** @type {HTMLInputElement} */ (body.querySelector('#ord-phone'));
        const dateInput = /** @type {HTMLInputElement} */ (body.querySelector('#ord-date'));
        const descInput = /** @type {HTMLInputElement} */ (body.querySelector('#ord-desc'));
        const totalInput = /** @type {HTMLInputElement} */ (body.querySelector('#ord-total'));
        const depositInput = /** @type {HTMLInputElement} */ (body.querySelector('#ord-deposit'));
        const noteInput = /** @type {HTMLInputElement} */ (body.querySelector('#ord-note'));
        const errEl = /** @type {HTMLElement} */ (body.querySelector('#ord-error'));
        const submitBtn = /** @type {HTMLButtonElement} */ (footer.querySelector('#btn-ord-submit'));
        const backBtn = /** @type {HTMLButtonElement} */ (footer.querySelector('#btn-ord-back'));

        let manualTotalEdited = false;
        const flavorById = new Map(activeFlavors.map((f) => [f.id, f]));

        const totalCtrl = bindCurrencyInput(totalInput, {
          onChangeCents: () => {
            clearFieldError(errEl, [totalInput]);
          },
        });
        totalInput.addEventListener('input', () => {
          manualTotalEdited = true;
        });

        const depositCtrl = bindCurrencyInput(depositInput, {
          onChangeCents: () => {
            clearFieldError(errEl, [depositInput]);
          },
        });

        const flavorQtyInputs = Array.from(body.querySelectorAll('[data-ord-flavor-qty]')).map(
          (el) => /** @type {HTMLInputElement} */ (el)
        );

        const recalculateFromFlavors = () => {
          if (manualTotalEdited) return;
          let sum = 0;
          for (const input of flavorQtyInputs) {
            const fid = input.getAttribute('data-ord-flavor-qty') || '';
            const flavor = flavorById.get(fid);
            const q = Number.parseInt(input.value || '0', 10);
            if (flavor && Number.isInteger(q) && q > 0) {
              sum += flavor.unitPriceCents * q;
            }
          }
          totalCtrl.setCents(sum > 0 ? sum : null);
        };

        for (const input of flavorQtyInputs) {
          input.addEventListener('input', recalculateFromFlavors);
        }

        for (const chip of Array.from(body.querySelectorAll('[data-ord-date-preset]'))) {
          chip.addEventListener('click', () => {
            const d = chip.getAttribute('data-ord-date-preset') || '';
            if (d) {
              dateInput.value = d;
              for (const c of Array.from(body.querySelectorAll('[data-ord-date-preset]'))) {
                c.classList.toggle('chip--active', c === chip);
              }
            }
          });
        }

        backBtn.addEventListener('click', () => {
          close();
          openOrdersSheet();
        });

        form.addEventListener('submit', async (e) => {
          e.preventDefault();
          if (submitBtn.disabled) return;
          clearFieldError(errEl, [customerInput, dateInput, descInput, totalInput, depositInput]);

          if (!customerInput.value.trim()) {
            showFieldError(errEl, 'Informe o nome do cliente da encomenda.', customerInput);
            return;
          }
          if (!dateInput.value) {
            showFieldError(errEl, 'Informe a data de entrega.', dateInput);
            return;
          }

          /** @type {Array<{ flavorId: string, flavorName: string, qty: number, unitPriceCents: number }>} */
          const items = [];
          for (const input of flavorQtyInputs) {
            const fid = input.getAttribute('data-ord-flavor-qty') || '';
            const flavor = flavorById.get(fid);
            const q = Number.parseInt(input.value || '0', 10);
            if (flavor && Number.isInteger(q) && q > 0) {
              items.push({
                flavorId: flavor.id,
                flavorName: flavor.name,
                qty: q,
                unitPriceCents: flavor.unitPriceCents,
              });
            }
          }

          if (items.length === 0 && !descInput.value.trim()) {
            showFieldError(errEl, 'Escolha pelo menos 1 sabor ou descreva a encomenda.', descInput);
            return;
          }

          const totalCents = totalCtrl.getCents();
          if (!totalCents || totalCents <= 0) {
            showFieldError(errEl, 'Informe o valor total maior que zero.', totalInput);
            return;
          }

          const rawDepositText = depositInput.value.trim();
          const depositCents = rawDepositText ? depositCtrl.getCents() : 0;
          if (rawDepositText && depositCents === null) {
            showFieldError(errEl, 'Informe um valor de sinal válido.', depositInput);
            return;
          }
          if ((depositCents || 0) > totalCents) {
            showFieldError(errEl, 'O sinal não pode ser maior que o total da encomenda.', depositInput);
            return;
          }

          submitBtn.disabled = true;
          submitBtn.textContent = 'Salvando...';
          try {
            await orderService.createOrder({
              customerName: customerInput.value,
              customerPhone: phoneInput.value,
              deliveryDate: dateInput.value,
              items,
              customDescription: descInput.value,
              totalCents,
              depositCents: depositCents || 0,
              note: noteInput.value,
            });
            vibrate(12, store.state.settings.hapticsEnabled);
            close();
            shell.showToast({ message: 'Encomenda agendada!' });
            await openOrdersSheet();
          } catch (err) {
            submitBtn.disabled = false;
            submitBtn.textContent = 'Salvar Encomenda';
            showFieldError(errEl, err instanceof Error ? err.message : 'Erro ao salvar encomenda.');
          }
        });
      },
    });
  }

  /**
   * Abre folha de gerenciamento de Encomendas Agendadas (`orderService`).
   * @param {'ALL' | 'PENDING' | 'READY' | 'DELIVERED' | 'CANCELLED'} [initialFilter]
   */
  async function openOrdersSheet(initialFilter = 'ALL') {
    if (!orderService || openingAsyncSheet) return;
    openingAsyncSheet = true;
    let statusFilter = initialFilter;
    /** @type {Array<any>} */
    let orders = [];
    try {
      orders = await orderService.listOrders({ status: statusFilter });
    } catch (err) {
      openingAsyncSheet = false;
      shell.showToast({
        message: err instanceof Error ? err.message : 'Erro ao carregar encomendas.',
        tone: 'danger',
      });
      return;
    } finally {
      openingAsyncSheet = false;
    }

    const renderOrdersHtml = (list) => {
      if (list.length === 0) {
        return `
          <div class="empty-state">
            <div class="empty-state__art">${ILLUSTRATIONS.partyOrder}</div>
            <div class="empty-state__title">Nenhuma encomenda neste filtro</div>
            <p class="empty-state__desc">
              Registre encomendas de festas e reservas com data de entrega e sinal sem misturar com o estoque de pronta-entrega.
            </p>
          </div>
        `;
      }

      return list
        .map((ord) => {
          const safeId = escapeHtml(ord.id);
          const itemsDesc = [
            ...(ord.items || []).map((it) => `${it.qty}x ${it.flavorName}`),
            ord.customDescription || '',
          ]
            .filter(Boolean)
            .join(' · ');

          const remaining = Math.max(0, ord.totalCents - (ord.depositCents || 0));
          const cleanWa = sanitizePhoneForWhatsApp(ord.customerPhone || '');
          const badgeClass = ORDER_BADGE_CLASSES[ord.status] || 'badge--neutral';

          return `
            <div class="order-card">
              <div class="order-card__top">
                <div class="order-card__title">
                  <span class="order-card__customer">${escapeHtml(ord.customerName)}</span>
                  <span class="order-card__date">${ICONS.calendar} Entrega: ${escapeHtml(formatDateBR(ord.deliveryDate))}</span>
                </div>
                <span class="badge ${badgeClass}">${escapeHtml(ORDER_STATUS_LABELS[ord.status] || ord.status)}</span>
              </div>

              ${itemsDesc ? `<div class="order-card__items">${escapeHtml(itemsDesc)}</div>` : ''}
              ${ord.note ? `<div style="font-size:0.8rem;color:var(--text-muted);">Obs.: ${escapeHtml(ord.note)}</div>` : ''}

              <div class="order-card__footer">
                <div>
                  <div class="order-card__total tabular">${formatCents(ord.totalCents)}</div>
                  ${
                    ord.depositCents > 0
                      ? `<div style="font-size:0.78rem;color:var(--text-muted);" class="tabular">Sinal ${formatCents(ord.depositCents)} · Falta ${formatCents(remaining)}</div>`
                      : ''
                  }
                </div>
                <div class="order-card__actions">
                  ${
                    ord.status === 'PENDING'
                      ? `<button type="button" class="btn btn--primary btn--sm" data-ord-status="${safeId}" data-next-status="READY">Marcar Pronta</button>`
                      : ''
                  }
                  ${
                    ord.status === 'READY'
                      ? `<button type="button" class="btn btn--success btn--sm" data-ord-status="${safeId}" data-next-status="DELIVERED">Entregue</button>`
                      : ''
                  }
                  ${
                    ord.status === 'PENDING' || ord.status === 'READY'
                      ? `<button type="button" class="btn btn--secondary btn--sm" data-ord-status="${safeId}" data-next-status="CANCELLED">Cancelar</button>`
                      : ''
                  }
                  ${
                    cleanWa
                      ? `<a href="https://wa.me/${escapeHtml(cleanWa)}" target="_blank" rel="noopener noreferrer" class="btn btn--secondary btn--sm" aria-label="Abrir WhatsApp de ${escapeHtml(ord.customerName)}">${ICONS.whatsapp}</a>`
                      : ''
                  }
                  <button type="button" class="btn btn--danger-outline btn--sm" data-ord-delete="${safeId}" aria-label="Excluir encomenda de ${escapeHtml(ord.customerName)}">${ICONS.trash}</button>
                </div>
              </div>
            </div>
          `;
        })
        .join('');
    };

    openBottomSheet({
      title: 'Encomendas Agendadas',
      bodyHtml: `
        <div class="chip-row" id="ord-filter-chips">
          <button type="button" class="chip ${statusFilter === 'ALL' ? 'chip--active' : ''}" data-ord-filter="ALL">Todas</button>
          <button type="button" class="chip ${statusFilter === 'PENDING' ? 'chip--active' : ''}" data-ord-filter="PENDING">Pendentes</button>
          <button type="button" class="chip ${statusFilter === 'READY' ? 'chip--active' : ''}" data-ord-filter="READY">Prontas</button>
          <button type="button" class="chip ${statusFilter === 'DELIVERED' ? 'chip--active' : ''}" data-ord-filter="DELIVERED">Entregues</button>
        </div>

        <div id="ord-list-host" class="stack-sm">
          ${renderOrdersHtml(orders)}
        </div>
      `,
      footerHtml: `
        <button type="button" id="btn-open-new-order" class="btn btn--primary btn--full">+ Nova Encomenda</button>
      `,
      onMount: ({ body, footer, close }) => {
        const filterHost = /** @type {HTMLElement} */ (body.querySelector('#ord-filter-chips'));
        const listHost = /** @type {HTMLElement} */ (body.querySelector('#ord-list-host'));

        const reloadOrders = async () => {
          const fresh = await orderService.listOrders({ status: statusFilter });
          listHost.innerHTML = renderOrdersHtml(fresh);
        };

        filterHost.addEventListener('click', async (e) => {
          const target = /** @type {HTMLElement} */ (e.target);
          const chip = target.closest('[data-ord-filter]');
          if (!chip) return;
          statusFilter = /** @type {any} */ (chip.getAttribute('data-ord-filter') || 'ALL');
          for (const c of Array.from(filterHost.querySelectorAll('[data-ord-filter]'))) {
            c.classList.toggle('chip--active', c === chip);
          }
          try {
            await reloadOrders();
          } catch (err) {
            shell.showToast({
              message: err instanceof Error ? err.message : 'Erro ao filtrar encomendas.',
              tone: 'danger',
            });
          }
        });

        listHost.addEventListener('click', async (e) => {
          const target = /** @type {HTMLElement} */ (e.target);

          const statusBtn = /** @type {HTMLButtonElement | null} */ (target.closest('[data-ord-status]'));
          if (statusBtn && !statusBtn.disabled) {
            const id = statusBtn.getAttribute('data-ord-status') || '';
            const nextStatus = /** @type {any} */ (statusBtn.getAttribute('data-next-status'));
            statusBtn.disabled = true;
            try {
              await orderService.updateOrderStatus(id, nextStatus);
              vibrate(10, store.state.settings.hapticsEnabled);
              await reloadOrders();
              shell.showToast({ message: `Status atualizado para ${ORDER_STATUS_LABELS[nextStatus] || nextStatus}.` });
            } catch (err) {
              statusBtn.disabled = false;
              shell.showToast({
                message: err instanceof Error ? err.message : 'Erro ao atualizar encomenda.',
                tone: 'danger',
              });
            }
            return;
          }

          const delBtn = /** @type {HTMLButtonElement | null} */ (target.closest('[data-ord-delete]'));
          if (delBtn && !delBtn.disabled) {
            const id = delBtn.getAttribute('data-ord-delete') || '';
            delBtn.disabled = true;
            try {
              const ok = await confirmActionSheet({
                title: 'Excluir encomenda?',
                messageHtml: `<p>Deseja remover definitivamente esta encomenda da lista?</p>`,
                confirmLabel: 'Excluir',
                tone: 'danger',
              });
              if (ok) {
                await orderService.deleteOrder(id);
                shell.showToast({ message: 'Encomenda removida.' });
              }
              await openOrdersSheet(statusFilter);
            } catch (err) {
              delBtn.disabled = false;
              shell.showToast({
                message: err instanceof Error ? err.message : 'Erro ao excluir encomenda.',
                tone: 'danger',
              });
            }
          }
        });

        footer.querySelector('#btn-open-new-order')?.addEventListener('click', () => {
          close();
          openNewOrderSheet();
        });
      },
    });
  }

  /**
   * Abre folha da Bolsa Térmica / Isopor (`loadCooler` e `returnCoolerToFreezer`).
   */
  function openCoolerSheet() {
    const activeFlavors = store.state.flavors.filter((f) => f.isActive !== false);
    const totalCooler = activeFlavors.reduce((s, f) => s + Math.max(0, Math.trunc(f.coolerQty ?? 0)), 0);
    const totalStock = activeFlavors.reduce((s, f) => s + Math.max(0, Math.trunc(f.stockQty ?? 0)), 0);

    if (activeFlavors.length === 0 || (totalStock <= 0 && totalCooler <= 0)) {
      openBottomSheet({
        title: 'Bolsa Térmica / Isopor',
        bodyHtml: `
          <div class="empty-state">
            <div class="empty-state__art">${ILLUSTRATIONS.coolerBag}</div>
            <div class="empty-state__title">Sem sacolés disponíveis para a bolsa</div>
            <p class="empty-state__desc">
              Repor o freezer primeiro permite separar quantos sacolés você vai levar na bolsa térmica para vender na rua.
            </p>
          </div>
        `,
        footerHtml: `<button type="button" class="btn btn--primary btn--full" data-close-cooler>Entendi</button>`,
        onMount: ({ footer, close }) => {
          footer.querySelector('[data-close-cooler]')?.addEventListener('click', close);
        },
      });
      return;
    }

    const rowsHtml = activeFlavors
      .map((f) => {
        const safeId = escapeHtml(f.id);
        const coolerQty = Math.max(0, Math.trunc(f.coolerQty ?? 0));
        const freeInFreezer = Math.max(0, Math.trunc(f.stockQty) - coolerQty);
        return `
          <div class="card stack-sm" style="padding:10px 12px;">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
              <div style="min-width:0;">
                <div style="display:flex;align-items:center;gap:8px;">
                  <span class="flavor-dot" style="background:${safeHexColor(f.colorTag)};"></span>
                  <strong style="word-break:break-word;">${escapeHtml(f.name)}</strong>
                </div>
                <div style="font-size:0.8rem;color:var(--text-muted);margin-top:2px;" class="tabular">
                  Na bolsa: <strong>${coolerQty}</strong> · Livre no freezer: <strong>${freeInFreezer}</strong>
                </div>
              </div>
              <input
                type="number"
                class="input tabular"
                style="width:82px;text-align:center;"
                data-cooler-load="${safeId}"
                inputmode="numeric"
                min="0"
                max="${freeInFreezer}"
                step="1"
                placeholder="+0"
                ${freeInFreezer <= 0 ? 'disabled' : ''}
                aria-label="Adicionar de ${escapeHtml(f.name)} na bolsa"
              />
            </div>
            ${
              coolerQty > 0
                ? `<button type="button" class="btn btn--secondary btn--sm" data-cooler-return="${safeId}" data-cooler-qty="${coolerQty}">Devolver ${coolerQty} un ao freezer</button>`
                : ''
            }
          </div>
        `;
      })
      .join('');

    openBottomSheet({
      title: 'Bolsa Térmica / Isopor',
      bodyHtml: `
        <div class="card" style="display:flex;align-items:center;gap:12px;">
          <div style="width:74px;flex-shrink:0;">${ILLUSTRATIONS.coolerBag}</div>
          <div style="min-width:0;">
            <div style="font-weight:800;font-size:1.05rem;" class="tabular">${totalCooler} un na bolsa térmica</div>
            <div style="font-size:0.82rem;color:var(--text-secondary);" class="tabular">Total geral no estoque: ${totalStock} un</div>
          </div>
        </div>

        <form id="cooler-manage-form" class="stack-sm">
          ${rowsHtml}
          <p id="cm-error" class="field__error" hidden></p>
        </form>
      `,
      footerHtml: `
        <button type="submit" form="cooler-manage-form" id="btn-cm-submit" class="btn btn--primary btn--full">Carregar na Bolsa</button>
      `,
      onMount: ({ body, footer, close }) => {
        const form = /** @type {HTMLFormElement} */ (body.querySelector('#cooler-manage-form'));
        const errEl = /** @type {HTMLElement} */ (body.querySelector('#cm-error'));
        const submitBtn = /** @type {HTMLButtonElement} */ (footer.querySelector('#btn-cm-submit'));

        form.addEventListener('click', async (e) => {
          const target = /** @type {HTMLElement} */ (e.target);
          const retBtn = /** @type {HTMLButtonElement | null} */ (target.closest('[data-cooler-return]'));
          if (!retBtn || retBtn.disabled) return;
          const id = retBtn.getAttribute('data-cooler-return') || '';
          const qty = Number.parseInt(retBtn.getAttribute('data-cooler-qty') || '0', 10);
          if (!id || qty <= 0) return;

          retBtn.disabled = true;
          retBtn.textContent = 'Devolvendo...';
          try {
            await stockService.returnCoolerToFreezer(id, qty);
            vibrate(10, store.state.settings.hapticsEnabled);
            await refreshAll();
            close();
            shell.showToast({ message: `${qty} un devolvidas ao freezer.` });
            openCoolerSheet();
          } catch (err) {
            retBtn.disabled = false;
            retBtn.textContent = `Devolver ${qty} un ao freezer`;
            showFieldError(errEl, err instanceof Error ? err.message : 'Erro ao devolver ao freezer.');
          }
        });

        form.addEventListener('submit', async (e) => {
          e.preventDefault();
          if (submitBtn.disabled) return;
          clearFieldError(errEl);

          /** @type {Array<{ flavorId: string, qty: number }>} */
          const entries = [];
          for (const input of Array.from(body.querySelectorAll('[data-cooler-load]'))) {
            const el = /** @type {HTMLInputElement} */ (input);
            const raw = el.value.trim();
            if (!raw) continue;
            const qty = Number.parseInt(raw, 10);
            if (!Number.isInteger(qty) || qty < 0) {
              showFieldError(errEl, 'Informe quantidades inteiras válidas.', el);
              return;
            }
            if (qty > 0) {
              entries.push({ flavorId: el.getAttribute('data-cooler-load') || '', qty });
            }
          }

          if (entries.length === 0) {
            showFieldError(errEl, 'Informe pelo menos 1 sabor para carregar na bolsa.');
            return;
          }

          submitBtn.disabled = true;
          submitBtn.textContent = 'Carregando...';
          try {
            await stockService.loadCooler(entries);
            vibrate(12, store.state.settings.hapticsEnabled);
            close();
            await refreshAll();
            shell.showToast({ message: 'Bolsa térmica atualizada!' });
          } catch (err) {
            submitBtn.disabled = false;
            submitBtn.textContent = 'Carregar na Bolsa';
            showFieldError(errEl, err instanceof Error ? err.message : 'Erro ao carregar bolsa.');
          }
        });
      },
    });
  }

  /**
   * Abre menu compacto de ferramentas secundárias do Estoque (sem poluir a barra principal).
   */
  function openStockToolsSheet() {
    const coolerEnabled = Boolean(store.state.settings.coolerModeEnabled);
    openBottomSheet({
      title: 'Ferramentas do Estoque',
      bodyHtml: `
        <div class="stack-sm">
          <button type="button" class="btn btn--secondary btn--full" style="justify-content:flex-start;" data-tool-action="orders">
            ${ICONS.calendar} Encomendas Agendadas (Festas e Reservas)
          </button>
          <button type="button" class="btn btn--secondary btn--full" style="justify-content:flex-start;" data-tool-action="combos">
            ${ICONS.combo} Combos Promocionais (ex.: 3 por R$ 10)
          </button>
          <button type="button" class="btn btn--secondary btn--full" style="justify-content:flex-start;" data-tool-action="prices">
            ${ICONS.tag} Reajustar Preços em Lote
          </button>
          ${
            coolerEnabled
              ? `<button type="button" class="btn btn--secondary btn--full" style="justify-content:flex-start;" data-tool-action="cooler">
                  ${ICONS.cooler} Gerenciar Bolsa Térmica / Isopor
                </button>`
              : ''
          }
        </div>
      `,
      onMount: ({ body, close }) => {
        body.addEventListener('click', (e) => {
          const target = /** @type {HTMLElement} */ (e.target);
          const btn = target.closest('[data-tool-action]');
          if (!btn) return;
          const action = btn.getAttribute('data-tool-action');
          close();
          if (action === 'orders') openOrdersSheet();
          else if (action === 'combos') openCombosSheet();
          else if (action === 'prices') openBulkPriceSheet();
          else if (action === 'cooler') openCoolerSheet();
        });
      },
    });
  }

  /**
   * Atualiza o bloco de alertas superiores (Giro rápido clicável + sabores parados).
   * @param {HTMLElement | null} alertsWrap
   * @param {Array<any>} suggestions
   * @param {any} velocityStats
   */
  function renderAlertsWrap(alertsWrap, suggestions, velocityStats) {
    if (!alertsWrap) return;
    const slowMovers = Array.isArray(velocityStats?.slowMovers)
      ? velocityStats.slowMovers.slice(0, 3)
      : [];

    const giroHtml =
      suggestions.length > 0
        ? `
        <button type="button" id="btn-fast-replenish" class="alert-box alert-box--warning alert-box--actionable">
          <div>
            <strong>Giro rápido acabando (toque para repor):</strong>
            <span>${escapeHtml(suggestions.map((s) => `${s.name} (${s.stockQty} un)`).join(', '))}</span>
          </div>
          <span class="badge badge--warning" style="flex-shrink:0;">+ Repor</span>
        </button>
      `
        : '';

    const slowHtml =
      slowMovers.length > 0
        ? `
        <div class="alert-box alert-box--info">
          <div>
            <strong>Sem saída nos últimos ${velocityStats.windowDays || 14} dias:</strong>
            <span>${escapeHtml(slowMovers.map((s) => `${s.name} (${s.stockQty} un)`).join(', '))}</span>
          </div>
        </div>
      `
        : '';

    alertsWrap.innerHTML = `${giroHtml}${slowHtml}`;
    alertsWrap.hidden = !giroHtml && !slowHtml;
  }

  /**
   * Atualiza os chips de filtro e contagem de Arquivados incrementalmente.
   * @param {HTMLElement | null} chipsWrap
   * @param {number} archivedCount
   */
  function renderFilterChips(chipsWrap, archivedCount) {
    if (!chipsWrap) return;
    if (store.state.stockFilter === 'ARCHIVED' && archivedCount === 0) {
      store.state.stockFilter = 'ALL';
    }
    const f = store.state.stockFilter;

    chipsWrap.innerHTML = `
      <button type="button" class="chip ${f === 'ALL' ? 'chip--active' : ''}" data-sfilter="ALL" aria-pressed="${f === 'ALL' ? 'true' : 'false'}">Todos</button>
      <button type="button" class="chip ${f === 'AVAILABLE' ? 'chip--active' : ''}" data-sfilter="AVAILABLE" aria-pressed="${f === 'AVAILABLE' ? 'true' : 'false'}">Disponíveis</button>
      <button type="button" class="chip ${f === 'LOW' ? 'chip--active' : ''}" data-sfilter="LOW" aria-pressed="${f === 'LOW' ? 'true' : 'false'}">Baixo</button>
      <button type="button" class="chip ${f === 'EMPTY' ? 'chip--active' : ''}" data-sfilter="EMPTY" aria-pressed="${f === 'EMPTY' ? 'true' : 'false'}">Zerados</button>
      ${
        archivedCount > 0
          ? `<button type="button" class="chip ${f === 'ARCHIVED' ? 'chip--active' : ''}" data-sfilter="ARCHIVED" aria-pressed="${f === 'ARCHIVED' ? 'true' : 'false'}">Arquivados (${archivedCount})</button>`
          : ''
      }
    `;
  }

  /**
   * Atualiza os botões do card principal do Estoque conforme preferências (Bolsa Térmica opt-in).
   * @param {HTMLElement | null} actionsHost
   * @param {Array<any>} activeFlavors
   */
  function renderHeroActions(actionsHost, activeFlavors) {
    if (!actionsHost) return;
    const coolerEnabled = Boolean(store.state.settings.coolerModeEnabled);
    const totalCooler = activeFlavors.reduce((s, f) => s + Math.max(0, Math.trunc(f.coolerQty ?? 0)), 0);

    actionsHost.innerHTML = `
      <button type="button" id="btn-new-flavor" class="btn btn--primary btn--sm">+ Novo Sabor</button>
      <button type="button" id="btn-batch-replenish" class="btn btn--secondary btn--sm">${ICONS.layers} Leva do Dia</button>
      <button type="button" id="btn-daily-menu" class="btn btn--secondary btn--sm">${ICONS.menuCard} Cardápio</button>
      ${
        coolerEnabled
          ? `<button type="button" id="btn-open-cooler" class="btn btn--secondary btn--sm">${ICONS.cooler} Bolsa (${totalCooler})</button>`
          : ''
      }
      <button type="button" id="btn-stock-tools" class="btn btn--secondary btn--sm">${ICONS.sparkle} Mais</button>
    `;
  }

  /**
   * Renderiza lista filtrada de estoque mantendo o foco do campo de busca.
   * @param {HTMLElement} listHost
   * @param {any} [velocityStats]
   */
  function renderStockList(listHost, velocityStats = latestVelocityStats) {
    const allFlavors = store.state.flavors;
    const activeFlavors = allFlavors.filter((f) => f.isActive !== false);
    const filter = store.state.stockFilter;
    const normQuery = normalizeText(store.state.stockSearch);
    const coolerEnabled = Boolean(store.state.settings.coolerModeEnabled);

    const items = allFlavors.filter((f) => {
      if (filter === 'ARCHIVED') {
        if (f.isActive !== false) return false;
      } else {
        if (f.isActive === false) return false;
        if (filter === 'AVAILABLE' && f.stockQty <= 0) return false;
        if (filter === 'LOW' && (f.stockQty <= 0 || f.stockQty > f.minStockAlert)) return false;
        if (filter === 'EMPTY' && f.stockQty > 0) return false;
      }
      if (normQuery && !f.normalizedName.includes(normQuery)) return false;
      return true;
    });

    if (items.length === 0) {
      let title = 'Nenhum sabor neste filtro';
      let desc = 'Tente outro filtro ou cadastre um novo sabor para o seu freezer.';
      if (!normQuery && activeFlavors.length > 0) {
        if (filter === 'EMPTY') {
          title = 'Tudo abastecido!';
          desc = 'Ótima notícia: nenhum sabor ativo está zerado no freezer agora.';
        } else if (filter === 'LOW') {
          title = 'Estoque baixo em dia!';
          desc = 'Todos os sabores ativos estão acima do limite mínimo configurado.';
        }
      }

      listHost.innerHTML = `
        <div class="empty-state">
          <div class="empty-state__art">${ILLUSTRATIONS.emptyFreezer}</div>
          <div class="empty-state__title">${escapeHtml(title)}</div>
          <p class="empty-state__desc">${escapeHtml(desc)}</p>
          <button type="button" class="btn btn--secondary btn--sm" data-reset-stock-filter>Ver todos</button>
        </div>
      `;
      return;
    }

    listHost.innerHTML = items
      .map((f) => {
        const safeId = escapeHtml(f.id);
        const safeColor = safeHexColor(f.colorTag);
        const isArchived = f.isActive === false;

        let statusBadge = `<span class="badge badge--success">Disponível</span>`;
        let qtyStyle = 'color:var(--success-text);';
        if (isArchived) {
          statusBadge = `<span class="badge badge--neutral">Arquivado</span>`;
          qtyStyle = 'color:var(--text-muted);';
        } else if (f.stockQty < 0) {
          statusBadge = `<span class="badge badge--danger">Conferir saldo</span>`;
          qtyStyle = 'color:var(--danger-text);';
        } else if (f.stockQty === 0) {
          statusBadge = `<span class="badge badge--danger">Zerado</span>`;
          qtyStyle = 'color:var(--danger-text);';
        } else if (f.stockQty <= f.minStockAlert) {
          statusBadge = `<span class="badge badge--warning">Estoque baixo</span>`;
          qtyStyle = 'color:var(--warning-text);';
        }

        const velStat = !isArchived ? velocityStats?.byFlavorId?.[f.id] : null;
        const velText = formatVelocityLabel(velStat, f.stockQty);
        const coolerQty = Math.max(0, Math.trunc(f.coolerQty ?? 0));

        return `
          <div class="card flavor-stock-card">
            <div class="flavor-stock-card__top">
              <div class="flavor-stock-card__title">
                <span class="flavor-dot" style="background:${safeColor};margin-top:4px;"></span>
                <div style="min-width:0;">
                  <div class="flavor-stock-card__name">${escapeHtml(f.name)}</div>
                  <div style="display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin-top:4px;">
                    <span class="tabular" style="font-weight:700;font-size:0.9rem;color:var(--text-secondary);">${formatCents(f.unitPriceCents)}</span>
                    ${f.category ? `<span class="badge badge--neutral">${escapeHtml(f.category)}</span>` : ''}
                    ${statusBadge}
                    ${
                      !isArchived && coolerEnabled && coolerQty > 0
                        ? `<span class="badge badge--primary tabular">${coolerQty} na bolsa</span>`
                        : ''
                    }
                  </div>
                  ${velText ? `<div class="stock-velocity tabular">${escapeHtml(velText)}</div>` : ''}
                </div>
              </div>
              <div class="flavor-stock-card__qty">
                <div class="flavor-stock-card__qty-num tabular" style="${qtyStyle}">${f.stockQty}</div>
                <div class="flavor-stock-card__qty-label">unidades</div>
              </div>
            </div>
            <div class="flavor-stock-card__actions">
              ${
                isArchived
                  ? `<button type="button" class="btn btn--success btn--sm" data-stock-restore="${safeId}">Reativar</button>`
                  : `
                    <button type="button" class="btn btn--primary btn--sm" data-stock-replenish="${safeId}">+ Repor</button>
                    <button type="button" class="btn btn--secondary btn--sm" data-stock-count="${safeId}">Conferir saldo</button>
                  `
              }
              <button type="button" class="btn btn--secondary btn--sm" data-stock-edit="${safeId}">${ICONS.edit} Editar</button>
            </div>
          </div>
        `;
      })
      .join('');
  }

  /**
   * Renderiza a tela completa de Estoque.
   * @param {HTMLElement} container
   * @param {() => boolean} isCurrent
   */
  async function render(container, isCurrent) {
    const allFlavors = store.state.flavors;
    const activeFlavors = allFlavors.filter((f) => f.isActive !== false);
    const archivedCount = allFlavors.length - activeFlavors.length;
    const totalUnits = activeFlavors.reduce((sum, f) => sum + Math.max(0, f.stockQty), 0);
    const lowOrEmptyCount = activeFlavors.filter((f) => f.stockQty <= f.minStockAlert).length;

    const [summary, velocityStats] = await Promise.all([
      reportService.getPeriodSummary('today'),
      typeof reportService.getStockVelocityStats === 'function'
        ? reportService.getStockVelocityStats()
        : Promise.resolve({ windowDays: 14, byFlavorId: {}, items: [], slowMovers: [] }),
    ]);
    if (!isCurrent()) return;

    latestVelocityStats = velocityStats;
    const suggestions = summary.productionSuggestions
      .filter((s) => s.soldLast14Days > 0)
      .slice(0, 3);
    latestSuggestions = suggestions;

    if (allFlavors.length === 0) {
      container.innerHTML = `
        <div class="empty-state" style="margin-top:16px;">
          <div class="empty-state__art">${ILLUSTRATIONS.emptyFreezer}</div>
          <div class="empty-state__title">Nenhum sabor cadastrado</div>
          <p class="empty-state__desc">
            Comece cadastrando seus sabores de sacolé e a quantidade inicial pronta no freezer.
          </p>
          <div class="stock-hero__actions" style="justify-content:center;">
            <button type="button" id="btn-empty-new-flavor" class="btn btn--primary">+ Cadastrar primeiro sabor</button>
            <button type="button" id="btn-empty-orders" class="btn btn--secondary">${ICONS.calendar} Encomendas</button>
          </div>
        </div>
      `;
      container.querySelector('#btn-empty-new-flavor')?.addEventListener('click', () => openFlavorFormSheet(null));
      container.querySelector('#btn-empty-orders')?.addEventListener('click', () => openOrdersSheet());
      return;
    }

    const showSearch =
      activeFlavors.length >= 6 || allFlavors.length >= 6 || Boolean(store.state.stockSearch);

    const existingList = /** @type {HTMLElement | null} */ (container.querySelector('#stock-flavor-list'));
    const existingSearchWrap = /** @type {HTMLElement | null} */ (container.querySelector('#stock-search-wrap'));

    if (existingList && existingSearchWrap) {
      const heroTotalEl = container.querySelector('#stock-hero-total');
      const heroSubEl = container.querySelector('#stock-hero-sub');
      if (heroTotalEl) heroTotalEl.textContent = `${totalUnits} sacolés no freezer`;
      if (heroSubEl) {
        heroSubEl.textContent = `${activeFlavors.length} ${activeFlavors.length === 1 ? 'sabor ativo' : 'sabores ativos'}${lowOrEmptyCount > 0 ? ` · ${lowOrEmptyCount} precisando repor` : ''}`;
      }
      renderHeroActions(container.querySelector('#stock-hero-actions'), activeFlavors);
      renderAlertsWrap(container.querySelector('#stock-alerts-wrap'), suggestions, velocityStats);
      existingSearchWrap.hidden = !showSearch;
      renderFilterChips(container.querySelector('#stock-filter-chips'), archivedCount);
      renderStockList(existingList, velocityStats);
      return;
    }

    container.innerHTML = `
      <div class="stack-md">
        <div class="card stock-hero">
          <div class="stock-hero__numbers">
            <div id="stock-hero-total" class="stock-hero__total tabular">${totalUnits} sacolés no freezer</div>
            <div id="stock-hero-sub" class="stock-hero__sub">
              ${activeFlavors.length} ${activeFlavors.length === 1 ? 'sabor ativo' : 'sabores ativos'}${lowOrEmptyCount > 0 ? ` · ${lowOrEmptyCount} precisando repor` : ''}
            </div>
          </div>
          <div id="stock-hero-actions" class="stock-hero__actions"></div>
        </div>

        <div id="stock-alerts-wrap" class="stack-sm"></div>

        <div id="stock-search-wrap" ${showSearch ? '' : 'hidden'}>
          <div class="search-box">
            <span class="search-box__icon">${ICONS.search}</span>
            <input id="stock-search-input" class="input" type="search" placeholder="Filtrar sabor pelo nome..." value="${escapeHtml(store.state.stockSearch)}" autocomplete="off" enterkeyhint="search" />
            <button type="button" id="stock-search-clear" class="search-box__clear" aria-label="Limpar busca" ${store.state.stockSearch ? '' : 'hidden'}>${ICONS.close}</button>
          </div>
        </div>

        <div class="chip-row" id="stock-filter-chips"></div>

        <div id="stock-flavor-list" class="stack-sm"></div>
      </div>
    `;

    const heroActionsEl = /** @type {HTMLElement | null} */ (container.querySelector('#stock-hero-actions'));
    const alertsWrap = /** @type {HTMLElement | null} */ (container.querySelector('#stock-alerts-wrap'));
    const searchInput = /** @type {HTMLInputElement} */ (container.querySelector('#stock-search-input'));
    const clearBtn = /** @type {HTMLButtonElement | null} */ (container.querySelector('#stock-search-clear'));
    const chipsWrap = /** @type {HTMLElement | null} */ (container.querySelector('#stock-filter-chips'));
    const listEl = /** @type {HTMLElement} */ (container.querySelector('#stock-flavor-list'));

    renderHeroActions(heroActionsEl, activeFlavors);
    renderAlertsWrap(alertsWrap, suggestions, velocityStats);
    renderFilterChips(chipsWrap, archivedCount);
    renderStockList(listEl, velocityStats);

    heroActionsEl?.addEventListener('click', (e) => {
      const target = /** @type {HTMLElement} */ (e.target);
      if (target.closest('#btn-new-flavor')) openFlavorFormSheet(null);
      else if (target.closest('#btn-batch-replenish')) openBatchReplenishSheet(null);
      else if (target.closest('#btn-daily-menu')) openDailyMenuSheet();
      else if (target.closest('#btn-open-cooler')) openCoolerSheet();
      else if (target.closest('#btn-stock-tools')) openStockToolsSheet();
    });

    alertsWrap?.addEventListener('click', (e) => {
      const target = /** @type {HTMLElement} */ (e.target);
      if (!target.closest('#btn-fast-replenish')) return;
      const currentSuggestions = latestSuggestions
        .map((s) => store.state.flavors.find((f) => f.id === s.flavorId && f.isActive !== false))
        .filter(Boolean);
      if (currentSuggestions.length === 1) {
        openReplenishSheet(currentSuggestions[0]);
      } else {
        openBatchReplenishSheet(new Set(currentSuggestions.map((f) => f.id)));
      }
    });

    searchInput.addEventListener('input', () => {
      store.state.stockSearch = searchInput.value;
      if (clearBtn) clearBtn.hidden = !searchInput.value;
      renderStockList(listEl, latestVelocityStats);
    });

    clearBtn?.addEventListener('click', () => {
      store.state.stockSearch = '';
      searchInput.value = '';
      clearBtn.hidden = true;
      renderStockList(listEl, latestVelocityStats);
      searchInput.focus();
    });

    chipsWrap?.addEventListener('click', (e) => {
      const target = /** @type {HTMLElement} */ (e.target);
      const chip = target.closest('[data-sfilter]');
      if (!chip) return;
      store.state.stockFilter = /** @type {any} */ (chip.getAttribute('data-sfilter') || 'ALL');
      for (const c of Array.from(chipsWrap.querySelectorAll('[data-sfilter]'))) {
        const active = c === chip;
        c.classList.toggle('chip--active', active);
        c.setAttribute('aria-pressed', active ? 'true' : 'false');
      }
      renderStockList(listEl, latestVelocityStats);
    });

    listEl.addEventListener('click', async (e) => {
      const target = /** @type {HTMLElement} */ (e.target);

      if (target.closest('[data-reset-stock-filter]')) {
        store.state.stockFilter = 'ALL';
        store.state.stockSearch = '';
        searchInput.value = '';
        if (clearBtn) clearBtn.hidden = true;
        renderFilterChips(chipsWrap, store.state.flavors.filter((f) => f.isActive === false).length);
        renderStockList(listEl, latestVelocityStats);
        return;
      }

      const repBtn = target.closest('[data-stock-replenish]');
      if (repBtn) {
        const id = repBtn.getAttribute('data-stock-replenish');
        const flavor = store.state.flavors.find((f) => f.id === id);
        if (flavor) openReplenishSheet(flavor);
        return;
      }

      const countBtn = target.closest('[data-stock-count]');
      if (countBtn) {
        const id = countBtn.getAttribute('data-stock-count');
        const flavor = store.state.flavors.find((f) => f.id === id);
        if (flavor) openAdjustStockSheet(flavor, 'COUNT');
        return;
      }

      const editBtn = target.closest('[data-stock-edit]');
      if (editBtn) {
        const id = editBtn.getAttribute('data-stock-edit');
        const flavor = store.state.flavors.find((f) => f.id === id);
        if (flavor) openFlavorFormSheet(flavor);
        return;
      }

      const restoreBtn = /** @type {HTMLButtonElement | null} */ (target.closest('[data-stock-restore]'));
      if (restoreBtn) {
        const id = restoreBtn.getAttribute('data-stock-restore') || '';
        if (!id || restoringFlavorId === id || restoreBtn.disabled) return;
        const flavor = store.state.flavors.find((f) => f.id === id);
        if (!flavor) return;

        restoringFlavorId = id;
        restoreBtn.disabled = true;
        restoreBtn.textContent = 'Reativando...';
        try {
          await stockService.restoreFlavor(flavor.id);
          vibrate(12, store.state.settings.hapticsEnabled);
          store.state.stockFilter = 'ALL';
          await refreshAll();
          shell.showToast({ message: `${flavor.name} reativado!` });
        } catch (err) {
          restoreBtn.disabled = false;
          restoreBtn.textContent = 'Reativar';
          shell.showToast({
            message: err instanceof Error ? err.message : 'Erro ao reativar sabor.',
            tone: 'danger',
          });
        } finally {
          restoringFlavorId = '';
        }
      }
    });
  }

  return { render };
}
