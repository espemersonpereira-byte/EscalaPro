import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AbsenceRecord,
  ACCESS_ROLE_LABELS,
  Employee,
  EscalaProState,
  ExtractedScheduleRow,
  NATIVE_HOSPITAL_ROLES,
  NavigationContext,
  REGIME_LABELS,
  ScheduleCellData,
  ScheduleCycleSlot,
  SchedulePeriodViewMode,
  ScheduleRegime,
  SHIFT_STATUS_META,
  ShiftStatus,
} from '../types';
import {
  buildFortnightCycleSlots,
  computeHoursDiffBetweenTimes,
  computeRegimeShiftForDay,
  detectScheduleConflicts,
  formatDecimalHoursPtBr,
  formatHourBankBalance,
  formatIsoDate,
  getDaysInMonth,
  getNextYearMonth,
  getYearMonthKey,
  matchEmployeeByName,
  parseEmployeeWorkHours,
  ScheduleConflictItem,
} from '../services/storageService';
import {
  AlertCircle,
  AlertTriangle,
  ArrowLeftRight,
  Calendar,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clock,
  Copy,
  Download,
  FileUp,
  Filter,
  History,
  LayoutGrid,
  Loader2,
  Maximize2,
  Minimize2,
  Printer,
  Search,
  Sparkles,
  Table2,
  UserPlus,
  X,
} from 'lucide-react';

interface ScheduleImportCandidate {
  id: string;
  selected: boolean;
  rawName: string;
  matchedEmployeeId: string; // ID de colaborador existente ou '__CREATE_NEW__'
  role: string;
  unitId: string;
  shift: 'Diurno' | 'Noturno';
  regime: ScheduleRegime;
  workHours: string;
  dayShifts: Record<string, ShiftStatus>; // Chave: shortDateLabel ("16/11", "01/12", etc.)
}

const VALID_IMPORT_SHIFT_ORDER: ShiftStatus[] = ['D', 'N', 'F', 'BH', 'FE', 'AT', 'FA', 'TR'];

interface SchedulePageProps {
  state: EscalaProState;
  navContext: NavigationContext;
  onUpdateNav: (updates: Partial<NavigationContext>) => void;
  onGenerateAutoSchedule: (year: number, monthIndex0: number) => void;
  onUpdateScheduleCell: (
    year: number,
    monthIndex0: number,
    employeeId: string,
    day: number,
    cellData: ScheduleCellData,
    extraOptions?: {
      swapPartnerId?: string;
      swapReturnDate?: string;
      extraHoursDelta?: number;
      historyRecord?: AbsenceRecord;
    }
  ) => void;
  onApplyImportedSchedule: (
    items: {
      employeeId?: string;
      newEmployee?: Employee;
      updatedRegime?: ScheduleRegime;
      updatedShift?: 'Diurno' | 'Noturno';
      updatedWorkHours?: string;
      hourBankDelta?: number;
      cells: { ymKey: string; day: number; status: ShiftStatus; note?: string }[];
    }[]
  ) => void;
  onOpenEmployeeModal: (employeeId: string) => void;
}

const MONTH_NAMES = [
  'Janeiro',
  'Fevereiro',
  'Março',
  'Abril',
  'Maio',
  'Junho',
  'Julho',
  'Agosto',
  'Setembro',
  'Outubro',
  'Novembro',
  'Dezembro',
];

const MONTH_SHORT = [
  'Jan',
  'Fev',
  'Mar',
  'Abr',
  'Mai',
  'Jun',
  'Jul',
  'Ago',
  'Set',
  'Out',
  'Nov',
  'Dez',
];

const WEEKDAY_SHORT = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];
const WEEKDAY_LETTER = ['D', 'S', 'T', 'Q', 'Q', 'S', 'S'];

function inferDefaultShiftHours(emp: Employee): number {
  const match = emp.workHours?.match(/(\d{1,2}):(\d{2})\s*(?:às|a|-)\s*(\d{1,2}):(\d{2})/i);
  if (match) {
    const startMin = Number(match[1]) * 60 + Number(match[2]);
    let endMin = Number(match[3]) * 60 + Number(match[4]);
    if (endMin <= startMin) endMin += 24 * 60;
    const diffHours = Math.round((endMin - startMin) / 60);
    if (diffHours >= 4 && diffHours <= 24) {
      if (diffHours === 9 && emp.regime === '5x2') return 8;
      return diffHours;
    }
  }
  return emp.regime === '12x36_ODD' || emp.regime === '12x36_EVEN' ? 12 : 8;
}

const NAME_CONNECTORS = new Set(['de', 'da', 'do', 'dos', 'das', 'e']);

function toCleanNameWord(word: string): string {
  if (!word) return '';
  const isAllCaps = word.length > 1 && word === word.toUpperCase();
  if (isAllCaps) {
    return word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
  }
  return word;
}

function formatShortEmployeeName(fullName: string): string {
  const parts = fullName.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '';
  if (parts.length === 1) return toCleanNameWord(parts[0]);

  const first = toCleanNameWord(parts[0]);
  // Escolhe o segundo nome significativo (pula conectores como "de", "da", "dos")
  const secondIdx = parts.findIndex((p, idx) => idx > 0 && !NAME_CONNECTORS.has(p.toLowerCase()));
  const second = secondIdx > 0 ? toCleanNameWord(parts[secondIdx]) : toCleanNameWord(parts[1]);
  return `${first} ${second}`;
}

function countSavedCellsInSlots(
  schedules: EscalaProState['schedules'],
  slots: ScheduleCycleSlot[]
): number {
  let count = 0;
  for (const slot of slots) {
    const monthBucket = schedules[slot.ymKey];
    if (!monthBucket) continue;
    for (const empId of Object.keys(monthBucket)) {
      if (monthBucket[empId]?.[slot.day]) {
        count += 1;
      }
    }
  }
  return count;
}

function resolveInitialScheduleCycle(
  schedules: EscalaProState['schedules'],
  now: Date
): { year: number; month0: number; mode: SchedulePeriodViewMode } {
  const curYear = now.getFullYear();
  const curMonth0 = now.getMonth();
  const todayDay = now.getDate();

  // O ciclo quinzenal (16..fim + 01..15) que CONTÉM a data de hoje:
  // - Dias 01 a 15 pertencem ao ciclo iniciado no dia 16 do MÊS ANTERIOR
  // - Dias 16 a 31 pertencem ao ciclo iniciado no dia 16 do MÊS ATUAL
  const activeCycleYear = todayDay <= 15 && curMonth0 === 0 ? curYear - 1 : curYear;
  const activeCycleMonth0 =
    todayDay <= 15 ? (curMonth0 === 0 ? 11 : curMonth0 - 1) : curMonth0;

  // 1. Se o ciclo que contém HOJE já tem escala lançada/importada, abre exatamente nele
  const activeCycleSlots = buildFortnightCycleSlots(
    activeCycleYear,
    activeCycleMonth0,
    'CYCLE_16_15_FULL'
  );
  const activeCycleCount = countSavedCellsInSlots(schedules, activeCycleSlots);

  // Verifica também se existe escala de Mês Inteiro (01..31) importada no mês atual sem dados na 2ª quinzena do mês anterior
  if (todayDay <= 15) {
    const prevPartSlots = buildFortnightCycleSlots(
      activeCycleYear,
      activeCycleMonth0,
      'FORTNIGHT_16_END'
    );
    const curMonthSlots = buildFortnightCycleSlots(curYear, curMonth0, 'CALENDAR_MONTH');
    const curMonthSecondHalfSlots = buildFortnightCycleSlots(
      curYear,
      curMonth0,
      'FORTNIGHT_16_END'
    );
    const prevPartCount = countSavedCellsInSlots(schedules, prevPartSlots);
    const curMonthCount = countSavedCellsInSlots(schedules, curMonthSlots);
    const curMonthSecondHalfCount = countSavedCellsInSlots(schedules, curMonthSecondHalfSlots);

    if (prevPartCount === 0 && curMonthCount > 0 && curMonthSecondHalfCount > 0) {
      return { year: curYear, month0: curMonth0, mode: 'CALENDAR_MONTH' };
    }
  }

  if (activeCycleCount > 0) {
    return { year: activeCycleYear, month0: activeCycleMonth0, mode: 'CYCLE_16_15_FULL' };
  }

  // 2. Se o mês atual (16/mês atual a 15/próximo) já tem escala lançada/importada
  const curCycleSlots = buildFortnightCycleSlots(curYear, curMonth0, 'CYCLE_16_15_FULL');
  if (countSavedCellsInSlots(schedules, curCycleSlots) > 0) {
    return { year: curYear, month0: curMonth0, mode: 'CYCLE_16_15_FULL' };
  }

  // 3. Procura se existe alguma outra escala importada/salva (ex: PDF) e escolhe a mais próxima de hoje
  const nonEmptyYmKeys = Object.keys(schedules).filter((ymKey) => {
    const bucket = schedules[ymKey];
    if (!bucket) return false;
    return Object.values(bucket).some((empDays) => empDays && Object.keys(empDays).length > 0);
  });

  if (nonEmptyYmKeys.length > 0) {
    const todayIndex = curYear * 12 + curMonth0;
    let bestCandidate: { year: number; month0: number; mode: SchedulePeriodViewMode; dist: number } | null =
      null;

    for (const ymKey of nonEmptyYmKeys) {
      const [yStr, mStr] = ymKey.split('-');
      const y = Number(yStr);
      const m0 = Number(mStr) - 1;
      if (!Number.isFinite(y) || !Number.isFinite(m0) || m0 < 0 || m0 > 11) continue;

      const bucket = schedules[ymKey];
      let hasFirstHalf = false;
      let hasSecondHalf = false;
      for (const empDays of Object.values(bucket)) {
        if (!empDays) continue;
        for (const dayStr of Object.keys(empDays)) {
          const d = Number(dayStr);
          if (d >= 1 && d <= 15) hasFirstHalf = true;
          if (d >= 16) hasSecondHalf = true;
        }
      }

      // Se só tem dias 01..15 neste mês, pertence ao ciclo iniciado no mês anterior
      let targetYear = y;
      let targetMonth0 = m0;
      let targetMode: SchedulePeriodViewMode = 'CYCLE_16_15_FULL';
      if (hasFirstHalf && !hasSecondHalf) {
        targetYear = m0 === 0 ? y - 1 : y;
        targetMonth0 = m0 === 0 ? 11 : m0 - 1;
      } else if (hasFirstHalf && hasSecondHalf) {
        const prevY = m0 === 0 ? y - 1 : y;
        const prevM0 = m0 === 0 ? 11 : m0 - 1;
        const prevHasSecondHalf =
          countSavedCellsInSlots(
            schedules,
            buildFortnightCycleSlots(prevY, prevM0, 'FORTNIGHT_16_END')
          ) > 0;
        if (!prevHasSecondHalf) {
          targetMode = 'CALENDAR_MONTH';
        }
      }

      const dist = Math.abs(targetYear * 12 + targetMonth0 - todayIndex);
      if (!bestCandidate || dist < bestCandidate.dist) {
        bestCandidate = { year: targetYear, month0: targetMonth0, mode: targetMode, dist };
      }
    }

    if (bestCandidate) {
      return {
        year: bestCandidate.year,
        month0: bestCandidate.month0,
        mode: bestCandidate.mode,
      };
    }
  }

  // 4. Fallback padrão: sempre o ciclo quinzenal que contém o dia de HOJE
  return { year: activeCycleYear, month0: activeCycleMonth0, mode: 'CYCLE_16_15_FULL' };
}

