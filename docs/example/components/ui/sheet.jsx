import * as SheetPrimitive from '@radix-ui/react-dialog';

export const Sheet = SheetPrimitive.Root;
export const SheetTrigger = SheetPrimitive.Trigger;

export function SheetContent({ children, side, ...props }) {
  return (
    <SheetPrimitive.Portal>
      <SheetPrimitive.Overlay />
      <SheetPrimitive.Content data-side={side} {...props}>
        {children}
        <SheetPrimitive.Close>Close</SheetPrimitive.Close>
      </SheetPrimitive.Content>
    </SheetPrimitive.Portal>
  );
}

export function SheetFooter(props) {
  return <div {...props} />;
}
