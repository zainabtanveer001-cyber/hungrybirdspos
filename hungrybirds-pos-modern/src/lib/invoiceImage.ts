import { formatAmount } from './format';
import { formatWeightKg, formatWeightShort } from './cart';
import { formatDealComponentLabel } from './deals';
import { DEFAULT_PRINTER_SETTINGS } from './printer';
import type { PrinterSettings } from './printer';
import { getSaleOrderNumber } from './orderSearch';
import {
  buildWhatsAppChatOnlyUrl,
  formatBillTimestamp,
  formatDecimal,
  formatOrderBadge,
  getSaleSharePhone,
  resolveReceiptProfile,
  splitItemDisplay,
} from './receipt';
import { RECEIPT_LOGO_DATA_URI } from './receiptLogo';
import { encodeQrMatrix } from './receiptQr';
import type { Sale } from './db/types';

export const INVOICE_IMAGE_WIDTH = 800;

export interface InvoiceImageItem {
  baseName: string;
  rateLabel: string;
  qtyLabel: string;
  amountLabel: string;
  dealLines: string[];
  weightLine?: string;
  modifiersLine?: string;
  noteLine?: string;
  refundedLine?: string;
}

export interface InvoiceImageRow {
  label: string;
  value: string;
  tone?: 'default' | 'discount' | 'danger' | 'strong';
}

export interface InvoiceImageModel {
  brandName: string;
  tagline: string;
  addressLines: string[];
  storePhone: string;
  showLogo: boolean;
  orderBadge: string;
  orderNumber: string;
  timestampLabel: string;
  cashierLabel: string;
  typeMetaLabel: string;
  showOrderDetails: boolean;
  customerSectionTitle?: string;
  customerLines: Array<{ label: string; value: string }>;
  showItemPrices: boolean;
  items: InvoiceImageItem[];
  showTotals: boolean;
  adjustmentRows: InvoiceImageRow[];
  totalAmountLabel: string;
  totalAmountValue: string;
  refundSummaryRow?: InvoiceImageRow;
  itemCountLabel: string;
  totalQtyLabel: string;
  showPayments: boolean;
  paymentRows: InvoiceImageRow[];
  paidStamp: string;
  showFooter: boolean;
  onlinePaymentRows: Array<{ label: string; value: string }>;
  qrUrl: string;
  qrLabel: string;
  thankYouLine: string;
  subThankYouLine: string;
  contactLine: string;
  sharePhone: string;
  filename: string;
}

export interface RenderedInvoiceImage {
  dataUrl: string;
  blob: Blob;
  file: File;
  filename: string;
  width: number;
  height: number;
  phone: string;
}

export type InvoiceShareResult = {
  mode: 'native_file' | 'clipboard_whatsapp' | 'download_whatsapp' | 'cancelled';
  phone: string;
  copied: boolean;
};

/**
 * Clean seam for future backend delivery (Option B: Meta WhatsApp Business Cloud API).
 * Option A uses browser-assisted PNG delivery via `InvoiceShareModal` / `shareInvoiceImage()`.
 */
export interface InvoiceDeliveryProvider {
  deliver(sale: Sale, rendered: RenderedInvoiceImage): Promise<InvoiceShareResult>;
}

function defaultInvoiceThankYou(orderType: Sale['orderType']): string {
  if (orderType === 'DELIVERY') return 'Thank you for ordering delivery!';
  if (orderType === 'TAKEAWAY') return 'Thank you for choosing takeaway!';
  return 'Thank you for dining with us!';
}

function discountLabel(sale: Pick<Sale, 'discountPercent'>): string {
  const pct = Number(sale.discountPercent) || 0;
  return pct > 0 ? `Discount (${pct}%)` : 'Discount';
}

/** True only for Delivery or Takeaway orders that carry a valid customer phone number and have auto-send enabled. */
export function shouldAutoSendInvoiceImage(
  sale: Pick<Sale, 'orderType' | 'customer' | 'deliveryInfo'>,
  settings: Pick<PrinterSettings, 'autoSendImageInvoice'>,
): boolean {
  if (settings.autoSendImageInvoice === false) return false;
  if (sale.orderType !== 'DELIVERY' && sale.orderType !== 'TAKEAWAY') return false;
  return Boolean(getSaleSharePhone(sale));
}

export function buildInvoiceFilename(sale: Pick<Sale, 'id' | 'localId' | 'orderNumber'>): string {
  const rawOrder = getSaleOrderNumber(sale) || `HBR-${sale.id ?? 'ORDER'}`;
  const safe = String(rawOrder).replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'ORDER';
  return `hungrybirds-invoice-${safe}.png`;
}

/**
 * Pure, DOM-free view-model builder for customer PNG invoices.
 * Mirrors every `PrinterSettings` toggle and excludes all internal cost / Instant Price variance data.
 */
