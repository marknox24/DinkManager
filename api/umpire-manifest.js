// Web app manifest for an umpire's phone link. Added to the Home Screen
// (needed for notifications on iPhone), the app must open the umpire's own
// /u/<token> page, not the organizer dashboard the main manifest points at.
const TOKEN = /^[0-9a-f]{32,64}$/;

export default function handler(req, res) {
  const token = String(req.query.t || '');
  if (!TOKEN.test(token)) {
    res.status(400).json({ error: 'bad link' });
    return;
  }
  res.setHeader('Content-Type', 'application/manifest+json');
  res.setHeader('Cache-Control', 'public, max-age=3600');
  res.status(200).send(
    JSON.stringify({
      name: 'DinkManager Umpire',
      short_name: 'Umpire',
      description: 'Score the matches the organizer sends you.',
      id: `/u/${token}`,
      start_url: `/u/${token}`,
      scope: '/',
      display: 'standalone',
      orientation: 'any',
      background_color: '#0b1120',
      theme_color: '#0b1120',
      icons: [
        { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
        { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' },
      ],
    })
  );
}
