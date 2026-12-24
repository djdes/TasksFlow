/** «a***@domain.ru»: первая буква и домен — понятно своему, бесполезно чужому. */
export function maskEmail(email: string): string {
  const at = email.lastIndexOf("@");
  if (at < 1) return "***";
  return `${email[0]}***${email.slice(at)}`;
}
