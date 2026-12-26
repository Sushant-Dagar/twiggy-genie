import { useEffect, useState } from 'react';

const query = '(prefers-color-scheme: dark)';

/** Follows the system light or dark setting, for components that take colours as props. */
export function useDark() {
  const [dark, setDark] = useState(() => matchMedia(query).matches);
  useEffect(() => {
    const media = matchMedia(query);
    const change = () => setDark(media.matches);
    media.addEventListener('change', change);
    return () => media.removeEventListener('change', change);
  }, []);
  return dark;
}
