import * as React from "react"
import { cva, type VariantProps } from "class-variance-authority"
import { Slot } from "radix-ui"

import { cn } from "@/lib/utils"

const buttonVariants = cva(
  "inline-flex shrink-0 items-center justify-center gap-1.5 rounded-[10px] text-[15px] lg:text-[15px] font-semibold whitespace-nowrap transition-colors outline-none focus-visible:ring-2 focus-visible:ring-[#F47B20] focus-visible:ring-offset-1 disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4 cursor-pointer",
  {
    variants: {
      variant: {
        // Routine primary action: Ink fill (#1A1A1A), cream text
        default: "bg-[#1A1A1A] text-[#FFF8F0] border border-[#1A1A1A] hover:bg-[#2E2A25]",
        // Decision button ONLY for settling a Needs-you item: Brand orange with INK text (never white)
        decision: "bg-[#F47B20] text-[#1A1A1A] border border-[#F47B20] hover:bg-[#E16B12]",
        // Danger: Outlined red border + deep red text
        destructive:
          "bg-white text-[#991B1B] border border-[#E9B4B4] hover:bg-[#FEF2F2]",
        // Secondary: White fill + warm stone border
        outline:
          "bg-white text-[#1A1A1A] border border-[#CDBFA9] hover:bg-[#FBF7F1]",
        secondary:
          "bg-[#F5EFE5] text-[#1A1A1A] border border-[#E8DECF] hover:bg-[#EDE3D3]",
        // Quiet link-button inside sections
        ghost:
          "bg-transparent text-[#1A1A1A] border border-transparent hover:bg-[#F5EFE5]",
        link: "text-[#1A1A1A] underline-offset-4 underline hover:text-black",
      },
      size: {
        default: "min-h-[44px] lg:min-h-[40px] px-4 py-2",
        xs: "min-h-[30px] gap-1 rounded-[8px] px-2.5 text-[13px]",
        sm: "min-h-[36px] gap-1.5 rounded-[9px] px-3 text-[14px]",
        lg: "min-h-[48px] rounded-[10px] px-5 text-[16px]",
        icon: "size-11 lg:size-10",
        "icon-xs": "size-7 rounded-[8px]",
        "icon-sm": "size-9 rounded-[9px]",
        "icon-lg": "size-11 rounded-[10px]",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  }
)

function Button({
  className,
  variant = "default",
  size = "default",
  asChild = false,
  ...props
}: React.ComponentProps<"button"> &
  VariantProps<typeof buttonVariants> & {
    asChild?: boolean
  }) {
  const Comp = asChild ? Slot.Root : "button"

  return (
    <Comp
      data-slot="button"
      data-variant={variant}
      data-size={size}
      className={cn(buttonVariants({ variant, size, className }))}
      {...props}
    />
  )
}

export { Button, buttonVariants }
