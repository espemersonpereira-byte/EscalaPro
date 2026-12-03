export type PageId =
  | 'inicio'
  | 'escala'
  | 'colaboradores'
  | 'setores'
  | 'banco_horas'
  | 'importar'
  | 'administracao'
  | 'configuracoes';

export type ShiftStatus = 'D' | 'N' | 'F' | 'BH' | 'AT' | 'FA' | 'FE' | 'TR';

export type ScheduleRegime = '12x36_ODD' | '12x36_EVEN' | '5x2' | '6x1';

export type UnitShiftMode = 'DIURNO' | 'NOTURNO' | '24H' | 'SEG_SEX';

export const UNIT_SHIFT_MODE_LABELS: Record<UnitShiftMode, string> = {
  '24H': '24h (Diurno + Noturno)',
  DIURNO: 'Apenas Diurno (Todos os dias)',
  SEG_SEX: 'Segunda a Sexta (5x2)',
  NOTURNO: 'Apenas Noturno',
};

export function getUnitOperationForDate(
  unit: { shiftMode: UnitShiftMode; minStaffDay: number; minStaffNight: number },
  year: number,
  monthIndex0: number,
  day: number
): {
  operatesDay: boolean;
  operatesNight: boolean;
  dayNeeded: number;
  nightNeeded: number;
  isWeekendClosed: boolean;
} {
  const dow = new Date(year, monthIndex0, day).getDay();
  const isWeekend = dow === 0 || dow === 6;

  if (unit.shiftMode === 'SEG_SEX') {
    if (isWeekend) {
      return {
        operatesDay: false,
        operatesNight: false,
        dayNeeded: 0,
        nightNeeded: 0,
        isWeekendClosed: true,
      };
    }
    return {
      operatesDay: true,
      operatesNight: false,
      dayNeeded: unit.minStaffDay,
      nightNeeded: 0,
      isWeekendClosed: false,
    };
  }

  const operatesDay = unit.shiftMode !== 'NOTURNO';
  const operatesNight = unit.shiftMode !== 'DIURNO';
  return {
    operatesDay,
    operatesNight,
    dayNeeded: operatesDay ? unit.minStaffDay : 0,
    nightNeeded: operatesNight ? unit.minStaffNight : 0,
    isWeekendClosed: false,
  };
}

export type AccessRole = 'ADMINISTRADOR' | 'LIDER' | 'COLABORADOR';

export const ACCESS_ROLE_LABELS: Record<AccessRole, string> = {
  ADMINISTRADOR: 'Administrador Hospitalar (Acesso Total)',
  LIDER: 'Líder / Supervisor de Setor (Setores Autorizados)',
  COLABORADOR: 'Colaborador / Plantonista (Própria Escala e Prontuário)',
};

export interface TeamAccessMember {
  id: string;
  name: string;
  email: string;
  accessRole: AccessRole;
  allowedUnitIds: string[]; // Setores sob responsabilidade do Líder
  linkedEmployeeId?: string; // Vínculo com o cadastro do Colaborador
  active: boolean;
  createdAt: string;
}

export interface AccessControlConfig {
  activeViewRole: AccessRole;
  activeLeaderUnitIds: string[];
  activeCollaboratorEmployeeId?: string;
  teamMembers: TeamAccessMember[];
}

export interface ScheduleAuditLogEntry {
  id: string;
  timestamp: string;
  responsibleName: string;
  responsibleRole: AccessRole;
  actionType:
    | 'EDICAO_CELULA'
    | 'PERMUTA'
    | 'ATESTADO'
    | 'FALTA'
    | 'FOLGA'
    | 'BANCO_HORAS'
    | 'HORA_EXTRA'
    | 'DECLARACAO_HORAS'
    | 'FERIAS'
    | 'IMPORTACAO_ESCALA'
    | 'GERACAO_AUTOMATICA'
    | 'CADASTRO_COLABORADOR'
    | 'CONFIGURACAO';
  employeeId?: string;
  employeeName?: string;
  unitId?: string;
  unitName?: string;
  targetDate?: string;
  previousStatus?: ShiftStatus;
  newStatus?: ShiftStatus;
  details: string;
}