export function buildInvoiceImageModel(
  sale: Sale,
  settings: PrinterSettings = DEFAULT_PRINTER_SETTINGS,
): InvoiceImageModel {
  const profile = resolveReceiptProfile(settings);
  const orderNumber = getSaleOrderNumber(sale) || `HBR-${sale.id ?? ''}`;
  const custName = (sale.deliveryInfo?.name || sale.customer?.name || '').trim();
  const custPhone = (sale.deliveryInfo?.phone || sale.customer?.phone || '').trim();
  const custAddress = (sale.deliveryInfo?.address || sale.customer?.address || '').trim();

  const customerLines: Array<{ label: string; value: string }> = [];
  if (settings.printDeliveryDetails && (custName || custPhone || custAddress)) {
    if (custName) customerLines.push({ label: 'Customer', value: custName });
    if (custPhone) customerLines.push({ label: 'Phone', value: custPhone });
    if (custAddress) customerLines.push({ label: 'Address', value: custAddress });
  }

  let totalUnits = 0;
  const items: InvoiceImageItem[] = (sale.items || []).map((item) => {
    totalUnits += Number(item.qty) || 0;
    const { baseName, modifiers, note } = splitItemDisplay(item);
    const isWeighted = Boolean(item.weightKg && item.unitRate);
    return {
      baseName,
      rateLabel: formatDecimal(isWeighted ? item.unitRate! : item.price),
      qtyLabel: isWeighted ? formatWeightShort(item.weightKg!) : String(item.qty),
      amountLabel: formatDecimal(Number(item.price) * Number(item.qty)),
      dealLines: (item.dealItems || []).map((comp) => `- ${formatDealComponentLabel(comp, 1)}`),
      ...(isWeighted
        ? { weightLine: `${formatWeightKg(item.weightKg!)} × ${formatAmount(item.unitRate!).replace(/\u00a0/g, ' ')}/kg` }
        : {}),
      ...(modifiers.length ? { modifiersLine: `+ ${modifiers.join(', ')}` } : {}),
      ...(note ? { noteLine: `Note: ${note}` } : {}),
      ...(item.refundedQty ? { refundedLine: `Refunded: ${item.refundedQty}` } : {}),
    };
  });

  const adjustmentRows: InvoiceImageRow[] = [];
  const hasAdjustments = Boolean(
    sale.discountAmount ||
      sale.loyaltyDiscount ||
      sale.deliveryCharge ||
      sale.packingCharge ||
      sale.taxAmount ||
      sale.otherCharge,
  );
  if (settings.printTotals && hasAdjustments) {
    adjustmentRows.push({ label: 'Subtotal', value: `Rs ${formatDecimal(sale.subtotal)}` });
    if (sale.discountAmount) {
      adjustmentRows.push({
        label: discountLabel(sale),
        value: `-Rs ${formatDecimal(sale.discountAmount)}`,
        tone: 'discount',
      });
    }
    if (sale.loyaltyDiscount) {
      adjustmentRows.push({
        label: sale.loyaltyRedeemPoints ? `Loyalty (${sale.loyaltyRedeemPoints} pts)` : 'Loyalty Discount',
        value: `-Rs ${formatDecimal(sale.loyaltyDiscount)}`,
        tone: 'discount',
      });
    }
    if (sale.deliveryCharge) {
      adjustmentRows.push({ label: 'Delivery Charge', value: `Rs ${formatDecimal(sale.deliveryCharge)}` });
    }
    if (sale.packingCharge) {
      adjustmentRows.push({ label: 'Packing Charge', value: `Rs ${formatDecimal(sale.packingCharge)}` });
    }
    if (sale.taxAmount) {
      adjustmentRows.push({ label: `Tax (${sale.taxPercent || 0}%)`, value: `Rs ${formatDecimal(sale.taxAmount)}` });
    }
    if (sale.otherCharge) {
      adjustmentRows.push({ label: 'Other Charges', value: `Rs ${formatDecimal(sale.otherCharge)}` });
    }
  }

  const paymentRows: InvoiceImageRow[] = [];
  if (settings.printPayments && sale.payments?.length) {
    for (const payment of sale.payments) {
      paymentRows.push({
        label: `Paid (${payment.method})`,
        value: `Rs ${formatDecimal(payment.amount)}`,
        tone: 'strong',
      });
      if (payment.method === 'Cash' && payment.cashGiven != null) {
        paymentRows.push({
          label: 'Cash Received',
          value: `Rs ${formatDecimal(payment.cashGiven)}`,
        });
      }
      if (Number(payment.change) > 0) {
        paymentRows.push({
          label: 'Change Returned',
          value: `Rs ${formatDecimal(Number(payment.change))}`,
          tone: 'strong',
        });
      }
    }
  }

  const onlinePaymentRows: Array<{ label: string; value: string }> = [];
  if (settings.printFooter) {
    if (profile.accountMethod) onlinePaymentRows.push({ label: 'Method', value: profile.accountMethod });
    if (profile.accountTitle) onlinePaymentRows.push({ label: 'Title', value: profile.accountTitle });
    if (profile.accountNumber) onlinePaymentRows.push({ label: 'Account', value: profile.accountNumber });
  }

  const addressLines = [profile.addressLine1, profile.addressLine2].filter(Boolean);

  return {
    brandName: profile.name,
    tagline: profile.tagline,
    addressLines,
    storePhone: profile.phone,
    showLogo: profile.showLogo,
    orderBadge: formatOrderBadge(sale.orderType, sale.tableNumber),
    orderNumber,
    timestampLabel: formatBillTimestamp(sale.timestamp),
    cashierLabel: sale.serverUser || 'Staff',
    typeMetaLabel:
      sale.orderType === 'DINE_IN'
        ? `Table: ${sale.tableNumber || 'Counter'}`
        : `Type: ${sale.orderType.replace('_', ' ')}`,
    showOrderDetails: settings.printOrderDetails,
    customerSectionTitle:
      customerLines.length > 0
        ? sale.orderType === 'DELIVERY'
          ? 'DELIVERY DETAILS'
          : 'CUSTOMER DETAILS'
        : undefined,
    customerLines,
    showItemPrices: settings.printItemPrices,
    items,
    showTotals: settings.printTotals,
    adjustmentRows,
    totalAmountLabel: 'TOTAL AMOUNT',
    totalAmountValue: `Rs ${formatDecimal(sale.total)}`,
    ...(sale.refundedAmount
      ? {
          refundSummaryRow: {
            label: `Refunded (${sale.refundStatus || 'PARTIAL'})`,
            value: `-Rs ${formatDecimal(sale.refundedAmount)}`,
            tone: 'danger' as const,
          },
        }
      : {}),
    itemCountLabel: `Total Items: ${(sale.items || []).length}`,
    totalQtyLabel: `Total Qty: ${totalUnits}`,
    showPayments: settings.printPayments && paymentRows.length > 0,
    paymentRows,
    paidStamp: sale.refundStatus === 'FULL' ? 'REFUNDED' : 'PAID',
    showFooter: settings.printFooter,
    onlinePaymentRows,
    qrUrl: settings.printFooter ? profile.qrUrl : '',
    qrLabel: profile.qrLabel,
    thankYouLine: settings.footerText?.trim() || defaultInvoiceThankYou(sale.orderType),
    subThankYouLine: 'Please visit us again!',
    contactLine: profile.phone ? `For Delivery Contact: ${profile.phone}` : '',
    sharePhone: getSaleSharePhone(sale),
    filename: buildInvoiceFilename(sale),
  };
}

