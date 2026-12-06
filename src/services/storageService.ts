import {
  AbsenceRecord,
  AccessControlConfig,
  AccessRole,
  Employee,
  EscalaProState,
  HospitalUnit,
  LeaveCalculationSummary,
  LocalRegisteredAccount,
  MonthlyScheduleMap,
  ScheduleAuditLogEntry,
  ScheduleCellData,
  ScheduleCycleSlot,
  SchedulePeriodViewMode,
  ShiftStatus,
  TimeTrackingSubType,
  UserAccount,
} from '../types';

const STORAGE_KEY = 'escalapro_cloud_ready_state_v2';
const ACCOUNTS_LIST_KEY = 'escalapro_registered_accounts_v2';
const ACTIVE_SESSION_KEY = 'escalapro_active_session_v2';
const USER_STATE_PREFIX = 'escalapro_user_state_v2_';

export function getYearMonthKey(year: number, monthIndex0: number): string {
  const m = String(monthIndex0 + 1).padStart(2, '0');
  return `${year}-${m}`;
}

export function getDaysInMonth(year: number, monthIndex0: number): number {
  return new Date(year, monthIndex0 + 1, 0).getDate();
}

export function getNextYearMonth(
  year: number,
  monthIndex0: number
): { year: number; monthIndex0: number } {
  if (monthIndex0 >= 11) {
    return { year: year + 1, monthIndex0: 0 };
  }
  return { year, monthIndex0: monthIndex0 + 1 };
}

export function getPrevYearMonth(
  year: number,
  monthIndex0: number
): { year: number; monthIndex0: number } {
  if (monthIndex0 <= 0) {
    return { year: year - 1, monthIndex0: 11 };
  }
  return { year, monthIndex0: monthIndex0 - 1 };
}

/**
 * Monta os dias do Ciclo Quinzenal Hospitalar:
 * - Parte 1 (2ª quinzena do mês inicial): dia 16 até o último dia do mês inicial (ex: 16/11 a 30/11)
 * - Parte 2 (1ª quinzena do mês seguinte): dia 01 até o dia 15 do mês seguinte (ex: 01/12 a 15/12)
 */
export function buildFortnightCycleSlots(
  startYear: number,
  startMonthIndex0: number,
  viewMode: SchedulePeriodViewMode = 'CYCLE_16_15_FULL'
): ScheduleCycleSlot[] {
  const slots: ScheduleCycleSlot[] = [];
  const startDaysInMonth = getDaysInMonth(startYear, startMonthIndex0);
  const startYmKey = getYearMonthKey(startYear, startMonthIndex0);
  const startMonth2Digits = String(startMonthIndex0 + 1).padStart(2, '0');

  if (viewMode === 'CALENDAR_MONTH') {
    for (let d = 1; d <= startDaysInMonth; d++) {
      const dStr = String(d).padStart(2, '0');
      slots.push({
        year: startYear,
        monthIndex0: startMonthIndex0,
        day: d,
        ymKey: startYmKey,
        isoDate: formatIsoDate(startYear, startMonthIndex0, d),
        shortDateLabel: `${dStr}/${startMonth2Digits}`,
        fortnightPart: d <= 15 ? 1 : 2,
      });
    }
    return slots;
  }

  // Parte 1: 2ª quinzena do mês inicial (16 até 30/31)
  if (viewMode === 'CYCLE_16_15_FULL' || viewMode === 'FORTNIGHT_16_END') {
    for (let d = 16; d <= startDaysInMonth; d++) {
      const dStr = String(d).padStart(2, '0');
      slots.push({
        year: startYear,
        monthIndex0: startMonthIndex0,
        day: d,
        ymKey: startYmKey,
        isoDate: formatIsoDate(startYear, startMonthIndex0, d),
        shortDateLabel: `${dStr}/${startMonth2Digits}`,
        fortnightPart: 1,
      });
    }
  }

  // Parte 2: 1ª quinzena do mês seguinte (01 até 15)
  if (viewMode === 'CYCLE_16_15_FULL' || viewMode === 'FORTNIGHT_01_15') {
    const nextYm = getNextYearMonth(startYear, startMonthIndex0);
    const nextYmKey = getYearMonthKey(nextYm.year, nextYm.monthIndex0);
    const nextMonth2Digits = String(nextYm.monthIndex0 + 1).padStart(2, '0');

    for (let d = 1; d <= 15; d++) {
      const dStr = String(d).padStart(2, '0');
      slots.push({
        year: nextYm.year,
        monthIndex0: nextYm.monthIndex0,
        day: d,
        ymKey: nextYmKey,
        isoDate: formatIsoDate(nextYm.year, nextYm.monthIndex0, d),
        shortDateLabel: `${dStr}/${nextMonth2Digits}`,
        fortnightPart: 2,
      });
    }
  }

  return slots;
}

export function formatIsoDate(year: number, monthIndex0: number, day: number): string {
  const m = String(monthIndex0 + 1).padStart(2, '0');
  const d = String(day).padStart(2, '0');
  return `${year}-${m}-${d}`;
}

export function parseIsoDateParts(isoDate: string): { year: number; monthIndex0: number; day: number } {
  const [y, m, d] = parseIsoDatePartsRaw(isoDate);
  return {
    year: y || new Date().getFullYear(),
    monthIndex0: (m || 1) - 1,
    day: d || 1,
  };
}

function parseIsoDatePartsRaw(isoDate: string): number[] {
  return String(isoDate || '').split('-').map(Number);
}

export function formatDateWithWeekdayPtBr(isoDate: string): string {
  const { year, monthIndex0, day } = parseIsoDateParts(isoDate);
  const dObj = new Date(year, monthIndex0, day);
  const datePart = dObj.toLocaleDateString('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  });
  const weekdayPart = dObj.toLocaleDateString('pt-BR', { weekday: 'long' });
  return `${datePart} (${weekdayPart})`;
}

/**
 * Extrai o horário de entrada e saída padrão do colaborador a partir de emp.workHours (ex: "07:00 às 19:00")
 */
export function parseEmployeeWorkHours(
  workHoursStr?: string,
  defaultShift: 'Diurno' | 'Noturno' = 'Diurno'
): { plannedStart: string; plannedEnd: string } {
  const match = String(workHoursStr || '').match(
    /(\d{1,2}):(\d{2})\s*(?:às|a|-)\s*(\d{1,2}):(\d{2})/i
  );
  if (match) {
    const h1 = String(Math.min(23, Math.max(0, Number(match[1])))).padStart(2, '0');
    const m1 = String(Math.min(59, Math.max(0, Number(match[2])))).padStart(2, '0');
    const h2 = String(Math.min(23, Math.max(0, Number(match[3])))).padStart(2, '0');
    const m2 = String(Math.min(59, Math.max(0, Number(match[4])))).padStart(2, '0');
    return {
      plannedStart: `${h1}:${m1}`,
      plannedEnd: `${h2}:${m2}`,
    };
  }
  return defaultShift === 'Noturno'
    ? { plannedStart: '19:00', plannedEnd: '07:00' }
    : { plannedStart: '07:00', plannedEnd: '19:00' };
}

export function timeStringToMinutes(timeStr: string): number | null {
  const match = String(timeStr || '').trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!match) return null;
  const h = Number(match[1]);
  const m = Number(match[2]);
  if (h < 0 || h > 23 || m < 0 || m > 59) return null;
  return h * 60 + m;
}

/**
 * Calcula a diferença positiva em horas decimais entre dois horários (ex: "17:00" até "19:30" = 2.5h)
 */
export function computeHoursDiffBetweenTimes(fromTime: string, toTime: string): number {
  const m1 = timeStringToMinutes(fromTime);
  const m2 = timeStringToMinutes(toTime);
  if (m1 === null || m2 === null) return 0;
  let diff = m2 - m1;
  if (diff < 0) {
    diff += 24 * 60;
  }
  if (diff > 16 * 60) {
    return 0;
  }
  return Math.round((diff / 60) * 100) / 100;
}

export function formatHourBankBalance(hours: number): string {
  const num = Number(hours) || 0;
  const totalMinutes = Math.round(Math.abs(num) * 60);
  if (totalMinutes === 0) {
    return '00h 00m';
  }
  const sign = num > 0 ? '+' : '-';
  const wholeHours = Math.floor(totalMinutes / 60);
  const mins = totalMinutes % 60;
  return `${sign}${String(wholeHours).padStart(2, '0')}h ${String(mins).padStart(2, '0')}m`;
}

export function formatDecimalHoursPtBr(hours: number, showPlusSign = false): string {
  const num = Number(hours) || 0;
  const totalMinutes = Math.round(Math.abs(num) * 60);
  const sign = totalMinutes > 0 ? (num > 0 ? (showPlusSign ? '+' : '') : '-') : '';
  const wholeHours = Math.floor(totalMinutes / 60);
  const mins = totalMinutes % 60;
  if (mins === 0) {
    return `${sign}${wholeHours}h`;
  }
  return `${sign}${wholeHours}h ${String(mins).padStart(2, '0')}m`;
}

/**
 * Calcula a carga horária diária padrão do plantão de um colaborador a partir de `workHours` e `regime`.
 * Ex: "07:00 às 19:00" -> 12h, "08:00 às 17:00" (5x2) -> 8h, "07:00 às 13:00" -> 6h.
 */
export function getEmployeeShiftDurationHours(emp: Employee): number {
  const parsed = parseEmployeeWorkHours(emp.workHours, emp.defaultShift);
  const diff = computeHoursDiffBetweenTimes(parsed.plannedStart, parsed.plannedEnd);
  if (diff > 0 && diff <= 24) {
    if ((emp.regime === '5x2' || emp.regime === '6x1') && diff >= 8.5 && diff <= 10) {
      return Math.round((diff - 1) * 10) / 10;
    }
    return Math.round(diff * 10) / 10;
  }
  return emp.regime === '12x36_ODD' || emp.regime === '12x36_EVEN' ? 12 : 8;
}

