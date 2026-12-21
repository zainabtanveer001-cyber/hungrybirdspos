import { useEffect, useState } from 'react';
import { AlertTriangle, Check, Copy, Download, Image as ImageIcon, MessageCircle, RefreshCw, Share2 } from 'lucide-react';
import {
  canNativeShareFiles,
  copyInvoiceImageToClipboard,
  downloadInvoiceImage,
  renderInvoiceImage,
  shareInvoiceImage,
} from '../lib/invoiceImage';
import type { RenderedInvoiceImage } from '../lib/invoiceImage';
import { getPrinterSettings } from '../lib/printer';
import type { PrinterSettings } from '../lib/printer';
import { getSaleOrderNumber } from '../lib/orderSearch';
import { getSaleSharePhone } from '../lib/receipt';
import { logAudit } from '../lib/audit';
import { Modal } from './Modal';
import type { Sale } from '../lib/db/types';

export type AutoChatStatus = 'idle' | 'opening' | 'opened' | 'blocked';

export interface AutoInvoiceShareTask {
  phone: string;
  imagePromise: Promise<RenderedInvoiceImage>;
  copyPromise: Promise<boolean>;
  chatPromise: Promise<boolean>;
}

export interface InvoiceShareModalProps {
  sale: Sale;
  username: string;
  onClose: () => void;
  notify: (message: string) => void;
  /** True when opened automatically right after checkout for Delivery/Takeaway with phone. */
  autoOpened?: boolean;
  /** Single-run pipeline started synchronously during billing to open the customer chat without popup blocking. */
  autoShareTask?: AutoInvoiceShareTask;
  /** Optional settings override (e.g., live preview from Printer Settings). */
  settingsOverride?: PrinterSettings;
  /** Optional pre-rendered state for deterministic SSR tests. */
  initialState?: {
    loading?: boolean;
    error?: string;
    copied?: boolean;
    chatStatus?: AutoChatStatus;
    image?: RenderedInvoiceImage;
  };
  /** Preview-only mode suppresses audit logging for sample orders. */
  previewOnly?: boolean;
}

