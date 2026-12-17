import { Minus, Plus } from "lucide-react";
import { useState } from "react";

type Props = {
  id?: string;
  label: string;
  value: number | string;
  onValue: (amount: string) => void;
  disabled?: boolean;
  signed?: boolean;
  placeholder?: string;
};

// Preserve manually entered centavos and existing higher-precision rates.
// Native steppers round 0.25 down to 0.20 when the minimum is zero.
export function PhpAmountInput({
  id,
  label,
  value,
  onValue,
  disabled,
  signed,
  placeholder,
}: Props) {
  const [entry, setEntry] = useState<string>();
  const display =
    typeof value === "number"
      ? value.toFixed(6).replace(/(\.\d\d\d*?)0+$/, "$1")
      : value;
  function step(direction: number) {
    const units =
      Math.round(Number(entry ?? value) * 1_000_000) + direction * 100_000;
    if (!Number.isSafeInteger(units) || (!signed && units < 0)) return;
    const amount = (units / 1_000_000)
      .toFixed(6)
      .replace(/(\.\d\d\d*?)0+$/, "$1");
    setEntry(undefined);
    onValue(amount);
  }
  return (
    <div className="flex items-stretch overflow-hidden rounded border border-input bg-background focus-within:border-primary">
      <button
        type="button"
        className="px-2 text-primary hover:bg-primary/10 disabled:opacity-40"
        disabled={disabled || (!signed && Number(value) < 0.1)}
        aria-label={`Decrease ${label} by ₱0.10`}
        title="−₱0.10"
        onClick={() => step(-1)}
      >
        <Minus size={15} />
      </button>
      <input
        id={id}
        type="number"
        inputMode="decimal"
        step="0.10"
        className="min-w-0 flex-1 bg-transparent px-1 py-2 text-center text-sm tabular-nums outline-none [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
        disabled={disabled}
        aria-label={label}
        placeholder={placeholder}
        value={entry ?? display}
        onChange={(e) => {
          setEntry(e.target.value);
          onValue(e.target.value);
        }}
        onBlur={() => setEntry(undefined)}
        onKeyDown={(e) => {
          if (e.key === "ArrowUp" || e.key === "ArrowDown") {
            e.preventDefault();
            step(e.key === "ArrowUp" ? 1 : -1);
          }
        }}
      />
      <button
        type="button"
        className="px-2 text-primary hover:bg-primary/10 disabled:opacity-40"
        disabled={disabled}
        aria-label={`Increase ${label} by ₱0.10`}
        title="+₱0.10"
        onClick={() => step(1)}
      >
        <Plus size={15} />
      </button>
    </div>
  );
}