let cachedLogoImage: HTMLImageElement | null = null;
let logoLoadPromise: Promise<HTMLImageElement | null> | null = null;

function loadImage(src: string, timeoutMs = 2500): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    let settled = false;
    const done = (result: HTMLImageElement | null) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    const timer = setTimeout(() => done(null), timeoutMs);
    img.onload = () => {
      clearTimeout(timer);
      done(img);
    };
    img.onerror = () => {
      clearTimeout(timer);
      done(null);
    };
    img.src = src;
  });
}

async function resolveLogoImage(): Promise<HTMLImageElement | null> {
  if (cachedLogoImage) return cachedLogoImage;
  if (!logoLoadPromise) {
    logoLoadPromise = (async () => {
      const colorLogo = await loadImage('/logo.png', 2000);
      if (colorLogo && colorLogo.naturalWidth > 0) {
        cachedLogoImage = colorLogo;
        return colorLogo;
      }
      const fallback = await loadImage(RECEIPT_LOGO_DATA_URI, 1500);
      if (fallback && fallback.naturalWidth > 0) {
        cachedLogoImage = fallback;
        return fallback;
      }
      return null;
    })();
  }
  return logoLoadPromise;
}

function wrapCanvasText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const clean = String(text || '').trim();
  if (!clean) return [];
  const words = clean.split(/\s+/);
  const lines: string[] = [];
  let current = '';

  const pushLongWord = (word: string) => {
    let chunk = '';
    for (const ch of word) {
      if (chunk && ctx.measureText(chunk + ch).width > maxWidth) {
        lines.push(chunk);
        chunk = ch;
      } else {
        chunk += ch;
      }
    }
    if (chunk) current = chunk;
  };

  for (const word of words) {
    if (!current) {
      if (ctx.measureText(word).width <= maxWidth) current = word;
      else pushLongWord(word);
      continue;
    }
    const candidate = `${current} ${word}`;
    if (ctx.measureText(candidate).width <= maxWidth) {
      current = candidate;
    } else {
      lines.push(current);
      if (ctx.measureText(word).width <= maxWidth) current = word;
      else {
        current = '';
        pushLongWord(word);
      }
    }
  }
  if (current) lines.push(current);
  return lines;
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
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

function dataUrlToBlob(dataUrl: string): Blob {
  const [meta, base64] = dataUrl.split(',');
  const mimeMatch = meta.match(/data:([^;]+)/);
  const mime = mimeMatch ? mimeMatch[1] : 'image/png';
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type: mime });
}

