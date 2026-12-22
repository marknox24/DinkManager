import { useState } from 'react';
import { getEventMediaUrl, getEventThumbUrl } from '../../data/eventsApi';

// A poster shown small (cards, gallery): loads the small copy, and the full
// poster if there's no small copy yet (posters saved before small copies
// existed). Keyed by path, so a new poster starts on its small copy again.
export default function CoverThumb({ path, ...imgProps }) {
  return <ThumbImg key={path} path={path} {...imgProps} />;
}

function ThumbImg({ path, alt = '', ...imgProps }) {
  const [full, setFull] = useState(false);
  return (
    <img
      loading="lazy"
      decoding="async"
      {...imgProps}
      alt={alt}
      src={full ? getEventMediaUrl(path) : getEventThumbUrl(path)}
      onError={() => setFull(true)}
    />
  );
}
