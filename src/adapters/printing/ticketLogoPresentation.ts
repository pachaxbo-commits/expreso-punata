// Presentation shared by the thermal ticket renderers. The original color
// logo remains available for the application and office documents.
export const THERMAL_TICKET_LOGO = '/brand/expreso-punata-logo-thermal.png'

export function ticketLogoUrl(url: string | undefined, thermal: boolean): string | undefined {
  if (!thermal || !url) return url
  const official = [
    '/brand/expreso-punata-logo.webp',
    '/brand/expreso-punata-logo.jpg',
    THERMAL_TICKET_LOGO,
  ]
  return official.includes(url) ? THERMAL_TICKET_LOGO : url
}

export function ticketLogoCss(paper: '58mm' | '80mm' | 'office'): string {
  const width = paper === '58mm' ? 46 : paper === '80mm' ? 64 : 48
  const height = paper === '58mm' ? 26 : paper === '80mm' ? 36 : 25
  return `.logo{display:block;width:${width}mm;max-width:100%;height:auto;max-height:${height}mm;object-fit:contain;margin:0 auto 1.5mm;${paper === 'office' ? '' : 'filter:grayscale(1) contrast(200%);'}}`
}
