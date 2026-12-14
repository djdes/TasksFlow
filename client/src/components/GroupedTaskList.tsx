import { forwardRef, useMemo, useState } from "react";
import { AnimatePresence, motion, useIsPresent, type HTMLMotionProps, type Variants } from "framer-motion";
import {
  BellRing,
  BookOpen,
  Calendar,
  CalendarDays,
  Camera,
  Check,
  ChevronDown,
  ChevronRight,
  Clock,
  Coins,
  Copy,
  Edit2,
  Images,
  ListChecks,
  Lock,
  MessageCircleQuestion,
  Sparkles,
  Tag,
  Trash2,
} from "lucide-react";
import type { Task } from "@shared/schema";
import {
  activeTaskDate,
  groupTasksByDate,
  type DayGroup,
  type YearGroup,
} from "@/lib/group-tasks";
import { getJournalBonus } from "@/lib/journal-bonus";
import { parseJournalLinkUI } from "@/lib/journal-link-parse";
import { HighlightedText } from "@/components/HighlightedText";
import { DueBadge } from "@/components/DueBadge";
import { useMotionPreference } from "@/contexts/MotionContext";
import { usePendingTaskCompletions } from "@/hooks/use-tasks";
import { avatarTone } from "@/lib/shift-summary";
import { isQuestionItem } from "@shared/checklist";
import { sortByUrgency } from "@/lib/task-suggestions";
import { getDueStatus } from "@shared/task-visibility";
import type { PhotoMatch } from "@shared/photo-match";
import { photoMatchHint } from "@/components/PhotoMatchNote";

const EASE_OUT_QUINT = [0.23, 1, 0.32, 1] as const;
// Кривые stageshow (motion.css: --ease-arrive, --ease-app): появление —
// быстрый старт и мягкое торможение; раскрытие — как в приложении.
const EASE_ARRIVE = [0.25, 0.8, 0.25, 1] as const;
const EASE_APP = [0.3, 0.75, 0.1, 1] as const;

/**
 * Staggered-вход для карточек внутри одного дня. Лёгкая каскадная
 * анимация делает первый paint ощутимо «премиальнее», но мы не
 * перебиваем тяжёлым motion-обёрткам поведение задачи (клики
 * остаются мгновенными — анимирована только маунт-фаза).
 */
const dayContainer: Variants = {
  hidden: {},
  visible: {
    transition: { staggerChildren: 0 },
  },
};

const cardVariants: Variants = {
  hidden: { opacity: 0, y: 10 },
  visible: (index = 0) => ({
    opacity: 1,
    y: 0,
    // Каскад в порядке чтения, 45 мс между карточками (stageshow: 40–80 мс).
    transition: { duration: 0.32, delay: Math.min(index, 5) * .045, ease: EASE_ARRIVE as unknown as number[] },
  }),
};

/** Плавный коллапс секций (Выполненные / Сделано другими). Край не режет
 *  текст: при раскрытии содержимое проявляется, пока высота доезжает, при
 *  сворачивании сначала гаснет, потом уходит высота (stageshow, Collapse). */
const collapseVariants: Variants = {
  hidden: {
    opacity: 0,
    height: 0,
    transition: {
      opacity: { duration: 0.12 },
      height: { duration: 0.26, delay: 0.06, ease: EASE_APP as unknown as number[] },
    },
  },
  visible: {
    opacity: 1,
    height: "auto",
    transition: {
      height: { duration: 0.36, ease: EASE_APP as unknown as number[] },
      opacity: { duration: 0.24, delay: 0.1 },
    },
  },
};

import { formatWeekDaysShort } from "@/lib/week-days";

/**
 * Карточка внутри AnimatePresence. Уходящая карточка ещё 200 мс видна
 * поверх поднимающейся соседки — клики по ней отключены, иначе второй
 * тап по только что закрытой задаче вернул бы её в работу.
 */
const PresenceCard = forwardRef<HTMLDivElement, HTMLMotionProps<"div">>(function PresenceCard(props, ref) {
  const isPresent = useIsPresent();
  return <motion.div ref={ref} {...props} style={isPresent ? props.style : { ...props.style, pointerEvents: "none" }} aria-hidden={isPresent ? undefined : true} />;
});

// Layout-анимация пересчитывает геометрию каждой карточки на каждом
// рендере. На длинных днях отказываемся от неё ради отклика поиска.
const LAYOUT_CARD_LIMIT = 30;