function paintInvoiceOnCanvas(
  ctx: CanvasRenderingContext2D,
  model: InvoiceImageModel,
  logoImg: HTMLImageElement | null,
  draw: boolean,
): number {
  const W = INVOICE_IMAGE_WIDTH;
  const OUTER_PAD = 28;
  const CARD_X = OUTER_PAD;
  const CARD_W = W - OUTER_PAD * 2;
  const PAD_X = 40;
  const CONTENT_X = CARD_X + PAD_X;
  const CONTENT_W = CARD_W - PAD_X * 2;
  const FONT = '"Segoe UI", Arial, Helvetica, sans-serif';
  const MONO = '"Consolas", "Courier New", monospace';

  let y = OUTER_PAD;
  // Top accent bar inside card
  const TOP_BAR_H = 12;
  y += TOP_BAR_H + 34;

  // Logo
  if (model.showLogo && logoImg) {
    const targetH = 112;
    const ratio = logoImg.naturalHeight > 0 ? logoImg.naturalWidth / logoImg.naturalHeight : 1;
    const targetW = Math.min(130, Math.round(targetH * ratio));
    if (draw) {
      ctx.drawImage(logoImg, (W - targetW) / 2, y, targetW, targetH);
    }
    y += targetH + 14;
  }

  // Brand name
  ctx.font = `900 36px ${FONT}`;
  const nameLines = wrapCanvasText(ctx, model.brandName, CONTENT_W);
  if (draw) {
    ctx.fillStyle = '#000524';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
  }
  for (const line of nameLines) {
    if (draw) ctx.fillText(line, W / 2, y);
    y += 42;
  }

  if (model.tagline) {
    y += 2;
    ctx.font = `600 18px ${FONT}`;
    if (draw) ctx.fillStyle = '#526066';
    for (const line of wrapCanvasText(ctx, model.tagline, CONTENT_W)) {
      if (draw) ctx.fillText(line, W / 2, y);
      y += 24;
    }
  }

  if (model.addressLines.length) {
    y += 6;
    ctx.font = `500 17px ${FONT}`;
    if (draw) ctx.fillStyle = '#273238';
    for (const rawLine of model.addressLines) {
      for (const line of wrapCanvasText(ctx, rawLine, CONTENT_W)) {
        if (draw) ctx.fillText(line, W / 2, y);
        y += 23;
      }
    }
  }

  if (model.storePhone) {
    y += 4;
    ctx.font = `700 19px ${FONT}`;
    if (draw) ctx.fillStyle = '#000524';
    if (draw) ctx.fillText(`Tel: ${model.storePhone}`, W / 2, y);
    y += 26;
  }

  // Order type pill badge
  y += 18;
  const badgeH = 44;
  if (draw) {
    ctx.fillStyle = '#eff6ff';
    drawRoundedRect(ctx, CONTENT_X, y, CONTENT_W, badgeH, 12);
    ctx.fill();
    ctx.strokeStyle = '#c7d9ff';
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.font = `800 21px ${FONT}`;
    ctx.fillStyle = '#2941e0';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(model.orderBadge, W / 2, y + badgeH / 2 + 1);
    ctx.textBaseline = 'top';
  }
  y += badgeH + 10;

  ctx.font = `700 14px ${FONT}`;
  if (draw) {
    ctx.fillStyle = '#616f75';
    ctx.textAlign = 'center';
    ctx.fillText('CUSTOMER INVOICE', W / 2, y);
  }
  y += 26;

  // Heavy divider
  if (draw) {
    ctx.strokeStyle = '#000524';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(CONTENT_X, y);
    ctx.lineTo(CONTENT_X + CONTENT_W, y);
    ctx.stroke();
  }
  y += 18;

  const drawTwoCol = (left: string, right: string, leftColor: string, rightColor: string, font: string, rowH: number) => {
    ctx.font = font;
    if (draw) {
      ctx.textAlign = 'left';
      ctx.fillStyle = leftColor;
      ctx.fillText(left, CONTENT_X, y);
      ctx.textAlign = 'right';
      ctx.fillStyle = rightColor;
      ctx.fillText(right, CONTENT_X + CONTENT_W, y);
    }
    y += rowH;
  };

  const drawDashedRule = () => {
    if (draw) {
      ctx.save();
      ctx.setLineDash([7, 6]);
      ctx.strokeStyle = '#cbd5e1';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(CONTENT_X, y);
      ctx.lineTo(CONTENT_X + CONTENT_W, y);
      ctx.stroke();
      ctx.restore();
    }
    y += 16;
  };

  // Order metadata
  if (model.showOrderDetails) {
    drawTwoCol(`Bill #${model.orderNumber}`, model.timestampLabel, '#000524', '#273238', `800 21px ${FONT}`, 30);
    drawTwoCol(`Cashier: ${model.cashierLabel}`, model.typeMetaLabel, '#526066', '#526066', `600 18px ${FONT}`, 26);
    y += 8;
    drawDashedRule();
  }

  // Customer / Delivery block
  if (model.customerSectionTitle && model.customerLines.length > 0) {
    const boxStart = y;
    let innerY = y + 16;
    ctx.font = `800 16px ${FONT}`;
    const lineLayouts = model.customerLines.map((entry) => {
      ctx.font = `600 19px ${FONT}`;
      const wrapped = wrapCanvasText(ctx, entry.value, CONTENT_W - 140);
      return { label: entry.label, wrapped };
    });
    const boxH =
      16 +
      26 +
      lineLayouts.reduce((sum, l) => sum + Math.max(1, l.wrapped.length) * 26 + 4, 0) +
      14;
    if (draw) {
      ctx.fillStyle = '#f8fafd';
      drawRoundedRect(ctx, CONTENT_X, boxStart, CONTENT_W, boxH, 12);
      ctx.fill();
      ctx.strokeStyle = '#d6e4ff';
      ctx.lineWidth = 2;
      ctx.stroke();

      ctx.font = `800 15px ${FONT}`;
      ctx.fillStyle = '#2941e0';
      ctx.textAlign = 'left';
      ctx.fillText(model.customerSectionTitle, CONTENT_X + 18, innerY);
      innerY += 26;

      for (const row of lineLayouts) {
        ctx.font = `700 18px ${FONT}`;
        ctx.fillStyle = '#526066';
        ctx.fillText(`${row.label}:`, CONTENT_X + 18, innerY);
        ctx.font = `600 19px ${FONT}`;
        ctx.fillStyle = '#000524';
        row.wrapped.forEach((line, idx) => {
          ctx.fillText(line, CONTENT_X + 120, innerY + idx * 26);
        });
        innerY += Math.max(1, row.wrapped.length) * 26 + 4;
      }
    }
    y += boxH + 18;
  }

  // Items table header
  const colNameW = model.showItemPrices ? 320 : 540;
  const colRateX = CONTENT_X + 430;
  const colQtyX = CONTENT_X + 515;
  const colAmtX = CONTENT_X + CONTENT_W;

  ctx.font = `800 17px ${FONT}`;
  if (draw) {
    ctx.fillStyle = '#273238';
    ctx.textAlign = 'left';
    ctx.fillText('Item', CONTENT_X, y);
    if (model.showItemPrices) {
      ctx.textAlign = 'right';
      ctx.fillText('Rate', colRateX, y);
      ctx.fillText('Qty', colQtyX, y);
      ctx.fillText('Amount', colAmtX, y);
    } else {
      ctx.textAlign = 'right';
      ctx.fillText('Qty', colAmtX, y);
    }
  }
  y += 28;
  drawDashedRule();

  // Item rows
  for (const item of model.items) {
    ctx.font = `700 20px ${FONT}`;
    const nameWrapped = wrapCanvasText(ctx, item.baseName, colNameW);
    if (draw) {
      ctx.textAlign = 'left';
      ctx.fillStyle = '#000524';
      ctx.fillText(nameWrapped[0] || item.baseName, CONTENT_X, y);
      ctx.textAlign = 'right';
      ctx.font = `700 19px ${MONO}`;
      if (model.showItemPrices) {
        ctx.fillStyle = '#526066';
        ctx.fillText(item.rateLabel, colRateX, y + 1);
        ctx.fillStyle = '#000524';
        ctx.fillText(item.qtyLabel, colQtyX, y + 1);
        ctx.fillText(item.amountLabel, colAmtX, y + 1);
      } else {
        ctx.fillStyle = '#000524';
        ctx.fillText(item.qtyLabel, colAmtX, y + 1);
      }
    }
    y += 28;
    ctx.font = `700 20px ${FONT}`;
    for (let i = 1; i < nameWrapped.length; i += 1) {
      if (draw) {
        ctx.textAlign = 'left';
        ctx.fillStyle = '#000524';
        ctx.fillText(nameWrapped[i], CONTENT_X, y);
      }
      y += 26;
    }

    const drawSubLines = (text: string, color: string, italic = false) => {
      ctx.font = `${italic ? 'italic ' : ''}600 16px ${FONT}`;
      const lines = wrapCanvasText(ctx, text, CONTENT_W - 24);
      for (const line of lines) {
        if (draw) {
          ctx.textAlign = 'left';
          ctx.fillStyle = color;
          ctx.fillText(line, CONTENT_X + 18, y);
        }
        y += 22;
      }
    };

    for (const dealLine of item.dealLines) drawSubLines(dealLine, '#526066');
    if (item.weightLine) drawSubLines(item.weightLine, '#526066');
    if (item.modifiersLine) drawSubLines(item.modifiersLine, '#2941e0');
    if (item.noteLine) drawSubLines(item.noteLine, '#92400e', true);
    if (item.refundedLine) drawSubLines(item.refundedLine, '#b91c1c');
    y += 10;
  }

  // Heavy divider
  y += 4;
  if (draw) {
    ctx.strokeStyle = '#000524';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(CONTENT_X, y);
    ctx.lineTo(CONTENT_X + CONTENT_W, y);
    ctx.stroke();
  }
  y += 18;

  // Totals
  if (model.showTotals) {
    for (const row of model.adjustmentRows) {
      const valColor = row.tone === 'discount' ? '#047857' : row.tone === 'danger' ? '#b91c1c' : '#000524';
      drawTwoCol(row.label, row.value, '#273238', valColor, `700 20px ${FONT}`, 30);
    }
    if (model.adjustmentRows.length > 0) y += 8;

    // Oversized bold TOTAL AMOUNT bar
    const totalBarH = 68;
    if (draw) {
      ctx.fillStyle = '#000524';
      drawRoundedRect(ctx, CONTENT_X, y, CONTENT_W, totalBarH, 12);
      ctx.fill();
      ctx.font = `900 26px ${FONT}`;
      ctx.fillStyle = '#ffffff';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(model.totalAmountLabel, CONTENT_X + 22, y + totalBarH / 2 + 1);
      ctx.font = `900 32px ${FONT}`;
      ctx.textAlign = 'right';
      ctx.fillText(model.totalAmountValue, CONTENT_X + CONTENT_W - 22, y + totalBarH / 2 + 1);
      ctx.textBaseline = 'top';
    }
    y += totalBarH + 14;

    if (model.refundSummaryRow) {
      drawTwoCol(
        model.refundSummaryRow.label,
        model.refundSummaryRow.value,
        '#b91c1c',
        '#b91c1c',
        `800 20px ${FONT}`,
        30,
      );
    }

    drawTwoCol(model.itemCountLabel, model.totalQtyLabel, '#526066', '#526066', `700 17px ${FONT}`, 24);
    y += 10;
    drawDashedRule();
  }

  // Payments
  if (model.showPayments) {
    ctx.font = `800 16px ${FONT}`;
    if (draw) {
      ctx.textAlign = 'left';
      ctx.fillStyle = '#2941e0';
      ctx.fillText('PAYMENT DETAILS', CONTENT_X, y);
    }
    y += 28;
    for (const row of model.paymentRows) {
      drawTwoCol(
        row.label,
        row.value,
        row.tone === 'strong' ? '#000524' : '#526066',
        row.tone === 'strong' ? '#000524' : '#273238',
        `${row.tone === 'strong' ? '700' : '600'} 19px ${FONT}`,
        28,
      );
    }
    // Paid / Refunded pill
    y += 8;
    const isRefund = model.paidStamp === 'REFUNDED';
    const stampW = 160;
    const stampH = 34;
    if (draw) {
      ctx.fillStyle = isRefund ? '#fef2f2' : '#ecfdf5';
      drawRoundedRect(ctx, (W - stampW) / 2, y, stampW, stampH, 17);
      ctx.fill();
      ctx.strokeStyle = isRefund ? '#fca5a5' : '#6ee7b7';
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.font = `900 16px ${FONT}`;
      ctx.fillStyle = isRefund ? '#b91c1c' : '#047857';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(model.paidStamp, W / 2, y + stampH / 2 + 1);
      ctx.textBaseline = 'top';
    }
    y += stampH + 20;
    drawDashedRule();
  }

  // Footer
  if (model.showFooter) {
    if (model.onlinePaymentRows.length > 0) {
      const boxH = 16 + 26 + model.onlinePaymentRows.length * 26 + 12;
      if (draw) {
        ctx.fillStyle = '#f8fafd';
        drawRoundedRect(ctx, CONTENT_X, y, CONTENT_W, boxH, 12);
        ctx.fill();
        ctx.strokeStyle = '#cbd5e1';
        ctx.lineWidth = 2;
        ctx.stroke();
        ctx.font = `800 15px ${FONT}`;
        ctx.fillStyle = '#000524';
        ctx.textAlign = 'center';
        ctx.fillText('ONLINE PAYMENT', W / 2, y + 14);
      }
      let innerY = y + 42;
      for (const row of model.onlinePaymentRows) {
        ctx.font = `700 18px ${FONT}`;
        if (draw) {
          ctx.textAlign = 'left';
          ctx.fillStyle = '#526066';
          ctx.fillText(`${row.label}:`, CONTENT_X + 20, innerY);
          ctx.textAlign = 'right';
          ctx.fillStyle = '#000524';
          ctx.fillText(row.value, CONTENT_X + CONTENT_W - 20, innerY);
        }
        innerY += 26;
      }
      y += boxH + 18;
    }

    if (model.qrUrl) {
      const matrix = encodeQrMatrix(model.qrUrl, 2);
      if (matrix) {
        const qrTarget = 168;
        const cell = Math.max(2, Math.floor(qrTarget / matrix.size));
        const actualSize = cell * matrix.size;
        const qrX = Math.floor((W - actualSize) / 2);
        if (draw) {
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(qrX - 10, y, actualSize + 20, actualSize + 20);
          ctx.fillStyle = '#000000';
          for (let r = 0; r < matrix.size; r += 1) {
            const row = matrix.data[r];
            for (let c = 0; c < matrix.size; c += 1) {
              if (row[c]) ctx.fillRect(qrX + c * cell, y + 10 + r * cell, cell, cell);
            }
          }
        }
        y += actualSize + 26;
        ctx.font = `700 16px ${FONT}`;
        if (draw) {
          ctx.fillStyle = '#273238';
          ctx.textAlign = 'center';
          ctx.fillText(model.qrLabel, W / 2, y);
        }
        y += 28;
      }
    }

    ctx.font = `800 20px ${FONT}`;
    if (draw) {
      ctx.fillStyle = '#000524';
      ctx.textAlign = 'center';
    }
    for (const line of wrapCanvasText(ctx, model.thankYouLine, CONTENT_W)) {
      if (draw) ctx.fillText(line, W / 2, y);
      y += 27;
    }

    ctx.font = `600 17px ${FONT}`;
    if (draw) ctx.fillStyle = '#526066';
    if (draw) ctx.fillText(model.subThankYouLine, W / 2, y);
    y += 28;

    if (model.contactLine) {
      ctx.font = `800 19px ${FONT}`;
      if (draw) ctx.fillStyle = '#2941e0';
      for (const line of wrapCanvasText(ctx, model.contactLine, CONTENT_W)) {
        if (draw) ctx.fillText(line, W / 2, y);
        y += 26;
      }
    }
  }

  y += 30;
  const totalHeight = y + OUTER_PAD;

  if (draw) {
    // Card border + top cobalt accent bar drawn last so corners stay crisp
    ctx.strokeStyle = '#d6e4ff';
    ctx.lineWidth = 2;
    drawRoundedRect(ctx, CARD_X, OUTER_PAD, CARD_W, y - OUTER_PAD, 20);
    ctx.stroke();

    ctx.save();
    drawRoundedRect(ctx, CARD_X, OUTER_PAD, CARD_W, y - OUTER_PAD, 20);
    ctx.clip();
    ctx.fillStyle = '#2941e0';
    ctx.fillRect(CARD_X, OUTER_PAD, CARD_W, TOP_BAR_H);
    ctx.restore();
  }

  return totalHeight;
}

