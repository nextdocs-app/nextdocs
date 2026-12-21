import { IconBase, type IconProps } from './IconBase';

type MoreHorizontalProps = IconProps & {
  /** Spread the dots to span 20 of the 24 units, matching the full-width
   *  toolbar glyphs; the default keeps the tighter inline rhythm. */
  wide?: boolean;
};

export const MoreHorizontal = ({
  className,
  size = 17,
  strokeWidth = 1.75,
  wide = false,
  ...rest
}: MoreHorizontalProps) => (
  <IconBase size={size} strokeWidth={strokeWidth} className={className} {...rest}>
    <circle cx={wide ? 3.7 : 6} cy="12" r="1.7" fill="currentColor" stroke="none" />
    <circle cx="12" cy="12" r="1.7" fill="currentColor" stroke="none" />
    <circle cx={wide ? 20.3 : 18} cy="12" r="1.7" fill="currentColor" stroke="none" />
  </IconBase>
);
