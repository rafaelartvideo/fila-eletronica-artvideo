/** Endereço individual da senha. O QR Code do comprovante e o link do WhatsApp usam SEMPRE esta função. */
export function trackingUrl(token: string) {
  return `${window.location.origin}/acompanhar/${token}`;
}