/** Renders a sale into a crisp, CSP-safe PNG invoice (`data:image/png;base64,...` + `Blob` + `File`). */
export async function renderInvoiceImage(
  sale: Sale,
  settings: PrinterSettings = DEFAULT_PRINTER_SETTINGS,
): Promise<RenderedInvoiceImage> {
  if (typeof document === 'undefined') {
    throw new Error('Invoice image rendering requires a browser canvas.');
  }
  const model = buildInvoiceImageModel(sale, settings);
  const logoImg = model.showLogo ? await resolveLogoImage() : null;

  const measureCanvas = document.createElement('canvas');
  measureCanvas.width = INVOICE_IMAGE_WIDTH;
  measureCanvas.height = 100;
  const measureCtx = measureCanvas.getContext('2d');
  if (!measureCtx) throw new Error('Could not initialize canvas for invoice image.');
  const height = Math.ceil(paintInvoiceOnCanvas(measureCtx, model, logoImg, false));

  const canvas = document.createElement('canvas');
  canvas.width = INVOICE_IMAGE_WIDTH;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Could not initialize canvas for invoice image.');

  // Light slate-blue canvas backdrop behind the white rounded invoice card
  ctx.fillStyle = '#eff4ff';
  ctx.fillRect(0, 0, INVOICE_IMAGE_WIDTH, height);
  ctx.fillStyle = '#ffffff';
  drawRoundedRect(ctx, 28, 28, INVOICE_IMAGE_WIDTH - 56, height - 56, 20);
  ctx.fill();

  paintInvoiceOnCanvas(ctx, model, logoImg, true);

  const dataUrl = canvas.toDataURL('image/png');
  const blob =
    (await new Promise<Blob | null>((resolve) => {
      if (typeof canvas.toBlob === 'function') canvas.toBlob((b) => resolve(b), 'image/png');
      else resolve(null);
    })) ?? dataUrlToBlob(dataUrl);
  const file = new File([blob], model.filename, { type: 'image/png' });

  return {
    dataUrl,
    blob,
    file,
    filename: model.filename,
    width: INVOICE_IMAGE_WIDTH,
    height,
    phone: model.sharePhone,
  };
}