export interface HospitalUnit {
  id: string;
  name: string;
  shiftMode: UnitShiftMode;
  minStaffDay: number;
  minStaffNight: number;
}

export interface ManagerProfile {
  name: string;
  hospitalName: string;
  role: string;
  sectorName: string;
  avatarBase64: string;
  onboardingCompleted: boolean;
}

export interface UserAccount {
  uid: string;
  name: string;
  email: string;
  photoURL?: string;
  authMode: 'firebase-google' | 'firebase-email' | 'account-credentials';
  emailVerified?: boolean;
  hospitalName?: string;
  sectorName?: string;
  role?: string;
  accessRole?: AccessRole;
  units?: HospitalUnit[];
  createdAt: string;
}

export interface LocalRegisteredAccount extends UserAccount {
  passwordHash: string;
}

export type TimeTrackingSubType =
  | 'FICOU_MAIS_TARDE'
  | 'ENTROU_MAIS_TARDE_DECLARACAO'
  | 'SAIU_MAIS_CEDO_DECLARACAO'
  | 'ATRASO_DESCONTO_BH'
  | 'SAIDA_ANTECIPADA_BH'
  | 'HORA_EXTRA_DOBRA'
  | 'FOLGA_BH';

export interface AbsenceRecord {
  id: string;
  employeeId: string;
  type:
    | 'FOLGA'
    | 'FALTA'
    | 'ATESTADO'
    | 'FERIAS'
    | 'TROCA'
    | 'HORA_EXTRA'
    | 'DECLARACAO_HORAS'
    | 'BANCO_HORAS';
  startDate: string; // YYYY-MM-DD
  endDate?: string; // YYYY-MM-DD
  nextShiftDate?: string; // YYYY-MM-DD (próximo plantão calculado mediante a escala)
  daysCount: number;
  shift?: 'Diurno' | 'Noturno';
  reason: string;
  cid?: string;
  attachmentName?: string;
  attachmentBase64?: string;
  attachmentMimeType?: string;
  swapPartnerId?: string;
  swapPartnerName?: string;
  swapReturnDate?: string;
  extraHours?: number;
  timeTrackingSubType?: TimeTrackingSubType;
  plannedStartTime?: string; // ex: "07:00"
  plannedEndTime?: string; // ex: "19:00"
  actualStartTime?: string; // ex: "09:30"
  actualEndTime?: string; // ex: "20:30"
  declarationDelivered?: boolean; // true = entregou declaração de horas, false = pendente
  hoursDuration?: number; // quantidade de horas do evento (mesmo quando abonado = 0 no BH)
  abonedHours?: number; // quantidade de horas abonadas via declaração de horas
  registeredBy?: string; // Nome do responsável pelo lançamento
  registeredByRole?: AccessRole; // Perfil do responsável pelo lançamento
  createdAt: string;
}

export interface LeaveCalculationSummary {
  startDateIso: string;
  startDateFormatted: string;
  endDateIso: string;
  endDateFormatted: string;
  returnAvailableDateIso: string;
  returnAvailableDateFormatted: string;
  nextShiftDateIso: string;
  nextShiftDateFormatted: string;
  nextShiftCode: ShiftStatus;
  nextShiftLabel: string;
  daysCount: number;
  affectedWorkShiftsCount: number;
  coveredDaysDetails: {
    iso: string;
    shortDate: string;
    weekday: string;
    originalStatus: ShiftStatus;
  }[];
}

export interface Employee {
  id: string;
  name: string;
  registrationNumber: string; // COREN / CRF / CRM / Matrícula
  role: string;
  unitId: string;
  defaultShift: 'Diurno' | 'Noturno';
  workHours: string; // ex: "07:00 às 19:00"
  regime: ScheduleRegime;
  hourBankBalance: number; // em horas, ex: +12 ou -6
  phone?: string; // Telefone / WhatsApp do profissional
  email?: string; // E-mail profissional / corporativo
  admissionDate?: string; // Data de admissão (YYYY-MM-DD)
  sectorNotes?: string; // Observações clínicas/operacionais do prontuário
  avatarBase64?: string;
  active: boolean;
  history: AbsenceRecord[];
}

