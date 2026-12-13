import React, { useMemo, useState } from 'react';
import {
  AbsenceRecord,
  Employee,
  EscalaProState,
  NATIVE_HOSPITAL_ROLES,
  NavigationContext,
  REGIME_LABELS,
  SHIFT_STATUS_META,
  ShiftStatus,
} from '../types';
import {
  buildFortnightCycleSlots,
  calculateLeaveAndNextShift,
  computeRegimeShiftForDay,
  expandIsoDateRange,
  formatDateWithWeekdayPtBr,
  formatHourBankBalance,
  getPrevYearMonth,
  getYearMonthKey,
  parseIsoDateParts,
} from '../services/storageService';
import {
  Building2,
  Calendar,
  CalendarCheck,
  Clock,
  FileUp,
  FileWarning,
  Plane,
  Search,
  Sparkles,
  UserPlus,
  Users,
  UserX,
  X,
} from 'lucide-react';

interface CollaboratorsPageProps {
  state: EscalaProState;
  navContext: NavigationContext;
  onUpdateNav: (updates: Partial<NavigationContext>) => void;
  onOpenEmployeeModal: (employeeId: string | null) => void;
  onOpenQuickLeaveWizard: (
    employeeId?: string | null,
    initialType?: 'FOLGA' | 'ATESTADO' | 'DECLARACAO_HORAS' | 'FALTA' | 'FERIAS',
    initialStartDateIso?: string
  ) => void;
}