type Props = {
  activeTasks: Task[];
  completedTasks: Task[];
  /** Задачи, выполненные другим сотрудником в рамках race-for-bonus
   *  (claimedByWorkerId !== null). Текущему пользователю эти задачи
   *  выполнить уже нельзя — показываем как «архив», без действий. */
  claimedByOthersTasks?: Task[];
  isAdmin: boolean;
  /** Простой вид сотрудника: один плоский список строками во всю ширину —
   *  без заголовков, разбивки по датам и «На проверке» (отправленные —
   *  в конце, с пометкой на карточке), ниже — свёрнутое «Сделано». */
  simple?: boolean;
  /** Группировка верхнего уровня по сотруднику (вместо по дате).
   *  Полезно админу/руководителю чтобы сразу видеть кто что не сделал.
   *  Воркеру никогда не показываем этот режим. */
  groupByWorker?: boolean;
  /** Люди, которых показать в группировке по сотруднику даже без активных
   *  задач (новый сотрудник, всё сделал). Не передан — только люди с задачами. */
  allWorkerIds?: number[];
  onToggleGroupByWorker?: () => void;
  getUserInitials: (workerId: number | null) => string;
  getUserName: (workerId: number | null) => string;
  /** Короткая форма имени для admin-карточек (фамилия). Если не
   *  передана, фоллбек на getUserName. */
  getUserShortName?: (workerId: number | null) => string;
  /** Должность сотрудника для отображения «ФИО · Должность» в
   *  group-by-worker секциях и сортировки.  Если не передана —
   *  должность не показывается, сортировка только по имени. */
  getUserPosition?: (workerId: number | null) => string | null;
  onTaskClick: (task: Task) => void;
  onToggleComplete: (taskId: number, e?: React.MouseEvent) => void;
  onEdit: (taskId: number) => void;
  onDuplicate: (task: Task) => void;
  onDelete: (taskId: number) => void;
  /** Поисковый запрос для подсветки совпадений в task.title.
   *  Пустой/undefined — без подсветки. */
  searchQuery?: string;
  /** Если передан — внутри активной секции рендерится два под-блока:
   *  «Что сделать» (filler-задачи где isVerify(t) === false) и
   *  «На проверке» (где isVerify(t) === true). Пустой sub-блок не
   *  показывается. Удобно когда у пользователя смешаны personal-задачи
   *  и verifier-summary задачи (как у заведующей с журналами WeSetup) —
   *  без сплита всё в одной куче.
   *
   *  Работает в обоих режимах: по дате (groupByWorker=false) и
   *  внутри каждой worker-секции (groupByWorker=true). */
  isVerifyTask?: (task: Task) => boolean;
  /** Задачи, появившиеся с прошлого захода сотрудника, — значок «Новая». */
  newIds?: ReadonlySet<number>;
  /** Пометки «фото похоже на прежнее» (только у того, кто принимает задачи) —
   *  маленький значок на карточке. */
  photoMatches?: ReadonlyMap<number, readonly PhotoMatch[]>;
};

/**
 * Two-section, year → month → day accordion of tasks. Defaults keep the
 * current day expanded everywhere and collapse everything older, so the
 * first paint is always «Сегодня» ready and older work is one tap away.
 *
 * Completed section starts collapsed as a whole — workers care about
 * what's still open; managers can tap to open the archive.
 */
