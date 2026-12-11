import { formatWeightShort } from './cart';
import { saleCustomerName, saleCustomerPhone } from './customers';
import type {
  CartItem,
  OrderType,
  PaymentDetail,
  RefundRecord,
  Sale,
  SaleDeliveryStatus,
  UserRole,
} from './db/types';
import { formatDealComponentLabel } from './deals';
import { roundAmount } from './format';
import { getSaleOrderNumber } from './orderSearch';
import { canInstantPrice, computeLinePriceVariance, hasPriceOverride } from './priceOverride';
import { formatBillTimestamp, getSaleSharePhone, splitItemDisplay } from './receipt';

export const RECENT_SALES_LIMIT = 15;

export type RecentSalesFilter = 'ALL' | OrderType;

export interface RecentSalesHeaderSummary {
  totalCount: number;
  visibleCount: number;
  countsByType: Record<RecentSalesFilter, number>;
  visibleNetRevenue: number;
}

export interface RecentSaleLinePriceVariance {
  originalUnit: number;
  currentUnit: number;
  totalDiff: number;
  note?: string;
}

export interface RecentSaleLineView {
  key: string;
  name: string;
  qty: number;
  weightLabel?: string;
  unitPrice: number;
  lineTotal: number;
  modifiers: string[];
  dealComponents: string[];
  note?: string;
  refundedQty: number;
  isDeal: boolean;
  priceVariance?: RecentSaleLinePriceVariance;
}

export interface RecentSalePriceVarianceSummary {
  profit: number;
  loss: number;
  net: number;
  adjustedLineCount: number;
}

