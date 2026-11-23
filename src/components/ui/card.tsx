import { cn } from "@/lib/utils";

// Kept for compatibility; the interface is deliberately no longer built from boxed cards.
export const Card = ({ className, ...p }: React.HTMLAttributes<HTMLDivElement>) => <div className={cn("border-b pb-6", className)} {...p} />;
export const CardContent = ({ className, ...p }: React.HTMLAttributes<HTMLDivElement>) => <div className={cn("py-5", className)} {...p} />;
