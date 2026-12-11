const bytes = new TextEncoder();
const keys = /(?:password|passwd|secret|credential|api.?key|authorization|cookie|raw.?env|environment|access.?token|refresh.?token|private.?key|session.?token|^token$|^env$|^auth$)/i;
const secrets = [
  /-----BEGIN [^-\r\n]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-\r\n]*PRIVATE KEY-----|$)/gi,
  /\b(?:sk-(?:proj-|svcacct-)?|gh[pousr]_|github_pat_|xox[baprs]-|AKIA)[A-Za-z0-9_-]{12,}\b/g,
  /\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{5,}/gi,
  /\bhttps?:\/\/[^\s/@:]+(?::[^\s/@]+)?@[^\s<>"']+/gi,
  /\bx-api-key\s*:\s*[^\r\n]+/gi,
  /\b(?:password|passwd|secret|api[_-]?key|access[_-]?token|authorization|cookie)\s*[:=]\s*["']?[^\s,"';]+/gi,
  /https?:\/\/[^\s<>"']+(?:\?|%3f)[^\s<>"']*/gi,
  /\b[A-Za-z0-9+/=_-]{44,}\b/g,
  /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g,
];
const environmentDump = /(?:^|\n)\s*(?:PATH|HOME|USERPROFILE|DATABASE_URL|OPENAI_API_KEY|AWS_SECRET_ACCESS_KEY|GITHUB_TOKEN)\s*=/m;

export const utf8Size = value => bytes.encode(value).byteLength;
export function redactText(value) {
  if (environmentDump.test(value)) return '[environment redacted]';
  return secrets.reduce((text, pattern) => text.replace(pattern, '[redacted]'), value);
}
export function redactPayload(value, depth = 0, stripKeys = true) {
  if (depth > 14) throw new Error('Payload exceeds depth');
  if (typeof value === 'string') return redactText(value);
  if (value === null || ['boolean', 'number'].includes(typeof value)) return value;
  if (Array.isArray(value)) {
    if (value.length > 250) throw new Error('Payload has too many entries');
    return value.map(item => redactPayload(item, depth + 1, stripKeys));
  }
  if (!value || ![null, Object.prototype].includes(Object.getPrototypeOf(value))) throw new Error('Expected JSON data');
  return Object.fromEntries(Object.entries(value).filter(([key]) => !stripKeys || (!keys.test(key) && redactText(key) === key))
    .map(([key, item]) => [key, redactPayload(item, depth + 1, stripKeys)]));
}

export async function digest(value) {
  const hash = await crypto.subtle.digest('SHA-256', bytes.encode(JSON.stringify(value)));
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
}

export function isApprovedImage(image, sources) {
  return image && image.approved === true && sources.some(ref => ref.id === image.ref && ref.type.startsWith('visual')) &&
    typeof image.dataUrl === 'string' && image.dataUrl.length <= 700000 &&
    /^data:image\/(?:png|jpeg|webp);base64,[\w+\/]+={0,2}$/.test(image.dataUrl);
}