export interface ScheduleCellData {
  status: ShiftStatus;
  note?: string;
  swapWithEmployeeId?: string;
  swapWithEmployeeName?: string;
  swapReturnDate?: string;
  extraHours?: number;
  unitOverrideId?: string;
  timeTrackingSubType?: TimeTrackingSubType;
  plannedStartTime?: string;
  plannedEndTime?: string;
  actualStartTime?: string;
  actualEndTime?: string;
  declarationDelivered?: boolean;
  abonedHours?: number;
  updatedBy?: string;
  updatedAt?: string;
}

// Mapa: "YYYY-MM" -> employeeId -> dayNumber (1..31) -> ScheduleCellData
export type MonthlyScheduleMap = Record<string, Record<string, Record<number, ScheduleCellData>>>;

export interface PushNotificationConfig {
  enabled: boolean;
  alertUncoveredShift1hBefore: boolean;
  dailySummaryAt0630: boolean;
  instantCertificateAlert: boolean;
  webhookOrVapidKey: string;
}

export interface EscalaProState {
  manager: ManagerProfile;
  units: HospitalUnit[];
  customRoles: string[];
  employees: Employee[];
  schedules: MonthlyScheduleMap;
  pushConfig: PushNotificationConfig;
  accessControl?: AccessControlConfig;
  auditLogs?: ScheduleAuditLogEntry[];
  lastUpdated: string;
}

export interface NavigationContext {
  activePage: PageId;
  collaboratorStatusFilter: 'TODOS' | 'ATIVOS' | 'EM_ATESTADO' | 'COM_FALTAS' | 'FERIAS';
  selectedUnitFilter: string; // 'TODAS' ou unitId
  selectedShiftFilter: 'TODOS' | 'Diurno' | 'Noturno';
  selectedRoleFilter: string; // 'TODAS' ou role
  onlyUncoveredDaysInSchedule: boolean;
  selectedEmployeeId: string | null;
  highlightAbsencesReport: boolean;
}

export type SchedulePeriodViewMode =
  | 'CYCLE_16_15_FULL'
  | 'FORTNIGHT_16_END'
  | 'FORTNIGHT_01_15'
  | 'CALENDAR_MONTH';

export interface ScheduleCycleSlot {
  year: number;
  monthIndex0: number;
  day: number;
  ymKey: string;
  isoDate: string;
  shortDateLabel: string; // ex: "16/11", "01/12"
  fortnightPart: 1 | 2; // 1 = 2ª quinzena do mês inicial (16..fim), 2 = 1ª quinzena do mês seguinte (01..15)
}

export interface ExtractedPdfEmployee {
  name: string;
  roleHint: string;
  unitHint: string;
  shiftHint: 'Diurno' | 'Noturno';
  workHoursHint: string;
  scheduleRegimeHint: ScheduleRegime;
  registrationNumber?: string;
  notes?: string;
  dayShiftsHint?: Record<string, ShiftStatus>;
}

export interface ExtractedHourBankEntry {
  name: string;
  hoursBalance: number;
  formattedOriginal?: string;
  unitHint?: string;
  roleHint?: string;
  registrationNumber?: string;
  notes?: string;
}

export interface ExtractedScheduleRow {
  name: string;
  roleHint?: string;
  unitHint?: string;
  shiftHint?: 'Diurno' | 'Noturno';
  workHoursHint?: string;
  scheduleRegimeHint?: ScheduleRegime;
  registrationNumber?: string;
  notes?: string;
  /** Mapa de chave do slot (ex: "16/11", "01/12", "2026-11-16", "1:16", "2:1" ou "16") para ShiftStatus */
  dayShifts: Record<string, ShiftStatus>;
}

export const PRE_REGISTERED_MANAGER_ROLES: string[] = [
  'Supervisor de Farmácia',
  'Supervisor de Almoxarifado e Recebimento',
  'Supervisor de Enfermagem',
  'Coordenador Médico',
  'Líder de Recepção',
  'Encarregado de Higienização',
  'Coordenador de Diagnóstico',
  'Coordenador de Fisioterapia',
];