export interface RecentSaleSummary {
  key: string;
  orderNumber: string;
  timeLabel: string;
  dateLabel?: string;
  fullTimestampLabel: string;
  orderType: OrderType;
  orderTypeLabel: string;
  isWebsiteOrder: boolean;
  deliveryStatusLabel?: string;
  customerName: string;
  customerPhone: string;
  customerAddress: string;
  sharePhone: string;
  staffName: string;
  totalQty: number;
  lineCount: number;
  itemsPreview: string;
  paymentLabel: string;
  isSplitPayment: boolean;
  payments: PaymentDetail[];
  subtotal: number;
  discountAmount: number;
  discountPercent: number;
  loyaltyDiscount: number;
  totalDiscount: number;
  hasDiscount: boolean;
  deliveryCharge: number;
  packingCharge: number;
  taxPercent: number;
  taxAmount: number;
  otherCharge: number;
  total: number;
  refundedAmount: number;
  netTotal: number;
  totalReceived: number;
  totalChange: number;
  refundStatus?: 'FULL' | 'PARTIAL';
  refunds: RefundRecord[];
  priceVariance: RecentSalePriceVarianceSummary | null;
  hideTotals: boolean;
  lines: RecentSaleLineView[];
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function isSameLocalDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

function formatClockTime(timestamp: string, now: Date): { timeLabel: string; dateLabel?: string } {
  const d = new Date(timestamp);
  if (Number.isNaN(d.getTime())) {
    return { timeLabel: String(timestamp || '') };
  }
  const timeLabel = d.toLocaleTimeString('en-US', {
    hour: 'numeric',
    minute: '2-digit',
  });
  if (isSameLocalDay(d, now)) {
    return { timeLabel };
  }
  const day = String(d.getDate()).padStart(2, '0');
  const mon = MONTHS[d.getMonth()] || 'Jan';
  return { timeLabel, dateLabel: `${day} ${mon}` };
}

function formatOrderTypeLabel(orderType: OrderType, tableNumber?: string): string {
  if (orderType === 'DINE_IN') {
    const cleanTable = (tableNumber || '').trim();
    return cleanTable ? `Dine In · ${cleanTable}` : 'Dine In';
  }
  if (orderType === 'TAKEAWAY') return 'Takeaway';
  return 'Delivery';
}

function formatDeliveryStatus(status: SaleDeliveryStatus | undefined): string | undefined {
  if (!status) return undefined;
  switch (status) {
    case 'PENDING':
      return 'Delivery Pending';
    case 'ACTIVE':
      return 'Out for Delivery';
    case 'COMPLETED':
    case 'DELIVERED':
      return 'Delivered';
    case 'CANCELLED':
      return 'Delivery Cancelled';
    default:
      return undefined;
  }
}

function formatPreviewPiece(item: CartItem): string {
  const { baseName } = splitItemDisplay(item);
  const weight = Number(item.weightKg);
  if (Number.isFinite(weight) && weight > 0) {
    return `${formatWeightShort(weight)} ${baseName}`;
  }
  const qty = Math.max(1, Number(item.qty) || 1);
  return `${qty}× ${baseName}`;
}

function buildItemsPreview(items: CartItem[]): string {
  if (!items.length) return 'No items';
  const shown = items.slice(0, 2).map(formatPreviewPiece);
  const remaining = items.length - shown.length;
  return remaining > 0 ? `${shown.join(', ')} +${remaining} more` : shown.join(', ');
}

function normalizePayments(payments: PaymentDetail[] | undefined): PaymentDetail[] {
  if (!Array.isArray(payments)) return [];
  return payments.filter((p) => p && Number(p.amount) > 0);
}

function formatPaymentLabel(payments: PaymentDetail[]): { label: string; isSplit: boolean } {
  if (payments.length === 0) return { label: 'Cash', isSplit: false };
  if (payments.length === 1) return { label: payments[0].method, isSplit: false };
  const methods = [...new Set(payments.map((p) => p.method))];
  return { label: `Split (${methods.join(' + ')})`, isSplit: true };
}

function computeSaleNetTotal(sale: Sale): number {
  const total = roundAmount(sale.total || 0);
  const refunded = roundAmount(sale.refundedAmount || 0);
  return Math.max(0, roundAmount(total - refunded));
}

/** Filters recent sales by order type while excluding any voided bills defensively. */
export function filterRecentSales(sales: readonly Sale[], filter: RecentSalesFilter): Sale[] {
  const active = sales.filter((s) => !s.voided);
  if (filter === 'ALL') return active;
  return active.filter((s) => (s.orderType || 'DINE_IN') === filter);
}

/** Computes counts across filter tabs and net rupee total for currently visible recent sales. */
export function summarizeRecentSalesHeader(
  sales: readonly Sale[],
  filter: RecentSalesFilter,
): RecentSalesHeaderSummary {
  const active = sales.filter((s) => !s.voided);
  const countsByType: Record<RecentSalesFilter, number> = {
    ALL: active.length,
    DINE_IN: 0,
    TAKEAWAY: 0,
    DELIVERY: 0,
  };
  for (const s of active) {
    const type: OrderType = s.orderType || 'DINE_IN';
    countsByType[type] += 1;
  }
  const visible = filter === 'ALL' ? active : active.filter((s) => (s.orderType || 'DINE_IN') === filter);
  const visibleNetRevenue = roundAmount(
    visible.reduce((sum, s) => sum + computeSaleNetTotal(s), 0),
  );
  return {
    totalCount: active.length,
    visibleCount: visible.length,
    countsByType,
    visibleNetRevenue,
  };
}

/** Builds a clean, RBAC-aware summary & expandable breakdown model for one recent sale. */
export function buildRecentSaleSummary(
  sale: Sale,
  role: UserRole,
  now: Date = new Date(),
): RecentSaleSummary {
  const allowPriceInsights = canInstantPrice(role);
  const hideTotals = role === 'CASHIER' || role === 'WAITER';
  const orderType: OrderType = sale.orderType || 'DINE_IN';
  const { timeLabel, dateLabel } = formatClockTime(sale.timestamp, now);

  const rawItems = Array.isArray(sale.items) ? sale.items : [];
  const totalQty = rawItems.reduce((sum, item) => sum + Math.max(0, Number(item.qty) || 0), 0);

  let varianceProfit = 0;
  let varianceLoss = 0;
  let adjustedLineCount = 0;

  const lines: RecentSaleLineView[] = rawItems.map((item, idx) => {
    const { baseName, modifiers, note } = splitItemDisplay(item);
    const weight = Number(item.weightKg);
    const weightLabel = Number.isFinite(weight) && weight > 0 ? formatWeightShort(weight) : undefined;
    const qty = Math.max(0, Number(item.qty) || 0);
    const unitPrice = roundAmount(item.price || 0);
    const lineTotal = roundAmount(unitPrice * qty);
    const dealComponents =
      item.isDeal && Array.isArray(item.dealItems)
        ? item.dealItems.map((comp) => formatDealComponentLabel(comp, qty || 1))
        : [];

    let lineVariance: RecentSaleLinePriceVariance | undefined;
    if (allowPriceInsights && hasPriceOverride(item)) {
      const computed = computeLinePriceVariance(item, true);
      if (Math.abs(computed.totalDiff) > 0.001 || computed.effectiveQty > 0) {
        varianceProfit = roundAmount(varianceProfit + computed.profit);
        varianceLoss = roundAmount(varianceLoss + computed.loss);
        if (Math.abs(computed.totalDiff) > 0.001) {
          adjustedLineCount += 1;
        }
        lineVariance = {
          originalUnit: computed.originalUnit,
          currentUnit: computed.currentUnit,
          totalDiff: computed.totalDiff,
          ...(item.priceOverrideNote?.trim() ? { note: item.priceOverrideNote.trim() } : {}),
        };
      }
    }

    return {
      key: `${item.id || item.menuItemId || 'line'}-${idx}`,
      name: baseName,
      qty,
      ...(weightLabel ? { weightLabel } : {}),
      unitPrice,
      lineTotal,
      modifiers,
      dealComponents,
      ...(note ? { note } : {}),
      refundedQty: Math.max(0, Number(item.refundedQty) || 0),
      isDeal: Boolean(item.isDeal || dealComponents.length > 0),
      ...(lineVariance ? { priceVariance: lineVariance } : {}),
    };
  });

  const payments = normalizePayments(sale.payments);
  const { label: paymentLabel, isSplit: isSplitPayment } = formatPaymentLabel(payments);

  const discountAmount = roundAmount(sale.discountAmount || 0);
  const loyaltyDiscount = roundAmount(sale.loyaltyDiscount || 0);
  const totalDiscount = roundAmount(discountAmount + loyaltyDiscount);
  const total = roundAmount(sale.total || 0);
  const refundedAmount = roundAmount(sale.refundedAmount || 0);
  const netTotal = computeSaleNetTotal(sale);

  const rawPhone = String(sale.customer?.phone || sale.deliveryInfo?.phone || '').trim();
  const customerPhone = saleCustomerPhone(sale) || rawPhone;
  const customerAddress = String(sale.deliveryInfo?.address || sale.customer?.address || '').trim();

  const priceVariance =
    allowPriceInsights && adjustedLineCount > 0
      ? {
          profit: varianceProfit,
          loss: varianceLoss,
          net: roundAmount(varianceProfit - varianceLoss),
          adjustedLineCount,
        }
      : null;

  return {
    key: String(sale.id ?? sale.localId ?? sale.orderNumber ?? sale.timestamp),
    orderNumber: getSaleOrderNumber(sale) || String(sale.id ?? ''),
    timeLabel,
    ...(dateLabel ? { dateLabel } : {}),
    fullTimestampLabel: formatBillTimestamp(sale.timestamp),
    orderType,
    orderTypeLabel: formatOrderTypeLabel(orderType, sale.tableNumber),
    isWebsiteOrder: Boolean(sale.onlineOrderId),
    ...(orderType === 'DELIVERY' ? { deliveryStatusLabel: formatDeliveryStatus(sale.deliveryStatus) } : {}),
    customerName: saleCustomerName(sale),
    customerPhone,
    customerAddress,
    sharePhone: getSaleSharePhone(sale),
    staffName: String(sale.serverUser || '').trim() || 'Staff',
    totalQty,
    lineCount: rawItems.length,
    itemsPreview: buildItemsPreview(rawItems),
    paymentLabel,
    isSplitPayment,
    payments,
    subtotal: roundAmount(sale.subtotal || 0),
    discountAmount,
    discountPercent: Number(sale.discountPercent) || 0,
    loyaltyDiscount,
    totalDiscount,
    hasDiscount: totalDiscount > 0,
    deliveryCharge: roundAmount(sale.deliveryCharge || 0),
    packingCharge: roundAmount(sale.packingCharge || 0),
    taxPercent: Number(sale.taxPercent) || 0,
    taxAmount: roundAmount(sale.taxAmount || 0),
    otherCharge: roundAmount(sale.otherCharge || 0),
    total,
    refundedAmount,
    netTotal,
    totalReceived: roundAmount(sale.totalReceived || 0),
    totalChange: roundAmount(sale.totalChange || 0),
    ...(sale.refundStatus ? { refundStatus: sale.refundStatus } : {}),
    refunds: Array.isArray(sale.refunds) ? sale.refunds : [],
    priceVariance,
    hideTotals,
    lines,
  };
}
