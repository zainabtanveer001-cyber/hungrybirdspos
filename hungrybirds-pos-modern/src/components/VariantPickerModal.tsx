import { Minus, Plus, Layers } from 'lucide-react';
import { formatAmount } from '../lib/format';
import { Modal } from './Modal';
import type { MenuItem } from '../lib/db/types';
import type { MenuVariantGroup } from '../lib/variants';

export function VariantPickerModal({
  group,
  cartQtyByMenuId,
  hasAutoModifiers,
  onSelect,
  onIncrement,
  onDecrement,
  onCancel,
}: {
  group: MenuVariantGroup;
  cartQtyByMenuId: Record<string, number>;
  hasAutoModifiers?: (item: MenuItem) => boolean;
  onSelect: (variant: MenuItem) => void;
  onIncrement: (variant: MenuItem) => void;
  onDecrement: (variant: MenuItem) => void;
  onCancel: () => void;
}) {
  return (
    <Modal
      title={group.name}
      onClose={onCancel}
      footer={
        <div className="flex justify-end">
          <button
            type="button"
            onClick={onCancel}
            className="px-4 h-10 rounded-[8px] font-medium border border-[#788991] bg-white text-[#000000] hover:bg-[#eff6ff] transition text-sm"
          >
            Close
          </button>
        </div>
      }
    >
      <div className="space-y-3">
        <div className="flex items-center gap-3 p-3 rounded-2xl bg-[#eff6ff] border border-[#e0edff]">
          {group.imageUrl ? (
            <img
              src={group.imageUrl}
              alt=""
              className="w-12 h-12 rounded-xl object-cover border border-[#e0edff] bg-white shrink-0"
            />
          ) : (
            <span className="w-12 h-12 rounded-xl bg-white border border-[#e0edff] flex items-center justify-center shrink-0">
              <Layers className="w-5 h-5 text-[#2941e0]" aria-hidden />
            </span>
          )}
          <div className="min-w-0">
            <p className="text-xs font-semibold text-[#273238]">
              {group.variants.length} options available
            </p>
            <p className="text-xs text-[#526066]">
              Tap an option to add immediately
            </p>
          </div>
        </div>

        <ul className="space-y-2">
          {group.variants.map((variant) => {
            const label = variant.variantLabel || variant.name;
            const inCart = cartQtyByMenuId[variant.id] || 0;
            const autoMods = Boolean(hasAutoModifiers?.(variant));

            return (
              <li
                key={variant.id}
                className={`flex items-center gap-2 p-2 rounded-2xl border transition-colors ${
                  inCart > 0
                    ? 'border-[#2941e0] bg-[#eff6ff]/50'
                    : 'border-[#e0edff] bg-white hover:border-[#2941e0]'
                }`}
              >
                <button
                  type="button"
                  onClick={() => onSelect(variant)}
                  className="flex-1 min-w-0 flex items-center justify-between gap-3 text-left px-2.5 py-2 rounded-xl hover:bg-[#eff6ff]/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2941e0] transition"
                >
                  <span className="min-w-0 flex items-center gap-2.5">
                    {variant.imageUrl ? (
                      <img
                        src={variant.imageUrl}
                        alt=""
                        loading="lazy"
                        className="w-10 h-10 rounded-xl object-cover border border-[#e0edff] bg-white shrink-0"
                      />
                    ) : null}
                    <span className="min-w-0 flex flex-wrap items-center gap-1.5">
                      <span className="font-sans text-sm font-semibold text-[#000000] truncate">
                        {label}
                      </span>
                      {autoMods && (
                        <span className="text-[10px] font-semibold bg-[#eff6ff] text-[#2941e0] border border-[#c5b9fa] px-2 py-0.5 rounded-[88px]">
                          Extras
                        </span>
                      )}
                    </span>
                  </span>
                  <span className="font-display text-sm font-bold text-[#2941e0] tabular-nums shrink-0">
                    {formatAmount(variant.price)}
                  </span>
                </button>

                {inCart > 0 && (
                  <div
                    role="group"
                    aria-label={`Quantity in cart for ${label}`}
                    className="flex items-center gap-1 bg-white border border-[#e0edff] rounded-[10px] p-1 shrink-0"
                  >
                    <button
                      type="button"
                      onClick={() => onDecrement(variant)}
                      aria-label={`Decrease ${label}`}
                      className="w-9 h-9 rounded-[8px] bg-red-600 hover:bg-red-700 text-white flex items-center justify-center transition-colors"
                    >
                      <Minus className="w-4 h-4" aria-hidden />
                    </button>
                    <span className="font-display font-bold text-sm text-[#000000] tabular-nums text-center min-w-6">
                      {inCart}
                    </span>
                    <button
                      type="button"
                      onClick={() => onIncrement(variant)}
                      aria-label={`Increase ${label}`}
                      className="w-9 h-9 rounded-[8px] bg-emerald-700 hover:bg-emerald-800 text-white flex items-center justify-center transition-colors"
                    >
                      <Plus className="w-4 h-4" aria-hidden />
                    </button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      </div>
    </Modal>
  );
}
