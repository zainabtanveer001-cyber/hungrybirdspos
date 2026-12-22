// Core domain types matching the Dexie v21 schema in app.js

export type OrderType = 'DINE_IN' | 'TAKEAWAY' | 'DELIVERY';

export type UserRole = 'OWNER' | 'MANAGER' | 'CASHIER' | 'WAITER';

export type TableStatus = 'AVAILABLE' | 'OCCUPIED' | 'RESERVED' | 'CLEANING';

export type KitchenStatus = 'PENDING' | 'PREPARING' | 'READY' | 'SERVED';

export type DeliveryStatus = 'PENDING' | 'ACTIVE' | 'COMPLETED';

/** Mirrors the statuses the original app stamps onto the sale itself. */
export type SaleDeliveryStatus = DeliveryStatus | 'DELIVERED' | 'CANCELLED';

export type ExpenseStatus = 'PENDING' | 'APPROVED' | 'REJECTED';

export type AttendanceStatus = 'PRESENT' | 'ABSENT' | 'LATE' | 'HALF_DAY';

export type LeaveStatus = 'PENDING' | 'APPROVED' | 'REJECTED';

export type SalaryStatus = 'PAID';

export type AdvanceStatus = 'PENDING' | 'SETTLED';

export type PaymentMethod = 'Cash' | 'Card' | 'Online';

export interface RefundRecord {
  timestamp: string;
  by: string;
  reason: string;
  amount: number;
  method?: PaymentMethod;
  items: CartItem[];
}

export type OnlineOrderStatus =
  | 'PENDING' | 'ACCEPTED' | 'PREPARING' | 'OUT_FOR_DELIVERY' | 'COMPLETED' | 'REJECTED';

// --- Main Models ---

export interface FloorTable {
  id?: number;
  number: string;
  status: TableStatus;
  waiter?: string;
  currentSale?: number;
  x?: number;
  y?: number;
}

export interface TableOrder {
  id?: number;
  tableId: number;
  status: OrderType;
  createdAt: string;
  items: CartItem[];
  total: number;
}

export interface HeldOrder {
  id?: number;
  timestamp: string;
  serverUser: string;
  orderType: OrderType;
  tableNumber?: string;
  kitchenStatus?: KitchenStatus;
  items: CartItem[];
  subtotal: number;
  discountPercent: number;
  discountAmount: number;
  deliveryCharge: number;
  packingCharge: number;
  taxPercent: number;
  taxAmount: number;
  otherCharge: number;
  loyaltyRedeemPoints?: number;
  loyaltyDiscount?: number;
  total: number;
  customer?: CustomerInfo;
  note?: string;
  onlineOrderId?: number;
  onlineOrderCloudId?: string | null;
}

export interface CustomerInfo {
  name?: string;
  phone?: string;
  address?: string;
}

export interface DealFallbackRecipe {
  inventoryId: string;
  qtyRequired: number;
}

export interface DealComponent {
  menuItemId: string;
  name: string;
  qty: number;
  weightKg?: number;
  /** Snapshot captured on save so deleting a component dish later does not break refunds or historical COGS. */
  fallbackRecipes?: DealFallbackRecipe[];
}

export interface CartItem {
  id: string;
  menuItemId: string;
  name: string;
  price: number;
  qty: number;
  /** Snapshot of the item's category at time of order so historical category reports survive menu edits. */
  categoryId?: string;
  categoryName?: string;
  /** Weight in kg when sold by weight (e.g. 2.4 for Grilled Fish); `price` stores the computed line total. */
  weightKg?: number;
  /** Snapshot of the per-kg selling rate at order time (e.g. 1800). */
  unitRate?: number;
  /** Written by partial refunds; never reduces `qty` so the original bill stays legible. */
  refundedQty?: number;
  modifiers?: ModifierSelection[];
  note?: string;
  customPrice?: number;
  /** Original catalog price per unit (or total for weighted lines) prior to an Owner instant-price override. */
  originalPrice?: number;
  /** Original per-kg selling rate prior to an Owner instant-price override on weighed lines. */
  originalUnitRate?: number;
  /** Optional internal reason logged when Owner overrides price (never printed on customer receipts). */
  priceOverrideNote?: string;
  /** Username of the Owner who applied an instant-price override. */
  priceOverrideBy?: string;
  /** True when this cart/sale line is a pre-configured Deal / Combo (excluded from bill-wide % discounts). */
  isDeal?: boolean;
  /** Snapshot of deal components at order time for receipt/KOT/KDS breakdown and deleted-dish fallback. */
  dealItems?: DealComponent[];
}

/** Shape persisted by the original app — keep it identical so existing carts still read. */
export interface ModifierSelection {
  group: string;
  name: string;
  price: number;
  /** Optional inventory deduction snapshot when this extra is linked to raw stock. */
  inventoryId?: string;
  qtyRequired?: number;
}

export interface PaymentDetail {
  method: PaymentMethod;
  amount: number;
  cashGiven?: number;
  change?: number;
}

