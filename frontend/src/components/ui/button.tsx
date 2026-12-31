import * as React from "react";
import { cn } from "@/lib/utils";
import { Slot } from "radix-ui";

/** The brand's pill buttons (styles.css, .btn). `default` is the main one, in the accent: one at a
 * time in an area. `outline` is every other action, and `destructive` what can't be undone. `light`
 * and `on-band` are the same two inside the dark band. */
export type ButtonVariant =
  "default" | "outline" | "destructive" | "ghost" | "link" | "light" | "on-band";
export type ButtonSize = "default" | "sm" | "icon" | "icon-sm";

function Button({
  className,
  variant = "default",
  size = "default",
  asChild = false,
  ...props
}: React.ComponentProps<"button"> & {
  variant?: ButtonVariant;
  size?: ButtonSize;
  asChild?: boolean;
}) {
  const Comp = asChild ? Slot.Root : "button";
  return (
    <Comp
      data-slot="button"
      data-variant={variant}
      data-size={size}
      className={cn("btn", className)}
      {...props}
    />
  );
}

export { Button };
