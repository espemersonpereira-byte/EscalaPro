import React, { useMemo, useState } from 'react';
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
  const [selectedYear, setSelectedYear] = useState<number>(now.getFullYear());
  const [selectedMonth0, setSelectedMonth0] = useState<number>(now.getMonth());
  // Padrão: Escala Quinzenal Completa (16 do mês inicial até 15 do mês seguinte, ex: 16/11 a 30/11 e 01/12 a 15/12)
  const [periodViewMode, setPeriodViewMode] =
    useState<SchedulePeriodViewMode>('CYCLE_16_15_FULL');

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

    const minRequiredTotal = relevantUnits.reduce((acc, u) => {
      let req = 0;
      if (navContext.selectedShiftFilter !== 'Noturno' && u.shiftMode !== 'NOTURNO') {
        req += u.minStaffDay;
      }
      if (navContext.selectedShiftFilter !== 'Diurno' && u.shiftMode !== 'DIURNO') {
        req += u.minStaffNight;
      }
      return acc + req;
    }, 0);

    const map: Record<
      string,
      { scheduledCount: number; minRequired: number; hasDeficit: boolean }
    > = {};

    for (const slot of allCycleSlots) {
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
        minRequired: minRequiredTotal,
        hasDeficit: scheduledCount < minRequiredTotal,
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

      if (unit.shiftMode !== 'DIURNO') {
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
    <div className="space-y-5 print-container">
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

      {/* Barra Superior de Ações e Período Quinzenal Contínuo (Todos os Meses do Ano: 16 a 15) */}
      <section className="no-print bg-white rounded-2xl border border-slate-200 p-4 md:p-5 space-y-4">
        <div className="flex flex-col xl:flex-row xl:items-center xl:justify-between gap-4">
          {/* Seletor de Ciclo Quinzenal Universal (Qualquer Mês/Ano: Nov/Dez, Dez/Jan, Jan/Fev, Fev/Mar...) */}
          <div className="flex flex-wrap items-center gap-2.5">
            <div className="flex items-center bg-slate-100 rounded-xl p-1 border border-slate-200">
              <button
                type="button"
                onClick={handlePrevCycle}
                className="p-2 rounded-lg hover:bg-white text-slate-700 transition-colors cursor-pointer"
                title="Ciclo quinzenal anterior"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>

              <div className="flex items-center gap-1.5 px-2">
                <select
                  value={selectedMonth0}
                  onChange={(e) => setSelectedMonth0(Number(e.target.value))}
                  aria-label="Selecionar ciclo quinzenal de meses"
                  className="bg-white border border-slate-200 rounded-lg px-2.5 py-1.5 text-base font-bold text-slate-900 cursor-pointer"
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
                  aria-label="Selecionar ano inicial do ciclo"
                  className="bg-white border border-slate-200 rounded-lg px-2 py-1.5 text-base font-bold text-slate-900 cursor-pointer"
                >
                  {availableYears.map((yr) => (
                    <option key={yr} value={yr}>
                      {yr}
                    </option>
                  ))}
                </select>
              </div>

              <button
                type="button"
                onClick={handleNextCycle}
                className="p-2 rounded-lg hover:bg-white text-slate-700 transition-colors cursor-pointer"
                title="Próximo ciclo quinzenal"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>

            <button
              type="button"
              onClick={handleNextCycle}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-teal-50 hover:bg-teal-100 text-teal-900 border border-teal-200 text-xs font-bold transition-colors cursor-pointer"
              title="Avançar para a próxima escala quinzenal"
            >
              <span>
                Próxima: {MONTH_SHORT[nextYm.monthIndex0]}/
                {MONTH_SHORT[(nextYm.monthIndex0 + 1) % 12]}
              </span>
              <ChevronRight className="w-3.5 h-3.5 text-teal-700" />
            </button>
          </div>

          {/* Botões de Ação Principal */}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setImportError(null);
                setIsImportModalOpen(true);
              }}
              className="inline-flex items-center gap-2 px-3.5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold transition-colors cursor-pointer whitespace-nowrap shadow-xs"
            >
              <FileUp className="w-4 h-4" />
              <span>Importar Escala</span>
            </button>

            <button
              type="button"
              onClick={() => {
                onGenerateAutoSchedule(selectedYear, selectedMonth0);
                setAutoGenBanner(
                  `Escala de ${MONTH_NAMES[selectedMonth0]} / ${MONTH_NAMES[nextYm.monthIndex0]} gerada automaticamente respeitando regimes (12x36, 5x2, 6x1) e preservando folgas, férias e atestados!`
                );
                setTimeout(() => setAutoGenBanner(null), 5000);
              }}
              className="inline-flex items-center gap-2 px-3.5 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold transition-colors cursor-pointer whitespace-nowrap shadow-xs"
            >
              <Sparkles className="w-4 h-4" />
              <span>Gerar Escala</span>
            </button>

            <button
              type="button"
              onClick={() => setIsConflictModalOpen(true)}
              className={`inline-flex items-center gap-1.5 px-3 py-2.5 rounded-xl border text-xs font-bold transition-colors cursor-pointer whitespace-nowrap ${
                scheduleConflicts.length > 0
                  ? 'bg-amber-50 hover:bg-amber-100 text-amber-900 border-amber-300'
                  : 'bg-emerald-50 hover:bg-emerald-100 text-emerald-900 border-emerald-200'
              }`}
              title="Verificar conflitos de horários, interjornada e sobreposição de plantões"
            >
              <AlertTriangle
                className={`w-4 h-4 ${
                  scheduleConflicts.length > 0 ? 'text-amber-600' : 'text-emerald-600'
                }`}
              />
              <span>
                Conflitos ({scheduleConflicts.length})
              </span>
            </button>

            <button
              type="button"
              onClick={() => setIsAuditHistoryModalOpen(true)}
              className="inline-flex items-center gap-1.5 px-3 py-2.5 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-bold transition-colors cursor-pointer whitespace-nowrap"
              title="Consultar histórico auditável de alterações na escala"
            >
              <History className="w-4 h-4 text-blue-600" />
              <span>Histórico ({state.auditLogs?.length || 0})</span>
            </button>

            <button
              type="button"
              onClick={() => setIsExcelCompactMode((prev) => !prev)}
              className={`hidden md:inline-flex items-center gap-1.5 px-3 py-2.5 rounded-xl border text-xs font-bold transition-colors cursor-pointer whitespace-nowrap ${
                isExcelCompactMode
                  ? 'bg-blue-600 text-white border-blue-700'
                  : 'bg-white hover:bg-slate-50 text-slate-700 border-slate-300'
              }`}
              title="Alternar modo planilha compacta tipo Excel para ver mais colaboradores e dias simultaneamente"
            >
              <Table2 className={`w-4 h-4 ${isExcelCompactMode ? 'text-white' : 'text-blue-600'}`} />
              <span>{isExcelCompactMode ? 'Grade Excel Compacta: Ativa' : 'Modo Planilha Excel'}</span>
            </button>

            <button
              type="button"
              onClick={handleCopyWhatsAppSummary}
              className="inline-flex items-center gap-1.5 px-3 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap"
            >
              <Copy className="w-4 h-4 text-blue-400" />
              <span>WhatsApp</span>
            </button>

            <button
              type="button"
              onClick={handleExportCsv}
              className="inline-flex items-center gap-1.5 px-3 py-2.5 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap"
            >
              <Download className="w-4 h-4 text-slate-600" />
              <span>CSV / Excel</span>
            </button>

            <button
              type="button"
              onClick={() => window.print()}
              className="inline-flex items-center gap-1.5 px-3 py-2.5 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap"
            >
              <Printer className="w-4 h-4 text-slate-600" />
              <span>Imprimir A4</span>
            </button>
          </div>
        </div>

        {/* Seletor Rápido de Visualização Quinzenal e Mensal */}
        <div className="pt-3 border-t border-slate-100 flex flex-col lg:flex-row lg:items-center justify-between gap-2.5">
          <div className="flex items-center gap-2">
            <Calendar className="w-4 h-4 text-blue-600 shrink-0" />
            <span className="text-xs font-bold text-slate-700">
              Visualização do Período:
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-2">
            <button
              type="button"
              onClick={() => setPeriodViewMode('CYCLE_16_15_FULL')}
              className={`px-3 py-2 rounded-xl text-xs font-bold border transition-colors cursor-pointer ${
                periodViewMode === 'CYCLE_16_15_FULL'
                  ? 'bg-blue-600 text-white border-blue-700 shadow-2xs'
                  : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
              }`}
            >
              Quinzenal Completa ({MONTH_SHORT[selectedMonth0]} 16–{startDaysInMonth} +{' '}
              {MONTH_SHORT[nextYm.monthIndex0]} 01–15)
            </button>

            <button
              type="button"
              onClick={() => setPeriodViewMode('FORTNIGHT_16_END')}
              className={`px-3 py-2 rounded-xl text-xs font-bold border transition-colors cursor-pointer ${
                periodViewMode === 'FORTNIGHT_16_END'
                  ? 'bg-blue-600 text-white border-blue-700 shadow-2xs'
                  : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
              }`}
            >
              2ª Quinzena {MONTH_SHORT[selectedMonth0]} (Dias 16 a {startDaysInMonth})
            </button>

            <button
              type="button"
              onClick={() => setPeriodViewMode('FORTNIGHT_01_15')}
              className={`px-3 py-2 rounded-xl text-xs font-bold border transition-colors cursor-pointer ${
                periodViewMode === 'FORTNIGHT_01_15'
                  ? 'bg-blue-600 text-white border-blue-700 shadow-2xs'
                  : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
              }`}
            >
              1ª Quinzena {MONTH_SHORT[nextYm.monthIndex0]} (Dias 01 a 15)
            </button>

            <button
              type="button"
              onClick={() => setPeriodViewMode('CALENDAR_MONTH')}
              className={`px-3 py-2 rounded-xl text-xs font-bold border transition-colors cursor-pointer ${
                periodViewMode === 'CALENDAR_MONTH'
                  ? 'bg-blue-600 text-white border-blue-700 shadow-2xs'
                  : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
              }`}
            >
              Mês Inteiro {MONTH_SHORT[selectedMonth0]} (Dias 01 a {startDaysInMonth})
            </button>
          </div>
        </div>

        {/* Banners de confirmação e Alerta de Conflitos */}
        {scheduleConflicts.length > 0 && (
          <div className="p-3 rounded-xl bg-amber-50 border border-amber-300 text-amber-950 text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div className="flex items-center gap-2 font-semibold">
              <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
              <span>
                Foram identificados <strong>{scheduleConflicts.length}</strong> alerta(s) de
                sobreposição de plantão, interjornada ou conflito de permuta neste período.
              </span>
            </div>
            <button
              type="button"
              onClick={() => setIsConflictModalOpen(true)}
              className="px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-bold text-xs shrink-0 cursor-pointer"
            >
              Inspecionar Conflitos
            </button>
          </div>
        )}

        {autoGenBanner && (
          <div className="p-3 rounded-xl bg-blue-50 border border-blue-200 text-blue-950 text-xs font-semibold flex items-center justify-between">
            <span className="flex items-center gap-2">
              <Check className="w-4 h-4 text-blue-600 shrink-0" />
              {autoGenBanner}
            </span>
            <button
              type="button"
              onClick={() => setAutoGenBanner(null)}
              className="text-blue-700 hover:text-blue-900"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {whatsappFeedback && (
          <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-900 text-xs font-semibold flex items-center justify-between">
            <span className="flex items-center gap-2">
              <Check className="w-4 h-4 text-emerald-600 shrink-0" />
              {whatsappFeedback}
            </span>
            <button
              type="button"
              onClick={() => setWhatsappFeedback(null)}
              className="text-emerald-700 hover:text-emerald-900"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {/* Filtros Interativos Superiores */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 pt-3 border-t border-slate-100">
          <div>
            <label className="block text-[11px] font-bold text-slate-500 mb-1">
              Buscar Funcionário
            </label>
            <div className="relative">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={employeeSearchTerm}
                onChange={(e) => setEmployeeSearchTerm(e.target.value)}
                placeholder="Nome, cargo ou registro..."
                className="w-full pl-9 pr-3 py-2 rounded-xl border border-slate-300 bg-white text-base text-slate-900 focus:outline-none focus:border-blue-600"
              />
            </div>
          </div>

          <div>
            <label className="block text-[11px] font-bold text-slate-500 mb-1">
              Setor / Unidade
            </label>
            <select
              value={navContext.selectedUnitFilter}
              onChange={(e) => onUpdateNav({ selectedUnitFilter: e.target.value })}
              className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white text-base text-slate-900 focus:outline-none focus:border-blue-600"
            >
              <option value="TODAS">Todos os Setores ({state.units.length})</option>
              {state.units.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.name}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-[11px] font-bold text-slate-500 mb-1">
              Turno Principal
            </label>
            <select
              value={navContext.selectedShiftFilter}
              onChange={(e) =>
                onUpdateNav({
                  selectedShiftFilter: e.target.value as 'TODOS' | 'Diurno' | 'Noturno',
                })
              }
              className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white text-base text-slate-900 focus:outline-none focus:border-blue-600"
            >
              <option value="TODOS">Todos os Turnos</option>
              <option value="Diurno">Apenas Diurno</option>
              <option value="Noturno">Apenas Noturno</option>
            </select>
          </div>

          <div>
            <label className="block text-[11px] font-bold text-slate-500 mb-1">
              Cargo / Função
            </label>
            <select
              value={navContext.selectedRoleFilter}
              onChange={(e) => onUpdateNav({ selectedRoleFilter: e.target.value })}
              className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white text-base text-slate-900 focus:outline-none focus:border-blue-600"
            >
              <option value="TODAS">Todas as Funções</option>
              {allRoles.map((role) => (
                <option key={role} value={role}>
                  {role}
                </option>
              ))}
            </select>
          </div>

          <div className="flex items-end">
            <button
              type="button"
              onClick={() =>
                onUpdateNav({
                  onlyUncoveredDaysInSchedule: !navContext.onlyUncoveredDaysInSchedule,
                })
              }
              className={`w-full px-3 py-2.5 rounded-xl border text-xs font-bold flex items-center justify-center gap-2 transition-colors cursor-pointer ${
                navContext.onlyUncoveredDaysInSchedule
                  ? 'bg-red-600 text-white border-red-700'
                  : 'bg-slate-50 text-slate-700 border-slate-300 hover:bg-slate-100'
              }`}
            >
              <Filter className="w-3.5 h-3.5" />
              <span>
                {navContext.onlyUncoveredDaysInSchedule
                  ? 'Mostrando Dias Descobertos'
                  : 'Filtrar Dias com Déficit'}
              </span>
            </button>
          </div>
        </div>

        {/* Legenda Didática de Siglas + Alternador de Visualização Mobile */}
        <div className="flex flex-wrap items-center justify-between gap-3 pt-2 text-xs">
          <div className="flex flex-wrap items-center gap-3">
            <span className="font-bold text-slate-500">Legenda:</span>
            {Object.values(SHIFT_STATUS_META).map((meta) => (
              <div key={meta.code} className="inline-flex items-center gap-1.5">
                <span
                  className={`w-6 h-5 rounded text-[11px] font-bold inline-flex items-center justify-center ${meta.bgClass} ${meta.textClass}`}
                >
                  {meta.code}
                </span>
                <span className="text-slate-600 font-medium">{meta.shortLabel}</span>
              </div>
            ))}
          </div>

          {/* Alternador exclusivo para Celular (< 768px): Consulta Mobile vs Grade Excel */}
          <div className="flex md:hidden items-center gap-1 bg-slate-100 p-1 rounded-xl border border-slate-200 w-full sm:w-auto">
            <button
              type="button"
              onClick={() => setMobileScheduleView('CARDS')}
              className={`flex-1 sm:flex-initial inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg text-xs font-bold cursor-pointer ${
                mobileScheduleView === 'CARDS'
                  ? 'bg-blue-600 text-white shadow-2xs'
                  : 'text-slate-600'
              }`}
            >
              <LayoutGrid className="w-3.5 h-3.5" />
              <span>Visão Mobile</span>
            </button>
            <button
              type="button"
              onClick={() => setMobileScheduleView('GRID')}
              className={`flex-1 sm:flex-initial inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg text-xs font-bold cursor-pointer ${
                mobileScheduleView === 'GRID'
                  ? 'bg-slate-900 text-white shadow-2xs'
                  : 'text-slate-600'
              }`}
            >
              <Table2 className="w-3.5 h-3.5" />
              <span>Grade Excel</span>
            </button>
          </div>
        </div>
      </section>

      {/* EXPERIÊNCIA MOBILE DEDICADA (Por Dia / Plantão Rápido + Por Funcionário) */}
      {mobileScheduleView === 'CARDS' && (
        <section className="md:hidden space-y-3.5 no-print">
          {/* Sub-abas Mobile: Consultar Por Dia vs Consultar Por Funcionário */}
          <div className="grid grid-cols-2 gap-1.5 bg-white p-1.5 rounded-2xl border border-slate-200/90 shadow-2xs">
            <button
              type="button"
              onClick={() => setMobileCardSubMode('POR_DIA')}
              className={`py-2.5 px-3 rounded-xl text-xs font-extrabold transition-colors cursor-pointer ${
                mobileCardSubMode === 'POR_DIA'
                  ? 'bg-blue-600 text-white shadow-2xs'
                  : 'text-slate-600 hover:bg-slate-50'
              }`}
            >
              Plantão por Dia
            </button>
            <button
              type="button"
              onClick={() => setMobileCardSubMode('POR_FUNCIONARIO')}
              className={`py-2.5 px-3 rounded-xl text-xs font-extrabold transition-colors cursor-pointer ${
                mobileCardSubMode === 'POR_FUNCIONARIO'
                  ? 'bg-blue-600 text-white shadow-2xs'
                  : 'text-slate-600 hover:bg-slate-50'
              }`}
            >
              Por Funcionário ({filteredEmployees.length})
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
                <div className="bg-white rounded-2xl border border-slate-200/90 p-3 shadow-2xs space-y-2">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-extrabold text-slate-800">
                      Toque no dia para ver o plantão:
                    </span>
                    <span className="font-bold text-blue-600">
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
                          className={`min-w-[52px] py-2 px-2 rounded-xl border text-center shrink-0 transition-all cursor-pointer ${
                            isSelected
                              ? 'bg-blue-600 text-white border-blue-700 shadow-xs'
                              : 'bg-slate-50 text-slate-700 border-slate-200'
                          }`}
                        >
                          <span className="block text-[10px] font-semibold opacity-80">
                            {WEEKDAY_SHORT[dow]}
                          </span>
                          <span className="block text-xs font-extrabold tabular-nums mt-0.5">
                            {slot.shortDateLabel}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Resumo Rápido do Dia Selecionado */}
                <div className="grid grid-cols-3 gap-2">
                  <div className="bg-blue-50 border border-blue-200/80 rounded-2xl p-3 text-center">
                    <span className="text-[10px] font-bold text-blue-700 uppercase">Diurno</span>
                    <p className="text-xl font-extrabold text-blue-950 tabular-nums">
                      {dayList.length}
                    </p>
                  </div>
                  <div className="bg-slate-100 border border-slate-200 rounded-2xl p-3 text-center">
                    <span className="text-[10px] font-bold text-slate-700 uppercase">Noturno</span>
                    <p className="text-xl font-extrabold text-slate-900 tabular-nums">
                      {nightList.length}
                    </p>
                  </div>
                  <div className="bg-emerald-50 border border-emerald-200/80 rounded-2xl p-3 text-center">
                    <span className="text-[10px] font-bold text-emerald-700 uppercase">Folga/Aus.</span>
                    <p className="text-xl font-extrabold text-emerald-950 tabular-nums">
                      {offList.length}
                    </p>
                  </div>
                </div>

                {/* Lista Turno Diurno */}
                <div className="bg-white rounded-2xl border border-slate-200/90 p-4 space-y-2.5 shadow-2xs">
                  <div className="flex items-center justify-between border-b border-slate-100 pb-2">
                    <span className="text-xs font-extrabold text-blue-700">
                      Plantão Diurno ({dayList.length})
                    </span>
                    <span className="text-[11px] text-slate-500">Toque para alterar turno</span>
                  </div>
                  {dayList.length === 0 ? (
                    <p className="text-xs text-slate-500 py-2">
                      Nenhum funcionário escalado no Diurno em {activeSlot.shortDateLabel}.
                    </p>
                  ) : (
                    dayList.map(({ emp, cell }) => {
                      const meta = SHIFT_STATUS_META[cell.status];
                      return (
                        <div
                          key={`mob-d-${emp.id}`}
                          className="flex items-center justify-between gap-2 p-2.5 rounded-xl bg-slate-50 border border-slate-200/80"
                        >
                          <button
                            type="button"
                            onClick={() => onOpenEmployeeModal(emp.id)}
                            className="text-left min-w-0 flex-1"
                          >
                            <p className="text-xs font-extrabold text-slate-900 truncate">
                              {emp.name}
                            </p>
                            <p className="text-[11px] text-slate-500 truncate">
                              {emp.role} · {getUnitName(emp.unitId)} ({emp.workHours})
                            </p>
                          </button>
                          <button
                            type="button"
                            onClick={() => openCellEditor(emp, activeSlot)}
                            className={`px-3 py-1.5 rounded-xl text-xs font-extrabold shrink-0 ${meta.bgClass} ${meta.textClass}`}
                          >
                            {meta.shortLabel} ({meta.code})
                          </button>
                        </div>
                      );
                    })
                  )}
                </div>

                {/* Lista Turno Noturno */}
                <div className="bg-white rounded-2xl border border-slate-200/90 p-4 space-y-2.5 shadow-2xs">
                  <div className="flex items-center justify-between border-b border-slate-100 pb-2">
                    <span className="text-xs font-extrabold text-slate-900">
                      Plantão Noturno ({nightList.length})
                    </span>
                    <span className="text-[11px] text-slate-500">Toque para alterar turno</span>
                  </div>
                  {nightList.length === 0 ? (
                    <p className="text-xs text-slate-500 py-2">
                      Nenhum funcionário escalado no Noturno em {activeSlot.shortDateLabel}.
                    </p>
                  ) : (
                    nightList.map(({ emp, cell }) => {
                      const meta = SHIFT_STATUS_META[cell.status];
                      return (
                        <div
                          key={`mob-n-${emp.id}`}
                          className="flex items-center justify-between gap-2 p-2.5 rounded-xl bg-slate-50 border border-slate-200/80"
                        >
                          <button
                            type="button"
                            onClick={() => onOpenEmployeeModal(emp.id)}
                            className="text-left min-w-0 flex-1"
                          >
                            <p className="text-xs font-extrabold text-slate-900 truncate">
                              {emp.name}
                            </p>
                            <p className="text-[11px] text-slate-500 truncate">
                              {emp.role} · {getUnitName(emp.unitId)} ({emp.workHours})
                            </p>
                          </button>
                          <button
                            type="button"
                            onClick={() => openCellEditor(emp, activeSlot)}
                            className={`px-3 py-1.5 rounded-xl text-xs font-extrabold shrink-0 ${meta.bgClass} ${meta.textClass}`}
                          >
                            {meta.shortLabel} ({meta.code})
                          </button>
                        </div>
                      );
                    })
                  )}
                </div>

                {/* Lista Folgas, Banco de Horas, Férias e Atestados no Dia */}
                <div className="bg-white rounded-2xl border border-slate-200/90 p-4 space-y-2.5 shadow-2xs">
                  <div className="flex items-center justify-between border-b border-slate-100 pb-2">
                    <span className="text-xs font-extrabold text-slate-700">
                      Folgas, BH e Afastamentos ({offList.length})
                    </span>
                    <span className="text-[11px] text-slate-500">Toque para escalar</span>
                  </div>
                  {offList.map(({ emp, cell }) => {
                    const meta = SHIFT_STATUS_META[cell.status];
                    return (
                      <div
                        key={`mob-off-${emp.id}`}
                        className="flex items-center justify-between gap-2 p-2.5 rounded-xl bg-slate-50/70 border border-slate-200/70"
                      >
                        <button
                          type="button"
                          onClick={() => onOpenEmployeeModal(emp.id)}
                          className="text-left min-w-0 flex-1"
                        >
                          <p className="text-xs font-bold text-slate-800 truncate">{emp.name}</p>
                          <p className="text-[11px] text-slate-500 truncate">
                            {emp.role} · {getUnitName(emp.unitId)}
                          </p>
                        </button>
                        <button
                          type="button"
                          onClick={() => openCellEditor(emp, activeSlot)}
                          className={`px-2.5 py-1 rounded-lg text-[11px] font-extrabold shrink-0 ${meta.bgClass} ${meta.textClass}`}
                        >
                          {meta.shortLabel} ({meta.code})
                        </button>
                      </div>
                    );
                  })}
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
                  className="bg-white rounded-2xl border border-slate-200 p-4 space-y-3 shadow-xs"
                >
                  <div className="flex items-start justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => onOpenEmployeeModal(emp.id)}
                      className="text-left min-w-0"
                    >
                      <p className="text-sm font-bold text-slate-900 truncate">{emp.name}</p>
                      <p className="text-xs text-slate-500 truncate">
                        {emp.role} · {unitName}
                      </p>
                      <p className="text-[11px] text-slate-400">
                        {REGIME_LABELS[emp.regime]} ({emp.workHours})
                      </p>
                    </button>
                    <div className="flex flex-wrap items-center gap-1 shrink-0 text-[10px] font-bold">
                      <span className="px-1.5 py-0.5 rounded bg-blue-50 text-blue-800 border border-blue-200">
                        D:{dCount}
                      </span>
                      <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-800 border border-slate-300">
                        N:{nCount}
                      </span>
                      <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-700">
                        F:{fCount}
                      </span>
                      {bhCount > 0 && (
                        <span className="px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-800">
                          BH:{bhCount}
                        </span>
                      )}
                      {absCount > 0 && (
                        <span className="px-1.5 py-0.5 rounded bg-amber-50 text-amber-800">
                          Aus:{absCount}
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Grade responsiva de dias dentro do cartão mobile (sem corte lateral) */}
                  <div className="grid grid-cols-5 sm:grid-cols-8 gap-1.5 pt-2 border-t border-slate-100">
                    {visibleSlots.map((slot) => {
                      const cell = getCellForEmployeeSlot(emp, slot);
                      const meta = SHIFT_STATUS_META[cell.status];
                      const dateObj = new Date(slot.year, slot.monthIndex0, slot.day);
                      const dow = dateObj.getDay();
                      const conflict = conflictByEmpDateMap.get(`${emp.id}_${slot.isoDate}`);

                      return (
                        <button
                          key={`mob-slot-${emp.id}-${slot.isoDate}`}
                          type="button"
                          onClick={() => openCellEditor(emp, slot)}
                          className={`p-1.5 rounded-xl border text-center flex flex-col items-center justify-center transition-transform active:scale-95 ${
                            conflict
                              ? 'ring-2 ring-amber-500 border-amber-400 bg-amber-50/40'
                              : 'border-slate-200 bg-slate-50/60'
                          }`}
                        >
                          <span className="text-[10px] text-slate-500 font-semibold leading-none">
                            {slot.shortDateLabel} · {WEEKDAY_SHORT[dow]}
                          </span>
                          <span
                            className={`mt-1 w-7 h-6 rounded-md text-xs font-extrabold flex items-center justify-center ${meta.bgClass} ${meta.textClass}`}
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

      {/* Grade da Escala (Estilo Planilha Excel no Computador e Grade Deslizante no Mobile) */}
      <section
        className={`bg-white rounded-2xl border border-slate-200/90 shadow-2xs overflow-hidden ${
          mobileScheduleView === 'CARDS' ? 'hidden md:block' : ''
        }`}
      >
        {filteredEmployees.length === 0 ? (
          <div className="p-10 text-center space-y-3">
            <p className="text-base font-bold text-slate-800">
              Nenhum funcionário encontrado para os filtros selecionados.
            </p>
            <div className="flex justify-center gap-3">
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
                className="px-4 py-2 rounded-xl bg-slate-900 text-white text-xs font-semibold cursor-pointer"
              >
                Limpar Filtros
              </button>
              <button
                type="button"
                onClick={() => onUpdateNav({ activePage: 'colaboradores' })}
                className="px-4 py-2 rounded-xl bg-blue-600 text-white text-xs font-semibold cursor-pointer"
              >
                + Cadastrar Funcionários
              </button>
            </div>
          </div>
        ) : visibleSlots.length === 0 ? (
          <div className="p-10 text-center space-y-3">
            <p className="text-base font-bold text-emerald-800">
              Excelente! Nenhum dia deste período possui déficit de cobertura mínima.
            </p>
            <button
              type="button"
              onClick={() => onUpdateNav({ onlyUncoveredDaysInSchedule: false })}
              className="px-4 py-2 rounded-xl bg-blue-600 text-white text-xs font-semibold cursor-pointer"
            >
              Ver Todos os Dias do Período
            </button>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left print-table">
              <thead>
                {/* Linha Superior Agrupada identificando os meses das Quinzenas ou Mês Calendário */}
                <tr className="bg-slate-950 text-white border-b border-slate-800">
                  <th className="sticky left-0 z-20 bg-slate-950 px-3 py-1.5 text-[11px] font-bold text-blue-400 border-r border-slate-800">
                    {periodViewMode === 'CALENDAR_MONTH'
                      ? `${MONTH_NAMES[selectedMonth0]} / ${selectedYear}`
                      : `${MONTH_NAMES[selectedMonth0]} / ${MONTH_NAMES[nextYm.monthIndex0]}`}
                  </th>
                  {periodViewMode === 'CALENDAR_MONTH' ? (
                    <th
                      colSpan={visibleSlots.length}
                      className="px-2 py-1.5 text-center text-[11px] font-bold tracking-wide text-blue-200 bg-blue-950/70 border-r border-slate-800"
                    >
                      Mês Completo de {MONTH_NAMES[selectedMonth0]} de {selectedYear} (Dias 01 a{' '}
                      {startDaysInMonth})
                    </th>
                  ) : (
                    <>
                      {part1VisibleCount > 0 && (
                        <th
                          colSpan={part1VisibleCount}
                          className="px-2 py-1.5 text-center text-[11px] font-bold tracking-wide text-blue-200 bg-blue-950/70 border-r-2 border-blue-500/60"
                        >
                          2ª Quinzena de {MONTH_NAMES[selectedMonth0]} (Dias 16 a{' '}
                          {startDaysInMonth})
                        </th>
                      )}
                      {part2VisibleCount > 0 && (
                        <th
                          colSpan={part2VisibleCount}
                          className="px-2 py-1.5 text-center text-[11px] font-bold tracking-wide text-indigo-200 bg-indigo-950/70 border-r border-slate-800"
                        >
                          1ª Quinzena de {MONTH_NAMES[nextYm.monthIndex0]} (Dias 01 a 15)
                        </th>
                      )}
                    </>
                  )}
                  <th
                    colSpan={4}
                    className="px-2 py-1.5 text-center text-[10px] font-bold tracking-wide text-slate-300 bg-slate-900 border-l border-slate-700"
                  >
                    Totais do Período
                  </th>
                </tr>

                <tr className="bg-slate-900 text-white border-b border-slate-800">
                  <th
                    className={`sticky left-0 z-20 bg-slate-900 px-3 ${
                      isExcelCompactMode ? 'py-1.5 min-w-[185px]' : 'py-2.5 min-w-[215px]'
                    } max-w-[240px] text-xs font-bold tracking-tight border-r border-slate-800`}
                  >
                    Funcionário / Cargo / Setor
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

                    return (
                      <th
                        key={slot.isoDate}
                        className={`px-0.5 ${
                          isExcelCompactMode ? 'py-1 min-w-[30px]' : 'py-2 min-w-[35px]'
                        } text-center border-r border-slate-800 select-none ${
                          isFirstOfSecondFortnight ? 'border-l-2 border-l-blue-400' : ''
                        } ${
                          isToday
                            ? 'bg-blue-600 text-white'
                            : isWeekend
                            ? 'bg-slate-800 text-amber-300'
                            : slot.fortnightPart === 2 && periodViewMode !== 'CALENDAR_MONTH'
                            ? 'bg-slate-900/90 text-indigo-200'
                            : 'text-slate-200'
                        }`}
                      >
                        <div className="text-[9px] font-medium opacity-80 leading-none">
                          {WEEKDAY_SHORT[dow]}
                        </div>
                        <div className="text-xs font-bold tabular-nums leading-tight mt-0.5">
                          {String(slot.day).padStart(2, '0')}
                        </div>
                      </th>
                    );
                  })}
                  <th
                    title="Total de Plantões (Diurnos + Noturnos + Permutas)"
                    className="px-1.5 py-1.5 text-center text-[10px] font-extrabold text-blue-300 bg-slate-950 border-l border-slate-700 min-w-[34px]"
                  >
                    PL
                  </th>
                  <th
                    title="Total de Folgas de Escala (F)"
                    className="px-1.5 py-1.5 text-center text-[10px] font-extrabold text-slate-300 bg-slate-950 border-l border-slate-800 min-w-[32px]"
                  >
                    FG
                  </th>
                  <th
                    title="Total de Folgas de Banco de Horas (BH)"
                    className="px-1.5 py-1.5 text-center text-[10px] font-extrabold text-emerald-300 bg-slate-950 border-l border-slate-800 min-w-[32px]"
                  >
                    BH
                  </th>
                  <th
                    title="Atestados, Faltas ou Férias no período"
                    className="px-1.5 py-1.5 text-center text-[10px] font-extrabold text-amber-300 bg-slate-950 border-l border-slate-800 min-w-[34px]"
                  >
                    AUS
                  </th>
                </tr>
              </thead>

              <tbody className="divide-y divide-slate-200">
                {filteredEmployees.map((emp) => {
                  const unitName = getUnitName(emp.unitId);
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
                      className="hover:bg-teal-50/30 transition-colors group/row"
                    >
                      {/* Coluna fixa à esquerda com nome clicável */}
                      <td
                        className={`sticky left-0 z-10 bg-white group-hover/row:bg-teal-50/40 px-3 ${
                          isExcelCompactMode ? 'py-1' : 'py-2'
                        } border-r border-slate-200`}
                      >
                        <button
                          type="button"
                          onClick={() => onOpenEmployeeModal(emp.id)}
                          className="text-left group cursor-pointer block w-full"
                        >
                          <p className="text-xs font-bold text-slate-900 group-hover:text-teal-700 truncate leading-tight">
                            {emp.name}
                          </p>
                          <p className="text-[10px] text-slate-500 truncate leading-tight">
                            {emp.role} · {unitName}
                          </p>
                          {!isExcelCompactMode && (
                            <p className="text-[10px] text-slate-400 truncate leading-tight mt-0.5">
                              {REGIME_LABELS[emp.regime]} ({emp.workHours})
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
                              isExcelCompactMode ? 'p-0.5' : 'p-1'
                            } text-center border-r border-slate-200/80 ${
                              isFirstOfSecondFortnight ? 'border-l-2 border-l-teal-500/40' : ''
                            } ${
                              conflict
                                ? 'bg-amber-50'
                                : isWeekend
                                ? 'bg-slate-50/80'
                                : ''
                            }`}
                          >
                            <button
                              type="button"
                              onClick={() => openCellEditor(emp, slot)}
                              title={`${emp.name} — Dia ${slot.shortDateLabel}: ${meta.label}${
                                conflict ? ` · ⚠️ ALERTA: ${conflict.description}` : ''
                              }${
                                hasUnitOverride && cell.unitOverrideId
                                  ? ` · Direcionado para ${getUnitName(cell.unitOverrideId)}`
                                  : ''
                              }${cell.note ? ` (${cell.note})` : ''}${
                                cell.updatedBy ? ` · Alterado por ${cell.updatedBy}` : ''
                              }`}
                              className={`${
                                isExcelCompactMode ? 'w-6 h-6 rounded-md text-[10px]' : 'w-7 h-7 rounded-lg text-[11px]'
                              } mx-auto font-bold flex items-center justify-center transition-transform active:scale-95 cursor-pointer relative ${
                                meta.bgClass
                              } ${meta.textClass} ${
                                conflict ? 'ring-2 ring-amber-500 ring-offset-1' : ''
                              }`}
                            >
                              <span>{meta.code}</span>
                              {conflict ? (
                                <span className="w-2 h-2 rounded-full bg-amber-400 ring-1 ring-slate-950 absolute -top-0.5 -left-0.5" />
                              ) : null}
                              {cell.extraHours && cell.extraHours > 0 ? (
                                <span className="w-1.5 h-1.5 rounded-full bg-amber-300 absolute top-0.5 right-0.5" />
                              ) : cell.abonedHours && cell.abonedHours > 0 ? (
                                <span className="w-1.5 h-1.5 rounded-full bg-teal-200 ring-1 ring-slate-900/30 absolute top-0.5 right-0.5" />
                              ) : cell.extraHours && cell.extraHours < 0 && cell.status !== 'BH' ? (
                                <span className="w-1.5 h-1.5 rounded-full bg-red-300 ring-1 ring-slate-900/30 absolute top-0.5 right-0.5" />
                              ) : null}
                              {hasUnitOverride ? (
                                <span className="w-1.5 h-1.5 rounded-full bg-cyan-300 ring-1 ring-slate-900/40 absolute bottom-0.5 right-0.5" />
                              ) : null}
                            </button>
                            {!isExcelCompactMode && (
                              <>
                                {cell.extraHours && cell.extraHours > 0 ? (
                                  <div className="text-[9px] font-extrabold text-emerald-700 leading-none mt-0.5 tabular-nums">
                                    +{cell.extraHours}h
                                  </div>
                                ) : cell.abonedHours && cell.abonedHours > 0 ? (
                                  <div className="text-[8px] font-extrabold text-teal-700 leading-none mt-0.5">
                                    DECL
                                  </div>
                                ) : cell.extraHours && cell.extraHours < 0 && cell.status !== 'BH' ? (
                                  <div className="text-[9px] font-extrabold text-red-600 leading-none mt-0.5 tabular-nums">
                                    {cell.extraHours}h
                                  </div>
                                ) : null}
                              </>
                            )}
                          </td>
                        );
                      })}

                      {/* Colunas de Totais estilo Planilha Excel */}
                      <td className="px-1.5 py-1 text-center text-xs font-extrabold text-teal-800 bg-teal-50/40 border-l border-slate-300 tabular-nums">
                        {workShiftsTotal}
                      </td>
                      <td className="px-1.5 py-1 text-center text-xs font-bold text-slate-600 bg-slate-50/60 border-l border-slate-200 tabular-nums">
                        {folgasTotal}
                      </td>
                      <td className="px-1.5 py-1 text-center text-xs font-bold text-emerald-700 bg-emerald-50/30 border-l border-slate-200 tabular-nums">
                        {bhTotal}
                      </td>
                      <td
                        className={`px-1.5 py-1 text-center text-xs font-bold border-l border-slate-200 tabular-nums ${
                          absencesTotal > 0
                            ? 'text-amber-800 bg-amber-50/60'
                            : 'text-slate-400 bg-slate-50/30'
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
                <tr className="bg-slate-100 border-t-2 border-slate-300 font-bold">
                  <td className="sticky left-0 z-10 bg-slate-100 px-3 py-2 text-xs text-slate-800 border-r border-slate-300">
                    <div>Radar de Cobertura Mínima</div>
                    <div className="text-[10px] font-normal text-slate-500">
                      Toque no dia em vermelho para convocar folguista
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

                    return (
                      <td
                        key={slot.isoDate}
                        className={`p-1 text-center border-r border-slate-200 ${
                          isFirstOfSecondFortnight ? 'border-l-2 border-l-teal-500/40' : ''
                        } ${hasDeficit ? 'bg-red-50' : 'bg-emerald-50/40'}`}
                      >
                        <button
                          type="button"
                          onClick={() => setCoverageSlotModal(slot)}
                          className={`w-full py-1 rounded text-[10px] font-bold tabular-nums cursor-pointer ${
                            hasDeficit
                              ? 'bg-red-600 text-white hover:bg-red-700'
                              : 'text-emerald-800 hover:bg-emerald-100'
                          }`}
                          title={
                            hasDeficit
                              ? `Déficit em ${slot.shortDateLabel}: ${cov.scheduledCount}/${cov.minRequired} escalados. Toque para ver quem está de folga.`
                              : `Cobertura atingida em ${slot.shortDateLabel}: ${cov.scheduledCount}/${cov.minRequired}`
                          }
                        >
                          {cov.scheduledCount}/{cov.minRequired}
                        </button>
                      </td>
                    );
                  })}
                  <td colSpan={4} className="bg-slate-100 border-l border-slate-300 text-center text-[10px] text-slate-500 px-2">
                    {filteredEmployees.length} prof.
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>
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
          <div className="bg-white rounded-3xl max-w-lg w-full border border-slate-200 shadow-2xl overflow-hidden">
            <div className="bg-slate-900 text-white px-6 py-4 flex items-center justify-between">
              <div>
                <p className="text-xs text-teal-400 font-semibold">
                  Dia {String(editingCell.slot.day).padStart(2, '0')} de{' '}
                  {MONTH_NAMES[editingCell.slot.monthIndex0]} de {editingCell.slot.year} (
                  {editingCell.slot.shortDateLabel})
                </p>
                <h3 className="text-base font-bold text-white mt-0.5">
                  {editingCell.employee.name}
                </h3>
                <p className="text-xs text-slate-300">
                  {editingCell.employee.role} · {getUnitName(editingCell.employee.unitId)}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setEditingCell(null)}
                className="p-2 rounded-xl bg-slate-800 text-slate-300 hover:text-white cursor-pointer"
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
                      <div className="p-4 rounded-2xl bg-emerald-50 border border-emerald-200 space-y-3">
                        <div className="flex items-start gap-2.5 text-xs text-emerald-950">
                          <Clock className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" />
                          <div>
                            <p className="font-bold">
                              Folga por Banco de Horas (BH) — Colaborador não vem neste dia
                            </p>
                            <p className="text-[11px] text-emerald-800 mt-0.5">
                              Saldo atual:{' '}
                              <strong>
                                {editingCell.employee.hourBankBalance > 0 ? '+' : ''}
                                {editingCell.employee.hourBankBalance}h
                              </strong>{' '}
                              → Saldo após desconto (-{deductVal}h):{' '}
                              <strong
                                className={
                                  projectedBalance < 0 ? 'text-red-700' : 'text-emerald-900'
                                }
                              >
                                {projectedBalance > 0 ? '+' : ''}
                                {projectedBalance}h
                              </strong>
                            </p>
                          </div>
                        </div>

                        <div>
                          <label className="block text-xs font-bold text-emerald-900 mb-1.5">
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
                              className="w-28 px-3 py-2 rounded-xl border border-emerald-300 bg-white text-base font-bold text-slate-900 tabular-nums"
                            />
                            <div className="flex flex-wrap items-center gap-1.5">
                              {[4, 6, 8, 12].map((preset) => (
                                <button
                                  key={preset}
                                  type="button"
                                  onClick={() => setBhDeductHoursInput(preset)}
                                  className={`px-2.5 py-1.5 rounded-lg text-xs font-bold border cursor-pointer ${
                                    bhDeductHoursInput === preset
                                      ? 'bg-emerald-600 text-white border-emerald-700'
                                      : 'bg-white text-emerald-900 border-emerald-200 hover:bg-emerald-100'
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
                      <label className="block text-xs font-bold text-slate-700 mb-1">
                        Setor apenas neste dia ({editingCell.slot.shortDateLabel} — não altera os outros dias)
                      </label>
                      <select
                        value={cellUnitId || editingCell.employee.unitId}
                        onChange={(e) => setCellUnitId(e.target.value)}
                        className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 bg-white text-base text-slate-900"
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
                    <label className="block text-xs font-bold text-slate-700 mb-1">
                      Observação / Justificativa (opcional)
                    </label>
                    <input
                      type="text"
                      value={cellNote}
                      onChange={(e) => setCellNote(e.target.value)}
                      placeholder="Ex: Cobrindo setor de urgência, atestado entregue..."
                      className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 bg-white text-base text-slate-900"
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
                    <label className="block text-xs font-bold text-slate-700 mb-1">
                      Qual colega vai cobrir este plantão?
                    </label>
                    <select
                      value={swapPartnerId}
                      onChange={(e) => setSwapPartnerId(e.target.value)}
                      className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 bg-white text-base text-slate-900"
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
                    <label className="block text-xs font-bold text-slate-700 mb-1">
                      Data de Devolução do Plantão
                    </label>
                    <input
                      type="date"
                      value={swapReturnDate}
                      onChange={(e) => setSwapReturnDate(e.target.value)}
                      className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 bg-white text-base text-slate-900"
                    />
                  </div>
                </div>
              )}

              {modalTab === 'HORA_EXTRA' && (
                <div className="space-y-4">
                  <div className="grid grid-cols-2 gap-2 p-1.5 rounded-xl bg-slate-100 border border-slate-200">
                    <button
                      type="button"
                      onClick={() => setHourTabMode('CREDITO')}
                      className={`py-2 px-2.5 rounded-lg text-xs font-bold transition-colors cursor-pointer text-left ${
                        hourTabMode === 'CREDITO'
                          ? 'bg-emerald-700 text-white shadow-xs'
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
                      className={`py-2 px-2.5 rounded-lg text-xs font-bold transition-colors cursor-pointer text-left ${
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
                      className={`py-2 px-2.5 rounded-lg text-xs font-bold transition-colors cursor-pointer text-left ${
                        hourTabMode === 'ATRASO_BH'
                          ? 'bg-red-600 text-white shadow-xs'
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
                      className={`py-2 px-2.5 rounded-lg text-xs font-bold transition-colors cursor-pointer text-left ${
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
                      <div className="p-3.5 rounded-xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-950 flex items-start gap-2.5">
                        <Clock className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" />
                        <span>
                          Registre quando {editingCell.employee.name.split(' ')[0]}{' '}
                          <strong>ficou até mais tarde</strong> ou fez hora extra. O tempo é somado automaticamente ao Banco de Horas (Saldo atual:{' '}
                          <strong>
                            {editingCell.employee.hourBankBalance >= 0 ? '+' : ''}
                            {editingCell.employee.hourBankBalance}h
                          </strong>
                          ).
                        </span>
                      </div>

                      <div className="grid grid-cols-2 gap-3 bg-slate-50 p-3 rounded-xl border border-slate-200">
                        <div>
                          <label className="block text-[11px] font-bold text-slate-700 mb-1">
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
                            className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white text-base font-bold text-slate-900 tabular-nums"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] font-bold text-emerald-800 mb-1">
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
                            className="w-full px-3 py-2 rounded-xl border-2 border-emerald-600 bg-white text-base font-bold text-slate-900 tabular-nums"
                          />
                        </div>
                      </div>

                      <div>
                        <label className="block text-xs font-bold text-slate-700 mb-1.5">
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
                            className="w-24 px-3 py-2 rounded-xl border border-slate-300 bg-white text-base font-bold text-slate-900 tabular-nums"
                          />
                          {[0.5, 1, 1.5, 2, 3, 4, 6, 12].map((preset) => (
                            <button
                              key={preset}
                              type="button"
                              onClick={() => setExtraHoursInput(preset)}
                              className={`px-2.5 py-1.5 rounded-lg text-xs font-bold border cursor-pointer tabular-nums ${
                                extraHoursInput === preset
                                  ? 'bg-emerald-700 text-white border-emerald-800'
                                  : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                              }`}
                            >
                              +{formatDecimalHoursPtBr(preset)}
                            </button>
                          ))}
                        </div>
                      </div>

                      <div>
                        <label className="block text-xs font-bold text-slate-700 mb-1">
                          Motivo / Observação (opcional)
                        </label>
                        <input
                          type="text"
                          value={cellNote}
                          onChange={(e) => setCellNote(e.target.value)}
                          placeholder="Ex: Ficou até mais tarde para finalizar atendimento / cobrir setor..."
                          className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 bg-white text-base text-slate-900"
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

                      <div className="grid grid-cols-2 gap-2">
                        <button
                          type="button"
                          onClick={() => setCellLateOrEarlyMode('ENTROU_MAIS_TARDE')}
                          className={`py-2 px-3 rounded-xl border text-xs font-bold cursor-pointer ${
                            cellLateOrEarlyMode === 'ENTROU_MAIS_TARDE'
                              ? 'bg-teal-700 text-white border-teal-800'
                              : 'bg-white text-slate-700 border-slate-300'
                          }`}
                        >
                          Entrou mais tarde
                        </button>
                        <button
                          type="button"
                          onClick={() => setCellLateOrEarlyMode('SAIU_MAIS_CEDO')}
                          className={`py-2 px-3 rounded-xl border text-xs font-bold cursor-pointer ${
                            cellLateOrEarlyMode === 'SAIU_MAIS_CEDO'
                              ? 'bg-teal-700 text-white border-teal-800'
                              : 'bg-white text-slate-700 border-slate-300'
                          }`}
                        >
                          Saiu mais cedo
                        </button>
                      </div>

                      <div className="grid grid-cols-2 gap-3 bg-slate-50 p-3 rounded-xl border border-slate-200">
                        <div>
                          <label className="block text-[11px] font-bold text-slate-700 mb-1">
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
                            className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white text-base font-bold text-slate-900 tabular-nums"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] font-bold text-teal-800 mb-1">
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
                            className="w-full px-3 py-2 rounded-xl border-2 border-teal-600 bg-white text-base font-bold text-slate-900 tabular-nums"
                          />
                        </div>
                      </div>

                      <div>
                        <label className="block text-xs font-bold text-slate-700 mb-1.5">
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
                            className="w-24 px-3 py-2 rounded-xl border border-slate-300 bg-white text-base font-bold text-slate-900 tabular-nums"
                          />
                          {[0.5, 1, 1.5, 2, 3, 4].map((preset) => (
                            <button
                              key={preset}
                              type="button"
                              onClick={() => setExtraHoursInput(preset)}
                              className={`px-2.5 py-1.5 rounded-lg text-xs font-bold border cursor-pointer tabular-nums ${
                                extraHoursInput === preset
                                  ? 'bg-teal-700 text-white border-teal-800'
                                  : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                              }`}
                            >
                              {formatDecimalHoursPtBr(preset)}
                            </button>
                          ))}
                        </div>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        <button
                          type="button"
                          onClick={() => setCellDeclarationDelivered(true)}
                          className={`p-2.5 rounded-xl border text-left text-xs font-bold cursor-pointer flex items-center gap-2 ${
                            cellDeclarationDelivered
                              ? 'bg-teal-700 text-white border-teal-800'
                              : 'bg-white text-slate-700 border-slate-300'
                          }`}
                        >
                          <Check className="w-4 h-4 shrink-0" />
                          <span>Entregou Declaração de Horas</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setCellDeclarationDelivered(false)}
                          className={`p-2.5 rounded-xl border text-left text-xs font-bold cursor-pointer flex items-center gap-2 ${
                            !cellDeclarationDelivered
                              ? 'bg-amber-600 text-white border-amber-700'
                              : 'bg-white text-slate-700 border-slate-300'
                          }`}
                        >
                          <Clock className="w-4 h-4 shrink-0" />
                          <span>Pendente entregar o papel</span>
                        </button>
                      </div>

                      <div>
                        <label className="block text-xs font-bold text-slate-700 mb-1">
                          Observação (opcional)
                        </label>
                        <input
                          type="text"
                          value={cellNote}
                          onChange={(e) => setCellNote(e.target.value)}
                          placeholder="Ex: Consulta médica / exame laboratorial pela manhã..."
                          className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 bg-white text-base text-slate-900"
                        />
                      </div>
                    </div>
                  )}

                  {hourTabMode === 'ATRASO_BH' && (
                    <div className="space-y-3">
                      <div className="p-3.5 rounded-xl bg-red-50 border border-red-200 text-xs text-red-950 flex items-start gap-2.5">
                        <Clock className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                        <span>
                          Registre quando {editingCell.employee.name.split(' ')[0]} entrou mais tarde ou saiu mais cedo <strong>sem declaração médica</strong>. As horas serão descontadas do Banco de Horas (Saldo atual:{' '}
                          <strong>
                            {editingCell.employee.hourBankBalance >= 0 ? '+' : ''}
                            {editingCell.employee.hourBankBalance}h
                          </strong>
                          ).
                        </span>
                      </div>

                      <div className="grid grid-cols-2 gap-3 bg-slate-50 p-3 rounded-xl border border-slate-200">
                        <div>
                          <label className="block text-[11px] font-bold text-slate-700 mb-1">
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
                            className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white text-base font-bold text-slate-900 tabular-nums"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] font-bold text-red-700 mb-1">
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
                            className="w-full px-3 py-2 rounded-xl border-2 border-red-500 bg-white text-base font-bold text-slate-900 tabular-nums"
                          />
                        </div>
                      </div>

                      <div>
                        <label className="block text-xs font-bold text-slate-700 mb-1.5">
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
                            className="w-24 px-3 py-2 rounded-xl border border-slate-300 bg-white text-base font-bold text-slate-900 tabular-nums"
                          />
                          {[0.5, 1, 1.5, 2, 3, 4].map((preset) => (
                            <button
                              key={preset}
                              type="button"
                              onClick={() => setExtraHoursInput(preset)}
                              className={`px-2.5 py-1.5 rounded-lg text-xs font-bold border cursor-pointer tabular-nums ${
                                extraHoursInput === preset
                                  ? 'bg-red-600 text-white border-red-700'
                                  : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                              }`}
                            >
                              -{formatDecimalHoursPtBr(preset)}
                            </button>
                          ))}
                        </div>
                      </div>

                      <div>
                        <label className="block text-xs font-bold text-slate-700 mb-1">
                          Observação (opcional)
                        </label>
                        <input
                          type="text"
                          value={cellNote}
                          onChange={(e) => setCellNote(e.target.value)}
                          placeholder="Ex: Entrou mais tarde por motivo particular (descontar do BH)"
                          className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 bg-white text-base text-slate-900"
                        />
                      </div>
                    </div>
                  )}

                  {hourTabMode === 'DESCONTO_BH' && (
                    <>
                      <div className="p-3.5 rounded-xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-950 flex items-start gap-2.5">
                        <Clock className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" />
                        <span>
                          Marca o dia na escala como <strong>BH (Banco de Horas)</strong> indicando que o colaborador foi dispensado o dia todo e desconta automaticamente do saldo (Saldo atual:{' '}
                          <strong>
                            {editingCell.employee.hourBankBalance >= 0 ? '+' : ''}
                            {editingCell.employee.hourBankBalance}h
                          </strong>
                          ).
                        </span>
                      </div>

                      <div>
                        <label className="block text-xs font-bold text-slate-700 mb-1.5">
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
                            className="w-28 px-3.5 py-2.5 rounded-xl border border-slate-300 bg-white text-base font-bold text-slate-900 tabular-nums"
                          />
                          {[4, 6, 8, 12].map((preset) => (
                            <button
                              key={preset}
                              type="button"
                              onClick={() => setBhDeductHoursInput(preset)}
                              className={`px-3 py-2 rounded-xl text-xs font-bold border cursor-pointer ${
                                bhDeductHoursInput === preset
                                  ? 'bg-emerald-600 text-white border-emerald-700'
                                  : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                              }`}
                            >
                              -{preset}h
                            </button>
                          ))}
                        </div>
                      </div>

                      <div>
                        <label className="block text-xs font-bold text-slate-700 mb-1">
                          Observação (opcional)
                        </label>
                        <input
                          type="text"
                          value={cellNote}
                          onChange={(e) => setCellNote(e.target.value)}
                          placeholder="Ex: Folga BH concedida pela supervisão"
                          className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 bg-white text-base text-slate-900"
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
                  className="text-xs font-bold text-teal-700 hover:underline cursor-pointer"
                >
                  Abrir Prontuário Completo →
                </button>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setEditingCell(null)}
                    className="px-4 py-2.5 rounded-xl border border-slate-300 text-slate-700 text-xs font-semibold hover:bg-slate-50 cursor-pointer"
                  >
                    Cancelar
                  </button>
                  <button
                    type="submit"
                    className="px-5 py-2.5 rounded-xl bg-[#0d9488] hover:bg-teal-700 text-white text-xs font-bold transition-colors cursor-pointer"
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
          <div className="bg-white rounded-3xl max-w-lg w-full border border-slate-200 shadow-2xl overflow-hidden">
            <div className="bg-slate-900 text-white px-6 py-4 flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <Calendar className="w-5 h-5 text-teal-400" />
                <div>
                  <h3 className="text-base font-bold text-white">
                    Radar de Cobertura — Dia {coverageSlotModal.shortDateLabel}/
                    {coverageSlotModal.year}
                  </h3>
                  <p className="text-xs text-slate-300">
                    Escalados: {dailyCoverageMap[coverageSlotModal.isoDate]?.scheduledCount} ·
                    Mínimo necessário: {dailyCoverageMap[coverageSlotModal.isoDate]?.minRequired}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setCoverageSlotModal(null)}
                className="p-2 rounded-xl bg-slate-800 text-slate-300 hover:text-white cursor-pointer"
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
                          <p className="text-xs font-bold text-slate-900">{emp.name}</p>
                          <p className="text-[11px] text-slate-500">
                            {emp.role} · {getUnitName(emp.unitId)} · Saldo BH:{' '}
                            {emp.hourBankBalance >= 0 ? '+' : ''}
                            {emp.hourBankBalance}h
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
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-[#0d9488] hover:bg-teal-700 text-white text-xs font-bold cursor-pointer shrink-0"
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
          <div className="bg-white rounded-3xl max-w-6xl w-full border border-slate-200 shadow-2xl overflow-hidden my-auto flex flex-col max-h-[92vh]">
            {/* Cabeçalho do Modal */}
            <div className="bg-[#0f172a] text-white px-5 py-4 flex items-center justify-between gap-3 shrink-0">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-indigo-500/20 border border-indigo-400/30 flex items-center justify-center text-indigo-300 shrink-0">
                  <FileUp className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-sm md:text-base font-bold">
                    Importar Escala Pronta para o Aplicativo
                  </h3>
                  <p className="text-xs text-slate-300">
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
                className="p-2 rounded-xl bg-slate-800 text-slate-300 hover:text-white cursor-pointer shrink-0"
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
                className="p-2 rounded-xl bg-slate-800 text-slate-300 hover:text-white cursor-pointer"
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
                      className="px-3.5 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold cursor-pointer shrink-0"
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
                className="p-2 rounded-xl bg-slate-800 text-slate-300 hover:text-white cursor-pointer"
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

