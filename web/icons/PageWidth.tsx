import { IconBase, type IconProps } from './IconBase';

export const PageWidth = ({ className, size = 17, strokeWidth = 1.75 }: IconProps) => (
  <IconBase size={size} strokeWidth={strokeWidth} className={className}>
    <rect x="3" y="3" width="18" height="18" rx="2" />
    <path d="M17 16V8" />
    <path d="M7 16V8" />
  </IconBase>
);