/** Copies the rendered PNG blob to the system clipboard (returns false gracefully if blocked/unsupported). */
export async function copyInvoiceImageToClipboard(blob: Blob): Promise<boolean> {
  if (typeof navigator === 'undefined' || !navigator.clipboard?.write || typeof ClipboardItem === 'undefined') {
    return false;
  }
  try {
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
    return true;
  } catch {
    return false;
  }
}

export function downloadInvoiceImage(dataUrl: string, filename: string): void {
  if (typeof document === 'undefined') return;
  const link = document.createElement('a');
  link.href = dataUrl;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
}

export function openCustomerWhatsAppChat(phone?: string): void {
  if (typeof window === 'undefined') return;
  window.open(buildWhatsAppChatOnlyUrl(phone), '_blank', 'noopener');
}

export interface PendingClipboardCopy {
  writePromise: Promise<boolean>;
  resolve: (blob: Blob) => void;
  cancel: () => void;
}

/**
 * Starts a deferred PNG clipboard write synchronously inside a user click gesture
 * (using `ClipboardItem({ 'image/png': Promise<Blob> })`) so the write stays authorized
 * even if a WhatsApp tab opens immediately afterwards and takes focus.
 */
export function createPendingClipboardImageCopy(): PendingClipboardCopy {
  if (typeof navigator === 'undefined' || !navigator.clipboard?.write || typeof ClipboardItem === 'undefined') {
    return {
      writePromise: Promise.resolve(false),
      resolve: () => {},
      cancel: () => {},
    };
  }

  let settled = false;
  let resolveBlob: (blob: Blob) => void = () => {};
  let rejectBlob: (reason?: unknown) => void = () => {};

  const blobPromise = new Promise<Blob>((resolve, reject) => {
    resolveBlob = resolve;
    rejectBlob = reject;
  });

  // Prevent unhandled rejection if canceled before ClipboardItem consumes the promise.
  blobPromise.catch(() => {});

  let writePromise: Promise<boolean>;
  try {
    const item = new ClipboardItem({ 'image/png': blobPromise });
    writePromise = navigator.clipboard.write([item]).then(
      () => true,
      () => false,
    );
  } catch {
    return {
      writePromise: Promise.resolve(false),
      resolve: () => {},
      cancel: () => {},
    };
  }

  return {
    writePromise,
    resolve(blob: Blob) {
      if (settled) return;
      settled = true;
      resolveBlob(blob);
    },
    cancel() {
      if (settled) return;
      settled = true;
      rejectBlob(new Error('Cancelled'));
    },
  };
}

