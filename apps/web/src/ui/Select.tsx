import { Check, ChevronDown } from 'lucide-react';
import { Select as RadixSelect } from 'radix-ui';
import { inputClass } from './controls';

interface SelectProps {
  /** Names the control for assistive tech (there is no visible label). */
  label: string;
  value: string;
  options: readonly string[];
  onChange: (value: string) => void;
  placeholder?: string;
  disabled?: boolean;
}

/** A choice from a list, in the app's own look: the native `<select>` opens the operating system's menu instead. */
export function Select({ label, value, options, onChange, placeholder, disabled }: SelectProps) {
  return (
    <RadixSelect.Root value={value || undefined} onValueChange={onChange} disabled={disabled}>
      <RadixSelect.Trigger
        aria-label={label}
        className={`${inputClass} flex h-8 items-center justify-between gap-2 text-left data-placeholder:text-faint`}
      >
        <span className="min-w-0 flex-1 truncate">
          <RadixSelect.Value placeholder={placeholder} />
        </span>
        <RadixSelect.Icon className="text-muted">
          <ChevronDown size={14} />
        </RadixSelect.Icon>
      </RadixSelect.Trigger>
      <RadixSelect.Portal>
        <RadixSelect.Content
          position="popper"
          sideOffset={6}
          collisionPadding={12}
          aria-label={label}
          className="sk-pop sk-menu sk-elev-2 relative z-[60] max-h-72 w-(--radix-select-trigger-width) min-w-40 overflow-hidden rounded-[12px] p-1 outline-none"
          style={{ transformOrigin: 'var(--radix-select-content-transform-origin)' }}
        >
          <RadixSelect.Viewport>
            {options.map((option) => (
              <RadixSelect.Item
                key={option}
                value={option}
                className="relative flex min-h-8 shrink-0 pointer-coarse:min-h-10 cursor-default select-none items-center gap-2 rounded-[8px] px-2 py-1 text-body text-ink outline-none transition-colors duration-(--sk-motion-fast) data-disabled:opacity-40"
              >
                {/* A long name (a branch) wraps inside its own row. */}
                <span className="min-w-0 flex-1 break-all"><RadixSelect.ItemText>{option}</RadixSelect.ItemText></span>
                <RadixSelect.ItemIndicator className="ml-auto flex shrink-0 text-accent">
                  <Check size={14} />
                </RadixSelect.ItemIndicator>
              </RadixSelect.Item>
            ))}
          </RadixSelect.Viewport>
        </RadixSelect.Content>
      </RadixSelect.Portal>
    </RadixSelect.Root>
  );
}
