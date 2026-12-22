import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { BellRing, ChefHat, CloudOff, Globe, LogOut, Menu, RefreshCw } from 'lucide-react';
import { db } from './lib/db';
import { logAudit } from './lib/audit';
import { useLive } from './lib/useLive';
import { initializeApp, readSession, signOut, verifyStoredSession } from './lib/auth';
import {
  flushPendingSyncBeforeLogout,
  getSyncStatus,
  startSync,
  stopSync,
  subscribeToSync,
  syncNow,
} from './lib/sync';
import {
  addToCart,
  calculateCartTotals,
  composeWeightedItem,
  countCartByMenuId,
  decrementByMenuId,
  formatWeightKg,
  formatWeightShort,
  replaceCartLineModifiers,
  restoreDiscountFields,
  setQty,
  storedDiscountPercent,
  updateCartLineWeight,
} from './lib/cart';
import type { CartCharges } from './lib/cart';
import { getModifierLibrary, resolveDishModifierGroups } from './lib/modifiers';
import { buildMenuCards } from './lib/variants';
import { getCustomer } from './lib/customers';
import { holdOrder } from './lib/held';
import { deriveOnlineOrderCharges, setOrderStatus } from './lib/onlineOrders';
import { formatAmount } from './lib/format';
import { MIN_DELIVERY_ORDER, recordSale, reopenSale, verifyStock } from './lib/sales';
import { getSaleSharePhone, printReceipt } from './lib/receipt';
import {
  closePendingWhatsAppTab,
  createPendingClipboardImageCopy,
  navigatePendingWhatsAppTab,
  openPendingWhatsAppTab,
  renderInvoiceImage,
  shouldAutoSendInvoiceImage,
} from './lib/invoiceImage';
import { getPrinterSettings, PRINTER_SETTINGS_KEY, restorePrinterDevice } from './lib/printer';
import type { PrinterSettings } from './lib/printer';
import {
  PIN_PROTECTED_SCREENS,
  getPinPromptForScreen,
  requiresOwnerPinForScreen,
} from './lib/pinProtectedScreens';
import type { PinProtectedScreen } from './lib/pinProtectedScreens';
import { LoginScreen } from './components/LoginScreen';
import { Sidebar } from './components/Sidebar';
import { MenuGrid } from './components/MenuGrid';
import { CartPanel } from './components/CartPanel';
import { PaymentModal } from './components/PaymentModal';
import { InstantPriceModal } from './components/InstantPriceModal';
import { ModifierModal } from './components/ModifierModal';
import type { PriceOverrideSummary } from './lib/priceOverride';
import { VariantPickerModal } from './components/VariantPickerModal';
import { WeightModal } from './components/WeightModal';
import { HeldOrdersModal } from './components/HeldOrdersModal';
import { DeliveriesModal } from './components/DeliveriesModal';
import { CustomersModal } from './components/CustomersModal';
import { SalesHistoryModal } from './components/SalesHistoryModal';
import { InventoryModal } from './components/InventoryModal';
import { LiveStockPanel } from './components/LiveStockPanel';
import { RecentSalesPanel } from './components/RecentSalesPanel';
import { SuppliersModal } from './components/SuppliersModal';
import { ExpensesModal } from './components/ExpensesModal';
import { SalesAnalyticsModal } from './components/SalesAnalyticsModal';
import { ProfitLossModal } from './components/ProfitLossModal';
import { StaffModal } from './components/StaffModal';
import { OpeningCashModal } from './components/OpeningCashModal';
import { BlindCashModal } from './components/BlindCashModal';
import { OwnerPinModal } from './components/OwnerPinModal';
import { ShiftSummaryModal } from './components/ShiftSummaryModal';
import { ActivityLogModal } from './components/ActivityLogModal';
import { PrinterSettingsModal } from './components/PrinterSettingsModal';
import { AdminSettingsModal } from './components/AdminSettingsModal';
import { InvoiceShareModal } from './components/InvoiceShareModal';
import type { AutoInvoiceShareTask } from './components/InvoiceShareModal';
import { OnlineOrdersModal } from './components/OnlineOrdersModal';
import { KitchenDisplayModal } from './components/KitchenDisplayModal';
import { LowStockBanner } from './components/LowStockBanner';
import { useOrderAlert } from './hooks/useOrderAlert';
import { useLowStockAlert } from './hooks/useLowStockAlert';
import { useGoogleContactsSync } from './hooks/useGoogleContactsSync';
import { disconnectGoogleContacts } from './lib/googleContacts';
import type { CartItem, CustomerInfo, MenuItem, ModifierGroup, OnlineOrder, PaymentDetail, Sale, User, UserRole } from './lib/db/types';

type Session = { username: string; role: UserRole };

type ModifierSession =
  | { mode: 'add'; item: MenuItem; groups: ModifierGroup[]; weightContext?: { weightKg: number; unitRate: number; lineId?: string } }
  | { mode: 'edit'; item: MenuItem; groups: ModifierGroup[]; line: CartItem; weightContext?: { weightKg: number; unitRate: number; lineId?: string } };

type WeightSession =
  | { mode: 'add'; item: MenuItem }
  | { mode: 'edit'; item: MenuItem; line: CartItem; modifierSum: number };

const EMPTY_CHARGES: CartCharges = {
  orderType: 'DINE_IN',
  tableNumber: undefined,
  discountType: 'percent',
  discountPercent: 0,
  discountFixedAmount: 0,
  deliveryCharge: 0,
  packingCharge: 0,
  taxPercent: 0,
  otherCharge: 0,
  loyaltyPoints: 0,
};