/**
 * Synchronously opens a placeholder tab during the billing click gesture so browsers
 * do not block opening the customer's WhatsApp chat after async DB/canvas work finishes.
 * Uses DOM APIs (`textContent`) only so untrusted strings are never parsed as HTML.
 */
export function openPendingWhatsAppTab(phone?: string): Window | null {
  if (typeof window === 'undefined' || typeof window.open !== 'function') return null;
  let popup: Window | null = null;
  try {
    popup = window.open('about:blank', '_blank');
  } catch {
    return null;
  }
  if (!popup) return null;

  try {
    const doc = popup.document;
    if (doc && doc.body) {
      doc.title = 'Opening WhatsApp…';
      const body = doc.body;
      body.style.margin = '0';
      body.style.minHeight = '100vh';
      body.style.display = 'flex';
      body.style.alignItems = 'center';
      body.style.justifyContent = 'center';
      body.style.background = '#eff4ff';
      body.style.fontFamily = '"Segoe UI", Arial, sans-serif';
      body.style.padding = '24px';

      const card = doc.createElement('div');
      card.style.maxWidth = '420px';
      card.style.width = '100%';
      card.style.background = '#ffffff';
      card.style.border = '1px solid #d6e4ff';
      card.style.borderTop = '6px solid #2941e0';
      card.style.borderRadius = '16px';
      card.style.padding = '28px 24px';
      card.style.textAlign = 'center';

      const heading = doc.createElement('h1');
      heading.textContent = 'Opening WhatsApp Chat…';
      heading.style.margin = '0 0 8px';
      heading.style.fontSize = '20px';
      heading.style.color = '#000524';

      const msg = doc.createElement('p');
      const clean = phone ? `+${phone.replace(/^\+/, '')}` : 'customer';
      msg.textContent = `Preparing PNG invoice for ${clean}. You will be redirected automatically in a moment.`;
      msg.style.margin = '0';
      msg.style.fontSize = '14px';
      msg.style.lineHeight = '1.5';
      msg.style.color = '#526066';

      card.appendChild(heading);
      card.appendChild(msg);
      body.innerHTML = '';
      body.appendChild(card);
    }
  } catch {
    // Ignore cross-origin/restricted document errors on mock or mobile WebView tabs.
  }
  return popup;
}