/**
 * Expande uma data inicial YYYY-MM-DD e quantidade de dias em uma lista de datas YYYY-MM-DD cobertas.
 */
export function expandIsoDateRange(startDateIso: string, daysCount = 1): string[] {
  if (!startDateIso) return [];
  const { year, monthIndex0, day } = parseIsoDateParts(startDateIso);
  const startObj = new Date(year, monthIndex0, day);
  const safeDays = Math.max(1, Math.min(365, Number(daysCount) || 1));
  const dates: string[] = [];
  for (let i = 0; i < safeDays; i++) {
    const dObj = new Date(startObj);
    dObj.setDate(startObj.getDate() + i);
    dates.push(formatIsoDate(dObj.getFullYear(), dObj.getMonth(), dObj.getDate()));
  }
  return dates;
}

/**
 * Remove automaticamente registros de FALTA do histórico que caem em datas agora justificadas
 * por Atestado Médico, Banco de Horas (BH), Folga, Declaração de Horas ou Férias.
 */
export function removeCoveredFaltasFromHistory(
  history: AbsenceRecord[],
  justifiedStartDateIso: string,
  justifiedDaysCount = 1
): { nextHistory: AbsenceRecord[]; removedFaltaDates: string[] } {
  const coveredSet = new Set(expandIsoDateRange(justifiedStartDateIso, justifiedDaysCount));
  if (coveredSet.size === 0) {
    return { nextHistory: history || [], removedFaltaDates: [] };
  }

  const removedFaltaDates: string[] = [];
  const nextHistory: AbsenceRecord[] = [];

  for (const rec of history || []) {
    if (!rec) continue;
    if (rec.type === 'FALTA') {
      const faltaDates = expandIsoDateRange(rec.startDate, rec.daysCount || 1);
      const overlapping = faltaDates.filter((d) => coveredSet.has(d));
      if (overlapping.length > 0) {
        removedFaltaDates.push(...overlapping);
        continue; // Retira a falta pois foi substituída pelo Atestado / BH / Folga
      }
    }
    nextHistory.push(rec);
  }

  return {
    nextHistory,
    removedFaltaDates: Array.from(new Set(removedFaltaDates)),
  };
}

/**
 * Reconcilia o histórico de um colaborador: caso exista um Atestado, Férias, Folga ou Banco de Horas
 * cobrindo a mesma data de uma Falta anterior, a Falta é retirada automaticamente.
 */
export function reconcileJustifiedFaltasInHistory(history: AbsenceRecord[]): AbsenceRecord[] {
  if (!Array.isArray(history) || history.length === 0) return [];
  const justifiedDates = new Set<string>();

  for (const rec of history) {
    if (!rec || !rec.startDate) continue;
    if (
      rec.type === 'ATESTADO' ||
      rec.type === 'FERIAS' ||
      rec.type === 'BANCO_HORAS' ||
      rec.type === 'FOLGA' ||
      rec.type === 'DECLARACAO_HORAS'
    ) {
      for (const iso of expandIsoDateRange(rec.startDate, rec.daysCount || 1)) {
        justifiedDates.add(iso);
      }
    }
  }

  if (justifiedDates.size === 0) return history;

  return history.filter((rec) => {
    if (!rec) return false;
    if (rec.type === 'FALTA') {
      const faltaDates = expandIsoDateRange(rec.startDate, rec.daysCount || 1);
      if (faltaDates.some((d) => justifiedDates.has(d))) {
        return false; // Retira a falta do dia que possui Atestado / BH / Folga
      }
    }
    return true;
  });
}

/**
 * Hidrata metadados de controle de horário (ficou até mais tarde, entrou mais tarde c/ declaração, atraso, etc.)
 * a partir do texto de `reason` caso o registro tenha vindo do Firestore.
 */
export function hydrateTimeTrackingRecord(rec: AbsenceRecord): AbsenceRecord {
  const reason = String(rec.reason || '');
  const lower = reason.toLowerCase();

  let subType: TimeTrackingSubType | undefined = rec.timeTrackingSubType;
  if (!subType) {
    if (lower.includes('ficou até mais tarde') || lower.includes('prorrogação de horário')) {
      subType = 'FICOU_MAIS_TARDE';
    } else if (lower.includes('entrou mais tarde') && (lower.includes('declaração') || lower.includes('abonad'))) {
      subType = 'ENTROU_MAIS_TARDE_DECLARACAO';
    } else if (lower.includes('saiu mais cedo') && (lower.includes('declaração') || lower.includes('abonad'))) {
      subType = 'SAIU_MAIS_CEDO_DECLARACAO';
    } else if (lower.includes('entrou mais tarde') || lower.includes('atraso na entrada')) {
      subType = 'ATRASO_DESCONTO_BH';
    } else if (lower.includes('saiu mais cedo') || lower.includes('saída antecipada')) {
      subType = 'SAIDA_ANTECIPADA_BH';
    } else if (rec.type === 'DECLARACAO_HORAS' && lower.includes('declaração')) {
      subType = 'ENTROU_MAIS_TARDE_DECLARACAO';
    } else if (rec.type === 'BANCO_HORAS' && lower.includes('folga bh')) {
      subType = 'FOLGA_BH';
    } else if (rec.type === 'HORA_EXTRA') {
      subType = 'HORA_EXTRA_DOBRA';
    }
  }

  let plannedStart = rec.plannedStartTime;
  let plannedEnd = rec.plannedEndTime;
  const plannedMatch = reason.match(/Previsto:\s*(\d{2}:\d{2})\s*às\s*(\d{2}:\d{2})/i);
  if (plannedMatch) {
    if (!plannedStart) plannedStart = plannedMatch[1];
    if (!plannedEnd) plannedEnd = plannedMatch[2];
  }

  let actualStart = rec.actualStartTime;
  let actualEnd = rec.actualEndTime;
  const actualMatch = reason.match(/Realizado:\s*(\d{2}:\d{2})\s*às\s*(\d{2}:\d{2})/i);
  if (actualMatch) {
    if (!actualStart) actualStart = actualMatch[1];
    if (!actualEnd) actualEnd = actualMatch[2];
  } else {
    const enterMatch = reason.match(/Entrou\s*(?:às\s*)?(\d{2}:\d{2})/i);
    if (enterMatch && !actualStart) actualStart = enterMatch[1];
    const exitMatch = reason.match(/Saiu\s*(?:às\s*)?(\d{2}:\d{2})/i);
    if (exitMatch && !actualEnd) actualEnd = exitMatch[1];
  }

  let declarationDelivered = rec.declarationDelivered;
  if (declarationDelivered === undefined && (subType === 'ENTROU_MAIS_TARDE_DECLARACAO' || subType === 'SAIU_MAIS_CEDO_DECLARACAO' || rec.type === 'DECLARACAO_HORAS')) {
    if (lower.includes('pendente entregar') || lower.includes('vai entregar')) {
      declarationDelivered = false;
    } else if (lower.includes('declaração entregue') || lower.includes('entregou declaração') || lower.includes('comparecimento')) {
      declarationDelivered = true;
    }
  }

  let extraHours = rec.extraHours;
  let hoursDuration = rec.hoursDuration;

  const plusMatch = reason.match(/\+(\d+(?:[.,]\d+)?)h(?:\d{2}m)?/);
  const minusMatch = reason.match(/-(\d+(?:[.,]\d+)?)h(?:\d{2}m)?/);
  const hmMatch = reason.match(/([+-]?)(\d+)h(\d{2})m/i);
  const abonMatch = reason.match(/(\d+(?:[.,]\d+)?)h(?:\d{2}m)?\s*abonad/i);

  if (hmMatch) {
    const sign = hmMatch[1] === '-' ? -1 : 1;
    const val = Math.round((Number(hmMatch[2]) + Number(hmMatch[3]) / 60) * 100) / 100;
    if (hoursDuration === undefined) hoursDuration = val;
    if (extraHours === undefined && !lower.includes('abonad')) {
      extraHours = sign * val;
    }
  } else if (plusMatch && extraHours === undefined) {
    const val = Number(plusMatch[1].replace(',', '.'));
    extraHours = val;
    if (hoursDuration === undefined) hoursDuration = val;
  } else if (minusMatch && extraHours === undefined) {
    const val = Number(minusMatch[1].replace(',', '.'));
    extraHours = -val;
    if (hoursDuration === undefined) hoursDuration = val;
  } else if (abonMatch && hoursDuration === undefined) {
    hoursDuration = Number(abonMatch[1].replace(',', '.'));
    if (extraHours === undefined) extraHours = 0;
  }

  return {
    ...rec,
    timeTrackingSubType: subType,
    plannedStartTime: plannedStart,
    plannedEndTime: plannedEnd,
    actualStartTime: actualStart,
    actualEndTime: actualEnd,
    declarationDelivered,
    hoursDuration,
    extraHours,
  };
}

// Calcula o status padrão de escala de um colaborador para um dia específico
export function computeRegimeShiftForDay(
  employee: Employee,
  year: number,
  monthIndex0: number,
  day: number
): ShiftStatus {
  const workCode: ShiftStatus = employee.defaultShift === 'Noturno' ? 'N' : 'D';
  const dateObj = new Date(year, monthIndex0, day);
  const dayOfWeek = dateObj.getDay(); // 0 = Dom, 6 = Sáb

  switch (employee.regime) {
    case '12x36_ODD':
      return day % 2 === 1 ? workCode : 'F';
    case '12x36_EVEN':
      return day % 2 === 0 ? workCode : 'F';
    case '5x2':
      return dayOfWeek >= 1 && dayOfWeek <= 5 ? workCode : 'F';
    case '6x1': {
      // Folga rotativa determinística baseada no ID do colaborador
      const hash = employee.id.split('').reduce((acc, ch) => acc + ch.charCodeAt(0), 0);
      const restDayOfWeek = hash % 7;
      return dayOfWeek === restDayOfWeek ? 'F' : workCode;
    }
    default:
      return day % 2 === 1 ? workCode : 'F';
  }
}