function App() {
  const [session, setSession] = useState<Session | null>(readSession());
  const [cart, setCart] = useState<CartItem[]>([]);
  const [charges, setCharges] = useState<CartCharges>(EMPTY_CHARGES);
  const [customer, setCustomer] = useState<CustomerInfo>({});
  const [loyaltyBalance, setLoyaltyBalance] = useState(0);
  const [modifying, setModifying] = useState<ModifierSession | null>(null);
  const [weighing, setWeighing] = useState<WeightSession | null>(null);
  const [pickingGroupId, setPickingGroupId] = useState<string | null>(null);
  const modifierLibrary = useLive(() => getModifierLibrary(), []) ?? [];
  const menuItems = useLive(() => db.menu.toArray(), []) ?? [];
  const storedPrinterRow = useLive(() => db.settings.get(PRINTER_SETTINGS_KEY), []);
  const autoSendImageEnabled =
    (storedPrinterRow?.value as Partial<PrinterSettings> | undefined)?.autoSendImageInvoice !== false;
  const [paying, setPaying] = useState(false);
  const [instantPriceFocusId, setInstantPriceFocusId] = useState<string | null | undefined>(undefined);
  const [navOpen, setNavOpen] = useState(false);
  const [heldOpen, setHeldOpen] = useState(false);
  const [deliveriesOpen, setDeliveriesOpen] = useState(false);
  const [customersOpen, setCustomersOpen] = useState(false);
  const [salesOpen, setSalesOpen] = useState(false);
  const [inventoryOpen, setInventoryOpen] = useState(false);
  const [inventoryInitialFilter, setInventoryInitialFilter] = useState<'all' | 'low'>('all');
  const [suppliersOpen, setSuppliersOpen] = useState(false);
  const [expensesOpen, setExpensesOpen] = useState(false);
  const [analyticsOpen, setAnalyticsOpen] = useState(false);
  const [pnlOpen, setPnlOpen] = useState(false);
  const [staffOpen, setStaffOpen] = useState(false);
  const [openingCashOpen, setOpeningCashOpen] = useState(false);
  const [blindCloseOpen, setBlindCloseOpen] = useState(false);
  const [pinForSalesHistory, setPinForSalesHistory] = useState(false);
  const [pendingPinScreen, setPendingPinScreen] = useState<PinProtectedScreen | null>(null);
  const [shiftSummaryOpen, setShiftSummaryOpen] = useState(false);
  const [activityLogOpen, setActivityLogOpen] = useState(false);
  const [printerOpen, setPrinterOpen] = useState(false);
  const [invoiceShare, setInvoiceShare] = useState<{
    sale: Sale;
    autoOpened: boolean;
    autoShareTask?: AutoInvoiceShareTask;
  } | null>(null);
  const [adminOpen, setAdminOpen] = useState(false);
  const [onlineOrdersOpen, setOnlineOrdersOpen] = useState(false);
  const [kdsOpen, setKdsOpen] = useState(false);
  const [activeOnlineOrder, setActiveOnlineOrder] = useState<OnlineOrder | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [lastAddedMenuId, setLastAddedMenuId] = useState<string | null>(null);
  const [lastAddedLineId, setLastAddedLineId] = useState<string | null>(null);

  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const addedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const loggingOutRef = useRef(false);

  const totals = calculateCartTotals(cart, charges);
  const cartQtyByMenuId = useMemo(() => countCartByMenuId(cart), [cart]);
  const activeVariantEntry = pickingGroupId
    ? buildMenuCards(menuItems).find(
        (entry) => entry.kind === 'group' && entry.groupId === pickingGroupId,
      )
    : null;
  const activeVariantGroup = activeVariantEntry?.kind === 'group' ? activeVariantEntry : null;

  useEffect(() => {
    initializeApp().catch((err) => console.error('App init failed:', err));
    restorePrinterDevice().catch(() => {});
  }, []);

  useEffect(() => {
    if (!session) return;
    let active = true;
    initializeApp()
      .then(() => verifyStoredSession())
      .then((verified) => {
        if (!active) return;
        if (!verified) {
          setSession(null);
          setCart([]);
          setCharges(EMPTY_CHARGES);
          setCustomer({});
          setLoyaltyBalance(0);
          setActiveOnlineOrder(null);
          return;
        }
        if (verified.role !== session.role || verified.username !== session.username) {
          setSession({ username: verified.username, role: verified.role });
        }
        startSync();
      })
      .catch((err) => {
        console.error('App init failed:', err);
        if (active) startSync();
      });
    return () => {
      active = false;
      stopSync();
    };
  }, [session]);

  useEffect(() => {
    let active = true;
    getCustomer(customer.phone).then((found) => {
      if (active) setLoyaltyBalance(found?.loyaltyPoints || 0);
    });
    return () => {
      active = false;
    };
  }, [customer.phone]);

  const notify = useCallback((message: string) => {
    setToast(message);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToast(null), 3000);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
      if (addedTimerRef.current) clearTimeout(addedTimerRef.current);
    };
  }, []);

  const { pendingCount: pendingOnlineCount, recentArrival: onlineOrderPulse } = useOrderAlert(notify, onlineOrdersOpen);
  const canSeeLowStock = session?.role === 'OWNER' || session?.role === 'MANAGER';
  const { lowStockItems, threshold: lowStockThreshold } = useLowStockAlert(
    Boolean(canSeeLowStock),
    notify,
  );
  const googleContactsSync = useGoogleContactsSync(
    Boolean(canSeeLowStock),
    session?.username || 'Staff',
    notify,
  );

  const addCartItem = useCallback(
    (cartItem: CartItem) => {
      const existing = cart.find((i) => i.id === cartItem.id);
      const nextQty = existing ? existing.qty + 1 : cartItem.qty;
      setCart((current) => addToCart(current, cartItem));
      setLastAddedMenuId(cartItem.menuItemId || cartItem.id);
      setLastAddedLineId(cartItem.id);
      if (addedTimerRef.current) clearTimeout(addedTimerRef.current);
      addedTimerRef.current = setTimeout(() => {
        setLastAddedMenuId(null);
        setLastAddedLineId(null);
      }, 950);
      notify(
        cartItem.weightKg
          ? `Added ${formatWeightShort(cartItem.weightKg)} ${cartItem.name} to cart`
          : `Added ${cartItem.name} to cart (×${nextQty})`,
      );
    },
    [cart, notify],
  );

  function pickItem(item: MenuItem) {
    if (item.soldByWeight) {
      setWeighing({ mode: 'add', item });
      return;
    }
    const groups = resolveDishModifierGroups(item, modifierLibrary, 'pick');
    if (groups.length > 0) {
      setModifying({ mode: 'add', item, groups });
      return;
    }
    const line: CartItem = {
      id: item.id,
      menuItemId: item.id,
      name: item.name,
      price: item.price,
      qty: 1,
    };
    if (item.categoryId) line.categoryId = item.categoryId;
    if (item.isDeal || item.dealItems?.length) line.isDeal = true;
    if (item.dealItems?.length) line.dealItems = item.dealItems;
    addCartItem(line);
  }

  function editCartLineWeight(line: CartItem) {
    const canonicalId = line.menuItemId || line.id;
    const found = menuItems.find((m) => m.id === canonicalId);
    const modSum = (line.modifiers ?? []).reduce((sum, m) => sum + (Number(m.price) || 0), 0);
    const baseName = line.modifiers?.length
      ? line.name.replace(/\s*\([^)]*\)$/, '').trim() || line.name
      : line.name;
    const unitRate = line.unitRate ?? found?.price ?? Math.max(0, (Number(line.price) || 0) - modSum);
    const baseItem: MenuItem = {
      ...(found ?? { id: canonicalId, categoryId: line.categoryId || '', name: baseName, price: unitRate }),
      price: unitRate,
      soldByWeight: true,
    };
    setWeighing({ mode: 'edit', item: baseItem, line, modifierSum: modSum });
  }

  function editCartLineModifiers(line: CartItem) {
    const canonicalId = line.menuItemId || line.id;
    const found = menuItems.find((m) => m.id === canonicalId);
    const modSum = (line.modifiers ?? []).reduce((sum, m) => sum + (Number(m.price) || 0), 0);
    const baseName = line.modifiers?.length
      ? line.name.replace(/\s*\([^)]*\)$/, '').trim() || line.name
      : line.name;
    const baseItem: MenuItem = found ?? {
      id: canonicalId,
      categoryId: line.categoryId || '',
      name: baseName,
      price: Math.max(0, (Number(line.price) || 0) - modSum),
      ...(line.isDeal || line.dealItems?.length ? { isDeal: true } : {}),
      ...(line.dealItems?.length ? { dealItems: line.dealItems } : {}),
    };
    const groups = resolveDishModifierGroups(baseItem, modifierLibrary, 'edit');
    const weightContext =
      line.weightKg && line.weightKg > 0
        ? {
            weightKg: line.weightKg,
            unitRate: line.unitRate ?? found?.price ?? Math.max(0, (Number(line.price) || 0) - modSum),
            lineId: line.id,
          }
        : undefined;
    setModifying({ mode: 'edit', item: baseItem, groups, line, weightContext });
  }

  const resetOrder = useCallback(() => {
    setCart([]);
    setCharges(EMPTY_CHARGES);
    setCustomer({});
    setLoyaltyBalance(0);
    setActiveOnlineOrder(null);
    setInstantPriceFocusId(undefined);
  }, []);

  const decrementMenuItem = useCallback((item: MenuItem) => {
    setCart((current) => decrementByMenuId(current, item.id));
  }, []);

  const clearCart = useCallback(() => {
    resetOrder();
    notify('Cart cleared.');
  }, [notify, resetOrder]);

  const hold = useCallback(async () => {
    if (!cart.length) return;
    const onlineRef = activeOnlineOrder
      ? { onlineOrderId: activeOnlineOrder.id, onlineOrderCloudId: activeOnlineOrder.cloudId ?? null }
      : undefined;
    const id = await holdOrder(cart, charges, customer.phone ? customer : undefined, session?.username || 'Staff', onlineRef);
    resetOrder();
    notify(`Held order #${id}${charges.tableNumber ? ` (${charges.tableNumber})` : ''}.`);
  }, [activeOnlineOrder, cart, charges, customer, notify, resetOrder, session?.username]);

  const startCheckout = useCallback(async () => {
    if (!cart.length) return;
    if (session?.role === 'WAITER') {
      notify('Waiters cannot take payments. Ask a cashier or manager.');
      return;
    }
    if (charges.orderType === 'DELIVERY' && !customer.phone?.trim()) {
      notify('Delivery orders need a customer phone number.');
      return;
    }
    if (charges.orderType === 'DELIVERY' && totals.subtotal - totals.discountAmount < MIN_DELIVERY_ORDER) {
      notify(`Minimum order total for delivery is ${formatAmount(MIN_DELIVERY_ORDER)}.`);
      return;
    }
    const stockError = await verifyStock(cart);
    if (stockError) {
      notify(stockError);
      return;
    }
    setPaying(true);
  }, [cart, charges.orderType, customer.phone, notify, session?.role, totals.discountAmount, totals.subtotal]);

  useEffect(() => {
    if (!session) return;
    function onKeyDown(e: KeyboardEvent) {
      const target = e.target as HTMLElement | null;
      const isInput =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable);

      if (e.key === '/' && !isInput) {
        e.preventDefault();
        document.getElementById('posMenuSearchInput')?.focus();
      } else if (e.key === 'F2' && cart.length > 0 && !paying) {
        e.preventDefault();
        void startCheckout();
      } else if (e.key === 'F4' && cart.length > 0 && !paying) {
        e.preventDefault();
        void hold();
      } else if (e.key === 'F8') {
        e.preventDefault();
        setKdsOpen((prev) => !prev);
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [session, cart.length, paying, hold, startCheckout]);

  async function closeOnlineOrder(saleId: number) {
    const order = activeOnlineOrder;
    if (!order?.id) return;
    const status = order.orderType === 'DELIVERY' ? 'PREPARING' : 'COMPLETED';
    await db.onlineOrders.update(order.id, { saleId });
    await setOrderStatus(order.id, status, session?.username || 'Staff');
  }

  async function complete(payments: PaymentDetail[]) {
    if (charges.orderType === 'DELIVERY' && !customer.phone?.trim()) {
      notify('Delivery orders need a customer phone number.');
      return;
    }
    if (charges.orderType === 'DELIVERY' && totals.subtotal - totals.discountAmount < MIN_DELIVERY_ORDER) {
      notify(`Minimum order total for delivery is ${formatAmount(MIN_DELIVERY_ORDER)}.`);
      return;
    }

    const stockError = await verifyStock(cart);
    if (stockError) {
      notify(stockError);
      return;
    }

    const tableNumber = charges.orderType === 'DINE_IN' ? charges.tableNumber : undefined;
    const saleCustomer =
      customer.phone?.trim() || customer.name?.trim() || customer.address?.trim() ? customer : undefined;
    const persistedDiscountPercent = storedDiscountPercent(charges);

    // Reserve the clipboard image promise & WhatsApp tab synchronously inside the billing click gesture
    // so popup blockers allow redirecting straight into the customer's chat right after checkout.
    const preSalePhone = getSaleSharePhone({
      customer: saleCustomer,
      deliveryInfo: charges.orderType === 'DELIVERY' ? saleCustomer : undefined,
    });
    const willAutoOpenChat = shouldAutoSendInvoiceImage(
      {
        orderType: charges.orderType,
        customer: saleCustomer,
        deliveryInfo: charges.orderType === 'DELIVERY' ? saleCustomer : undefined,
      },
      { autoSendImageInvoice: autoSendImageEnabled },
    );
    const pendingCopy = willAutoOpenChat ? createPendingClipboardImageCopy() : null;
    const pendingPopup = willAutoOpenChat ? openPendingWhatsAppTab(preSalePhone) : null;

    try {
      const saleId = await recordSale({
        items: cart,
        orderType: charges.orderType,
        tableNumber,
        serverUser: session?.username || 'Staff',
        subtotal: totals.subtotal,
        discountPercent: persistedDiscountPercent,
        discountAmount: totals.discountAmount,
        deliveryCharge: totals.deliveryCharge,
        packingCharge: totals.packingCharge,
        taxPercent: charges.taxPercent,
        taxAmount: totals.taxAmount,
        otherCharge: totals.otherCharge,
        loyaltyRedeemPoints: charges.loyaltyPoints,
        loyaltyDiscount: totals.loyaltyDiscount,
        total: totals.grandTotal,
        payments,
        customer: saleCustomer,
        deliveryInfo: charges.orderType === 'DELIVERY' ? saleCustomer : undefined,
        onlineOrderId: activeOnlineOrder?.cloudId ?? null,
        onlineOrderLocalId: activeOnlineOrder?.id,
      });
      await closeOnlineOrder(saleId).catch((err) => console.warn('Failed to update online order status:', err));
      if (saleCustomer?.phone) {
        void googleContactsSync.pushCustomer(saleCustomer.phone);
      }
      const sale: Sale = {
        id: saleId,
        timestamp: new Date().toISOString(),
        orderType: charges.orderType,
        tableNumber,
        serverUser: session?.username || 'Staff',
        items: cart,
        subtotal: totals.subtotal,
        discountPercent: persistedDiscountPercent,
        discountAmount: totals.discountAmount,
        deliveryCharge: totals.deliveryCharge,
        packingCharge: totals.packingCharge,
        taxPercent: charges.taxPercent,
        taxAmount: totals.taxAmount,
        otherCharge: totals.otherCharge,
        total: totals.grandTotal,
        payments,
        customer: saleCustomer,
        deliveryInfo: charges.orderType === 'DELIVERY' ? saleCustomer : undefined,
        totalReceived: payments.reduce(
          (sum, p) => sum + (p.method === 'Cash' && p.cashGiven != null ? p.cashGiven : p.amount),
          0,
        ),
        totalChange: payments.reduce((sum, p) => sum + (Number(p.change) || 0), 0),
      };
      resetOrder();
      setPaying(false);
      notify(`Sale #${saleId} completed — ${formatAmount(totals.grandTotal)}`);
      const printerPromise = getPrinterSettings();
      if (willAutoOpenChat && preSalePhone) {
        const imagePromise = printerPromise.then((printer) => {
          if (!shouldAutoSendInvoiceImage(sale, printer)) {
            setInvoiceShare(null);
            throw new Error('Auto-send image invoice disabled.');
          }
          return renderInvoiceImage(sale, printer);
        });
        const copyPromise = imagePromise.then(
          async (img) => {
            pendingCopy?.resolve(img.blob);
            if (!pendingCopy) return false;
            // Give Chromium/Safari a brief window to finish the clipboard write before tab redirect.
            return await Promise.race([
              pendingCopy.writePromise,
              new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 1200)),
            ]);
          },
          () => {
            pendingCopy?.cancel();
            return false;
          },
        );
        const chatPromise = Promise.all([imagePromise, copyPromise]).then(
          ([img]) => navigatePendingWhatsAppTab(pendingPopup, img.phone || preSalePhone),
          () => {
            closePendingWhatsAppTab(pendingPopup);
            return false;
          },
        );
        setInvoiceShare({
          sale,
          autoOpened: true,
          autoShareTask: { phone: preSalePhone, imagePromise, copyPromise, chatPromise },
        });
      }
      printerPromise.then((printer) => {
        if (!willAutoOpenChat && shouldAutoSendInvoiceImage(sale, printer)) {
          setInvoiceShare({ sale, autoOpened: true });
        }
        if (!printer.autoPrint) return;
        setTimeout(() => {
          printReceipt(sale)
            .then((how) => {
              if (how === 'browser') notify('Printer unavailable — printing from the browser instead.');
            })
            .catch((e) => {
              console.error('Print receipt failed', e);
              notify('Printing failed. Sale was still recorded.');
            });
        }, 300);
      });
    } catch (err) {
      pendingCopy?.cancel();
      closePendingWhatsAppTab(pendingPopup);
      console.error('Sale failed:', err);
      notify('Failed to process sale. Please try again.');
    }
  }

  if (!session) {
    return <LoginScreen onSignedIn={(user: User) => setSession({ username: user.username, role: user.role })} />;
  }

  function openPinProtectedScreen(screen: PinProtectedScreen) {
    switch (screen) {
      case 'salesAnalytics':
        setAnalyticsOpen(true);
        break;
      case 'profitLoss':
        setPnlOpen(true);
        break;
      case 'shiftSummary':
        setShiftSummaryOpen(true);
        break;
      case 'expenses':
        setExpensesOpen(true);
        break;
    }
  }

  function requestPinProtectedScreen(screen: PinProtectedScreen) {
    if (!session) return;
    if (requiresOwnerPinForScreen(screen, session.role)) {
      setPendingPinScreen(screen);
    } else {
      openPinProtectedScreen(screen);
    }
  }

  async function handleLogout() {
    if (loggingOutRef.current) return;
    loggingOutRef.current = true;
    try {
      await flushPendingSyncBeforeLogout(2500);
    } finally {
      disconnectGoogleContacts(false);
      signOut();
      setSession(null);
      resetOrder();
      setPendingPinScreen(null);
      setAnalyticsOpen(false);
      setPnlOpen(false);
      setShiftSummaryOpen(false);
      setExpensesOpen(false);
      setPinForSalesHistory(false);
      setSalesOpen(false);
      setInvoiceShare(null);
      loggingOutRef.current = false;
    }
  }

  async function handleReopenSale(sale: Sale) {
    if (!session) return;
    await reopenSale(sale, session.username);
    const remainingItems = (sale.items || [])
      .map((line) => ({
        ...line,
        qty: Math.max(0, (Number(line.qty) || 0) - (Number(line.refundedQty) || 0)),
        refundedQty: undefined,
      }))
      .filter((line) => line.qty > 0);
    setCart(remainingItems);
    setCharges({
      orderType: sale.orderType || 'DINE_IN',
      tableNumber: sale.tableNumber,
      ...restoreDiscountFields(sale.discountPercent, sale.discountAmount),
      deliveryCharge: Number(sale.deliveryCharge) || 0,
      packingCharge: Number(sale.packingCharge) || 0,
      taxPercent: Number(sale.taxPercent) || 0,
      otherCharge: Number(sale.otherCharge) || 0,
      loyaltyPoints: Number(sale.loyaltyRedeemPoints) || 0,
    });
    setCustomer(sale.customer || sale.deliveryInfo || {});
    let linkedOrder: OnlineOrder | undefined;
    if (sale.onlineOrderId) {
      linkedOrder = await db.onlineOrders.where('cloudId').equals(sale.onlineOrderId).first();
    }
    if (!linkedOrder && sale.id !== undefined) {
      linkedOrder = (await db.onlineOrders.toArray()).find((o) => o.saleId === sale.id);
    }
    setActiveOnlineOrder(linkedOrder ?? null);
    setSalesOpen(false);
    notify(`Order #${sale.id} loaded back into the cart.`);
    if (typeof window !== 'undefined' && window.innerWidth < 1024) {
      setTimeout(() => {
        document.getElementById('posCartMobileAnchor')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, 120);
    }
  }

  return (
    <div className="h-screen overflow-hidden bg-ui-bg flex flex-col">
      <header className="bg-white px-2.5 sm:px-6 h-14 flex justify-between items-center gap-1.5 sm:gap-3 sticky top-0 z-40 border-b border-[#d4d4d8] shrink-0">
        <div className="flex items-center gap-1.5 sm:gap-3 min-w-0">
          <button
            type="button"
            onClick={() => setNavOpen(true)}
            aria-label="Open navigation"
            className="relative lg:hidden w-9 h-9 shrink-0 rounded-[8px] border border-[#788991] bg-white hover:bg-[#eff6ff] text-[#000000] flex items-center justify-center"
          >
            <Menu className="w-4 h-4" aria-hidden />
            {pendingOnlineCount > 0 ? (
              <span
                aria-hidden
                className="absolute -top-1 -right-1 w-2.5 h-2.5 rounded-full bg-[#5b3ee0] ring-2 ring-white animate-pulse"
              />
            ) : canSeeLowStock && lowStockItems.length > 0 ? (
              <span
                aria-hidden
                className="absolute -top-1 -right-1 w-2.5 h-2.5 rounded-full bg-red-600 ring-2 ring-white animate-pulse"
              />
            ) : null}
          </button>
          <h1 className="font-display text-sm sm:text-xl font-medium tracking-normal flex items-center gap-1.5 sm:gap-2.5 min-w-0">
            <img src="/logo.png" alt="Hungry Birds" className="w-8 h-8 sm:w-9 sm:h-9 object-contain shrink-0" />
            <span
              className={`text-[#000000] truncate ${
                pendingOnlineCount > 0 ? 'sr-only sm:not-sr-only' : ''
              }`}
            >
              Hungry Birds
            </span>
          </h1>
          <span className="hidden sm:inline-flex text-xs px-3 py-1 rounded-[88px] bg-[#eff6ff] font-semibold text-[#2941e0] shrink-0">
            {session.role}
          </span>
        </div>
        <div className="flex items-center gap-1.5 sm:gap-3 shrink-0">
          <button
            type="button"
            onClick={() => setOnlineOrdersOpen(true)}
            title={
              pendingOnlineCount > 0
                ? `${pendingOnlineCount} pending online ${pendingOnlineCount === 1 ? 'order' : 'orders'}`
                : 'Open Online Orders'
            }
            aria-label={
              pendingOnlineCount > 0
                ? `Online orders (${pendingOnlineCount} pending)`
                : 'Online orders'
            }
            className={`relative px-2.5 sm:px-3.5 h-9 rounded-[8px] text-xs font-semibold transition flex items-center gap-1.5 shrink-0 ${
              pendingOnlineCount > 0
                ? `bg-[#5b3ee0] hover:bg-[#4c31c9] text-white shadow-sm ${
                    onlineOrderPulse ? 'ring-2 ring-[#c5b9fa] animate-pulse' : ''
                  }`
                : 'bg-[#eff6ff] hover:bg-[#e0edff] text-[#2941e0]'
            }`}
          >
            {pendingOnlineCount > 0 ? (
              <>
                <span className="relative flex h-2 w-2 shrink-0" aria-hidden>
                  <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-white opacity-75" />
                  <span className="relative inline-flex rounded-full h-2 w-2 bg-white" />
                </span>
                <BellRing className="w-4 h-4 shrink-0" aria-hidden />
                <span className="hidden sm:inline">Online</span>
                <span className="px-1.5 py-0.5 rounded-full bg-white text-[#5b3ee0] text-[11px] font-bold leading-none tabular-nums">
                  {pendingOnlineCount}
                </span>
              </>
            ) : (
              <>
                <Globe className="w-4 h-4 shrink-0" aria-hidden />
                <span className="hidden sm:inline">Online</span>
              </>
            )}
          </button>
          <button
            type="button"
            onClick={() => setKdsOpen(true)}
            title="Open Kitchen Display System (F8)"
            className="bg-[#eff6ff] hover:bg-[#e0edff] text-[#2941e0] px-2.5 sm:px-3.5 h-9 rounded-[8px] text-xs font-semibold transition flex items-center gap-1 sm:gap-1.5 shrink-0"
          >
            <ChefHat className="w-4 h-4 shrink-0" aria-hidden /> <span>KDS</span>
          </button>
          <SyncBadge />
          <span className="hidden lg:inline text-xs text-[#526066]">
            Welcome, <strong className="font-medium text-[#000000]">{session.username}</strong>
          </span>
          <button
            type="button"
            onClick={() => void handleLogout()}
            aria-label="Logout"
            className="bg-white hover:bg-red-50 text-[#000000] hover:text-red-700 border border-[#788991] px-2.5 sm:px-4 h-9 rounded-[8px] text-xs font-medium transition flex items-center gap-1 sm:gap-1.5 shrink-0"
          >
            <LogOut className="w-3.5 h-3.5 shrink-0" aria-hidden /> <span className="hidden min-[360px]:inline">Logout</span>
          </button>
        </div>
      </header>

      <div className="flex flex-1 min-h-0">
        <Sidebar
          role={session.role}
          username={session.username}
          open={navOpen}
          onClose={() => setNavOpen(false)}
          onSignOut={() => void handleLogout()}
          onOpenKds={() => setKdsOpen(true)}
          onOpenHeldOrders={() => setHeldOpen(true)}
          onOpenDeliveries={() => setDeliveriesOpen(true)}
          onOpenCustomers={() => setCustomersOpen(true)}
          onOpenSalesHistory={() => {
            if (session.role === 'CASHIER' || session.role === 'WAITER') {
              setPinForSalesHistory(true);
            } else {
              setSalesOpen(true);
            }
          }}
          onOpenInventory={() => {
            setInventoryInitialFilter('all');
            setInventoryOpen(true);
          }}
          lowStockCount={canSeeLowStock ? lowStockItems.length : 0}
          onOpenSuppliers={() => setSuppliersOpen(true)}
          onOpenExpenses={() => requestPinProtectedScreen('expenses')}
          onOpenAnalytics={() => requestPinProtectedScreen('salesAnalytics')}
          onOpenPnl={() => requestPinProtectedScreen('profitLoss')}
          onOpenStaff={() => setStaffOpen(true)}
          onOpenOpeningCash={() => setOpeningCashOpen(true)}
          onOpenBlindClose={() => setBlindCloseOpen(true)}
          onOpenShiftSummary={() => requestPinProtectedScreen('shiftSummary')}
          onOpenActivityLog={() => setActivityLogOpen(true)}
          onOpenPrinter={() => setPrinterOpen(true)}
          onOpenAdmin={() => setAdminOpen(true)}
          onOpenOnlineOrders={() => setOnlineOrdersOpen(true)}
        />

        <main className="flex-1 min-w-0 overflow-y-auto p-3 sm:p-4 pb-28 lg:pb-4 grid grid-cols-1 lg:grid-cols-3 gap-4 items-start">
          <div className="lg:col-span-2 space-y-4">
            {pendingOnlineCount > 0 && !onlineOrdersOpen && (
              <div
                role="status"
                aria-live="polite"
                className={`rounded-2xl bg-[#000524] border border-[#5b3ee0] px-4 py-3 text-white flex flex-wrap items-center justify-between gap-3 shadow-lg ${
                  onlineOrderPulse ? 'ring-2 ring-[#c5b9fa]' : ''
                }`}
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <span className="relative flex h-2.5 w-2.5 shrink-0" aria-hidden>
                    <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-[#c5b9fa] opacity-75" />
                    <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-[#5b3ee0]" />
                  </span>
                  <BellRing className="w-4 h-4 text-[#c5b9fa] shrink-0" aria-hidden />
                  <p className="text-xs sm:text-sm font-medium">
                    <strong>
                      {pendingOnlineCount} new online {pendingOnlineCount === 1 ? 'order' : 'orders'}
                    </strong>{' '}
                    waiting to be accepted
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setOnlineOrdersOpen(true)}
                  className="px-4 h-9 rounded-[8px] bg-[#5b3ee0] hover:bg-[#4c31c9] text-white text-xs font-semibold transition shrink-0"
                >
                  View &amp; Accept
                </button>
              </div>
            )}

            {canSeeLowStock && lowStockItems.length > 0 && !inventoryOpen && (
              <LowStockBanner
                items={lowStockItems}
                threshold={lowStockThreshold}
                onOpenInventory={() => {
                  setInventoryInitialFilter('low');
                  setInventoryOpen(true);
                }}
              />
            )}

            <MenuGrid
              onPick={pickItem}
              onPickGroup={(group) => setPickingGroupId(group.groupId)}
              onDecrement={decrementMenuItem}
              hasAutoModifiers={(item) => resolveDishModifierGroups(item, modifierLibrary, 'pick').length > 0}
              cartQtyByMenuId={cartQtyByMenuId}
              lastAddedMenuId={lastAddedMenuId}
              role={session.role}
              username={session.username}
              notify={notify}
            />

            <div id="posCartMobileAnchor" className="lg:hidden scroll-mb-24 scroll-mt-4">
              <CartPanel
                items={cart}
                role={session.role}
                charges={charges}
                customer={customer}
                loyaltyBalance={loyaltyBalance}
                lastAddedLineId={lastAddedLineId}
                onChange={setCharges}
                onCustomerChange={setCustomer}
                notify={notify}
                onQtyChange={(id, qty) => setCart((c) => setQty(c, id, qty))}
                onRemove={(id) => setCart((c) => c.filter((i) => i.id !== id))}
                onEditModifiers={editCartLineModifiers}
                onEditWeight={editCartLineWeight}
                onInstantPrice={session.role === 'OWNER' ? (lineId) => setInstantPriceFocusId(lineId ?? null) : undefined}
                onClear={clearCart}
                onHold={hold}
                onCheckout={() => void startCheckout()}
              />
            </div>

            <div className="space-y-4">
              <RecentSalesPanel
                role={session.role}
                hasCartItems={cart.length > 0}
                onManage={() => {
                  if (session.role === 'CASHIER' || session.role === 'WAITER') {
                    setPinForSalesHistory(true);
                  } else {
                    setSalesOpen(true);
                  }
                }}
                onEdit={handleReopenSale}
                onReprint={async (sale) => {
                  try {
                    const how = await printReceipt(sale);
                    notify(
                      how === 'browser'
                        ? `Reprinting Order #${sale.id} from browser.`
                        : `Reprinted Order #${sale.id}.`,
                    );
                  } catch {
                    notify('Failed to reprint receipt.');
                  }
                }}
                onShare={(sale) => {
                  setInvoiceShare({ sale, autoOpened: false });
                }}
              />

              <LiveStockPanel
                canManage={session.role === 'OWNER' || session.role === 'MANAGER'}
                username={session.username}
                onManage={() => {
                  setInventoryInitialFilter('all');
                  setInventoryOpen(true);
                }}
              />
            </div>
          </div>

          <aside className="hidden lg:block lg:sticky lg:top-0">
            <CartPanel
              items={cart}
              role={session.role}
              charges={charges}
              customer={customer}
              loyaltyBalance={loyaltyBalance}
              lastAddedLineId={lastAddedLineId}
              onChange={setCharges}
              onCustomerChange={setCustomer}
              notify={notify}
              onQtyChange={(id, qty) => setCart((c) => setQty(c, id, qty))}
              onRemove={(id) => setCart((c) => c.filter((i) => i.id !== id))}
              onEditModifiers={editCartLineModifiers}
              onEditWeight={editCartLineWeight}
              onInstantPrice={session.role === 'OWNER' ? (lineId) => setInstantPriceFocusId(lineId ?? null) : undefined}
              onClear={clearCart}
              onHold={hold}
              onCheckout={() => void startCheckout()}
            />
          </aside>
        </main>
      </div>

      {cart.length > 0 && (() => {
        const count = cart.reduce((s, i) => s + i.qty, 0);
        return (
          <div
            className={`lg:hidden fixed bottom-0 inset-x-0 z-30 bg-[#000524] border-t px-4 py-2.5 flex items-center justify-between gap-3 shadow-2xl transition-all ${
              lastAddedLineId ? 'border-emerald-400 ring-2 ring-emerald-400/60' : 'border-[#795afa]/40'
            }`}
          >
            <button
              type="button"
              onClick={() => document.getElementById('posCartMobileAnchor')?.scrollIntoView({ behavior: 'smooth', block: 'end' })}
              className="text-left min-w-0"
            >
              <div className="text-[11px] font-medium text-[#c5b9fa]">
                {count} {count === 1 ? 'item' : 'items'} · {charges.orderType.replace('_', ' ')}
                {charges.tableNumber ? ` (${charges.tableNumber})` : ''}
              </div>
              <div className="font-display text-base font-semibold text-white tabular-nums">
                {formatAmount(totals.grandTotal)}
              </div>
            </button>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => document.getElementById('posCartMobileAnchor')?.scrollIntoView({ behavior: 'smooth', block: 'end' })}
                className="px-3 h-10 rounded-[8px] border border-[#c5b9fa]/60 text-xs font-medium text-white hover:bg-white/10 transition"
              >
                View Order
              </button>
              <button
                type="button"
                onClick={() => void startCheckout()}
                className="px-4 h-10 rounded-[8px] bg-[#2941e0] hover:bg-[#1f35c4] text-xs font-semibold text-white transition"
              >
                Checkout
              </button>
            </div>
          </div>
        );
      })()}

      {paying && (
        <PaymentModal
          total={totals.grandTotal}
          onCancel={() => setPaying(false)}
          onConfirm={complete}
        />
      )}

      {instantPriceFocusId !== undefined && session.role === 'OWNER' && cart.length > 0 && (
        <InstantPriceModal
          items={cart}
          focusLineId={instantPriceFocusId}
          username={session.username}
          onClose={() => setInstantPriceFocusId(undefined)}
          onApply={(nextItems, summary: PriceOverrideSummary, overrideNote: string) => {
            setCart(nextItems);
            setInstantPriceFocusId(undefined);
            const parts: string[] = [];
            if (summary.profit > 0) parts.push(`+${formatAmount(summary.profit)} profit`);
            if (summary.loss > 0) parts.push(`-${formatAmount(summary.loss)} loss`);
            const varianceText = parts.length ? parts.join(', ') : 'Reset to original prices';
            const auditDetails =
              summary.adjustedLineCount > 0
                ? `Updated ${summary.adjustedLineCount} cart item(s): ${varianceText}${overrideNote ? ` (${overrideNote})` : ''}`
                : 'Reset cart instant prices to original catalog values';
            void logAudit('INSTANT_PRICE_UPDATED', auditDetails, session.username);
            notify(
              summary.adjustedLineCount > 0
                ? `Instant prices applied (${varianceText}).`
                : 'Restored original menu prices on cart.',
            );
          }}
        />
      )}

      {kdsOpen && <KitchenDisplayModal onClose={() => setKdsOpen(false)} notify={notify} />}

      {heldOpen && (
        <HeldOrdersModal
          onClose={() => setHeldOpen(false)}
          onRestore={async ({ items, charges: restored, customer: restoredCustomer, onlineOrderId, onlineOrderCloudId }) => {
            setCart(items);
            setCharges(restored);
            setCustomer(restoredCustomer ?? {});
            setLoyaltyBalance(0);
            let linkedOrder: OnlineOrder | undefined;
            if (onlineOrderId !== undefined) {
              linkedOrder = await db.onlineOrders.get(onlineOrderId);
            } else if (onlineOrderCloudId) {
              linkedOrder = await db.onlineOrders.where('cloudId').equals(onlineOrderCloudId).first();
            }
            setActiveOnlineOrder(linkedOrder ?? null);
            setHeldOpen(false);
            notify('Held order restored to cart.');
          }}
        />
      )}

      {deliveriesOpen && (
        <DeliveriesModal
          username={session.username}
          role={session.role}
          onClose={() => setDeliveriesOpen(false)}
          notify={notify}
        />
      )}

      {customersOpen && (
        <CustomersModal
          username={session.username}
          role={session.role}
          googleSync={googleContactsSync}
          notify={notify}
          onClose={() => setCustomersOpen(false)}
        />
      )}

      {inventoryOpen && (
        <InventoryModal
          initialFilter={inventoryInitialFilter}
          onClose={() => {
            setInventoryOpen(false);
            setInventoryInitialFilter('all');
          }}
          notify={notify}
        />
      )}

      {suppliersOpen && <SuppliersModal onClose={() => setSuppliersOpen(false)} notify={notify} />}

      {expensesOpen && (
        <ExpensesModal
          role={session.role}
          username={session.username}
          onClose={() => setExpensesOpen(false)}
          notify={notify}
        />
      )}

      {staffOpen && (
        <StaffModal username={session.username} onClose={() => setStaffOpen(false)} notify={notify} />
      )}

      {openingCashOpen && (
        <OpeningCashModal
          username={session.username}
          role={session.role}
          onClose={() => setOpeningCashOpen(false)}
          notify={notify}
        />
      )}

      {blindCloseOpen && (
        <BlindCashModal
          username={session.username}
          role={session.role}
          onClose={() => setBlindCloseOpen(false)}
          notify={notify}
        />
      )}

      {pinForSalesHistory && (
        <OwnerPinModal
          action="Enter the owner PIN to view Sales History and past sale totals."
          onClose={() => setPinForSalesHistory(false)}
          onAuthorized={() => {
            setPinForSalesHistory(false);
            setSalesOpen(true);
          }}
        />
      )}

      {pendingPinScreen && (
        <OwnerPinModal
          action={getPinPromptForScreen(pendingPinScreen)}
          onClose={() => setPendingPinScreen(null)}
          onAuthorized={() => {
            const target = pendingPinScreen;
            const meta = PIN_PROTECTED_SCREENS[target];
            setPendingPinScreen(null);
            void logAudit(meta.auditAction, `Unlocked ${meta.label} with Owner PIN`, session.username);
            openPinProtectedScreen(target);
          }}
        />
      )}

      {shiftSummaryOpen && (
        <ShiftSummaryModal
          username={session.username}
          role={session.role}
          onClose={() => setShiftSummaryOpen(false)}
          notify={notify}
          onClosed={() => setOpeningCashOpen(true)}
        />
      )}

      {onlineOrdersOpen && (
        <OnlineOrdersModal
          username={session.username}
          notify={notify}
          hasCartItems={cart.length > 0}
          onClose={() => setOnlineOrdersOpen(false)}
          onAccept={(items, order) => {
            setCart(items);
            setCharges(deriveOnlineOrderCharges(items, order));
            setCustomer(order.customer || {});
            setLoyaltyBalance(0);
            setActiveOnlineOrder(order);
            if (typeof window !== 'undefined' && window.innerWidth < 1024) {
              setTimeout(() => {
                document.getElementById('posCartMobileAnchor')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
              }, 120);
            }
          }}
        />
      )}

      {activityLogOpen && <ActivityLogModal onClose={() => setActivityLogOpen(false)} />}

      {printerOpen && (
        <PrinterSettingsModal
          username={session.username}
          notify={notify}
          preview={
            totals.grandTotal > 0
              ? {
                  title: `${charges.orderType.replace('_', ' ')} · ${charges.tableNumber ? `Table ${charges.tableNumber}` : 'Walk-in'}`,
                  lines: cart.map((line): [string, string] => [
                    line.weightKg
                      ? `${formatWeightShort(line.weightKg)} ${line.name} (${formatAmount(line.unitRate ?? line.price)}/kg)`
                      : `${line.qty} × ${line.name}`,
                    formatAmount(line.price * line.qty),
                  ]),
                  total: totals.grandTotal,
                  customerName: customer.name?.trim() || undefined,
                  customerPhone: customer.phone?.trim() || undefined,
                }
              : null
          }
          onClose={() => setPrinterOpen(false)}
        />
      )}

      {adminOpen && (
        <AdminSettingsModal
          username={session.username}
          notify={notify}
          onClose={() => setAdminOpen(false)}
        />
      )}

      {analyticsOpen && <SalesAnalyticsModal onClose={() => setAnalyticsOpen(false)} notify={notify} />}

      {pnlOpen && <ProfitLossModal onClose={() => setPnlOpen(false)} />}

      {salesOpen && (
        <SalesHistoryModal
          role={session.role}
          username={session.username}
          notify={notify}
          hasCartItems={cart.length > 0}
          onClose={() => setSalesOpen(false)}
          onReopen={handleReopenSale}
        />
      )}

      {activeVariantGroup && (
        <VariantPickerModal
          group={activeVariantGroup}
          cartQtyByMenuId={cartQtyByMenuId}
          hasAutoModifiers={(variant) => resolveDishModifierGroups(variant, modifierLibrary, 'pick').length > 0}
          onSelect={(variant) => {
            setPickingGroupId(null);
            pickItem(variant);
          }}
          onIncrement={(variant) => {
            const groups = resolveDishModifierGroups(variant, modifierLibrary, 'pick');
            if (groups.length > 0) setPickingGroupId(null);
            pickItem(variant);
          }}
          onDecrement={(variant) => decrementMenuItem(variant)}
          onCancel={() => setPickingGroupId(null)}
        />
      )}

      {weighing && (
        <WeightModal
          item={weighing.item}
          mode={weighing.mode}
          initialWeightKg={weighing.mode === 'edit' ? weighing.line.weightKg : undefined}
          modifierSum={weighing.mode === 'edit' ? weighing.modifierSum : 0}
          onCancel={() => setWeighing(null)}
          onConfirm={(weightKg) => {
            if (weighing.mode === 'edit') {
              const targetId = weighing.line.id;
              setCart((current) => updateCartLineWeight(current, targetId, weightKg));
              setLastAddedMenuId(weighing.item.id);
              setLastAddedLineId(targetId);
              if (addedTimerRef.current) clearTimeout(addedTimerRef.current);
              addedTimerRef.current = setTimeout(() => {
                setLastAddedMenuId(null);
                setLastAddedLineId(null);
              }, 950);
              setWeighing(null);
              notify(`Updated ${weighing.item.name} weight to ${formatWeightKg(weightKg)}.`);
              return;
            }
            const item = weighing.item;
            setWeighing(null);
            const groups = resolveDishModifierGroups(item, modifierLibrary, 'pick');
            if (groups.length > 0) {
              setModifying({ mode: 'add', item, groups, weightContext: { weightKg, unitRate: item.price } });
              return;
            }
            addCartItem(composeWeightedItem(item, weightKg));
          }}
        />
      )}

      {modifying && (
        <ModifierModal
          item={modifying.item}
          groups={modifying.groups}
          mode={modifying.mode}
          initialSelections={modifying.mode === 'edit' ? modifying.line.modifiers : undefined}
          initialNote={modifying.mode === 'edit' ? modifying.line.note : undefined}
          currentQty={modifying.mode === 'edit' ? modifying.line.qty : 1}
          weightContext={modifying.weightContext}
          notify={notify}
          onCancel={() => setModifying(null)}
          onConfirm={(cartItem, splitOne) => {
            if (modifying.mode === 'add') {
              addCartItem(cartItem);
            } else {
              setCart((current) =>
                replaceCartLineModifiers(current, modifying.line.id, cartItem, splitOne),
              );
              setLastAddedLineId(modifying.line.weightKg ? modifying.line.id : cartItem.id);
              if (addedTimerRef.current) clearTimeout(addedTimerRef.current);
              addedTimerRef.current = setTimeout(() => {
                setLastAddedLineId(null);
              }, 950);
              notify(`Updated ${cartItem.name}.`);
            }
            setModifying(null);
          }}
        />
      )}

      {invoiceShare && (
        <InvoiceShareModal
          sale={invoiceShare.sale}
          autoOpened={invoiceShare.autoOpened}
          autoShareTask={invoiceShare.autoShareTask}
          username={session.username}
          notify={notify}
          onClose={() => setInvoiceShare(null)}
        />
      )}

      {toast && (
        <div
          role="status"
          aria-live="polite"
          className={`fixed right-4 z-[100] max-w-[calc(100vw-2rem)] bg-[#000524] border border-[#5b3ee0] text-white text-sm font-medium px-4 py-3 rounded-[10px] shadow-xl ${
            cart.length > 0 ? 'bottom-20 lg:bottom-4' : 'bottom-4'
          }`}
        >
          {toast}
        </div>
      )}
    </div>
  );
}

