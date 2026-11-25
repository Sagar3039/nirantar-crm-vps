import { forwardRef, useId } from "react";
import { cn } from "@/lib/utils";
import { MAX_NAME_LENGTH } from "@/lib/customFieldNames";

/**
 * The required name of a custom field, custom value or folder, with its error (a duplicate, a missing name) under it.
 * The ref is the input: focus it when a save is refused.
 */
const UniqueNameField = forwardRef(function UniqueNameField({ label, value, onChange, error = "", placeholder, autoFocus = false }, ref) {
  const id = useId();
  return (
    <div>
      <label htmlFor={id} className="text-xs font-semibold mb-1 block text-ink">{label} <span className="text-red-500">*</span></label>
      <input
        ref={ref}
        id={id}
        placeholder={placeholder}
        value={value}
        onChange={e => onChange(e.target.value)}
        maxLength={MAX_NAME_LENGTH}
        autoFocus={autoFocus}
        autoComplete="off"
        required
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-error` : undefined}
        className={cn(
          "w-full border rounded-lg px-3 py-2 text-sm outline-none focus-visible:ring-1",
          error ? "border-red-500 focus-visible:ring-red-500" : "border-input focus-visible:ring-primary"
        )}
      />
      {error && <p id={`${id}-error`} role="alert" className="mt-1 text-xs text-red-400">{error}</p>}
    </div>
  );
});

export default UniqueNameField;
