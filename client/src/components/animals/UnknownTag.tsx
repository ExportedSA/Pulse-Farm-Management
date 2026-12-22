// A scanned tag that isn't in the register (build guide A1): offer to register it as a new animal.
// The animal list opens its Add Animal form with the tag filled in (?newTag=).
import { Link } from "wouter";
import { Button } from "@/components/ui/button";

/** A 15-digit number is an electronic (ISO 11784) tag; anything else is taken as the cow number */
export const isEidNumber = (tag: string) => /^\d{15}$/.test(tag.replace(/\s+/g, ""));

export const registerTagHref = (tag: string) => `/app/animals?newTag=${encodeURIComponent(tag.trim())}`;

export function RegisterTagLink({ tag }: { tag: string }) {
  return (
    <Button asChild size="sm" variant="outline" className="h-7">
      <Link href={registerTagHref(tag)}>Register it</Link>
    </Button>
  );
}
