import mark from "@/assets/sendcitoph-mark.png";
import { cn } from "@/lib/utils";

export const sendcitoMark = mark;

export default function Brand({ className }: { className?: string }) {
  return (
    <span className={cn("brand", className)}>
      <img src={mark} alt="" aria-hidden="true" width={32} height={32} />
      <span>Sendcito<span className="brand-ph">PH</span></span>
    </span>
  );
}