function SyncBadge() {
  const status = useSyncExternalStore(subscribeToSync, getSyncStatus, getSyncStatus);

  if (status.state === 'off') {
    return (
      <span className="flex items-center gap-1 text-xs font-medium text-[#526066] shrink-0" title="Sign in with a cloud account to sync across devices">
        <CloudOff className="w-3.5 h-3.5 shrink-0" aria-hidden /> <span className="hidden sm:inline">Local only</span>
      </span>
    );
  }
  const error = status.state === 'error';
  const label = error
    ? status.rateLimited
      ? 'Quota paused'
      : 'Sync issue'
    : status.state === 'syncing'
      ? 'Syncing'
      : 'Synced';
  return (
    <button
      type="button"
      onClick={() => void syncNow({ mode: 'poll', manual: true })}
      title={
        error
          ? status.rateLimited
            ? `${status.error ?? 'Firestore daily free quota reached'} (Auto-resumes after daily reset)`
            : `Sync error: ${status.error}`
          : status.lastSync
            ? `Last synced ${new Date(status.lastSync).toLocaleTimeString()}`
            : 'Syncing'
      }
      className={`flex items-center gap-1.5 text-xs font-semibold px-2.5 sm:px-3 h-9 rounded-[8px] border shrink-0 transition ${
        error ? 'text-red-700 bg-red-50 border-red-300 hover:bg-red-100' : 'text-emerald-800 bg-emerald-50 border-emerald-200 hover:bg-emerald-100'
      }`}
    >
      <RefreshCw className={`w-3.5 h-3.5 shrink-0 ${status.state === 'syncing' ? 'animate-spin' : ''}`} aria-hidden />
      <span className="hidden sm:inline">{label}</span>
    </button>
  );
}

export default App;
