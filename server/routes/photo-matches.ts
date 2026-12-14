// Пометки «фото похоже на прежнее» (server/photo-match) для тех, кто
// принимает задачи. Часть маршрутов из server/routes.ts.
import type { Express } from "express";
import { PHOTO_MATCHES_PATH, type PhotoMatchesResponse } from "@shared/photo-match";
import { storage } from "../storage";
import { accessOf } from "../access";
import { buildPhotoMatches, flaggedPhotos } from "../photo-match";
import { isMissingTable } from "../photo-match/store";
import { requireAuth } from "./common";

export function registerPhotoMatchRoutes(app: Express): void {
  /**
   * GET /api/photo-matches → { matches: PhotoMatch[] }
   * Только задачи, которые человек может принять (canReviewTask): админ —
   * все, роль «Принимает задачи» и руководитель из WeSetup — свои,
   * назначенный проверяющий — свои. Своя работа — никогда: исполнитель
   * пометку не получает. Нет таблицы — пустой список.
   */
  app.get(PHOTO_MATCHES_PATH, requireAuth, async (req, res) => {
    const empty: PhotoMatchesResponse = { matches: [] };
    try {
      const me = await storage.getUserById(req.session.userId!);
      if (!me) return res.status(401).json({ message: "Не авторизован" });
      if (me.companyId == null) return res.json(empty);
      const flagged = await flaggedPhotos(me.companyId);
      if (flagged.length === 0) return res.json(empty);
      const [access, tasks, users, company] = await Promise.all([
        accessOf(me),
        storage.getTasks(me.companyId),
        storage.getAllUsers(me.companyId),
        storage.getCompanyById(me.companyId),
      ]);
      const matches = buildPhotoMatches({ flagged, tasks, access, users, timeZone: company?.timezone });
      return res.json({ matches } satisfies PhotoMatchesResponse);
    } catch (err) {
      if (isMissingTable(err)) return res.json(empty);
      console.error("Error listing photo matches:", err);
      return res.status(500).json({ message: "Не удалось загрузить пометки фото" });
    }
  });
}
