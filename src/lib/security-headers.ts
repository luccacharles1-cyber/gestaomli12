// Cabeçalhos de segurança de todas as respostas do servidor (páginas, server functions e webhooks).
// A CSP aplicada só fecha o que não quebra nada: plugins, <base>, envio de formulário para fora e o site dentro de iframe.
// A política completa de scripts/conexões vai em Report-Only: o navegador só avisa no console o que bloquearia
// (OCR e PDF baixam arquivos de CDNs), até ser conferida no site publicado e passar a valer.

const ENFORCED = [
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

const REPORT_ONLY = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' blob: https://js.hcaptcha.com https://*.hcaptcha.com https://cdn.jsdelivr.net",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://*.hcaptcha.com",
  "font-src 'self' data: https://fonts.gstatic.com",
  "img-src 'self' data: blob: https:",
  "media-src 'self' blob: https://*.supabase.co",
  "connect-src 'self' https://*.supabase.co wss://*.supabase.co https://*.hcaptcha.com https://cdn.jsdelivr.net https://tessdata.projectnaptha.com",
  "frame-src https://*.hcaptcha.com",
  "worker-src 'self' blob:",
  ENFORCED,
].join("; ");

export function securityHeaders(https: boolean): Record<string, string> {
  return {
    ...(https ? { "Strict-Transport-Security": "max-age=31536000; includeSubDomains" } : {}),
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    "Permissions-Policy": "camera=(self), microphone=(), geolocation=(), payment=(), usb=()",
    "Content-Security-Policy": ENFORCED,
    "Content-Security-Policy-Report-Only": REPORT_ONLY,
  };
}