export const PRE_REGISTERED_SECTORS: string[] = [
  'Farmácia',
  'Almoxarifado',
  'Recebimento',
  'Enfermagem',
  'Medicina',
  'Radiologia',
  'Recepção',
  'Higienização',
  'Fisioterapia',
  'Nutrição',
  'Laboratório',
];

export const NATIVE_HOSPITAL_ROLES: string[] = [
  'Farmacêutico',
  'Auxiliar de Farmácia',
  'Auxiliar de Almoxarifado',
  'Auxiliar de Recebimento',
  'Jovem Aprendiz',
  'Enfermeiro',
  'Técnico de Enfermagem',
  'Auxiliar de Enfermagem',
  'Médico',
  'Maqueiro',
  'Técnico de Radiologia',
  'Biomédico',
  'Fisioterapeuta',
  'Recepcionista',
  'Auxiliar Administrativo',
  'Auxiliar de Higienização',
];

export const WORK_HOURS_PRESETS: string[] = [
  '07:00 às 19:00',
  '19:00 às 07:00',
  '08:00 às 17:00',
  '08:00 às 18:00',
  '07:00 às 13:00',
  '13:00 às 19:00',
  '08:00 às 12:00',
  '13:00 às 17:00',
  '08:00 às 14:00',
  '06:00 às 14:20',
  '14:00 às 22:20',
];

export const REGIME_LABELS: Record<ScheduleRegime, string> = {
  '12x36_ODD': '12x36 Dias Ímpares',
  '12x36_EVEN': '12x36 Dias Pares',
  '5x2': '5x2 Segunda a Sexta',
  '6x1': '6x1 Escala Semanal',
};

export const SHIFT_STATUS_META: Record<
  ShiftStatus,
  {
    code: ShiftStatus;
    label: string;
    shortLabel: string;
    bgClass: string;
    textClass: string;
    borderClass: string;
  }
> = {
  D: {
    code: 'D',
    label: 'Plantão Diurno',
    shortLabel: 'Diurno',
    bgClass: 'bg-amber-50 border border-amber-200',
    textClass: 'text-amber-700',
    borderClass: 'border-amber-200',
  },
  N: {
    code: 'N',
    label: 'Plantão Noturno',
    shortLabel: 'Noturno',
    bgClass: 'bg-indigo-50 border border-indigo-200',
    textClass: 'text-indigo-700',
    borderClass: 'border-indigo-200',
  },
  F: {
    code: 'F',
    label: 'Folga Escala',
    shortLabel: 'Folga',
    bgClass: 'bg-slate-100 border border-slate-200',
    textClass: 'text-slate-600',
    borderClass: 'border-slate-200',
  },
  BH: {
    code: 'BH',
    label: 'Banco de Horas (Folga BH)',
    shortLabel: 'Banco Horas',
    bgClass: 'bg-teal-50 border border-teal-200',
    textClass: 'text-teal-700',
    borderClass: 'border-teal-200',
  },
  AT: {
    code: 'AT',
    label: 'Atestado Médico',
    shortLabel: 'Atestado',
    bgClass: 'bg-sky-50 border border-sky-200',
    textClass: 'text-sky-700',
    borderClass: 'border-sky-200',
  },
  FA: {
    code: 'FA',
    label: 'Falta Registrada',
    shortLabel: 'Falta',
    bgClass: 'bg-rose-50 border border-rose-200',
    textClass: 'text-rose-700',
    borderClass: 'border-rose-200',
  },
  FE: {
    code: 'FE',
    label: 'Férias Programadas',
    shortLabel: 'Férias',
    bgClass: 'bg-sky-50 border border-sky-200',
    textClass: 'text-sky-700',
    borderClass: 'border-sky-200',
  },
  TR: {
    code: 'TR',
    label: 'Troca / Permuta',
    shortLabel: 'Permuta',
    bgClass: 'bg-violet-50 border border-violet-200',
    textClass: 'text-violet-700',
    borderClass: 'border-violet-200',
  },
};
