import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";

// A status is a colored dot and a word, not a filled pill: lighter on the page, and the eye finds the exceptions.
const tagVariants = cva("tag", {
  variants: {
    variant: { success: "tag-success", warning: "tag-warning", danger: "tag-danger", solidDanger: "tag-solid", neutral: "tag-neutral" },
  },
  defaultVariants: { variant: "neutral" },
});
export const Badge = ({ className, variant, ...p }: React.HTMLAttributes<HTMLSpanElement> & VariantProps<typeof tagVariants>) =>
  <span className={cn(tagVariants({ variant }), className)} {...p} />;
