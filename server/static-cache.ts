import type { ServeStaticOptions } from "serve-static";
import type { ServerResponse } from "http";

// Кэш статики. Файлы с хешами Vite (assets/*) кэшируются на год как immutable.
// HTML не кэшируется: новый bundle ссылается на новые хеши, поэтому старый HTML
// надо обновлять. Файлы «Обзора» (promo/*) с ?v= кэшируются на год, без ?v= —
// со сверкой. Остальное — стандартный 1y без immutable.
// Тест — tests/static-cache.test.ts.
export function staticOptions(): ServeStaticOptions<ServerResponse> {
  return {
    maxAge: "1y",
    // index:false — "/" обслуживает SSR-лендинг (server/ssr.ts), а не статичный
    // index.html (это SPA-кабинет). SPA отдаёт "*"-fallback в server/static.ts.
    index: false,
    setHeaders: (res, filePath) => {
      // Vite пишет хеши в base64url-варианте: index-Bh37p_Mr.js,
      // CompanySettings-QVmoLW9d.js, B_Y-k1I5.js. Старая регулярка
      // `\.[0-9a-f]{8,}\.(js|css)$` матчила только hex и пропускала
      // все реальные хеши Vite — assets отдавались без `immutable`,
      // браузер ревалидировал при каждом перезагрузе. Фикс: путь
      // внутри /assets/ ⇒ immutable (Vite туда складывает только
      // хешированные файлы).
      const normalized = filePath.replace(/\\/g, "/");
      if (normalized.includes("/assets/")) {
        res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
      } else if (filePath.endsWith(".html")) {
        // HTML файлы - не кэшировать
        res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");
      } else if (normalized.endsWith("/sw.js") || normalized.endsWith("/manifest.json")) {
        // Service worker и манифест — всегда сверяем с сервером, иначе
        // правка доезжала бы до установленных приложений через год.
        res.setHeader("Cache-Control", "no-cache");
      } else if (normalized.includes("/promo/")) {
        // Ролик, листовка и снимки «Обзора» пересобираются под тем же именем
        // (script/promo). Страница берёт их с ?v=хэш — такой адрес неизменен.
        // Прямую ссылку без ?v= пересылают клиентам: её браузер сверяет с
        // сервером (304, пока файл тот же), иначе год показывал бы старый файл.
        const version = new URL(res.req?.url ?? "/", "http://localhost").searchParams.get("v");
        res.setHeader("Cache-Control", version ? "public, max-age=31536000, immutable" : "public, no-cache");
      }
    },
  };
}
