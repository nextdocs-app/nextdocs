import type { IconProps } from './IconBase';

/**
 * Sidebar collapse control, matched to Notion's sidebarLeft mark: a filled
 * outline panel with a narrow left rail and no chevron.
 */
export const CloseSidebar = ({
  className,
  size = 20,
  ...rest
}: Omit<IconProps, 'size' | 'strokeWidth'> & { size?: number }) => (
  <svg
    xmlns="http://www.w3.org/2000/svg"
    width={size}
    height={size}
    viewBox="0 0 20 20"
    fill="currentColor"
    className={className}
    {...rest}
  >
    <path d="M16.25 3.625c1.174 0 2.125.951 2.125 2.125v8.5a2.125 2.125 0 0 1-2.125 2.125H3.75a2.125 2.125 0 0 1-2.125-2.125v-8.5c0-1.174.951-2.125 2.125-2.125zm-12.5 1.25a.875.875 0 0 0-.875.875v8.5c0 .483.392.875.875.875h2.7V4.875zm3.8 10.25h8.7a.875.875 0 0 0 .875-.875v-8.5a.875.875 0 0 0-.875-.875h-8.7z" />
  </svg>
);