export interface Sale {
  id?: number;
  localId?: number;
  timestamp: string;
  orderType: OrderType;
  tableNumber?: string;
  kitchenStatus?: KitchenStatus;
  serverUser: string;
  customer?: CustomerInfo;
  items: CartItem[];
  subtotal: number;
  discountPercent: number;
  discountAmount: number;
  deliveryCharge: number;
  packingCharge: number;
  taxPercent: number;
  taxAmount: number;
  otherCharge: number;
  loyaltyRedeemPoints?: number;
  loyaltyDiscount?: number;
  deliveryInfo?: CustomerInfo;
  deliveryStatus?: SaleDeliveryStatus;
  total: number;
  payments: PaymentDetail[];
  totalReceived: number;
  totalChange: number;
  refundedAmount?: number;
  refundStatus?: 'FULL' | 'PARTIAL';
  refunds?: RefundRecord[];
  /**
   * Ingredient cost snapshotted when the shift containing this sale is closed.
   * While undefined (shift still live), cost recalculates dynamically from current inventory unit costs.
   */
  lockedCost?: number;
  /** Permanent link to `ClosedShiftRecord.id` stamped when this sale's shift closes. */
  shiftId?: string;
  /** Immutable bill number stamped at checkout (e.g. "HBR-104") and preserved across devices. */
  orderNumber?: string;
  /** True when voided or replaced via Edit — row remains archived and searchable, excluded from revenue. */
  voided?: boolean;
  voidedAt?: string;
  voidedBy?: string;
  voidReason?: 'VOIDED' | 'REPLACED_BY_EDIT';
  /** Firestore doc id once the sale has been pushed (append-only in the cloud). */
  cloudId?: string;
  onlineOrderId?: string | null;
  createdAt?: string;
  updatedAt?: string;
}

/** Local inbox for website orders. `cloudId` is the Firestore doc id; the POS may only update those. */
export interface OnlineOrder {
  id?: number;
  cloudId?: string;
  createdAt: string;
  customer: CustomerInfo;
  orderType: OrderType;
  items: CartItem[];
  deliveryCharge?: number;
  discountPercent?: number;
  discountAmount?: number;
  total: number;
  status: OnlineOrderStatus;
  note?: string;
  acceptedAt?: string;
  preparingAt?: string;
  dispatchedAt?: string;
  completedAt?: string;
  rejectedAt?: string;
  rejectReason?: string;
  riderName?: string;
  eta?: string | null;
  /** Firestore doc id of the sale that fulfilled this order, once checked out. */
  saleId?: number;
  updatedAt?: string;
}

export type CategoryChannel = 'BOTH' | 'POS_ONLY' | 'WEBSITE_ONLY';

export interface Category {
  id: string;
  name: string;
  order?: number;
  /** Controls whether this category appears on POS, customer website, or both (default `'BOTH'`). */
  channel?: CategoryChannel;
  updatedAt?: string;
}

export interface MenuItem {
  id: string;
  categoryId: string;
  name: string;
  price: number;
  imageUrl?: string;
  description?: string;
  available?: boolean;
  /** Whether this item is published to the customer website (defaults `true` when omitted). */
  showOnWebsite?: boolean;
  /** Optional category override displayed on the customer website (defaults to `categoryId`). */
  websiteCategoryId?: string;
  /** When true, `price` represents selling rate per kg and cashier enters item weight at POS. */
  soldByWeight?: boolean;
  /** True when this menu item is a fixed Deal / Combo bundling multiple menu dishes. */
  isDeal?: boolean;
  /** Included menu dishes (and optional fallback recipes) for this Deal. */
  dealItems?: DealComponent[];
  /** Sum of included items' regular selling prices when this Deal was saved/edited. */
  regularPrice?: number;
  isAddon?: boolean;
  modifierGroups?: ModifierGroup[];
  /** Shared group key when 2+ menu items are bound into a single POS variant card. */
  variantGroupId?: string;
  /** Display title for the combined POS card (e.g. "Tikka Pizza"). */
  variantGroupName?: string;
  /** Short size/option label inside the variant picker (e.g. "Small", "Medium", "Large", "XL"). */
  variantLabel?: string;
  /** Explicit sort order (0-based) within the variant group. */
  variantOrder?: number;
  /** When true, this variant keeps its own modifierGroups instead of inheriting the group's shared dish modifiers. */
  useCustomModifiers?: boolean;
  createdAt?: string;
  updatedAt?: string;
}

export interface ModifierGroup {
  id: string;
  menuItemId?: string;
  name: string;
  required?: boolean;
  multiple?: boolean;
  /** Available via Cart "Extras" on every menu item. */
  global?: boolean;
  /** Category IDs this reusable group automatically applies to. */
  categoryIds?: string[];
  /** When true, tapping a matching dish opens the modifier picker immediately. */
  promptOnPick?: boolean;
  options: ModifierOption[];
}

export interface ModifierOption {
  name: string;
  price: number;
  /** Optional raw inventory ingredient deducted per unit sold when this extra is chosen. */
  inventoryId?: string;
  qtyRequired?: number;
}