/** Navigates a previously opened placeholder tab to the customer's direct chat-only WhatsApp URL. */
export function navigatePendingWhatsAppTab(popup: Window | null, phone?: string): boolean {
  if (!popup || popup.closed) return false;
  const url = buildWhatsAppChatOnlyUrl(phone);
  try {
    if (popup.location && typeof popup.location.replace === 'function') {
      popup.location.replace(url);
    } else if (popup.location) {
      popup.location.href = url;
    } else {
      return false;
    }
    try {
      popup.opener = null;
    } catch {
      // Some environments expose opener as read-only.
    }
    return true;
  } catch {
    return false;
  }
}

export function closePendingWhatsAppTab(popup: Window | null): void {
  if (!popup || popup.closed) return;
  try {
    popup.close();
  } catch {
    // Ignore close errors.
  }
}

export function canNativeShareFiles(file: File): boolean {
  const nav = typeof navigator !== 'undefined' ? navigator : undefined;
  if (!nav?.share || typeof nav.canShare !== 'function') return false;
  try {
    return nav.canShare({ files: [file] });
  } catch {
    return false;
  }
}

/**
 * Shares the pure PNG invoice image without any text receipt body:
 * - Mobile / Web Share Level 2: opens native OS share sheet with the PNG `File` unless `preferDirectChat` is set.
 * - Desktop (or `preferDirectChat: true`): copies PNG image to clipboard (or downloads PNG if clipboard is blocked)
 *   and opens the customer's direct WhatsApp chat (`api.whatsapp.com/send?phone=92...`).
 */
export async function shareInvoiceImage(
  _sale: Sale,
  rendered: RenderedInvoiceImage,
  opts?: { preferDirectChat?: boolean },
): Promise<InvoiceShareResult> {
  const nav = typeof navigator !== 'undefined' ? navigator : undefined;
  const canShareFiles = !opts?.preferDirectChat && canNativeShareFiles(rendered.file);

  if (canShareFiles && nav?.share) {
    try {
      await nav.share({ files: [rendered.file] });
      return { mode: 'native_file', phone: rendered.phone, copied: false };
    } catch (err) {
      if ((err as DOMException)?.name === 'AbortError') {
        return { mode: 'cancelled', phone: rendered.phone, copied: false };
      }
    }
  }

  const copied = await copyInvoiceImageToClipboard(rendered.blob);
  if (!copied) {
    downloadInvoiceImage(rendered.dataUrl, rendered.filename);
  }
  openCustomerWhatsAppChat(rendered.phone);
  return {
    mode: copied ? 'clipboard_whatsapp' : 'download_whatsapp',
    phone: rendered.phone,
    copied,
  };
}