// Calcula automaticamente o fim do atestado/afastamento, dias cobertos e qual será o PRÓXIMO PLANTÃO da pessoa mediante a escala dela
export function calculateLeaveAndNextShift(
  employee: Employee,
  schedules: MonthlyScheduleMap,
  startDateIso: string,
  daysCount: number
): LeaveCalculationSummary {
  const safeDays = Math.max(1, Math.min(180, Number(daysCount) || 1));
  const { year, monthIndex0, day } = parseIsoDateParts(startDateIso);
  const startObj = new Date(year, monthIndex0, day);

  const coveredDaysDetails: LeaveCalculationSummary['coveredDaysDetails'] = [];
  let affectedWorkShiftsCount = 0;

  for (let i = 0; i < safeDays; i++) {
    const dObj = new Date(startObj);
    dObj.setDate(startObj.getDate() + i);
    const y = dObj.getFullYear();
    const m0 = dObj.getMonth();
    const dNum = dObj.getDate();
    const iso = formatIsoDate(y, m0, dNum);
    const origStatus = computeRegimeShiftForDay(employee, y, m0, dNum);

    if (origStatus === 'D' || origStatus === 'N') {
      affectedWorkShiftsCount++;
    }

    coveredDaysDetails.push({
      iso,
      shortDate: dObj.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' }),
      weekday: dObj.toLocaleDateString('pt-BR', { weekday: 'short' }).replace('.', ''),
      originalStatus: origStatus,
    });
  }

  // Último dia do atestado (Acaba em)
  const endObj = new Date(startObj);
  endObj.setDate(startObj.getDate() + safeDays - 1);
  const endDateIso = formatIsoDate(endObj.getFullYear(), endObj.getMonth(), endObj.getDate());

  // Primeiro dia após o término do atestado (Apto ao retorno)
  const returnAvailableObj = new Date(startObj);
  returnAvailableObj.setDate(startObj.getDate() + safeDays);
  const returnAvailableDateIso = formatIsoDate(
    returnAvailableObj.getFullYear(),
    returnAvailableObj.getMonth(),
    returnAvailableObj.getDate()
  );

  // Procura o próximo dia em que o colaborador está escalado para trabalhar (D, N ou TR) a partir de returnAvailableObj
  let nextShiftDateIso = returnAvailableDateIso;
  let nextShiftCode: ShiftStatus = employee.defaultShift === 'Noturno' ? 'N' : 'D';

  for (let lookahead = 0; lookahead <= 45; lookahead++) {
    const candidateObj = new Date(returnAvailableObj);
    candidateObj.setDate(returnAvailableObj.getDate() + lookahead);
    const cy = candidateObj.getFullYear();
    const cm0 = candidateObj.getMonth();
    const cd = candidateObj.getDate();
    const ymKey = getYearMonthKey(cy, cm0);

    const savedCell = schedules[ymKey]?.[employee.id]?.[cd];
    const effectiveStatus: ShiftStatus =
      savedCell && savedCell.status !== 'AT' && savedCell.status !== 'FA'
        ? savedCell.status
        : computeRegimeShiftForDay(employee, cy, cm0, cd);

    if (effectiveStatus === 'D' || effectiveStatus === 'N' || effectiveStatus === 'TR') {
      nextShiftDateIso = formatIsoDate(cy, cm0, cd);
      nextShiftCode = effectiveStatus;
      break;
    }
  }

  const nextShiftLabel =
    nextShiftCode === 'N'
      ? `Plantão Noturno (${employee.workHours})`
      : `Plantão Diurno (${employee.workHours})`;

  return {
    startDateIso,
    startDateFormatted: formatDateWithWeekdayPtBr(startDateIso),
    endDateIso,
    endDateFormatted: formatDateWithWeekdayPtBr(endDateIso),
    returnAvailableDateIso,
    returnAvailableDateFormatted: formatDateWithWeekdayPtBr(returnAvailableDateIso),
    nextShiftDateIso,
    nextShiftDateFormatted: formatDateWithWeekdayPtBr(nextShiftDateIso),
    nextShiftCode,
    nextShiftLabel,
    daysCount: safeDays,
    affectedWorkShiftsCount,
    coveredDaysDetails,
  };
}

// Reaplica os registros do histórico (Folga, Falta, Atestado, Férias) nas células da escala caso necessário
export function reapplyEmployeeHistoryToSchedules(
  employees: Employee[],
  schedules: MonthlyScheduleMap
): MonthlyScheduleMap {
  let updated: MonthlyScheduleMap = { ...schedules };
  for (const emp of employees) {
    if (!emp.active || !Array.isArray(emp.history) || emp.history.length === 0) continue;
    // Percorre do mais antigo para o mais recente para que lançamentos recentes prevaleçam
    const chronological = [...emp.history].reverse();
    for (const rec of chronological) {
      const statusToApply: ShiftStatus | null =
        rec.type === 'FOLGA'
          ? 'F'
          : rec.type === 'FALTA'
          ? 'FA'
          : rec.type === 'ATESTADO'
          ? 'AT'
          : rec.type === 'FERIAS'
          ? 'FE'
          : rec.type === 'BANCO_HORAS' &&
            ((typeof rec.extraHours === 'number' && rec.extraHours < 0) ||
              rec.reason.toLowerCase().includes('folga bh'))
          ? 'BH'
          : null;
      if (!statusToApply || !rec.startDate) continue;

      const { year, monthIndex0, day } = parseIsoDateParts(rec.startDate);
      const startObj = new Date(year, monthIndex0, day);
      const safeDays = Math.max(1, Math.min(365, Number(rec.daysCount) || 1));

      for (let i = 0; i < safeDays; i++) {
        const dObj = new Date(startObj);
        dObj.setDate(startObj.getDate() + i);
        const y = dObj.getFullYear();
        const m0 = dObj.getMonth();
        const dNum = dObj.getDate();
        const ymKey = getYearMonthKey(y, m0);

        const existingCell = updated[ymKey]?.[emp.id]?.[dNum];
        const defaultRegime = computeRegimeShiftForDay(emp, y, m0, dNum);
        const isJustifyingPriorFalta =
          existingCell?.status === 'FA' &&
          (statusToApply === 'AT' ||
            statusToApply === 'BH' ||
            statusToApply === 'F' ||
            statusToApply === 'FE');
        const isCertificateOrVacationOverride =
          statusToApply === 'AT' || statusToApply === 'FE';

        // Aplica o histórico se a célula não existir, estiver no padrão, for um Atestado/Férias ou estiver substituindo uma Falta (FA) anterior
        if (
          !existingCell ||
          (existingCell.status === defaultRegime && !existingCell.note) ||
          isJustifyingPriorFalta ||
          isCertificateOrVacationOverride
        ) {
          const monthMap = { ...(updated[ymKey] || {}) };
          const empMap: Record<number, ScheduleCellData> = { ...(monthMap[emp.id] || {}) };
          empMap[dNum] = {
            ...(existingCell || {}),
            status: statusToApply,
            note:
              isJustifyingPriorFalta || isCertificateOrVacationOverride
                ? rec.reason
                : existingCell?.note || rec.reason,
          };
          monthMap[emp.id] = empMap;
          updated = {
            ...updated,
            [ymKey]: monthMap,
          };
        }
      }
    }
  }
  return updated;
}

