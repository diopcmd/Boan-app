export default function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  return res.status(410).json({
    error: 'Les jetons Google ne sont plus distribués au navigateur. Utilisez /api/sheets.',
  });
}