export const SchedulePage: React.FC<SchedulePageProps> = ({
  state,
  navContext,
  onUpdateNav,
  onGenerateAutoSchedule,
  onUpdateScheduleCell,
  onApplyImportedSchedule,
  onOpenEmployeeModal,
}) => {
  const now = new Date();
  const initialCycle = useMemo(
    () => resolveInitialScheduleCycle(state.schedules, new Date()),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );
  const [selectedYear, setSelectedYear] = useState<number>(initialCycle.year);
  const [selectedMonth0, setSelectedMonth0] = useState<number>(initialCycle.month0);
  // Padrão: Escala Quinzenal Completa (16 do mês inicial até 15 do mês seguinte, ex: 16/11 a 30/11 e 01/12 a 15/12)
  const [periodViewMode, setPeriodViewMode] = useState<SchedulePeriodViewMode>(
    initialCycle.mode
  );
  const hasManualPeriodChangeRef = useRef<boolean>(false);
  const gridScrollContainerRef = useRef<HTMLDivElement | null>(null);

  // Caso os dados da nuvem cheguem após o primeiro render e o usuário ainda não tenha trocado de mês manualmente,
  // sincroniza automaticamente para o ciclo real do mês atual / escala importada.
  const schedulesKeysSignature = useMemo(
    () => Object.keys(state.schedules).sort().join(','),
    [state.schedules]
  );
  useEffect(() => {
    if (hasManualPeriodChangeRef.current || !schedulesKeysSignature) return;
    const resolved = resolveInitialScheduleCycle(state.schedules, new Date());
    setSelectedYear(resolved.year);
    setSelectedMonth0(resolved.month0);
    setPeriodViewMode(resolved.mode);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [schedulesKeysSignature]);

  // Modal de edição rápida da célula da escala (agora ciente do ano, mês e dia exato do slot quinzenal)
  const [editingCell, setEditingCell] = useState<{
    employee: Employee;
    slot: ScheduleCycleSlot;
    currentCell: ScheduleCellData;
  } | null>(null);

  const [modalTab, setModalTab] = useState<'STATUS' | 'PERMUTA' | 'HORA_EXTRA'>('STATUS');
  const [cellStatus, setCellStatus] = useState<ShiftStatus>('D');
  const [cellUnitId, setCellUnitId] = useState<string>('');
  const [cellNote, setCellNote] = useState<string>('');
  const [swapPartnerId, setSwapPartnerId] = useState<string>('');
  const [swapReturnDate, setSwapReturnDate] = useState<string>('');
  const [extraHoursInput, setExtraHoursInput] = useState<number>(2);
  const [bhDeductHoursInput, setBhDeductHoursInput] = useState<number>(12);
  const [hourTabMode, setHourTabMode] = useState<
    'CREDITO' | 'DECLARACAO_HORAS' | 'ATRASO_BH' | 'DESCONTO_BH'
  >('CREDITO');
  const [cellPlannedStart, setCellPlannedStart] = useState<string>('07:00');
  const [cellPlannedEnd, setCellPlannedEnd] = useState<string>('19:00');
  const [cellActualStart, setCellActualStart] = useState<string>('09:00');
  const [cellActualEnd, setCellActualEnd] = useState<string>('21:00');
  const [cellDeclarationDelivered, setCellDeclarationDelivered] = useState<boolean>(true);
  const [cellLateOrEarlyMode, setCellLateOrEarlyMode] = useState<
    'ENTROU_MAIS_TARDE' | 'SAIU_MAIS_CEDO'
  >('ENTROU_MAIS_TARDE');

  // Modal de Radar de Cobertura Mínima (sugere folguistas para cobrir um dia com déficit)
  const [coverageSlotModal, setCoverageSlotModal] = useState<ScheduleCycleSlot | null>(null);

  // Modal de Importação Direta de Escala (Arquivo Excel, Word, PDF ou Foto)
  const [isImportModalOpen, setIsImportModalOpen] = useState<boolean>(false);
  const [isAnalyzingScheduleFile, setIsAnalyzingScheduleFile] = useState<boolean>(false);
  const [importError, setImportError] = useState<string | null>(null);
  const [importedFileName, setImportedFileName] = useState<string | null>(null);
  const [importCandidates, setImportCandidates] = useState<ScheduleImportCandidate[]>([]);
  const [deductBhOnImport, setDeductBhOnImport] = useState<boolean>(false);

  // Feedback de cópia do resumo para WhatsApp
  const [whatsappFeedback, setWhatsappFeedback] = useState<string | null>(null);
  const [autoGenBanner, setAutoGenBanner] = useState<string | null>(null);

  // Novos controles profissionais: Grade Compacta tipo Excel, Visualização Mobile Dedicada (Por Dia / Por Funcionário), Busca, Conflitos e Histórico de Alterações
  const [isExcelCompactMode, setIsExcelCompactMode] = useState<boolean>(false);
  const [mobileScheduleView, setMobileScheduleView] = useState<'GRID' | 'CARDS'>(() =>
    typeof window !== 'undefined' && window.innerWidth < 768 ? 'CARDS' : 'GRID'
  );
  const [mobileCardSubMode, setMobileCardSubMode] = useState<'POR_DIA' | 'POR_FUNCIONARIO'>('POR_DIA');
  const [selectedMobileSlotIso, setSelectedMobileSlotIso] = useState<string>('');
  const [employeeSearchTerm, setEmployeeSearchTerm] = useState<string>('');
  const [isConflictModalOpen, setIsConflictModalOpen] = useState<boolean>(false);
  const [isAuditHistoryModalOpen, setIsAuditHistoryModalOpen] = useState<boolean>(false);
  const [auditSearchFilter, setAuditSearchFilter] = useState<string>('');
  const [isActionsMenuOpen, setIsActionsMenuOpen] = useState<boolean>(false);
  const [isFilterDrawerOpen, setIsFilterDrawerOpen] = useState<boolean>(false);
  const [isFullScreenGrid, setIsFullScreenGrid] = useState<boolean>(false);

  useEffect(() => {
    if (!isFullScreenGrid) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (
        e.key === 'Escape' &&
        !editingCell &&
        !coverageSlotModal &&
        !isImportModalOpen &&
        !isConflictModalOpen &&
        !isAuditHistoryModalOpen &&
        !isFilterDrawerOpen
      ) {
        setIsFullScreenGrid(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [
    isFullScreenGrid,
    editingCell,
    coverageSlotModal,
    isImportModalOpen,
    isConflictModalOpen,
    isAuditHistoryModalOpen,
    isFilterDrawerOpen,
  ]);

  const activeFilterCount = useMemo(() => {
    let count = 0;
    if (navContext.selectedUnitFilter !== 'TODAS') count++;
    if (navContext.selectedShiftFilter !== 'TODOS') count++;
    if (navContext.selectedRoleFilter !== 'TODAS') count++;
    if (navContext.onlyUncoveredDaysInSchedule) count++;
    if (periodViewMode !== 'CYCLE_16_15_FULL') count++;
    return count;
  }, [
    navContext.selectedUnitFilter,
    navContext.selectedShiftFilter,
    navContext.selectedRoleFilter,
    navContext.onlyUncoveredDaysInSchedule,
    periodViewMode,
  ]);

  const nextYm = useMemo(
    () => getNextYearMonth(selectedYear, selectedMonth0),
    [selectedYear, selectedMonth0]
  );

  const startDaysInMonth = getDaysInMonth(selectedYear, selectedMonth0);
  const startMonthNumStr = String(selectedMonth0 + 1).padStart(2, '0');
  const nextMonthNumStr = String(nextYm.monthIndex0 + 1).padStart(2, '0');

  const fortnight1RangeLabel = `16/${startMonthNumStr} a ${startDaysInMonth}/${startMonthNumStr}`;
  const fortnight2RangeLabel = `01/${nextMonthNumStr} a 15/${nextMonthNumStr}`;
  const fullCycleRangeLabel = `${fortnight1RangeLabel} e ${fortnight2RangeLabel}`;

  const allCycleSlots = useMemo(
    () => buildFortnightCycleSlots(selectedYear, selectedMonth0, periodViewMode),
    [selectedYear, selectedMonth0, periodViewMode]
  );

  // Todos os slots da quinzena completa (16..fim + 01..15) para importação de arquivo completo
  const fullFortnightSlots = useMemo(
    () => buildFortnightCycleSlots(selectedYear, selectedMonth0, 'CYCLE_16_15_FULL'),
    [selectedYear, selectedMonth0]
  );

  const allRoles = useMemo(() => {
    return Array.from(new Set([...NATIVE_HOSPITAL_ROLES, ...state.customRoles]));
  }, [state.customRoles]);

  // Obtém célula efetiva de um colaborador em um slot (dia/mês/ano)
  const getCellForEmployeeSlot = (
    emp: Employee,
    slot: ScheduleCycleSlot
  ): ScheduleCellData => {
    const saved = state.schedules[slot.ymKey]?.[emp.id]?.[slot.day];
    if (saved) return saved;
    return {
      status: computeRegimeShiftForDay(emp, slot.year, slot.monthIndex0, slot.day),
    };
  };

  // Colaboradores filtrados pelos seletores superiores + busca por nome/matrícula
  const filteredEmployees = useMemo(() => {
    const q = employeeSearchTerm.trim().toLowerCase();
    return state.employees.filter((emp) => {
      if (!emp.active) return false;
      if (
        navContext.selectedUnitFilter !== 'TODAS' &&
        emp.unitId !== navContext.selectedUnitFilter
      ) {
        return false;
      }
      if (
        navContext.selectedShiftFilter !== 'TODOS' &&
        emp.defaultShift !== navContext.selectedShiftFilter
      ) {
        return false;
      }
      if (
        navContext.selectedRoleFilter !== 'TODAS' &&
        emp.role !== navContext.selectedRoleFilter
      ) {
        return false;
      }
      if (
        q &&
        !emp.name.toLowerCase().includes(q) &&
        !(emp.registrationNumber || '').toLowerCase().includes(q) &&
        !emp.role.toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [
    state.employees,
    navContext.selectedUnitFilter,
    navContext.selectedShiftFilter,
    navContext.selectedRoleFilter,
    employeeSearchTerm,
  ]);

  // Detecção automática de Conflitos de Horários e Sobreposição de Plantões
  const scheduleConflicts = useMemo(
    () => detectScheduleConflicts(filteredEmployees, state.schedules, allCycleSlots),
    [filteredEmployees, state.schedules, allCycleSlots]
  );

  const conflictByEmpDateMap = useMemo(() => {
    const map = new Map<string, ScheduleConflictItem>();
    for (const c of scheduleConflicts) {
      map.set(`${c.employeeId}_${c.dateIso}`, c);
    }
    return map;
  }, [scheduleConflicts]);

  // Radar de Cobertura Mínima por data ISO do ciclo quinzenal
  const dailyCoverageMap = useMemo(() => {
    const relevantUnits =
      navContext.selectedUnitFilter === 'TODAS'
        ? state.units
        : state.units.filter((u) => u.id === navContext.selectedUnitFilter);

    const map: Record<
      string,
      { scheduledCount: number; minRequired: number; hasDeficit: boolean }
    > = {};

    const activeAllEmployees = state.employees.filter((e) => e.active);

    for (const slot of allCycleSlots) {
      const slotDow = new Date(slot.year, slot.monthIndex0, slot.day).getDay();
      const isWeekend = slotDow === 0 || slotDow === 6;

      const minRequiredForSlot = relevantUnits.reduce((acc, u) => {
        const uBaseEmps = activeAllEmployees.filter((e) => e.unitId === u.id);
        const uIsSegSex =
          u.shiftMode === 'SEG_SEX' ||
          (uBaseEmps.length > 0 && uBaseEmps.every((e) => e.regime === '5x2'));

        if (uIsSegSex && isWeekend) {
          return acc;
        }

        const nonWorking5x2InUnit = uBaseEmps.filter((e) => {
          if (e.regime !== '5x2') return false;
          const cell = getCellForEmployeeSlot(e, slot);
          const effUnit =
            cell.unitOverrideId && state.units.some((unit) => unit.id === cell.unitOverrideId)
              ? cell.unitOverrideId
              : e.unitId;
          if (effUnit !== u.id) return true;
          return cell.status === 'F' || cell.status === 'BH' || cell.status === 'FE';
        }).length;

        let req = 0;
        if (navContext.selectedShiftFilter !== 'Noturno' && u.shiftMode !== 'NOTURNO') {
          req += Math.max(0, u.minStaffDay - nonWorking5x2InUnit);
        }
        if (
          navContext.selectedShiftFilter !== 'Diurno' &&
          u.shiftMode !== 'DIURNO' &&
          u.shiftMode !== 'SEG_SEX' &&
          !uIsSegSex
        ) {
          req += u.minStaffNight;
        }
        return acc + req;
      }, 0);

      let scheduledCount = 0;
      const poolForCoverage =
        navContext.selectedUnitFilter === 'TODAS'
          ? filteredEmployees
          : state.employees.filter((emp) => {
              if (!emp.active) return false;
              if (
                navContext.selectedShiftFilter !== 'TODOS' &&
                emp.defaultShift !== navContext.selectedShiftFilter
              ) {
                return false;
              }
              if (
                navContext.selectedRoleFilter !== 'TODAS' &&
                emp.role !== navContext.selectedRoleFilter
              ) {
                return false;
              }
              const cell = getCellForEmployeeSlot(emp, slot);
              const effUnit =
                cell.unitOverrideId && state.units.some((u) => u.id === cell.unitOverrideId)
                  ? cell.unitOverrideId
                  : emp.unitId;
              return effUnit === navContext.selectedUnitFilter;
            });

      for (const emp of poolForCoverage) {
        const cell = getCellForEmployeeSlot(emp, slot);
        if (cell.status === 'D' || cell.status === 'N' || cell.status === 'TR') {
          scheduledCount++;
        }
      }
      map[slot.isoDate] = {
        scheduledCount,
        minRequired: minRequiredForSlot,
        hasDeficit: scheduledCount < minRequiredForSlot,
      };
    }

    return map;
  }, [
    allCycleSlots,
    filteredEmployees,
    state.employees,
    navContext.selectedUnitFilter,
    navContext.selectedShiftFilter,
    navContext.selectedRoleFilter,
    state.units,
    state.schedules,
  ]);

  const visibleSlots = useMemo(() => {
    if (!navContext.onlyUncoveredDaysInSchedule) return allCycleSlots;
    return allCycleSlots.filter((slot) => dailyCoverageMap[slot.isoDate]?.hasDeficit);
  }, [allCycleSlots, navContext.onlyUncoveredDaysInSchedule, dailyCoverageMap]);

  const part1VisibleCount = useMemo(
    () => visibleSlots.filter((s) => s.fortnightPart === 1).length,
    [visibleSlots]
  );
  const part2VisibleCount = useMemo(
    () => visibleSlots.filter((s) => s.fortnightPart === 2).length,
    [visibleSlots]
  );

  const todaySlotIndex = useMemo(() => {
    const t = new Date();
    return visibleSlots.findIndex(
      (s) =>
        s.year === t.getFullYear() &&
        s.monthIndex0 === t.getMonth() &&
        s.day === t.getDate()
    );
  }, [visibleSlots]);

  const secondFortnightStartIndex = useMemo(
    () => visibleSlots.findIndex((s) => s.fortnightPart === 2),
    [visibleSlots]
  );

  const scrollMobileGridToIndex = (slotIdx: number, smooth = true) => {
    const el = gridScrollContainerRef.current;
    if (!el || typeof window === 'undefined' || window.innerWidth >= 768) return;
    const MOBILE_DAY_COL_PX = 34;
    // Mostra 1 dia antes do alvo para contexto visual sem cortar
    const targetLeft = Math.max(0, (slotIdx - 1) * MOBILE_DAY_COL_PX);
    el.scrollTo({ left: targetLeft, behavior: smooth ? 'smooth' : 'auto' });
  };

  useEffect(() => {
    if (mobileScheduleView !== 'GRID') return;
    if (typeof window === 'undefined' || window.innerWidth >= 768) return;
    const timer = window.setTimeout(() => {
      if (todaySlotIndex >= 0) {
        scrollMobileGridToIndex(todaySlotIndex, false);
      } else {
        gridScrollContainerRef.current?.scrollTo({ left: 0, behavior: 'auto' });
      }
    }, 40);
    return () => window.clearTimeout(timer);
  }, [mobileScheduleView, selectedYear, selectedMonth0, periodViewMode, todaySlotIndex]);

  const handlePrevCycle = () => {
    if (selectedMonth0 === 0) {
      setSelectedMonth0(11);
      setSelectedYear((y) => y - 1);
    } else {
      setSelectedMonth0((m) => m - 1);
    }
  };

  const handleNextCycle = () => {
    if (selectedMonth0 === 11) {
      setSelectedMonth0(0);
      setSelectedYear((y) => y + 1);
    } else {
      setSelectedMonth0((m) => m + 1);
    }
  };

  const openCellEditor = (emp: Employee, slot: ScheduleCycleSlot) => {
    const cell = getCellForEmployeeSlot(emp, slot);
    setEditingCell({ employee: emp, slot, currentCell: cell });
    setModalTab('STATUS');
    setCellStatus(cell.status);
    setCellUnitId(
      cell.unitOverrideId && state.units.some((u) => u.id === cell.unitOverrideId)
        ? cell.unitOverrideId
        : emp.unitId
    );
    setCellNote(cell.note || '');
    const potentialPartners = state.employees.filter(
      (e) => e.active && e.id !== emp.id
    );
    setSwapPartnerId(cell.swapWithEmployeeId || potentialPartners[0]?.id || '');

    const nextDateObj = new Date(slot.year, slot.monthIndex0, slot.day + 1);
    setSwapReturnDate(
      cell.swapReturnDate ||
        formatIsoDate(
          nextDateObj.getFullYear(),
          nextDateObj.getMonth(),
          nextDateObj.getDate()
        )
    );
    const { plannedStart, plannedEnd } = parseEmployeeWorkHours(
      emp.workHours,
      emp.defaultShift
    );
    const addH = (base: string, delta: number) => {
      const [h, m] = base.split(':').map(Number);
      const totalM = ((h || 0) * 60 + (m || 0) + Math.round(delta * 60) + 24 * 60) % (24 * 60);
      return `${String(Math.floor(totalM / 60)).padStart(2, '0')}:${String(totalM % 60).padStart(
        2,
        '0'
      )}`;
    };

    setCellPlannedStart(cell.plannedStartTime || plannedStart);
    setCellPlannedEnd(cell.plannedEndTime || plannedEnd);
    setCellActualStart(cell.actualStartTime || addH(plannedStart, 2));
    setCellActualEnd(cell.actualEndTime || addH(plannedEnd, 2));
    setCellDeclarationDelivered(cell.declarationDelivered ?? true);
    setCellLateOrEarlyMode(
      cell.timeTrackingSubType === 'SAIU_MAIS_CEDO_DECLARACAO' ||
        cell.timeTrackingSubType === 'SAIDA_ANTECIPADA_BH'
        ? 'SAIU_MAIS_CEDO'
        : 'ENTROU_MAIS_TARDE'
    );

    setExtraHoursInput(
      cell.extraHours && cell.extraHours !== 0
        ? Math.abs(cell.extraHours)
        : cell.abonedHours && cell.abonedHours > 0
        ? cell.abonedHours
        : 2
    );
    const defaultDeduct =
      cell.status === 'BH' && cell.extraHours && cell.extraHours < 0
        ? Math.abs(cell.extraHours)
        : inferDefaultShiftHours(emp);
    setBhDeductHoursInput(defaultDeduct);
    setHourTabMode(
      cell.status === 'BH'
        ? 'DESCONTO_BH'
        : cell.timeTrackingSubType === 'ENTROU_MAIS_TARDE_DECLARACAO' ||
          cell.timeTrackingSubType === 'SAIU_MAIS_CEDO_DECLARACAO' ||
          (cell.abonedHours && cell.abonedHours > 0)
        ? 'DECLARACAO_HORAS'
        : cell.timeTrackingSubType === 'ATRASO_DESCONTO_BH' ||
          cell.timeTrackingSubType === 'SAIDA_ANTECIPADA_BH' ||
          (cell.extraHours && cell.extraHours < 0)
        ? 'ATRASO_BH'
        : 'CREDITO'
    );
  };

  const handleSaveCellAction = (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingCell) return;

    const { employee, slot, currentCell } = editingCell;
    const dateIso = slot.isoDate;
    const prevBhDelta =
      currentCell.status === 'BH' && (currentCell.extraHours || 0) < 0
        ? Number(currentCell.extraHours)
        : 0;

    if (modalTab === 'STATUS') {
      if (cellStatus === 'BH') {
        const deduct = Math.max(
          0.5,
          Math.min(24, Number(bhDeductHoursInput) || inferDefaultShiftHours(employee))
        );
        const newBhDelta = -deduct;
        const netDelta = Math.round((newBhDelta - prevBhDelta) * 100) / 100;
        const effectiveNote =
          cellNote.trim() ||
          `Folga BH concedida na escala (-${deduct}h do Banco de Horas em ${slot.shortDateLabel})`;

        const shouldCreateHistory =
          currentCell.status !== 'BH' || prevBhDelta !== newBhDelta;

        const historyRecord: AbsenceRecord | undefined = shouldCreateHistory
          ? {
              id: `bh-day-${Date.now()}`,
              employeeId: employee.id,
              type: 'BANCO_HORAS',
              startDate: dateIso,
              endDate: dateIso,
              daysCount: 1,
              shift: employee.defaultShift,
              extraHours: newBhDelta,
              reason: effectiveNote,
              createdAt: new Date().toISOString(),
            }
          : undefined;

        onUpdateScheduleCell(
          slot.year,
          slot.monthIndex0,
          employee.id,
          slot.day,
          {
            status: 'BH',
            extraHours: newBhDelta,
            unitOverrideId: cellUnitId && cellUnitId !== employee.unitId ? cellUnitId : '',
            note: effectiveNote,
          },
          {
            extraHoursDelta: netDelta,
            historyRecord,
          }
        );
      } else {
        const defaultRegimeStatus = computeRegimeShiftForDay(
          employee,
          slot.year,
          slot.monthIndex0,
          slot.day
        );
        const isManualFolga = cellStatus === 'F' && defaultRegimeStatus !== 'F';
        const effectiveNote =
          cellNote.trim() ||
          `${SHIFT_STATUS_META[cellStatus].label} marcado manualmente na escala (${slot.shortDateLabel})`;

        const historyRecord: AbsenceRecord | undefined =
          isManualFolga || cellStatus === 'FA' || cellStatus === 'AT' || cellStatus === 'FE'
            ? {
                id: `abs-${Date.now()}`,
                employeeId: employee.id,
                type: isManualFolga
                  ? 'FOLGA'
                  : cellStatus === 'FA'
                  ? 'FALTA'
                  : cellStatus === 'AT'
                  ? 'ATESTADO'
                  : 'FERIAS',
                startDate: dateIso,
                endDate: dateIso,
                daysCount: 1,
                shift: employee.defaultShift,
                reason:
                  cellNote.trim() ||
                  `${SHIFT_STATUS_META[cellStatus].label} lançado diretamente na grade da escala (${slot.shortDateLabel}).`,
                createdAt: new Date().toISOString(),
              }
            : undefined;

        // Se o dia estava marcado como BH e foi alterado para outro status, estorna as horas anteriormente descontadas
        const revertDelta = prevBhDelta < 0 ? Math.round(-prevBhDelta * 100) / 100 : 0;

        onUpdateScheduleCell(
          slot.year,
          slot.monthIndex0,
          employee.id,
          slot.day,
          {
            status: cellStatus,
            extraHours: 0,
            unitOverrideId: cellUnitId && cellUnitId !== employee.unitId ? cellUnitId : '',
            note: effectiveNote,
          },
          {
            extraHoursDelta: revertDelta,
            historyRecord,
          }
        );
      }
    } else if (modalTab === 'PERMUTA') {
      const partner = state.employees.find((e) => e.id === swapPartnerId);
      if (!partner) return;

      const historyRecord: AbsenceRecord = {
        id: `swap-${Date.now()}`,
        employeeId: employee.id,
        type: 'TROCA',
        startDate: dateIso,
        daysCount: 1,
        shift: employee.defaultShift,
        reason: `Permuta de plantão com ${partner.name} (Devolução: ${swapReturnDate}).`,
        swapPartnerId: partner.id,
        swapPartnerName: partner.name,
        swapReturnDate,
        createdAt: new Date().toISOString(),
      };

      const revertDelta = prevBhDelta < 0 ? Math.round(-prevBhDelta * 100) / 100 : 0;

      onUpdateScheduleCell(
        slot.year,
        slot.monthIndex0,
        employee.id,
        slot.day,
        {
          status: 'TR',
          extraHours: 0,
          swapWithEmployeeId: partner.id,
          swapWithEmployeeName: partner.name,
          swapReturnDate,
          note: `Coberto por ${partner.name} (Devolve em ${swapReturnDate})`,
        },
        {
          swapPartnerId: partner.id,
          swapReturnDate,
          extraHoursDelta: revertDelta,
          historyRecord,
        }
      );
    } else if (modalTab === 'HORA_EXTRA') {
      if (hourTabMode === 'DESCONTO_BH') {
        const deduct = Math.max(
          0.5,
          Math.min(24, Number(bhDeductHoursInput) || inferDefaultShiftHours(employee))
        );
        const newBhDelta = -deduct;
        const netDelta = Math.round((newBhDelta - prevBhDelta) * 100) / 100;
        const effectiveNote =
          cellNote.trim() ||
          `Folga BH concedida na escala (-${deduct}h do Banco de Horas em ${slot.shortDateLabel})`;

        const shouldCreateHistory =
          currentCell.status !== 'BH' || prevBhDelta !== newBhDelta;

        const historyRecord: AbsenceRecord | undefined = shouldCreateHistory
          ? {
              id: `bh-day-${Date.now()}`,
              employeeId: employee.id,
              type: 'BANCO_HORAS',
              startDate: dateIso,
              endDate: dateIso,
              daysCount: 1,
              shift: employee.defaultShift,
              extraHours: newBhDelta,
              reason: effectiveNote,
              createdAt: new Date().toISOString(),
            }
          : undefined;

        onUpdateScheduleCell(
          slot.year,
          slot.monthIndex0,
          employee.id,
          slot.day,
          {
            status: 'BH',
            extraHours: newBhDelta,
            unitOverrideId: cellUnitId && cellUnitId !== employee.unitId ? cellUnitId : '',
            note: effectiveNote,
          },
          {
            extraHoursDelta: netDelta,
            historyRecord,
          }
        );
      } else if (hourTabMode === 'DECLARACAO_HORAS') {
        const hours = Math.max(0.25, Math.round((Number(extraHoursInput) || 1) * 100) / 100);
        const formattedHrs = formatDecimalHoursPtBr(hours, false);
        const prevExtra = Number(currentCell.extraHours) || 0;
        const revertDelta = prevExtra !== 0 ? Math.round(-prevExtra * 100) / 100 : 0;

        const isLateEntry = cellLateOrEarlyMode === 'ENTROU_MAIS_TARDE';
        const subType = isLateEntry
          ? 'ENTROU_MAIS_TARDE_DECLARACAO'
          : 'SAIU_MAIS_CEDO_DECLARACAO';
        const effectiveActualStart = isLateEntry ? cellActualStart : cellPlannedStart;
        const effectiveActualEnd = isLateEntry ? cellPlannedEnd : cellActualEnd;
        const delivText = cellDeclarationDelivered
          ? 'Declaração Entregue'
          : 'Pendente entregar declaração';

        const autoDesc = isLateEntry
          ? `Entrou mais tarde às ${effectiveActualStart} c/ Declaração de Horas (${formattedHrs} abonadas · Previsto: ${cellPlannedStart} às ${cellPlannedEnd} · Realizado: ${effectiveActualStart} às ${effectiveActualEnd} · ${delivText})`
          : `Saiu mais cedo às ${effectiveActualEnd} c/ Declaração de Horas (${formattedHrs} abonadas · Previsto: ${cellPlannedStart} às ${cellPlannedEnd} · Realizado: ${effectiveActualStart} às ${effectiveActualEnd} · ${delivText})`;

        const effectiveNote = cellNote.trim() ? `${autoDesc} — ${cellNote.trim()}` : autoDesc;

        const historyRecord: AbsenceRecord = {
          id: `decl-${Date.now()}`,
          employeeId: employee.id,
          type: 'DECLARACAO_HORAS',
          startDate: dateIso,
          endDate: dateIso,
          daysCount: 1,
          shift: employee.defaultShift,
          extraHours: 0,
          hoursDuration: hours,
          timeTrackingSubType: subType,
          plannedStartTime: cellPlannedStart,
          plannedEndTime: cellPlannedEnd,
          actualStartTime: effectiveActualStart,
          actualEndTime: effectiveActualEnd,
          declarationDelivered: cellDeclarationDelivered,
          reason: effectiveNote,
          createdAt: new Date().toISOString(),
        };

        const activeShiftCode: ShiftStatus =
          currentCell.status === 'D' || currentCell.status === 'N'
            ? currentCell.status
            : employee.defaultShift === 'Noturno'
            ? 'N'
            : 'D';

        onUpdateScheduleCell(
          slot.year,
          slot.monthIndex0,
          employee.id,
          slot.day,
          {
            ...editingCell.currentCell,
            status: activeShiftCode,
            extraHours: 0,
            abonedHours: hours,
            timeTrackingSubType: subType,
            plannedStartTime: cellPlannedStart,
            plannedEndTime: cellPlannedEnd,
            actualStartTime: effectiveActualStart,
            actualEndTime: effectiveActualEnd,
            declarationDelivered: cellDeclarationDelivered,
            note: effectiveNote,
          },
          {
            extraHoursDelta: revertDelta,
            historyRecord,
          }
        );
      } else if (hourTabMode === 'ATRASO_BH') {
        const hours = Math.max(0.25, Math.round((Number(extraHoursInput) || 1) * 100) / 100);
        const formattedHrs = formatDecimalHoursPtBr(hours, false);
        const newDelta = -hours;
        const prevExtra = Number(currentCell.extraHours) || 0;
        const netDelta = Math.round((newDelta - prevExtra) * 100) / 100;

        const isLateEntry = cellLateOrEarlyMode === 'ENTROU_MAIS_TARDE';
        const subType = isLateEntry ? 'ATRASO_DESCONTO_BH' : 'SAIDA_ANTECIPADA_BH';
        const effectiveActualStart = isLateEntry ? cellActualStart : cellPlannedStart;
        const effectiveActualEnd = isLateEntry ? cellPlannedEnd : cellActualEnd;

        const autoDesc = isLateEntry
          ? `Entrou mais tarde às ${effectiveActualStart} sem declaração (-${formattedHrs} no Banco de Horas · Previsto: ${cellPlannedStart} às ${cellPlannedEnd} · Realizado: ${effectiveActualStart} às ${effectiveActualEnd})`
          : `Saiu mais cedo às ${effectiveActualEnd} sem declaração (-${formattedHrs} no Banco de Horas · Previsto: ${cellPlannedStart} às ${cellPlannedEnd} · Realizado: ${effectiveActualStart} às ${effectiveActualEnd})`;

        const effectiveNote = cellNote.trim() ? `${autoDesc} — ${cellNote.trim()}` : autoDesc;

        const historyRecord: AbsenceRecord = {
          id: `atraso-${Date.now()}`,
          employeeId: employee.id,
          type: 'DECLARACAO_HORAS',
          startDate: dateIso,
          endDate: dateIso,
          daysCount: 1,
          shift: employee.defaultShift,
          extraHours: newDelta,
          hoursDuration: hours,
          timeTrackingSubType: subType,
          plannedStartTime: cellPlannedStart,
          plannedEndTime: cellPlannedEnd,
          actualStartTime: effectiveActualStart,
          actualEndTime: effectiveActualEnd,
          reason: effectiveNote,
          createdAt: new Date().toISOString(),
        };

        const activeShiftCode: ShiftStatus =
          currentCell.status === 'D' || currentCell.status === 'N'
            ? currentCell.status
            : employee.defaultShift === 'Noturno'
            ? 'N'
            : 'D';

        onUpdateScheduleCell(
          slot.year,
          slot.monthIndex0,
          employee.id,
          slot.day,
          {
            ...editingCell.currentCell,
            status: activeShiftCode,
            extraHours: newDelta,
            abonedHours: undefined,
            timeTrackingSubType: subType,
            plannedStartTime: cellPlannedStart,
            plannedEndTime: cellPlannedEnd,
            actualStartTime: effectiveActualStart,
            actualEndTime: effectiveActualEnd,
            note: effectiveNote,
          },
          {
            extraHoursDelta: netDelta,
            historyRecord,
          }
        );
      } else {
        const hours = Math.max(0.25, Math.round((Number(extraHoursInput) || 1) * 100) / 100);
        const formattedHrs = formatDecimalHoursPtBr(hours, false);
        const prevExtra = Number(currentCell.extraHours) || 0;
        const netDelta = Math.round((hours - prevExtra) * 100) / 100;

        const autoDesc = `Ficou até mais tarde (+${formattedHrs} no Banco de Horas · Previsto: ${cellPlannedStart} às ${cellPlannedEnd} · Realizado: ${cellPlannedStart} às ${cellActualEnd})`;
        const effectiveNote = cellNote.trim() ? `${autoDesc} — ${cellNote.trim()}` : autoDesc;

        const historyRecord: AbsenceRecord = {
          id: `he-${Date.now()}`,
          employeeId: employee.id,
          type: 'HORA_EXTRA',
          startDate: dateIso,
          endDate: dateIso,
          daysCount: 1,
          shift: employee.defaultShift,
          extraHours: hours,
          hoursDuration: hours,
          timeTrackingSubType: 'FICOU_MAIS_TARDE',
          plannedStartTime: cellPlannedStart,
          plannedEndTime: cellPlannedEnd,
          actualStartTime: cellPlannedStart,
          actualEndTime: cellActualEnd,
          reason: effectiveNote,
          createdAt: new Date().toISOString(),
        };

        onUpdateScheduleCell(
          slot.year,
          slot.monthIndex0,
          employee.id,
          slot.day,
          {
            ...editingCell.currentCell,
            status:
              currentCell.status === 'D' || currentCell.status === 'N'
                ? currentCell.status
                : employee.defaultShift === 'Noturno'
                ? 'N'
                : 'D',
            extraHours: hours,
            abonedHours: undefined,
            timeTrackingSubType: 'FICOU_MAIS_TARDE',
            plannedStartTime: cellPlannedStart,
            plannedEndTime: cellPlannedEnd,
            actualStartTime: cellPlannedStart,
            actualEndTime: cellActualEnd,
            note: effectiveNote,
          },
          {
            extraHoursDelta: netDelta,
            historyRecord,
          }
        );
      }
    }

    setEditingCell(null);
  };

  // Gera e copia para a área de transferência o resumo do dia seguinte para WhatsApp
  const handleCopyWhatsAppSummary = async () => {
    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);
    const tYear = tomorrow.getFullYear();
    const tMonth0 = tomorrow.getMonth();
    const tDay = tomorrow.getDate();
    const tKey = getYearMonthKey(tYear, tMonth0);
    const formattedDate = tomorrow.toLocaleDateString('pt-BR');

    const lines: string[] = [
      `🏥 *${state.manager.hospitalName || 'EscalaPro Hospitalar'}*`,
      `📋 *Escala de Plantão — Amanhã (${formattedDate})*`,
      `Setor: ${state.manager.sectorName}`,
      `----------------------------------------`,
    ];

    for (const unit of state.units) {
      lines.push(`\n📍 *${unit.name.toUpperCase()}*`);
      const unitEmps = state.employees.filter((e) => {
        if (!e.active) return false;
        const overrideId = state.schedules[tKey]?.[e.id]?.[tDay]?.unitOverrideId;
        const effectiveUnit =
          overrideId && state.units.some((u) => u.id === overrideId) ? overrideId : e.unitId;
        return effectiveUnit === unit.id;
      });

      const dayEmps = unitEmps.filter((e) => {
        const st =
          state.schedules[tKey]?.[e.id]?.[tDay]?.status ||
          computeRegimeShiftForDay(e, tYear, tMonth0, tDay);
        return st === 'D' || (st === 'TR' && e.defaultShift === 'Diurno');
      });

      const nightEmps = unitEmps.filter((e) => {
        const st =
          state.schedules[tKey]?.[e.id]?.[tDay]?.status ||
          computeRegimeShiftForDay(e, tYear, tMonth0, tDay);
        return st === 'N' || (st === 'TR' && e.defaultShift === 'Noturno');
      });

      const tDow = tomorrow.getDay();
      const tIsWeekend = tDow === 0 || tDow === 6;
      const uBaseEmps = state.employees.filter((e) => e.active && e.unitId === unit.id);
      const uIsSegSex =
        unit.shiftMode === 'SEG_SEX' ||
        (uBaseEmps.length > 0 && uBaseEmps.every((e) => e.regime === '5x2'));

      if (uIsSegSex && tIsWeekend && dayEmps.length === 0 && nightEmps.length === 0) {
        lines.push(`📅 *Segunda a Sexta (5x2):* Sem expediente no fim de semana`);
        continue;
      }

      if (unit.shiftMode !== 'NOTURNO') {
        lines.push(`☀️ *Diurno:*`);
        if (dayEmps.length === 0) {
          lines.push(`  ⚠️ Sem profissional escalado`);
        } else {
          dayEmps.forEach((e) =>
            lines.push(`  • ${e.name} (${e.role} | ${e.workHours})`)
          );
        }
      }

      if (unit.shiftMode !== 'DIURNO' && unit.shiftMode !== 'SEG_SEX' && !uIsSegSex) {
        lines.push(`🌙 *Noturno:*`);
        if (nightEmps.length === 0) {
          lines.push(`  ⚠️ Sem profissional escalado`);
        } else {
          nightEmps.forEach((e) =>
            lines.push(`  • ${e.name} (${e.role} | ${e.workHours})`)
          );
        }
      }
    }

    lines.push(`\n✅ _Gerado por EscalaPro · ${state.manager.name}_`);
    const textToCopy = lines.join('\n');

    try {
      await navigator.clipboard.writeText(textToCopy);
      setWhatsappFeedback('Resumo do plantão de amanhã copiado para o WhatsApp!');
      setTimeout(() => setWhatsappFeedback(null), 4000);
    } catch {
      setWhatsappFeedback('Resumo gerado! Use Ctrl+C para copiar.');
      setTimeout(() => setWhatsappFeedback(null), 4000);
    }
  };

  // Exporta CSV compatível com Excel exatamente com as datas do ciclo quinzenal ativo (ex: 16/11 a 30/11 e 01/12 a 15/12)
  const handleExportCsv = () => {
    const headers = [
      'Colaborador',
      'Funcao',
      'Unidade',
      'Turno_Padrao',
      'Regime',
      ...allCycleSlots.map((s) => s.shortDateLabel),
    ];

    const rows = filteredEmployees.map((emp) => {
      const unitName = state.units.find((u) => u.id === emp.unitId)?.name || '';
      const dayCells = allCycleSlots.map((s) => getCellForEmployeeSlot(emp, s).status);
      return [
        `"${emp.name}"`,
        `"${emp.role}"`,
        `"${unitName}"`,
        `"${emp.defaultShift}"`,
        `"${REGIME_LABELS[emp.regime]}"`,
        ...dayCells,
      ].join(';');
    });

    const csvContent = '\uFEFF' + [headers.join(';'), ...rows].join('\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    const fileTag =
      periodViewMode === 'CALENDAR_MONTH'
        ? `${selectedYear}-${startMonthNumStr}`
        : `quinzenal-16_${startMonthNumStr}-a-15_${nextMonthNumStr}-${selectedYear}`;
    link.download = `escala-${fileTag}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const getUnitName = (unitId: string) =>
    state.units.find((u) => u.id === unitId)?.name || 'Unidade';

  const activePeriodTitle =
    periodViewMode === 'FORTNIGHT_16_END'
      ? `2ª Quinzena de ${MONTH_NAMES[selectedMonth0]} de ${selectedYear} (Dias 16 a ${startDaysInMonth})`
      : periodViewMode === 'FORTNIGHT_01_15'
      ? `1ª Quinzena de ${MONTH_NAMES[nextYm.monthIndex0]} de ${nextYm.year} (Dias 01 a 15)`
      : `Escala Quinzenal: ${MONTH_NAMES[selectedMonth0]} / ${MONTH_NAMES[nextYm.monthIndex0]} (16 de ${MONTH_NAMES[selectedMonth0]} a 15 de ${MONTH_NAMES[nextYm.monthIndex0]} de ${nextYm.year})`;

  const availableYears = [
    now.getFullYear() - 1,
    now.getFullYear(),
    now.getFullYear() + 1,
    now.getFullYear() + 2,
  ];

  return (
    <div
      className={`print-container ${
        isFullScreenGrid
          ? 'fixed inset-0 z-40 bg-[#F7F5F0] p-2.5 sm:p-3 flex flex-col gap-2.5 overflow-hidden'
          : 'space-y-3'
      }`}
    >
      {/* Cabeçalho exclusivo para Impressão A4 Paisagem */}
      <div className="hidden print-only mb-4 border-b-2 border-slate-800 pb-3">
        <div className="flex items-center justify-between">
          <div>
            <h1 className="text-xl font-bold text-slate-900">
              {state.manager.hospitalName || 'Instituição Hospitalar'} — Escala Oficial de Plantões
            </h1>
            <p className="text-sm text-slate-700">
              Setor: {state.manager.sectorName} · {activePeriodTitle} · Responsável:{' '}
              {state.manager.name} ({state.manager.role})
            </p>
          </div>
          <div className="text-right text-xs text-slate-600">
            <p>Emitido em: {new Date().toLocaleDateString('pt-BR')}</p>
            <p>Documento Oficial EscalaPro</p>
          </div>
        </div>
      </div>

      {/* Topo Compacto na Aba Escala (Adaptado para Celular e Desktop) */}
      <section className="no-print shrink-0 bg-white rounded-xl border border-slate-200 p-2.5 sm:p-3.5 space-y-2.5 shadow-xs">
        {/* Linha 1: Seletor de Período/Ciclo (largura total no celular) + Ações e Gerar Escala */}
        <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-center sm:justify-between gap-2">
          <div className="flex items-center gap-1.5 w-full sm:w-auto min-w-0">
            <button
              type="button"
              onClick={() => {
                hasManualPeriodChangeRef.current = true;
                handlePrevCycle();
              }}
              className="h-10 w-9 sm:w-9 flex items-center justify-center rounded-lg bg-white border border-slate-300 hover:bg-slate-50 text-slate-700 transition-colors cursor-pointer shrink-0"
              title="Ciclo anterior"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>

            <select
              value={selectedMonth0}
              onChange={(e) => {
                hasManualPeriodChangeRef.current = true;
                setSelectedMonth0(Number(e.target.value));
              }}
              aria-label="Selecionar ciclo quinzenal de meses"
              className="flex-1 min-w-0 sm:w-auto sm:flex-initial h-10 bg-white border border-slate-300 rounded-lg px-2.5 text-sm font-semibold text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-700 cursor-pointer truncate tabular-nums"
            >
              {MONTH_NAMES.map((mName, idx) => {
                const nxtIdx = (idx + 1) % 12;
                return (
                  <option key={mName} value={idx}>
                    {periodViewMode === 'CALENDAR_MONTH'
                      ? `${MONTH_NAMES[idx]} (01 a ${getDaysInMonth(selectedYear, idx)})`
                      : `${MONTH_SHORT[idx]}/${MONTH_SHORT[nxtIdx]} (16/${MONTH_SHORT[idx]}–15/${MONTH_SHORT[nxtIdx]})`}
                  </option>
                );
              })}
            </select>

            <select
              value={selectedYear}
              onChange={(e) => {
                hasManualPeriodChangeRef.current = true;
                setSelectedYear(Number(e.target.value));
              }}
              aria-label="Selecionar ano inicial do ciclo"
              className="w-[74px] sm:w-[82px] shrink-0 h-10 bg-white border border-slate-300 rounded-lg px-2 text-sm font-semibold text-slate-900 text-center focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-700 cursor-pointer tabular-nums"
            >
              {availableYears.map((yr) => (
                <option key={yr} value={yr}>
                  {yr}
                </option>
              ))}
            </select>

            <button
              type="button"
              onClick={() => {
                hasManualPeriodChangeRef.current = true;
                handleNextCycle();
              }}
              className="h-10 w-9 sm:w-9 flex items-center justify-center rounded-lg bg-white border border-slate-300 hover:bg-slate-50 text-slate-700 transition-colors cursor-pointer shrink-0"
              title="Próximo ciclo"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>

          <div className="grid grid-cols-2 sm:flex items-center gap-2 w-full sm:w-auto shrink-0">
            {/* Menu Dropdown Ações ▾ */}
            <div className="relative">
              <button
                type="button"
                onClick={() => setIsActionsMenuOpen((prev) => !prev)}
                className="w-full sm:w-auto h-10 inline-flex items-center justify-center gap-1.5 px-3 rounded-lg bg-white border border-slate-300 text-slate-700 hover:bg-slate-50 text-xs font-medium transition-colors cursor-pointer"
              >
                <span>Ações</span>
                {scheduleConflicts.length > 0 && (
                  <span className="rounded-md px-1.5 py-0.5 text-[10px] font-semibold bg-rose-50 text-rose-700 border border-rose-200 tabular-nums">
                    {scheduleConflicts.length}
                  </span>
                )}
                <ChevronDown className="w-3.5 h-3.5 text-slate-500" />
              </button>

              {isActionsMenuOpen && (
                <>
                  <div
                    className="fixed inset-0 z-30"
                    onClick={() => setIsActionsMenuOpen(false)}
                  />
                  <div className="absolute right-0 mt-1.5 w-56 rounded-xl bg-white border border-slate-200 shadow-lg py-1.5 z-40 divide-y divide-slate-100">
                    <div className="py-1">
                      <button
                        type="button"
                        onClick={() => {
                          setIsActionsMenuOpen(false);
                          setImportError(null);
                          setIsImportModalOpen(true);
                        }}
                        className="w-full px-3.5 py-2 text-left text-xs font-medium text-slate-700 hover:bg-slate-50 flex items-center gap-2.5 cursor-pointer"
                      >
                        <FileUp className="w-4 h-4 text-slate-500" />
                        <span>Importar Escala (Arquivo)</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setIsActionsMenuOpen(false);
                          onGenerateAutoSchedule(selectedYear, selectedMonth0);
                          setAutoGenBanner(
                            `Escala de ${MONTH_NAMES[selectedMonth0]} / ${MONTH_NAMES[nextYm.monthIndex0]} gerada automaticamente respeitando regimes e preservando lançamentos.`
                          );
                          setTimeout(() => setAutoGenBanner(null), 5000);
                        }}
                        className="w-full px-3.5 py-2 text-left text-xs font-medium text-slate-700 hover:bg-slate-50 flex items-center gap-2.5 cursor-pointer"
                      >
                        <Sparkles className="w-4 h-4 text-teal-700" />
                        <span>Gerar Escala Automática</span>
                      </button>
                    </div>

                    <div className="py-1">
                      <button
                        type="button"
                        onClick={() => {
                          setIsActionsMenuOpen(false);
                          handleCopyWhatsAppSummary();
                        }}
                        className="w-full px-3.5 py-2 text-left text-xs font-medium text-slate-700 hover:bg-slate-50 flex items-center gap-2.5 cursor-pointer"
                      >
                        <Copy className="w-4 h-4 text-slate-500" />
                        <span>Copiar Plantão p/ WhatsApp</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setIsActionsMenuOpen(false);
                          handleExportCsv();
                        }}
                        className="w-full px-3.5 py-2 text-left text-xs font-medium text-slate-700 hover:bg-slate-50 flex items-center gap-2.5 cursor-pointer"
                      >
                        <Download className="w-4 h-4 text-slate-500" />
                        <span>Exportar CSV / Excel</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setIsActionsMenuOpen(false);
                          window.print();
                        }}
                        className="w-full px-3.5 py-2 text-left text-xs font-medium text-slate-700 hover:bg-slate-50 flex items-center gap-2.5 cursor-pointer"
                      >
                        <Printer className="w-4 h-4 text-slate-500" />
                        <span>Imprimir Escala A4</span>
                      </button>
                    </div>

                    <div className="py-1">
                      <button
                        type="button"
                        onClick={() => {
                          setIsActionsMenuOpen(false);
                          setIsConflictModalOpen(true);
                        }}
                        className="w-full px-3.5 py-2 text-left text-xs font-medium text-slate-700 hover:bg-slate-50 flex items-center justify-between cursor-pointer"
                      >
                        <span className="flex items-center gap-2.5">
                          <AlertTriangle className="w-4 h-4 text-slate-500" />
                          <span>Radar de Conflitos</span>
                        </span>
                        <span className="rounded-md px-1.5 py-0.5 text-[10px] font-semibold bg-slate-100 text-slate-700 tabular-nums">
                          {scheduleConflicts.length}
                        </span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setIsActionsMenuOpen(false);
                          setIsAuditHistoryModalOpen(true);
                        }}
                        className="w-full px-3.5 py-2 text-left text-xs font-medium text-slate-700 hover:bg-slate-50 flex items-center gap-2.5 cursor-pointer"
                      >
                        <History className="w-4 h-4 text-slate-500" />
                        <span>Histórico de Alterações</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setIsExcelCompactMode((prev) => !prev);
                          setIsActionsMenuOpen(false);
                        }}
                        className="w-full px-3.5 py-2 text-left text-xs font-medium text-slate-700 hover:bg-slate-50 flex items-center justify-between cursor-pointer"
                      >
                        <span>Modo Planilha Compacta</span>
                        <span className="text-[11px] font-semibold text-teal-700">
                          {isExcelCompactMode ? 'Ativo' : 'Padrão'}
                        </span>
                      </button>
                    </div>
                  </div>
                </>
              )}
            </div>

            {/* Único Botão Primário Sólido da Tela */}
            <button
              type="button"
              onClick={() => {
                onGenerateAutoSchedule(selectedYear, selectedMonth0);
                setAutoGenBanner(
                  `Escala de ${MONTH_NAMES[selectedMonth0]} / ${MONTH_NAMES[nextYm.monthIndex0]} gerada automaticamente respeitando regimes (12x36, 5x2, 6x1) e preservando lançamentos!`
                );
                setTimeout(() => setAutoGenBanner(null), 5000);
              }}
              className="w-full sm:w-auto h-10 inline-flex items-center justify-center gap-1.5 px-3.5 rounded-lg bg-[#0C3A3E] hover:bg-[#147A7C] text-white text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap"
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span>Gerar Escala</span>
            </button>
          </div>
        </div>

        {/* Linha 2: Campo de Busca + Botão Filtros (com badge numérico) + Toggle Segmentado (Lista | Grade) */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pt-2 border-t border-slate-100">
          <div className="relative w-full sm:flex-1 min-w-0">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={employeeSearchTerm}
              onChange={(e) => setEmployeeSearchTerm(e.target.value)}
              placeholder="Buscar colaborador..."
              className="w-full h-10 pl-9 pr-3 rounded-lg border border-slate-300 bg-white text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-700"
            />
          </div>

          <div className="flex items-center justify-between sm:justify-end gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setIsFilterDrawerOpen(true)}
              className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border text-xs font-medium transition-colors cursor-pointer ${
                activeFilterCount > 0
                  ? 'bg-white border-teal-700 text-teal-700'
                  : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-50'
              }`}
            >
              <Filter className="w-3.5 h-3.5" />
              <span>Filtros</span>
              {activeFilterCount > 0 && (
                <span className="rounded-md px-1.5 py-0.5 text-[10px] font-semibold bg-teal-50 text-teal-700 border border-teal-200 tabular-nums">
                  {activeFilterCount}
                </span>
              )}
            </button>

            {/* Toggle Segmentado Compacto: Lista | Grade */}
            <div className="inline-flex items-center bg-slate-100 p-0.5 rounded-lg border border-slate-200">
              <button
                type="button"
                onClick={() => setMobileScheduleView('CARDS')}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-xs font-semibold transition-colors cursor-pointer ${
                  mobileScheduleView === 'CARDS'
                    ? 'bg-white text-teal-700 shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <LayoutGrid className="w-3.5 h-3.5" />
                <span>Lista</span>
              </button>
              <button
                type="button"
                onClick={() => setMobileScheduleView('GRID')}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-xs font-semibold transition-colors cursor-pointer ${
                  mobileScheduleView === 'GRID'
                    ? 'bg-white text-teal-700 shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Table2 className="w-3.5 h-3.5" />
                <span>Grade</span>
              </button>
            </div>

            {mobileScheduleView === 'GRID' && (
              <button
                type="button"
                onClick={() => setIsFullScreenGrid((prev) => !prev)}
                title={
                  isFullScreenGrid
                    ? 'Sair da tela cheia (Esc)'
                    : 'Expandir escala para a tela inteira'
                }
                className={`hidden md:inline-flex items-center gap-1.5 px-2.5 py-2 rounded-lg border text-xs font-medium transition-colors cursor-pointer ${
                  isFullScreenGrid
                    ? 'bg-[#0C3A3E] border-[#0C3A3E] text-white hover:bg-[#147A7C]'
                    : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-50'
                }`}
              >
                {isFullScreenGrid ? (
                  <>
                    <Minimize2 className="w-3.5 h-3.5" />
                    <span className="hidden lg:inline">Sair Tela Cheia</span>
                  </>
                ) : (
                  <>
                    <Maximize2 className="w-3.5 h-3.5" />
                    <span className="hidden lg:inline">Tela Cheia</span>
                  </>
                )}
              </button>
            )}
          </div>
        </div>

        {autoGenBanner && (
          <div className="p-3 rounded-lg bg-teal-50 border border-teal-200 text-teal-900 text-xs font-medium flex items-center justify-between">
            <span className="flex items-center gap-2">
              <Check className="w-4 h-4 text-teal-700 shrink-0" />
              {autoGenBanner}
            </span>
            <button
              type="button"
              onClick={() => setAutoGenBanner(null)}
              className="text-teal-700 hover:text-teal-900"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {whatsappFeedback && (
          <div className="p-3 rounded-lg bg-teal-50 border border-teal-200 text-teal-900 text-xs font-medium flex items-center justify-between">
            <span className="flex items-center gap-2">
              <Check className="w-4 h-4 text-teal-700 shrink-0" />
              {whatsappFeedback}
            </span>
            <button
              type="button"
              onClick={() => setWhatsappFeedback(null)}
              className="text-teal-700 hover:text-teal-900"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}
      </section>

      {/* BOTTOM SHEET / DRAWER DESLIZANTE DE FILTROS */}
      {isFilterDrawerOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4 no-print">
          <div className="bg-white w-full sm:max-w-lg rounded-t-2xl sm:rounded-xl border border-slate-200 shadow-xl overflow-hidden max-h-[90vh] flex flex-col">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <div>
                <h3 className="text-base font-semibold text-slate-900">
                  Filtros e Visualização da Escala
                </h3>
                <p className="text-xs text-slate-500">
                  Refine por setor, turno, cargo ou recorte quinzenal ({part1VisibleCount + part2VisibleCount} dias visíveis)
                </p>
              </div>
              <button
                type="button"
                onClick={() => setIsFilterDrawerOpen(false)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-5 overflow-y-auto space-y-4">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Modo de Período
                </label>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 [&>*]:min-w-0">
                  <button
                    type="button"
                    onClick={() => {
                      hasManualPeriodChangeRef.current = true;
                      setPeriodViewMode('CYCLE_16_15_FULL');
                    }}
                    className={`px-3 py-2 rounded-lg text-xs font-medium border text-left transition-colors cursor-pointer ${
                      periodViewMode === 'CYCLE_16_15_FULL'
                        ? 'bg-teal-50 text-teal-700 border-teal-700 font-semibold'
                        : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                    }`}
                  >
                    Quinzenal Completa (16/{MONTH_SHORT[selectedMonth0]} a 15/{MONTH_SHORT[nextYm.monthIndex0]})
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      hasManualPeriodChangeRef.current = true;
                      setPeriodViewMode('FORTNIGHT_16_END');
                    }}
                    className={`px-3 py-2 rounded-lg text-xs font-medium border text-left transition-colors cursor-pointer ${
                      periodViewMode === 'FORTNIGHT_16_END'
                        ? 'bg-teal-50 text-teal-700 border-teal-700 font-semibold'
                        : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                    }`}
                  >
                    2ª Quinzena {MONTH_SHORT[selectedMonth0]} (16 a {startDaysInMonth})
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      hasManualPeriodChangeRef.current = true;
                      setPeriodViewMode('FORTNIGHT_01_15');
                    }}
                    className={`px-3 py-2 rounded-lg text-xs font-medium border text-left transition-colors cursor-pointer ${
                      periodViewMode === 'FORTNIGHT_01_15'
                        ? 'bg-teal-50 text-teal-700 border-teal-700 font-semibold'
                        : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                    }`}
                  >
                    1ª Quinzena {MONTH_SHORT[nextYm.monthIndex0]} (01 a 15)
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      hasManualPeriodChangeRef.current = true;
                      setPeriodViewMode('CALENDAR_MONTH');
                    }}
                    className={`px-3 py-2 rounded-lg text-xs font-medium border text-left transition-colors cursor-pointer ${
                      periodViewMode === 'CALENDAR_MONTH'
                        ? 'bg-teal-50 text-teal-700 border-teal-700 font-semibold'
                        : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                    }`}
                  >
                    Mês Inteiro {MONTH_SHORT[selectedMonth0]} (01 a {startDaysInMonth})
                  </button>
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Setor / Unidade
                </label>
                <select
                  value={navContext.selectedUnitFilter}
                  onChange={(e) => onUpdateNav({ selectedUnitFilter: e.target.value })}
                  className="appearance-none w-full min-w-0 max-w-full box-border bg-white border border-slate-300 rounded-lg px-3 py-2 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-700"
                >
                  <option value="TODAS">Todas as Unidades ({state.units.length})</option>
                  {state.units.map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.name}
                    </option>
                  ))}
                </select>
              </div>

              <div className="grid grid-cols-2 gap-3 [&>*]:min-w-0">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Turno Principal
                  </label>
                  <select
                    value={navContext.selectedShiftFilter}
                    onChange={(e) =>
                      onUpdateNav({
                        selectedShiftFilter: e.target.value as 'TODOS' | 'Diurno' | 'Noturno',
                      })
                    }
                    className="appearance-none w-full min-w-0 max-w-full box-border bg-white border border-slate-300 rounded-lg px-3 py-2 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-700"
                  >
                    <option value="TODOS">Todos os Turnos</option>
                    <option value="Diurno">Apenas Diurno</option>
                    <option value="Noturno">Apenas Noturno</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Cargo / Função
                  </label>
                  <select
                    value={navContext.selectedRoleFilter}
                    onChange={(e) => onUpdateNav({ selectedRoleFilter: e.target.value })}
                    className="appearance-none w-full min-w-0 max-w-full box-border bg-white border border-slate-300 rounded-lg px-3 py-2 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-700"
                  >
                    <option value="TODAS">Todas as Funções</option>
                    {allRoles.map((role) => (
                      <option key={role} value={role}>
                        {role}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="pt-1">
                <label className="flex items-center justify-between p-3 rounded-lg border border-slate-200 bg-slate-50 cursor-pointer">
                  <div>
                    <span className="text-xs font-semibold text-slate-800 block">
                      Apenas dias com déficit de cobertura
                    </span>
                    <span className="text-[11px] text-slate-500">
                      Filtra a grade exibindo somente datas abaixo do efetivo mínimo
                    </span>
                  </div>
                  <input
                    type="checkbox"
                    checked={Boolean(navContext.onlyUncoveredDaysInSchedule)}
                    onChange={(e) =>
                      onUpdateNav({ onlyUncoveredDaysInSchedule: e.target.checked })
                    }
                    className="w-4 h-4 rounded border-slate-300 text-teal-700 focus:ring-teal-600"
                  />
                </label>
              </div>
            </div>

            <div className="px-5 py-3.5 bg-slate-50 border-t border-slate-200 flex items-center justify-between gap-3">
              <button
                type="button"
                onClick={() => {
                  setPeriodViewMode('CYCLE_16_15_FULL');
                  onUpdateNav({
                    selectedUnitFilter: 'TODAS',
                    selectedShiftFilter: 'TODOS',
                    selectedRoleFilter: 'TODAS',
                    onlyUncoveredDaysInSchedule: false,
                  });
                }}
                className="px-3.5 py-2 rounded-lg bg-white border border-slate-300 text-slate-700 hover:bg-slate-50 text-xs font-medium cursor-pointer"
              >
                Limpar Filtros
              </button>
              <button
                type="button"
                onClick={() => setIsFilterDrawerOpen(false)}
                className="px-4 py-2 rounded-lg bg-[#0C3A3E] hover:bg-[#147A7C] text-white text-xs font-semibold cursor-pointer"
              >
                Aplicar Filtros
              </button>
            </div>
          </div>
        </div>
      )}

      {/* VISUALIZAÇÃO EM LISTA (Sem Card-ception: 1 Card Externo por Grupo + divide-y divide-slate-100) */}
      {mobileScheduleView === 'CARDS' && (
        <section className="space-y-3.5 no-print">
          {/* Sub-abas Lista: Consultar Por Dia vs Consultar Por Colaborador */}
          <div className="grid grid-cols-2 gap-1 bg-white p-1 rounded-xl border border-slate-200">
            <button
              type="button"
              onClick={() => setMobileCardSubMode('POR_DIA')}
              className={`py-2 px-3 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                mobileCardSubMode === 'POR_DIA'
                  ? 'bg-teal-50 text-teal-700'
                  : 'text-slate-600 hover:bg-slate-50'
              }`}
            >
              Plantão por Dia
            </button>
            <button
              type="button"
              onClick={() => setMobileCardSubMode('POR_FUNCIONARIO')}
              className={`py-2 px-3 rounded-lg text-xs font-semibold transition-colors cursor-pointer tabular-nums ${
                mobileCardSubMode === 'POR_FUNCIONARIO'
                  ? 'bg-teal-50 text-teal-700'
                  : 'text-slate-600 hover:bg-slate-50'
              }`}
            >
              Por Colaborador ({filteredEmployees.length})
            </button>
          </div>

          {mobileCardSubMode === 'POR_DIA' && visibleSlots.length > 0 && (() => {
            const todaySlot = visibleSlots.find(
              (s) =>
                s.year === now.getFullYear() &&
                s.monthIndex0 === now.getMonth() &&
                s.day === now.getDate()
            );
            const activeSlot =
              visibleSlots.find((s) => s.isoDate === selectedMobileSlotIso) ||
              todaySlot ||
              visibleSlots[0];

            const dayList: { emp: Employee; cell: ScheduleCellData }[] = [];
            const nightList: { emp: Employee; cell: ScheduleCellData }[] = [];
            const offList: { emp: Employee; cell: ScheduleCellData }[] = [];

            for (const emp of filteredEmployees) {
              const cell = getCellForEmployeeSlot(emp, activeSlot);
              if (cell.status === 'D' || (cell.status === 'TR' && emp.defaultShift === 'Diurno')) {
                dayList.push({ emp, cell });
              } else if (
                cell.status === 'N' ||
                (cell.status === 'TR' && emp.defaultShift === 'Noturno')
              ) {
                nightList.push({ emp, cell });
              } else {
                offList.push({ emp, cell });
              }
            }

            return (
              <div className="space-y-3">
                {/* Seletor Horizontal de Datas do Período */}
                <div className="bg-white rounded-xl border border-slate-200 p-3 space-y-2">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-semibold text-slate-800">
                      Selecione o dia do plantão:
                    </span>
                    <span className="font-semibold text-teal-700 tabular-nums">
                      Dia {activeSlot.shortDateLabel}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
                    {visibleSlots.map((slot) => {
                      const dObj = new Date(slot.year, slot.monthIndex0, slot.day);
                      const dow = dObj.getDay();
                      const isSelected = slot.isoDate === activeSlot.isoDate;
                      return (
                        <button
                          key={`mob-day-pill-${slot.isoDate}`}
                          type="button"
                          onClick={() => setSelectedMobileSlotIso(slot.isoDate)}
                          className={`min-w-[52px] py-1.5 px-2 rounded-lg border text-center shrink-0 transition-colors cursor-pointer ${
                            isSelected
                              ? 'bg-teal-700 text-white border-teal-700'
                              : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                          }`}
                        >
                          <span className="block text-[10px] font-medium opacity-80">
                            {WEEKDAY_SHORT[dow]}
                          </span>
                          <span className="block text-xs font-semibold tabular-nums mt-0.5">
                            {slot.shortDateLabel}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Card Único do Dia Selecionado (Sem Card-ception) */}
                <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                  {/* Cabeçalho do Dia com Badges Compactos */}
                  <div className="px-4 py-3 flex flex-wrap items-center justify-between gap-2">
                    <span className="text-sm font-semibold text-slate-800 tabular-nums">
                      Escala do Dia {activeSlot.shortDateLabel}
                    </span>
                    <div className="flex items-center gap-1.5 tabular-nums">
                      <span className="rounded-md px-2 py-0.5 text-xs font-semibold bg-amber-50 text-amber-700 border border-amber-200">
                        D: {dayList.length}
                      </span>
                      <span className="rounded-md px-2 py-0.5 text-xs font-semibold bg-indigo-50 text-indigo-700 border border-indigo-200">
                        N: {nightList.length}
                      </span>
                      <span className="rounded-md px-2 py-0.5 text-xs font-semibold bg-slate-100 text-slate-600 border border-slate-200">
                        Aus/Folga: {offList.length}
                      </span>
                    </div>
                  </div>

                  {/* Sub-header Turno Diurno */}
                  <div className="bg-slate-50/80 px-4 py-2 border-y border-slate-100 text-xs font-semibold uppercase tracking-wider text-slate-500 flex items-center justify-between">
                    <span>Turno Diurno</span>
                    <span className="tabular-nums">{dayList.length} escalado(s)</span>
                  </div>
                  {dayList.length === 0 ? (
                    <p className="px-4 py-3 text-xs text-slate-500">
                      Nenhum colaborador escalado no Diurno em {activeSlot.shortDateLabel}.
                    </p>
                  ) : (
                    <div className="divide-y divide-slate-100">
                      {dayList.map(({ emp, cell }) => {
                        const meta = SHIFT_STATUS_META[cell.status];
                        return (
                          <div
                            key={`mob-d-${emp.id}`}
                            className="px-4 py-3 flex items-center justify-between gap-3 hover:bg-slate-50/60 transition-colors"
                          >
                            <button
                              type="button"
                              onClick={() => onOpenEmployeeModal(emp.id)}
                              className="text-left min-w-0 flex-1 cursor-pointer"
                            >
                              <p className="text-sm font-medium text-slate-900 truncate">
                                {emp.name}
                              </p>
                              <p className="text-xs text-slate-500 truncate tabular-nums">
                                {emp.role} · {getUnitName(emp.unitId)} · {emp.workHours}
                              </p>
                            </button>
                            <button
                              type="button"
                              onClick={() => openCellEditor(emp, activeSlot)}
                              className={`rounded-md px-2.5 py-1 text-xs font-semibold border shrink-0 cursor-pointer ${meta.bgClass} ${meta.textClass} ${meta.borderClass}`}
                            >
                              {meta.shortLabel} ({meta.code})
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {/* Sub-header Turno Noturno */}
                  <div className="bg-slate-50/80 px-4 py-2 border-y border-slate-100 text-xs font-semibold uppercase tracking-wider text-slate-500 flex items-center justify-between">
                    <span>Turno Noturno</span>
                    <span className="tabular-nums">{nightList.length} escalado(s)</span>
                  </div>
                  {nightList.length === 0 ? (
                    <p className="px-4 py-3 text-xs text-slate-500">
                      Nenhum colaborador escalado no Noturno em {activeSlot.shortDateLabel}.
                    </p>
                  ) : (
                    <div className="divide-y divide-slate-100">
                      {nightList.map(({ emp, cell }) => {
                        const meta = SHIFT_STATUS_META[cell.status];
                        return (
                          <div
                            key={`mob-n-${emp.id}`}
                            className="px-4 py-3 flex items-center justify-between gap-3 hover:bg-slate-50/60 transition-colors"
                          >
                            <button
                              type="button"
                              onClick={() => onOpenEmployeeModal(emp.id)}
                              className="text-left min-w-0 flex-1 cursor-pointer"
                            >
                              <p className="text-sm font-medium text-slate-900 truncate">
                                {emp.name}
                              </p>
                              <p className="text-xs text-slate-500 truncate tabular-nums">
                                {emp.role} · {getUnitName(emp.unitId)} · {emp.workHours}
                              </p>
                            </button>
                            <button
                              type="button"
                              onClick={() => openCellEditor(emp, activeSlot)}
                              className={`rounded-md px-2.5 py-1 text-xs font-semibold border shrink-0 cursor-pointer ${meta.bgClass} ${meta.textClass} ${meta.borderClass}`}
                            >
                              {meta.shortLabel} ({meta.code})
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {/* Sub-header Folgas, BH e Afastamentos */}
                  <div className="bg-slate-50/80 px-4 py-2 border-y border-slate-100 text-xs font-semibold uppercase tracking-wider text-slate-500 flex items-center justify-between">
                    <span>Folgas, BH e Afastamentos</span>
                    <span className="tabular-nums">{offList.length} colaborador(es)</span>
                  </div>
                  {offList.length === 0 ? (
                    <p className="px-4 py-3 text-xs text-slate-500">
                      Nenhum colaborador em folga ou afastamento neste dia.
                    </p>
                  ) : (
                    <div className="divide-y divide-slate-100">
                      {offList.map(({ emp, cell }) => {
                        const meta = SHIFT_STATUS_META[cell.status];
                        return (
                          <div
                            key={`mob-off-${emp.id}`}
                            className="px-4 py-3 flex items-center justify-between gap-3 hover:bg-slate-50/60 transition-colors"
                          >
                            <button
                              type="button"
                              onClick={() => onOpenEmployeeModal(emp.id)}
                              className="text-left min-w-0 flex-1 cursor-pointer"
                            >
                              <p className="text-sm font-medium text-slate-800 truncate">
                                {emp.name}
                              </p>
                              <p className="text-xs text-slate-500 truncate">
                                {emp.role} · {getUnitName(emp.unitId)}
                              </p>
                            </button>
                            <button
                              type="button"
                              onClick={() => openCellEditor(emp, activeSlot)}
                              className={`rounded-md px-2.5 py-1 text-xs font-semibold border shrink-0 cursor-pointer ${meta.bgClass} ${meta.textClass} ${meta.borderClass}`}
                            >
                              {meta.shortLabel} ({meta.code})
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>
            );
          })()}

          {mobileCardSubMode === 'POR_FUNCIONARIO' &&
            filteredEmployees.map((emp) => {
              const unitName = getUnitName(emp.unitId);
              let dCount = 0;
              let nCount = 0;
              let fCount = 0;
              let bhCount = 0;
              let absCount = 0;
              for (const s of visibleSlots) {
                const st = getCellForEmployeeSlot(emp, s).status;
                if (st === 'D' || (st === 'TR' && emp.defaultShift === 'Diurno')) dCount++;
                else if (st === 'N' || (st === 'TR' && emp.defaultShift === 'Noturno')) nCount++;
                else if (st === 'F') fCount++;
                else if (st === 'BH') bhCount++;
                else if (st === 'AT' || st === 'FA' || st === 'FE') absCount++;
              }

              return (
                <div
                  key={`mob-card-${emp.id}`}
                  className="bg-white rounded-xl border border-slate-200 p-4 space-y-3"
                >
                  <div className="flex items-start justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => onOpenEmployeeModal(emp.id)}
                      className="text-left min-w-0 cursor-pointer"
                    >
                      <p className="text-sm font-semibold text-slate-900 truncate">{emp.name}</p>
                      <p className="text-xs text-slate-500 truncate">
                        {emp.role} · {unitName}
                      </p>
                      <p className="text-xs text-slate-400 tabular-nums">
                        {REGIME_LABELS[emp.regime]} · {emp.workHours} · BH:{' '}
                        {formatHourBankBalance(emp.hourBankBalance)}
                      </p>
                    </button>
                    <div className="flex flex-wrap items-center gap-1 shrink-0 tabular-nums">
                      <span className="rounded-md px-2 py-0.5 text-xs font-semibold bg-amber-50 text-amber-700 border border-amber-200">
                        D:{dCount}
                      </span>
                      <span className="rounded-md px-2 py-0.5 text-xs font-semibold bg-indigo-50 text-indigo-700 border border-indigo-200">
                        N:{nCount}
                      </span>
                      <span className="rounded-md px-2 py-0.5 text-xs font-semibold bg-slate-100 text-slate-600 border border-slate-200">
                        F:{fCount}
                      </span>
                      {bhCount > 0 && (
                        <span className="rounded-md px-2 py-0.5 text-xs font-semibold bg-teal-50 text-teal-700 border border-teal-200">
                          BH:{bhCount}
                        </span>
                      )}
                      {absCount > 0 && (
                        <span className="rounded-md px-2 py-0.5 text-xs font-semibold bg-sky-50 text-sky-700 border border-sky-200">
                          Aus:{absCount}
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Grade responsiva de dias dentro do cartão */}
                  <div className="grid grid-cols-5 sm:grid-cols-8 md:grid-cols-10 gap-1.5 pt-2.5 border-t border-slate-100">
                    {visibleSlots.map((slot) => {
                      const cell = getCellForEmployeeSlot(emp, slot);
                      const meta = SHIFT_STATUS_META[cell.status];
                      const dateObj = new Date(slot.year, slot.monthIndex0, slot.day);
                      const dow = dateObj.getDay();

                      return (
                        <button
                          key={`mob-slot-${emp.id}-${slot.isoDate}`}
                          type="button"
                          onClick={() => openCellEditor(emp, slot)}
                          className="p-1.5 rounded-lg border border-slate-200 bg-slate-50/60 text-center flex flex-col items-center justify-center transition-transform active:scale-95 cursor-pointer"
                        >
                          <span className="text-[10px] text-slate-500 font-medium leading-none tabular-nums">
                            {WEEKDAY_SHORT[dow]} {String(slot.day).padStart(2, '0')}
                          </span>
                          <span
                            className={`mt-1 rounded-md px-2 py-0.5 text-xs font-semibold border ${meta.bgClass} ${meta.textClass} ${meta.borderClass}`}
                          >
                            {meta.code}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              );
            })}
        </section>
      )}

      {/* GRADE COMPLETA (MATRIZ DE ESCALA) AJUSTADA À LARGURA TOTAL DA TELA */}
      <section
        className={`bg-white rounded-xl border border-slate-200 overflow-hidden ${
          isFullScreenGrid ? 'flex-1 min-h-0 flex flex-col' : ''
        } ${mobileScheduleView === 'CARDS' ? 'hidden' : 'block'}`}
      >
        {filteredEmployees.length === 0 ? (
          <div className="p-10 text-center space-y-3">
            <p className="text-sm font-semibold text-slate-800">
              Nenhum colaborador encontrado para os filtros selecionados.
            </p>
            <div className="flex justify-center gap-2.5">
              <button
                type="button"
                onClick={() => {
                  setEmployeeSearchTerm('');
                  onUpdateNav({
                    selectedUnitFilter: 'TODAS',
                    selectedShiftFilter: 'TODOS',
                    selectedRoleFilter: 'TODAS',
                    onlyUncoveredDaysInSchedule: false,
                  });
                }}
                className="px-3.5 py-2 rounded-lg bg-white border border-slate-300 text-slate-700 hover:bg-slate-50 text-xs font-medium cursor-pointer"
              >
                Limpar Filtros
              </button>
              <button
                type="button"
                onClick={() => onUpdateNav({ activePage: 'colaboradores' })}
                className="px-3.5 py-2 rounded-lg bg-[#0C3A3E] hover:bg-[#147A7C] text-white text-xs font-semibold cursor-pointer"
              >
                Gerenciar Equipe
              </button>
            </div>
          </div>
        ) : visibleSlots.length === 0 ? (
          <div className="p-10 text-center space-y-3">
            <p className="text-sm font-semibold text-teal-800">
              Nenhum dia deste período possui déficit de cobertura mínima.
            </p>
            <button
              type="button"
              onClick={() => onUpdateNav({ onlyUncoveredDaysInSchedule: false })}
              className="px-4 py-2 rounded-lg bg-[#0C3A3E] hover:bg-[#147A7C] text-white text-xs font-semibold cursor-pointer"
            >
              Ver Todos os Dias do Período
            </button>
          </div>
        ) : (
          <>
            {/* Barra móvel de navegação rápida pela grade (visível apenas no celular) */}
            <div className="md:hidden no-print px-2.5 py-2 bg-slate-50/90 border-b border-slate-200 flex items-center justify-between gap-2">
              <span className="text-[11px] font-semibold text-slate-600 truncate tabular-nums">
                {periodViewMode === 'CALENDAR_MONTH'
                  ? `${MONTH_SHORT[selectedMonth0]}/${selectedYear} · ${visibleSlots.length}d`
                  : `${MONTH_SHORT[selectedMonth0]}/${MONTH_SHORT[nextYm.monthIndex0]} · ${visibleSlots.length}d`}
              </span>
              <div className="flex items-center gap-1 shrink-0">
                {todaySlotIndex >= 0 && (
                  <button
                    type="button"
                    onClick={() => scrollMobileGridToIndex(todaySlotIndex)}
                    className="px-2 py-1 rounded-md bg-teal-700 text-white text-[10px] font-semibold cursor-pointer"
                  >
                    Hoje
                  </button>
                )}
                {periodViewMode === 'CYCLE_16_15_FULL' && secondFortnightStartIndex > 0 && (
                  <>
                    <button
                      type="button"
                      onClick={() => scrollMobileGridToIndex(0)}
                      className="px-2 py-1 rounded-md bg-white border border-slate-300 text-slate-700 text-[10px] font-semibold cursor-pointer"
                    >
                      16–{startDaysInMonth}
                    </button>
                    <button
                      type="button"
                      onClick={() => scrollMobileGridToIndex(secondFortnightStartIndex)}
                      className="px-2 py-1 rounded-md bg-white border border-slate-300 text-slate-700 text-[10px] font-semibold cursor-pointer"
                    >
                      01–15
                    </button>
                  </>
                )}
                <button
                  type="button"
                  onClick={() => {
                    const el = gridScrollContainerRef.current;
                    if (el) el.scrollTo({ left: el.scrollWidth, behavior: 'smooth' });
                  }}
                  className="px-2 py-1 rounded-md bg-white border border-slate-300 text-slate-700 text-[10px] font-semibold cursor-pointer"
                >
                  Totais
                </button>
              </div>
            </div>

            <div
              ref={gridScrollContainerRef}
              className={
                isFullScreenGrid
                  ? 'flex-1 min-h-0 overflow-y-auto overflow-x-auto md:overflow-x-hidden'
                  : 'overflow-y-auto overflow-x-auto md:overflow-x-hidden max-h-[calc(100vh-240px)] md:max-h-[calc(100vh-200px)]'
              }
            >
              <table className="table-fixed w-max md:w-full border-collapse text-left print-table">
                <colgroup>
                  <col
                    className={
                      isExcelCompactMode
                        ? 'w-[106px] md:w-[116px] lg:w-[132px] xl:w-[148px] 2xl:w-[176px]'
                        : 'w-[114px] md:w-[124px] lg:w-[142px] xl:w-[162px] 2xl:w-[192px]'
                    }
                  />
                  {visibleSlots.map((slot) => (
                    <col key={`col-${slot.isoDate}`} className="w-[34px] md:w-auto" />
                  ))}
                  <col className="w-[30px] md:w-[22px] lg:w-[24px] xl:w-[27px] 2xl:w-[32px]" />
                  <col className="w-[30px] md:w-[22px] lg:w-[24px] xl:w-[27px] 2xl:w-[32px]" />
                  <col className="w-[30px] md:w-[22px] lg:w-[24px] xl:w-[27px] 2xl:w-[32px]" />
                  <col className="w-[32px] md:w-[24px] lg:w-[26px] xl:w-[29px] 2xl:w-[34px]" />
                </colgroup>
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200">
                    <th
                      className={`sticky top-0 left-0 z-30 bg-slate-50 px-2 xl:px-2.5 ${
                        isExcelCompactMode ? 'py-1.5' : 'py-2'
                      } text-[10px] xl:text-[11px] font-semibold text-slate-700 border-b border-r border-slate-200 truncate shadow-[2px_0_6px_-2px_rgba(15,23,42,0.08)] md:shadow-none`}
                    >
                      Colaborador
                    </th>
                    {visibleSlots.map((slot, idx) => {
                      const dateObj = new Date(slot.year, slot.monthIndex0, slot.day);
                      const dow = dateObj.getDay();
                      const isWeekend = dow === 0 || dow === 6;
                      const isToday =
                        slot.year === now.getFullYear() &&
                        slot.monthIndex0 === now.getMonth() &&
                        slot.day === now.getDate();
                      const isFirstOfSecondFortnight =
                        periodViewMode === 'CYCLE_16_15_FULL' &&
                        slot.fortnightPart === 2 &&
                        idx > 0 &&
                        visibleSlots[idx - 1]?.fortnightPart === 1;
                      const useCompactWeekday = visibleSlots.length > 16;

                      return (
                        <th
                          key={slot.isoDate}
                          title={`${WEEKDAY_SHORT[dow]}, ${slot.shortDateLabel}`}
                          className={`sticky top-0 z-20 px-0 tracking-normal ${
                            isExcelCompactMode ? 'py-1' : 'py-1.5'
                          } text-center border-b border-r border-slate-200 select-none ${
                            isFirstOfSecondFortnight ? 'border-l-2 border-l-teal-700' : ''
                          } ${
                            isToday
                              ? 'bg-teal-700 text-white'
                              : isWeekend
                              ? 'bg-slate-100 text-slate-700'
                              : 'bg-slate-50 text-slate-600'
                          }`}
                        >
                          <div className="text-[9px] font-medium leading-none tracking-normal">
                            {useCompactWeekday ? (
                              <>
                                <span className="2xl:hidden">{WEEKDAY_LETTER[dow]}</span>
                                <span className="hidden 2xl:inline">{WEEKDAY_SHORT[dow]}</span>
                              </>
                            ) : (
                              WEEKDAY_SHORT[dow]
                            )}
                          </div>
                          <div className="text-[10px] xl:text-[11px] font-semibold tabular-nums leading-tight mt-0.5 tracking-normal">
                            {String(slot.day).padStart(2, '0')}
                          </div>
                        </th>
                      );
                    })}
                    <th
                      title="Total de Plantões (Diurnos + Noturnos + Permutas)"
                      className="sticky top-0 z-20 px-0 py-1.5 text-center text-[9px] xl:text-[10px] font-semibold tracking-normal text-slate-700 bg-slate-50 border-b border-l border-slate-200"
                    >
                      PL
                    </th>
                    <th
                      title="Total de Folgas de Escala (F)"
                      className="sticky top-0 z-20 px-0 py-1.5 text-center text-[9px] xl:text-[10px] font-semibold tracking-normal text-slate-600 bg-slate-50 border-b border-l border-slate-200"
                    >
                      FG
                    </th>
                    <th
                      title="Total de Folgas de Banco de Horas (BH)"
                      className="sticky top-0 z-20 px-0 py-1.5 text-center text-[9px] xl:text-[10px] font-semibold tracking-normal text-teal-700 bg-slate-50 border-b border-l border-slate-200"
                    >
                      BH
                    </th>
                    <th
                      title="Atestados, Faltas ou Férias no período"
                      className="sticky top-0 z-20 px-0 py-1.5 text-center text-[9px] xl:text-[10px] font-semibold tracking-normal text-rose-700 bg-slate-50 border-b border-l border-slate-200"
                    >
                      AUS
                    </th>
                  </tr>
                </thead>

                <tbody className="divide-y divide-slate-100">
                  {filteredEmployees.map((emp) => {
                    const unitName = getUnitName(emp.unitId);
                    const shortName = formatShortEmployeeName(emp.name);
                    let workShiftsTotal = 0;
                    let folgasTotal = 0;
                    let bhTotal = 0;
                    let absencesTotal = 0;

                    for (const s of visibleSlots) {
                      const st = getCellForEmployeeSlot(emp, s).status;
                      if (st === 'D' || st === 'N' || st === 'TR') workShiftsTotal++;
                      else if (st === 'F') folgasTotal++;
                      else if (st === 'BH') bhTotal++;
                      else if (st === 'AT' || st === 'FA' || st === 'FE') absencesTotal++;
                    }

                    return (
                      <tr
                        key={emp.id}
                        className="hover:bg-slate-50/80 transition-colors group/row"
                      >
                        {/* Coluna fixa à esquerda com nome curto no celular e completo no desktop */}
                        <td
                          className={`sticky left-0 z-10 bg-white group-hover/row:bg-slate-50 px-2 xl:px-2.5 ${
                            isExcelCompactMode ? 'py-1' : 'py-1.5'
                          } border-r border-slate-200 overflow-hidden shadow-[2px_0_6px_-2px_rgba(15,23,42,0.08)] md:shadow-none`}
                        >
                          <button
                            type="button"
                            onClick={() => onOpenEmployeeModal(emp.id)}
                            title={`${emp.name} · ${emp.role} · ${unitName}${
                              emp.workHours ? ` · ${emp.workHours}` : ''
                            }`}
                            className="text-left group cursor-pointer block w-full min-w-0 overflow-hidden"
                          >
                            <p className="text-[11px] xl:text-xs font-semibold text-slate-900 group-hover:text-teal-700 truncate leading-tight">
                              <span className="md:hidden">{shortName}</span>
                              <span className="hidden md:inline">{emp.name}</span>
                            </p>
                            <p className="text-[9.5px] md:text-[10px] text-slate-500 truncate leading-tight mt-0.5">
                              <span className="md:hidden">{unitName}</span>
                              <span className="hidden md:inline">
                                {emp.role} · {unitName}
                              </span>
                            </p>
                            {!isExcelCompactMode && (
                              <p className="hidden xl:block text-[9px] text-slate-400 truncate leading-tight mt-0.5 tabular-nums">
                                {emp.workHours}
                              </p>
                            )}
                          </button>
                        </td>

                        {/* Células dos dias */}
                        {visibleSlots.map((slot, idx) => {
                          const cell = getCellForEmployeeSlot(emp, slot);
                          const meta = SHIFT_STATUS_META[cell.status];
                          const dateObj = new Date(slot.year, slot.monthIndex0, slot.day);
                          const isWeekend = dateObj.getDay() === 0 || dateObj.getDay() === 6;
                          const hasUnitOverride =
                            Boolean(cell.unitOverrideId) && cell.unitOverrideId !== emp.unitId;
                          const isFirstOfSecondFortnight =
                            periodViewMode === 'CYCLE_16_15_FULL' &&
                            slot.fortnightPart === 2 &&
                            idx > 0 &&
                            visibleSlots[idx - 1]?.fortnightPart === 1;
                          const conflict = conflictByEmpDateMap.get(
                            `${emp.id}_${slot.isoDate}`
                          );

                          return (
                            <td
                              key={slot.isoDate}
                              className={`${
                                isExcelCompactMode
                                  ? 'px-0.5 md:px-[1px] py-0.5'
                                  : 'px-0.5 md:px-[1px] py-1 xl:px-0.5'
                              } text-center border-r border-slate-100 ${
                                isFirstOfSecondFortnight ? 'border-l-2 border-l-teal-700/40' : ''
                              } ${
                                conflict
                                  ? 'bg-rose-50/60'
                                  : isWeekend
                                  ? 'bg-slate-50/70'
                                  : ''
                              }`}
                            >
                              <button
                                type="button"
                                onClick={() => openCellEditor(emp, slot)}
                                title={`${emp.name} — Dia ${slot.shortDateLabel}: ${meta.label}${
                                  conflict ? ` · ALERTA: ${conflict.description}` : ''
                                }${
                                  hasUnitOverride && cell.unitOverrideId
                                    ? ` · Direcionado para ${getUnitName(cell.unitOverrideId)}`
                                    : ''
                                }${cell.note ? ` (${cell.note})` : ''}${
                                  cell.updatedBy ? ` · Alterado por ${cell.updatedBy}` : ''
                                }`}
                                className={`w-[28px] md:w-full md:max-w-[34px] mx-auto ${
                                  isExcelCompactMode
                                    ? 'h-6 md:h-5 xl:h-6 rounded-[5px] md:rounded-[4px] text-[10px] md:text-[9px] lg:text-[10px]'
                                    : 'h-7 md:h-6 xl:h-7 rounded-[6px] md:rounded-[5px] text-[10px] md:text-[9px] lg:text-[10px] xl:text-[11px]'
                                } font-semibold leading-none tracking-tighter border flex items-center justify-center transition-transform active:scale-95 cursor-pointer relative ${
                                  meta.bgClass
                                } ${meta.textClass} ${meta.borderClass} ${
                                  conflict ? 'ring-2 ring-rose-500 ring-offset-0' : ''
                                }`}
                              >
                                <span>{meta.code}</span>
                                {conflict ? (
                                  <span className="w-1.5 h-1.5 rounded-full bg-rose-600 absolute -top-0.5 -left-0.5" />
                                ) : null}
                                {cell.extraHours && cell.extraHours > 0 ? (
                                  <span className="w-1.5 h-1.5 rounded-full bg-teal-600 absolute -top-0.5 -right-0.5" />
                                ) : cell.abonedHours && cell.abonedHours > 0 ? (
                                  <span className="w-1.5 h-1.5 rounded-full bg-sky-600 absolute -top-0.5 -right-0.5" />
                                ) : cell.extraHours && cell.extraHours < 0 && cell.status !== 'BH' ? (
                                  <span className="w-1.5 h-1.5 rounded-full bg-rose-600 absolute -top-0.5 -right-0.5" />
                                ) : null}
                                {hasUnitOverride ? (
                                  <span className="w-1.5 h-1.5 rounded-full bg-amber-500 absolute -bottom-0.5 -right-0.5" />
                                ) : null}
                              </button>
                              {!isExcelCompactMode && (
                                <>
                                  {cell.extraHours && cell.extraHours > 0 ? (
                                    <div className="text-[8px] xl:text-[9px] font-semibold text-teal-700 leading-none mt-0.5 tabular-nums truncate">
                                      +{cell.extraHours}h
                                    </div>
                                  ) : cell.abonedHours && cell.abonedHours > 0 ? (
                                    <div className="text-[8px] font-semibold text-sky-700 leading-none mt-0.5 truncate">
                                      DEC
                                    </div>
                                  ) : cell.extraHours && cell.extraHours < 0 && cell.status !== 'BH' ? (
                                    <div className="text-[8px] xl:text-[9px] font-semibold text-rose-700 leading-none mt-0.5 tabular-nums truncate">
                                      {cell.extraHours}h
                                    </div>
                                  ) : null}
                                </>
                              )}
                            </td>
                          );
                        })}

                        {/* Colunas de Totais */}
                        <td className="px-0 py-1 text-center text-[10px] xl:text-xs font-semibold text-slate-800 bg-slate-50/50 border-l border-slate-200 tabular-nums">
                          {workShiftsTotal}
                        </td>
                        <td className="px-0 py-1 text-center text-[10px] xl:text-xs font-medium text-slate-600 bg-slate-50/30 border-l border-slate-100 tabular-nums">
                          {folgasTotal}
                        </td>
                        <td className="px-0 py-1 text-center text-[10px] xl:text-xs font-semibold text-teal-700 bg-teal-50/20 border-l border-slate-100 tabular-nums">
                          {bhTotal}
                        </td>
                        <td
                          className={`px-0 py-1 text-center text-[10px] xl:text-xs font-semibold border-l border-slate-100 tabular-nums ${
                            absencesTotal > 0
                              ? 'text-rose-700 bg-rose-50/40'
                              : 'text-slate-400 bg-slate-50/20'
                          }`}
                        >
                          {absencesTotal}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>

                {/* RADAR DE COBERTURA MÍNIMA NO RODAPÉ */}
                <tfoot>
                  <tr className="bg-slate-50 border-t border-slate-200 font-semibold">
                    <td className="sticky left-0 z-10 bg-slate-50 px-2 xl:px-2.5 py-1.5 text-[11px] xl:text-xs text-slate-800 border-r border-slate-200 overflow-hidden shadow-[2px_0_6px_-2px_rgba(15,23,42,0.08)] md:shadow-none">
                      <div className="truncate">Cobertura</div>
                      <div className="text-[9px] xl:text-[10px] font-normal text-slate-500 truncate">
                        Toque p/ folguista
                      </div>
                    </td>
                    {visibleSlots.map((slot, idx) => {
                      const cov = dailyCoverageMap[slot.isoDate];
                      const hasDeficit = cov?.hasDeficit;
                      const isFirstOfSecondFortnight =
                        periodViewMode === 'CYCLE_16_15_FULL' &&
                        slot.fortnightPart === 2 &&
                        idx > 0 &&
                        visibleSlots[idx - 1]?.fortnightPart === 1;
                      const stackCoverage = visibleSlots.length > 16;

                      return (
                        <td
                          key={slot.isoDate}
                          className={`px-0.5 md:px-[1px] py-1 text-center border-r border-slate-200 ${
                            isFirstOfSecondFortnight ? 'border-l-2 border-l-teal-700/40' : ''
                          }`}
                        >
                          <button
                            type="button"
                            onClick={() => setCoverageSlotModal(slot)}
                            className={`w-[28px] md:w-full md:max-w-[34px] mx-auto py-0.5 px-0 rounded-[4px] text-[9px] xl:text-[10px] font-semibold border tabular-nums leading-none cursor-pointer ${
                              hasDeficit
                                ? 'bg-rose-50 text-rose-700 border-rose-200 hover:bg-rose-100'
                                : 'bg-teal-50 text-teal-700 border-teal-200 hover:bg-teal-100'
                            }`}
                            title={
                              hasDeficit
                                ? `Déficit em ${slot.shortDateLabel}: ${cov.scheduledCount}/${cov.minRequired} escalados. Toque para ver quem está de folga.`
                                : `Cobertura atingida em ${slot.shortDateLabel}: ${cov.scheduledCount}/${cov.minRequired}`
                            }
                          >
                            {stackCoverage ? (
                              <>
                                <span className="2xl:hidden block leading-none">
                                  {cov.scheduledCount}
                                </span>
                                <span className="2xl:hidden block text-[8px] opacity-75 leading-none mt-0.5">
                                  /{cov.minRequired}
                                </span>
                                <span className="hidden 2xl:inline">
                                  {cov.scheduledCount}/{cov.minRequired}
                                </span>
                              </>
                            ) : (
                              `${cov.scheduledCount}/${cov.minRequired}`
                            )}
                          </button>
                        </td>
                      );
                    })}
                    <td
                      colSpan={4}
                      className="bg-slate-50 border-l border-slate-200 text-center text-[10px] xl:text-[11px] text-slate-500 px-1 tabular-nums truncate"
                    >
                      {filteredEmployees.length} prof.
                    </td>
                  </tr>
                </tfoot>
              </table>
            </div>
          </>
        )}
      </section>

      {/* Rodapé de Assinatura e Carimbo para Impressão A4 */}
      <div className="hidden print-only mt-10 pt-6">
        <div className="grid grid-cols-3 gap-12 text-center text-xs text-slate-700">
          <div>
            <div className="border-t border-slate-800 pt-2 font-bold">
              {state.manager.name || 'Supervisor Responsável'}
            </div>
            <div>
              {state.manager.role} · Setor {state.manager.sectorName}
            </div>
          </div>
          <div>
            <div className="border-t border-slate-800 pt-2 font-bold">
              Coordenação / Diretoria Clínica
            </div>
            <div>{state.manager.hospitalName}</div>
          </div>
          <div>
            <div className="border-t border-slate-800 pt-2 font-bold">
              Recursos Humanos / Departamento Pessoal
            </div>
            <div>Visto e Carimbo Institucional</div>
          </div>
        </div>
      </div>

      {/* MODAL DE AÇÃO NA CÉLULA (Alterar Plantão, Permuta ou Hora Extra) */}
      {editingCell && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4 no-print">
          <div className="bg-white rounded-[12px] max-w-lg w-full border border-[#E7E2D9] shadow-2xl overflow-hidden">
            <div className="bg-[#0C3A3E] text-white px-6 py-4 flex items-center justify-between">
              <div>
                <p className="text-xs text-[#A9CED0] font-semibold">
                  Dia {String(editingCell.slot.day).padStart(2, '0')} de{' '}
                  {MONTH_NAMES[editingCell.slot.monthIndex0]} de {editingCell.slot.year} (
                  {editingCell.slot.shortDateLabel})
                </p>
                <h3 className="font-display text-base font-bold text-white mt-0.5">
                  {editingCell.employee.name}
                </h3>
                <p className="text-xs text-white/70">
                  {editingCell.employee.role} · {getUnitName(editingCell.employee.unitId)}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setEditingCell(null)}
                className="p-2 rounded-lg bg-white/10 text-white/70 hover:text-white cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Abas do Modal */}
            <div className="grid grid-cols-3 gap-1 p-2 bg-slate-100 border-b border-slate-200">
              <button
                type="button"
                onClick={() => setModalTab('STATUS')}
                className={`py-2 px-3 rounded-xl text-xs font-bold transition-colors cursor-pointer ${
                  modalTab === 'STATUS'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Status do Dia
              </button>
              <button
                type="button"
                onClick={() => setModalTab('PERMUTA')}
                className={`py-2 px-3 rounded-xl text-xs font-bold transition-colors cursor-pointer ${
                  modalTab === 'PERMUTA'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Troca (Permuta)
              </button>
              <button
                type="button"
                onClick={() => setModalTab('HORA_EXTRA')}
                className={`py-2 px-3 rounded-xl text-xs font-bold transition-colors cursor-pointer ${
                  modalTab === 'HORA_EXTRA'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Horário / Declaração
              </button>
            </div>

            <form onSubmit={handleSaveCellAction} className="p-6 space-y-4 max-h-[75vh] overflow-y-auto">
              {modalTab === 'STATUS' && (
                <>
                  <div>
                    <label className="block text-xs font-bold text-slate-700 mb-2">
                      Selecione o Status na Escala ({editingCell.slot.shortDateLabel})
                    </label>
                    <div className="grid grid-cols-2 gap-2.5">
                      {(['D', 'N', 'F', 'BH', 'FA', 'AT', 'FE'] as ShiftStatus[]).map((st) => {
                        const meta = SHIFT_STATUS_META[st];
                        const isSelected = cellStatus === st;
                        return (
                          <button
                            key={st}
                            type="button"
                            onClick={() => setCellStatus(st)}
                            className={`p-3 rounded-xl border text-left flex items-center gap-2.5 transition-all cursor-pointer ${
                              isSelected
                                ? 'border-teal-600 bg-teal-50/70 ring-2 ring-teal-600/20'
                                : 'border-slate-200 hover:bg-slate-50'
                            }`}
                          >
                            <span
                              className={`w-7 h-7 rounded-lg text-xs font-bold flex items-center justify-center shrink-0 ${meta.bgClass} ${meta.textClass}`}
                            >
                              {meta.code}
                            </span>
                            <span className="text-xs font-bold text-slate-800 leading-tight">
                              {meta.label}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {cellStatus === 'BH' && (() => {
                    const prevBhDelta =
                      editingCell.currentCell.status === 'BH' &&
                      (editingCell.currentCell.extraHours || 0) < 0
                        ? Number(editingCell.currentCell.extraHours)
                        : 0;
                    const deductVal = Math.max(0.5, Number(bhDeductHoursInput) || 0);
                    const projectedBalance =
                      Math.round(
                        (editingCell.employee.hourBankBalance + (-deductVal - prevBhDelta)) * 100
                      ) / 100;

                    return (
                      <div className="p-4 rounded-xl bg-teal-50 border border-teal-200 space-y-3">
                        <div className="flex items-start gap-2.5 text-xs text-teal-950">
                          <Clock className="w-4 h-4 text-teal-700 shrink-0 mt-0.5" />
                          <div>
                            <p className="font-semibold">
                              Folga por Banco de Horas (BH) — Colaborador não vem neste dia
                            </p>
                            <p className="text-[11px] text-teal-800 mt-0.5 tabular-nums">
                              Saldo atual:{' '}
                              <strong>
                                {formatHourBankBalance(editingCell.employee.hourBankBalance)}
                              </strong>{' '}
                              → Saldo após desconto (-{formatDecimalHoursPtBr(deductVal)}):{' '}
                              <strong
                                className={
                                  projectedBalance < 0 ? 'text-rose-700' : 'text-teal-900'
                                }
                              >
                                {formatHourBankBalance(projectedBalance)}
                              </strong>
                            </p>
                          </div>
                        </div>

                        <div>
                          <label className="block text-xs font-semibold text-teal-900 mb-1.5">
                            Horas a descontar do Banco de Horas (-)
                          </label>
                          <div className="flex flex-wrap items-center gap-2">
                            <input
                              type="number"
                              min={0.5}
                              max={24}
                              step={0.5}
                              value={bhDeductHoursInput}
                              onChange={(e) => setBhDeductHoursInput(Number(e.target.value))}
                              className="w-28 px-3 py-2 rounded-lg border border-teal-300 bg-white text-sm font-semibold text-slate-900 tabular-nums"
                            />
                            <div className="flex flex-wrap items-center gap-1.5">
                              {[4, 6, 8, 12].map((preset) => (
                                <button
                                  key={preset}
                                  type="button"
                                  onClick={() => setBhDeductHoursInput(preset)}
                                  className={`px-2.5 py-1.5 rounded-lg text-xs font-semibold border cursor-pointer tabular-nums ${
                                    bhDeductHoursInput === preset
                                      ? 'bg-teal-700 text-white border-teal-700'
                                      : 'bg-white text-teal-900 border-teal-200 hover:bg-teal-100'
                                  }`}
                                >
                                  -{preset}h
                                </button>
                              ))}
                            </div>
                          </div>
                        </div>
                      </div>
                    );
                  })()}

                  {state.units.length > 1 && (
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        Setor apenas neste dia ({editingCell.slot.shortDateLabel} — não altera os outros dias)
                      </label>
                      <select
                        value={cellUnitId || editingCell.employee.unitId}
                        onChange={(e) => setCellUnitId(e.target.value)}
                        className="appearance-none w-full min-w-0 max-w-full box-border bg-white border border-slate-300 rounded-lg px-3 py-2 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-700"
                      >
                        {state.units.map((u) => (
                          <option key={u.id} value={u.id}>
                            {u.name}
                            {u.id === editingCell.employee.unitId ? ' (Setor original)' : ''}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}

                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      Observação / Justificativa (opcional)
                    </label>
                    <input
                      type="text"
                      value={cellNote}
                      onChange={(e) => setCellNote(e.target.value)}
                      placeholder="Ex: Cobrindo setor de urgência, atestado entregue..."
                      className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-700"
                    />
                  </div>
                </>
              )}

              {modalTab === 'PERMUTA' && (
                <div className="space-y-4">
                  <div className="p-3.5 rounded-xl bg-violet-50 border border-violet-200 text-xs text-violet-900 flex items-start gap-2.5">
                    <ArrowLeftRight className="w-4 h-4 text-violet-700 shrink-0 mt-0.5" />
                    <span>
                      Ao registrar a permuta, ambos os colaboradores terão o dia atualizado como{' '}
                      <strong>TR (Permuta)</strong> e o registro ficará salvo no histórico.
                    </span>
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      Qual colega vai cobrir este plantão?
                    </label>
                    <select
                      value={swapPartnerId}
                      onChange={(e) => setSwapPartnerId(e.target.value)}
                      className="appearance-none w-full min-w-0 max-w-full box-border bg-white border border-slate-300 rounded-lg px-3 py-2 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-700"
                    >
                      {state.employees
                        .filter((e) => e.active && e.id !== editingCell.employee.id)
                        .map((colleague) => (
                          <option key={colleague.id} value={colleague.id}>
                            {colleague.name} ({colleague.role})
                          </option>
                        ))}
                    </select>
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      Data de Devolução do Plantão
                    </label>
                    <input
                      type="date"
                      value={swapReturnDate}
                      onChange={(e) => setSwapReturnDate(e.target.value)}
                      className="appearance-none w-full min-w-0 max-w-full box-border bg-white border border-slate-300 rounded-lg px-3 py-2 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-700 tabular-nums"
                    />
                  </div>
                </div>
              )}

              {modalTab === 'HORA_EXTRA' && (
                <div className="space-y-4">
                  <div className="grid grid-cols-2 gap-2 p-1.5 rounded-xl bg-slate-100 border border-slate-200 [&>*]:min-w-0">
                    <button
                      type="button"
                      onClick={() => setHourTabMode('CREDITO')}
                      className={`py-2 px-2.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer text-left ${
                        hourTabMode === 'CREDITO'
                          ? 'bg-teal-700 text-white shadow-xs'
                          : 'text-slate-700 hover:bg-white/60'
                      }`}
                    >
                      <div>1. Ficou até mais tarde</div>
                      <div className="text-[10px] font-normal opacity-85">
                        Soma Hora Extra (+BH)
                      </div>
                    </button>

                    <button
                      type="button"
                      onClick={() => setHourTabMode('DECLARACAO_HORAS')}
                      className={`py-2 px-2.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer text-left ${
                        hourTabMode === 'DECLARACAO_HORAS'
                          ? 'bg-teal-700 text-white shadow-xs'
                          : 'text-slate-700 hover:bg-white/60'
                      }`}
                    >
                      <div>2. Entrou tarde c/ Declaração</div>
                      <div className="text-[10px] font-normal opacity-85">
                        Abona horas c/ comprovante
                      </div>
                    </button>

                    <button
                      type="button"
                      onClick={() => setHourTabMode('ATRASO_BH')}
                      className={`py-2 px-2.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer text-left ${
                        hourTabMode === 'ATRASO_BH'
                          ? 'bg-rose-700 text-white shadow-xs'
                          : 'text-slate-700 hover:bg-white/60'
                      }`}
                    >
                      <div>3. Atraso s/ Declaração</div>
                      <div className="text-[10px] font-normal opacity-85">
                        Desconta horas (-BH)
                      </div>
                    </button>

                    <button
                      type="button"
                      onClick={() => setHourTabMode('DESCONTO_BH')}
                      className={`py-2 px-2.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer text-left ${
                        hourTabMode === 'DESCONTO_BH'
                          ? 'bg-slate-900 text-white shadow-xs'
                          : 'text-slate-700 hover:bg-white/60'
                      }`}
                    >
                      <div>4. Folga Dia Inteiro (BH)</div>
                      <div className="text-[10px] font-normal opacity-85">
                        Marca BH e desconta plantão
                      </div>
                    </button>
                  </div>

                  {hourTabMode === 'CREDITO' && (
                    <div className="space-y-3">
                      <div className="p-3.5 rounded-xl bg-teal-50 border border-teal-200 text-xs text-teal-950 flex items-start gap-2.5">
                        <Clock className="w-4 h-4 text-teal-700 shrink-0 mt-0.5" />
                        <span>
                          Registre quando {editingCell.employee.name.split(' ')[0]}{' '}
                          <strong>ficou até mais tarde</strong> ou fez hora extra. O tempo é somado automaticamente ao Banco de Horas (Saldo atual:{' '}
                          <strong className="tabular-nums">
                            {formatHourBankBalance(editingCell.employee.hourBankBalance)}
                          </strong>
                          ).
                        </span>
                      </div>

                      <div className="grid grid-cols-2 gap-3 bg-slate-50 p-3 rounded-xl border border-slate-200 [&>*]:min-w-0">
                        <div>
                          <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                            Horário Previsto de Saída
                          </label>
                          <input
                            type="time"
                            value={cellPlannedEnd}
                            onChange={(e) => {
                              const val = e.target.value;
                              setCellPlannedEnd(val);
                              const diff = computeHoursDiffBetweenTimes(val, cellActualEnd);
                              if (diff > 0) setExtraHoursInput(diff);
                            }}
                            className="appearance-none w-full min-w-0 max-w-full box-border bg-white border border-slate-300 rounded-lg px-3 py-2 text-sm font-semibold text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-700 tabular-nums"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] font-semibold text-teal-800 mb-1">
                            Horário Real que Saiu
                          </label>
                          <input
                            type="time"
                            value={cellActualEnd}
                            onChange={(e) => {
                              const val = e.target.value;
                              setCellActualEnd(val);
                              const diff = computeHoursDiffBetweenTimes(cellPlannedEnd, val);
                              if (diff > 0) setExtraHoursInput(diff);
                            }}
                            className="appearance-none w-full min-w-0 max-w-full box-border bg-white border border-teal-700 rounded-lg px-3 py-2 text-sm font-semibold text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-700 tabular-nums"
                          />
                        </div>
                      </div>

                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1.5 tabular-nums">
                          Horas a Somar no Banco de Horas (+{formatDecimalHoursPtBr(extraHoursInput)})
                        </label>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <input
                            type="number"
                            min={0.25}
                            max={24}
                            step={0.25}
                            value={extraHoursInput}
                            onChange={(e) => setExtraHoursInput(Number(e.target.value))}
                            className="w-24 px-3 py-2 rounded-lg border border-slate-300 bg-white text-sm font-semibold text-slate-900 tabular-nums"
                          />
                          {[0.5, 1, 1.5, 2, 3, 4, 6, 12].map((preset) => (
                            <button
                              key={preset}
                              type="button"
                              onClick={() => setExtraHoursInput(preset)}
                              className={`px-2.5 py-1.5 rounded-lg text-xs font-semibold border cursor-pointer tabular-nums ${
                                extraHoursInput === preset
                                  ? 'bg-teal-700 text-white border-teal-700'
                                  : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                              }`}
                            >
                              +{formatDecimalHoursPtBr(preset)}
                            </button>
                          ))}
                        </div>
                      </div>

                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1">
                          Motivo / Observação (opcional)
                        </label>
                        <input
                          type="text"
                          value={cellNote}
                          onChange={(e) => setCellNote(e.target.value)}
                          placeholder="Ex: Ficou até mais tarde para finalizar atendimento / cobrir setor..."
                          className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-700"
                        />
                      </div>
                    </div>
                  )}

                  {hourTabMode === 'DECLARACAO_HORAS' && (
                    <div className="space-y-3">
                      <div className="p-3.5 rounded-xl bg-teal-50 border border-teal-200 text-xs text-teal-950 flex items-start gap-2.5">
                        <Clock className="w-4 h-4 text-teal-700 shrink-0 mt-0.5" />
                        <span>
                          Registre quando {editingCell.employee.name.split(' ')[0]}{' '}
                          <strong>entrou mais tarde ou saiu mais cedo e entregou Declaração de Horas</strong>. As horas ficam <strong>abonadas</strong> (não desconta do Banco de Horas) e o horário real fica salvo no prontuário e na escala.
                        </span>
                      </div>

                      <div className="grid grid-cols-2 gap-2 [&>*]:min-w-0">
                        <button
                          type="button"
                          onClick={() => setCellLateOrEarlyMode('ENTROU_MAIS_TARDE')}
                          className={`py-2 px-3 rounded-lg border text-xs font-semibold cursor-pointer ${
                            cellLateOrEarlyMode === 'ENTROU_MAIS_TARDE'
                              ? 'bg-teal-700 text-white border-teal-700'
                              : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                          }`}
                        >
                          Entrou mais tarde
                        </button>
                        <button
                          type="button"
                          onClick={() => setCellLateOrEarlyMode('SAIU_MAIS_CEDO')}
                          className={`py-2 px-3 rounded-lg border text-xs font-semibold cursor-pointer ${
                            cellLateOrEarlyMode === 'SAIU_MAIS_CEDO'
                              ? 'bg-teal-700 text-white border-teal-700'
                              : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                          }`}
                        >
                          Saiu mais cedo
                        </button>
                      </div>

                      <div className="grid grid-cols-2 gap-3 bg-slate-50 p-3 rounded-xl border border-slate-200 [&>*]:min-w-0">
                        <div>
                          <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                            {cellLateOrEarlyMode === 'ENTROU_MAIS_TARDE'
                              ? 'Horário Previsto de Entrada'
                              : 'Horário Previsto de Saída'}
                          </label>
                          <input
                            type="time"
                            value={
                              cellLateOrEarlyMode === 'ENTROU_MAIS_TARDE'
                                ? cellPlannedStart
                                : cellPlannedEnd
                            }
                            onChange={(e) => {
                              const val = e.target.value;
                              if (cellLateOrEarlyMode === 'ENTROU_MAIS_TARDE') {
                                setCellPlannedStart(val);
                                const diff = computeHoursDiffBetweenTimes(val, cellActualStart);
                                if (diff > 0) setExtraHoursInput(diff);
                              } else {
                                setCellPlannedEnd(val);
                                const diff = computeHoursDiffBetweenTimes(cellActualEnd, val);
                                if (diff > 0) setExtraHoursInput(diff);
                              }
                            }}
                            className="appearance-none w-full min-w-0 max-w-full box-border bg-white border border-slate-300 rounded-lg px-3 py-2 text-sm font-semibold text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-700 tabular-nums"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] font-semibold text-teal-800 mb-1">
                            {cellLateOrEarlyMode === 'ENTROU_MAIS_TARDE'
                              ? 'Horário Real que Entrou'
                              : 'Horário Real que Saiu'}
                          </label>
                          <input
                            type="time"
                            value={
                              cellLateOrEarlyMode === 'ENTROU_MAIS_TARDE'
                                ? cellActualStart
                                : cellActualEnd
                            }
                            onChange={(e) => {
                              const val = e.target.value;
                              if (cellLateOrEarlyMode === 'ENTROU_MAIS_TARDE') {
                                setCellActualStart(val);
                                const diff = computeHoursDiffBetweenTimes(cellPlannedStart, val);
                                if (diff > 0) setExtraHoursInput(diff);
                              } else {
                                setCellActualEnd(val);
                                const diff = computeHoursDiffBetweenTimes(val, cellPlannedEnd);
                                if (diff > 0) setExtraHoursInput(diff);
                              }
                            }}
                            className="appearance-none w-full min-w-0 max-w-full box-border bg-white border border-teal-700 rounded-lg px-3 py-2 text-sm font-semibold text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-700 tabular-nums"
                          />
                        </div>
                      </div>

                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1.5 tabular-nums">
                          Horas Abonadas pela Declaração ({formatDecimalHoursPtBr(extraHoursInput)})
                        </label>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <input
                            type="number"
                            min={0.25}
                            max={12}
                            step={0.25}
                            value={extraHoursInput}
                            onChange={(e) => setExtraHoursInput(Number(e.target.value))}
                            className="w-24 px-3 py-2 rounded-lg border border-slate-300 bg-white text-sm font-semibold text-slate-900 tabular-nums"
                          />
                          {[0.5, 1, 1.5, 2, 3, 4].map((preset) => (
                            <button
                              key={preset}
                              type="button"
                              onClick={() => setExtraHoursInput(preset)}
                              className={`px-2.5 py-1.5 rounded-lg text-xs font-semibold border cursor-pointer tabular-nums ${
                                extraHoursInput === preset
                                  ? 'bg-teal-700 text-white border-teal-700'
                                  : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                              }`}
                            >
                              {formatDecimalHoursPtBr(preset)}
                            </button>
                          ))}
                        </div>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 [&>*]:min-w-0">
                        <button
                          type="button"
                          onClick={() => setCellDeclarationDelivered(true)}
                          className={`p-2.5 rounded-lg border text-left text-xs font-semibold cursor-pointer flex items-center gap-2 ${
                            cellDeclarationDelivered
                              ? 'bg-teal-700 text-white border-teal-700'
                              : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                          }`}
                        >
                          <Check className="w-4 h-4 shrink-0" />
                          <span>Entregou Declaração de Horas</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setCellDeclarationDelivered(false)}
                          className={`p-2.5 rounded-lg border text-left text-xs font-semibold cursor-pointer flex items-center gap-2 ${
                            !cellDeclarationDelivered
                              ? 'bg-amber-50 text-amber-800 border-amber-300'
                              : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                          }`}
                        >
                          <Clock className="w-4 h-4 shrink-0" />
                          <span>Pendente entregar o papel</span>
                        </button>
                      </div>

                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1">
                          Observação (opcional)
                        </label>
                        <input
                          type="text"
                          value={cellNote}
                          onChange={(e) => setCellNote(e.target.value)}
                          placeholder="Ex: Consulta médica / exame laboratorial pela manhã..."
                          className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-700"
                        />
                      </div>
                    </div>
                  )}

                  {hourTabMode === 'ATRASO_BH' && (
                    <div className="space-y-3">
                      <div className="p-3.5 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-950 flex items-start gap-2.5">
                        <Clock className="w-4 h-4 text-rose-700 shrink-0 mt-0.5" />
                        <span>
                          Registre quando {editingCell.employee.name.split(' ')[0]} entrou mais tarde ou saiu mais cedo <strong>sem declaração médica</strong>. As horas serão descontadas do Banco de Horas (Saldo atual:{' '}
                          <strong className="tabular-nums">
                            {formatHourBankBalance(editingCell.employee.hourBankBalance)}
                          </strong>
                          ).
                        </span>
                      </div>

                      <div className="grid grid-cols-2 gap-3 bg-slate-50 p-3 rounded-xl border border-slate-200 [&>*]:min-w-0">
                        <div>
                          <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                            Horário Previsto de Entrada
                          </label>
                          <input
                            type="time"
                            value={cellPlannedStart}
                            onChange={(e) => {
                              const val = e.target.value;
                              setCellPlannedStart(val);
                              const diff = computeHoursDiffBetweenTimes(val, cellActualStart);
                              if (diff > 0) setExtraHoursInput(diff);
                            }}
                            className="appearance-none w-full min-w-0 max-w-full box-border bg-white border border-slate-300 rounded-lg px-3 py-2 text-sm font-semibold text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-700 tabular-nums"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] font-semibold text-rose-700 mb-1">
                            Horário Real que Entrou
                          </label>
                          <input
                            type="time"
                            value={cellActualStart}
                            onChange={(e) => {
                              const val = e.target.value;
                              setCellActualStart(val);
                              const diff = computeHoursDiffBetweenTimes(cellPlannedStart, val);
                              if (diff > 0) setExtraHoursInput(diff);
                            }}
                            className="appearance-none w-full min-w-0 max-w-full box-border bg-white border border-rose-500 rounded-lg px-3 py-2 text-sm font-semibold text-slate-900 focus:outline-none focus:ring-2 focus:ring-rose-500/20 focus:border-rose-600 tabular-nums"
                          />
                        </div>
                      </div>

                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1.5 tabular-nums">
                          Horas a Descontar do Banco de Horas (-{formatDecimalHoursPtBr(extraHoursInput)})
                        </label>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <input
                            type="number"
                            min={0.25}
                            max={12}
                            step={0.25}
                            value={extraHoursInput}
                            onChange={(e) => setExtraHoursInput(Number(e.target.value))}
                            className="w-24 px-3 py-2 rounded-lg border border-slate-300 bg-white text-sm font-semibold text-slate-900 tabular-nums"
                          />
                          {[0.5, 1, 1.5, 2, 3, 4].map((preset) => (
                            <button
                              key={preset}
                              type="button"
                              onClick={() => setExtraHoursInput(preset)}
                              className={`px-2.5 py-1.5 rounded-lg text-xs font-semibold border cursor-pointer tabular-nums ${
                                extraHoursInput === preset
                                  ? 'bg-rose-700 text-white border-rose-700'
                                  : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                              }`}
                            >
                              -{formatDecimalHoursPtBr(preset)}
                            </button>
                          ))}
                        </div>
                      </div>

                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1">
                          Observação (opcional)
                        </label>
                        <input
                          type="text"
                          value={cellNote}
                          onChange={(e) => setCellNote(e.target.value)}
                          placeholder="Ex: Entrou mais tarde por motivo particular (descontar do BH)"
                          className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-700"
                        />
                      </div>
                    </div>
                  )}

                  {hourTabMode === 'DESCONTO_BH' && (
                    <>
                      <div className="p-3.5 rounded-xl bg-teal-50 border border-teal-200 text-xs text-teal-950 flex items-start gap-2.5">
                        <Clock className="w-4 h-4 text-teal-700 shrink-0 mt-0.5" />
                        <span>
                          Marca o dia na escala como <strong>BH (Banco de Horas)</strong> indicando que o colaborador foi dispensado o dia todo e desconta automaticamente do saldo (Saldo atual:{' '}
                          <strong className="tabular-nums">
                            {formatHourBankBalance(editingCell.employee.hourBankBalance)}
                          </strong>
                          ).
                        </span>
                      </div>

                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                          Horas a Descontar do Banco de Horas (-)
                        </label>
                        <div className="flex flex-wrap items-center gap-2">
                          <input
                            type="number"
                            min={0.5}
                            max={24}
                            step={0.5}
                            value={bhDeductHoursInput}
                            onChange={(e) => setBhDeductHoursInput(Number(e.target.value))}
                            className="w-28 px-3 py-2 rounded-lg border border-slate-300 bg-white text-sm font-semibold text-slate-900 tabular-nums"
                          />
                          {[4, 6, 8, 12].map((preset) => (
                            <button
                              key={preset}
                              type="button"
                              onClick={() => setBhDeductHoursInput(preset)}
                              className={`px-3 py-2 rounded-lg text-xs font-semibold border cursor-pointer tabular-nums ${
                                bhDeductHoursInput === preset
                                  ? 'bg-teal-700 text-white border-teal-700'
                                  : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                              }`}
                            >
                              -{preset}h
                            </button>
                          ))}
                        </div>
                      </div>

                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1">
                          Observação (opcional)
                        </label>
                        <input
                          type="text"
                          value={cellNote}
                          onChange={(e) => setCellNote(e.target.value)}
                          placeholder="Ex: Folga BH concedida pela supervisão"
                          className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-700"
                        />
                      </div>
                    </>
                  )}
                </div>
              )}

              <div className="flex items-center justify-between pt-3 border-t border-slate-200">
                <button
                  type="button"
                  onClick={() => {
                    const empId = editingCell.employee.id;
                    setEditingCell(null);
                    onOpenEmployeeModal(empId);
                  }}
                  className="text-xs font-semibold text-teal-700 hover:underline cursor-pointer"
                >
                  Abrir Prontuário Completo →
                </button>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setEditingCell(null)}
                    className="px-4 py-2 rounded-lg bg-white border border-slate-300 text-slate-700 hover:bg-slate-50 text-xs font-medium cursor-pointer"
                  >
                    Cancelar
                  </button>
                  <button
                    type="submit"
                    className="px-4 py-2 rounded-lg bg-[#0C3A3E] hover:bg-[#147A7C] text-white text-xs font-semibold transition-colors cursor-pointer"
                  >
                    Salvar na Escala
                  </button>
                </div>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL DO RADAR DE COBERTURA (Sugere Folguistas do Dia para Cobrir Déficit) */}
      {coverageSlotModal !== null && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4 no-print">
          <div className="bg-white rounded-2xl max-w-lg w-full border border-slate-200 shadow-2xl overflow-hidden">
            <div className="bg-[#0C3A3E] text-white px-6 py-4 flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <Calendar className="w-5 h-5 text-teal-400" />
                <div>
                  <h3 className="text-base font-semibold text-white tabular-nums">
                    Radar de Cobertura — Dia {coverageSlotModal.shortDateLabel}/
                    {coverageSlotModal.year}
                  </h3>
                  <p className="text-xs text-white/70 tabular-nums">
                    Escalados: {dailyCoverageMap[coverageSlotModal.isoDate]?.scheduledCount} ·
                    Mínimo necessário: {dailyCoverageMap[coverageSlotModal.isoDate]?.minRequired}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setCoverageSlotModal(null)}
                className="p-2 rounded-lg bg-white/10 text-white/70 hover:text-white cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-6 space-y-4 max-h-[420px] overflow-y-auto">
              <p className="text-xs text-slate-600">
                Profissionais que estão de <strong>Folga (F)</strong> neste dia (
                {coverageSlotModal.shortDateLabel}) e disponíveis para convocação ou cobertura
                rápida:
              </p>

              {(() => {
                const availableFolguistas = state.employees.filter((emp) => {
                  if (!emp.active) return false;
                  const cell = getCellForEmployeeSlot(emp, coverageSlotModal);
                  return cell.status === 'F';
                });

                if (availableFolguistas.length === 0) {
                  return (
                    <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-600 text-center">
                      Nenhum colaborador está com status de Folga neste dia.
                    </div>
                  );
                }

                return (
                  <div className="space-y-2">
                    {availableFolguistas.map((emp) => (
                      <div
                        key={emp.id}
                        className="p-3 rounded-xl border border-slate-200 flex items-center justify-between gap-3 hover:bg-slate-50"
                      >
                        <div>
                          <p className="text-xs font-semibold text-slate-900">{emp.name}</p>
                          <p className="text-[11px] text-slate-500 tabular-nums">
                            {emp.role} · {getUnitName(emp.unitId)} · Saldo BH:{' '}
                            {formatHourBankBalance(emp.hourBankBalance)}
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            const shiftCode: ShiftStatus =
                              emp.defaultShift === 'Noturno' ? 'N' : 'D';
                            onUpdateScheduleCell(
                              coverageSlotModal.year,
                              coverageSlotModal.monthIndex0,
                              emp.id,
                              coverageSlotModal.day,
                              {
                                status: shiftCode,
                                extraHours: 12,
                                note: `Convocado pelo Radar de Cobertura Mínima em ${coverageSlotModal.shortDateLabel} (+12h)`,
                              },
                              { extraHoursDelta: 12 }
                            );
                          }}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#0C3A3E] hover:bg-[#147A7C] text-white text-xs font-semibold cursor-pointer shrink-0"
                        >
                          <UserPlus className="w-3.5 h-3.5" />
                          <span>Escalar no Dia</span>
                        </button>
                      </div>
                    ))}
                  </div>
                );
              })()}
            </div>
          </div>
        </div>
      )}

      {/* MODAL DE IMPORTAÇÃO DIRETA DE ESCALA (COPIA A ESCALA DO ARQUIVO PARA O APLICATIVO) */}
      {isImportModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-3 md:p-6 overflow-y-auto">
          <div className="bg-white rounded-[12px] max-w-6xl w-full border border-[#E7E2D9] shadow-2xl overflow-hidden my-auto flex flex-col max-h-[92vh]">
            {/* Cabeçalho do Modal */}
            <div className="bg-[#0C3A3E] text-white px-5 py-4 flex items-center justify-between gap-3 shrink-0">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-lg bg-white/10 border border-white/20 flex items-center justify-center text-[#A9CED0] shrink-0">
                  <FileUp className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="font-display text-sm md:text-base font-bold">
                    Importar Escala Pronta para o Aplicativo
                  </h3>
                  <p className="text-xs text-white/70">
                    Envie sua planilha Excel, Word, PDF ou Foto da escala e o sistema copiará os plantões e folgas dia a dia para{' '}
                    <strong className="text-teal-300">
                      {MONTH_NAMES[selectedMonth0]} / {MONTH_NAMES[nextYm.monthIndex0]} ({fullCycleRangeLabel})
                    </strong>
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setIsImportModalOpen(false)}
                className="p-2 rounded-lg bg-white/10 text-white/70 hover:text-white cursor-pointer shrink-0"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Corpo do Modal */}
            <div className="p-5 overflow-y-auto space-y-5 flex-1">
              {/* Seletor de Ciclo Quinzenal de Destino + Upload de Arquivo */}
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-stretch">
                <div className="lg:col-span-5 bg-slate-50 rounded-2xl border border-slate-200 p-4 flex flex-col justify-between space-y-3">
                  <div>
                    <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500 block">
                      1. Quinzena de Destino no Sistema
                    </span>
                    <p className="text-xs text-slate-600 mt-0.5">
                      Confirme em qual ciclo quinzenal (16 a 15) a escala do arquivo será aplicada:
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <select
                      value={selectedMonth0}
                      onChange={(e) => setSelectedMonth0(Number(e.target.value))}
                      className="flex-1 bg-white border border-slate-300 rounded-xl px-3 py-2 text-base font-bold text-slate-900 cursor-pointer"
                    >
                      {MONTH_NAMES.map((mName, idx) => {
                        const nxtIdx = (idx + 1) % 12;
                        return (
                          <option key={mName} value={idx}>
                            {mName} / {MONTH_NAMES[nxtIdx]} (16/{MONTH_SHORT[idx]} a 15/
                            {MONTH_SHORT[nxtIdx]})
                          </option>
                        );
                      })}
                    </select>

                    <select
                      value={selectedYear}
                      onChange={(e) => setSelectedYear(Number(e.target.value))}
                      className="bg-white border border-slate-300 rounded-xl px-3 py-2 text-base font-bold text-slate-900 cursor-pointer"
                    >
                      {availableYears.map((yr) => (
                        <option key={yr} value={yr}>
                          {yr}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="text-[11px] text-slate-500 bg-white rounded-xl p-2.5 border border-slate-200">
                    O sistema identifica automaticamente os nomes dos seus colaboradores já cadastrados (preservando o saldo de Banco de Horas) e copia cada dia da sua escala exatamente como está no arquivo.
                  </div>
                </div>

                {/* Área de Upload do Arquivo da Escala */}
                <div className="lg:col-span-7">
                  <label className="h-full min-h-[150px] border-2 border-dashed border-indigo-300 hover:border-indigo-500 bg-indigo-50/40 hover:bg-indigo-50/80 transition-colors rounded-2xl p-5 flex flex-col items-center justify-center text-center cursor-pointer">
                    <input
                      type="file"
                      accept=".xlsx,.xls,.csv,.ods,.docx,.doc,.pdf,image/*"
                      className="hidden"
                      disabled={isAnalyzingScheduleFile}
                      onChange={async (e) => {
                        const file = e.target.files?.[0];
                        e.target.value = '';
                        if (!file) return;

                        setImportError(null);
                        setImportedFileName(file.name);
                        setIsAnalyzingScheduleFile(true);

                        try {
                          const base64File = await new Promise<string>((resolve, reject) => {
                            const reader = new FileReader();
                            reader.onload = () => {
                              const res = String(reader.result || '');
                              const commaIdx = res.indexOf(',');
                              resolve(commaIdx >= 0 ? res.slice(commaIdx + 1) : res);
                            };
                            reader.onerror = () => reject(new Error('Falha ao ler arquivo local.'));
                            reader.readAsDataURL(file);
                          });

                          const response = await fetch('/api/extract-schedule', {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({
                              base64File,
                              fileName: file.name,
                              mimeType: file.type || 'application/octet-stream',
                              cycleSlots: fullFortnightSlots.map((s) => ({
                                ymKey: s.ymKey,
                                day: s.day,
                                shortDateLabel: s.shortDateLabel,
                              })),
                              availableUnits: state.units.map((u) => u.name),
                              availableRoles: allRoles,
                            }),
                          });

                          const data = await response.json();
                          if (!response.ok) {
                            throw new Error(
                              data?.error || 'Não foi possível extrair a escala deste arquivo.'
                            );
                          }

                          const extractedRows: ExtractedScheduleRow[] = Array.isArray(data?.rows)
                            ? data.rows
                            : [];

                          if (extractedRows.length === 0) {
                            throw new Error(
                              'Nenhum colaborador ou linha de escala foi encontrado no arquivo enviado.'
                            );
                          }

                          const defaultUnitId =
                            navContext.selectedUnitFilter !== 'TODAS'
                              ? navContext.selectedUnitFilter
                              : state.units[0]?.id || 'unit-default-1';

                          const mappedCandidates: ScheduleImportCandidate[] = extractedRows.map(
                            (row, idx) => {
                              const matchedEmp = matchEmployeeByName(row.name, state.employees);
                              const matchedUnit = row.unitHint
                                ? state.units.find(
                                    (u) =>
                                      u.name.trim().toLowerCase() ===
                                        row.unitHint!.trim().toLowerCase() ||
                                      u.name
                                        .trim()
                                        .toLowerCase()
                                        .includes(row.unitHint!.trim().toLowerCase())
                                  )
                                : undefined;

                              const shift: 'Diurno' | 'Noturno' =
                                row.shiftHint === 'Noturno'
                                  ? 'Noturno'
                                  : row.shiftHint === 'Diurno'
                                  ? 'Diurno'
                                  : matchedEmp?.defaultShift || 'Diurno';

                              const regime: ScheduleRegime =
                                (row.scheduleRegimeHint as ScheduleRegime) ||
                                matchedEmp?.regime ||
                                '12x36_ODD';

                              const tempEmpForFallback: Employee = matchedEmp || {
                                id: `temp-${idx}`,
                                name: row.name,
                                role: row.roleHint || allRoles[0] || 'Técnico de Enfermagem',
                                registrationNumber: row.registrationNumber || '',
                                unitId: matchedUnit?.id || defaultUnitId,
                                regime,
                                defaultShift: shift,
                                workHours:
                                  row.workHoursHint ||
                                  (shift === 'Noturno' ? '19:00 às 07:00' : '07:00 às 19:00'),
                                hourBankBalance: 0,
                                active: true,
                                history: [],
                              };

                              const resolvedDayShifts: Record<string, ShiftStatus> = {};
                              const rawDayMap = row.dayShifts || {};

                              for (const slot of fullFortnightSlots) {
                                const dayPadded = String(slot.day).padStart(2, '0');
                                const directStatus =
                                  rawDayMap[slot.shortDateLabel] ||
                                  rawDayMap[String(slot.day)] ||
                                  rawDayMap[dayPadded];

                                if (
                                  directStatus &&
                                  VALID_IMPORT_SHIFT_ORDER.includes(directStatus as ShiftStatus)
                                ) {
                                  resolvedDayShifts[slot.shortDateLabel] =
                                    directStatus as ShiftStatus;
                                } else {
                                  resolvedDayShifts[slot.shortDateLabel] =
                                    computeRegimeShiftForDay(
                                      tempEmpForFallback,
                                      slot.year,
                                      slot.monthIndex0,
                                      slot.day
                                    );
                                }
                              }

                              return {
                                id: `sched-imp-${Date.now()}-${idx}`,
                                selected: true,
                                rawName: row.name,
                                matchedEmployeeId: matchedEmp ? matchedEmp.id : '__CREATE_NEW__',
                                role:
                                  matchedEmp?.role ||
                                  row.roleHint ||
                                  allRoles[0] ||
                                  'Técnico de Enfermagem',
                                unitId: matchedEmp?.unitId || matchedUnit?.id || defaultUnitId,
                                shift,
                                regime,
                                workHours:
                                  matchedEmp?.workHours ||
                                  row.workHoursHint ||
                                  (shift === 'Noturno' ? '19:00 às 07:00' : '07:00 às 19:00'),
                                dayShifts: resolvedDayShifts,
                              };
                            }
                          );

                          setImportCandidates(mappedCandidates);
                        } catch (err: any) {
                          setImportError(
                            err?.message || 'Erro ao processar o arquivo de escala.'
                          );
                        } finally {
                          setIsAnalyzingScheduleFile(false);
                        }
                      }}
                    />

                    {isAnalyzingScheduleFile ? (
                      <div className="flex flex-col items-center gap-2 py-3">
                        <Loader2 className="w-8 h-8 text-indigo-600 animate-spin" />
                        <p className="text-sm font-bold text-indigo-950">
                          Lendo e copiando sua escala ({importedFileName})...
                        </p>
                        <p className="text-xs text-slate-600">
                          Identificando colaboradores e os plantões/folgas de cada dia (16 a 15)
                        </p>
                      </div>
                    ) : (
                      <>
                        <div className="w-11 h-11 rounded-2xl bg-indigo-600 text-white flex items-center justify-center mb-2 shadow-xs">
                          <FileUp className="w-5 h-5" />
                        </div>
                        <p className="text-sm font-bold text-slate-900">
                          {importedFileName
                            ? `Arquivo carregado: ${importedFileName} (Clique para trocar)`
                            : '2. Clique aqui para escolher o arquivo da sua Escala'}
                        </p>
                        <p className="text-xs text-slate-600 mt-1">
                          Suporta Planilhas Excel (<strong>.xlsx, .xls, .csv</strong>), Word (
                          <strong>.docx</strong>), <strong>PDF</strong> ou <strong>Foto da Escala</strong>
                        </p>
                      </>
                    )}
                  </label>
                </div>
              </div>

              {importError && (
                <div className="p-4 rounded-2xl bg-red-50 border border-red-200 text-red-900 text-xs font-semibold flex items-center gap-2.5">
                  <AlertCircle className="w-4 h-4 text-red-600 shrink-0" />
                  <span>{importError}</span>
                </div>
              )}

              {/* Pré-visualização Interativa da Escala Extraída */}
              {importCandidates.length > 0 && (
                <div className="space-y-3">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 bg-indigo-50/70 border border-indigo-200 rounded-2xl p-3.5">
                    <div>
                      <p className="text-xs font-bold text-indigo-950">
                        Escala identificada com {importCandidates.length} colaborador(es)!
                      </p>
                      <p className="text-[11px] text-slate-600">
                        Confira abaixo os dias extraídos. Você pode clicar em qualquer dia na tabela abaixo para ajustar o status (D, N, F, BH, FE, AT, FA) antes de aplicar.
                      </p>
                    </div>

                    <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-800 bg-white px-3 py-2 rounded-xl border border-slate-200 cursor-pointer shrink-0">
                      <input
                        type="checkbox"
                        checked={deductBhOnImport}
                        onChange={(e) => setDeductBhOnImport(e.target.checked)}
                        className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                      />
                      <span>Descontar dias com "BH" do saldo do Banco de Horas</span>
                    </label>
                  </div>

                  <div className="border border-slate-200 rounded-2xl overflow-x-auto max-h-[380px]">
                    <table className="w-full border-collapse text-left">
                      <thead className="sticky top-0 z-20 bg-slate-900 text-white text-[11px]">
                        <tr>
                          <th className="p-2.5 border-r border-slate-800 w-9 text-center">
                            <input
                              type="checkbox"
                              checked={importCandidates.every((c) => c.selected)}
                              onChange={(e) => {
                                const checked = e.target.checked;
                                setImportCandidates((prev) =>
                                  prev.map((c) => ({ ...c, selected: checked }))
                                );
                              }}
                              className="rounded border-slate-600"
                            />
                          </th>
                          <th className="p-2.5 border-r border-slate-800 min-w-[230px]">
                            Colaborador no Arquivo / Vínculo no Sistema
                          </th>
                          {fullFortnightSlots.map((slot) => (
                            <th
                              key={slot.isoDate}
                              className={`px-1.5 py-2 text-center border-r border-slate-800 min-w-[34px] ${
                                slot.fortnightPart === 1 ? 'bg-slate-900' : 'bg-teal-950'
                              }`}
                              title={`${slot.shortDateLabel}/${slot.year}`}
                            >
                              <div className="font-bold text-[11px] leading-none">
                                {String(slot.day).padStart(2, '0')}
                              </div>
                              <div className="text-[9px] text-slate-400 mt-0.5">
                                {WEEKDAY_SHORT[new Date(slot.year, slot.monthIndex0, slot.day).getDay()]}
                              </div>
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200 text-xs bg-white">
                        {importCandidates.map((cand) => (
                          <tr
                            key={cand.id}
                            className={!cand.selected ? 'opacity-45 bg-slate-50' : 'hover:bg-slate-50/80'}
                          >
                            <td className="p-2 border-r border-slate-200 text-center">
                              <input
                                type="checkbox"
                                checked={cand.selected}
                                onChange={(e) => {
                                  const checked = e.target.checked;
                                  setImportCandidates((prev) =>
                                    prev.map((item) =>
                                      item.id === cand.id ? { ...item, selected: checked } : item
                                    )
                                  );
                                }}
                                className="rounded border-slate-300"
                              />
                            </td>
                            <td className="p-2 border-r border-slate-200">
                              <div className="font-bold text-slate-900 truncate max-w-[220px]">
                                {cand.rawName}
                              </div>
                              <div className="mt-1 flex items-center gap-1.5">
                                <select
                                  value={cand.matchedEmployeeId}
                                  onChange={(e) => {
                                    const val = e.target.value;
                                    const foundEmp = state.employees.find((emp) => emp.id === val);
                                    setImportCandidates((prev) =>
                                      prev.map((item) =>
                                        item.id === cand.id
                                          ? {
                                              ...item,
                                              matchedEmployeeId: val,
                                              unitId: foundEmp?.unitId || item.unitId,
                                              role: foundEmp?.role || item.role,
                                            }
                                          : item
                                      )
                                    );
                                  }}
                                  className="w-full bg-slate-50 border border-slate-200 rounded-lg px-2 py-1 text-base md:text-xs font-semibold text-slate-700"
                                >
                                  <option value="__CREATE_NEW__">
                                    + Cadastrar como novo ({cand.role})
                                  </option>
                                  {state.employees.map((emp) => (
                                    <option key={emp.id} value={emp.id}>
                                      Vincular: {emp.name} ({getUnitName(emp.unitId)})
                                    </option>
                                  ))}
                                </select>
                              </div>
                            </td>

                            {fullFortnightSlots.map((slot) => {
                              const st: ShiftStatus =
                                cand.dayShifts[slot.shortDateLabel] || 'F';
                              const meta = SHIFT_STATUS_META[st] || SHIFT_STATUS_META.F;
                              return (
                                <td
                                  key={slot.isoDate}
                                  onClick={() => {
                                    const nextIdx =
                                      (VALID_IMPORT_SHIFT_ORDER.indexOf(st) + 1) %
                                      VALID_IMPORT_SHIFT_ORDER.length;
                                    const nextSt = VALID_IMPORT_SHIFT_ORDER[nextIdx];
                                    setImportCandidates((prev) =>
                                      prev.map((item) =>
                                        item.id === cand.id
                                          ? {
                                              ...item,
                                              dayShifts: {
                                                ...item.dayShifts,
                                                [slot.shortDateLabel]: nextSt,
                                              },
                                            }
                                          : item
                                      )
                                    );
                                  }}
                                  title={`Dia ${slot.shortDateLabel}: ${meta.label} (Clique para alterar)`}
                                  className="p-1 border-r border-slate-100 text-center cursor-pointer select-none"
                                >
                                  <span
                                    className={`inline-flex items-center justify-center w-6 h-6 rounded-md text-[10px] font-extrabold border ${meta.bgClass} ${meta.textClass} ${meta.borderClass}`}
                                  >
                                    {st}
                                  </span>
                                </td>
                              );
                            })}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>

            {/* Rodapé de Confirmação */}
            <div className="bg-slate-50 border-t border-slate-200 px-5 py-3.5 flex flex-wrap items-center justify-between gap-3 shrink-0">
              <div className="text-xs text-slate-600">
                {importCandidates.filter((c) => c.selected).length} colaborador(es) selecionado(s) para aplicar na escala de{' '}
                <strong>
                  {MONTH_NAMES[selectedMonth0]} / {MONTH_NAMES[nextYm.monthIndex0]}
                </strong>
              </div>

              <div className="flex items-center gap-2.5">
                <button
                  type="button"
                  onClick={() => setIsImportModalOpen(false)}
                  className="px-4 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-100 text-slate-700 text-xs font-bold cursor-pointer"
                >
                  Cancelar
                </button>

                <button
                  type="button"
                  disabled={
                    isAnalyzingScheduleFile ||
                    importCandidates.filter((c) => c.selected).length === 0
                  }
                  onClick={() => {
                    const selectedList = importCandidates.filter((c) => c.selected);
                    if (selectedList.length === 0) return;

                    const batchPayload = selectedList.map((cand, idx) => {
                      const isExisting =
                        cand.matchedEmployeeId &&
                        cand.matchedEmployeeId !== '__CREATE_NEW__';
                      const existingEmp = isExisting
                        ? state.employees.find((e) => e.id === cand.matchedEmployeeId)
                        : undefined;

                      const newEmp: Employee | undefined = !existingEmp
                        ? {
                            id: `emp-sched-${Date.now()}-${idx}`,
                            name: cand.rawName,
                            role: cand.role,
                            registrationNumber: '',
                            unitId: cand.unitId,
                            regime: cand.regime,
                            defaultShift: cand.shift,
                            workHours: cand.workHours,
                            hourBankBalance: 0,
                            active: true,
                            history: [],
                          }
                        : undefined;

                      const targetEmpForHours = existingEmp || newEmp!;
                      const shiftHours = inferDefaultShiftHours(targetEmpForHours);

                      let bhDaysCount = 0;
                      const cells = fullFortnightSlots.map((slot) => {
                        const status: ShiftStatus =
                          cand.dayShifts[slot.shortDateLabel] || 'F';
                        if (status === 'BH') {
                          bhDaysCount += 1;
                        }
                        return {
                          ymKey: slot.ymKey,
                          day: slot.day,
                          status,
                          note: `Importado da escala (${importedFileName || 'arquivo'})`,
                        };
                      });

                      const hourBankDelta =
                        deductBhOnImport && bhDaysCount > 0
                          ? -(bhDaysCount * shiftHours)
                          : 0;

                      return {
                        employeeId: existingEmp?.id,
                        newEmployee: newEmp,
                        updatedRegime: cand.regime,
                        updatedShift: cand.shift,
                        updatedWorkHours: cand.workHours,
                        hourBankDelta,
                        cells,
                      };
                    });

                    onApplyImportedSchedule(batchPayload);
                    setIsImportModalOpen(false);
                    setImportCandidates([]);
                    setImportedFileName(null);
                    setAutoGenBanner(
                      `Escala importada com sucesso! ${batchPayload.length} colaborador(es) tiveram seus plantões e folgas copiados dia a dia para ${MONTH_NAMES[selectedMonth0]} / ${MONTH_NAMES[nextYm.monthIndex0]}.`
                    );
                    setTimeout(() => setAutoGenBanner(null), 7000);
                  }}
                  className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white text-xs font-bold transition-colors cursor-pointer shadow-xs"
                >
                  <Check className="w-4 h-4" />
                  <span>Copiar e Aplicar Escala no Sistema</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* MODAL RADAR DE CONFLITOS DE HORÁRIOS E SOBREPOSIÇÃO DE PLANTÕES */}
      {isConflictModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/70 backdrop-blur-xs flex items-center justify-center p-3 md:p-6 overflow-y-auto no-print">
          <div className="bg-white rounded-3xl max-w-3xl w-full border border-slate-200 shadow-2xl overflow-hidden my-auto max-h-[88vh] flex flex-col">
            <div className="bg-slate-900 text-white px-5 py-4 flex items-center justify-between shrink-0">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-amber-500/20 border border-amber-400/40 text-amber-300 flex items-center justify-center shrink-0">
                  <AlertTriangle className="w-5 h-5" />
                </div>
                <div>
                  <span className="text-[11px] font-bold uppercase tracking-wider text-amber-300 block">
                    Auditoria Automática de Jornada Hospitalar
                  </span>
                  <h3 className="text-base md:text-lg font-extrabold text-white">
                    Radar de Conflitos de Horários &amp; Sobreposição de Plantões ({scheduleConflicts.length})
                  </h3>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setIsConflictModalOpen(false)}
                className="p-2 rounded-lg bg-white/10 text-white/70 hover:text-white cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-5 overflow-y-auto space-y-3 flex-1">
              {scheduleConflicts.length === 0 ? (
                <div className="p-8 rounded-2xl bg-emerald-50 border border-emerald-200 text-center space-y-2">
                  <Check className="w-8 h-8 text-emerald-600 mx-auto" />
                  <h4 className="text-sm font-extrabold text-emerald-950">
                    Nenhum conflito de horário ou sobreposição detectado neste período!
                  </h4>
                  <p className="text-xs text-emerald-800 max-w-md mx-auto">
                    Todos os colaboradores visíveis estão com descanso interjornada adequado, regimes 12x36 preservados e permutas (TR) consistentes.
                  </p>
                </div>
              ) : (
                scheduleConflicts.map((conf) => (
                  <div
                    key={conf.id}
                    className={`p-4 rounded-2xl border flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
                      conf.severity === 'ALTA'
                        ? 'bg-red-50/70 border-red-200'
                        : 'bg-amber-50/70 border-amber-200'
                    }`}
                  >
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className={`px-2 py-0.5 rounded text-[10px] font-extrabold uppercase ${
                            conf.severity === 'ALTA'
                              ? 'bg-red-600 text-white'
                              : 'bg-amber-500 text-white'
                          }`}
                        >
                          {conf.severity === 'ALTA' ? 'Conflito Crítico' : 'Alerta de Jornada'}
                        </span>
                        <span className="text-xs font-extrabold text-slate-900">
                          {conf.employeeName}
                        </span>
                        <span className="text-[11px] font-semibold text-slate-500">
                          ({getUnitName(conf.unitId)})
                        </span>
                        <span className="px-2 py-0.5 rounded bg-white border border-slate-200 text-[11px] font-bold text-slate-800 tabular-nums">
                          Dia {conf.shortDateLabel}
                        </span>
                      </div>
                      <p className="text-xs font-bold text-slate-900">{conf.type}</p>
                      <p className="text-xs text-slate-700">{conf.description}</p>
                    </div>

                    <button
                      type="button"
                      onClick={() => {
                        const emp = state.employees.find((e) => e.id === conf.employeeId);
                        const slot = visibleSlots.find((s) => s.isoDate === conf.dateIso);
                        if (emp && slot) {
                          setIsConflictModalOpen(false);
                          openCellEditor(emp, slot);
                        }
                      }}
                      className="px-3.5 py-2 rounded-xl bg-[#0C3A3E] hover:bg-[#147A7C] text-white text-xs font-bold cursor-pointer shrink-0"
                    >
                      Ajustar Dia {conf.shortDateLabel}
                    </button>
                  </div>
                ))
              )}
            </div>

            <div className="bg-slate-50 border-t border-slate-200 px-5 py-3.5 flex items-center justify-end">
              <button
                type="button"
                onClick={() => setIsConflictModalOpen(false)}
                className="px-4 py-2 rounded-xl bg-slate-900 text-white text-xs font-bold cursor-pointer"
              >
                Fechar Radar de Conflitos
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL HISTÓRICO AUDITÁVEL DE ALTERAÇÕES DA ESCALA */}
      {isAuditHistoryModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/70 backdrop-blur-xs flex items-center justify-center p-3 md:p-6 overflow-y-auto no-print">
          <div className="bg-white rounded-3xl max-w-3xl w-full border border-slate-200 shadow-2xl overflow-hidden my-auto max-h-[88vh] flex flex-col">
            <div className="bg-slate-900 text-white px-5 py-4 flex items-center justify-between shrink-0">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-teal-500/20 border border-teal-400/40 text-teal-300 flex items-center justify-center shrink-0">
                  <History className="w-5 h-5" />
                </div>
                <div>
                  <span className="text-[11px] font-bold uppercase tracking-wider text-teal-300 block">
                    Trilha de Auditoria Hospitalar
                  </span>
                  <h3 className="text-base md:text-lg font-extrabold text-white">
                    Histórico de Alterações da Escala &amp; Lançamentos ({(state.auditLogs || []).length})
                  </h3>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setIsAuditHistoryModalOpen(false)}
                className="p-2 rounded-lg bg-white/10 text-white/70 hover:text-white cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="px-5 pt-4 pb-2 border-b border-slate-100">
              <div className="relative">
                <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={auditSearchFilter}
                  onChange={(e) => setAuditSearchFilter(e.target.value)}
                  placeholder="Filtrar histórico por colaborador, responsável, data ou ação..."
                  className="w-full pl-9 pr-3 py-2 rounded-xl border border-slate-300 bg-slate-50 text-base md:text-xs font-semibold text-slate-900"
                />
              </div>
            </div>

            <div className="p-5 overflow-y-auto space-y-2.5 flex-1">
              {(() => {
                const logs = (state.auditLogs || []).filter((log) => {
                  if (!auditSearchFilter.trim()) return true;
                  const q = auditSearchFilter.toLowerCase();
                  return (
                    (log.employeeName || '').toLowerCase().includes(q) ||
                    (log.responsibleName || '').toLowerCase().includes(q) ||
                    (log.details || '').toLowerCase().includes(q) ||
                    (log.targetDate || '').toLowerCase().includes(q)
                  );
                });

                if (logs.length === 0) {
                  return (
                    <div className="p-8 rounded-2xl bg-slate-50 border border-slate-200 text-center text-xs text-slate-500">
                      Nenhuma alteração registrada ainda para o filtro selecionado. Todas as edições de plantão, folgas, BH e atestados aparecem aqui com data, hora e responsável.
                    </div>
                  );
                }

                return logs.map((log) => (
                  <div
                    key={log.id}
                    className="p-3.5 rounded-2xl bg-slate-50 border border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5"
                  >
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="px-2 py-0.5 rounded bg-slate-900 text-white text-[10px] font-bold">
                          {log.actionType}
                        </span>
                        {log.employeeName && (
                          <span className="text-xs font-extrabold text-slate-900">
                            {log.employeeName}
                          </span>
                        )}
                        {log.previousStatus && log.newStatus && (
                          <span className="px-2 py-0.5 rounded bg-teal-50 border border-teal-200 text-teal-900 text-[10px] font-extrabold">
                            {log.previousStatus} → {log.newStatus}
                          </span>
                        )}
                        {log.targetDate && (
                          <span className="text-[11px] font-bold text-slate-600 tabular-nums">
                            Data: {log.targetDate}
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-slate-700">{log.details}</p>
                      <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-500">
                        <span>
                          Responsável: <strong className="text-slate-700">{log.responsibleName}</strong> ({ACCESS_ROLE_LABELS[log.responsibleRole] || log.responsibleRole})
                        </span>
                        <span>·</span>
                        <span className="tabular-nums">
                          {new Date(log.timestamp).toLocaleString('pt-BR')}
                        </span>
                      </div>
                    </div>
                  </div>
                ));
              })()}
            </div>

            <div className="bg-slate-50 border-t border-slate-200 px-5 py-3.5 flex items-center justify-end">
              <button
                type="button"
                onClick={() => setIsAuditHistoryModalOpen(false)}
                className="px-4 py-2 rounded-xl bg-slate-900 text-white text-xs font-bold cursor-pointer"
              >
                Fechar Histórico
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

