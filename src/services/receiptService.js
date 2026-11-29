// @ts-check
import { formatDateBR, formatDateTimeBR, getLocalDayKey } from '../utils/dates.js';
import { formatCents } from '../utils/money.js';

const CANVAS_WIDTH = 720;

/** @type {Record<string, string>} */
const METHOD_LABELS = {
  CASH: 'Dinheiro',
  PIX: 'Pix',
  CREDIT: 'Fiado',
  SPLIT: 'Misto (Dividido)',
};

/**
 * Desenha retângulo com cantos arredondados compatível com qualquer navegador/Canvas 2D.
 * @param {CanvasRenderingContext2D} ctx
 * @param {number} x
 * @param {number} y
 * @param {number} w
 * @param {number} h
 * @param {number} r
 */
function pathRoundedRect(ctx, x, y, w, h, r) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

/**
 * Trunca texto adicionando reticências para caber na largura máxima em pixels.
 * @param {CanvasRenderingContext2D} ctx
 * @param {string} text
 * @param {number} maxWidth
 * @returns {string}
 */
function fitText(ctx, text, maxWidth) {
  const clean = String(text ?? '');
  if (ctx.measureText(clean).width <= maxWidth) return clean;
  let out = clean;
  while (out.length > 1 && ctx.measureText(`${out}…`).width > maxWidth) {
    out = out.slice(0, -1);
  }
  return `${out}…`;
}

/**
 * Tenta carregar o ícone PNG do aplicativo com timeout curto e fallback silencioso.
 * @param {string} src
 * @param {number} [timeoutMs]
 * @returns {Promise<HTMLImageElement | null>}
 */
function loadImageSafe(src, timeoutMs = 800) {
  if (typeof Image === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    let settled = false;
    const finish = (img) => {
      if (settled) return;
      settled = true;
      resolve(img);
    };

    const timer = setTimeout(() => finish(null), timeoutMs);
    const img = new Image();
    img.onload = () => {
      clearTimeout(timer);
      finish(img);
    };
    img.onerror = () => {
      clearTimeout(timer);
      finish(null);
    };
    img.src = src;
  });
}

/**
 * Desenha logotipo do aplicativo (imagem carregada ou emblema vetorial fallback).
 * @param {CanvasRenderingContext2D} ctx
 * @param {HTMLImageElement | null} logoImg
 * @param {number} x
 * @param {number} y
 * @param {number} size
 */
function drawBrandMark(ctx, logoImg, x, y, size) {
  ctx.save();
  pathRoundedRect(ctx, x, y, size, size, 14);
  ctx.clip();

  if (logoImg && logoImg.naturalWidth > 0) {
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(x, y, size, size);
    ctx.drawImage(logoImg, x, y, size, size);
    ctx.restore();
    return;
  }

  // Fallback vetorial nítido para ambientes offline/headless sem decode de PNG
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(x, y, size, size);

  const cx = x + size / 2;
  const bodyW = size * 0.42;
  const bodyH = size * 0.56;
  const bodyX = cx - bodyW / 2;
  const bodyY = y + size * 0.16;

  pathRoundedRect(ctx, bodyX, bodyY, bodyW, bodyH, bodyW / 2);
  ctx.fillStyle = '#1D4ED8';
  ctx.fill();

  pathRoundedRect(ctx, bodyX + 4, bodyY + 4, bodyW - 8, bodyH * 0.46, (bodyW - 8) / 2);
  ctx.fillStyle = '#34D399';
  ctx.fill();

  pathRoundedRect(ctx, cx - 4, bodyY + bodyH - 2, 8, size * 0.18, 4);
  ctx.fillStyle = '#D97706';
  ctx.fill();

  ctx.restore();
}

/**
 * Desenha linha tracejada divisória horizontal.
 * @param {CanvasRenderingContext2D} ctx
 * @param {number} y
 * @param {number} padX
 */
function drawDashedLine(ctx, y, padX) {
  ctx.save();
  ctx.strokeStyle = '#CBD5E1';
  ctx.lineWidth = 2;
  ctx.setLineDash([8, 6]);
  ctx.beginPath();
  ctx.moveTo(padX, y);
  ctx.lineTo(CANVAS_WIDTH - padX, y);
  ctx.stroke();
  ctx.restore();
}

