import { PageSkeleton } from "@/components/PageSkeleton";
import { useLocations } from "@/hooks/use-locations";
import { useState, useEffect, useMemo, useRef, lazy, Suspense } from "react";
import { useLocation } from "wouter";
import { useQueryClient } from "@tanstack/react-query";
import { motion } from "framer-motion";
import { useUsers } from "@/hooks/use-users";
import { useTasks, useDeleteTask, useCompleteTask, useUncompleteTask } from "@/hooks/use-tasks";
import { useBonusGain } from "@/hooks/use-bonus-gain";
import { showsBonus } from "@shared/task-bonus";
import { useStreak } from "@/hooks/use-streak";
import { useKeyboardShortcuts } from "@/hooks/use-keyboard-shortcuts";
import { useToast } from "@/hooks/use-toast";
import { ToastAction } from "@/components/ui/toast";
import { SpeakButton, VoiceInputButton } from "@/components/VoiceButtons";
import { listSpeechText, newTaskIds, nextTaskAfter } from "@/lib/task-smart";
import { sortByUrgency } from "@/lib/task-suggestions";
import { matchTaskBySearch } from "@/lib/task-search";
import { signedOutPath, useAppBadge } from "@/lib/pwa";
import { plural } from "@/lib/i18n";
import { isTaskVisibleOn, passesChipFilters } from "@/lib/task-filters";
import { extractCategories } from "@/lib/extract-categories";
import {
  getUserInitials as getUserInitialsLib,
  getUserShortName as getUserShortNameLib,
} from "@/lib/user-display";
import { getTaskScope } from "@/lib/task-scope";
import {
  isJournalTask,
  isSubmittedFiller,
  isToVerify,
  isVerifierTask,
} from "@/lib/task-classification";
import { feedbackTaskComplete } from "@/lib/feedback";
import { useAuth } from "@/contexts/AuthContext";
import { TaskViewDialog } from "@/components/TaskViewDialog";
// Журнальная форма WeSetup и «Дублировать» нужны редко — отдельными чанками.
const TaskFormFiller = lazy(() => import("@/components/TaskFormFiller").then((m) => ({ default: m.TaskFormFiller })));
const DuplicateTaskDialog = lazy(() => import("@/components/DuplicateTaskDialog").then((m) => ({ default: m.DuplicateTaskDialog })));
import { GroupedTaskList } from "@/components/GroupedTaskList";
import { VerificationBanner } from "@/components/VerificationBanner";
import { AppNudge } from "@/components/AppNudge";
import { usePermissions } from "@/hooks/use-permissions";
import { FeedbackToggle } from "@/components/FeedbackToggle";
import { cabinetNav } from "@/lib/cabinet-nav";
import { useAwaitingVerification } from "@/hooks/use-verification-queue";
import { usePhotoMatches } from "@/hooks/use-photo-matches";
import { useWesetupConfiguration } from "@/hooks/use-wesetup";
import { OnboardingTour } from "@/components/OnboardingTour";
import { Portal } from "@/components/Portal";
import { MotionToggle } from "@/components/MotionToggle";
import { PushMenuToggle } from "@/components/PushMenuToggle";
import { ReadingToggles } from "@/components/ReadingToggles";
import { QueryError } from "@/components/QueryError";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { useIsMobile } from "@/hooks/use-media-query";
import { useMotionPreference } from "@/contexts/MotionContext";
import { StatHero } from "@/components/StatHero";
import { ThemeSwitcher } from "@/components/ThemeSwitcher";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { BrandMark } from "@/components/BrandMark";
import { api } from "@shared/routes";
import type { Task } from "@shared/schema";
import {
  CheckCircle2,
  Edit2,
  Trash2,
  Plus,
  Inbox,
  Calendar,
  CalendarDays,
  Copy,
  Coins,
  Tag,
  HelpCircle,
  LogOut,
  ChevronRight,
  BellRing,
  Play,
  ChevronDown,
  Camera,
  Check,
  RefreshCw,
  Menu,
  X,
  User,
  Search,
  Palette,
  MapPin,
  Gift,
  CalendarCheck,
  MessageCircle,
  SlidersHorizontal,
  LayoutTemplate,
} from "lucide-react";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";

// Шаблоны нужны только новой компании с пустым списком: грузим отдельным
// чанком при первом открытии, а не в main-бандле каждого сотрудника.
import { BroadcastDialog, notifiableUsers } from "@/components/BroadcastDialog";
const TaskTemplatesDialog = lazy(() =>
  import("@/components/TaskTemplatesDialog").then((m) => ({ default: m.TaskTemplatesDialog })),
);

const WEEK_DAY_SHORT_NAMES: { [key: number]: string } = {
  0: "Вс",
  1: "Пн",
  2: "Вт",
  3: "Ср",
  4: "Чт",
  5: "Пт",
  6: "Сб",
};

