import type { InputHTMLAttributes } from 'react';
import { Eye, EyeOff } from 'lucide-react';

export interface PasswordInputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'type'> {
  visible: boolean;
  onToggleVisible: () => void;
}

/** Password input with an accessible inline eye toggle button. */
export function PasswordInput({
  id,
  visible,
  onToggleVisible,
  className,
  ...inputProps
}: PasswordInputProps) {
  return (
    <div className="relative">
      <input
        {...inputProps}
        id={id}
        type={visible ? 'text' : 'password'}
        className={`${className ?? ''} pr-11 password-input-no-native-reveal`.trim()}
      />
      <button
        type="button"
        onClick={onToggleVisible}
        aria-label={visible ? 'Hide password' : 'Show password'}
        aria-pressed={visible}
        aria-controls={id}
        title={visible ? 'Hide password' : 'Show password'}
        className="absolute right-1 top-1/2 -translate-y-1/2 inline-flex items-center justify-center w-9 h-9 rounded-[8px] text-[#526066] hover:text-[#000000] hover:bg-[#eff6ff] transition-colors"
      >
        {visible ? (
          <EyeOff className="w-4 h-4" aria-hidden="true" />
        ) : (
          <Eye className="w-4 h-4" aria-hidden="true" />
        )}
      </button>
    </div>
  );
}
