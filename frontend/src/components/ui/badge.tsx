import * as React from "react";
import { cn } from "@/lib/utils";

/** The brand's small state pill (styles.css, .status-*), or its black capitals with `badge`. */
function Badge({ className, ...props }: React.ComponentProps<"span">) {
  return (
    <span
      data-slot="badge"
      className={cn(
        "inline-flex w-fit shrink-0 items-center justify-center whitespace-nowrap",
        className,
      )}
      {...props}
    />
  );
}

export { Badge };
