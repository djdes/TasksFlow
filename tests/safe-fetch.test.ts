/**
 * Исходящие запросы по адресу клиента (server/safe-fetch.ts): имя, ведущее
 * внутрь сети, не проходит, в production — только https, перенаправления не
 * выполняются.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { lookup } = vi.hoisted(() => ({ lookup: vi.fn() }));
vi.mock("node:dns/promises", () => ({ lookup }));

import { safeFetch, safeOutboundUrl } from "../server/safe-fetch";
import { isPublicHttpsUrl } from "../server/url-allowlist";

const ORIGINAL_FETCH = globalThis.fetch;
const ENV = { ...process.env };

beforeEach(() => {
  lookup.mockReset();
  lookup.mockResolvedValue([{ address: "93.184.216.34", family: 4 }]);
  delete process.env.WESETUP_BASE_URL;
  delete process.env.LOCAL_INTEGRATIONS_ALLOWED;
});

afterEach(() => {
  globalThis.fetch = ORIGINAL_FETCH;
  process.env = { ...ENV };
});

describe("safeOutboundUrl", () => {
  it("публичный адрес проходит без изменений", async () => {
    await expect(safeOutboundUrl("https://wesetup.example.com/api/x")).resolves.toBe("https://wesetup.example.com/api/x");
  });

  it.each(["http://127.0.0.1:5000/", "https://10.0.0.5/", "https://[::1]/", "https://localhost/", "http://0x7f.1/"])(
    "внутренний адрес %s не проходит",
    async (url) => {
      await expect(safeOutboundUrl(url)).rejects.toThrow(/внутреннюю сеть/);
    },
  );

  it.each(["192.168.33.3", "169.254.169.254", "::ffff:10.0.0.1", "fd00::1"])(
    "имя, ведущее на %s, не проходит",
    async (address) => {
      lookup.mockResolvedValue([{ address, family: address.includes(":") ? 6 : 4 }]);
      await expect(safeOutboundUrl("https://evil.example.com/")).rejects.toThrow(/внутреннюю сеть/);
    },
  );

  it("в production http заменяется на https", async () => {
    process.env.NODE_ENV = "production";
    await expect(safeOutboundUrl("http://wesetup.example.com/api")).resolves.toBe("https://wesetup.example.com/api");
  });

  it("адрес из env владельца сервера — без проверки", async () => {
    process.env.WESETUP_BASE_URL = "http://10.1.1.1:3000";
    await expect(safeOutboundUrl("http://10.1.1.1:3000/api")).resolves.toBe("http://10.1.1.1:3000/api");
  });
});

describe("safeFetch", () => {
  it("перенаправление — ошибка, а не переход", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({ status: 302, type: "basic" }) as never;
    await expect(safeFetch("https://wesetup.example.com/")).rejects.toThrow(/перенаправлением/);
    expect((globalThis.fetch as any).mock.calls[0][1].redirect).toBe("manual");
  });

  it("внутренний адрес не запрашивается вовсе", async () => {
    globalThis.fetch = vi.fn() as never;
    await expect(safeFetch("https://127.0.0.1/")).rejects.toThrow();
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });
});

describe("isPublicHttpsUrl в production", () => {
  it("требует https", () => {
    process.env.NODE_ENV = "production";
    expect(isPublicHttpsUrl("http://example.com")).toBe(false);
    expect(isPublicHttpsUrl("https://example.com")).toBe(true);
  });
});