export default function Dashboard() {
  const [, setLocation] = useLocation();
  const { user, logout, isLoading: authLoading } = useAuth();
  const queryClient = useQueryClient();
  const { data: users = [], isLoading: loadingUsers, isError: usersError, refetch: retryUsers } = useUsers();
  const permissions = usePermissions();
  // Роль «Ставит задачи» видит главную как админ: все задачи, фильтры по
  // людям и точкам. Руководитель из WeSetup — свои задачи, как раньше.
  const { canManageTasks, canVerify, tasksCompanyWide } = permissions;
  // Сотрудник (не ставит задачи) видит простой экран: «сегодня» одной
  // строкой и список дел — без сводки, фильтров, вкладок и стрика.
  const simple = !canManageTasks;
  const { data: locations = [] } = useLocations(tasksCompanyWide);
  const { data: tasks = [], dataUpdatedAt: tasksUpdatedAt, isLoading: loadingTasks, isError: tasksError, refetch: retryTasks } = useTasks();
  const isMobile = useIsMobile();
  const { reduced } = useMotionPreference();

  const [selectedTask, setSelectedTask] = useState<Task | null>(null);
  const [isTaskDialogOpen, setIsTaskDialogOpen] = useState(false);
  // Separate dialog for journal-bound tasks — employee sees the
  // WeSetup-defined form instead of the plain «Выполнено» button.
  const [journalTaskId, setJournalTaskId] = useState<number | null>(null);
  // Default: «все сотрудники» — admin видит ВСЕ задачи орги. На
  // отдельных секциях ниже («Мои задачи» / «Задачи сотрудников»)
  // визуально разделено: что нужно сделать самой и что мониторишь
  // у подчинённых. Submitted-задачи продолжают жить отдельно на
  // /admin/verification, доступ через VerificationBanner.
  // Раньше дефолтом было "__self__" — admin видел ТОЛЬКО свои, и
  // приходилось кликать в dropdown чтобы посмотреть Иванова. Это
  // оказалось неудобно: admin теряет контроль смены. Возвращаем "all"
  // + добавляем визуальный split вместо плоского списка.
  const [filterByUserId, setFilterByUserId] = useState<string>("all");
  const [filterByCategory, setFilterByCategory] = useState<string>("all");
  // Точка — свойство сотрудника: фильтр оставляет задачи людей этой точки.
  const [filterByLocationId, setFilterByLocationId] = useState<string>("all");
  // Quick-chip фильтры: каждый — boolean toggle. Несколько можно
  // включить одновременно (логика AND). Хранить нечего — стейт
  // живёт пока открыт dashboard.
  const [chipPhoto, setChipPhoto] = useState(false);
  const [chipBonus, setChipBonus] = useState(false);
  const [chipJournal, setChipJournal] = useState(false);
  // Фильтр «Журнальные» показываем только при настроенной интеграции WeSetup.
  const wesetupConfig = useWesetupConfiguration();
  const wesetupEnabled = !!wesetupConfig.data?.wesetupConfigured;
  const [searchQuery, setSearchQuery] = useState("");
  // У сотрудника поиск открывается кнопкой в шапке, чтобы не занимать экран.
  const [searchOpen, setSearchOpen] = useState(false);
  // Таб «Мои задачи» / «Общие задачи смены» / «Все».
  // - personal: задачи лично сотруднику (закрепленные за ним)
  // - shared:   общие журналы смены (приёмки, бракераж, жалобы) —
  //              можно дописывать N раз за день
  // - all:      по умолчанию показываем всё; если в выборке нет
  //              shared-задач — табы скрываются.
  const [taskTab, setTaskTab] = useState<"all" | "personal" | "shared">("all");
  const hasActiveFilters = !!searchQuery.trim() || filterByCategory !== "all" || filterByUserId !== "all" || filterByLocationId !== "all" || taskTab !== "all" || chipPhoto || chipBonus || chipJournal;
  const resetFilters = () => {
    setSearchQuery("");
    setFilterByCategory("all");
    setFilterByUserId("all");
    setTaskTab("all");
    setChipPhoto(false);
    setChipBonus(false);
    setChipJournal(false);
  };
  const [duplicateTask, setDuplicateTask] = useState<Task | null>(null);
  const [isDuplicateDialogOpen, setIsDuplicateDialogOpen] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  // «Уведомление сотрудникам» — руководитель или админ пишет своим людям.
  const [isBroadcastOpen, setIsBroadcastOpen] = useState(false);
  const [isBonusInfoOpen, setIsBonusInfoOpen] = useState(false);
  // На телефоне фильтры живут в шторке, на экране — только кнопка.
  const [isFiltersOpen, setIsFiltersOpen] = useState(false);
  const [taskToDelete, setTaskToDelete] = useState<Task | null>(null);
  const [isTemplatesOpen, setIsTemplatesOpen] = useState(false);
  // После первого открытия окно остаётся смонтированным — для анимации закрытия.
  const [templatesMounted, setTemplatesMounted] = useState(false);
  // Режим группировки списка для админа/руководителя: по дате
  // (default — старое поведение) или по сотруднику. Воркер видит
  // только свои задачи, ему этот тогл не нужен. У управленца дефолт
  // включён, чтобы сразу видно было «у Иванова 3 невыполненных,
  // у Петрова 5».
  const [groupByWorker, setGroupByWorker] = useState(true);
  // Ref на search input для keyboard shortcut «/». Передаётся через
  // ref-callback в Input.
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  // Tier-3 модель прав:
  //   • admin (isAdmin=true) — полный доступ, видит всё
  //   • manager (managedWorkerIds задан) — видит свои+подчинённых,
  //     может создавать/редактировать задачи в scope
  //   • worker (managedWorkerIds=null) — только свои задачи, ничего
  //     не создаёт/не правит
  // managedWorkerIds лежит в user-record в TasksFlow и пушится с
  // WeSetup из ManagerScope (см. /settings/staff-hierarchy на
  // WeSetup-стороне).
  // Live-счётчик на проверке для бэйджа в меню. Тот же hook что
  // VerificationBanner — react-query кэш переиспользуется. Сотруднику
  // пункта нет — и запроса с опросом раз в 30 с тоже.
  const { data: pendingVerifyTasks = [] } = useAwaitingVerification(canVerify);

  // Все хуки должны быть до любых условных операций
  const deleteTask = useDeleteTask();
  const completeTask = useCompleteTask();
  // Прибавка премии для анимации у баланса в шапке.
  const bonusGain = useBonusGain(user && !user.isAdmin ? ((user as { bonusBalance?: number }).bonusBalance ?? 0) : null);
  // Премия — опция компании: без суммы по умолчанию, премии у задач и
  // баланса сотрудник не видит «0 ₽» (shared/task-bonus.ts).
  const taskPrices = tasks.map((t) => t.price);
  const usesBonus =
    !!user &&
    !user.isAdmin &&
    showsBonus((user as { bonusBalance?: number }).bonusBalance, wesetupConfig.data?.taskBonus, taskPrices);
  // Фильтр «С премией» — тоже только при премиях (или если он уже включён).
  const bonusChipShown = chipBonus || showsBonus(0, wesetupConfig.data?.taskBonus, taskPrices);
  const uncompleteTask = useUncompleteTask();

  useEffect(() => {
    if (selectedTask) {
      const updated = tasks.find(t => t.id === selectedTask.id);
      if (updated) {
        setSelectedTask(updated);
      }
    }
  }, [tasks, selectedTask]);

  useEffect(() => {
    if (!authLoading && !user) {
      // Жёсткий переход: "/" обслуживает SSR-лендинг (Express), а не
      // SPA-роут "/". Через setLocation остался бы старый экран входа.
      // В приложении и установленном PWA — сразу на вход, лендинг там ни к чему.
      window.location.href = signedOutPath();
    }
  }, [user, authLoading]);

  const { toast } = useToast();
  const handleRefresh = async () => {
    if (isRefreshing) return;
    setIsRefreshing(true);
    try {
      // refetchQueries — синхронно ждём свежие данные. Раньше был
      // invalidateQueries без await на refetch — спиннер крутился, но
      // юзер не знал, реально обновилось или нет, особенно если
      // сервер вернул тот же массив.
      await Promise.all([
        queryClient.refetchQueries({ queryKey: [api.tasks.list.path] }),
        queryClient.refetchQueries({ queryKey: [api.users.list.path] }),
      ]);
      toast({ title: "Обновлено", description: "Список свежий" });
    } catch (err) {
      toast({
        title: "Не удалось обновить",
        description: err instanceof Error ? err.message : "Попробуйте позже",
        variant: "destructive",
      });
    } finally {
      setIsRefreshing(false);
    }
  };

  const categories = extractCategories(tasks as { category?: string | null }[]);

  const getUserName = (userId: number | null) => {
    if (!userId) return "Не назначен";
    const foundUser = users.find(u => u.id === userId);
    return foundUser ? (foundUser.name || foundUser.phone || foundUser.email || "Неизвестный") : "Неизвестный";
  };

  /**
   * Короткая форма для бейджа исполнителя на карточке. Запросом
   * руководителя «вижу название задачи и фамилию» — на карточке
   * показываем только фамилию из «Имя Фамилия» (или 1-е слово
   * если ФИО без пробела). Полное имя остаётся в группировке
   * по сотруднику и в админ-таблицах.
   */
  const getUserShortName = (userId: number | null) => {
    if (!userId) return "Не назначен";
    const foundUser = users.find((u) => u.id === userId);
    if (!foundUser) return "Неизвестный";
    return getUserShortNameLib(foundUser);
  };

  const getUserPosition = (userId: number | null) => {
    if (!userId) return null;
    const foundUser = users.find((u) => u.id === userId);
    return (foundUser as { position?: string | null } | undefined)?.position ?? null;
  };

  const getUserInitials = (userId: number | null) => {
    if (!userId) return "?";
    const foundUser = users.find((u) => u.id === userId);
    return getUserInitialsLib(foundUser);
  };

  const currentDayOfWeek = new Date().getDay();
  const currentDayOfMonth = new Date().getDate();

  const isTaskVisibleToday = (task: typeof tasks[0]) =>
    isTaskVisibleOn(
      {
        weekDays: (task as { weekDays?: number[] | null }).weekDays,
        monthDay: (task as { monthDay?: number | null }).monthDay,
      },
      currentDayOfWeek,
      currentDayOfMonth,
    );

  const passesChips = (task: typeof tasks[0]): boolean =>
    passesChipFilters(
      {
        requiresPhoto: task.requiresPhoto as boolean | null | undefined,
        price: task.price as number | null | undefined,
        journalLink: (task as { journalLink?: string | null }).journalLink,
      },
      { photo: chipPhoto, bonus: chipBonus, journal: chipJournal },
    );

  // Submitted-задачи показываются ВСЕМ — admin'у в секции «На проверке»
  // (что ему верифицировать), worker'у в секции «На проверке» (что он
  // отправил, ждёт вердикта). Раньше скрывались от worker'а через
  // hideSubmittedForWorker — но это плохо: сотрудник нажал «готово»
  // и задача исчезала из его UI без объяснений. Теперь остаётся
  // видимой со статусом «отправлена на проверку».
  //
  // Visual split (см. ниже splitForAdmin / splitForWorker) разделит
  // их на правильные секции и worker не путается.

  const baseFilteredTasks = (
    tasksCompanyWide
      ? tasks
          .filter(task => {
            if (filterByLocationId === "all") return true;
            const worker = users.find((u) => u.id === task.workerId) as { locationId?: number | null } | undefined;
            return String(worker?.locationId ?? "") === filterByLocationId;
          })
          .filter(task => {
            if (filterByUserId === "all") return true;
            if (filterByUserId === "unassigned") return !task.workerId;
            if (filterByUserId === "__self__") return task.workerId === user?.id;
            return task.workerId === parseInt(filterByUserId);
          })
          .filter(task => {
            if (filterByCategory === "all") return true;
            if (filterByCategory === "uncategorized") return !(task as any).category;
            return (task as any).category === filterByCategory;
          })
      : tasks
          .filter(task => task.workerId === user?.id && isTaskVisibleToday(task))
          .filter(task => {
            if (filterByCategory === "all") return true;
            if (filterByCategory === "uncategorized") return !(task as any).category;
            return (task as any).category === filterByCategory;
          })
  ).filter(passesChips);

  // Подсчёт задач по scope ДО применения фильтра — чтобы табы
  // показывали реальное число (а не отфильтрованное по выбранному
  // табу). Так юзер видит «у меня 5 общих задач, перейду к ним».
  const scopeCounts = baseFilteredTasks.reduce(
    (acc, task) => {
      const scope = getTaskScope(task);
      if (scope === "shared") acc.shared += 1;
      else acc.personal += 1;
      return acc;
    },
    { personal: 0, shared: 0 }
  );
  const hasSharedTasks = !simple && scopeCounts.shared > 0;

  // Применяем scope-фильтр (только если табы реально показываются).
  const scopeFilteredTasks =
    hasSharedTasks && taskTab !== "all"
      ? baseFilteredTasks.filter((task) => getTaskScope(task) === taskTab)
      : baseFilteredTasks;

  const filteredTasks = scopeFilteredTasks.filter((task) =>
    matchTaskBySearch(
      {
        title: task.title,
        description: (task as { description?: string | null }).description,
        category: (task as { category?: string | null }).category,
        checklist: (task as { checklist?: { title?: string | null }[] | null }).checklist,
      },
      getUserName(task.workerId),
      searchQuery,
    ),
  );

  // Сотруднику: что ещё сделать сегодня, самое срочное первым (не сделано и не на проверке).
  const workerTodo = simple
    ? sortByUrgency(
        scopeFilteredTasks.filter(
          (t) => !t.isCompleted && (t as { verificationStatus?: string | null }).verificationStatus !== "submitted",
        ) as (typeof tasks[0] & { dueDate?: number | null; remindAt?: string | null })[],
      )
    : [];
  const completedCount = filteredTasks.filter(t => t.isCompleted).length;
  const totalCount = filteredTasks.length;
  const progressPercent = totalCount > 0 ? Math.round((completedCount / totalCount) * 100) : 0;
  const isAllCompleted = completedCount === totalCount && totalCount > 0;

  // Discriminator «это задача на проверку» — для split'а внутри
  // активной секции GroupedTaskList. См. prop `isVerifyTask` там.
  //
  // В TasksFlow к verification-очереди относятся:
  //   1. Verifier-summary task — отдельная задача от WeSetup'а с
  //      journalLink.taskScope === "verifier" (или kind начинается
  //      с "wesetup-verifier"). title обычно «Проверить ...» / «Проверка · ...».
  //   2. Filler-task в submitted state — обычная задача воркера,
  //      нажал «готово», ждёт apprоval (verificationStatus === "submitted").
  //
  // Обе попадают в один visual-блок «На проверке» внутри Активных,
  // отделённый от «Что сделать» (filler-задач которые ещё нужно
  // выполнить).
  // task-classifier'ы импортируются напрямую из lib — Task structurally
  // совместим с lib's optional types (journalLink/verificationStatus).

  // Streak — для воркера. Считаем по «есть ли хоть одна закрытая лично
  // тобой задача сегодня». Локально в localStorage (см. use-streak.ts).
  // Keyboard shortcuts: /, ?, g h. Дёшево — глобальный listener.
  // N (новая задача) — во всём кабинете, в CabinetFrame.
  useKeyboardShortcuts({
    onFocusSearch: () => {
      setSearchOpen(true);
      searchInputRef.current?.focus();
      searchInputRef.current?.select();
    },
    onHelp: () => setLocation("/help"),
    onDashboard: () => setLocation("/dashboard"),
  });

  const ownCompletedToday =
    !canManageTasks &&
    tasks.some(
      (t) =>
        t.isCompleted &&
        ((t as { claimedByWorkerId?: number | null }).claimedByWorkerId ?? null) === null &&
        (!user?.id || t.workerId === user.id),
    );
  const streakDays = useStreak(user?.id, ownCompletedToday);

  // «Новая»: задачи сотрудника, появившиеся после прошлого захода (время
  // захода — на устройстве). Первый заход ничего не отмечает.
  const [seenBefore, setSeenBefore] = useState<number | null>(null);
  const seenInit = useRef(false);
  useEffect(() => {
    if (!user || !simple || seenInit.current) return;
    seenInit.current = true;
    const key = `tf_tasks_seen_${user.id}`;
    try {
      const prev = Number(localStorage.getItem(key));
      setSeenBefore(prev > 0 ? prev : null);
      localStorage.setItem(key, String(Math.floor(Date.now() / 1000)));
    } catch {
      /* приватный режим — без «Новая» */
    }
  }, [user, simple]);
  const newIds = useMemo(
    () => (simple ? newTaskIds(tasks.filter((t) => t.workerId === user?.id), seenBefore) : undefined),
    [simple, tasks, user?.id, seenBefore],
  );
  // Значок «Похожее фото» на карточке — тем, кто принимает задачи.
  const photoMatches = usePhotoMatches(canVerify);

  /**
   * Открыть журнальную форму ВНУТРИ TasksFlow.
   *
   * 2026-05-09: убран redirect на wesetup.ru. Раньше открывал
   * /api/wesetup/task-fill-url и делал window.location.href = wesetupUrl —
   * сотрудник «улетал» из приложения на чужой сайт, путаница.
   *
   * Теперь — всегда inline TaskFormFiller. Он сам fetch'ит schema через
   * /api/wesetup/task-form?taskId=N (proxy на WeSetup
   * /api/integrations/tasksflow/task-form), рендерит native shadcn-форму
   * и сабмитит через /api/wesetup/complete-with-values. Сотрудник
   * никогда не покидает TasksFlow — соответствует П-1 спека Wesetup
   * (TF — independent service, никаких redirect'ов).
   *
   * Преимущества:
   *   - Одно приложение, один UX, нет «куда я попал».
   *   - Если WeSetup недоступен — TaskFormFiller покажет inline error
   *     (через fetchOrFriendlyError), сотрудник может retry'нуть.
   *   - Forms унифицированы под TF design tokens (П-11 спека).
   */
  const openJournalForm = (taskId: number) => {
    setJournalTaskId(taskId);
  };


  // getTaskScope импортирован напрямую из lib/task-scope.ts. Раньше
  // здесь был local function-wrapper для type adaptation, но Task
  // structurally compatible с lib's expected shape (journalLink
  // optional). Imports hoisted, поэтому TDZ-risk на reduce'ах выше
  // (scopeCounts) не возникает.

  /**
   * Клик по самой карточке. Раньше всегда открывал TaskViewDialog —
   * для журнальных задач это была «не та» форма, у воркера сбивалось
   * представление: кружок ведёт на одно, блок на другое. Теперь:
   *   • Журнальная незакрытая задача → журнальная форма (то же что
   *     даёт кружок) — единый контракт «один тап = одно действие».
   *   • Свободная незакрытая задача → диалог (там photo + comment).
   *   • Любая закрытая задача → диалог (просмотр / отмена).
   */
  const handleTaskClick = (task: typeof tasks[0]) => {
    if (!task.isCompleted && isJournalTask(task)) {
      void openJournalForm(task.id);
      return;
    }
    setSelectedTask(task);
    setIsTaskDialogOpen(true);
  };

  // Нажали на уведомление о задаче (/dashboard?task=ID) — сразу открываем её.
  // Параметр убираем, чтобы обновление страницы не открывало задачу снова.
  const openedFromLink = useRef<string | null>(null);
  useEffect(() => {
    if (loadingTasks || typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    const raw = params.get("task");
    if (!raw || openedFromLink.current === raw) return;
    openedFromLink.current = raw;
    params.delete("task");
    const rest = params.toString();
    window.history.replaceState(window.history.state, "", window.location.pathname + (rest ? `?${rest}` : "") + window.location.hash);
    const task = tasks.find((t) => t.id === Number(raw));
    if (task) handleTaskClick(task);
    else toast({ title: "Задача уже недоступна", description: "Её удалили или она не на сегодня." });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadingTasks, tasks]);

  // Число на иконке установленного приложения — сколько своих задач на
  // сегодня ещё не сделано (на проверке — уже не долг сотрудника).
  const ownOpenToday = user
    ? tasks.filter(
        (t) =>
          t.workerId === user.id &&
          !t.isCompleted &&
          (t as { verificationStatus?: string | null }).verificationStatus !== "submitted" &&
          ((t as { claimedByWorkerId?: number | null }).claimedByWorkerId ?? null) === null &&
          isTaskVisibleToday(t),
      ).length
    : 0;
  useAppBadge(user?.impersonation || loadingTasks || tasksError ? null : ownOpenToday);

  const toggleTaskComplete = async (taskId: number, e?: React.MouseEvent, comment?: string) => {
    if (e) {
      e.stopPropagation();
    }
    const task = tasks.find(t => t.id === taskId);
    if (!task) return;

    // Для журнальной задачи кружок ВСЕГДА открывает форму:
    //   - active → пустая форма (или с defaults адаптера) → submit complete
    //   - completed → форма prefilled значениями из журнала → submit
    //     перезаписывает данные, задача остаётся выполненной
    // Это убирает рассинхрон uncomplete/complete в WeSetup и даёт юзеру
    // привычное «открыть и посмотреть/поправить что было записано».
    if (isJournalTask(task)) {
      await openJournalForm(taskId);
      return;
    }

    if (task.isCompleted) {
      uncompleteTask.mutate(taskId);
      return;
    }

    // Уже отправлена на проверку: повторное «готово» ничего не даст —
    // открываем задачу, там видно, что она ждёт решения.
    if ((task as { verificationStatus?: string | null }).verificationStatus === "submitted") {
      handleTaskClick(task);
      return;
    }

    if (task.requiresPhoto && !task.photoUrl) {
      handleTaskClick(task);
      return;
    }

    // Задачу с чек-листом нельзя закрыть в один тап по кружку —
    // нужно открыть диалог и сфотографировать каждый пункт.
    if ((task.checklist?.length ?? 0) > 0) {
      handleTaskClick(task);
      return;
    }

    // Галочка в списке — 5 секунд на «Отменить»: случайное касание не страшно.
    completeTask.mutate(
      { id: taskId, comment, quiet: true },
      {
        onSuccess: (done) => {
          const submitted = (done as { verificationStatus?: string | null }).verificationStatus === "submitted";
          const price = (done as { price?: number | null }).price ?? 0;
          toast({
            title: submitted ? "Отправлено руководителю" : price > 0 ? `Готово · премия +${price} ₽` : "Готово",
            description:
              price > 0
                ? submitted
                  ? `Премия +${price} ₽ — после проверки`
                  : `На балансе ${((user as { bonusBalance?: number } | null)?.bonusBalance ?? 0) + price} ₽`
                : undefined,
            duration: 5000,
            action: (
              <ToastAction altText="Отменить выполнение" onClick={() => uncompleteTask.mutate(taskId)} data-testid="undo-complete">
                Отменить
              </ToastAction>
            ),
          });
        },
      },
    );
    // Тактильный + аудио feedback для воркера — физическое
    // подтверждение «отметка прошла». Срабатывает только если
    // включено в меню (по умолчанию да). Опт-ин чтобы не раздражать
    // на ночной смене / open-space.
    feedbackTaskComplete();
  };

  const handleTaskComplete = (comment?: string) => {
    if (!selectedTask) return;
    // Журнальная задача (active или completed) — всегда открываем форму
    // task-fill. Из выполненных её нельзя вернуть в работу: compliance —
    // запись в журнале не должна стираться обратным toggle'ом, можно
    // только редактировать (или удалить администратором).
    if (isJournalTask(selectedTask)) {
      void openJournalForm(selectedTask.id);
      setIsTaskDialogOpen(false);
      setSelectedTask(null);
      return;
    }
    if (selectedTask.isCompleted) {
      uncompleteTask.mutate(selectedTask.id);
    } else if (simple) {
      // Сотруднику — «Дальше»: одно касание открывает следующую задачу по срочности.
      const doneId = selectedTask.id;
      const snapshot = scopeFilteredTasks;
      completeTask.mutate(
        { id: doneId, comment, quiet: true },
        {
          onSuccess: (done) => {
            const submitted = (done as { verificationStatus?: string | null }).verificationStatus === "submitted";
            const next = nextTaskAfter(snapshot as (typeof tasks[0] & { dueDate?: number | null; remindAt?: string | null })[], doneId);
            toast({
              title: submitted ? "Отправлено руководителю" : "Готово",
              duration: 6000,
              action: next ? (
                <ToastAction altText="Следующая задача" onClick={() => handleTaskClick(next)} data-testid="next-task">
                  Дальше
                </ToastAction>
              ) : undefined,
            });
          },
        },
      );
    } else {
      completeTask.mutate({ id: selectedTask.id, comment });
    }
    setIsTaskDialogOpen(false);
    setSelectedTask(null);
  };

  const handleTaskUpdate = (updatedTask: typeof tasks[0]) => {
    queryClient.setQueryData([api.tasks.list.path], (oldTasks: typeof tasks | undefined) => {
      if (!oldTasks) return [];
      return oldTasks.map(task => task.id === updatedTask.id ? updatedTask : task);
    });
    setSelectedTask(updatedTask);
    queryClient.invalidateQueries({ queryKey: [api.tasks.list.path] });
  };

  // ── Фильтры: одни и те же контролы для строки (desktop) и шторки (mobile).
  const showFilterSelects = !simple && (tasksCompanyWide || categories.length > 0);
  const showChips = !simple && tasks.length >= 4;
  const showFilterControls = showFilterSelects || showChips;
  const activeFilterCount =
    (filterByCategory !== "all" ? 1 : 0) +
    (filterByUserId !== "all" ? 1 : 0) +
    (filterByLocationId !== "all" ? 1 : 0) +
    (chipPhoto ? 1 : 0) +
    (chipBonus ? 1 : 0) +
    (chipJournal ? 1 : 0);
  const resetFilterControls = () => {
    setFilterByCategory("all");
    setFilterByUserId("all");
    setFilterByLocationId("all");
    setChipPhoto(false);
    setChipBonus(false);
    setChipJournal(false);
  };

  const categorySelect = categories.length > 0 ? (
    <Select value={filterByCategory} onValueChange={setFilterByCategory}>
      <SelectTrigger className="h-10 w-full rounded-xl border-input bg-background text-sm font-medium text-foreground sm:w-auto sm:min-w-[140px]">
        <Tag className="w-4 h-4 mr-1.5 text-muted-foreground" />
        <SelectValue placeholder="Категория" />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value="all">Все категории</SelectItem>
        <SelectItem value="uncategorized">Без категории</SelectItem>
        {categories.map((cat) => (
          <SelectItem key={cat} value={cat}>
            {cat}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  ) : null;

  const userSelect = tasksCompanyWide ? (
    <Select value={filterByUserId} onValueChange={setFilterByUserId}>
      <SelectTrigger className="h-10 w-full rounded-xl border-input bg-background text-sm font-medium text-foreground sm:w-auto sm:min-w-[150px]">
        <User className="w-4 h-4 mr-1.5 text-muted-foreground" />
        <SelectValue placeholder="Исполнитель" />
      </SelectTrigger>
      <SelectContent>
        {/* «Только мои» — default для admin: видит свои задачи
            (как worker). Чтобы посмотреть что у других — переключает
            на «Все сотрудники» или конкретного человека. */}
        <SelectItem value="__self__">Только мои</SelectItem>
        <SelectItem value="all">Все сотрудники</SelectItem>
        <SelectItem value="unassigned">Не назначенные</SelectItem>
        {users.map((u) => (
          <SelectItem key={u.id} value={u.id.toString()}>
            {u.name || u.phone}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  ) : null;

  const locationSelect = tasksCompanyWide && locations.length > 0 ? (
    <Select value={filterByLocationId} onValueChange={setFilterByLocationId}>
      <SelectTrigger className="h-10 w-full rounded-xl border-input bg-background text-sm font-medium text-foreground sm:w-auto sm:min-w-[140px]" aria-label="Точка">
        <MapPin className="w-4 h-4 mr-1.5 text-muted-foreground" />
        <SelectValue placeholder="Точка" />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value="all">Все точки</SelectItem>
        {locations.map((loc) => (
          <SelectItem key={loc.id} value={String(loc.id)}>
            {loc.name}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  ) : null;

  const chipButtons = (
    <>
      <button
        type="button"
        className={`quick-chip ${chipPhoto ? "quick-chip-active" : ""}`}
        aria-pressed={chipPhoto}
        onClick={() => setChipPhoto((v) => !v)}
      >
        <Camera className="w-3.5 h-3.5" />
        <span>С фото</span>
      </button>
      {bonusChipShown && (
        <button
          type="button"
          className={`quick-chip ${chipBonus ? "quick-chip-active" : ""}`}
          aria-pressed={chipBonus}
          onClick={() => setChipBonus((v) => !v)}
        >
          <Coins className="w-3.5 h-3.5" />
          <span>С премией</span>
        </button>
      )}
      {wesetupEnabled && (
        <button
          type="button"
          className={`quick-chip ${chipJournal ? "quick-chip-active" : ""}`}
          aria-pressed={chipJournal}
          onClick={() => setChipJournal((v) => !v)}
        >
          <Tag className="w-3.5 h-3.5" />
          <span>Журнальные</span>
        </button>
      )}
    </>
  );

  // Loading state. Ждём только задачи и сотрудников (без них нет имён и
  // группировки). Настройка WeSetup и очередь проверки догружаются сами:
  // на большой компании очередь отвечает секундами, и задачи из-за неё
  // не должны висеть под скелетоном.
  if (authLoading || loadingTasks || loadingUsers) return <PageSkeleton />;

  if (!user) {
    return null;
  }

  // Полноэкранная ошибка — только если задачи не загрузились ни разу.
  // Сбой фонового перезапроса при уже показанном списке (даже пустом)
  // показывает плашку с повтором поверх данных, а не стирает экран.
  if (tasksError && !tasksUpdatedAt) {
    return <div className="page-screen"><div className="page-container py-8">
      <h1 className="page-title mb-6">Задачи</h1>
      <QueryError onRetry={() => { void retryTasks(); void retryUsers(); }} />
    </div></div>;
  }

  return (
    // data-simple — экран сотрудника: дата на подложке, задачи строками во всю ширину.
    <div className="app-layout" data-simple={simple || undefined}>
      {/* Header */}
      <header className="app-header relative">
        <div className="app-header-content">
          <div className="flex items-center gap-3 min-w-0">
            {/* Menu button */}
              <button
                onClick={() => setIsMenuOpen(!isMenuOpen)}
                className="header-button header-menu-button"
                aria-label="Меню"
                aria-expanded={isMenuOpen}
              >
                {isMenuOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
              </button>

            {/* Refresh button — сотруднику не нужен: список обновляется сам при возврате в приложение. */}
            {!simple && <button
              onClick={handleRefresh}
              disabled={isRefreshing}
              className="header-button"
              aria-label="Обновить"
            >
              <RefreshCw className={`w-5 h-5 ${isRefreshing ? 'animate-spin' : ''}`} />
            </button>}

            {/* Title */}
            <div className="min-w-0">
              <h1 className="header-title">Задачи</h1>
              <p className="header-subtitle truncate">
                {user.name || user.phone}
                {user.isAdmin ? " (Админ)" : permissions.access?.kind === "role" ? ` (${permissions.roleName})` : null}
              </p>
            </div>
          </div>

          {simple && tasks.length > 0 && (
            <button
              type="button"
              onClick={() => {
                if (searchOpen) { setSearchOpen(false); setSearchQuery(""); }
                else setSearchOpen(true);
              }}
              className="header-button ml-auto mr-2"
              aria-label={searchOpen ? "Закрыть поиск" : "Поиск задач"}
              aria-expanded={searchOpen}
              data-testid="worker-search-toggle"
            >
              {searchOpen ? <X className="w-5 h-5" /> : <Search className="w-5 h-5" />}
            </button>
          )}

          {/* Bonus balance for workers — была <div onClick>, что
              недоступно с клавиатуры и не объявляется screen-reader'ом
              как нажимаемое. Меняем на <button>, чтобы VoiceOver/TalkBack
              корректно произносили «кнопка, подробнее о премии», а
              Tab/Enter работали для пользователей без мыши. */}
          {/* Баланс премии — если компания платит премии: тогда и 0 ₽ —
              видно, что копится. Без премий шапка без монеток. */}
          {usesBonus && (
              <button
                type="button"
                className={`bonus-badge${bonusGain ? " bonus-badge--gain" : ""}`}
                onClick={() => setIsBonusInfoOpen(true)}
                data-testid="bonus-badge"
                aria-label="Премия — подробнее"
              >
                <Coins className="w-5 h-5 text-yellow-300" />
                <span className="bonus-badge-text" key={bonusGain?.key ?? "balance"}>{(user as any).bonusBalance ?? 0} ₽</span>
                {/* Выполнил задачу с премией — «+30 ₽» взлетает над балансом. */}
                {bonusGain && (
                  <span className="bonus-gain" key={bonusGain.key} role="status" data-testid="bonus-gain">
                    +{bonusGain.gain} ₽
                  </span>
                )}
              </button>
            )}
          <div className="header-desktop-actions">
            <span className="header-wordmark"><BrandMark onColor className="header-wordmark-mark" />TasksFlow</span>
            {canManageTasks && (
              <button
                type="button"
                className="header-broadcast"
                onClick={() => setIsBroadcastOpen(true)}
                aria-label="Уведомление сотрудникам"
                title="Уведомление сотрудникам"
                data-testid="header-broadcast"
              >
                <BellRing className="w-4 h-4" />
              </button>
            )}
            {canManageTasks && <button type="button" className="header-create ui-button" onClick={() => setLocation("/tasks/new")}><Plus className="w-4 h-4" />Создать задачу</button>}
          </div>
        </div>

        {/* Dropdown menu — простой conditional render. Раньше был
            обёрнут в AnimatePresence+motion.div, но motion'овский
            inline-style.opacity/transform конфликтовал с CSS-keyframe
            `dropdown-in` так, что меню вообще не появлялось. Эту
            обёртку дважды чинил, не помогало — целиком убрал. CSS
            анимирует вход (180ms fade+slide), exit мгновенный — UX
            небольшая потеря ради надёжности. */}
          <DashboardMenu mobile={isMobile} open={isMenuOpen} onOpenChange={setIsMenuOpen}>
            {/* Разделы — та же модель, что у меню слева на ПК и быстрого
                перехода (lib/cabinet-nav.ts): кто что видит, решают роли. */}
            {canManageTasks && (
              <button
                type="button"
                className="dropdown-item w-full"
                onClick={() => {
                  setIsMenuOpen(false);
                  setLocation("/tasks/new");
                }}
              >
                <Plus className="w-5 h-5 text-primary" />
                <span className="font-medium">Создать задачу</span>
              </button>
            )}
            {canManageTasks && (
              <button
                type="button"
                className="dropdown-item w-full"
                onClick={() => {
                  setIsMenuOpen(false);
                  setIsBroadcastOpen(true);
                }}
                data-testid="menu-broadcast"
              >
                <BellRing className="w-5 h-5 text-primary" />
                <span className="font-medium">Уведомление сотрудникам</span>
              </button>
            )}
            {cabinetNav(permissions).map((item) => {
              const Icon = item.icon;
              return (
                <button
                  key={item.key}
                  type="button"
                  className="dropdown-item w-full"
                  onClick={() => {
                    setIsMenuOpen(false);
                    setLocation(item.href);
                  }}
                  data-testid={item.testId}
                >
                  <Icon className="w-5 h-5 text-primary" />
                  <span className="font-medium flex-1 text-left">
                    {item.group === "root" ? `Root: ${item.label.toLowerCase()}` : item.label}
                  </span>
                  {item.badge === "verification" && pendingVerifyTasks.length > 0 ? (
                    <span className="ml-auto text-xs px-2 py-0.5 rounded-full bg-primary text-white font-bold">
                      {pendingVerifyTasks.length}
                    </span>
                  ) : null}
                </button>
              );
            })}
            <div className="dropdown-divider" />
            <ReadingToggles />
            <MotionToggle />
            <PushMenuToggle onNavigate={() => setIsMenuOpen(false)} />
            <FeedbackToggle />
            {/* Тема — доступно ВСЕМ сотрудникам, не только админу.
                Лежит между общим разделом и Выходом, чтобы любой
                воркер мог переключить под себя. */}
            <div className="dropdown-theme-row">
              <Palette className="w-5 h-5 text-primary" />
              <span className="dropdown-theme-label">Тема</span>
              <ThemeSwitcher compact />
            </div>
            <div className="dropdown-divider" />
            <button
              type="button"
              className="dropdown-item danger w-full"
              onClick={async () => {
                setIsMenuOpen(false);
                await logout();
                // Жёсткий переход на SSR-лендинг (а не SPA-роут "/"), из приложения — на вход.
                window.location.href = signedOutPath();
              }}
            >
              <LogOut className="w-5 h-5" />
              <span className="font-medium">Выход</span>
            </button>
            {/* «Удалить аккаунт» переехал в «Мой аккаунт» → «Опасная зона»:
                необратимое действие не должно стоять рядом с «Выход». */}
          </DashboardMenu>
      </header>

      {/* Main Content */}
      <main className="app-content">
        {tasksError && <QueryError compact onRetry={() => { void retryTasks(); }} message="Не удалось обновить задачи — показаны последние загруженные." />}
        {usersError && <QueryError compact onRetry={() => { void retryUsers(); }} message="Не удалось загрузить сотрудников — имена временно не видны." />}
        {/* Поиск задач — поднят на самый верх (по запросу владельца
            2026-05-05). Раньше прятался ниже фильтров — приходилось
            скроллить чтобы найти. Теперь сразу под header'ом. */}
        {/* Сотруднику поиск — по кнопке в шапке; ищет и по подзадачам. */}
        {tasks.length >= 1 && (!simple || searchOpen) ? (
          <div className="search-top">
            <Search className="search-top-icon" />
            <Input
              ref={searchInputRef}
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Найти задачу…"
              aria-label="Поиск задач"
              className="search-top-input"
              autoFocus={simple}
            />
            {/* Найти голосом — без клавиатуры. */}
            <VoiceInputButton label="Найти голосом" className="voice-input--inline" onText={(text) => setSearchQuery(text)} />
            {searchQuery ? (
              <button
                type="button"
                onClick={() => setSearchQuery("")}
                className="search-top-clear"
                aria-label="Очистить поиск"
              >
                <X className="w-4 h-4" />
              </button>
            ) : <kbd className="search-shortcut" aria-hidden="true">/</kbd>}
          </div>
        ) : null}

        {/* Сотруднику сразу ясно, что делать сегодня: сколько задач на сегодня
            и кнопка «Начните с…» — самая срочная. Без полосы прогресса и
            «осталось N из M» (просьба владельца 06.11.2026). */}
        {simple && (
          <div className="worker-day-row">
            <h2 className="worker-day" data-testid="worker-today-title">
              {workerTodo.length > 0
                ? `Сегодня · ${workerTodo.length} ${plural(workerTodo.length, "задача", "задачи", "задач")}`
                : tasks.length > 0
                  ? "Сегодня всё сделано"
                  : new Date().toLocaleDateString("ru-RU", { weekday: "long", day: "numeric", month: "long" })}
            </h2>
            {/* «Слушать список»: задачи на сегодня вслух, по срочности. */}
            <SpeakButton compact label="Слушать список" text={listSpeechText(workerTodo.map((t) => t.title))} />
          </div>
        )}
        {simple && workerTodo.length > 0 && !searchQuery && (
          <button
            type="button"
            className="worker-start"
            onClick={() => handleTaskClick(workerTodo[0])}
            data-testid="worker-start"
          >
            <span className="worker-start-icon" aria-hidden>
              <Play className="w-5 h-5" fill="currentColor" />
            </span>
            <span className="worker-start-text">
              <small>Начните с этой задачи</small>
              <b>{workerTodo[0].title}</b>
            </span>
            <ChevronRight className="worker-start-arrow" aria-hidden />
          </button>
        )}

        {/* «На проверке» баннер — для админа/руководителя. Раньше
            очередь была inline-блоком над списком задач, и заведующая
            путалась «это мои задачи или те что я проверяю». Теперь
            компактный prominent-баннер ведёт на отдельный экран
            /admin/verification. */}
        {canVerify ? <VerificationBanner /> : null}

        {!simple && totalCount > 0 && (
          <StatHero
            isAdmin={tasksCompanyWide}
            totalCount={totalCount}
            completedCount={
              filteredTasks.filter(
                (t) =>
                  t.isCompleted &&
                  ((t as { claimedByWorkerId?: number | null })
                    .claimedByWorkerId ?? null) === null
              ).length
            }
            claimedCount={
              filteredTasks.filter(
                (t) =>
                  t.isCompleted &&
                  ((t as { claimedByWorkerId?: number | null })
                    .claimedByWorkerId ?? null) !== null
              ).length
            }
            bonusBalance={(user as { bonusBalance?: number }).bonusBalance ?? 0}
            streakDays={streakDays}
            onBonusClick={() => setIsBonusInfoOpen(true)}
          />
        )}

        {/* «Молодец!» баннер — когда у воркера активных задач не осталось.
            Цель: видимая позитивная отметка вместо пустого конца списка.
            Не админу (admin видит все задачи всех — там «всё закрыто»
            редко и неинтересно как акцент). */}
        {!canManageTasks &&
          totalCount > 0 &&
          completedCount === totalCount && (
            <motion.div
              initial={reduced ? false : { opacity: 0, y: 12, scale: 0.96 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              transition={{ duration: reduced ? 0 : .3, ease: [0.23, 1, 0.32, 1] }}
              className="all-done-banner"
              role="status"
              aria-live="polite"
            >
              <div className="all-done-emoji">🎉</div>
              <div className="all-done-text">
                <div className="all-done-title">Молодец!</div>
                <div className="all-done-subtitle">
                  На сегодня всё сделано.
                </div>
              </div>
            </motion.div>
          )}

        {/* Приложение на телефон / уведомления — одна подсказка, не в первый день. */}
        <AppNudge />

        {/* Scope tabs — show only when there are shared tasks (event-log
            journals like acceptance, complaints). Personal-only orgs
            never see these tabs (no extra clutter). */}
        {hasSharedTasks ? (
          <div className="scope-tabs">
            <button
              type="button"
              onClick={() => setTaskTab("all")}
              className={`scope-tab ${taskTab === "all" ? "scope-tab-active" : ""}`}
            >
              {taskTab === "all" && <motion.span className="tab-indicator" layoutId="task-scope" initial={false} />}
              Все
              <span className="scope-tab-count">
                {scopeCounts.personal + scopeCounts.shared}
              </span>
            </button>
            <button
              type="button"
              onClick={() => setTaskTab("personal")}
              className={`scope-tab ${taskTab === "personal" ? "scope-tab-active" : ""}`}
            >
              {taskTab === "personal" && <motion.span className="tab-indicator" layoutId="task-scope" initial={false} />}
              Мои задачи
              <span className="scope-tab-count">{scopeCounts.personal}</span>
            </button>
            <button
              type="button"
              onClick={() => setTaskTab("shared")}
              className={`scope-tab ${taskTab === "shared" ? "scope-tab-active" : ""}`}
            >
              {taskTab === "shared" && <motion.span className="tab-indicator" layoutId="task-scope" initial={false} />}
              Общие задачи смены
              <span className="scope-tab-count">{scopeCounts.shared}</span>
            </button>
          </div>
        ) : null}

        {/* Filters — без поиска (он наверху как отдельный sticky-блок).
            Тут остаются «Категория» и «Исполнитель» — нечастые фильтры.
            На desktop они в строке, на телефоне — в шторке за кнопкой
            «Фильтры»: два селекта во всю ширину и чипы съедали ~200px
            до первой задачи. */}
        {showFilterControls ? (
          isMobile ? (
            <div className="filters-mobile">
              <button
                type="button"
                className="filters-trigger"
                aria-haspopup="dialog"
                aria-expanded={isFiltersOpen}
                onClick={() => setIsFiltersOpen(true)}
              >
                <SlidersHorizontal className="w-4 h-4" />
                <span>Фильтры</span>
                {activeFilterCount > 0 ? (
                  <span className="filters-trigger-count" aria-label={`активно: ${activeFilterCount}`}>{activeFilterCount}</span>
                ) : null}
              </button>
              {activeFilterCount > 0 ? (
                <button type="button" className="filters-mobile-reset" onClick={resetFilterControls}>
                  <X className="w-3.5 h-3.5" />
                  Сбросить
                </button>
              ) : null}
            </div>
          ) : (
            <>
              {showFilterSelects && (
                <div className="filters-bar">
                  {categorySelect}
                  {locationSelect}
                  {userSelect}
                </div>
              )}
              {/* Quick filter chips — быстрые тумблеры поверх стандартных
                  фильтров. Скрываем когда задач слишком мало (меньше 4)
                  чтобы не плодить кнопки на пустом списке. */}
              {showChips ? (
                <div className="quick-chips">
                  {chipButtons}
                  {chipPhoto || chipBonus || chipJournal ? (
                    <button
                      type="button"
                      className="quick-chip quick-chip-reset"
                      onClick={() => {
                        setChipPhoto(false);
                        setChipBonus(false);
                        setChipJournal(false);
                      }}
                    >
                      <X className="w-3.5 h-3.5" />
                      <span>Сбросить</span>
                    </button>
                  ) : null}
                </div>
              ) : null}
            </>
          )
        ) : null}

        {/* Task List */}
        {filteredTasks.length === 0 ? (
          <div className="empty-state">
            <div className="empty-state-icon">
              {hasActiveFilters ? <Search className="w-8 h-8" /> : <Inbox className="w-8 h-8" />}
            </div>
            <h3 className="empty-state-title">
              {hasActiveFilters ? "Ничего не нашлось" : canManageTasks ? "Нет задач" : "Сегодня задач нет"}
            </h3>
            <p className="empty-state-text">
              {hasActiveFilters ? "Попробуйте другой запрос или сбросьте фильтры." : canManageTasks
                ? tasks.length === 0
                  ? "Начните с готового набора задач для вашей отрасли или создайте свою."
                  : "Создайте первую задачу для начала работы"
                : "Отдохни или загляни позже — задачи появляются по расписанию."}
            </p>
            {hasActiveFilters ? (
              <button type="button" onClick={resetFilters} className="empty-state-button ui-button"><X className="w-4 h-4" />Сбросить фильтры</button>
            ) : canManageTasks ? (
              <div className="empty-state-actions">
                {tasks.length === 0 ? (
                  <button
                    type="button"
                    onClick={() => { setTemplatesMounted(true); setIsTemplatesOpen(true); }}
                    className="empty-state-button"
                  >
                    <LayoutTemplate className="w-5 h-5" />
                    Начать с шаблона
                  </button>
                ) : null}
                <button
                  type="button"
                  onClick={() => setLocation("/tasks/new")}
                  className={tasks.length === 0 ? "empty-state-button-secondary" : "empty-state-button"}
                >
                  <Plus className="w-5 h-5" />
                  Создать задачу
                </button>
              </div>
            ) : (
              <button
                onClick={() => setLocation("/help")}
                className="empty-state-button-secondary"
              >
                <HelpCircle className="w-5 h-5" />
                Как пользоваться
              </button>
            )}
          </div>
        ) : (
          // Один общий GroupedTaskList — внутри секции «Активные»
          // он сам разделит на «Что сделать» и «На проверке»
          // (через prop isVerifyTask). Большие отдельные секции
          // были слишком перегружены — пользователь хотел просто
          // два под-блока с подзаголовками внутри одного списка.
          <GroupedTaskList
            activeTasks={filteredTasks.filter((t) => !t.isCompleted)}
            completedTasks={filteredTasks.filter(
              (t) =>
                Boolean(t.isCompleted) &&
                ((t as { claimedByWorkerId?: number | null }).claimedByWorkerId ?? null) === null
            )}
            claimedByOthersTasks={filteredTasks.filter(
              (t) =>
                Boolean(t.isCompleted) &&
                ((t as { claimedByWorkerId?: number | null }).claimedByWorkerId ?? null) !== null
            )}
            isAdmin={canManageTasks}
            simple={simple}
            groupByWorker={canManageTasks && groupByWorker}
            // Без фильтров в группировке видна вся команда, и новый сотрудник
            // без задач тоже; с фильтром — только те, у кого нашлось.
            allWorkerIds={hasActiveFilters ? undefined : users.map((u) => u.id)}
            onToggleGroupByWorker={() => setGroupByWorker((v) => !v)}
            getUserInitials={getUserInitials}
            getUserName={getUserName}
            getUserShortName={getUserShortName}
            getUserPosition={getUserPosition}
            onTaskClick={handleTaskClick}
            onToggleComplete={toggleTaskComplete}
            onEdit={(id) => setLocation(`/tasks/${id}/edit`)}
            onDuplicate={(task) => {
              setDuplicateTask(task);
              setIsDuplicateDialogOpen(true);
            }}
            onDelete={(id) => setTaskToDelete(tasks.find((t) => t.id === id) ?? null)}
            searchQuery={searchQuery}
            // isToVerify = verifier-summary || submitted-filler.
            // Active секция внутри GroupedTaskList разделит активные
            // задачи на «Что сделать» (filler todo) и «На проверке»
            // (verifier + submitted-filler) с маленькими подзаголовками.
            isVerifyTask={isToVerify}
            newIds={newIds}
            photoMatches={photoMatches}
          />
        )}

        {/* Footer — простой и информативный, чтобы у пользователя было
            понимание «программа живая, есть куда обратиться». */}
        <footer className="app-footer">
          <div className="app-footer-links">
            <a
              href="/help"
              className="app-footer-link"
              onClick={(e) => {
                e.preventDefault();
                setLocation("/help");
              }}
            >
              Помощь
            </a>
            <span className="app-footer-dot" aria-hidden="true" />
            <a
              href="/instructions"
              className="app-footer-link"
              onClick={(e) => {
                e.preventDefault();
                setLocation("/instructions");
              }}
            >
              Инструкция
            </a>
            <span className="app-footer-dot" aria-hidden="true" />
            <span>TasksFlow · 2026</span>
          </div>
        </footer>
      </main>

      {/* FAB-кнопки в Portal — иначе #root scroll-контейнер «прибивает»
          fixed-элементы к концу контента. См. Portal.tsx комментарий. */}
      <Portal>
        {/* Помощь у сотрудника — в меню и внизу страницы: плавающая «?»
            закрывала последнюю задачу. */}
        {/* FAB для admin/manager — spring entrance, pulse-glow,
            tap-springback. Один CTA-якорь для создания задачи.
            Руководитель сможет назначать только своим подчинённым
            (server-side scope-check на POST /api/tasks). */}
        {canManageTasks && filteredTasks.length > 0 && (
          <motion.button
            onClick={() => setLocation("/tasks/new")}
            className="fab-button"
            aria-label="Создать задачу"
            initial={reduced ? false : { scale: .9, opacity: 0 }}
            animate={{ scale: 1, opacity: 1 }}
            transition={reduced ? { duration: 0 } : { type: "spring", duration: .3, bounce: 0 }}
            whileHover={{ scale: 1.05 }}
            whileTap={{ scale: reduced ? 1 : .96 }}
          >
            <Plus className="w-7 h-7" />
          </motion.button>
        )}
      </Portal>

      {/* Dialogs */}
      {user && (
        <TaskViewDialog
          task={selectedTask}
          open={isTaskDialogOpen}
          onOpenChange={setIsTaskDialogOpen}
          onComplete={handleTaskComplete}
          canComplete={true}
          onTaskUpdate={handleTaskUpdate}
        />
      )}
      {journalTaskId !== null ? (
        <Suspense fallback={null}>
        <TaskFormFiller
          taskId={journalTaskId}
          open={journalTaskId !== null}
          onOpenChange={(v) => {
            if (!v) setJournalTaskId(null);
          }}
          onCompleted={() => {
            // Same key useTasks() subscribes to — was using wrong key
            // before, dashboard didn't refetch after journal submit
            // and task card stayed «не выполнено» visually.
            queryClient.invalidateQueries({ queryKey: [api.tasks.list.path] });
          }}
        />
        </Suspense>
      ) : null}

      {/* Монтируем при первом «Дублировать» и оставляем — для анимации закрытия. */}
      {canManageTasks && duplicateTask && (
        <Suspense fallback={null}>
          <DuplicateTaskDialog
            task={duplicateTask}
            open={isDuplicateDialogOpen}
            onOpenChange={setIsDuplicateDialogOpen}
          />
        </Suspense>
      )}

      <ConfirmDialog
        open={taskToDelete !== null}
        onOpenChange={(open) => { if (!open) setTaskToDelete(null); }}
        title="Удалить задачу?"
        description={taskToDelete ? <>«{taskToDelete.title}» пропадёт у исполнителя. Вернуть её будет нельзя.</> : null}
        confirmLabel="Удалить"
        destructive
        busy={deleteTask.isPending}
        onConfirm={() => {
          if (!taskToDelete) return;
          deleteTask.mutate(taskToDelete.id, {
            onSuccess: () => setTaskToDelete(null),
            onError: (err) => toast({
              title: "Не удалось удалить задачу",
              description: err instanceof Error ? err.message : "Попробуйте ещё раз",
              variant: "destructive",
            }),
          });
        }}
      />

      {canManageTasks && (
        <BroadcastDialog open={isBroadcastOpen} onOpenChange={setIsBroadcastOpen} users={notifiableUsers(users, permissions.access)} />
      )}
      {canManageTasks && templatesMounted ? (
        <Suspense fallback={null}>
          <TaskTemplatesDialog open={isTemplatesOpen} onOpenChange={setIsTemplatesOpen} />
        </Suspense>
      ) : null}

      {isMobile && showFilterControls ? (
        <Dialog open={isFiltersOpen} onOpenChange={setIsFiltersOpen}>
          <DialogContent className="filters-sheet" aria-describedby={undefined}>
            <DialogTitle className="text-lg font-semibold pr-8">Фильтры</DialogTitle>
            <div className="filters-sheet-body">
              {categorySelect ? <div className="filters-sheet-field"><span>Категория</span>{categorySelect}</div> : null}
              {locationSelect ? <div className="filters-sheet-field"><span>Точка</span>{locationSelect}</div> : null}
              {userSelect ? <div className="filters-sheet-field"><span>Исполнитель</span>{userSelect}</div> : null}
              {showChips ? (
                <div className="filters-sheet-field">
                  <span>Показать только</span>
                  <div className="quick-chips">{chipButtons}</div>
                </div>
              ) : null}
            </div>
            <div className="filters-sheet-actions">
              <Button type="button" variant="outline" onClick={resetFilterControls} disabled={activeFilterCount === 0}>
                Сбросить
              </Button>
              <Button type="button" onClick={() => setIsFiltersOpen(false)}>
                Показать {filteredTasks.length} {plural(filteredTasks.length, "задачу", "задачи", "задач")}
              </Button>
            </div>
          </DialogContent>
        </Dialog>
      ) : null}

      {/* Streak achievement modal — открывается один раз при достижении
          milestone (7/14/30/60/100/200 дней). Показ воркеру независимо
          от наличия задач сегодня. */}

      {/* Onboarding tour — 4 шага для впервые-залогиненного воркера.
          После dismiss флаг tf_onboarded_v1=true в localStorage,
          повторно не показывается. Можно вернуть через /help (там
          вся та же информация). */}
      {!canManageTasks ? <OnboardingTour /> : null}

      {/* Bonus Info Dialog */}
      <Dialog open={isBonusInfoOpen} onOpenChange={setIsBonusInfoOpen}>
        <DialogContent className="bonus-info-dialog">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-3 text-xl">
              <div className="w-12 h-12 rounded-2xl bg-gradient-to-br from-yellow-400 to-orange-500 flex items-center justify-center shadow-lg">
                <Gift className="w-6 h-6 text-white" />
              </div>
              Дополнительная премия
            </DialogTitle>
            <DialogDescription className="sr-only">Как начисляется и выплачивается премия за задачи</DialogDescription>
          </DialogHeader>
          <div className="space-y-4 pt-2">
            <div className="flex items-start gap-3 p-4 bg-gradient-to-r from-primary/5 to-primary/10 rounded-2xl">
              <CalendarCheck className="w-5 h-5 text-primary mt-0.5 flex-shrink-0" />
              <p className="text-sm text-foreground/80">
                Премия выплачивается <strong className="text-foreground">2 раза в месяц</strong> — 1 и 16 числа каждого месяца.
              </p>
            </div>
            <div className="flex items-start gap-3 p-4 bg-gradient-to-r from-green-500/5 to-green-500/10 rounded-2xl">
              <MessageCircle className="w-5 h-5 text-green-600 mt-0.5 flex-shrink-0" />
              <p className="text-sm text-foreground/80">
                По всем вопросам обращайтесь к <strong className="text-foreground">руководителю или заведующему</strong>.
              </p>
            </div>
            <div className="pt-2 flex justify-center">
              <div className="inline-flex items-center gap-2 px-5 py-3 bg-gradient-to-r from-yellow-400/20 to-orange-500/20 rounded-2xl border border-yellow-400/30">
                <Coins className="w-6 h-6 text-yellow-500" />
                <span className="text-2xl font-bold text-foreground">{(user as any)?.bonusBalance || 0} ₽</span>
              </div>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function DashboardMenu({ mobile, open, onOpenChange, children }: {
  mobile: boolean; open: boolean; onOpenChange: (open: boolean) => void; children: React.ReactNode;
}) {
  if (!mobile) return open ? <div className="dropdown-menu">{children}</div> : null;
  return <Dialog open={open} onOpenChange={onOpenChange}>
    <DialogContent className="mobile-menu p-4" aria-describedby={undefined}
      onCloseAutoFocus={(event) => {
        event.preventDefault();
        document.querySelector<HTMLButtonElement>('button[aria-label="Меню"]')?.focus();
      }}>
      <DialogTitle className="px-3 pr-12 pb-2 text-lg">Меню</DialogTitle>
      <div>{children}</div>
    </DialogContent>
  </Dialog>;
}
