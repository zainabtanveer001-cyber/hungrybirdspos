import { Search, X } from 'lucide-react';

export interface MenuSearchBarProps {
  value: string;
  onChange: (next: string) => void;
}

function selectAllInputText(el: HTMLInputElement | null | undefined) {
  if (!el || !el.value) return;
  el.select();
  try {
    el.setSelectionRange?.(0, el.value.length);
  } catch {
    /* ignore selection-range errors on unsupported input mocks */
  }
}

/** Enlarged POS menu search box that selects all existing query text when clicked or focused. */
export function MenuSearchBar({ value, onChange }: MenuSearchBarProps) {
  return (
    <div className="bg-white p-4 rounded-2xl border border-[#e0edff]">
      <div className="relative">
        <Search
          className="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-[#526066]"
          aria-hidden
        />
        <input
          id="posMenuSearchInput"
          type="text"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onFocus={(e) => selectAllInputText(e.currentTarget)}
          onClick={(e) => selectAllInputText(e.currentTarget)}
          placeholder="Search menu items... (Press / to focus)"
          aria-label="Search menu items"
          className="w-full pl-12 pr-12 h-12 text-base text-[#000000] placeholder:text-[#616f75] border border-[#788991] rounded-xl bg-white focus:outline-none focus:ring-2 focus:ring-[#2941e0] focus:border-[#2941e0] transition-all"
        />
        {value && (
          <button
            type="button"
            onClick={() => onChange('')}
            aria-label="Clear menu search"
            className="absolute right-2 top-1/2 -translate-y-1/2 w-9 h-9 rounded-[8px] flex items-center justify-center text-[#526066] hover:bg-[#eff6ff] hover:text-[#2941e0] transition-colors"
          >
            <X className="w-5 h-5" aria-hidden />
          </button>
        )}
      </div>
    </div>
  );
}