/**
 * Converte canvas em `{ dataUrl, blob, filename }`.
 * @param {HTMLCanvasElement} canvas
 * @param {string} filename
 * @returns {Promise<{ dataUrl: string, blob: Blob, filename: string }>}
 */
async function exportCanvasPng(canvas, filename) {
  const dataUrl = canvas.toDataURL('image/png');
  const blob = await new Promise((resolve) => {
    if (typeof canvas.toBlob === 'function') {
      canvas.toBlob((b) => {
        if (b) {
          resolve(b);
          return;
        }
        resolve(dataUrlToPngBlob(dataUrl));
      }, 'image/png');
    } else {
      resolve(dataUrlToPngBlob(dataUrl));
    }
  });
  return { dataUrl, blob, filename };
}

/**
 * Converte Data URL PNG em Blob sem usar `fetch()`.
 * @param {string} dataUrl
 * @returns {Blob}
 */
function dataUrlToPngBlob(dataUrl) {
  const parts = dataUrl.split(',');
  const base64 = parts[1] || '';
  if (typeof atob === 'function' && base64) {
    const bin = atob(base64);
    const arr = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) {
      arr[i] = bin.charCodeAt(i);
    }
    return new Blob([arr], { type: 'image/png' });
  }
  return new Blob([], { type: 'image/png' });
}

/**
 * Cria o canvas 2D com altura dinâmica validada.
 * @param {number} height
 */
function createReceiptCanvas(height) {
  if (typeof document === 'undefined') {
    throw new Error('Geração de comprovante PNG requer ambiente de navegador com Canvas.');
  }
  const canvas = document.createElement('canvas');
  canvas.width = CANVAS_WIDTH;
  canvas.height = Math.max(360, Math.round(height));
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Contexto 2D de Canvas não disponível neste navegador.');
  }
  return { canvas, ctx };
}

/**
 * Serviço de Comprovantes Visuais em PNG (Canvas 720px, 100% offline).
 */
