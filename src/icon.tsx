const paths = {
  copy: 'M9 9h11v12H9zM15 6V3H4v12h2',
  bookmark: 'M6 21V5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v16l-6-4z',
  check: 'm4 12 5 5L20 6',
  close: 'M6 6l12 12M18 6 6 18',
  history: 'M3 11a9 9 0 1 1 2 7M3 5v6h6m3-4v5l3 2',
  refresh: 'M3 10a9 9 0 0 1 15-5l3 3m0-6v6h-6m6 6a9 9 0 0 1-15 5l-3-3m0 6v-6h6',
  new: 'M12 4v16M4 12h16',
  mark: 'M8 6l-6 6 6 6m8-12 6 6-6 6M14 3l-4 18',
};

export function Icon({ name }: { name: keyof typeof paths }) {
  return <svg viewBox="0 0 24 24" aria-hidden="true" fill="none"
    stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
    <path d={paths[name]} />
  </svg>;
}

const controls = {
  add: 'M10 5.5v9M5.5 10h9',
  slash: 'M6 5h8a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1Zm2.5 8 3-6',
  clock: 'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0ZM10 5.5V10l3.5 1.5',
  auto: 'M11 2.5 4 11h5l-.8 6.5L16 8.8h-5.7Z',
  manual: 'M10 2 17 5v4c0 4-3 7-7 9-4-2-7-5-7-9V5Z M7 10l2 2 4-4',
  autoReview: 'M9 3Q9 10 2 10 9 10 9 17 9 10 16 10 9 10 9 3ZM15 2v5m-2.5-2.5h5',
  full: 'M5 9h10a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1v-6a1 1 0 0 1 1-1ZM7 9V6a3.5 3.5 0 0 1 7 0m-4 6v2',
  ask: 'M6.8 7a3.2 3 0 1 1 4.8 2.6Q10 10.5 10 12m0 2.7v.3M18 10a8 8 0 1 1-16 0 8 8 0 1 1 16 0',
  readOnly: 'M2 10Q10-2 18 10 10 22 2 10ZM13 10a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
  plan: 'M5 3.5h10v13H5zM8 7h4m-4 3h4m-4 3h2',
  check: 'M3.5 10.5 8 15l8.5-10',
  chevron: 'm5 8 5 5 5-5',
  send: 'M10 16.5v-13m-5 5 5-5 5 5',
  stop: 'M5 5h10v10H5z',
};

export function ControlIcon({ name }: { name: keyof typeof controls }) {
  return <svg viewBox="0 0 20 20" aria-hidden="true" fill={name === 'stop' ? 'currentColor' : 'none'}
    stroke="currentColor" stroke-linecap="round" stroke-linejoin="round">
    <path d={controls[name]} />
  </svg>;
}