export function InvoiceShareModal({
  sale,
  username,
  onClose,
  notify,
  autoOpened = false,
  autoShareTask,
  settingsOverride,
  initialState,
  previewOnly = false,
}: InvoiceShareModalProps) {
  const [rendered, setRendered] = useState<RenderedInvoiceImage | null>(initialState?.image ?? null);
  const [loading, setLoading] = useState(initialState?.loading ?? !initialState?.image);
  const [error, setError] = useState(initialState?.error ?? '');
  const [copied, setCopied] = useState(Boolean(initialState?.copied));
  const [chatStatus, setChatStatus] = useState<AutoChatStatus>(
    initialState?.chatStatus ?? (autoShareTask ? 'opening' : 'idle'),
  );
  const [sending, setSending] = useState(false);

  const orderNo = getSaleOrderNumber(sale) || `HBR-${sale.id ?? ''}`;
  const customerName = (sale.deliveryInfo?.name || sale.customer?.name || '').trim();
  const sharePhone = rendered?.phone || autoShareTask?.phone || getSaleSharePhone(sale);
  const showMobileSheetButton = Boolean(sharePhone && rendered && canNativeShareFiles(rendered.file));

  async function buildImage(cancelledRef?: { cancelled: boolean }) {
    setLoading(true);
    setError('');
    try {
      const settings = settingsOverride ?? (await getPrinterSettings());
      const img = await renderInvoiceImage(sale, settings);
      if (cancelledRef?.cancelled) return;
      setRendered(img);
      const autoCopied = await copyInvoiceImageToClipboard(img.blob);
      if (!cancelledRef?.cancelled) {
        setCopied(autoCopied);
      }
    } catch (err) {
      if (cancelledRef?.cancelled) return;
      setError(err instanceof Error ? err.message : 'Could not generate invoice image.');
    } finally {
      if (!cancelledRef?.cancelled) setLoading(false);
    }
  }

  useEffect(() => {
    if (initialState) return;
    const ref = { cancelled: false };

    if (autoShareTask) {
      setLoading(true);
      setError('');
      setChatStatus('opening');
      void (async () => {
        try {
          const img = await autoShareTask.imagePromise;
          if (ref.cancelled) return;
          setRendered(img);
          setLoading(false);

          const preCopied = await autoShareTask.copyPromise;
          let finalCopied = preCopied;
          if (!preCopied && !ref.cancelled) {
            finalCopied = await copyInvoiceImageToClipboard(img.blob);
          }
          if (!ref.cancelled) setCopied(finalCopied);

          const opened = await autoShareTask.chatPromise;
          if (ref.cancelled) return;
          setChatStatus(opened ? 'opened' : 'blocked');
          if (opened) {
            notify(
              finalCopied
                ? `WhatsApp chat opened for +${img.phone} — press Ctrl+V & Enter to send PNG.`
                : `WhatsApp chat opened for +${img.phone} — copy or download PNG to send.`,
            );
            if (!previewOnly) {
              await logAudit(
                'RECEIPT_SHARED',
                `PNG invoice chat auto-opened for Order #${orderNo} (${finalCopied ? 'clipboard_whatsapp' : 'chat_opened'}, ${img.phone})`,
                username,
                sale.id,
              );
            }
          } else {
            notify(`Pop-up blocked — tap "Open Customer Chat (+${img.phone})" below.`);
          }
        } catch (err) {
          if (ref.cancelled) return;
          setError(err instanceof Error ? err.message : 'Could not generate invoice image.');
          setLoading(false);
          setChatStatus('blocked');
        }
      })();
      return () => {
        ref.cancelled = true;
      };
    }

    void buildImage(ref);
    return () => {
      ref.cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sale, autoShareTask]);

  async function handleCopy() {
    if (!rendered) return;
    const ok = await copyInvoiceImageToClipboard(rendered.blob);
    setCopied(ok);
    notify(ok ? 'Invoice image copied — press Ctrl+V in WhatsApp.' : 'Clipboard blocked — use Download PNG instead.');
  }

  function handleDownload() {
    if (!rendered) return;
    downloadInvoiceImage(rendered.dataUrl, rendered.filename);
    notify(`Saved ${rendered.filename}`);
  }

  async function handleSendWhatsApp(preferDirectChat: boolean) {
    if (!rendered || sending) return;
    setSending(true);
    try {
      const result = await shareInvoiceImage(sale, rendered, { preferDirectChat });
      if (result.mode === 'cancelled') return;
      if (result.mode === 'clipboard_whatsapp') {
        setCopied(true);
        if (result.phone) setChatStatus('opened');
        notify(
          result.phone
            ? `Image copied! Paste (Ctrl+V) in +${result.phone} WhatsApp chat and hit Send.`
            : 'Image copied! Paste (Ctrl+V) into your WhatsApp chat and hit Send.',
        );
      } else if (result.mode === 'download_whatsapp') {
        if (result.phone) setChatStatus('opened');
        notify(
          result.phone
            ? `PNG downloaded — attach it in +${result.phone} WhatsApp chat.`
            : 'PNG downloaded — attach it in WhatsApp.',
        );
      } else {
        notify(`Shared invoice image for Order #${orderNo}.`);
      }

      if (!previewOnly) {
        await logAudit(
          'RECEIPT_SHARED',
          `PNG invoice for Order #${orderNo} shared (${result.mode}${result.phone ? `, ${result.phone}` : ''})`,
          username,
          sale.id,
        );
      }
    } catch {
      notify('Could not open WhatsApp share. Try Copy Image or Download PNG.');
    } finally {
      setSending(false);
    }
  }

  return (
    <Modal
      title={previewOnly ? 'Invoice Image Preview' : autoOpened ? 'Send Image Invoice' : 'Share Image Invoice'}
      onClose={onClose}
      footer={
        <div className="space-y-2">
          {!previewOnly && (
            <button
              type="button"
              disabled={loading || !rendered || sending}
              onClick={() => void handleSendWhatsApp(Boolean(sharePhone))}
              className="w-full h-11 rounded-[10px] bg-emerald-700 hover:bg-emerald-800 text-white text-sm font-semibold inline-flex items-center justify-center gap-2 disabled:opacity-45 transition"
            >
              <MessageCircle className="w-4 h-4" aria-hidden />
              {sending
                ? 'Opening WhatsApp…'
                : sharePhone
                  ? `Open Customer Chat (+${sharePhone})`
                  : 'Send on WhatsApp (Image)'}
            </button>
          )}
          {!previewOnly && showMobileSheetButton && (
            <button
              type="button"
              disabled={loading || !rendered || sending}
              onClick={() => void handleSendWhatsApp(false)}
              className="w-full h-10 rounded-[8px] border border-emerald-300 bg-emerald-50 hover:bg-emerald-100 text-emerald-900 text-xs font-semibold inline-flex items-center justify-center gap-1.5 disabled:opacity-45 transition"
            >
              <Share2 className="w-3.5 h-3.5" aria-hidden />
              Attach PNG via Phone Share Sheet
            </button>
          )}
          <div className="grid grid-cols-3 gap-2">
            <button
              type="button"
              disabled={loading || !rendered}
              onClick={() => void handleCopy()}
              className="h-10 rounded-[8px] border border-[#2941e0] bg-[#eff6ff] hover:bg-[#dbeafe] text-[#2941e0] text-xs font-semibold inline-flex items-center justify-center gap-1.5 disabled:opacity-45 transition"
            >
              {copied ? <Check className="w-3.5 h-3.5" aria-hidden /> : <Copy className="w-3.5 h-3.5" aria-hidden />}
              {copied ? 'Copied' : 'Copy Image'}
            </button>
            <button
              type="button"
              disabled={loading || !rendered}
              onClick={handleDownload}
              className="h-10 rounded-[8px] border border-[#788991] bg-white hover:bg-[#eff6ff] text-[#273238] text-xs font-semibold inline-flex items-center justify-center gap-1.5 disabled:opacity-45 transition"
            >
              <Download className="w-3.5 h-3.5" aria-hidden />
              Download PNG
            </button>
            <button
              type="button"
              onClick={onClose}
              className="h-10 rounded-[8px] border border-[#788991] bg-white hover:bg-[#f1f5f9] text-[#000000] text-xs font-semibold transition"
            >
              {autoOpened ? 'Done' : 'Close'}
            </button>
          </div>
        </div>
      }
    >
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-[#f8fafd] border border-[#e0edff] px-3 py-2 text-xs">
          <div className="min-w-0">
            <p className="font-bold text-[#000524] flex items-center gap-1.5">
              <ImageIcon className="w-3.5 h-3.5 text-[#2941e0] shrink-0" aria-hidden />
              <span>Order #{orderNo}</span>
              <span className="px-1.5 py-0.5 rounded-full bg-[#eff6ff] text-[#2941e0] text-[10px] font-semibold">
                PNG Image Only
              </span>
            </p>
            <p className="text-[#526066] mt-0.5 truncate">
              {customerName ? `${customerName} · ` : ''}
              {sharePhone ? `+${sharePhone}` : 'No customer phone (choose chat in WhatsApp)'}
            </p>
          </div>
          {copied && (
            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-emerald-50 border border-emerald-200 text-emerald-800 text-[11px] font-semibold">
              <Check className="w-3 h-3" aria-hidden />
              Copied — Ctrl+V in WhatsApp
            </span>
          )}
        </div>

        {!previewOnly && chatStatus === 'opening' && sharePhone && (
          <div className="flex items-center gap-2 rounded-xl bg-[#eff6ff] border border-[#c7d9ff] px-3 py-2 text-xs text-[#1f35c4] font-medium">
            <RefreshCw className="w-3.5 h-3.5 animate-spin shrink-0" aria-hidden />
            <span>Opening WhatsApp chat for +{sharePhone}…</span>
          </div>
        )}
        {!previewOnly && chatStatus === 'opened' && sharePhone && (
          <div className="flex items-center gap-2 rounded-xl bg-emerald-50 border border-emerald-200 px-3 py-2 text-xs text-emerald-900 font-medium">
            <Check className="w-3.5 h-3.5 text-emerald-700 shrink-0" aria-hidden />
            <span>
              WhatsApp chat opened for <strong>+{sharePhone}</strong>. Paste (<strong>Ctrl+V</strong>) or attach the PNG to send.
            </span>
          </div>
        )}
        {!previewOnly && chatStatus === 'blocked' && sharePhone && (
          <div
            role="alert"
            className="flex items-center gap-2 rounded-xl bg-amber-50 border border-amber-300 px-3 py-2 text-xs text-amber-950 font-medium"
          >
            <AlertTriangle className="w-3.5 h-3.5 text-amber-700 shrink-0" aria-hidden />
            <span>
              Browser blocked the automatic tab — tap <strong>Open Customer Chat (+{sharePhone})</strong> below.
            </span>
          </div>
        )}

        {loading ? (
          <div className="py-12 flex flex-col items-center justify-center gap-2 text-xs text-[#526066]">
            <RefreshCw className="w-5 h-5 animate-spin text-[#2941e0]" aria-hidden />
            <span>Rendering invoice image…</span>
          </div>
        ) : error ? (
          <div
            role="alert"
            className="p-4 rounded-xl bg-red-50 border border-red-200 text-red-700 text-xs space-y-2 text-center"
          >
            <p className="font-semibold">{error}</p>
            <button
              type="button"
              onClick={() => void buildImage()}
              className="px-3 h-9 rounded-[8px] border border-red-300 bg-white hover:bg-red-100 text-red-800 font-semibold transition"
            >
              Retry
            </button>
          </div>
        ) : rendered ? (
          <div className="space-y-2">
            <div className="max-h-[52vh] overflow-y-auto custom-scrollbar rounded-xl border border-[#d6e4ff] bg-[#eff4ff] p-2">
              <img
                src={rendered.dataUrl}
                alt={`Invoice #${orderNo}`}
                className="w-full max-w-[420px] h-auto mx-auto rounded-lg shadow-sm"
              />
            </div>
            <p className="text-[11px] text-[#526066] text-center">
              Pure PNG invoice (no receipt text). On desktop, press <strong>Ctrl+V</strong> → <strong>Enter</strong> in the opened chat; on mobile, attach the PNG or use Share Sheet.
            </p>
          </div>
        ) : null}
      </div>
    </Modal>
  );
}
