import "dotenv/config";
import { db } from "../server/db";
import { sql } from "drizzle-orm";

/**
 * photo_fingerprints — перцептивные отпечатки фото-результатов и
 * фото-примеров: защита от повторных снимков (server/photo-match).
 *
 * Только CREATE TABLE IF NOT EXISTS, существующие таблицы не трогает;
 * повторный запуск ничего не меняет. Без таблицы фото принимаются как
 * раньше, просто без пометок.
 *
 * Индексы: (company_id, created_at) — сравнение нового фото с фото компании
 * за 90 дней и ночная чистка старых; (task_id) — пометки задач и чистка при
 * удалении задачи или фото.
 */
async function main() {
  await db.execute(sql.raw(`
    CREATE TABLE IF NOT EXISTS photo_fingerprints (
      id INT AUTO_INCREMENT PRIMARY KEY,
      company_id INT NOT NULL,
      task_id INT NOT NULL,
      item_id VARCHAR(64) NULL,
      user_id INT NULL,
      photo_url VARCHAR(500) NOT NULL,
      kind VARCHAR(16) NOT NULL,
      hash VARCHAR(64) NOT NULL,
      created_at INT NOT NULL DEFAULT 0,
      match_kind VARCHAR(16) NULL,
      match_task_id INT NULL,
      match_user_id INT NULL,
      match_photo_url VARCHAR(500) NULL,
      match_created_at INT NULL,
      match_distance INT NULL,
      KEY idx_photo_fp_company_created (company_id, created_at),
      KEY idx_photo_fp_task (task_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `));
  console.log("[migrate] photo_fingerprints ready");
  process.exit(0);
}

main().catch((err) => {
  console.error("[migrate] photo_fingerprints failed:", err);
  process.exit(1);
});
