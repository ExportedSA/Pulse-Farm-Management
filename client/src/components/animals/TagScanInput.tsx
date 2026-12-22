// Scanning a tag (build guide A1). A stick reader set up as a keyboard types the tag into the box
// that has focus and presses Enter, on any phone or computer, so a scan and a typed tag arrive the
// same way: the box hands it over and empties, ready for the next one.
import { forwardRef, useImperativeHandle, useRef, useState } from "react";
import { ScanLine } from "lucide-react";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

export interface TagScanHandle { focus: () => void }

export const TagScanInput = forwardRef<TagScanHandle, {
  onScan: (tag: string) => void;
  placeholder?: string;
  autoFocus?: boolean;
  className?: string;
  id?: string;
  "aria-label"?: string;
}>(function TagScanInput({ onScan, placeholder = "Scan or type a tag, then Enter", autoFocus, className, id, ...rest }, ref) {
  const input = useRef<HTMLInputElement>(null);
  const [value, setValue] = useState("");
  useImperativeHandle(ref, () => ({ focus: () => input.current?.focus() }));
  const take = () => {
    const tag = value.trim();
    if (!tag) return;
    onScan(tag);
    setValue("");
  };
  return (
    <div className={cn("relative", className)}>
      <ScanLine className="pointer-events-none absolute left-2 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
      <Input
        ref={input} id={id} value={value} autoFocus={autoFocus} placeholder={placeholder}
        aria-label={rest["aria-label"] ?? "Scan or type a tag"}
        autoComplete="off" autoCorrect="off" autoCapitalize="characters" spellCheck={false} inputMode="text"
        className="pl-8 font-mono"
        onChange={e => setValue(e.target.value)}
        onKeyDown={e => {
          // Readers end a scan with Enter (some with Tab)
          if (e.key === "Enter" || (e.key === "Tab" && value.trim())) { e.preventDefault(); take(); }
        }}
      />
    </div>
  );
});
