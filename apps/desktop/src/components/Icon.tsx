const ICONS = {
  home: '<path d="M3.5 10.7 12 3.6l8.5 7.1V20a.9.9 0 0 1-.9.9h-4.7v-6.2H9.1v6.2H4.4a.9.9 0 0 1-.9-.9z"/>',
  list: '<path d="M8 6h12M8 12h12M8 18h12"/><circle cx="4" cy="6" r="1"/><circle cx="4" cy="12" r="1"/><circle cx="4" cy="18" r="1"/>',
  box: '<path d="M3.5 7.3 12 3.2l8.5 4.1v9.4L12 20.8l-8.5-4.1z"/><path d="M3.5 7.3 12 11.4l8.5-4.1M12 11.4v9.4"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  arrowIn: '<path d="M12 5v14M6 13l6 6 6-6"/>',
  arrowOut: '<path d="M12 19V5M6 11l6-6 6 6"/>',
  search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m15.4 15.4 4.1 4.1"/>',
  refresh: '<path d="M20.5 12a8.5 8.5 0 1 1-2.6-6.1"/><path d="M20.5 4.2v5.1h-5.1"/>',
  edit: '<path d="M4 20h4.2L20 8.2 15.8 4 4 15.8z"/><path d="M13.8 6.2 17.8 10.2"/>',
  trash: '<path d="M4 7h16M9.5 7V4.2h5V7M6.4 7l1 12.3a1 1 0 0 0 1 .7h7.2a1 1 0 0 0 1-.7L17.6 7"/>',
  alert: '<path d="M12 4.2 21 19.5H3z"/><path d="M12 9.6v4.2M12 16.7v.1"/>',
  info: '<circle cx="12" cy="12" r="8.6"/><path d="M12 11v5.2M12 7.9v.1"/>',
  check: '<path d="m4.5 12.4 4.7 4.7L19.5 6.8"/>',
  doc: '<path d="M6 3.5h8l4.5 4.5v12.5H6z"/><path d="M14 3.5V8h4.5M9 12h6M9 15.6h6"/>',
  close: '<path d="M6 6l12 12M18 6 6 18"/>',
  user: '<circle cx="12" cy="8.4" r="3.8"/><path d="M4.8 20.2a7.6 7.6 0 0 1 14.4 0"/>',
  lock: '<rect x="4.5" y="10.5" width="15" height="10" rx="2"/><path d="M8 10.5V7.8a4 4 0 0 1 8 0v2.7"/>',
  wifi: '<path d="M2.8 8.8a13.5 13.5 0 0 1 18.4 0"/><path d="M6 12.2a9 9 0 0 1 12 0"/><path d="M9.2 15.6a4.5 4.5 0 0 1 5.6 0"/><path d="M12 19.2v.1"/>',
  wifiOff: '<path d="M3 3.6 21 20.4"/><path d="M2.8 8.8a13.6 13.6 0 0 1 4.1-2.5M17.1 6.3a13.6 13.6 0 0 1 4.1 2.5"/><path d="M6 12.2a9 9 0 0 1 2.7-1.7M15.3 10.5a9 9 0 0 1 2.7 1.7"/><path d="M9.2 15.6a4.5 4.5 0 0 1 5.6 0"/>',
  settings: '<circle cx="12" cy="12" r="3.1"/><path d="M19.4 13.7a7.7 7.7 0 0 0 0-3.4l2-1.4-2-3.4-2.3.9a7.8 7.8 0 0 0-2.9-1.7L13.8 2h-3.6l-.4 2.3a7.8 7.8 0 0 0-2.9 1.7l-2.3-.9-2 3.4 2 1.4a7.7 7.7 0 0 0 0 3.4l-2 1.4 2 3.4 2.3-.9a7.8 7.8 0 0 0 2.9 1.7l.4 2.3h3.6l.4-2.3a7.8 7.8 0 0 0 2.9-1.7l2.3.9 2-3.4z"/>',
  chevronDown: '<path d="m6 9.5 6 6 6-6"/>'
} as const;

export type IconName = keyof typeof ICONS;

export function Icon({ name, size = 16 }: { name: IconName; size?: number }) {
  return (
    <span className="ic" style={{ width: size, height: size }} aria-hidden="true">
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth={1.7}
        strokeLinecap="round"
        strokeLinejoin="round"
        dangerouslySetInnerHTML={{ __html: ICONS[name] }}
      />
    </span>
  );
}