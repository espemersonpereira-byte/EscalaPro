import React, { useMemo, useState } from 'react';
import {
  AbsenceRecord,
  Employee,
  EscalaProState,
  HospitalUnit,
  NavigationContext,
  ScheduleCellData,
  SHIFT_STATUS_META,
  ShiftStatus,
  UNIT_SHIFT_MODE_LABELS,
} from '../types';
import {
  computeRegimeShiftForDay,
  formatHourBankBalance,
  formatIsoDate,
  getDaysInMonth,
  getYearMonthKey,
  parseIsoDateParts,
} from '../services/storageService';
import {
  AlertTriangle,
  ArrowLeftRight,
  Building2,
  Calendar,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  FileWarning,
  Moon,
  RotateCcw,
  Sun,
  UserCheck,
  UserPlus,
  Users,
  UserX,
  X,
} from 'lucide-react';

interface DashboardPageProps {
  state: EscalaProState;
  onNavigate: (updates: Partial<NavigationContext>) => void;
  onOpenEmployeeModal: (employeeId: string) => void;
  onOpenNewEmployeeForUnit?: (unitId: string) => void;
  onOpenQuickLeaveWizard?: (
    employeeId?: string | null,
    initialType?: 'FOLGA' | 'ATESTADO' | 'DECLARACAO_HORAS' | 'FALTA' | 'FERIAS'
  ) => void;
  onUpdateScheduleCell?: (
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
}

export const DashboardPage: React.FC<DashboardPageProps> = ({
  state,
  onNavigate,
  onOpenEmployeeModal,
  onOpenNewEmployeeForUnit,
  onOpenQuickLeaveWizard,
  onUpdateScheduleCell,
}) => {
  const now = new Date();
  const todayIso = formatIsoDate(now.getFullYear(), now.getMonth(), now.getDate());
  const tomorrowObj = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  const tomorrowIso = formatIsoDate(
    tomorrowObj.getFullYear(),
    tomorrowObj.getMonth(),
    tomorrowObj.getDate()
  );

  const [selectedDateIso, setSelectedDateIso] = useState<string>(todayIso);
  const [expandedOffUnits, setExpandedOffUnits] = useState<Record<string, boolean>>({});
  const [redirectModal, setRedirectModal] = useState<{
    employeeId: string;
    targetUnitId: string;
    shiftStatus: ShiftStatus;
    note: string;
  } | null>(null);
  const [redirectToast, setRedirectToast] = useState<string | null>(null);

  const { year, monthIndex0, day } = parseIsoDateParts(selectedDateIso);
  const ymKey = getYearMonthKey(year, monthIndex0);
  const shortSelectedDate = `${String(day).padStart(2, '0')}/${String(monthIndex0 + 1).padStart(2, '0')}`;

  const getEmployeeStatusOnDate = (emp: Employee, y: number, m0: number, d: number): ShiftStatus => {
    const k = getYearMonthKey(y, m0);
    const saved = state.schedules[k]?.[emp.id]?.[d]?.status;
    if (saved) return saved;
    return computeRegimeShiftForDay(emp, y, m0, d);
  };

  const getEmployeeUnitOnDate = (emp: Employee, y: number, m0: number, d: number): string => {
    const k = getYearMonthKey(y, m0);
    const overrideId = state.schedules[k]?.[emp.id]?.[d]?.unitOverrideId;
    if (overrideId && state.units.some((u) => u.id === overrideId)) {
      return overrideId;
    }
    return emp.unitId;
  };

  const getUnitName = (unitId: string): string => {
    return state.units.find((u) => u.id === unitId)?.name || 'Setor';
  };

  const kpiStats = useMemo(() => {
    const activeEmployees = state.employees.filter((e) => e.active);
    let shiftsOnSelectedDate = 0;
    let absencesInMonth = 0;
    const employeesWithActiveCertificate = new Set<string>();
    const daysCount = getDaysInMonth(year, monthIndex0);

    for (const emp of activeEmployees) {
      const stToday = getEmployeeStatusOnDate(emp, year, monthIndex0, day);
      if (stToday === 'D' || stToday === 'N' || stToday === 'TR') {
        shiftsOnSelectedDate++;
      }
      if (stToday === 'AT') {
        employeesWithActiveCertificate.add(emp.id);
      }

      for (let d = 1; d <= daysCount; d++) {
        const st = getEmployeeStatusOnDate(emp, year, monthIndex0, d);
        if (st === 'FA') {
          absencesInMonth++;
        }
        if (st === 'AT' && d >= day) {
          employeesWithActiveCertificate.add(emp.id);
        }
      }
    }

    const getUnitRequirementsOnSelectedDate = (unit: HospitalUnit) => {
      const dow = new Date(year, monthIndex0, day).getDay();
      const isWeekend = dow === 0 || dow === 6;
      const baseUnitEmployees = activeEmployees.filter((e) => e.unitId === unit.id);
      const isEffectiveSegSex =
        unit.shiftMode === 'SEG_SEX' ||
        (baseUnitEmployees.length > 0 && baseUnitEmployees.every((e) => e.regime === '5x2'));

      if (isEffectiveSegSex && isWeekend) {
        return {
          dayNeeded: 0,
          nightNeeded: 0,
          operatesDay: true,
          operatesNight: false,
          isWeekendClosed: true,
          isEffectiveSegSex,
        };
      }

      const operatesDay = unit.shiftMode !== 'NOTURNO';
      const operatesNight =
        unit.shiftMode !== 'DIURNO' && unit.shiftMode !== 'SEG_SEX' && !isEffectiveSegSex;

      // Colaboradores 5x2 deste setor que não trabalham no setor neste dia (folga F, BH, FE ou remanejados para outro setor) não geram falso alerta de déficit
      const nonWorking5x2InUnitCount = baseUnitEmployees.filter((e) => {
        if (e.regime !== '5x2') return false;
        const effUnit = getEmployeeUnitOnDate(e, year, monthIndex0, day);
        if (effUnit !== unit.id) return true;
        const st = getEmployeeStatusOnDate(e, year, monthIndex0, day);
        return st === 'F' || st === 'BH' || st === 'FE';
      }).length;

      const rawDayNeeded = operatesDay ? unit.minStaffDay : 0;
      const dayNeeded = Math.max(0, rawDayNeeded - nonWorking5x2InUnitCount);
      const nightNeeded = operatesNight ? unit.minStaffNight : 0;

      return {
        dayNeeded,
        nightNeeded,
        operatesDay,
        operatesNight,
        isWeekendClosed: false,
        isEffectiveSegSex,
      };
    };

    let uncoveredUnitsCount = 0;
    for (const unit of state.units) {
      const unitEmployees = activeEmployees.filter(
        (e) => getEmployeeUnitOnDate(e, year, monthIndex0, day) === unit.id
      );
      const dayStaff = unitEmployees.filter((e) => {
        const s = getEmployeeStatusOnDate(e, year, monthIndex0, day);
        return s === 'D' || (s === 'TR' && e.defaultShift === 'Diurno');
      }).length;
      const nightStaff = unitEmployees.filter((e) => {
        const s = getEmployeeStatusOnDate(e, year, monthIndex0, day);
        return s === 'N' || (s === 'TR' && e.defaultShift === 'Noturno');
      }).length;

      const req = getUnitRequirementsOnSelectedDate(unit);
      const dayDeficit = req.operatesDay && dayStaff < req.dayNeeded;
      const nightDeficit = req.operatesNight && nightStaff < req.nightNeeded;
      if (dayDeficit || nightDeficit) {
        uncoveredUnitsCount++;
      }
    }

    return {
      activeCount: activeEmployees.length,
      shiftsOnSelectedDate,
      absencesInMonth,
      activeCertificatesCount: employeesWithActiveCertificate.size,
      uncoveredUnitsCount,
    };
  }, [state.employees, state.schedules, state.units, year, monthIndex0, day]);

  const toggleOffList = (unitId: string) => {
    setExpandedOffUnits((prev) => ({ ...prev, [unitId]: !prev[unitId] }));
  };

  const formattedSelectedDate = useMemo(() => {
    const dObj = new Date(year, monthIndex0, day);
    return dObj.toLocaleDateString('pt-BR', {
      weekday: 'long',
      day: '2-digit',
      month: 'long',
      year: 'numeric',
    });
  }, [year, monthIndex0, day]);

  const getInitials = (fullName: string) => {
    return fullName
      .split(' ')
      .filter(Boolean)
      .slice(0, 2)
      .map((n) => n[0]?.toUpperCase())
      .join('');
  };

  const openRedirectModal = (emp?: Employee) => {
    const activeEmployees = state.employees.filter((e) => e.active);
    const chosen =
      emp ||
      activeEmployees.find((e) => {
        const st = getEmployeeStatusOnDate(e, year, monthIndex0, day);
        return st === 'D' || st === 'N' || st === 'TR';
      }) ||
      activeEmployees[0];

    if (!chosen) return;
    const currentUnitId = getEmployeeUnitOnDate(chosen, year, monthIndex0, day);
    const currentStatus = getEmployeeStatusOnDate(chosen, year, monthIndex0, day);
    const savedCell = state.schedules[ymKey]?.[chosen.id]?.[day];
    setRedirectModal({
      employeeId: chosen.id,
      targetUnitId: currentUnitId,
      shiftStatus: currentStatus,
      note: savedCell?.note || '',
    });
  };

  const handleSelectRedirectEmployee = (newEmpId: string) => {
    const chosen = state.employees.find((e) => e.id === newEmpId);
    if (!chosen) return;
    const currentUnitId = getEmployeeUnitOnDate(chosen, year, monthIndex0, day);
    const currentStatus = getEmployeeStatusOnDate(chosen, year, monthIndex0, day);
    const savedCell = state.schedules[ymKey]?.[chosen.id]?.[day];
    setRedirectModal({
      employeeId: chosen.id,
      targetUnitId: currentUnitId,
      shiftStatus: currentStatus,
      note: savedCell?.note || '',
    });
  };

  const handleSaveRedirectForDay = (e: React.FormEvent) => {
    e.preventDefault();
    if (!redirectModal || !onUpdateScheduleCell) return;
    const targetEmp = state.employees.find((emp) => emp.id === redirectModal.employeeId);
    if (!targetEmp) return;

    const existingCell = state.schedules[ymKey]?.[targetEmp.id]?.[day];
    const isBackToOriginal = redirectModal.targetUnitId === targetEmp.unitId;
    const targetUnitName = getUnitName(redirectModal.targetUnitId);
    const originalUnitName = getUnitName(targetEmp.unitId);

    const updatedCell: ScheduleCellData = {
      ...(existingCell || {}),
      status: redirectModal.shiftStatus,
      unitOverrideId: isBackToOriginal ? '' : redirectModal.targetUnitId,
      note: redirectModal.note.trim()
        ? redirectModal.note.trim()
        : isBackToOriginal
        ? existingCell?.note
        : `Direcionado para ${targetUnitName} apenas em ${shortSelectedDate}`,
    };

    onUpdateScheduleCell(year, monthIndex0, targetEmp.id, day, updatedCell);
    setRedirectModal(null);
    setRedirectToast(
      isBackToOriginal
        ? `${targetEmp.name} retornou para ${originalUnitName} no dia ${shortSelectedDate}.`
        : `${targetEmp.name} direcionado(a) para ${targetUnitName} apenas em ${shortSelectedDate}. Os outros dias permanecem em ${originalUnitName}.`
    );
    window.setTimeout(() => setRedirectToast(null), 5000);
  };

  const handleRestoreOriginalUnitForDay = () => {
    if (!redirectModal || !onUpdateScheduleCell) return;
    const targetEmp = state.employees.find((emp) => emp.id === redirectModal.employeeId);
    if (!targetEmp) return;

    const existingCell = state.schedules[ymKey]?.[targetEmp.id]?.[day];
    onUpdateScheduleCell(year, monthIndex0, targetEmp.id, day, {
      ...(existingCell || {}),
      status: redirectModal.shiftStatus,
      unitOverrideId: '',
      note: undefined,
    });
    setRedirectModal(null);
    setRedirectToast(
      `${targetEmp.name} restaurado(a) para ${getUnitName(targetEmp.unitId)} no dia ${shortSelectedDate}.`
    );
    window.setTimeout(() => setRedirectToast(null), 4500);
  };

  return (
    <div className="space-y-5">
      {/* Cabeçalho Contextual da Aba Início (Título à esquerda + Seletor de Data + 1 CTA Primário) */}
      <section className="bg-white rounded-xl border border-slate-200 p-4 md:p-5 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4 shadow-xs">
        <div className="flex items-center gap-3.5 min-w-0">
          <button
            type="button"
            onClick={() => onNavigate({ activePage: 'configuracoes' })}
            className="w-11 h-11 rounded-full bg-[#0C3A3E] text-white border border-[#0C3A3E] flex items-center justify-center font-semibold text-sm overflow-hidden shrink-0 cursor-pointer"
            title="Editar perfil do gestor"
          >
            {state.manager.avatarBase64 ? (
              <img
                src={state.manager.avatarBase64}
                alt={state.manager.name}
                referrerPolicy="no-referrer"
                className="w-full h-full object-cover"
              />
            ) : (
              <span>{getInitials(state.manager.name || 'Gestor')}</span>
            )}
          </button>

          <div className="min-w-0">
            <h1 className="text-lg font-semibold tracking-tight text-slate-900 truncate">
              Plantão do Dia — {state.manager.name || 'Gestor(a)'}
            </h1>
            <p className="text-xs text-slate-500 capitalize truncate tabular-nums">
              {formattedSelectedDate} · {state.manager.hospitalName || 'Hospital'}
            </p>
          </div>
        </div>

        {/* Seletor de data + 1 único botão sólido primário na tela */}
        <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-center gap-2 w-full sm:w-auto">
          <div className="flex flex-wrap sm:flex-nowrap items-center gap-1 bg-slate-100 p-1 rounded-lg border border-slate-200 w-full sm:w-auto">
            <button
              type="button"
              onClick={() => setSelectedDateIso(todayIso)}
              className={`flex-1 sm:flex-initial px-3 py-2 sm:py-1.5 rounded-md text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                selectedDateIso === todayIso
                  ? 'bg-white text-teal-700 font-semibold shadow-2xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Hoje
            </button>
            <button
              type="button"
              onClick={() => setSelectedDateIso(tomorrowIso)}
              className={`flex-1 sm:flex-initial px-3 py-2 sm:py-1.5 rounded-md text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                selectedDateIso === tomorrowIso
                  ? 'bg-white text-teal-700 font-semibold shadow-2xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Amanhã
            </button>
            <div className="relative flex items-center w-full sm:w-auto min-w-0">
              <Calendar className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 pointer-events-none" />
              <input
                type="date"
                value={selectedDateIso}
                onChange={(e) => {
                  if (e.target.value) setSelectedDateIso(e.target.value);
                }}
                aria-label="Escolher data do plantão"
                className="appearance-none w-full min-w-0 max-w-full box-border bg-white border border-slate-300 rounded-md pl-8 pr-2.5 py-1.5 sm:py-1 text-xs font-medium text-slate-900 tabular-nums focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-700 cursor-pointer"
              />
            </div>
          </div>

          {onOpenQuickLeaveWizard && (
            <button
              type="button"
              onClick={() => onOpenQuickLeaveWizard(null, 'ATESTADO')}
              className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-3.5 py-2.5 sm:py-2 rounded-lg bg-[#0C3A3E] hover:bg-[#147A7C] text-white text-xs font-medium transition-colors cursor-pointer whitespace-nowrap"
            >
              <FileWarning className="w-3.5 h-3.5" />
              <span>+ Lançar Atestado / Horas</span>
            </button>
          )}
        </div>
      </section>

      {/* 4 Cards KPI Sóbrios com Números Tabulares */}
      <section className="grid grid-cols-2 lg:grid-cols-4 bg-white border border-[#E7E2D9] rounded-[10px] overflow-hidden divide-x divide-y lg:divide-y-0 divide-[#E7E2D9]">
        <button
          type="button"
          onClick={() =>
            onNavigate({
              activePage: 'colaboradores',
              collaboratorStatusFilter: 'ATIVOS',
              selectedUnitFilter: 'TODAS',
              highlightAbsencesReport: false,
            })
          }
          className="text-left bg-white hover:bg-[#F7F5F0] p-3 sm:p-4 transition-colors cursor-pointer min-w-0"
        >
          <div className="flex items-center justify-between gap-1">
            <span className="ep-micro truncate">Equipe Ativa</span>
            <Users className="w-4 h-4 text-slate-400 shrink-0" />
          </div>
          <p className="font-display text-xl sm:text-2xl font-bold text-[#1C1917] tabular-nums mt-1">
            {kpiStats.activeCount}
          </p>
          <p className="text-xs text-teal-700 font-medium mt-1 truncate">Ver equipe →</p>
        </button>

        <button
          type="button"
          onClick={() =>
            onNavigate({
              activePage: 'escala',
              selectedUnitFilter: 'TODAS',
              onlyUncoveredDaysInSchedule: false,
            })
          }
          className="text-left bg-white hover:bg-[#F7F5F0] p-3 sm:p-4 transition-colors cursor-pointer min-w-0"
        >
          <div className="flex items-center justify-between gap-1">
            <span className="ep-micro truncate">Plantões no Dia</span>
            <UserCheck className="w-4 h-4 text-slate-400 shrink-0" />
          </div>
          <p className="font-display text-xl sm:text-2xl font-bold text-[#1C1917] tabular-nums mt-1">
            {kpiStats.shiftsOnSelectedDate}
          </p>
          <p className="text-xs text-teal-700 font-medium mt-1 truncate">Ver escala →</p>
        </button>

        <button
          type="button"
          onClick={() =>
            onNavigate({
              activePage: 'colaboradores',
              collaboratorStatusFilter: 'COM_FALTAS',
              selectedUnitFilter: 'TODAS',
              highlightAbsencesReport: true,
            })
          }
          className="text-left bg-white hover:bg-[#F7F5F0] p-3 sm:p-4 transition-colors cursor-pointer min-w-0"
        >
          <div className="flex items-center justify-between gap-1">
            <span className="ep-micro truncate">Faltas no Mês</span>
            <UserX className="w-4 h-4 text-slate-400 shrink-0" />
          </div>
          <p className="font-display text-xl sm:text-2xl font-bold text-[#1C1917] tabular-nums mt-1">
            {kpiStats.absencesInMonth}
          </p>
          <p className="text-xs text-slate-500 font-medium mt-1 truncate">Ver ocorrências →</p>
        </button>

        <button
          type="button"
          onClick={() =>
            onNavigate({
              activePage: 'colaboradores',
              collaboratorStatusFilter: 'EM_ATESTADO',
              selectedUnitFilter: 'TODAS',
              highlightAbsencesReport: false,
            })
          }
          className="text-left bg-white hover:bg-[#F7F5F0] p-3 sm:p-4 transition-colors cursor-pointer min-w-0"
        >
          <div className="flex items-center justify-between gap-1">
            <span className="ep-micro truncate">Atestados Ativos</span>
            <FileWarning className="w-4 h-4 text-slate-400 shrink-0" />
          </div>
          <p className="font-display text-xl sm:text-2xl font-bold text-[#1C1917] tabular-nums mt-1">
            {kpiStats.activeCertificatesCount}
          </p>
          <p className="text-xs text-slate-500 font-medium mt-1 truncate">Ver afastados →</p>
        </button>
      </section>

      {/* Banner Discreto de Postos Descobertos (caso haja déficit no dia) */}
      {kpiStats.uncoveredUnitsCount > 0 && (
        <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-xs">
          <div className="flex items-center gap-3">
            <span className="rounded-md px-2 py-0.5 text-xs font-semibold bg-rose-50 text-rose-700 border border-rose-200 shrink-0 tabular-nums">
              Déficit ({kpiStats.uncoveredUnitsCount})
            </span>
            <div>
              <h2 className="text-sm font-semibold text-slate-800">
                {kpiStats.uncoveredUnitsCount}{' '}
                {kpiStats.uncoveredUnitsCount === 1
                  ? 'setor está com cobertura abaixo do mínimo'
                  : 'setores estão com cobertura abaixo do mínimo'}{' '}
                em <span className="tabular-nums">{shortSelectedDate}</span>
              </h2>
              <p className="text-xs text-slate-500">
                Abra a escala filtrada nos dias com déficit para alocar folguistas.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() =>
              onNavigate({
                activePage: 'escala',
                onlyUncoveredDaysInSchedule: true,
              })
            }
            className="px-3 py-1.5 rounded-lg bg-white border border-slate-300 text-slate-700 hover:bg-slate-50 text-xs font-medium whitespace-nowrap cursor-pointer shrink-0"
          >
            Resolver na Escala →
          </button>
        </div>
      )}

      {/* Setores em Lista Limpa (FIM DO CARD-CEPTION: Apenas 1 card externo por setor, linhas com divide-y) */}
      <section className="space-y-3.5">
        {redirectToast && (
          <div className="p-3 rounded-xl bg-white border border-slate-200 text-slate-800 text-xs font-medium flex items-center gap-2 shadow-xs">
            <CheckCircle2 className="w-4 h-4 text-teal-700 shrink-0" />
            <span>{redirectToast}</span>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-slate-800">
              Cobertura por Setor (<span className="tabular-nums">{shortSelectedDate}</span>)
            </h2>
            <p className="text-xs text-slate-500">
              Toque no colaborador para abrir o prontuário ou remaneje o setor para hoje
            </p>
          </div>
          {onUpdateScheduleCell &&
            state.units.length > 1 &&
            state.employees.some((e) => e.active) && (
              <button
                type="button"
                onClick={() => openRedirectModal()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white border border-slate-300 text-slate-700 hover:bg-slate-50 text-xs font-medium transition-colors cursor-pointer shrink-0 tabular-nums"
              >
                <ArrowLeftRight className="w-3.5 h-3.5 text-slate-500" />
                <span>Direcionar Setor ({shortSelectedDate})</span>
              </button>
            )}
        </div>

        <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
          {state.units.map((unit: HospitalUnit) => {
            const unitEmployees = state.employees.filter(
              (e) => e.active && getEmployeeUnitOnDate(e, year, monthIndex0, day) === unit.id
            );

            const dayShiftTeam = unitEmployees.filter((e) => {
              const st = getEmployeeStatusOnDate(e, year, monthIndex0, day);
              return st === 'D' || (st === 'TR' && e.defaultShift === 'Diurno');
            });

            const nightShiftTeam = unitEmployees.filter((e) => {
              const st = getEmployeeStatusOnDate(e, year, monthIndex0, day);
              return st === 'N' || (st === 'TR' && e.defaultShift === 'Noturno');
            });

            const offOrAwayTeam = unitEmployees
              .map((e) => ({
                employee: e,
                status: getEmployeeStatusOnDate(e, year, monthIndex0, day),
              }))
              .filter(
                (item) =>
                  item.status === 'F' ||
                  item.status === 'BH' ||
                  item.status === 'AT' ||
                  item.status === 'FA' ||
                  item.status === 'FE'
              );

            const selectedDow = new Date(year, monthIndex0, day).getDay();
            const isSelectedWeekend = selectedDow === 0 || selectedDow === 6;
            const baseUnitEmps = state.employees.filter(
              (e) => e.active && e.unitId === unit.id
            );
            const isEffectiveSegSex =
              unit.shiftMode === 'SEG_SEX' ||
              (baseUnitEmps.length > 0 && baseUnitEmps.every((e) => e.regime === '5x2'));
            const isWeekendClosed = isEffectiveSegSex && isSelectedWeekend;

            const nonWorking5x2InUnitCount = baseUnitEmps.filter((e) => {
              if (e.regime !== '5x2') return false;
              const effUnit = getEmployeeUnitOnDate(e, year, monthIndex0, day);
              if (effUnit !== unit.id) return true;
              const st = getEmployeeStatusOnDate(e, year, monthIndex0, day);
              return st === 'F' || st === 'BH' || st === 'FE';
            }).length;

            const operatesDay = unit.shiftMode !== 'NOTURNO';
            const operatesNight =
              unit.shiftMode !== 'DIURNO' && unit.shiftMode !== 'SEG_SEX' && !isEffectiveSegSex;

            const dayNeeded = isWeekendClosed
              ? 0
              : operatesDay
              ? Math.max(0, unit.minStaffDay - nonWorking5x2InUnitCount)
              : 0;
            const nightNeeded = isWeekendClosed ? 0 : operatesNight ? unit.minStaffNight : 0;
            const dayDeficit = Math.max(0, dayNeeded - dayShiftTeam.length);
            const nightDeficit = Math.max(0, nightNeeded - nightShiftTeam.length);
            const isUnitComplete = dayDeficit === 0 && nightDeficit === 0;
            const shiftModeDisplay = isEffectiveSegSex
              ? 'Seg a Sex (5x2)'
              : UNIT_SHIFT_MODE_LABELS[unit.shiftMode] || unit.shiftMode;
            const isOffExpanded =
              expandedOffUnits[unit.id] !== undefined
                ? expandedOffUnits[unit.id]
                : dayShiftTeam.length === 0 &&
                  nightShiftTeam.length === 0 &&
                  offOrAwayTeam.length > 0;

            return (
              <div
                key={unit.id}
                className="bg-white border border-slate-200 rounded-xl overflow-hidden flex flex-col justify-between"
              >
                <div>
                  {/* Cabeçalho do Card do Setor */}
                  <div className="px-4 py-3 border-b border-slate-100 flex flex-wrap items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        onNavigate({
                          activePage: 'escala',
                          selectedUnitFilter: unit.id,
                          onlyUncoveredDaysInSchedule: false,
                        })
                      }
                      className="flex items-center gap-2.5 text-left group cursor-pointer min-w-0"
                    >
                      <Building2 className="w-4 h-4 text-teal-700 shrink-0" />
                      <div className="min-w-0">
                        <h3 className="text-sm font-semibold text-slate-800 group-hover:text-teal-700 transition-colors truncate">
                          {unit.name}
                        </h3>
                        <p className="text-xs text-slate-500 tabular-nums">
                          {shiftModeDisplay} · {unitEmployees.length}{' '}
                          {unitEmployees.length === 1 ? 'colaborador' : 'colaboradores'} · Mín.{' '}
                          {dayNeeded}D{operatesNight ? ` / ${nightNeeded}N` : ''}
                        </p>
                      </div>
                    </button>

                    <div className="flex items-center gap-2 shrink-0">
                      {onOpenNewEmployeeForUnit && (
                        <button
                          type="button"
                          onClick={() => onOpenNewEmployeeForUnit(unit.id)}
                          title={`Cadastrar colaborador no setor ${unit.name}`}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white border border-slate-300 text-slate-700 hover:bg-slate-50 text-xs font-medium transition-colors cursor-pointer"
                        >
                          <UserPlus className="w-3.5 h-3.5 text-slate-500" />
                          <span>+ Colaborador</span>
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={() =>
                          onNavigate({
                            activePage: 'escala',
                            selectedUnitFilter: unit.id,
                            onlyUncoveredDaysInSchedule: !isUnitComplete,
                          })
                        }
                        className={`rounded-md px-2 py-0.5 text-xs font-semibold tabular-nums cursor-pointer ${
                          isUnitComplete
                            ? 'bg-slate-100 text-slate-700 border border-slate-200'
                            : 'bg-rose-50 text-rose-700 border border-rose-200'
                        }`}
                      >
                        {isWeekendClosed && dayShiftTeam.length + nightShiftTeam.length === 0 ? (
                          'Fim de Semana (5x2)'
                        ) : (
                          <>
                            {dayShiftTeam.length + nightShiftTeam.length}/{dayNeeded + nightNeeded}{' '}
                            {isUnitComplete ? 'Completo' : `Falta ${dayDeficit + nightDeficit}`}
                          </>
                        )}
                      </button>
                    </div>
                  </div>

                  {/* SEÇÃO TURNO DIURNO (Sem caixas aninhadas, apenas cabeçalho leve + linhas divide-y) */}
                  {operatesDay && (
                    <div>
                      <div className="bg-slate-50/80 px-4 py-2 border-y border-slate-100 text-xs font-semibold uppercase tracking-wider text-slate-500 flex items-center justify-between">
                        <span className="inline-flex items-center gap-1.5">
                          <Sun className="w-3.5 h-3.5 text-amber-600" />
                          <span>Turno Diurno</span>
                        </span>
                        <span
                          className={`tabular-nums ${
                            dayDeficit > 0 ? 'text-rose-700 font-semibold' : 'text-slate-500'
                          }`}
                        >
                          {dayShiftTeam.length}/{dayNeeded}
                        </span>
                      </div>

                      {dayShiftTeam.length === 0 ? (
                        isUnitComplete ? (
                          <div className="px-4 py-3 text-xs text-slate-500">
                            {isWeekendClosed
                              ? 'Setor funciona de Segunda a Sexta (5x2) — Sem expediente no fim de semana.'
                              : 'Equipe 5x2 em folga ou remanejada neste dia — Sem déficit no setor.'}
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() =>
                              onNavigate({
                                activePage: 'escala',
                                selectedUnitFilter: unit.id,
                                selectedShiftFilter: 'Diurno',
                              })
                            }
                            className="w-full px-4 py-3 text-xs text-rose-700 hover:bg-rose-50/40 text-left font-medium transition-colors cursor-pointer"
                          >
                            Nenhum profissional escalado no Diurno. Toque para escalar →
                          </button>
                        )
                      ) : (
                        <div className="divide-y divide-slate-100">
                          {dayShiftTeam.map((emp) => {
                            const cell = state.schedules[ymKey]?.[emp.id]?.[day];
                            const effectiveUnitId = getEmployeeUnitOnDate(emp, year, monthIndex0, day);
                            const isRedirectedToday = effectiveUnitId !== emp.unitId;
                            return (
                              <div
                                key={emp.id}
                                className="px-4 py-2.5 flex items-center justify-between gap-3 hover:bg-slate-50/70 transition-colors"
                              >
                                <button
                                  type="button"
                                  onClick={() => onOpenEmployeeModal(emp.id)}
                                  className="flex items-center gap-3 min-w-0 flex-1 text-left cursor-pointer"
                                >
                                  <div className="w-7 h-7 rounded-full bg-slate-100 border border-slate-200 text-slate-700 text-xs font-semibold flex items-center justify-center shrink-0">
                                    {getInitials(emp.name)}
                                  </div>
                                  <div className="min-w-0">
                                    <p className="text-xs font-semibold text-slate-900 truncate">
                                      {emp.name}
                                    </p>
                                    <p className="text-xs text-slate-500 truncate tabular-nums">
                                      {emp.role} · {emp.workHours} · BH {formatHourBankBalance(emp.hourBankBalance)}
                                    </p>
                                    {isRedirectedToday && (
                                      <p className="text-[11px] font-medium text-teal-700 truncate tabular-nums">
                                        Remanejado em {shortSelectedDate} (Origem: {getUnitName(emp.unitId)})
                                      </p>
                                    )}
                                  </div>
                                </button>

                                <div className="flex items-center gap-2 shrink-0">
                                  <span className="rounded-md px-2 py-0.5 text-xs font-semibold bg-amber-50 text-amber-700 border border-amber-200">
                                    {cell?.status === 'TR' ? 'TR' : 'D'}
                                  </span>
                                  {onUpdateScheduleCell && state.units.length > 1 && (
                                    <button
                                      type="button"
                                      onClick={() => openRedirectModal(emp)}
                                      title={`Direcionar ${emp.name} para outro setor apenas em ${shortSelectedDate}`}
                                      className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-white border border-slate-300 text-slate-700 hover:bg-slate-50 text-xs font-medium transition-colors cursor-pointer"
                                    >
                                      <ArrowLeftRight className="w-3 h-3 text-slate-400" />
                                      <span>Setor</span>
                                    </button>
                                  )}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  )}

                  {/* SEÇÃO TURNO NOTURNO (Sem caixas aninhadas, apenas cabeçalho leve + linhas divide-y) */}
                  {operatesNight && (
                    <div>
                      <div className="bg-slate-50/80 px-4 py-2 border-y border-slate-100 text-xs font-semibold uppercase tracking-wider text-slate-500 flex items-center justify-between">
                        <span className="inline-flex items-center gap-1.5">
                          <Moon className="w-3.5 h-3.5 text-indigo-600" />
                          <span>Turno Noturno</span>
                        </span>
                        <span
                          className={`tabular-nums ${
                            nightDeficit > 0 ? 'text-rose-700 font-semibold' : 'text-slate-500'
                          }`}
                        >
                          {nightShiftTeam.length}/{nightNeeded}
                        </span>
                      </div>

                      {nightShiftTeam.length === 0 ? (
                        <button
                          type="button"
                          onClick={() =>
                            onNavigate({
                              activePage: 'escala',
                              selectedUnitFilter: unit.id,
                              selectedShiftFilter: 'Noturno',
                            })
                          }
                          className="w-full px-4 py-3 text-xs text-rose-700 hover:bg-rose-50/40 text-left font-medium transition-colors cursor-pointer"
                        >
                          Nenhum profissional escalado no Noturno. Toque para escalar →
                        </button>
                      ) : (
                        <div className="divide-y divide-slate-100">
                          {nightShiftTeam.map((emp) => {
                            const cell = state.schedules[ymKey]?.[emp.id]?.[day];
                            const effectiveUnitId = getEmployeeUnitOnDate(emp, year, monthIndex0, day);
                            const isRedirectedToday = effectiveUnitId !== emp.unitId;
                            return (
                              <div
                                key={emp.id}
                                className="px-4 py-2.5 flex items-center justify-between gap-3 hover:bg-slate-50/70 transition-colors"
                              >
                                <button
                                  type="button"
                                  onClick={() => onOpenEmployeeModal(emp.id)}
                                  className="flex items-center gap-3 min-w-0 flex-1 text-left cursor-pointer"
                                >
                                  <div className="w-7 h-7 rounded-full bg-slate-100 border border-slate-200 text-slate-700 text-xs font-semibold flex items-center justify-center shrink-0">
                                    {getInitials(emp.name)}
                                  </div>
                                  <div className="min-w-0">
                                    <p className="text-xs font-semibold text-slate-900 truncate">
                                      {emp.name}
                                    </p>
                                    <p className="text-xs text-slate-500 truncate tabular-nums">
                                      {emp.role} · {emp.workHours} · BH {formatHourBankBalance(emp.hourBankBalance)}
                                    </p>
                                    {isRedirectedToday && (
                                      <p className="text-[11px] font-medium text-teal-700 truncate tabular-nums">
                                        Remanejado em {shortSelectedDate} (Origem: {getUnitName(emp.unitId)})
                                      </p>
                                    )}
                                  </div>
                                </button>

                                <div className="flex items-center gap-2 shrink-0">
                                  <span className="rounded-md px-2 py-0.5 text-xs font-semibold bg-indigo-50 text-indigo-700 border border-indigo-200">
                                    {cell?.status === 'TR' ? 'TR' : 'N'}
                                  </span>
                                  {onUpdateScheduleCell && state.units.length > 1 && (
                                    <button
                                      type="button"
                                      onClick={() => openRedirectModal(emp)}
                                      title={`Direcionar ${emp.name} para outro setor apenas em ${shortSelectedDate}`}
                                      className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-white border border-slate-300 text-slate-700 hover:bg-slate-50 text-xs font-medium transition-colors cursor-pointer"
                                    >
                                      <ArrowLeftRight className="w-3 h-3 text-slate-400" />
                                      <span>Setor</span>
                                    </button>
                                  )}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  )}
                </div>

                {/* Rodapé Recolhível: Quem está de Folga, Férias, Atestado ou Falta no dia */}
                <div className="border-t border-slate-100 bg-slate-50/40">
                  <button
                    type="button"
                    onClick={() => toggleOffList(unit.id)}
                    className="w-full px-4 py-2 flex items-center justify-between text-xs font-medium text-slate-500 hover:text-slate-800 cursor-pointer"
                  >
                    <span className="inline-flex items-center gap-1.5 tabular-nums">
                      <Clock className="w-3.5 h-3.5 text-slate-400" />
                      <span>Folgas, Férias e Afastamentos ({offOrAwayTeam.length})</span>
                    </span>
                    {isOffExpanded ? (
                      <ChevronUp className="w-4 h-4" />
                    ) : (
                      <ChevronDown className="w-4 h-4" />
                    )}
                  </button>

                  {isOffExpanded && (
                    <div className="divide-y divide-slate-100 border-t border-slate-100 bg-white">
                      {offOrAwayTeam.length === 0 ? (
                        <p className="text-xs text-slate-500 px-4 py-2.5">
                          Todos os colaboradores desta unidade estão escalados hoje.
                        </p>
                      ) : (
                        offOrAwayTeam.map(({ employee, status }) => {
                          const meta = SHIFT_STATUS_META[status];
                          return (
                            <button
                              key={employee.id}
                              type="button"
                              onClick={() => onOpenEmployeeModal(employee.id)}
                              className="w-full px-4 py-2 flex items-center justify-between hover:bg-slate-50 text-left cursor-pointer"
                            >
                              <div className="min-w-0">
                                <span className="text-xs font-medium text-slate-800">
                                  {employee.name}
                                </span>
                                <span className="text-xs text-slate-500 ml-2">
                                  {employee.role}
                                </span>
                              </div>
                              <span
                                className={`rounded-md px-2 py-0.5 text-xs font-semibold ${meta.bgClass} ${meta.textClass}`}
                              >
                                {meta.shortLabel} ({meta.code})
                              </span>
                            </button>
                          );
                        })
                      )}
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* MODAL DE DIRECIONAMENTO PONTUAL DE SETOR (SOMENTE NA DATA SELECIONADA) */}
      {redirectModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4 no-print">
          <div className="bg-white rounded-2xl max-w-lg w-full border border-slate-200 shadow-lg overflow-hidden max-h-[90vh] flex flex-col">
            <div className="bg-white border-b border-slate-200 px-5 py-4 flex items-center justify-between shrink-0">
              <div>
                <p className="text-xs text-teal-700 font-semibold tabular-nums">
                  Direcionamento Pontual · Dia {shortSelectedDate}
                </p>
                <h3 className="text-base font-semibold text-slate-900 mt-0.5">
                  Direcionar Colaborador para Outro Setor
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setRedirectModal(null)}
                className="p-2 rounded-lg bg-white border border-slate-200 text-slate-500 hover:text-slate-900 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSaveRedirectForDay} className="p-5 space-y-4 overflow-y-auto">
              {(() => {
                const selectedEmp = state.employees.find(
                  (e) => e.id === redirectModal.employeeId
                );
                if (!selectedEmp) return null;
                const currentEffectiveUnitId = getEmployeeUnitOnDate(
                  selectedEmp,
                  year,
                  monthIndex0,
                  day
                );
                const isAlreadyOverridden = currentEffectiveUnitId !== selectedEmp.unitId;

                return (
                  <>
                    <div className="p-3 rounded-lg bg-slate-50 border border-slate-200 text-xs text-slate-700 leading-relaxed tabular-nums">
                      Esta mudança vale <strong>somente para {shortSelectedDate}</strong>. Todos os outros dias da escala de{' '}
                      <strong>{selectedEmp.name}</strong> permanecem normalmente em{' '}
                      <strong>{getUnitName(selectedEmp.unitId)}</strong>.
                    </div>

                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Colaborador
                      </label>
                      <select
                        value={redirectModal.employeeId}
                        onChange={(e) => handleSelectRedirectEmployee(e.target.value)}
                        className="appearance-none w-full min-w-0 max-w-full box-border bg-white border border-slate-300 rounded-lg px-3 py-2 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-700"
                      >
                        {state.employees
                          .filter((e) => e.active)
                          .map((emp) => {
                            const effUnit = getEmployeeUnitOnDate(emp, year, monthIndex0, day);
                            const st = getEmployeeStatusOnDate(emp, year, monthIndex0, day);
                            return (
                              <option key={emp.id} value={emp.id}>
                                {emp.name} · {getUnitName(effUnit)} ({SHIFT_STATUS_META[st].shortLabel})
                              </option>
                            );
                          })}
                      </select>
                    </div>

                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-2 tabular-nums">
                        Setor de Destino em {shortSelectedDate}
                      </label>
                      <div className="space-y-1.5 max-h-52 overflow-y-auto pr-1">
                        {state.units.map((u) => {
                          const isSelected = redirectModal.targetUnitId === u.id;
                          const isOriginal = selectedEmp.unitId === u.id;
                          const unitEmps = state.employees.filter(
                            (e) => e.active && getEmployeeUnitOnDate(e, year, monthIndex0, day) === u.id
                          );
                          const scheduledInUnit = unitEmps.filter((e) => {
                            const s = getEmployeeStatusOnDate(e, year, monthIndex0, day);
                            return s === 'D' || s === 'N' || s === 'TR';
                          }).length;
                          const uDow = new Date(year, monthIndex0, day).getDay();
                          const uIsWeekend = uDow === 0 || uDow === 6;
                          const uBaseEmps = state.employees.filter(
                            (e) => e.active && e.unitId === u.id
                          );
                          const uIsSegSex =
                            u.shiftMode === 'SEG_SEX' ||
                            (uBaseEmps.length > 0 && uBaseEmps.every((e) => e.regime === '5x2'));
                          const uNonWorking5x2 = uBaseEmps.filter((e) => {
                            if (e.regime !== '5x2') return false;
                            const effU = getEmployeeUnitOnDate(e, year, monthIndex0, day);
                            if (effU !== u.id) return true;
                            const st = getEmployeeStatusOnDate(e, year, monthIndex0, day);
                            return st === 'F' || st === 'BH' || st === 'FE';
                          }).length;
                          const minTotal =
                            uIsSegSex && uIsWeekend
                              ? 0
                              : (u.shiftMode !== 'NOTURNO'
                                  ? Math.max(0, u.minStaffDay - uNonWorking5x2)
                                  : 0) +
                                (u.shiftMode !== 'DIURNO' &&
                                u.shiftMode !== 'SEG_SEX' &&
                                !uIsSegSex
                                  ? u.minStaffNight
                                  : 0);
                          const hasDeficit = scheduledInUnit < minTotal;

                          return (
                            <button
                              key={u.id}
                              type="button"
                              onClick={() =>
                                setRedirectModal((prev) =>
                                  prev ? { ...prev, targetUnitId: u.id } : null
                                )
                              }
                              className={`w-full p-2.5 rounded-lg border text-left flex items-center justify-between gap-2 transition-all cursor-pointer ${
                                isSelected
                                  ? 'border-teal-700 bg-teal-50/40 ring-2 ring-teal-600/20'
                                  : 'border-slate-200 hover:bg-slate-50'
                              }`}
                            >
                              <div className="min-w-0">
                                <p className="text-xs font-semibold text-slate-900 truncate">
                                  {u.name}{' '}
                                  {isOriginal && (
                                    <span className="text-[11px] font-normal text-slate-500">
                                      (Setor original)
                                    </span>
                                  )}
                                </p>
                                <p className="text-[11px] text-slate-500 mt-0.5 tabular-nums">
                                  {scheduledInUnit}/{minTotal} escalados hoje
                                </p>
                              </div>
                              <span
                                className={`rounded-md px-2 py-0.5 text-xs font-semibold shrink-0 ${
                                  hasDeficit
                                    ? 'bg-rose-50 text-rose-700 border border-rose-200'
                                    : 'bg-slate-100 text-slate-600 border border-slate-200'
                                }`}
                              >
                                {hasDeficit ? 'Déficit' : 'Completo'}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-3 [&>*]:min-w-0">
                      <div>
                        <label className="block text-xs font-medium text-slate-700 mb-1">
                          Turno neste dia
                        </label>
                        <select
                          value={redirectModal.shiftStatus}
                          onChange={(e) =>
                            setRedirectModal((prev) =>
                              prev
                                ? { ...prev, shiftStatus: e.target.value as ShiftStatus }
                                : null
                            )
                          }
                          className="appearance-none w-full min-w-0 max-w-full box-border bg-white border border-slate-300 rounded-lg px-3 py-2 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-700"
                        >
                          <option value="D">Plantão Diurno (D)</option>
                          <option value="N">Plantão Noturno (N)</option>
                          <option value="TR">Permuta (TR)</option>
                          {redirectModal.shiftStatus === 'F' && (
                            <option value="F">Folga (F)</option>
                          )}
                          {redirectModal.shiftStatus === 'BH' && (
                            <option value="BH">Banco de Horas (BH)</option>
                          )}
                        </select>
                      </div>

                      <div>
                        <label className="block text-xs font-medium text-slate-700 mb-1">
                          Observação (opcional)
                        </label>
                        <input
                          type="text"
                          value={redirectModal.note}
                          onChange={(e) =>
                            setRedirectModal((prev) =>
                              prev ? { ...prev, note: e.target.value } : null
                            )
                          }
                          placeholder="Ex: Cobertura de déficit"
                          className="appearance-none w-full min-w-0 max-w-full box-border bg-white border border-slate-300 rounded-lg px-3 py-2 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-700"
                        />
                      </div>
                    </div>

                    <div className="pt-3 border-t border-slate-200 flex flex-wrap items-center justify-between gap-2">
                      {isAlreadyOverridden ? (
                        <button
                          type="button"
                          onClick={handleRestoreOriginalUnitForDay}
                          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-white border border-slate-300 text-slate-700 hover:bg-slate-50 text-xs font-medium cursor-pointer"
                        >
                          <RotateCcw className="w-3.5 h-3.5" />
                          <span>Restaurar setor original</span>
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setRedirectModal(null)}
                          className="px-4 py-2 rounded-lg bg-white border border-slate-300 text-slate-700 hover:bg-slate-50 text-xs font-medium cursor-pointer"
                        >
                          Cancelar
                        </button>
                      )}

                      <button
                        type="submit"
                        className="px-4 py-2 rounded-lg bg-[#0C3A3E] hover:bg-[#147A7C] text-white text-xs font-medium cursor-pointer tabular-nums"
                      >
                        Salvar para {shortSelectedDate}
                      </button>
                    </div>
                  </>
                );
              })()}
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