export function GroupedTaskList(props: Props) {
  const { reduced } = useMotionPreference();
  const sectionVariants = reduced ? {
    hidden: { opacity: 1, height: 0, transition: { duration: 0 } },
    visible: { opacity: 1, height: "auto", transition: { duration: 0 } },
  } : collapseVariants;
  const {
    activeTasks,
    completedTasks,
    claimedByOthersTasks = [],
    isAdmin,
    simple = false,
    groupByWorker = false,
    allWorkerIds,
    onToggleGroupByWorker,
    getUserInitials,
    getUserName,
    getUserShortName,
    getUserPosition,
    onTaskClick,
    onToggleComplete,
    onEdit,
    onDuplicate,
    onDelete,
    searchQuery,
    isVerifyTask,
    newIds,
    photoMatches,
  } = props;
  const shortName = getUserShortName ?? getUserName;

  const activeGroups = useMemo(
    () => groupTasksByDate(activeTasks, "createdAt", undefined, activeTaskDate()),
    [activeTasks]
  );
  const completedGroups = useMemo(
    () => groupTasksByDate(completedTasks, "completedAt"),
    [completedTasks]
  );
  // Phase F: для каждого documentId считаем сколько siblings уже
  // выполнено. Показываем рядом с активной задачей если у неё в
  // journalLink стоит siblingVisibility=true (per-org per-journal
  // флаг от WeSetup).
  const siblingsByDoc = useMemo(() => {
    const map = new Map<
      string,
      Array<{ rowKey: string; label: string; doneByName: string | null }>
    >();
    for (const task of completedTasks) {
      const link = parseJournalLinkUI(
        (task as { journalLink?: string | null }).journalLink ?? null,
      );
      if (!link?.siblingVisibility) continue;
      const arr = map.get(link.documentId) ?? [];
      arr.push({
        rowKey: link.rowKey,
        label: link.label ?? task.title,
        doneByName:
          (task as { workerId?: number | null }).workerId != null
            ? getUserName((task as { workerId: number }).workerId)
            : null,
      });
      map.set(link.documentId, arr);
    }
    return map;
  }, [completedTasks, getUserName]);
  const claimedGroups = useMemo(
    () => groupTasksByDate(claimedByOthersTasks, "completedAt"),
    [claimedByOthersTasks]
  );

  const [completedOpen, setCompletedOpen] = useState(false);
  const [claimedOpen, setClaimedOpen] = useState(false);

  // Мгновенная галочка: пока запрос «выполнено» идёт, кружок уже отмечен
  // (прорисовка + короткий пульс). Источник — реальные pending-мутации,
  // поэтому при ошибке отметка снимается вместе с концом запроса.
  const pendingCompletions = usePendingTaskCompletions();

  // Сделано по сотруднику — для мини-прогресса в шапке его секции.
  const doneByWorker = useMemo(() => {
    const map = new Map<number, number>();
    // Закрытые коллегами тоже «сделано» — как в общей сводке смены.
    for (const t of [...completedTasks, ...claimedByOthersTasks]) {
      if (t.workerId == null) continue;
      map.set(t.workerId, (map.get(t.workerId) ?? 0) + 1);
    }
    return map;
  }, [completedTasks, claimedByOthersTasks]);

  /**
   * showAssignee: в секциях «по сотруднику» имя уже стоит в заголовке
   * секции, поэтому на карточке его нет. «Выполненные» группируются по
   * дате — там исполнителя видно только на самой карточке.
   */
  function renderTaskCard(task: Task, showAssignee = !groupByWorker) {
    const isCompleted = Boolean(task.isCompleted);
    const hasPrice = (task as unknown as { price?: number }).price
      ? ((task as unknown as { price?: number }).price ?? 0) > 0
      : false;
    const priceValue = (task as unknown as { price?: number }).price ?? 0;
    const categoryValue = (task as unknown as { category?: string })
      .category;
    const requiresPhoto = task.requiresPhoto && !task.photoUrl;
    const allItems =
      (task as unknown as { checklist?: { done: boolean; options?: string[] | null }[] }).checklist || [];
    // Свои вопросы — отдельным значком, счётчик «2/5» — только у пунктов.
    const checklistItems = allItems.filter((i) => !isQuestionItem(i));
    const openQuestion = allItems.some((i) => isQuestionItem(i) && !i.done);
    const checklistTotal = checklistItems.length;
    const checklistDone = checklistItems.filter((i) => i.done).length;
    const weekDays = (task as unknown as { weekDays?: number[] | null })
      .weekDays;
    // Phase E.UI: если задача была отклонена verifier'ом —
    // показываем баннер с причиной над содержимым карточки.
    // Поля приходят из shared/schema.ts (verification_status,
    // reject_reason). На legacy-задачах (verification_status=null)
    // ничего не показываем.
    const verificationStatus = (
      task as unknown as { verificationStatus?: string | null }
    ).verificationStatus;
    const rejectReason = (
      task as unknown as { rejectReason?: string | null }
    ).rejectReason;
    const isReturned = verificationStatus === "rejected" && !!rejectReason;
    // Сотрудник уже нажал «Готово», задача ждёт решения проверяющего.
    // Видно на самой карточке: часики вместо пустого кружка и пометка.
    const isSubmitted = !isCompleted && verificationStatus === "submitted";
    const remindAt = (task as { remindAt?: string | null }).remindAt ?? null;
    // Цвет срочности у сотрудника: просрочено — красная полоска, сегодня — янтарная.
    const dueKind = !isCompleted && !isSubmitted ? getDueStatus((task as { dueDate?: number | null }).dueDate ?? null).kind : "none";
    const isNew = simple && !isCompleted && Boolean(newIds?.has(task.id));
    // Только у того, кто принимает задачу: своих работ сервер не помечает.
    const sameShots = photoMatches?.get(task.id);
    // Фото-пример миниатюрой справа: задачу узнают без чтения.
    const examplePhoto = simple && !isCompleted
      ? ((task as { examplePhotoUrls?: string[] | null }).examplePhotoUrls?.[0] ?? (task as { examplePhotoUrl?: string | null }).examplePhotoUrl ?? null)
      : null;
    // Сотрудник сам отправил — «У руководителя»; руководителю — «Ждёт проверки».
    const submittedLabel = simple ? "У руководителя" : "Ждёт проверки";
    const isPendingCheck = !isCompleted && pendingCompletions.has(task.id);
    const isChecked = isCompleted || isPendingCheck;
    const monthDay = (task as unknown as { monthDay?: number | null })
      .monthDay;
    // Для журнальных «единичных» задач (single-fillMode) — отдельный
    // бонусный бейдж, чтобы выделялся среди обычного price-зелёного.
    // Не показываем уже-выполненным карточкам: бонус начисляется при
    // выполнении, и держать яркий бейдж после завершения визуально
    // неаккуратно.
    const journalBonus = !isCompleted
      ? getJournalBonus(task as unknown as { journalLink?: string | null })
      : null;
    // Журнальная задача (привязана к WeSetup-документу) — даёт
    // воркеру понять «клик откроет журнальную форму», а не диалог.
    // Раньше клик по карточке всегда открывал TaskViewDialog, что
    // путало: кружок вёл в журнал, блок — в «другую форму».
    const isJournal = Boolean(
      (task as { journalLink?: string | null }).journalLink ||
        (categoryValue ?? "").startsWith("WeSetup · ")
    );
    // Phase F: «соседи закрыли». Берём журнальные siblings (не свою
    // задачу) и фильтруем по siblingVisibility=true в JournalLink.
    const taskLink = parseJournalLinkUI(
      (task as { journalLink?: string | null }).journalLink ?? null,
    );
    const visibleSiblings =
      taskLink && taskLink.siblingVisibility && !isCompleted
        ? (siblingsByDoc.get(taskLink.documentId) ?? []).filter(
            (s) => s.rowKey !== taskLink.rowKey,
          )
        : [];

    return (
      <div
        key={task.id}
        className={`task-card ${isCompleted ? "completed" : ""} ${isReturned ? "task-card--returned" : ""} ${isSubmitted ? "task-card--submitted" : ""} ${dueKind === "overdue" ? "task-card--overdue" : dueKind === "today" ? "task-card--due-today" : ""}`}
        onClick={() => onTaskClick(task)}
      >
        {isReturned && (
          <div className="task-returned-banner">
            <span className="task-returned-label">↩ Возвращено</span>
            <span className="task-returned-reason">{rejectReason}</span>
          </div>
        )}
        <div className="task-main flex items-start gap-3">
          <button
            onClick={(e) => {
              // Отметка уже ушла на сервер — повторный тап не шлёт дубль.
              if (isPendingCheck) { e.stopPropagation(); return; }
              onToggleComplete(task.id, e);
            }}
            className={`task-checkbox ${isChecked ? "checked" : ""} ${isPendingCheck ? "task-checkbox--fresh" : ""} ${isSubmitted && !isChecked ? "task-checkbox--submitted" : ""}`}
            aria-label={`${isPendingCheck ? "Отмечаем выполнение" : isCompleted ? "Вернуть в работу" : isSubmitted ? `${submittedLabel}, открыть` : isJournal ? "Открыть журнал" : "Выполнить задачу"}: ${task.title}`}
            aria-busy={isPendingCheck || undefined}
          >
            {isChecked ? <Check className="w-4 h-4 text-white" strokeWidth={3} /> : isSubmitted ? <Clock className="w-4 h-4" strokeWidth={2.5} aria-hidden /> : null}
          </button>

          <div className="task-content">
            <h3 className="task-title">
              <button type="button" className="task-title-button" onClick={(e) => { e.stopPropagation(); onTaskClick(task); }}>
                <HighlightedText text={task.title} query={searchQuery} />
              </button>
            </h3>

            <div className="task-meta">
              {isNew && (
                <div className="task-badge new">
                  <Sparkles className="w-3.5 h-3.5" />
                  <span>Новая</span>
                </div>
              )}
              {isSubmitted && (
                <div className="task-badge review">
                  <Clock className="w-3.5 h-3.5" />
                  <span>{submittedLabel}</span>
                </div>
              )}
              {sameShots && sameShots.length > 0 && (
                <div className="task-badge photo-match" title={photoMatchHint(sameShots)} data-testid="task-photo-match">
                  <Images className="w-3.5 h-3.5" aria-hidden />
                  <span>Похожее фото</span>
                </div>
              )}
              {isAdmin && showAssignee && task.workerId && (
                <div className="worker-info" title={getUserName(task.workerId)}>
                  <div className="worker-avatar" data-tone={avatarTone(task.workerId) ?? undefined}>
                    {getUserInitials(task.workerId)}
                  </div>
                  {/* Полное ФИО + должность для admin/manager:
                      «Иванов Сергей · Повар». Без должности руководителю
                      сложно сходу понять, кому в ряду из 30 сотрудников
                      что выдано — задача «Бракераж» у Иванова означает
                      одно если он шеф-повар и совсем другое если он
                      посудомойщик. */}
                  <span>
                    {getUserName(task.workerId)}
                    {getUserPosition?.(task.workerId) ? (
                      <span className="worker-info-position">
                        {" · "}
                        {getUserPosition(task.workerId)}
                      </span>
                    ) : null}
                  </span>
                </div>
              )}
              {isJournal && !isCompleted && (
                <div
                  className="task-badge journal"
                  title="Журнальная форма WeSetup"
                >
                  <BookOpen className="w-3.5 h-3.5" />
                  <span>Журнал</span>
                </div>
              )}
              {requiresPhoto && !isCompleted && (
                <div className="task-badge photo">
                  <Camera className="w-3.5 h-3.5" />
                  <span>Фото</span>
                </div>
              )}
              {openQuestion && !isCompleted && !isSubmitted && (
                <div className="task-badge question" title="Нужно выбрать ответ">
                  <MessageCircleQuestion className="w-3.5 h-3.5" />
                  <span>Вопрос</span>
                </div>
              )}
              {checklistTotal > 0 && !isCompleted && (
                <div className="task-badge checklist">
                  <ListChecks className="w-3.5 h-3.5" />
                  <span>{checklistDone}/{checklistTotal}</span>
                </div>
              )}
              {journalBonus !== null && !hasPrice && (
                <div className="task-badge bonus" title="Премия за журнал">
                  <Sparkles className="w-3.5 h-3.5" />
                  <span>+{journalBonus} ₽</span>
                </div>
              )}
              {categoryValue && !simple && (
                <div className="task-badge category">
                  <Tag className="w-3.5 h-3.5" />
                  <span>{categoryValue}</span>
                </div>
              )}
              {/* Срок видят все: это информация для исполнителя, а не
                  админская настройка расписания. */}
              {!isCompleted && <DueBadge dueDate={(task as any).dueDate} />}
              {/* Своё время задачи — колокольчик и «09:30», без слов. */}
              {!isCompleted && !isSubmitted && remindAt && (
                <div className="task-badge remind" title={`Напомнит в ${remindAt}`}>
                  <BellRing className="w-3.5 h-3.5" />
                  <span>{remindAt}</span>
                </div>
              )}
              {isAdmin && weekDays && weekDays.length > 0 && (
                <div className="task-badge schedule">
                  <Calendar className="w-3.5 h-3.5" />
                  <span>{formatWeekDaysShort(weekDays)}</span>
                </div>
              )}
              {isAdmin && monthDay && (
                <div className="task-badge schedule">
                  <CalendarDays className="w-3.5 h-3.5" />
                  <span>{monthDay} число</span>
                </div>
              )}
            </div>

            {/* Phase F: подсветка «уже сделанных» соседей по журналу.
                Видим только когда WeSetup пометил siblingVisibility=true
                для этого журнала (per-org настройка). */}
            {visibleSiblings.length > 0 && (
              <div className="task-siblings">
                <span className="task-siblings-label">Уже закрыто:</span>
                <span className="task-siblings-list">
                  {visibleSiblings
                    .slice(0, 5)
                    .map((s) =>
                      s.doneByName ? `${s.label} · ${s.doneByName}` : s.label,
                    )
                    .join(" · ")}
                  {visibleSiblings.length > 5
                    ? ` и ещё ${visibleSiblings.length - 5}`
                    : ""}
                </span>
              </div>
            )}
          </div>

          {/* Премия — справа, крупно: видно, сколько принесёт задача. Выполнена —
              «получено», на проверке — придёт после «Принять». */}
          {hasPrice && (
            <span
              className={`task-reward${isCompleted ? " task-reward--earned" : isSubmitted ? " task-reward--wait" : ""}`}
              title={isCompleted ? `Премия ${priceValue} ₽ начислена` : isSubmitted ? `Премия ${priceValue} ₽ — после проверки` : `Премия за выполнение: ${priceValue} ₽`}
              aria-label={isCompleted ? `Премия ${priceValue} рублей начислена` : `Премия ${priceValue} рублей`}
              data-testid="task-reward"
            >
              {isCompleted ? <Check className="task-reward-icon" strokeWidth={3} aria-hidden /> : <Coins className="task-reward-icon" aria-hidden />}
              <span className="task-reward-sum">+{priceValue}</span>
              <span className="task-reward-cur">₽</span>
            </span>
          )}

          {examplePhoto && <img className="task-thumb" src={examplePhoto} alt="" loading="lazy" decoding="async" />}

          <div className="task-trailing flex items-center">
            {isAdmin ? (
              <div className="task-actions">
                <button
                  className="task-action-btn"
                  aria-label={`Редактировать: ${task.title}`}
                  title="Редактировать"
                  onClick={(e) => {
                    e.stopPropagation();
                    onEdit(task.id);
                  }}
                >
                  <Edit2 className="w-4 h-4" />
                </button>
                <button
                  className="task-action-btn"
                  aria-label={`Дублировать: ${task.title}`}
                  title="Дублировать"
                  onClick={(e) => {
                    e.stopPropagation();
                    onDuplicate(task);
                  }}
                >
                  <Copy className="w-4 h-4" />
                </button>
                <button
                  className="task-action-btn delete"
                  aria-label={`Удалить: ${task.title}`}
                  title="Удалить"
                  onClick={(e) => {
                    e.stopPropagation();
                    onDelete(task.id);
                  }}
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            ) : (
              <div
                className={`task-arrow ${
                  isJournal && !isCompleted ? "task-arrow--journal" : ""
                }`}
                aria-hidden="true"
              >
                {isJournal && !isCompleted ? (
                  <BookOpen className="w-5 h-5" />
                ) : (
                  <ChevronRight className="w-5 h-5" />
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    );
  }

  function renderClaimedCard(task: Task) {
    const claimedByWorkerId =
      (task as { claimedByWorkerId?: number | null }).claimedByWorkerId ?? null;
    const claimerName = getUserName(claimedByWorkerId);
    const claimerInitials = getUserInitials(claimedByWorkerId);
    const journalBonus = getJournalBonus(task as { journalLink?: string | null });

    return (
      <div key={task.id} className="task-card task-card--claimed">
        <div className="flex items-start gap-3">
          <div className="task-checkbox task-checkbox--claimed">
            <Lock className="w-4 h-4" />
          </div>
          <div className="task-content">
            <h3 className="task-title">
              <HighlightedText text={task.title} query={searchQuery} />
            </h3>
            <div className="task-meta">
              <div className="task-badge claimed">
                <Sparkles className="w-3.5 h-3.5" />
                <span>Сделал {claimerName}</span>
              </div>
              {journalBonus !== null && (
                <div className="task-badge claimed-bonus">
                  <Coins className="w-3.5 h-3.5" />
                  <span>−{journalBonus} ₽</span>
                </div>
              )}
            </div>
          </div>
          <div className="flex items-center">
            <div className="worker-avatar worker-avatar--sm" title={claimerName}>
              {claimerInitials}
            </div>
          </div>
        </div>
      </div>
    );
  }

  function renderDay(
    day: DayGroup,
    cardRenderer: (task: Task) => JSX.Element = renderTaskCard,
    withHeader = true
  ) {
    return (
      <div key={day.dayKey} className="group-day">
        {withHeader ? (
          <div
            className={`group-day-header ${
              day.isToday ? "group-day-header--today" : ""
            }`}
          >
            <span className="group-day-label">{day.dayLabel}</span>
            <span className="group-day-count">{day.tasks.length}</span>
          </div>
        ) : null}
        <motion.div
          className="task-list"
          variants={reduced ? undefined : dayContainer}
          initial={reduced ? false : "hidden"}
          animate="visible"
        >
          <AnimatePresence initial={false} mode="popLayout">
            {day.tasks.map((task, index) => (
              <PresenceCard
                key={task.id}
                custom={index}
                layout={reduced || day.tasks.length > LAYOUT_CARD_LIMIT ? false : "position"}
                variants={reduced ? undefined : cardVariants}
                exit={reduced ? undefined : { opacity: 0, scale: 0.97, transition: { duration: 0.2, ease: EASE_OUT_QUINT as unknown as number[] } }}
              >
                {cardRenderer(task)}
              </PresenceCard>
            ))}
          </AnimatePresence>
        </motion.div>
      </div>
    );
  }

  /** Простой вид: те же карточки и анимации, но без шапок дней. */
  function renderFlat(
    list: Task[],
    cardRenderer: (task: Task) => JSX.Element = renderTaskCard
  ) {
    return renderDay({ dayKey: "flat", dayLabel: "", isToday: true, tasks: list } as DayGroup, cardRenderer, false);
  }

  /**
   * Decide initial open-state per group:
   *   - Year: expanded if it's the current calendar year.
   *   - Month: expanded if it's the current month of the current year.
   *   - Day: always visible inside an expanded month (no day-level
   *     collapse — UX-wise «Сегодня / Вчера / 19 апреля» as pills works
   *     better than three-level accordions). Counts still show.
   *
   * Forced-open state is controlled via <details> `open` attribute. To
   * keep the tree uncontrolled (native browser state), we use defaultOpen
   * via `open` only on initial render.
   */
  function renderYearGroup(
    year: YearGroup,
    cardRenderer: (task: Task) => JSX.Element = renderTaskCard
  ) {
    // The current shift needs day labels; archive accordions only help when
    // there are other months to navigate.
    if (year.isCurrentYear && year.months.length === 1 && year.months[0].isCurrentMonthOfCurrentYear) {
      return <div key={year.yearKey} className="group-current">{year.months[0].days.map(day => renderDay(day, cardRenderer))}</div>;
    }
    return (
      <details
        key={year.yearKey}
        open={year.isCurrentYear}
        className="group-year"
      >
        <summary className="group-year-header">
          <ChevronDown className="group-chevron w-4 h-4" />
          <span className="group-year-label">{year.yearLabel}</span>
          <span className="group-year-count">{year.totalTasks}</span>
        </summary>
        <div className="group-year-body">
          {year.months.map((month) => (
            <details
              key={month.monthKey}
              open={month.isCurrentMonthOfCurrentYear || year.months.length === 1}
              className="group-month"
            >
              <summary className="group-month-header">
                <ChevronDown className="group-chevron w-4 h-4" />
                <span className="group-month-label">{month.monthLabel}</span>
                <span className="group-month-count">{month.totalTasks}</span>
              </summary>
              <div className="group-month-body">
                {month.days.map((day) => renderDay(day, cardRenderer))}
              </div>
            </details>
          ))}
        </div>
      </details>
    );
  }

  const showActiveEmpty = activeGroups.length === 0;
  const showCompletedEmpty = completedGroups.length === 0;
  const hasClaimed = claimedByOthersTasks.length > 0;
  const showClaimedEmpty = claimedGroups.length === 0;

  /**
   * Группировка активных задач по сотруднику — для админа/руководителя.
   * Каждый раздел — один воркер с подсчётом «осталось N» в шапке.
   * Внутри сохраняем разрезание по дням (как в обычном режиме), но
   * только для подмножества данного воркера. Это то самое «вижу что
   * у Иванова 3, у Петрова 5» из ТЗ.
   *
   * Сотрудники без задач показываются, если передан allWorkerIds (без
   * фильтров): руководитель видит всю команду, а не только занятых.
   * Несortированные (workerId=null)
   * собраны в отдельный «Без исполнителя» — туда видны задачи, у которых
   * админ ещё не назначил воркера (типичный кейс при создании новой).
   */
  const activeWorkerSections = useMemo(() => {
    if (!groupByWorker) return [];
    const byWorker = new Map<number | "unassigned", Task[]>();
    for (const t of activeTasks) {
      const key = t.workerId ?? ("unassigned" as const);
      const list = byWorker.get(key) ?? [];
      list.push(t);
      byWorker.set(key, list);
    }
    for (const id of allWorkerIds ?? []) {
      if (!byWorker.has(id)) byWorker.set(id, []);
    }
    const sections = Array.from(byWorker.entries()).map(([key, list]) => ({
      key: String(key),
      workerId: key === "unassigned" ? null : (key as number),
      tasks: list,
      groups: groupTasksByDate(list, "createdAt", undefined, activeTaskDate()),
    }));
    sections.sort((a, b) => {
      // unassigned всегда сверху — это «надо назначить»
      if (a.workerId === null) return -1;
      if (b.workerId === null) return 1;
      // Если есть getUserPosition — сортируем по должности (alphabetical),
      // потом по имени. Это даёт наглядную группировку по ролям:
      // сначала Администратор смены, потом Бариста, потом Бармен и т.д.
      // (раньше сортировка была «больше задач — выше», но при 50
      // сотрудниках нулевые задачи мешались среди ненулевых).
      if (getUserPosition) {
        const pa = (getUserPosition(a.workerId) ?? "—").toLowerCase();
        const pb = (getUserPosition(b.workerId) ?? "—").toLowerCase();
        const cmp = pa.localeCompare(pb, "ru");
        if (cmp !== 0) return cmp;
      } else {
        // Старое поведение для tenant'ов без position-данных:
        // больше задач — выше.
        if (b.tasks.length !== a.tasks.length)
          return b.tasks.length - a.tasks.length;
      }
      return getUserName(a.workerId).localeCompare(
        getUserName(b.workerId),
        "ru"
      );
    });
    return sections;
  }, [activeTasks, groupByWorker, allWorkerIds, getUserName, getUserPosition]);

  /**
   * Рендерит набор активных задач с опциональным split на два sub-блока
   * «Что сделать» / «На проверке». Если isVerifyTask не передан (или
   * после применения сплита остался один тип) — рендерим обычный
   * year-group accordion как раньше.
   */
  function renderActiveTasks(tasksSubset: Task[]) {
    if (tasksSubset.length === 0) return null;
    // Сотруднику — один список без подзаголовков: «На проверке» тоже его
    // задачи (просьба владельца 06.11.2026). Сверху срочное: просрочено,
    // срок сегодня, потом по времени напоминания; отправленные — в конце.
    if (simple) {
      return renderFlat(sortByUrgency(tasksSubset as (Task & { dueDate?: number | null; remindAt?: string | null })[]));
    }
    if (!isVerifyTask) {
      const groups = groupTasksByDate(tasksSubset, "createdAt", undefined, activeTaskDate());
      return <>{groups.map((g) => renderYearGroup(g))}</>;
    }
    const todoTasks = tasksSubset.filter((t) => !isVerifyTask(t));
    const verifyTasks = tasksSubset.filter((t) => isVerifyTask(t));
    // Если в подмножестве только один тип — split не нужен.
    if (todoTasks.length === 0 || verifyTasks.length === 0) {
      const groups = groupTasksByDate(tasksSubset, "createdAt", undefined, activeTaskDate());
      return <>{groups.map((g) => renderYearGroup(g))}</>;
    }
    const todoGroups = groupTasksByDate(todoTasks, "createdAt", undefined, activeTaskDate());
    const verifyGroups = groupTasksByDate(verifyTasks, "createdAt", undefined, activeTaskDate());
    return (
      <div className="space-y-4">
        <div>
          <div className="active-split-header">
            <span className="active-split-label">Что сделать</span>
            <span className="active-split-count">{todoTasks.length}</span>
          </div>
          {todoGroups.map((g) => renderYearGroup(g))}
        </div>
        <div>
          <div className="active-split-header active-split-header--verify">
            <span className="active-split-label">На проверке</span>
            <span className="active-split-count active-split-count--verify">
              {verifyTasks.length}
            </span>
          </div>
          {verifyGroups.map((g) => renderYearGroup(g))}
        </div>
      </div>
    );
  }

  function renderActiveByWorker() {
    if (activeWorkerSections.length === 0) {
      return (
        <div className="grouped-empty">
          Все задачи на сегодня закрыты — респект!
        </div>
      );
    }
    return (
      <div className="space-y-2">
        {activeWorkerSections.map((section) => {
          const isUnassigned = section.workerId === null;
          const fullName = isUnassigned
            ? "Без исполнителя"
            : getUserName(section.workerId);
          const initials = isUnassigned
            ? "?"
            : getUserInitials(section.workerId);
          const position = isUnassigned
            ? null
            : getUserPosition?.(section.workerId) ?? null;
          const done = isUnassigned ? 0 : doneByWorker.get(section.workerId as number) ?? 0;
          const total = done + section.tasks.length;
          return (
            // Default-collapsed: при много-сотрудниковой бригаде
            // развёрнутые секции занимают экраны, до нужного
            // приходится долго листать. Теперь руководитель сам
            // открывает того, кого хочет проверить. Исключение —
            // «Без исполнителя» оставляем default-open, чтобы не
            // упустить незаназначенные задачи.
            <details
              key={section.key}
              open={isUnassigned}
              className="worker-section"
            >
              <summary className="worker-section-header">
                <ChevronDown className="group-chevron w-4 h-4" />
                <div
                  className={`worker-avatar ${
                    isUnassigned ? "worker-avatar--unassigned" : ""
                  }`}
                  data-tone={avatarTone(section.workerId) ?? undefined}
                  aria-hidden="true"
                >
                  {initials}
                </div>
                <span className="worker-section-name">
                  {fullName}
                  {position ? (
                    <span className="worker-section-position">
                      {" · "}
                      {position}
                    </span>
                  ) : null}
                </span>
                {!isUnassigned && total > 0 ? (
                  <span className="worker-progress" title={`Сделано ${done} из ${total}`}>
                    <span className="worker-progress-track" aria-hidden="true">
                      <span style={{ transform: `scaleX(${total > 0 ? done / total : 0})` }} />
                    </span>
                    <span className="worker-progress-text">{done}/{total}</span>
                  </span>
                ) : null}
                {section.tasks.length > 0 ? (
                  <span className="worker-section-count">
                    {section.tasks.length}
                  </span>
                ) : null}
              </summary>
              <div className="worker-section-body">
                {section.tasks.length === 0 ? (
                  <p className="worker-section-empty">
                    {done > 0 ? "Всё на сегодня сделано." : "Задач на сегодня нет."}
                  </p>
                ) : null}
                {/* Внутри worker-секции тоже применяем split «Что
                    сделать / На проверке» — admin'у надо видеть кто
                    что делает И кто что должен проверить. */}
                {renderActiveTasks(section.tasks)}
              </div>
            </details>
          );
        })}
      </div>
    );
  }

  return (
    <div className={`grouped-task-list ${simple ? "grouped-task-list--simple" : ""}`}>
      <section className="grouped-section" aria-label={simple ? "Задачи" : undefined}>
        {/* Сотруднику заголовок «Сделать» не нужен: список и так — его задачи. */}
        {!simple && (
        <div className="grouped-section-header grouped-section-header--toolbar">
          <h2 className="grouped-section-title">Активные</h2>
          <span className="grouped-section-count">
            {activeTasks.length}
          </span>
          {isAdmin && onToggleGroupByWorker ? (
            <button
              type="button"
              onClick={onToggleGroupByWorker}
              className="group-mode-toggle"
              title={
                groupByWorker
                  ? "Сейчас группировка по сотруднику — переключить на дату"
                  : "Сейчас по дате — переключить на группировку по сотруднику"
              }
            >
              {groupByWorker ? "По сотруднику" : "По дате"}
            </button>
          ) : null}
        </div>
        )}
        {showActiveEmpty && !groupByWorker ? (
          // Сотруднику пустоту объясняет баннер «Молодец!» над списком.
          simple ? null : (
          <div className="grouped-empty">
            Все задачи на сегодня закрыты — респект!
          </div>
          )
        ) : groupByWorker ? (
          renderActiveByWorker()
        ) : (
          renderActiveTasks(activeTasks)
        )}
      </section>

      <section className="grouped-section grouped-section--completed">
        <button
          type="button"
          onClick={() => setCompletedOpen((v) => !v)}
          className="grouped-section-header grouped-section-header--clickable"
        >
          <ChevronDown
            className={`group-chevron w-4 h-4 ${
              completedOpen ? "" : "group-chevron--collapsed"
            }`}
          />
          <h2 className="grouped-section-title">{simple ? "Сделано" : "Выполненные"}</h2>
          <span className="grouped-section-count">
            {completedTasks.length}
          </span>
        </button>
        <AnimatePresence initial={false}>
          {completedOpen ? (
            <motion.div
              key="completed-body"
              variants={sectionVariants}
              initial="hidden"
              animate="visible"
              exit="hidden"
              style={{ overflow: "hidden" }}
            >
              {showCompletedEmpty ? (
                <div className="grouped-empty">
                  Выполненных пока нет — будут появляться здесь по дням.
                </div>
              ) : simple ? (
                renderFlat(completedTasks)
              ) : (
                completedGroups.map((g) => renderYearGroup(g, (task) => renderTaskCard(task, true)))
              )}
            </motion.div>
          ) : null}
        </AnimatePresence>
      </section>

      {hasClaimed && (
        <section className="grouped-section grouped-section--claimed">
          <button
            type="button"
            onClick={() => setClaimedOpen((v) => !v)}
            className="grouped-section-header grouped-section-header--clickable"
          >
            <ChevronDown
              className={`group-chevron w-4 h-4 ${
                claimedOpen ? "" : "group-chevron--collapsed"
              }`}
            />
            <Lock className="w-4 h-4 grouped-section-icon" />
            <h2 className="grouped-section-title">Сделано другими</h2>
            <span className="grouped-section-count">
              {claimedByOthersTasks.length}
            </span>
          </button>
          <AnimatePresence initial={false}>
            {claimedOpen ? (
              <motion.div
                key="claimed-body"
                variants={sectionVariants}
                initial="hidden"
                animate="visible"
                exit="hidden"
                style={{ overflow: "hidden" }}
              >
                {showClaimedEmpty ? (
                  <div className="grouped-empty">
                    Тут появятся задачи, которые забрал другой сотрудник
                    раньше тебя — премию получает первый.
                  </div>
                ) : simple ? (
                  renderFlat(claimedByOthersTasks, renderClaimedCard)
                ) : (
                  claimedGroups.map((g) => renderYearGroup(g, renderClaimedCard))
                )}
              </motion.div>
            ) : null}
          </AnimatePresence>
        </section>
      )}
    </div>
  );
}