export interface Recipe {
  id?: number;
  menuItemId: string;
  inventoryId: string;
  qtyRequired: number;
}

export interface InventoryItem {
  id: string;
  name: string;
  stock: number;
  unit: string;
  cost: number;
  lowStockThreshold?: number;
  createdAt?: string;
  updatedAt?: string;
}

export interface Supplier {
  id: string;
  name: string;
  phone?: string;
  email?: string;
  taxId?: string;
  website?: string;
  imageUrl?: string;
  address?: string;
  notes?: string;
}

export interface StockHistory {
  id?: number;
  ingredient: string;
  created: string;
  action: string;
  qtyBefore: number;
  qtyAfter: number;
  reason?: string;
}

export interface Customer {
  id: string;
  name: string;
  phone: string;
  address?: string;
  loyaltyPoints: number;
  totalOrders: number;
  totalSpent: number;
  lastVisit?: string;
  createdAt: string;
  updatedAt: string;
  /** Google People API resource name (`people/c...`) once linked with Google Contacts. */
  googleResourceName?: string;
  /** Latest Google People API ETag used for safe optimistic updates. */
  googleEtag?: string;
  /** Origin of the profile (`'POS'`, `'GOOGLE'`, or `'VCARD'`). */
  source?: 'POS' | 'GOOGLE' | 'VCARD';
}

export interface LoyaltyReward {
  id?: number;
  name: string;
  description: string;
  pointsRequired: number;
  discountAmount?: number;
  discountPercent?: number;
  active: boolean;
  createdAt?: string;
  updatedAt?: string;
}

export interface Waiter {
  id: string;
  name: string;
  active: boolean;
}

export interface KitchenOrder {
  id?: number;
  saleId: number;
  tableId: number;
  status: KitchenStatus;
  createdAt: string;
  items: KitchenOrderItem[];
  note?: string;
}

export interface KitchenOrderItem {
  name: string;
  qty: number;
  note?: string;
}

export interface User {
  id?: number;
  username: string;
  passwordHash?: string;
  authEmail?: string;
  cloudUid?: string;
  role: UserRole;
  active: boolean;
}

export interface Setting {
  key: string;
  value: any;
}

export interface Delivery {
  id?: number;
  saleId?: number;
  orderTotal?: number;
  onlineOrderId?: number;
  onlineOrderCloudId?: string | null;
  customerName: string;
  customerPhone: string;
  customerAddress: string;
  deliveryCharge: number;
  assignedTo?: string;
  eta?: string | null;
  status: DeliveryStatus;
  createdAt: string;
  acceptedAt?: string;
  pickedAt?: string;
  completedAt?: string;
  riderName?: string;
  deliveryNote?: string;
  codCollected?: boolean;
  codCollectedAt?: string;
  codCollectedBy?: string;
}

export interface Expense {
  id?: number;
  timestamp: string;
  amount: number;
  category: string;
  description: string;
  serverUser: string;
  status: ExpenseStatus;
  supplierId?: string;
  paymentMethod: string;
  receiptImage?: string;
  approvedBy?: string;
  approvedAt?: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface AuditLog {
  id?: number;
  timestamp: string;
  action: string;
  user: string;
  saleId?: number;
  details?: any;
}

export interface StaffMember {
  id?: number;
  name: string;
  phone: string;
  role: string;
  status: 'ACTIVE' | 'INACTIVE';
  joinDate: string;
  monthlySalary: number;
  createdAt?: string;
}

export interface Attendance {
  id?: number;
  staffId: number;
  date: string;
  status: AttendanceStatus;
  markedBy?: string;
  timestamp?: string;
}

export interface Leave {
  id?: number;
  staffId: number;
  startDate: string;
  endDate: string;
  type: string;
  reason: string;
  status: LeaveStatus;
  requestedAt: string;
  decidedBy?: string;
  decidedAt?: string;
}

export interface SalaryPayment {
  id?: number;
  staffId: number;
  /** 1-based calendar month, matching the legacy records. */
  month: number;
  year: number;
  baseSalary: number;
  advancesDeducted: number;
  netPaid: number;
  status: SalaryStatus;
  paidAt: string;
  paidBy: string;
}

export interface AdvancePayment {
  id?: number;
  staffId: number;
  date: string;
  amount: number;
  note?: string;
  status: AdvanceStatus;
  createdAt?: string;
  settledInPayroll?: string;
}

export interface StockIn {
  id?: number;
  supplierId?: string;
  ingredient: string;
  created: string;
  qty: number;
  unitPrice: number;
  totalCost: number;
  date?: string;
}

export interface SupplierPayment {
  id?: number;
  supplierId: string;
  date: string;
  amount: number;
  method: string;
  reference?: string;
}

export interface SupplierLedger {
  id?: number;
  supplierId: string;
  date: string;
  referenceNumber: string;
  description: string;
  qtyIn?: number;
  unitPrice?: number;
  totalCost?: number;
  cashPaid?: number;
  runningBalance: number;
}