export const CollaboratorsPage: React.FC<CollaboratorsPageProps> = ({
  state,
  navContext,
  onUpdateNav,
  onOpenEmployeeModal,
  onOpenQuickLeaveWizard,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedDateFilter, setSelectedDateFilter] = useState<string>('');
  const [onlyOccurrencesOnDate, setOnlyOccurrencesOnDate] = useState<boolean>(true);

  const now = new Date();
  const todayIso = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(
    now.getDate()
  ).padStart(2, '0')}`;

  // Ciclo quinzenal ativo (ex: 16/11 a 15/12) para que atestados e faltas do mês anterior dentro da quinzena nunca sumam na virada do mês
  const activeCycleSlots = useMemo(() => {
    const startRef =
      now.getDate() <= 15
        ? getPrevYearMonth(now.getFullYear(), now.getMonth())
        : { year: now.getFullYear(), monthIndex0: now.getMonth() };
    return buildFortnightCycleSlots(startRef.year, startRef.monthIndex0);
  }, [now.getFullYear(), now.getMonth(), now.getDate()]);

  const allRoles = useMemo(() => {
    return Array.from(new Set([...NATIVE_HOSPITAL_ROLES, ...state.customRoles]));
  }, [state.customRoles]);

  // Analisa status de ausências, atestados (inclusive de dias anteriores do ciclo/histórico), faltas e data filtrada
  const employeeStatusSummary = useMemo(() => {
    const map: Record<
      string,
      {
        hasActiveOrCycleCertificate: boolean;
        certificateDatesInCycle: string[];
        latestCertificateRecord: AbsenceRecord | null;
        absencesCountInCycle: number;
        faltaDatesInCycle: string[];
        bhDatesInCycle: string[];
        isOnVacation: boolean;
        todayStatus: ShiftStatus;
        statusOnSelectedDate: ShiftStatus | null;
        noteOnSelectedDate?: string;
        recordsOnSelectedDate: AbsenceRecord[];
        hasOccurrenceOnSelectedDate: boolean;
      }
    > = {};

    for (const emp of state.employees) {
      const certificateDatesSet = new Set<string>();
      const faltaDatesSet = new Set<string>();
      const bhDatesSet = new Set<string>();
      let isOnVacation = false;

      const getStatusForIso = (isoDate: string): ShiftStatus => {
        const { year, monthIndex0, day } = parseIsoDateParts(isoDate);
        const ymKey = getYearMonthKey(year, monthIndex0);
        return (
          state.schedules[ymKey]?.[emp.id]?.[day]?.status ||
          computeRegimeShiftForDay(emp, year, monthIndex0, day)
        );
      };

      const todaySt = getStatusForIso(todayIso);
      if (todaySt === 'AT') certificateDatesSet.add(todayIso);
      if (todaySt === 'FE') isOnVacation = true;

      // 1. Verifica todos os 30 dias do ciclo quinzenal ativo (ex: 16/11 a 15/12)
      for (const slot of activeCycleSlots) {
        const st =
          state.schedules[slot.ymKey]?.[emp.id]?.[slot.day]?.status ||
          computeRegimeShiftForDay(emp, slot.year, slot.monthIndex0, slot.day);
        if (st === 'AT') {
          certificateDatesSet.add(slot.isoDate);
        } else if (st === 'FA') {
          faltaDatesSet.add(slot.isoDate);
        } else if (st === 'BH') {
          bhDatesSet.add(slot.isoDate);
        } else if (st === 'FE') {
          isOnVacation = true;
        }
      }

      // 2. Verifica também o histórico completo do colaborador (atestados, faltas, férias e BH)
      const empHistory = emp.history || [];
      let latestCertificateRecord: AbsenceRecord | null = null;

      for (const rec of empHistory) {
        const covered = expandIsoDateRange(rec.startDate, rec.daysCount || 1);
        if (rec.type === 'ATESTADO') {
          if (!latestCertificateRecord) {
            latestCertificateRecord = rec;
          }
          covered.forEach((d) => {
            certificateDatesSet.add(d);
            // Se havia falta no mesmo dia, o atestado prevalece
            faltaDatesSet.delete(d);
          });
        } else if (rec.type === 'FERIAS') {
          isOnVacation = true;
          covered.forEach((d) => faltaDatesSet.delete(d));
        } else if (rec.type === 'BANCO_HORAS') {
          covered.forEach((d) => {
            bhDatesSet.add(d);
            faltaDatesSet.delete(d);
          });
        } else if (rec.type === 'FALTA') {
          covered.forEach((d) => {
            const currentCellSt = getStatusForIso(d);
            if (
              !certificateDatesSet.has(d) &&
              !bhDatesSet.has(d) &&
              currentCellSt !== 'AT' &&
              currentCellSt !== 'BH' &&
              currentCellSt !== 'F' &&
              currentCellSt !== 'FE'
            ) {
              faltaDatesSet.add(d);
            }
          });
        }
      }

      const certificateDatesInCycle = Array.from(certificateDatesSet).sort((a, b) =>
        b.localeCompare(a)
      );
      const faltaDatesInCycle = Array.from(faltaDatesSet).sort((a, b) =>
        b.localeCompare(a)
      );
      const bhDatesInCycle = Array.from(bhDatesSet).sort((a, b) => b.localeCompare(a));

      // Se tem célula AT na escala mas não tinha objeto no history, sintetiza para exibição do card
      if (!latestCertificateRecord && certificateDatesInCycle.length > 0) {
        const mostRecentAtIso = certificateDatesInCycle[0];
        latestCertificateRecord = {
          id: `synth-at-${emp.id}-${mostRecentAtIso}`,
          employeeId: emp.id,
          type: 'ATESTADO',
          startDate: mostRecentAtIso,
          daysCount: 1,
          reason: 'Atestado médico marcado na escala.',
          createdAt: mostRecentAtIso,
        };
      }

      // 3. Se o usuário selecionou uma data específica no filtro "Procurar por Data"
      let statusOnSelectedDate: ShiftStatus | null = null;
      let noteOnSelectedDate: string | undefined = undefined;
      let recordsOnSelectedDate: AbsenceRecord[] = [];
      let hasOccurrenceOnSelectedDate = false;

      if (selectedDateFilter) {
        const { year, monthIndex0, day } = parseIsoDateParts(selectedDateFilter);
        const ymKey = getYearMonthKey(year, monthIndex0);
        const cell = state.schedules[ymKey]?.[emp.id]?.[day];
        statusOnSelectedDate =
          cell?.status || computeRegimeShiftForDay(emp, year, monthIndex0, day);
        noteOnSelectedDate = cell?.note;

        recordsOnSelectedDate = empHistory.filter((rec) => {
          const covered = expandIsoDateRange(rec.startDate, rec.daysCount || 1);
          return covered.includes(selectedDateFilter);
        });

        hasOccurrenceOnSelectedDate =
          statusOnSelectedDate === 'AT' ||
          statusOnSelectedDate === 'FA' ||
          statusOnSelectedDate === 'BH' ||
          statusOnSelectedDate === 'FE' ||
          statusOnSelectedDate === 'TR' ||
          Boolean(cell?.extraHours) ||
          Boolean(cell?.timeTrackingSubType) ||
          recordsOnSelectedDate.length > 0;
      }

      const hasActiveOrCycleCertificate =
        certificateDatesInCycle.length > 0 || Boolean(latestCertificateRecord);

      map[emp.id] = {
        hasActiveOrCycleCertificate,
        certificateDatesInCycle,
        latestCertificateRecord,
        absencesCountInCycle: faltaDatesInCycle.length,
        faltaDatesInCycle,
        bhDatesInCycle,
        isOnVacation,
        todayStatus: todaySt,
        statusOnSelectedDate,
        noteOnSelectedDate,
        recordsOnSelectedDate,
        hasOccurrenceOnSelectedDate,
      };
    }

    return map;
  }, [state.employees, state.schedules, activeCycleSlots, todayIso, selectedDateFilter]);

  // Quantos colaboradores possuem ocorrência na data filtrada
  const occurrencesOnSelectedDateCount = useMemo(() => {
    if (!selectedDateFilter) return 0;
    return state.employees.filter(
      (e) => e.active && employeeStatusSummary[e.id]?.hasOccurrenceOnSelectedDate
    ).length;
  }, [state.employees, employeeStatusSummary, selectedDateFilter]);

  // Contadores das abas para feedback imediato
  const tabCounts = useMemo(() => {
    let atestados = 0;
    let faltas = 0;
    let ferias = 0;
    for (const emp of state.employees) {
      if (!emp.active) continue;
      const s = employeeStatusSummary[emp.id];
      if (!s) continue;
      if (selectedDateFilter) {
        if (
          s.statusOnSelectedDate === 'AT' ||
          s.recordsOnSelectedDate.some((r) => r.type === 'ATESTADO')
        ) {
          atestados++;
        }
        if (
          s.statusOnSelectedDate === 'FA' ||
          s.recordsOnSelectedDate.some((r) => r.type === 'FALTA')
        ) {
          faltas++;
        }
        if (
          s.statusOnSelectedDate === 'FE' ||
          s.recordsOnSelectedDate.some((r) => r.type === 'FERIAS')
        ) {
          ferias++;
        }
      } else {
        if (s.hasActiveOrCycleCertificate) atestados++;
        if (s.absencesCountInCycle > 0) faltas++;
        if (s.isOnVacation) ferias++;
      }
    }
    return { atestados, faltas, ferias };
  }, [state.employees, employeeStatusSummary, selectedDateFilter]);

  const filteredEmployees = useMemo(() => {
    return state.employees.filter((emp) => {
      if (!emp.active) return false;

      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        const unitName =
          state.units.find((u) => u.id === emp.unitId)?.name.toLowerCase() || '';
        const matches =
          emp.name.toLowerCase().includes(q) ||
          emp.role.toLowerCase().includes(q) ||
          emp.registrationNumber.toLowerCase().includes(q) ||
          unitName.includes(q);
        if (!matches) return false;
      }

      if (
        navContext.selectedUnitFilter !== 'TODAS' &&
        emp.unitId !== navContext.selectedUnitFilter
      ) {
        return false;
      }

      if (
        navContext.selectedRoleFilter !== 'TODAS' &&
        emp.role !== navContext.selectedRoleFilter
      ) {
        return false;
      }

      const summary = employeeStatusSummary[emp.id];
      if (!summary) return false;

      if (selectedDateFilter) {
        if (navContext.collaboratorStatusFilter === 'EM_ATESTADO') {
          return (
            summary.statusOnSelectedDate === 'AT' ||
            summary.recordsOnSelectedDate.some((r) => r.type === 'ATESTADO')
          );
        }
        if (navContext.collaboratorStatusFilter === 'COM_FALTAS') {
          return (
            summary.statusOnSelectedDate === 'FA' ||
            summary.recordsOnSelectedDate.some((r) => r.type === 'FALTA')
          );
        }
        if (navContext.collaboratorStatusFilter === 'FERIAS') {
          return (
            summary.statusOnSelectedDate === 'FE' ||
            summary.recordsOnSelectedDate.some((r) => r.type === 'FERIAS')
          );
        }
        if (onlyOccurrencesOnDate && occurrencesOnSelectedDateCount > 0) {
          return summary.hasOccurrenceOnSelectedDate;
        }
        return true;
      }

      if (navContext.collaboratorStatusFilter === 'EM_ATESTADO') {
        return summary.hasActiveOrCycleCertificate;
      }
      if (navContext.collaboratorStatusFilter === 'COM_FALTAS') {
        return summary.absencesCountInCycle > 0;
      }
      if (navContext.collaboratorStatusFilter === 'FERIAS') {
        return summary.isOnVacation;
      }

      return true;
    });
  }, [
    state.employees,
    state.units,
    searchQuery,
    navContext.selectedUnitFilter,
    navContext.selectedRoleFilter,
    navContext.collaboratorStatusFilter,
    employeeStatusSummary,
    selectedDateFilter,
    onlyOccurrencesOnDate,
    occurrencesOnSelectedDateCount,
  ]);

  const getInitials = (fullName: string) =>
    fullName
      .split(' ')
      .filter(Boolean)
      .slice(0, 2)
      .map((n) => n[0]?.toUpperCase())
      .join('');

  const formatShortDayMonth = (isoDate: string) => {
    const parts = isoDate.split('-');
    if (parts.length !== 3) return isoDate;
    return `${parts[2]}/${parts[1]}`;
  };

  return (
    <div className="space-y-4">
      {/* Cabeçalho Contextual da Aba Equipe (Máximo 1 Botão Primário Sólido) */}
      <section className="bg-white rounded-xl border border-slate-200 p-4 sm:p-5 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3.5 shadow-xs">
        <div>
          <h1 className="text-lg font-semibold tracking-tight text-slate-900">
            Quadro de Colaboradores, Atestados e Cálculo de Retorno
          </h1>
          <p className="text-xs text-slate-500 mt-0.5">
            Lance atestados manualmente, converta faltas em atestado ou BH e consulte qualquer data do ciclo
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
          <button
            type="button"
            onClick={() =>
              onOpenQuickLeaveWizard(
                null,
                'ATESTADO',
                selectedDateFilter || undefined
              )
            }
            className="flex-1 sm:flex-initial inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-white border border-slate-300 text-slate-700 hover:bg-slate-50 text-xs font-medium transition-colors cursor-pointer whitespace-nowrap"
          >
            <Sparkles className="w-3.5 h-3.5 text-teal-700 shrink-0" />
            <span>Lançar Atestado / Horas</span>
          </button>

          <button
            type="button"
            onClick={() => onUpdateNav({ activePage: 'importar' })}
            className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-white border border-slate-300 text-slate-700 hover:bg-slate-50 text-xs font-medium transition-colors cursor-pointer whitespace-nowrap"
          >
            <FileUp className="w-3.5 h-3.5 text-slate-500 shrink-0" />
            <span>Importar</span>
          </button>

          <button
            type="button"
            onClick={() => onOpenEmployeeModal(null)}
            className="w-full sm:w-auto inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#0C3A3E] hover:bg-[#147A7C] text-white text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap"
          >
            <UserPlus className="w-3.5 h-3.5 shrink-0" />
            <span>+ Colaborador</span>
          </button>
        </div>
      </section>

      {/* Barra de Busca e Filtros de Status / Unidade / Função / Data */}
      <section className="bg-white rounded-xl border border-slate-200 p-3 sm:p-4 space-y-3 shadow-xs">
        {/* Abas de Status Rápidas com Contadores */}
        <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg border border-slate-200 overflow-x-auto">
          {(
            [
              { id: 'TODOS', label: 'Todos' },
              { id: 'ATIVOS', label: 'Ativos' },
              {
                id: 'EM_ATESTADO',
                label: `Em Atestado (${tabCounts.atestados})`,
              },
              {
                id: 'COM_FALTAS',
                label: `Com Faltas (${tabCounts.faltas})`,
              },
              {
                id: 'FERIAS',
                label: `Em Férias (${tabCounts.ferias})`,
              },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() =>
                onUpdateNav({
                  collaboratorStatusFilter: tab.id,
                  highlightAbsencesReport: tab.id === 'COM_FALTAS',
                })
              }
              className={`shrink-0 px-2.5 sm:px-3 py-1.5 rounded-md text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap tabular-nums ${
                navContext.collaboratorStatusFilter === tab.id
                  ? 'bg-white text-teal-700 shadow-2xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {/* 4 Filtros: Nome, Unidade, Função e Procurar por Data */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 [&>*]:min-w-0">
          <div className="relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Buscar por nome, cargo, CRF/COREN..."
              className="w-full pl-9 pr-3 py-2 rounded-lg border border-slate-300 bg-white text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-700"
            />
          </div>

          <select
            value={navContext.selectedUnitFilter}
            onChange={(e) => onUpdateNav({ selectedUnitFilter: e.target.value })}
            className="appearance-none w-full min-w-0 max-w-full box-border bg-white border border-slate-300 rounded-lg px-3 py-2 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-700"
          >
            <option value="TODAS">Todas as Unidades</option>
            {state.units.map((u) => (
              <option key={u.id} value={u.id}>
                {u.name}
              </option>
            ))}
          </select>

          <select
            value={navContext.selectedRoleFilter}
            onChange={(e) => onUpdateNav({ selectedRoleFilter: e.target.value })}
            className="appearance-none w-full min-w-0 max-w-full box-border bg-white border border-slate-300 rounded-lg px-3 py-2 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-700"
          >
            <option value="TODAS">Todas as Funções</option>
            {allRoles.map((r) => (
              <option key={r} value={r}>
                {r}
              </option>
            ))}
          </select>

          {/* Filtro: Procurar por Data */}
          <div className="relative flex items-center gap-1.5 min-w-0">
            <div className="relative flex-1 min-w-0">
              <input
                type="date"
                value={selectedDateFilter}
                onChange={(e) => setSelectedDateFilter(e.target.value)}
                aria-label="Procurar por data"
                title="Procurar ocorrências, atestados ou faltas por data"
                className={`appearance-none w-full min-w-0 max-w-full box-border rounded-lg px-3 py-2 text-sm tabular-nums focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-700 ${
                  selectedDateFilter
                    ? 'border border-teal-700 bg-teal-50/40 text-teal-900 font-semibold'
                    : 'border border-slate-300 bg-white text-slate-900'
                }`}
              />
            </div>
            {selectedDateFilter && (
              <button
                type="button"
                onClick={() => setSelectedDateFilter('')}
                title="Limpar filtro de data"
                className="p-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 cursor-pointer shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>
        </div>

        {/* Barra contextual quando uma data é selecionada */}
        {selectedDateFilter && (
          <div className="p-3 rounded-lg bg-teal-50/80 border border-teal-200 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 text-xs">
            <div className="flex items-center gap-2 text-teal-950">
              <Calendar className="w-4 h-4 text-teal-700 shrink-0" />
              <span>
                Consultando o dia <strong className="tabular-nums">{formatDateWithWeekdayPtBr(selectedDateFilter)}</strong>:
                {occurrencesOnSelectedDateCount > 0 ? (
                  <>
                    {' '}
                    <strong className="tabular-nums">{occurrencesOnSelectedDateCount}</strong> colaborador(es) com atestado,
                    falta, BH ou ocorrência nesta data.
                  </>
                ) : (
                  ' Nenhuma falta ou atestado registrado especificamente nesta data.'
                )}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {occurrencesOnSelectedDateCount > 0 && (
                <button
                  type="button"
                  onClick={() => setOnlyOccurrencesOnDate((prev) => !prev)}
                  className="px-3 py-1.5 rounded-lg bg-white border border-slate-300 hover:bg-slate-50 text-slate-700 font-medium cursor-pointer tabular-nums"
                >
                  {onlyOccurrencesOnDate
                    ? 'Ver Todos os Colaboradores no Dia'
                    : `Ver Apenas Ocorrências do Dia (${occurrencesOnSelectedDateCount})`}
                </button>
              )}
              <button
                type="button"
                onClick={() => setSelectedDateFilter('')}
                className="px-3 py-1.5 rounded-lg bg-white border border-slate-300 hover:bg-slate-50 text-slate-700 font-medium cursor-pointer"
              >
                Ver Ciclo Completo
              </button>
            </div>
          </div>
        )}
      </section>

      {/* Grid de Colaboradores */}
      {filteredEmployees.length === 0 ? (
        <div className="bg-white rounded-xl border border-slate-200 p-10 text-center space-y-3">
          <Users className="w-10 h-10 text-slate-400 mx-auto" />
          <p className="text-sm font-semibold text-slate-800">
            Nenhum colaborador encontrado com os filtros atuais.
          </p>
          <p className="text-xs text-slate-500 max-w-md mx-auto">
            {selectedDateFilter
              ? `Nenhum colaborador encontrado com o filtro selecionado na data ${formatDateWithWeekdayPtBr(
                  selectedDateFilter
                )}.`
              : 'Você pode limpar os filtros ou lançar um novo atestado, falta ou banco de horas manualmente.'}
          </p>
          <div className="flex flex-wrap justify-center gap-2.5">
            <button
              type="button"
              onClick={() => {
                setSearchQuery('');
                setSelectedDateFilter('');
                onUpdateNav({
                  collaboratorStatusFilter: 'TODOS',
                  selectedUnitFilter: 'TODAS',
                  selectedRoleFilter: 'TODAS',
                });
              }}
              className="px-3.5 py-2 rounded-lg bg-white border border-slate-300 text-slate-700 hover:bg-slate-50 text-xs font-medium cursor-pointer"
            >
              Mostrar Todos os Colaboradores
            </button>

            <button
              type="button"
              onClick={() =>
                onOpenQuickLeaveWizard(
                  null,
                  'ATESTADO',
                  selectedDateFilter || undefined
                )
              }
              className="px-3.5 py-2 rounded-lg bg-white border border-slate-300 text-slate-700 hover:bg-slate-50 text-xs font-medium cursor-pointer"
            >
              + Lançar Atestado Manualmente
            </button>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {filteredEmployees.map((emp: Employee) => {
            const unitName =
              state.units.find((u) => u.id === emp.unitId)?.name || 'Unidade';
            const summary = employeeStatusSummary[emp.id];

            // Verifica o último atestado ou férias para exibir o cálculo automático de fim e próximo plantão
            const latestLeaveRecord =
              summary?.latestCertificateRecord ||
              emp.history.find((h) => h.type === 'ATESTADO' || h.type === 'FERIAS') ||
              null;

            const leaveCalc = latestLeaveRecord
              ? calculateLeaveAndNextShift(
                  emp,
                  state.schedules,
                  latestLeaveRecord.startDate,
                  latestLeaveRecord.daysCount
                )
              : null;

            return (
              <div
                key={emp.id}
                className="bg-white hover:bg-slate-50/50 rounded-xl border border-slate-200 hover:border-slate-300 p-4 transition-colors flex flex-col justify-between gap-3.5 shadow-2xs"
              >
                <div className="space-y-3">
                  <div
                    onClick={() => onOpenEmployeeModal(emp.id)}
                    role="button"
                    tabIndex={0}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') onOpenEmployeeModal(emp.id);
                    }}
                    className="space-y-3 cursor-pointer"
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex items-center gap-3 min-w-0">
                        <div className="w-10 h-10 rounded-full bg-[#0C3A3E] font-display font-semibold text-white text-xs flex items-center justify-center overflow-hidden shrink-0">
                          {emp.avatarBase64 ? (
                            <img
                              src={emp.avatarBase64}
                              alt={emp.name}
                              referrerPolicy="no-referrer"
                              className="w-full h-full object-cover"
                            />
                          ) : (
                            <span>{getInitials(emp.name)}</span>
                          )}
                        </div>
                        <div className="min-w-0">
                          <h3 className="text-sm font-semibold text-slate-900 truncate">
                            {emp.name}
                          </h3>
                          <p className="text-xs text-slate-500 truncate tabular-nums">
                            {emp.role}
                            {emp.registrationNumber ? ` · ${emp.registrationNumber}` : ''}
                          </p>
                        </div>
                      </div>

                      <div className="text-right shrink-0">
                        <span className="block text-[10px] text-slate-400 font-medium">
                          Banco Horas
                        </span>
                        <span
                          className={`inline-block mt-0.5 rounded-md px-2 py-0.5 text-xs font-semibold border tabular-nums ${
                            emp.hourBankBalance > 0
                              ? 'bg-teal-50 text-teal-700 border-teal-200'
                              : emp.hourBankBalance < 0
                              ? 'bg-rose-50 text-rose-700 border-rose-200'
                              : 'bg-slate-100 text-slate-600 border-slate-200'
                          }`}
                        >
                          {formatHourBankBalance(emp.hourBankBalance)}
                        </span>
                      </div>
                    </div>

                    {/* Metadados limpos com separadores tipográficos */}
                    <div className="text-xs text-slate-500 space-y-1 pt-2 border-t border-slate-100">
                      <div className="flex items-center gap-1.5">
                        <Building2 className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                        <span className="font-medium text-slate-700">{unitName}</span>
                        <span aria-hidden="true">·</span>
                        <span>Turno {emp.defaultShift}</span>
                      </div>
                      <div className="flex items-center gap-1.5 tabular-nums">
                        <Clock className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                        <span>{emp.workHours}</span>
                        <span aria-hidden="true">·</span>
                        <span>{REGIME_LABELS[emp.regime]}</span>
                      </div>
                    </div>
                  </div>

                  {/* Status específico na Data Selecionada (quando o filtro de data está ativo) */}
                  {selectedDateFilter && summary?.statusOnSelectedDate && (
                    <div className="p-3 rounded-lg bg-slate-50 border border-slate-200 space-y-1.5 text-xs">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-slate-700 tabular-nums">
                          Dia {formatShortDayMonth(selectedDateFilter)}:
                        </span>
                        <span
                          className={`rounded-md px-2 py-0.5 text-xs font-semibold border ${
                            SHIFT_STATUS_META[summary.statusOnSelectedDate].bgClass
                          } ${SHIFT_STATUS_META[summary.statusOnSelectedDate].textClass} ${
                            SHIFT_STATUS_META[summary.statusOnSelectedDate].borderClass
                          }`}
                        >
                          {summary.statusOnSelectedDate} ·{' '}
                          {SHIFT_STATUS_META[summary.statusOnSelectedDate].label}
                        </span>
                      </div>
                      {summary.noteOnSelectedDate && (
                        <p className="text-[11px] text-slate-600">{summary.noteOnSelectedDate}</p>
                      )}
                      {summary.statusOnSelectedDate === 'FA' && (
                        <div className="pt-1 flex flex-wrap items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() =>
                              onOpenQuickLeaveWizard(emp.id, 'ATESTADO', selectedDateFilter)
                            }
                            className="px-2.5 py-1.5 rounded-lg bg-white border border-slate-300 text-slate-700 hover:bg-slate-50 text-[11px] font-medium cursor-pointer tabular-nums"
                          >
                            Entregou Atestado (Retirar Falta do dia{' '}
                            {formatShortDayMonth(selectedDateFilter)})
                          </button>
                        </div>
                      )}
                    </div>
                  )}

                  {/* Card Automático de Fim do Atestado/Férias e Próximo Plantão */}
                  {leaveCalc &&
                    (summary?.hasActiveOrCycleCertificate || summary?.isOnVacation) && (
                      <div
                        onClick={() => onOpenEmployeeModal(emp.id)}
                        role="button"
                        tabIndex={0}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') onOpenEmployeeModal(emp.id);
                        }}
                        className="p-3 rounded-lg bg-sky-50/70 border border-sky-200 space-y-1 text-xs cursor-pointer"
                      >
                        <div className="flex items-center justify-between font-semibold text-sky-900 tabular-nums">
                          <span>
                            {latestLeaveRecord?.type === 'FERIAS'
                              ? 'Férias'
                              : 'Atestado Médico'}
                            : {leaveCalc.daysCount}{' '}
                            {leaveCalc.daysCount === 1 ? 'dia' : 'dias'}
                          </span>
                          <span className="text-[11px]">
                            Início: {leaveCalc.startDateIso.split('-').reverse().join('/')}
                          </span>
                        </div>
                        <p className="text-[11px] text-slate-700 tabular-nums">
                          {leaveCalc.endDateIso < todayIso ? 'Acabou em:' : 'Acaba em:'}{' '}
                          <strong>{leaveCalc.endDateFormatted}</strong>
                        </p>
                        <p className="text-[11px] text-teal-800 font-semibold flex items-center gap-1 pt-0.5 tabular-nums">
                          <CalendarCheck className="w-3.5 h-3.5 text-teal-700 shrink-0" />
                          <span>
                            Próximo Plantão: <strong>{leaveCalc.nextShiftDateFormatted}</strong>
                          </span>
                        </p>
                      </div>
                    )}

                  {/* Card de Faltas no Ciclo com Botão 1-Clique para Converter Falta em Atestado */}
                  {(summary?.faltaDatesInCycle.length || 0) > 0 && (
                    <div className="p-3 rounded-lg bg-rose-50/70 border border-rose-200 space-y-2 text-xs">
                      <div className="flex items-center justify-between text-rose-900 font-semibold">
                        <span className="flex items-center gap-1.5">
                          <UserX className="w-3.5 h-3.5 text-rose-700 shrink-0" />
                          <span>
                            {summary.faltaDatesInCycle.length}{' '}
                            {summary.faltaDatesInCycle.length === 1
                              ? 'Falta registrada'
                              : 'Faltas registradas'}
                          </span>
                        </span>
                        <span className="text-[11px] tabular-nums">
                          Dia(s):{' '}
                          {summary.faltaDatesInCycle
                            .map((d) => formatShortDayMonth(d))
                            .join(', ')}
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        {summary.faltaDatesInCycle.slice(0, 2).map((faltaIso) => (
                          <button
                            key={faltaIso}
                            type="button"
                            onClick={() =>
                              onOpenQuickLeaveWizard(emp.id, 'ATESTADO', faltaIso)
                            }
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white border border-slate-300 text-slate-700 hover:bg-slate-50 text-[11px] font-medium cursor-pointer tabular-nums"
                          >
                            <FileWarning className="w-3 h-3 text-teal-700" />
                            <span>
                              Subir Atestado do dia {formatShortDayMonth(faltaIso)} (Retirar Falta)
                            </span>
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>

                {/* Rodapé do Card: Badges Semânticos Compactos + Ações Rápidas */}
                <div className="pt-3 border-t border-slate-100 flex items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5 tabular-nums">
                    {summary?.hasActiveOrCycleCertificate && (
                      <span className="rounded-md px-2 py-0.5 text-xs font-semibold bg-sky-50 text-sky-700 border border-sky-200 inline-flex items-center gap-1">
                        <FileWarning className="w-3 h-3" />
                        Atestado ({summary.certificateDatesInCycle.length}d)
                      </span>
                    )}
                    {(summary?.absencesCountInCycle || 0) > 0 && (
                      <span className="rounded-md px-2 py-0.5 text-xs font-semibold bg-rose-50 text-rose-700 border border-rose-200 inline-flex items-center gap-1">
                        <UserX className="w-3 h-3" />
                        {summary.absencesCountInCycle}{' '}
                        {summary.absencesCountInCycle === 1 ? 'Falta' : 'Faltas'}
                      </span>
                    )}
                    {(summary?.bhDatesInCycle.length || 0) > 0 && (
                      <span className="rounded-md px-2 py-0.5 text-xs font-semibold bg-teal-50 text-teal-700 border border-teal-200 inline-flex items-center gap-1">
                        <Clock className="w-3 h-3" />
                        BH ({summary.bhDatesInCycle.length}d)
                      </span>
                    )}
                    {summary?.isOnVacation && (
                      <span className="rounded-md px-2 py-0.5 text-xs font-semibold bg-sky-50 text-sky-700 border border-sky-200 inline-flex items-center gap-1">
                        <Plane className="w-3 h-3" />
                        Férias
                      </span>
                    )}
                    {!summary?.hasActiveOrCycleCertificate &&
                      !summary?.absencesCountInCycle &&
                      !summary?.isOnVacation && (
                        <span className="text-xs text-slate-500 font-medium">
                          Regular na Escala
                        </span>
                      )}
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() =>
                        onOpenQuickLeaveWizard(
                          emp.id,
                          'ATESTADO',
                          selectedDateFilter || summary?.faltaDatesInCycle[0] || undefined
                        )
                      }
                      className="px-2.5 py-1 rounded-lg bg-white border border-slate-300 text-slate-700 hover:bg-slate-50 text-xs font-medium transition-colors cursor-pointer whitespace-nowrap"
                    >
                      + Atestado / Horas
                    </button>
                    <button
                      type="button"
                      onClick={() => onOpenEmployeeModal(emp.id)}
                      className="text-xs font-semibold text-teal-700 hover:underline whitespace-nowrap cursor-pointer"
                    >
                      Prontuário →
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