export function createReceiptService() {
  /**
   * Gera comprovante visual em PNG (720px de largura) de uma venda concluída ou estornada.
   * @param {any} sale
   * @param {{ sellerName?: string, pixKey?: string }} [settings]
   * @returns {Promise<{ dataUrl: string, blob: Blob, filename: string }>}
   */
  async function generateSaleReceiptPng(sale, settings = {}) {
    const items = Array.isArray(sale?.items) ? sale.items : [];
    const splitPayments =
      sale?.paymentMethod === 'SPLIT' && Array.isArray(sale?.splitPayments)
        ? sale.splitPayments
        : [];
    const sellerName = String(settings?.sellerName ?? '').trim();
    const pixKey = String(settings?.pixKey ?? '').trim();
    const hasDiscount = Number(sale?.discountCents) > 0;
    const hasChange = sale?.changeCents !== null && sale?.changeCents !== undefined;

    const dynamicHeight =
      380 +
      items.length * 44 +
      (sale?.customerName ? 34 : 0) +
      (hasDiscount ? 72 : 0) +
      (splitPayments.length > 0 ? 36 + splitPayments.length * 30 : 0) +
      (hasChange ? 34 : 0) +
      (pixKey ? 86 : 0) +
      (sale?.status === 'CANCELLED' ? 42 : 0);

    const { canvas, ctx } = createReceiptCanvas(dynamicHeight);
    const logoImg = await loadImageSafe('./icons/icon-192.png');

    const padX = 44;
    const innerW = CANVAS_WIDTH - padX * 2;

    // Fundo limpo estilo papel térmico moderno
    ctx.fillStyle = '#F8FAFC';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    pathRoundedRect(ctx, 18, 18, CANVAS_WIDTH - 36, canvas.height - 36, 22);
    ctx.fillStyle = '#FFFFFF';
    ctx.fill();
    ctx.strokeStyle = '#E2E8F0';
    ctx.lineWidth = 2;
    ctx.stroke();

    // Cabeçalho azul cobalto
    pathRoundedRect(ctx, 18, 18, CANVAS_WIDTH - 36, 118, 22);
    ctx.fillStyle = '#1D4ED8';
    ctx.fill();
    ctx.fillRect(18, 100, CANVAS_WIDTH - 36, 36);

    drawBrandMark(ctx, logoImg, padX, 44, 66);

    ctx.fillStyle = '#FFFFFF';
    ctx.font = '700 28px Roboto, system-ui, sans-serif';
    ctx.fillText(fitText(ctx, sellerName || 'Sacolé Fácil', 440), padX + 84, 72);

    ctx.fillStyle = '#DBEAFE';
    ctx.font = '500 20px Roboto, system-ui, sans-serif';
    ctx.fillText('Comprovante de Venda', padX + 84, 104);

    let y = 176;
    ctx.fillStyle = '#475569';
    ctx.font = '500 20px Roboto, system-ui, sans-serif';
    ctx.fillText(`Data: ${formatDateTimeBR(sale.createdAt)}`, padX, y);

    const methodText = METHOD_LABELS[sale.paymentMethod] || String(sale.paymentMethod || '');
    ctx.textAlign = 'right';
    ctx.fillStyle = '#1E293B';
    ctx.font = '700 20px Roboto, system-ui, sans-serif';
    ctx.fillText(methodText, CANVAS_WIDTH - padX, y);
    ctx.textAlign = 'left';

    if (sale?.customerName) {
      y += 34;
      ctx.fillStyle = '#334155';
      ctx.font = '600 20px Roboto, system-ui, sans-serif';
      ctx.fillText(fitText(ctx, `Cliente: ${sale.customerName}`, innerW), padX, y);
    }

    if (sale?.status === 'CANCELLED') {
      y += 42;
      pathRoundedRect(ctx, padX, y - 28, innerW, 38, 10);
      ctx.fillStyle = '#FEE2E2';
      ctx.fill();
      ctx.fillStyle = '#991B1B';
      ctx.font = '700 19px Roboto, system-ui, sans-serif';
      ctx.fillText('VENDA ESTORNADA / CANCELADA', padX + 16, y - 2);
    }

    y += 28;
    drawDashedLine(ctx, y, padX);
    y += 40;

    // Lista de itens
    for (const it of items) {
      const qtyLabel = `${it.qty}x ${it.flavorNameSnapshot}`;
      const priceLabel = formatCents(it.lineTotalCents);

      ctx.fillStyle = '#0F172A';
      ctx.font = '600 22px Roboto, system-ui, sans-serif';
      ctx.fillText(fitText(ctx, qtyLabel, innerW - 150), padX, y);

      ctx.textAlign = 'right';
      ctx.font = '700 22px Roboto, system-ui, sans-serif';
      ctx.fillText(priceLabel, CANVAS_WIDTH - padX, y);
      ctx.textAlign = 'left';

      y += 44;
    }

    drawDashedLine(ctx, y - 12, padX);
    y += 28;

    if (hasDiscount) {
      ctx.fillStyle = '#475569';
      ctx.font = '500 20px Roboto, system-ui, sans-serif';
      ctx.fillText('Subtotal', padX, y);
      ctx.textAlign = 'right';
      ctx.fillText(formatCents(sale.subtotalCents ?? sale.totalCents), CANVAS_WIDTH - padX, y);
      ctx.textAlign = 'left';
      y += 34;

      const discLabel = sale.comboLabel ? `Desconto (${sale.comboLabel})` : 'Desconto';
      ctx.fillStyle = '#15803D';
      ctx.font = '600 20px Roboto, system-ui, sans-serif';
      ctx.fillText(fitText(ctx, discLabel, innerW - 160), padX, y);
      ctx.textAlign = 'right';
      ctx.fillText(`-${formatCents(sale.discountCents)}`, CANVAS_WIDTH - padX, y);
      ctx.textAlign = 'left';
      y += 38;
    }

    // Total principal
    ctx.fillStyle = '#0F172A';
    ctx.font = '800 30px Roboto, system-ui, sans-serif';
    ctx.fillText('TOTAL', padX, y);
    ctx.textAlign = 'right';
    ctx.fillStyle = '#1D4ED8';
    ctx.fillText(formatCents(sale.totalCents), CANVAS_WIDTH - padX, y);
    ctx.textAlign = 'left';

    if (splitPayments.length > 0) {
      y += 36;
      for (const sp of splitPayments) {
        ctx.fillStyle = '#475569';
        ctx.font = '500 19px Roboto, system-ui, sans-serif';
        ctx.fillText(`• ${METHOD_LABELS[sp.method] || sp.method}`, padX + 8, y);
        ctx.textAlign = 'right';
        ctx.fillText(formatCents(sp.amountCents), CANVAS_WIDTH - padX, y);
        ctx.textAlign = 'left';
        y += 30;
      }
    }

    if (hasChange) {
      y += 34;
      ctx.fillStyle = '#475569';
      ctx.font = '500 19px Roboto, system-ui, sans-serif';
      ctx.fillText(
        `Entregue ${formatCents(sale.amountTenderedCents ?? 0)} · Troco ${formatCents(sale.changeCents)}`,
        padX,
        y
      );
    }

    if (pixKey) {
      y += 34;
      pathRoundedRect(ctx, padX, y - 8, innerW, 50, 12);
      ctx.fillStyle = '#EFF6FF';
      ctx.fill();
      ctx.fillStyle = '#1E40AF';
      ctx.font = '600 19px Roboto, system-ui, sans-serif';
      ctx.fillText(fitText(ctx, `Chave Pix: ${pixKey}`, innerW - 28), padX + 14, y + 24);
      y += 52;
    }

    // Rodapé
    const footerY = canvas.height - 46;
    ctx.textAlign = 'center';
    ctx.fillStyle = '#64748B';
    ctx.font = '500 18px Roboto, system-ui, sans-serif';
    ctx.fillText('Obrigado pela preferência! · Gerado pelo Sacolé Fácil', CANVAS_WIDTH / 2, footerY);
    ctx.textAlign = 'left';

    const dayKey = getLocalDayKey(sale?.createdAt) || getLocalDayKey(new Date());
    const shortId = String(sale?.id ?? 'venda').slice(0, 8);
    return exportCanvasPng(canvas, `comprovante-venda-${dayKey}-${shortId}.png`);
  }

  /**
   * Gera comprovante visual em PNG (720px) de recebimento / quitação de fiado.
   * @param {{
   *   customerName: string,
   *   amountCents: number,
   *   remainingCents?: number,
   *   method?: 'CASH' | 'PIX',
   *   paidAt?: string,
   *   note?: string
   * }} paymentInfo
   * @param {{ sellerName?: string, pixKey?: string }} [settings]
   * @returns {Promise<{ dataUrl: string, blob: Blob, filename: string }>}
   */
  async function generatePaymentReceiptPng(paymentInfo, settings = {}) {
    const sellerName = String(settings?.sellerName ?? '').trim();
    const customerName = String(paymentInfo?.customerName ?? 'Cliente').trim() || 'Cliente';
    const amountCents = Math.trunc(paymentInfo?.amountCents ?? 0);
    const remainingCents = Math.max(0, Math.trunc(paymentInfo?.remainingCents ?? 0));
    const methodLabel = paymentInfo?.method === 'PIX' ? 'Pix' : 'Dinheiro';
    const paidAt = paymentInfo?.paidAt || new Date().toISOString();
    const note = String(paymentInfo?.note ?? '').trim();

    const dynamicHeight = 560 + (note ? 44 : 0);
    const { canvas, ctx } = createReceiptCanvas(dynamicHeight);
    const logoImg = await loadImageSafe('./icons/icon-192.png');

    const padX = 44;
    const innerW = CANVAS_WIDTH - padX * 2;

    ctx.fillStyle = '#F8FAFC';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    pathRoundedRect(ctx, 18, 18, CANVAS_WIDTH - 36, canvas.height - 36, 22);
    ctx.fillStyle = '#FFFFFF';
    ctx.fill();
    ctx.strokeStyle = '#E2E8F0';
    ctx.lineWidth = 2;
    ctx.stroke();

    // Cabeçalho
    pathRoundedRect(ctx, 18, 18, CANVAS_WIDTH - 36, 118, 22);
    ctx.fillStyle = '#15803D';
    ctx.fill();
    ctx.fillRect(18, 100, CANVAS_WIDTH - 36, 36);

    drawBrandMark(ctx, logoImg, padX, 44, 66);

    ctx.fillStyle = '#FFFFFF';
    ctx.font = '700 28px Roboto, system-ui, sans-serif';
    ctx.fillText(fitText(ctx, sellerName || 'Sacolé Fácil', 440), padX + 84, 72);

    ctx.fillStyle = '#DCFCE7';
    ctx.font = '500 20px Roboto, system-ui, sans-serif';
    ctx.fillText('Comprovante de Pagamento (Fiado)', padX + 84, 104);

    let y = 186;
    ctx.fillStyle = '#475569';
    ctx.font = '500 20px Roboto, system-ui, sans-serif';
    ctx.fillText(`Cliente: `, padX, y);
    ctx.fillStyle = '#0F172A';
    ctx.font = '700 24px Roboto, system-ui, sans-serif';
    ctx.fillText(fitText(ctx, customerName, innerW - 90), padX + 88, y);

    y += 40;
    ctx.fillStyle = '#475569';
    ctx.font = '500 20px Roboto, system-ui, sans-serif';
    ctx.fillText(`Data: ${formatDateBR(paidAt)} (${formatDateTimeBR(paidAt).split(' ')[1] || ''})`, padX, y);
    ctx.textAlign = 'right';
    ctx.fillStyle = '#1E293B';
    ctx.font = '700 20px Roboto, system-ui, sans-serif';
    ctx.fillText(`Via ${methodLabel}`, CANVAS_WIDTH - padX, y);
    ctx.textAlign = 'left';

    y += 36;
    drawDashedLine(ctx, y, padX);
    y += 42;

    // Box principal com o valor pago
    pathRoundedRect(ctx, padX, y, innerW, 112, 16);
    ctx.fillStyle = '#F0FDF4';
    ctx.fill();
    ctx.strokeStyle = '#BBF7D0';
    ctx.lineWidth = 2;
    ctx.stroke();

    ctx.textAlign = 'center';
    ctx.fillStyle = '#166534';
    ctx.font = '700 19px Roboto, system-ui, sans-serif';
    ctx.fillText('VALOR RECEBIDO', CANVAS_WIDTH / 2, y + 36);

    ctx.fillStyle = '#15803D';
    ctx.font = '800 40px Roboto, system-ui, sans-serif';
    ctx.fillText(formatCents(amountCents), CANVAS_WIDTH / 2, y + 86);

    y += 148;
    if (remainingCents === 0) {
      ctx.fillStyle = '#15803D';
      ctx.font = '700 22px Roboto, system-ui, sans-serif';
      ctx.fillText('Conta quitada! Saldo restante: R$ 0,00', CANVAS_WIDTH / 2, y);
    } else {
      ctx.fillStyle = '#B45309';
      ctx.font = '700 22px Roboto, system-ui, sans-serif';
      ctx.fillText(`Saldo restante em aberto: ${formatCents(remainingCents)}`, CANVAS_WIDTH / 2, y);
    }

    if (note) {
      y += 40;
      ctx.fillStyle = '#475569';
      ctx.font = '500 19px Roboto, system-ui, sans-serif';
      ctx.fillText(fitText(ctx, `Obs.: ${note}`, innerW), CANVAS_WIDTH / 2, y);
    }

    ctx.fillStyle = '#64748B';
    ctx.font = '500 18px Roboto, system-ui, sans-serif';
    ctx.fillText('Muito obrigada pela preferência! · Sacolé Fácil', CANVAS_WIDTH / 2, canvas.height - 42);
    ctx.textAlign = 'left';

    const dayKey = getLocalDayKey(paidAt) || getLocalDayKey(new Date());
    return exportCanvasPng(canvas, `comprovante-pagamento-${dayKey}.png`);
  }

  return {
    generateSaleReceiptPng,
    generatePaymentReceiptPng,
  };
}