export function normalizeNameKey(raw: string | undefined | null): string {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Identifica automaticamente um colaborador já cadastrado a partir do nome lido em um arquivo de Banco de Horas ou Escala.
 */
export function matchEmployeeByName(
  candidateName: string,
  employees: Employee[]
): Employee | null {
  const cleanCandidate = normalizeNameKey(candidateName);
  if (!cleanCandidate) return null;

  const activeEmps = employees.filter((e) => e.active);

  // 1. Casamento exato normalizado
  const exact = activeEmps.find((e) => normalizeNameKey(e.name) === cleanCandidate);
  if (exact) return exact;

  // 2. Casamento por inclusão (ex: "Maria Silva" vs "Maria Aparecida Silva")
  const ignoreStopWords = new Set(['de', 'da', 'do', 'das', 'dos', 'dr', 'dra', 'enf']);
  const candidateTokens = cleanCandidate
    .split(' ')
    .filter((t) => t.length >= 2 && !ignoreStopWords.has(t));

  if (candidateTokens.length === 0) return null;

  let bestMatch: Employee | null = null;
  let bestScore = 0;

  for (const emp of activeEmps) {
    const empClean = normalizeNameKey(emp.name);
    if (!empClean) continue;

    if (empClean.includes(cleanCandidate) || cleanCandidate.includes(empClean)) {
      return emp;
    }

    const empTokens = empClean
      .split(' ')
      .filter((t) => t.length >= 2 && !ignoreStopWords.has(t));

    if (empTokens.length === 0) continue;

    // Primeiro nome precisa coincidir
    if (empTokens[0] !== candidateTokens[0]) continue;

    const sharedCount = candidateTokens.filter((t) => empTokens.includes(t)).length;
    const minTokens = Math.min(candidateTokens.length, empTokens.length);

    if (sharedCount >= 2 || (minTokens === 1 && sharedCount === 1)) {
      const score = sharedCount / Math.max(candidateTokens.length, empTokens.length);
      if (score > bestScore) {
        bestScore = score;
        bestMatch = emp;
      }
    }
  }

  return bestMatch;
}

const HOUR_BANK_HISTORY_TYPES = new Set(['HORA_EXTRA', 'BANCO_HORAS', 'DECLARACAO_HORAS']);

export function getLatestHourBankTimestamp(emp: Employee): number {
  let latest = 0;
  for (const h of emp.history || []) {
    if (!h) continue;
    if (
      HOUR_BANK_HISTORY_TYPES.has(h.type) ||
      (typeof h.extraHours === 'number' && h.extraHours !== 0)
    ) {
      const ts = new Date(h.createdAt || h.startDate || 0).getTime();
      if (Number.isFinite(ts) && ts > latest) {
        latest = ts;
      }
    }
  }
  return latest;
}

export function resolveHourBankBalanceBetweenRecords(
  primaryEmp: Employee,
  secondaryEmp: Employee
): number {
  const priBal = Math.round((Number(primaryEmp.hourBankBalance) || 0) * 100) / 100;
  const secBal = Math.round((Number(secondaryEmp.hourBankBalance) || 0) * 100) / 100;
  if (priBal === secBal) return priBal;

  const priHbTs = getLatestHourBankTimestamp(primaryEmp);
  const secHbTs = getLatestHourBankTimestamp(secondaryEmp);

  if (priBal !== 0 && secBal === 0) {
    return secHbTs > priHbTs ? 0 : priBal;
  }
  if (priBal === 0 && secBal !== 0) {
    return priHbTs > secHbTs ? 0 : secBal;
  }
  return secHbTs > priHbTs ? secBal : priBal;
}

/**
 * Remove automaticamente setores (unidades) e colaboradores duplicados pelo nome,
 * redirecionando vínculos de setor, históricos e células de escala para o registro principal.
 */
export function deduplicateEscalaProState(state: EscalaProState): EscalaProState {
  if (!state || typeof state !== 'object') return state;

  const rawUnits = Array.isArray(state.units) ? state.units : [];
  const rawEmployees = Array.isArray(state.employees) ? state.employees : [];

  // Conta quantos colaboradores apontam para cada unitId para preferir manter o ID mais usado
  const unitUsageCount = new Map<string, number>();
  for (const emp of rawEmployees) {
    if (emp && emp.unitId) {
      unitUsageCount.set(emp.unitId, (unitUsageCount.get(emp.unitId) || 0) + 1);
    }
  }

  // 1. Desduplica Unidades (Setores) pelo nome normalizado
  const unitsByName = new Map<string, HospitalUnit>();
  const unitRedirectMap = new Map<string, string>();

  for (const unit of rawUnits) {
    if (!unit || !unit.id) continue;
    const cleanName = String(unit.name || '').trim();
    const key = normalizeNameKey(cleanName);
    if (!key) {
      // Mantém temporariamente unidades em edição sem nome na tela de configurações se tiverem ID único
      if (! Array.from(unitsByName.values()).some((u) => u.id === unit.id)) {
        unitsByName.set(`__blank_${unit.id}`, unit);
      }
      continue;
    }

    const existing = unitsByName.get(key);
    if (!existing) {
      unitsByName.set(key, { ...unit, name: cleanName });
    } else {
      const existingUsage = unitUsageCount.get(existing.id) || 0;
      const candidateUsage = unitUsageCount.get(unit.id) || 0;
      if (candidateUsage > existingUsage) {
        unitRedirectMap.set(existing.id, unit.id);
        // Atualiza redirecionamentos anteriores que apontavam para existing.id
        for (const [oldId, targetId] of unitRedirectMap.entries()) {
          if (targetId === existing.id) {
            unitRedirectMap.set(oldId, unit.id);
          }
        }
        unitsByName.set(key, { ...unit, name: cleanName });
      } else if (unit.id !== existing.id) {
        unitRedirectMap.set(unit.id, existing.id);
      }
    }
  }

  let dedupedUnits = Array.from(unitsByName.values());

  // Se houver setores reais criados pelo usuário e também o placeholder genérico 'unit-default-1' ("Unidade Principal"), redireciona e remove o placeholder
  if (dedupedUnits.length > 1) {
    const realUnits = dedupedUnits.filter(
      (u) => !(u.id === 'unit-default-1' && normalizeNameKey(u.name) === 'unidade principal')
    );
    if (realUnits.length > 0 && realUnits.length < dedupedUnits.length) {
      unitRedirectMap.set('unit-default-1', realUnits[0].id);
      dedupedUnits = realUnits;
    }
  }

  const validUnitIds = new Set(dedupedUnits.map((u) => u.id));
  const fallbackUnitId = dedupedUnits[0]?.id || 'unit-1';

  // 2. Desduplica Colaboradores pelo nome normalizado e corrige unitId redirecionado
  const employeesByName = new Map<string, Employee>();
  const empRedirectMap = new Map<string, string>();

  for (const emp of rawEmployees) {
    if (!emp || !emp.id) continue;
    let resolvedUnitId = unitRedirectMap.get(emp.unitId) || emp.unitId;
    if (!validUnitIds.has(resolvedUnitId)) {
      resolvedUnitId = fallbackUnitId;
    }

    const cleanEmp: Employee = {
      ...emp,
      name: String(emp.name || '').trim(),
      unitId: resolvedUnitId,
    };

    const empKey = normalizeNameKey(cleanEmp.name);
    if (!empKey) continue;

    const existingEmp = employeesByName.get(empKey);
    if (!existingEmp) {
      employeesByName.set(empKey, cleanEmp);
    } else {
      // Mescla histórico sem duplicar ocorrências na mesma data e tipo
      const histMap = new Map<string, AbsenceRecord>();
      for (const h of [...(existingEmp.history || []), ...(cleanEmp.history || [])]) {
        if (!h) continue;
        const sig = `${h.type}_${h.startDate}_${h.daysCount || 1}`;
        if (!histMap.has(sig)) {
          histMap.set(sig, h);
        }
      }

      // Se um deles estiver ativo e o outro inativo, ou se um tiver mais dados, prioriza o ativo/mais completo
      const preferCandidate =
        (cleanEmp.active && !existingEmp.active) ||
        (cleanEmp.active === existingEmp.active &&
          (cleanEmp.history?.length || 0) > (existingEmp.history?.length || 0));

      const winner = preferCandidate ? cleanEmp : existingEmp;
      const loser = preferCandidate ? existingEmp : cleanEmp;

      if (loser.id !== winner.id) {
        empRedirectMap.set(loser.id, winner.id);
        for (const [oldEmpId, targetEmpId] of empRedirectMap.entries()) {
          if (targetEmpId === loser.id) {
            empRedirectMap.set(oldEmpId, winner.id);
          }
        }
      }

      const mergedHistory = Array.from(histMap.values()).map((h) => ({
        ...h,
        employeeId: winner.id,
      }));

      employeesByName.set(empKey, {
        ...loser,
        ...winner,
        unitId: winner.unitId || loser.unitId || fallbackUnitId,
        registrationNumber: winner.registrationNumber || loser.registrationNumber || '',
        avatarBase64: winner.avatarBase64 || loser.avatarBase64,
        hourBankBalance: resolveHourBankBalanceBetweenRecords(winner, loser),
        active: existingEmp.active && cleanEmp.active,
        history: mergedHistory,
      });
    }
  }

  const dedupedEmployees = Array.from(employeesByName.values()).map((emp) => ({
    ...emp,
    history: reconcileJustifiedFaltasInHistory(emp.history || []),
  }));
  const validEmpIds = new Set(dedupedEmployees.map((e) => e.id));

  // 3. Atualiza e limpa as células da escala mensal (redirecionando empId e unitOverrideId)
  const rawSchedules = state.schedules || {};
  const cleanedSchedules: MonthlyScheduleMap = {};

  for (const [ymKey, monthMap] of Object.entries(rawSchedules)) {
    if (!monthMap || typeof monthMap !== 'object') continue;
    cleanedSchedules[ymKey] = {};

    for (const [rawEmpId, daysMap] of Object.entries(monthMap)) {
      const targetEmpId = empRedirectMap.get(rawEmpId) || rawEmpId;
      if (!validEmpIds.has(targetEmpId) || !daysMap || typeof daysMap !== 'object') continue;

      const existingDays = cleanedSchedules[ymKey][targetEmpId] || {};
      const nextDays: Record<number, ScheduleCellData> = { ...existingDays };

      for (const [dayStr, cell] of Object.entries(daysMap)) {
        const dayNum = Number(dayStr);
        if (!cell || isNaN(dayNum)) continue;

        let resolvedOverride = cell.unitOverrideId
          ? unitRedirectMap.get(cell.unitOverrideId) || cell.unitOverrideId
          : undefined;
        if (resolvedOverride && !validUnitIds.has(resolvedOverride)) {
          resolvedOverride = undefined;
        }

        const resolvedSwapPartner = cell.swapWithEmployeeId
          ? empRedirectMap.get(cell.swapWithEmployeeId) || cell.swapWithEmployeeId
          : undefined;

        const cleanCell: ScheduleCellData = {
          ...cell,
          unitOverrideId: resolvedOverride,
          swapWithEmployeeId: resolvedSwapPartner,
        };

        const prevCell = nextDays[dayNum];
        // Se já havia célula (por exemplo do registro mesclado), prioriza aquela que possui observação, folga manual, atestado ou direcionamento de setor
        if (
          !prevCell ||
          cleanCell.note ||
          cleanCell.unitOverrideId ||
          cleanCell.status === 'F' ||
          cleanCell.status === 'AT' ||
          cleanCell.status === 'FA' ||
          cleanCell.status === 'FE' ||
          cleanCell.status === 'TR'
        ) {
          nextDays[dayNum] = cleanCell;
        }
      }

      cleanedSchedules[ymKey][targetEmpId] = nextDays;
    }
  }

  const rawAccessControl = state.accessControl;
  const normalizedAccessControl: AccessControlConfig = {
    activeViewRole: rawAccessControl?.activeViewRole || 'ADMINISTRADOR',
    activeLeaderUnitIds:
      Array.isArray(rawAccessControl?.activeLeaderUnitIds) &&
      rawAccessControl.activeLeaderUnitIds.length > 0
        ? rawAccessControl.activeLeaderUnitIds
            .map((id) => unitRedirectMap.get(id) || id)
            .filter((id) => validUnitIds.has(id))
        : dedupedUnits.slice(0, 1).map((u) => u.id),
    activeCollaboratorEmployeeId:
      rawAccessControl?.activeCollaboratorEmployeeId &&
      validEmpIds.has(
        empRedirectMap.get(rawAccessControl.activeCollaboratorEmployeeId) ||
          rawAccessControl.activeCollaboratorEmployeeId
      )
        ? empRedirectMap.get(rawAccessControl.activeCollaboratorEmployeeId) ||
          rawAccessControl.activeCollaboratorEmployeeId
        : dedupedEmployees[0]?.id,
    teamMembers: Array.isArray(rawAccessControl?.teamMembers)
      ? rawAccessControl.teamMembers
      : [],
  };

  return {
    ...state,
    units: dedupedUnits,
    employees: dedupedEmployees,
    schedules: reapplyEmployeeHistoryToSchedules(dedupedEmployees, cleanedSchedules),
    accessControl: normalizedAccessControl,
    auditLogs: Array.isArray(state.auditLogs) ? state.auditLogs.slice(0, 300) : [],
  };
}

export interface EffectiveAccessContext {
  role: AccessRole;
  allowedUnitIds: string[];
  linkedEmployeeId?: string;
  actorName: string;
  actorEmail: string;
  isAdmin: boolean;
  isLeader: boolean;
  isReadOnlyCollaborator: boolean;
  canEditUnit: (unitId?: string) => boolean;
  canEditEmployee: (emp?: Employee | null) => boolean;
  canManageSettings: boolean;
}

export function getEffectiveAccessContext(
  state: EscalaProState,
  currentUser?: UserAccount | null
): EffectiveAccessContext {
  const ac = state.accessControl;
  const userEmail = String(currentUser?.email || '').trim().toLowerCase();

  // Verifica se o e-mail logado está cadastrado em teamMembers com perfil específico
  const matchedMember = (ac?.teamMembers || []).find(
    (m) => m.active && m.email.trim().toLowerCase() === userEmail && userEmail.length > 0
  );

  const role: AccessRole =
    ac?.activeViewRole || matchedMember?.accessRole || currentUser?.accessRole || 'ADMINISTRADOR';

  const allUnitIds = state.units.map((u) => u.id);
  const allowedUnitIds =
    role === 'ADMINISTRADOR'
      ? allUnitIds
      : role === 'LIDER'
      ? ac?.activeLeaderUnitIds && ac.activeLeaderUnitIds.length > 0
        ? ac.activeLeaderUnitIds
        : matchedMember?.allowedUnitIds && matchedMember.allowedUnitIds.length > 0
        ? matchedMember.allowedUnitIds
        : allUnitIds.slice(0, 1)
      : allUnitIds;

  const linkedEmployeeId =
    role === 'COLABORADOR'
      ? ac?.activeCollaboratorEmployeeId ||
        matchedMember?.linkedEmployeeId ||
        state.employees.find((e) => e.active)?.id
      : undefined;

  const linkedEmp = linkedEmployeeId
    ? state.employees.find((e) => e.id === linkedEmployeeId)
    : undefined;

  const actorName =
    role === 'COLABORADOR' && linkedEmp
      ? linkedEmp.name
      : state.manager.name || currentUser?.name || 'Gestor Responsável';

  const canEditUnit = (unitId?: string): boolean => {
    if (role === 'ADMINISTRADOR') return true;
    if (role === 'COLABORADOR') return false;
    if (!unitId) return allowedUnitIds.length > 0;
    return allowedUnitIds.includes(unitId);
  };

  const canEditEmployee = (emp?: Employee | null): boolean => {
    if (!emp) return false;
    if (role === 'ADMINISTRADOR') return true;
    if (role === 'COLABORADOR') return false;
    return allowedUnitIds.includes(emp.unitId);
  };

  return {
    role,
    allowedUnitIds,
    linkedEmployeeId,
    actorName,
    actorEmail: userEmail,
    isAdmin: role === 'ADMINISTRADOR',
    isLeader: role === 'LIDER',
    isReadOnlyCollaborator: role === 'COLABORADOR',
    canEditUnit,
    canEditEmployee,
    canManageSettings: role === 'ADMINISTRADOR',
  };
}

export function appendAuditLog(
  existingLogs: ScheduleAuditLogEntry[] | undefined,
  entry: Omit<ScheduleAuditLogEntry, 'id' | 'timestamp'>
): ScheduleAuditLogEntry[] {
  const newLog: ScheduleAuditLogEntry = {
    ...entry,
    id: `aud-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    timestamp: new Date().toISOString(),
  };
  return [newLog, ...(Array.isArray(existingLogs) ? existingLogs : [])].slice(0, 300);
}

export interface ScheduleConflictItem {
  id: string;
  type:
    | 'DOBRA_12X36'
    | 'INTERJORNADA_CURTA'
    | 'CONFLITO_PERMUTA'
    | 'EXCESSO_DIAS_CONSECUTIVOS';
  severity: 'ALTA' | 'MEDIA';
  employeeId: string;
  employeeName: string;
  unitId: string;
  dateIso: string;
  shortDateLabel: string;
  description: string;
}

/**
 * Detecta automaticamente conflitos de horário e sobreposições de plantão nos slots visíveis:
 * 1. Regime 12x36 escalado em dois dias consecutivos sem as 36h de descanso regulamentar.
 * 2. Interjornada < 11h (ex: Plantão Noturno seguido de Plantão Diurno no dia imediato).
 * 3. Conflito de Permuta (TR) onde o colega substituto está de Atestado (AT), Falta (FA), Férias (FE) ou já escalado no mesmo turno.
 * 4. Excesso de jornada (> 6 dias consecutivos trabalhados sem folga).
 */
export function detectScheduleConflicts(
  employees: Employee[],
  schedules: MonthlyScheduleMap,
  slots: ScheduleCycleSlot[]
): ScheduleConflictItem[] {
  const conflicts: ScheduleConflictItem[] = [];
  const activeEmps = employees.filter((e) => e.active);
  const empById = new Map<string, Employee>(activeEmps.map((e) => [e.id, e]));

  const getEffectiveCell = (emp: Employee, slot: ScheduleCycleSlot): ScheduleCellData => {
    const saved = schedules[slot.ymKey]?.[emp.id]?.[slot.day];
    if (saved) return saved;
    return {
      status: computeRegimeShiftForDay(emp, slot.year, slot.monthIndex0, slot.day),
    };
  };

  const isWorkStatus = (st: ShiftStatus): boolean => st === 'D' || st === 'N' || st === 'TR';

  for (const emp of activeEmps) {
    let consecutiveWorkDays = 0;

    for (let i = 0; i < slots.length; i++) {
      const slot = slots[i];
      const cell = getEffectiveCell(emp, slot);
      const workingToday = isWorkStatus(cell.status);

      if (workingToday) {
        consecutiveWorkDays++;
      } else {
        consecutiveWorkDays = 0;
      }

      // 1. Excesso de dias consecutivos (> 6 dias sem folga)
      if (consecutiveWorkDays === 7) {
        conflicts.push({
          id: `conf-seq-${emp.id}-${slot.isoDate}`,
          type: 'EXCESSO_DIAS_CONSECUTIVOS',
          severity: 'ALTA',
          employeeId: emp.id,
          employeeName: emp.name,
          unitId: emp.unitId,
          dateIso: slot.isoDate,
          shortDateLabel: slot.shortDateLabel,
          description: `${emp.name} acumula 7 ou mais dias consecutivos de plantão até ${slot.shortDateLabel} sem folga (risco legal 6x1 / fadiga).`,
        });
      }

      // 2. Conflito de Permuta (TR) com colega indisponível ou em sobreposição
      if (cell.status === 'TR' && cell.swapWithEmployeeId) {
        const partner = empById.get(cell.swapWithEmployeeId);
        if (partner) {
          const partnerCell = getEffectiveCell(partner, slot);
          if (
            partnerCell.status === 'AT' ||
            partnerCell.status === 'FA' ||
            partnerCell.status === 'FE'
          ) {
            conflicts.push({
              id: `conf-swap-abs-${emp.id}-${slot.isoDate}`,
              type: 'CONFLITO_PERMUTA',
              severity: 'ALTA',
              employeeId: emp.id,
              employeeName: emp.name,
              unitId: emp.unitId,
              dateIso: slot.isoDate,
              shortDateLabel: slot.shortDateLabel,
              description: `Permuta em ${slot.shortDateLabel} com ${partner.name}, porém o substituto está registrado como ${partnerCell.status} neste dia.`,
            });
          }
        }
      }

      // Verificações entre o dia anterior e o dia atual
      if (i > 0 && workingToday) {
        const prevSlot = slots[i - 1];
        const prevCell = getEffectiveCell(emp, prevSlot);
        const workedYesterday = isWorkStatus(prevCell.status);

        if (workedYesterday) {
          const prevShiftIsNight =
            prevCell.status === 'N' ||
            (prevCell.status === 'TR' && emp.defaultShift === 'Noturno');
          const currShiftIsDay =
            cell.status === 'D' || (cell.status === 'TR' && emp.defaultShift === 'Diurno');

          // Virada direta Noturno -> Diurno (interjornada zero / < 11h)
          if (prevShiftIsNight && currShiftIsDay) {
            conflicts.push({
              id: `conf-inter-${emp.id}-${slot.isoDate}`,
              type: 'INTERJORNADA_CURTA',
              severity: 'ALTA',
              employeeId: emp.id,
              employeeName: emp.name,
              unitId: emp.unitId,
              dateIso: slot.isoDate,
              shortDateLabel: slot.shortDateLabel,
              description: `Sobreposição crítica em ${slot.shortDateLabel}: ${emp.name} sai do Plantão Noturno (${prevSlot.shortDateLabel}) e entra direto no Diurno sem interjornada mínima de 11h.`,
            });
          } else if (emp.regime === '12x36_ODD' || emp.regime === '12x36_EVEN') {
            // Colaborador 12x36 trabalhando dois dias seguidos (dobra de plantão 12h + 12h)
            conflicts.push({
              id: `conf-12x36-${emp.id}-${slot.isoDate}`,
              type: 'DOBRA_12X36',
              severity: 'MEDIA',
              employeeId: emp.id,
              employeeName: emp.name,
              unitId: emp.unitId,
              dateIso: slot.isoDate,
              shortDateLabel: slot.shortDateLabel,
              description: `Plantão consecutivo em regime 12x36 (${prevSlot.shortDateLabel} e ${slot.shortDateLabel}) para ${emp.name} sem intervalo de 36h.`,
            });
          }
        }
      }
    }
  }

  return conflicts;
}

function generateSingleMonthScheduleInternal(
  employees: Employee[],
  existingSchedules: MonthlyScheduleMap,
  year: number,
  monthIndex0: number,
  preserveAbsences = true
): MonthlyScheduleMap {
  const ymKey = getYearMonthKey(year, monthIndex0);
  const daysCount = getDaysInMonth(year, monthIndex0);
  const currentMonthMap = { ...(existingSchedules[ymKey] || {}) };

  for (const emp of employees) {
    if (!emp.active) continue;
    const empExistingDays = { ...(currentMonthMap[emp.id] || {}) };

    for (let day = 1; day <= daysCount; day++) {
      const currentCell = empExistingDays[day];
      const calculatedStatus = computeRegimeShiftForDay(emp, year, monthIndex0, day);

      if (
        preserveAbsences &&
        currentCell &&
        (currentCell.status === 'AT' ||
          currentCell.status === 'FE' ||
          currentCell.status === 'FA' ||
          currentCell.status === 'TR' ||
          currentCell.status !== calculatedStatus ||
          Boolean(currentCell.note) ||
          Boolean(currentCell.extraHours) ||
          Boolean(currentCell.unitOverrideId))
      ) {
        continue;
      }

      empExistingDays[day] = {
        ...(currentCell || {}),
        status: calculatedStatus,
        note: currentCell?.note,
        extraHours: currentCell?.extraHours,
        unitOverrideId: currentCell?.unitOverrideId,
      };
    }

    currentMonthMap[emp.id] = empExistingDays;
  }

  return {
    ...existingSchedules,
    [ymKey]: currentMonthMap,
  };
}

// Gera ou atualiza a escala automática tanto do mês selecionado quanto do mês seguinte (cobrindo o ciclo quinzenal 16 a 15 completo, ex: 16/11 a 30/11 e 01/12 a 15/12)
export function generateAutomaticScheduleForMonth(
  employees: Employee[],
  existingSchedules: MonthlyScheduleMap,
  year: number,
  monthIndex0: number,
  preserveAbsences = true
): MonthlyScheduleMap {
  const afterFirstMonth = generateSingleMonthScheduleInternal(
    employees,
    existingSchedules,
    year,
    monthIndex0,
    preserveAbsences
  );
  const nextYm = getNextYearMonth(year, monthIndex0);
  const afterSecondMonth = generateSingleMonthScheduleInternal(
    employees,
    afterFirstMonth,
    nextYm.year,
    nextYm.monthIndex0,
    preserveAbsences
  );

  return preserveAbsences
    ? reapplyEmployeeHistoryToSchedules(employees, afterSecondMonth)
    : afterSecondMonth;
}

// Aplica um registro de ausência ou folga (Folga, Falta, Atestado, Férias) diretamente nas células da escala
export function applyAbsenceToSchedules(
  schedules: MonthlyScheduleMap,
  employeeId: string,
  startDateIso: string,
  daysCount: number,
  status: ShiftStatus,
  note: string
): MonthlyScheduleMap {
  const updated: MonthlyScheduleMap = { ...schedules };
  const { year, monthIndex0, day } = parseIsoDateParts(startDateIso);
  const startObj = new Date(year, monthIndex0, day);

  for (let i = 0; i < daysCount; i++) {
    const dObj = new Date(startObj);
    dObj.setDate(startObj.getDate() + i);
    const y = dObj.getFullYear();
    const m0 = dObj.getMonth();
    const dNum = dObj.getDate();
    const ymKey = getYearMonthKey(y, m0);

    const monthMap = { ...(updated[ymKey] || {}) };
    const empMap: Record<number, ScheduleCellData> = { ...(monthMap[employeeId] || {}) };

    empMap[dNum] = {
      ...(empMap[dNum] || {}),
      status,
      note: note || empMap[dNum]?.note || 'Marcado na escala',
    };

    monthMap[employeeId] = empMap;
    updated[ymKey] = monthMap;
  }

  return updated;
}

// Cria um anexo SVG em Base64 simulando um Atestado Médico digitalizado para os dados de demonstração
function createDemoMedicalCertificateDataUri(employeeName: string, dateStr: string, cid: string): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="420" viewBox="0 0 600 420">
    <rect width="600" height="420" fill="#ffffff" stroke="#cbd5e1" stroke-width="4" rx="12"/>
    <rect x="24" y="24" width="552" height="64" rx="8" fill="#f0fdfa"/>
    <text x="44" y="55" font-family="sans-serif" font-size="18" font-weight="bold" fill="#0d9488">ATESTADO MÉDICO HOSPITALAR</text>
    <text x="44" y="75" font-family="sans-serif" font-size="12" fill="#475569">Documento Digitalizado · EscalaPro Prontuário</text>
    <text x="44" y="130" font-family="sans-serif" font-size="14" fill="#0f172a">Atesto para os devidos fins trabalhistas que o(a) colaborador(a):</text>
    <text x="44" y="160" font-family="sans-serif" font-size="17" font-weight="bold" fill="#0f172a">${employeeName}</text>
    <text x="44" y="195" font-family="sans-serif" font-size="14" fill="#334155">Necessita de 03 (três) dias de afastamento de suas atividades laborais</text>
    <text x="44" y="220" font-family="sans-serif" font-size="14" fill="#334155">a partir de ${dateStr}, por motivo de tratamento de saúde.</text>
    <rect x="44" y="250" width="220" height="36" rx="6" fill="#fef3c7"/>
    <text x="58" y="273" font-family="monospace" font-size="14" font-weight="bold" fill="#b45309">CID-10: ${cid}</text>
    <line x1="320" y1="345" x2="540" y2="345" stroke="#64748b" stroke-width="1.5"/>
    <text x="355" y="365" font-family="sans-serif" font-size="12" fill="#475569">Dr. Henrique Vasconcelos · CRM 94821</text>
  </svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

// Estado inicial limpo (sem nomes ou unidades de exemplo pré-preenchidos)
export function createBlankInitialState(): EscalaProState {
  return {
    manager: {
      name: '',
      hospitalName: '',
      role: '',
      sectorName: '',
      avatarBase64: '',
      onboardingCompleted: false,
    },
    units: [],
    customRoles: [],
    employees: [],
    schedules: {},
    pushConfig: {
      enabled: false,
      alertUncoveredShift1hBefore: true,
      dailySummaryAt0630: true,
      instantCertificateAlert: true,
      webhookOrVapidKey: '',
    },
    lastUpdated: new Date().toISOString(),
  };
}

// Estado populado de demonstração realista (para testar 100% das telas imediatamente)
export function createDemoEscalaProState(): EscalaProState {
  const now = new Date();
  const year = now.getFullYear();
  const month0 = now.getMonth();
  const todayDay = now.getDate();
  const todayIso = formatIsoDate(year, month0, todayDay);
  const yesterdayDay = Math.max(1, todayDay - 1);
  const yesterdayIso = formatIsoDate(year, month0, yesterdayDay);

  const units: HospitalUnit[] = [
    {
      id: 'unit-central',
      name: 'Farmácia Central',
      shiftMode: '24H',
      minStaffDay: 2,
      minStaffNight: 1,
    },
    {
      id: 'unit-ps',
      name: 'Farmácia Pronto-Socorro',
      shiftMode: '24H',
      minStaffDay: 2,
      minStaffNight: 1,
    },
    {
      id: 'unit-cc',
      name: 'Farmácia Centro Cirúrgico',
      shiftMode: 'DIURNO',
      minStaffDay: 2,
      minStaffNight: 0,
    },
  ];

  const certAttachment = createDemoMedicalCertificateDataUri(
    'Camila Rocha Mendes',
    todayIso,
    'J06.9 - Infecção Aguda VAS'
  );

  const certRecord: AbsenceRecord = {
    id: 'abs-cert-1',
    employeeId: 'emp-4',
    type: 'ATESTADO',
    startDate: todayIso,
    daysCount: 3,
    shift: 'Diurno',
    reason: 'Atestado médico de 3 dias entregue na supervisão.',
    cid: 'J06.9',
    attachmentName: 'atestado_camila_mendes.svg',
    attachmentBase64: certAttachment,
    attachmentMimeType: 'image/svg+xml',
    createdAt: new Date().toISOString(),
  };

  const absenceRecord1: AbsenceRecord = {
    id: 'abs-falta-1',
    employeeId: 'emp-8',
    type: 'FALTA',
    startDate: yesterdayIso,
    daysCount: 1,
    shift: 'Noturno',
    reason: 'Imprevisto no deslocamento interurbano sem cobertura prévia.',
    createdAt: new Date().toISOString(),
  };

  const vacationStartDay = Math.min(20, Math.max(1, todayDay));
  const vacationStartIso = formatIsoDate(year, month0, vacationStartDay);
  const vacationRecord: AbsenceRecord = {
    id: 'abs-ferias-1',
    employeeId: 'emp-12',
    type: 'FERIAS',
    startDate: vacationStartIso,
    daysCount: 7,
    reason: 'Férias regulamentares programadas no calendário anual.',
    createdAt: new Date().toISOString(),
  };

  const employees: Employee[] = [
    {
      id: 'emp-1',
      name: 'Dra. Beatriz Albuquerque',
      registrationNumber: 'CRF-SP 48219',
      role: 'Farmacêutico',
      unitId: 'unit-central',
      defaultShift: 'Diurno',
      workHours: '07:00 às 19:00',
      regime: '12x36_ODD',
      hourBankBalance: 6,
      active: true,
      history: [],
    },
    {
      id: 'emp-2',
      name: 'Dr. Lucas Cavalcanti',
      registrationNumber: 'CRF-SP 51902',
      role: 'Farmacêutico',
      unitId: 'unit-central',
      defaultShift: 'Diurno',
      workHours: '07:00 às 19:00',
      regime: '12x36_EVEN',
      hourBankBalance: 0,
      active: true,
      history: [],
    },
    {
      id: 'emp-3',
      name: 'Rafael Moreira Santos',
      registrationNumber: 'MAT-10492',
      role: 'Auxiliar de Farmácia',
      unitId: 'unit-central',
      defaultShift: 'Diurno',
      workHours: '07:00 às 19:00',
      regime: '12x36_ODD',
      hourBankBalance: 12,
      active: true,
      history: [],
    },
    {
      id: 'emp-4',
      name: 'Camila Rocha Mendes',
      registrationNumber: 'MAT-10518',
      role: 'Auxiliar de Farmácia',
      unitId: 'unit-central',
      defaultShift: 'Diurno',
      workHours: '07:00 às 19:00',
      regime: '12x36_EVEN',
      hourBankBalance: -4,
      active: true,
      history: [certRecord],
    },
    {
      id: 'emp-5',
      name: 'Dr. Gustavo Paiva',
      registrationNumber: 'CRF-SP 39811',
      role: 'Farmacêutico',
      unitId: 'unit-central',
      defaultShift: 'Noturno',
      workHours: '19:00 às 07:00',
      regime: '12x36_ODD',
      hourBankBalance: 4,
      active: true,
      history: [],
    },
    {
      id: 'emp-6',
      name: 'Patrícia Lima Nogueira',
      registrationNumber: 'MAT-10890',
      role: 'Auxiliar de Farmácia',
      unitId: 'unit-central',
      defaultShift: 'Noturno',
      workHours: '19:00 às 07:00',
      regime: '12x36_EVEN',
      hourBankBalance: 8,
      active: true,
      history: [],
    },
    {
      id: 'emp-7',
      name: 'Dra. Juliana Monteiro',
      registrationNumber: 'CRF-SP 60123',
      role: 'Farmacêutico',
      unitId: 'unit-ps',
      defaultShift: 'Diurno',
      workHours: '07:00 às 19:00',
      regime: '12x36_ODD',
      hourBankBalance: 2,
      active: true,
      history: [],
    },
    {
      id: 'emp-8',
      name: 'Diego Ferreira Costa',
      registrationNumber: 'MAT-11024',
      role: 'Auxiliar de Farmácia',
      unitId: 'unit-ps',
      defaultShift: 'Noturno',
      workHours: '19:00 às 07:00',
      regime: '12x36_ODD',
      hourBankBalance: -12,
      active: true,
      history: [absenceRecord1],
    },
    {
      id: 'emp-9',
      name: 'Larissa Teixeira Alves',
      registrationNumber: 'MAT-11290',
      role: 'Auxiliar de Farmácia',
      unitId: 'unit-ps',
      defaultShift: 'Diurno',
      workHours: '07:00 às 19:00',
      regime: '5x2',
      hourBankBalance: 0,
      active: true,
      history: [],
    },
    {
      id: 'emp-10',
      name: 'Bruno Henrique Dias',
      registrationNumber: 'MAT-11402',
      role: 'Auxiliar de Farmácia',
      unitId: 'unit-ps',
      defaultShift: 'Noturno',
      workHours: '19:00 às 07:00',
      regime: '12x36_EVEN',
      hourBankBalance: 6,
      active: true,
      history: [],
    },
    {
      id: 'emp-11',
      name: 'Dra. Renata Silveira',
      registrationNumber: 'CRF-SP 44109',
      role: 'Farmacêutico',
      unitId: 'unit-cc',
      defaultShift: 'Diurno',
      workHours: '08:00 às 17:00',
      regime: '5x2',
      hourBankBalance: 10,
      active: true,
      history: [],
    },
    {
      id: 'emp-12',
      name: 'Thiago Ribeiro Gomes',
      registrationNumber: 'MAT-11805',
      role: 'Auxiliar de Farmácia',
      unitId: 'unit-cc',
      defaultShift: 'Diurno',
      workHours: '07:00 às 19:00',
      regime: '6x1',
      hourBankBalance: 0,
      active: true,
      history: [vacationRecord],
    },
  ];

  let schedules: MonthlyScheduleMap = {};
  schedules = generateAutomaticScheduleForMonth(employees, schedules, year, month0, false);

  // Aplica o atestado de 3 dias da Camila
  schedules = applyAbsenceToSchedules(
    schedules,
    'emp-4',
    todayIso,
    3,
    'AT',
    'Atestado Médico (CID J06.9) - 3 dias'
  );

  // Aplica a falta do Diego ontem
  schedules = applyAbsenceToSchedules(
    schedules,
    'emp-8',
    yesterdayIso,
    1,
    'FA',
    'Falta injustificada no plantão noturno'
  );

  // Aplica as férias do Thiago
  schedules = applyAbsenceToSchedules(
    schedules,
    'emp-12',
    vacationStartIso,
    7,
    'FE',
    'Férias regulamentares'
  );

  return {
    manager: {
      name: 'Dr. Emerson Pereira',
      hospitalName: 'Hospital Santa Clara — Rede Integrada',
      role: 'Supervisor de Farmácia',
      sectorName: 'Farmácia',
      avatarBase64: '',
      onboardingCompleted: true,
    },
    units,
    customRoles: [],
    employees,
    schedules,
    pushConfig: {
      enabled: true,
      alertUncoveredShift1hBefore: true,
      dailySummaryAt0630: true,
      instantCertificateAlert: true,
      webhookOrVapidKey: '',
    },
    lastUpdated: new Date().toISOString(),
  };
}

function simpleHashPassword(password: string): string {
  let h = 2166136261;
  const str = `escalapro_salt_${password}`;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16);
}

export function hasCompletedManagerProfile(
  manager?: Partial<EscalaProState['manager']> | null,
  units?: HospitalUnit[] | null
): boolean {
  if (!manager) return false;
  const name = String(manager.name || '').trim();
  const hospital = String(manager.hospitalName || '').trim();
  const role = String(manager.role || '').trim();
  const sector = String(manager.sectorName || '').trim();
  const isGenericHospital =
    !hospital || hospital === 'Instituição' || hospital === 'Hospital / Instituição';
  const validUnits = Array.isArray(units)
    ? units.filter((u) => u && String(u.name || '').trim().length > 0)
    : [];

  if (manager.onboardingCompleted) {
    return Boolean(name || !isGenericHospital || validUnits.length > 0);
  }
  return Boolean(name && !isGenericHospital && (role || sector) && validUnits.length > 0);
}

export const storageService = {
  loadState(): EscalaProState {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) {
        return createBlankInitialState();
      }
      const parsed = JSON.parse(raw) as EscalaProState;
      if (!parsed || typeof parsed !== 'object' || !parsed.manager) {
        return createBlankInitialState();
      }
      return deduplicateEscalaProState(parsed);
    } catch (e) {
      console.error('Erro ao carregar estado do localStorage:', e);
      return createBlankInitialState();
    }
  },

  saveState(state: EscalaProState): void {
    try {
      const deduped = deduplicateEscalaProState(state);
      const updated: EscalaProState = {
        ...deduped,
        lastUpdated: deduped.lastUpdated || new Date().toISOString(),
      };
      localStorage.setItem(STORAGE_KEY, JSON.stringify(updated));
    } catch (e) {
      console.error('Erro ao salvar estado no localStorage:', e);
    }
  },

  peekLocalStateForUser(userId: string): EscalaProState | null {
    try {
      const userKey = `${USER_STATE_PREFIX}${userId}`;
      const raw = localStorage.getItem(userKey);
      if (!raw) return null;
      const parsed = JSON.parse(raw) as EscalaProState;
      if (!parsed || typeof parsed !== 'object' || !parsed.manager) {
        return null;
      }
      return deduplicateEscalaProState(parsed);
    } catch {
      return null;
    }
  },

  loadStateForUser(user: UserAccount): EscalaProState {
    try {
      const existingLocal = this.peekLocalStateForUser(user.uid);
      if (existingLocal) {
        return existingLocal;
      }

      // Cria estado inicial em memória (sem gravar placeholder vazio antes de consultar a nuvem)
      // Usa timestamp 0 para nunca vencer estados já salvos na nuvem em outros dispositivos
      const initial = createBlankInitialState();
      const userUnits =
        user.units && user.units.length > 0
          ? user.units
          : [];
      const hasCompleteSetup = Boolean(
        user.name &&
          user.hospitalName &&
          user.sectorName &&
          user.role &&
          userUnits.length > 0
      );

      const initializedState = deduplicateEscalaProState({
        ...initial,
        manager: {
          ...initial.manager,
          name: user.name || '',
          hospitalName: user.hospitalName || '',
          role: user.role || '',
          sectorName: user.sectorName || '',
          onboardingCompleted: hasCompleteSetup,
        },
        units: userUnits,
        lastUpdated: new Date(0).toISOString(),
      });
      if (hasCompleteSetup) {
        localStorage.setItem(`${USER_STATE_PREFIX}${user.uid}`, JSON.stringify(initializedState));
      }
      return initializedState;
    } catch (e) {
      console.error('Erro ao carregar estado do usuário:', e);
      return createBlankInitialState();
    }
  },

  saveStateForUser(userId: string, state: EscalaProState): void {
    try {
      const deduped = deduplicateEscalaProState(state);
      const updated: EscalaProState = {
        ...deduped,
        lastUpdated: deduped.lastUpdated || new Date().toISOString(),
      };
      localStorage.setItem(`${USER_STATE_PREFIX}${userId}`, JSON.stringify(updated));
    } catch (e) {
      console.error('Erro ao salvar estado do usuário:', e);
    }
  },

  listRegisteredAccounts(): LocalRegisteredAccount[] {
    try {
      const raw = localStorage.getItem(ACCOUNTS_LIST_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      // Garante zero contas duplicadas com o mesmo e-mail (prioriza contas Firebase)
      const byEmail = new Map<string, LocalRegisteredAccount>();
      for (const acc of parsed as LocalRegisteredAccount[]) {
        if (!acc || !acc.email) continue;
        const emailKey = acc.email.trim().toLowerCase();
        const prev = byEmail.get(emailKey);
        if (!prev || (!prev.authMode?.startsWith('firebase') && acc.authMode?.startsWith('firebase'))) {
          byEmail.set(emailKey, acc);
        }
      }
      return Array.from(byEmail.values());
    } catch {
      return [];
    }
  },

  saveRegisteredAccountMetadata(account: UserAccount): void {
    try {
      const cleanEmail = (account.email || '').trim().toLowerCase();
      const accounts = this.listRegisteredAccounts().filter(
        (a) => a.uid !== account.uid && a.email.trim().toLowerCase() !== cleanEmail
      );
      accounts.unshift({
        ...account,
        email: cleanEmail || account.email,
        passwordHash: '',
      });
      localStorage.setItem(ACCOUNTS_LIST_KEY, JSON.stringify(accounts));
    } catch (e) {
      console.error('Erro ao atualizar metadados da conta:', e);
    }
  },

  findLegacyLocalAccountByEmail(email: string, password: string): LocalRegisteredAccount | null {
    const cleanEmail = email.trim().toLowerCase();
    const accounts = this.listRegisteredAccounts();
    const found = accounts.find(
      (a) =>
        a.email.toLowerCase() === cleanEmail &&
        a.authMode === 'account-credentials' &&
        a.uid.startsWith('usr_')
    );
    if (!found) return null;
    if (found.passwordHash && found.passwordHash !== simpleHashPassword(password)) {
      return null;
    }
    return found;
  },

  /**
   * Procura dados salvos localmente em outra chave de conta no mesmo aparelho (ex: conta local usr_... anterior)
   * para evitar que o usuário precise configurar tudo de novo ou perca colaboradores ao unificar na nuvem.
   */
  findOrphanedLocalWorkspace(targetUid: string): { storageKey: string; state: EscalaProState } | null {
    try {
      let best: { storageKey: string; state: EscalaProState; score: number } | null = null;
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (!key || !key.startsWith(USER_STATE_PREFIX)) continue;
        const uidFromKey = key.slice(USER_STATE_PREFIX.length);
        if (uidFromKey === targetUid) continue;
        const raw = localStorage.getItem(key);
        if (!raw) continue;
        const parsed = JSON.parse(raw) as EscalaProState;
        if (!parsed || !parsed.manager) continue;
        const empCount = Array.isArray(parsed.employees) ? parsed.employees.length : 0;
        const unitCount = Array.isArray(parsed.units) ? parsed.units.length : 0;
        if (!parsed.manager.onboardingCompleted && empCount === 0) continue;
        const score = empCount * 100 + unitCount * 10 + (parsed.manager.onboardingCompleted ? 5 : 0);
        if (!best || score > best.score) {
          best = { storageKey: key, state: parsed, score };
        }
      }
      return best ? { storageKey: best.storageKey, state: best.state } : null;
    } catch {
      return null;
    }
  },

  removeLocalAccountRecord(uid: string): void {
    try {
      const filtered = this.listRegisteredAccounts().filter((a) => a.uid !== uid);
      localStorage.setItem(ACCOUNTS_LIST_KEY, JSON.stringify(filtered));
    } catch (e) {
      console.error('Erro ao remover registro local migrado:', e);
    }
  },

  registerNewAccount(params: {
    name: string;
    email: string;
    password: string;
    hospitalName: string;
    sectorName: string;
    role: string;
    units: HospitalUnit[];
  }): UserAccount {
    const cleanEmail = params.email.trim().toLowerCase();
    if (!cleanEmail || !params.password) {
      throw new Error('Informe um e-mail e uma senha válidos.');
    }

    const accounts = this.listRegisteredAccounts();
    const existing = accounts.find((a) => a.email.toLowerCase() === cleanEmail);
    if (existing) {
      throw new Error('Já existe um usuário cadastrado com este e-mail. Use a aba "Entrar".');
    }

    const uid = `usr_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
    const newAccount: LocalRegisteredAccount = {
      uid,
      name: params.name.trim(),
      email: cleanEmail,
      authMode: 'account-credentials',
      hospitalName: params.hospitalName.trim(),
      sectorName: params.sectorName.trim(),
      role: params.role.trim(),
      units: params.units,
      passwordHash: simpleHashPassword(params.password),
      createdAt: new Date().toISOString(),
    };

    accounts.push(newAccount);
    localStorage.setItem(ACCOUNTS_LIST_KEY, JSON.stringify(accounts));

    const { passwordHash: _, ...publicAccount } = newAccount;
    this.setActiveSessionAccount(publicAccount);
    return publicAccount;
  },

  loginWithCredentials(email: string, password: string): UserAccount {
    const cleanEmail = email.trim().toLowerCase();
    const accounts = this.listRegisteredAccounts();
    const found = accounts.find((a) => a.email.toLowerCase() === cleanEmail);
    if (!found) {
      throw new Error('E-mail não encontrado. Cadastre sua conta primeiro.');
    }
    if (found.passwordHash && found.passwordHash !== simpleHashPassword(password)) {
      throw new Error('Senha incorreta. Tente novamente.');
    }
    const { passwordHash: _, ...publicAccount } = found;
    this.setActiveSessionAccount(publicAccount);
    return publicAccount;
  },

  getActiveSessionAccount(): UserAccount | null {
    try {
      const raw = localStorage.getItem(ACTIVE_SESSION_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw) as UserAccount;
      if (!parsed || !parsed.uid) return null;
      return parsed;
    } catch {
      return null;
    }
  },

  setActiveSessionAccount(account: UserAccount | null): void {
    try {
      if (!account) {
        localStorage.removeItem(ACTIVE_SESSION_KEY);
      } else {
        localStorage.setItem(ACTIVE_SESSION_KEY, JSON.stringify(account));
      }
    } catch (e) {
      console.error('Erro ao salvar sessão ativa:', e);
    }
  },

  deleteUserAccountCompletely(uid: string, email?: string): EscalaProState {
    try {
      const cleanEmail = (email || '').trim().toLowerCase();
      const accounts = this.listRegisteredAccounts().filter(
        (a) =>
          a.uid !== uid &&
          (!cleanEmail || a.email.trim().toLowerCase() !== cleanEmail)
      );
      localStorage.setItem(ACCOUNTS_LIST_KEY, JSON.stringify(accounts));
      localStorage.removeItem(`${USER_STATE_PREFIX}${uid}`);
      localStorage.removeItem(ACTIVE_SESSION_KEY);
      localStorage.removeItem(STORAGE_KEY);

      // Remove também qualquer chave local órfã associada ao mesmo usuário
      const keysToRemove: string[] = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && k.startsWith(USER_STATE_PREFIX)) {
          keysToRemove.push(k);
        }
      }
      for (const k of keysToRemove) {
        localStorage.removeItem(k);
      }
    } catch (e) {
      console.error('Erro ao apagar dados locais da conta:', e);
    }
    return createBlankInitialState();
  },

  exportBackupJson(state: EscalaProState): void {
    const dataStr = JSON.stringify(state, null, 2);
    const blob = new Blob([dataStr], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    const dateTag = new Date().toISOString().slice(0, 10);
    link.href = url;
    link.download = `escalapro-backup-${dateTag}.json`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  },

  validateAndParseBackupJson(rawJson: string): EscalaProState {
    const parsed = JSON.parse(rawJson) as EscalaProState;
    if (!parsed.manager || !Array.isArray(parsed.units) || !Array.isArray(parsed.employees)) {
      throw new Error('Arquivo JSON inválido ou incompatível com a estrutura do EscalaPro.');
    }
    return parsed;
  },
};
