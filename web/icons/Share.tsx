import { IconBase, type IconProps } from './IconBase';

export const Share = ({ className, size = 19, strokeWidth = 1.75 }: IconProps) => (
  <IconBase size={size} strokeWidth={strokeWidth} className={className}>
    <path d="M12 3v12" />
    <path d="m17 8-5-5-5 5" />
    <path d="M2 12v8a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-8" />
  </IconBase>
);
