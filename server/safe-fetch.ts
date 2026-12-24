/**
 * Исходящие запросы по адресу, который ввёл клиент (WeSetup).
 *
 * Адрес проверяется в момент запроса, а не только при сохранении: имя может
 * вести внутрь сети сервера. В production — только https (проверка
 * сертификата не даёт подменить DNS между проверкой и соединением), а
 * перенаправления не выполняются: они обошли бы проверку.
 */
import { lookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";
import { isPrivateHostname } from "./url-allowlist";

const internal = new BlockList();
for (const [net, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
] as const) {
  internal.addSubnet(net, prefix, "ipv4");
}
// IPv4-mapped (::ffff:10.0.0.1) BlockList проверяет по правилам IPv4 сам.
internal.addAddress("::", "ipv6");
internal.addAddress("::1", "ipv6");
internal.addSubnet("fc00::", 7, "ipv6");
internal.addSubnet("fe80::", 10, "ipv6");
internal.addSubnet("ff00::", 8, "ipv6");

/** Наш собственный WeSetup: его имя может вести внутрь своей же сети. */
const OPERATOR_HOSTS = new Set(["wesetup.ru"]);

export class OutboundUrlError extends Error {}

const BLOCKED = "Адрес WeSetup ведёт во внутреннюю сеть — укажите публичный адрес";

function operatorOrigin(): string | null {
  try {
    return process.env.WESETUP_BASE_URL ? new URL(process.env.WESETUP_BASE_URL).origin : null;
  } catch {
    return null;
  }
}

/** Проверенный адрес для запроса (в production — всегда https). */
export async function safeOutboundUrl(raw: string): Promise<string> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new OutboundUrlError("Неверный адрес WeSetup");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new OutboundUrlError("Адрес WeSetup — только http(s)");
  // Разработка и адрес, заданный самим владельцем сервера, — без проверки.
  if (process.env.LOCAL_INTEGRATIONS_ALLOWED === "1" || url.origin === operatorOrigin()) return raw;
  if (process.env.NODE_ENV === "production" && url.protocol === "http:") url.protocol = "https:";

  if (isPrivateHostname(url.hostname)) throw new OutboundUrlError(BLOCKED);
  const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (!OPERATOR_HOSTS.has(host)) {
    let addresses: { address: string; family: number }[];
    if (isIP(host)) {
      addresses = [{ address: host, family: isIP(host) }];
    } else {
      // Не разрешается — запрос и так не пройдёт.
      addresses = await lookup(host, { all: true }).catch(() => []);
    }
    if (addresses.some((a) => internal.check(a.address, a.family === 6 ? "ipv6" : "ipv4"))) {
      throw new OutboundUrlError(BLOCKED);
    }
  }
  return url.toString();
}

/** fetch по клиентскому адресу: с проверкой и без перенаправлений. */
export async function safeFetch(raw: string, init: RequestInit = {}): Promise<Response> {
  const url = await safeOutboundUrl(raw);
  const response = await fetch(url, { ...init, redirect: "manual" });
  if ((response.status >= 300 && response.status < 400) || response.type === "opaqueredirect") {
    throw new OutboundUrlError("WeSetup отвечает перенаправлением — укажите в настройках конечный адрес");
  }
  return response;
}
