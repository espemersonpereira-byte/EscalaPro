import React, { useState } from 'react';
import {
  AbsenceRecord,
  Employee,
  EscalaProState,
  HospitalUnit,
  NATIVE_HOSPITAL_ROLES,
  REGIME_LABELS,
  ScheduleRegime,
  UnitShiftMode,
  WORK_HOURS_PRESETS,
} from '../types';
import {
  buildFortnightCycleSlots,
  calculateLeaveAndNextShift,
  computeRegimeShiftForDay,
  expandIsoDateRange,
  formatDateWithWeekdayPtBr,
  formatDecimalHoursPtBr,
  formatHourBankBalance,
  formatIsoDate,
  getEmployeeShiftDurationHours,
  getYearMonthKey,
  parseIsoDateParts,
} from '../services/storageService';
import {
  Calendar,
  Camera,
  Check,
  Clock,
  Download,
  Eye,
  FileText,
  FileWarning,
  Minus,
  Paperclip,
  Plane,
  Plus,
  Save,
  Trash2,
  UserX,
  X,
} from 'lucide-react';

interface EmployeeModalProps {
  state: EscalaProState;
  employee: Employee | null; // null = Novo Colaborador
  initialUnitId?: string | null;
  onClose: () => void;
  onSaveEmployee: (
    emp: Employee,
    newCustomRole?: string,
    newUnitToCreate?: HospitalUnit
  ) => void;
  onDeleteEmployee?: (employeeId: string) => void;
  onRegisterAbsenceOrLeave: (
    employeeId: string,
    record: AbsenceRecord,
    statusToApply: 'F' | 'FA' | 'AT' | 'FE' | 'BH',
    hourBankDelta?: number
  ) => void;
}

export const EmployeeModal: React.FC<EmployeeModalProps> = ({
  state,
  employee,
  initialUnitId,
  onClose,
  onSaveEmployee,
  onDeleteEmployee,
  onRegisterAbsenceOrLeave,
}) => {
  const isNew = !employee;
  const now = new Date();
  const todayIso = formatIsoDate(now.getFullYear(), now.getMonth(), now.getDate());

  const allRoles = Array.from(new Set([...NATIVE_HOSPITAL_ROLES, ...state.customRoles]));
  const hasAlmoxarifadoUnit = state.units.some(
    (u) => u.name.trim().toLowerCase() === 'almoxarifado'
  );
  const hasRecebimentoUnit = state.units.some(
    (u) => u.name.trim().toLowerCase() === 'recebimento'
  );

  const [activeSubModal, setActiveSubModal] = useState<
    'NONE' | 'FOLGA' | 'FALTA' | 'ATESTADO' | 'FERIAS' | 'BH' | 'PREVIEW_ANEXO'
  >('NONE');

  // Dados cadastrais editáveis (sem valores de exemplo pré-preenchidos para novos cadastros)
  const [name, setName] = useState(employee?.name || '');
  const [registrationNumber, setRegistrationNumber] = useState(
    employee?.registrationNumber || ''
  );
  const [role, setRole] = useState(employee?.role || '');
  const [customRoleInput, setCustomRoleInput] = useState('');
  const [unitId, setUnitId] = useState(
    employee?.unitId || initialUnitId || state.units[0]?.id || ''
  );
  const [newUnitNameInput, setNewUnitNameInput] = useState('');
  const initialUnitObj = state.units.find(
    (u) => u.id === (employee?.unitId || initialUnitId || state.units[0]?.id)
  );
  const [newUnitShiftMode, setNewUnitShiftMode] = useState<UnitShiftMode>(
    initialUnitObj?.shiftMode || '24H'
  );
  const [defaultShift, setDefaultShift] = useState<'Diurno' | 'Noturno'>(
    employee?.defaultShift || 'Diurno'
  );
  const [workHours, setWorkHours] = useState(
    employee?.workHours || WORK_HOURS_PRESETS[0]
  );
  const [regime, setRegime] = useState<ScheduleRegime>(
    employee?.regime || '12x36_ODD'
  );
  const [hourBankBalance, setHourBankBalance] = useState<number>(
    employee?.hourBankBalance ?? 0
  );
  const [avatarBase64, setAvatarBase64] = useState<string>(
    employee?.avatarBase64 || ''
  );
  const [phone, setPhone] = useState<string>(employee?.phone || '');
  const [email, setEmail] = useState<string>(employee?.email || '');
  const [admissionDate, setAdmissionDate] = useState<string>(employee?.admissionDate || '');
  const [sectorNotes, setSectorNotes] = useState<string>(employee?.sectorNotes || '');

  // Estado para Marcar Folga
  const [folgaDate, setFolgaDate] = useState(todayIso);
  const [folgaDays, setFolgaDays] = useState<number>(1);
  const [folgaReason, setFolgaReason] = useState('');

  // Estado para Marcar BH (Banco de Horas do Dia / Meio Período / Personalizado)
  const fullShiftHours = employee ? getEmployeeShiftDurationHours(employee) : 12;
  const [bhDate, setBhDate] = useState(todayIso);
  const [bhDays, setBhDays] = useState<number>(1);
  const [bhPeriodMode, setBhPeriodMode] = useState<'DIA_TODO' | 'MEIO_PERIODO' | 'PERSONALIZADO'>(
    'DIA_TODO'
  );
  const [bhHoursPerDay, setBhHoursPerDay] = useState<number>(fullShiftHours);
  const [bhReason, setBhReason] = useState('');

  // Estado para Registrar Falta
  const [faltaDate, setFaltaDate] = useState(todayIso);
  const [faltaShift, setFaltaShift] = useState<'Diurno' | 'Noturno'>(
    employee?.defaultShift || 'Diurno'
  );
  const [faltaReason, setFaltaReason] = useState('');

  // Estado para Anexar Atestado Médico
  const [atestadoStartDate, setAtestadoStartDate] = useState(todayIso);
  const [atestadoDays, setAtestadoDays] = useState<number>(1);
  const [atestadoCid, setAtestadoCid] = useState('');
  const [atestadoReason, setAtestadoReason] = useState('');
  const [attachmentName, setAttachmentName] = useState('');
  const [attachmentBase64, setAttachmentBase64] = useState('');
  const [attachmentMimeType, setAttachmentMimeType] = useState('');

  // Estado para Programar Férias
  const [feriasStartDate, setFeriasStartDate] = useState(todayIso);
  const [feriasEndDate, setFeriasEndDate] = useState(
    formatIsoDate(now.getFullYear(), now.getMonth(), Math.min(28, now.getDate() + 14))
  );
  const [feriasReason, setFeriasReason] = useState('Férias regulamentares anuais');

  // Estado para visualização de anexo salvo e grupos expandidos do histórico
  const [previewRecord, setPreviewRecord] = useState<AbsenceRecord | null>(null);
  const [feedbackMsg, setFeedbackMsg] = useState<string | null>(null);
  const [expandedHistoryGroupIds, setExpandedHistoryGroupIds] = useState<string[]>([]);

  const toggleHistoryGroupExpand = (groupId: string) => {
    setExpandedHistoryGroupIds((prev) =>
      prev.includes(groupId) ? prev.filter((id) => id !== groupId) : [...prev, groupId]
    );
  };

  // Verifica se o colaborador possui Falta (FA) na escala ou no histórico nas datas selecionadas
  const getCoveredFaltaDates = (startIso: string, countDays: number): string[] => {
    if (!employee) return [];
    const targetDates = expandIsoDateRange(startIso, countDays);
    const faltaSet = new Set<string>();
    (employee.history || []).forEach((rec) => {
      if (rec.type === 'FALTA') {
        expandIsoDateRange(rec.startDate, rec.daysCount || 1).forEach((d) => faltaSet.add(d));
      }
    });
    targetDates.forEach((iso) => {
      const { year, monthIndex0, day } = parseIsoDateParts(iso);
      const ymKey = getYearMonthKey(year, monthIndex0);
      const cell = state.schedules[ymKey]?.[employee.id]?.[day];
      if (cell?.status === 'FA') {
        faltaSet.add(iso);
      }
    });
    return targetDates.filter((d) => faltaSet.has(d));
  };

  const handleAvatarUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (ev) => {
      if (typeof ev.target?.result === 'string') {
        setAvatarBase64(ev.target.result);
      }
    };
    reader.readAsDataURL(file);
  };

  const handleCertificateFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setAttachmentName(file.name);
    setAttachmentMimeType(file.type || 'application/octet-stream');

    const reader = new FileReader();
    reader.onload = (ev) => {
      if (typeof ev.target?.result === 'string') {
        setAttachmentBase64(ev.target.result);
      }
    };
    reader.readAsDataURL(file);
  };

  const handleRoleChange = (selectedRole: string) => {
    setRole(selectedRole);
    if (!isNew) return;
    if (selectedRole === 'Auxiliar de Almoxarifado') {
      const existingAlmox = state.units.find(
        (u) => u.name.trim().toLowerCase() === 'almoxarifado'
      );
      if (existingAlmox) {
        setUnitId(existingAlmox.id);
        setNewUnitShiftMode(existingAlmox.shiftMode);
      } else if (!initialUnitId) {
        setUnitId('__CREATE_ALMOXARIFADO__');
        setNewUnitShiftMode('SEG_SEX');
      }
    } else if (selectedRole === 'Auxiliar de Recebimento') {
      const existingRec = state.units.find(
        (u) => u.name.trim().toLowerCase() === 'recebimento'
      );
      if (existingRec) {
        setUnitId(existingRec.id);
        setNewUnitShiftMode(existingRec.shiftMode);
      } else if (!initialUnitId) {
        setUnitId('__CREATE_RECEBIMENTO__');
        setNewUnitShiftMode('SEG_SEX');
      }
    }
  };

  const handleSaveProfile = (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;

    const finalRole =
      role === 'NOVA_FUNCAO'
        ? customRoleInput.trim() || 'Profissional de Saúde'
        : role;

    let finalUnitId = unitId;
    let newUnitToCreate: HospitalUnit | undefined;

    if (
      unitId === '__CREATE_ALMOXARIFADO__' ||
      unitId === '__CREATE_RECEBIMENTO__' ||
      unitId === '__CREATE_CUSTOM_UNIT__'
    ) {
      const desiredUnitName =
        unitId === '__CREATE_ALMOXARIFADO__'
          ? 'Almoxarifado'
          : unitId === '__CREATE_RECEBIMENTO__'
          ? 'Recebimento'
          : newUnitNameInput.trim();

      if (!desiredUnitName) return;

      const alreadyExisting = state.units.find(
        (u) => u.name.trim().toLowerCase() === desiredUnitName.toLowerCase()
      );
      if (alreadyExisting) {
        finalUnitId = alreadyExisting.id;
        if (alreadyExisting.shiftMode !== newUnitShiftMode) {
          newUnitToCreate = {
            ...alreadyExisting,
            shiftMode: newUnitShiftMode,
            minStaffDay:
              newUnitShiftMode === 'NOTURNO' ? 0 : Math.max(1, alreadyExisting.minStaffDay),
            minStaffNight:
              newUnitShiftMode === 'DIURNO' || newUnitShiftMode === 'SEG_SEX'
                ? 0
                : Math.max(1, alreadyExisting.minStaffNight),
          };
        }
      } else {
        const createdId = `unit-${Date.now()}`;
        finalUnitId = createdId;
        newUnitToCreate = {
          id: createdId,
          name: desiredUnitName,
          shiftMode: newUnitShiftMode,
          minStaffDay: newUnitShiftMode === 'NOTURNO' ? 0 : 1,
          minStaffNight:
            newUnitShiftMode === 'DIURNO' || newUnitShiftMode === 'SEG_SEX' ? 0 : 1,
        };
      }
    } else {
      const selectedExistingUnit = state.units.find((u) => u.id === finalUnitId);
      if (selectedExistingUnit && selectedExistingUnit.shiftMode !== newUnitShiftMode) {
        newUnitToCreate = {
          ...selectedExistingUnit,
          shiftMode: newUnitShiftMode,
          minStaffDay:
            newUnitShiftMode === 'NOTURNO' ? 0 : Math.max(1, selectedExistingUnit.minStaffDay),
          minStaffNight:
            newUnitShiftMode === 'DIURNO' || newUnitShiftMode === 'SEG_SEX'
              ? 0
              : Math.max(1, selectedExistingUnit.minStaffNight),
        };
      }
    }

    const updatedEmp: Employee = {
      id: employee?.id || `emp-${Date.now()}`,
      name: name.trim(),
      registrationNumber: registrationNumber.trim(),
      role: finalRole,
      unitId: finalUnitId || state.units[0]?.id || 'unit-1',
      defaultShift,
      workHours: workHours.trim() || '07:00 às 19:00',
      regime,
      hourBankBalance,
      avatarBase64: avatarBase64 || undefined,
      active: true,
      history: employee?.history || [],
      phone: phone.trim() || undefined,
      email: email.trim() || undefined,
      admissionDate: admissionDate.trim() || undefined,
      sectorNotes: sectorNotes.trim() || undefined,
    };

    onSaveEmployee(
      updatedEmp,
      role === 'NOVA_FUNCAO' && customRoleInput.trim()
        ? customRoleInput.trim()
        : undefined,
      newUnitToCreate
    );
    setFeedbackMsg('Dados cadastrais salvos e sincronizados com a escala!');
    setTimeout(() => {
      setFeedbackMsg(null);
      if (isNew) onClose();
    }, 1200);
  };

  const handleConfirmFolga = (e: React.FormEvent) => {
    e.preventDefault();
    if (!employee) return;

    const days = Math.max(1, Math.min(30, Number(folgaDays) || 1));
    const calc = calculateLeaveAndNextShift(
      employee,
      state.schedules,
      folgaDate,
      days
    );

    const newRec: AbsenceRecord = {
      id: `folga-${Date.now()}`,
      employeeId: employee.id,
      type: 'FOLGA',
      startDate: calc.startDateIso,
      endDate: calc.endDateIso,
      nextShiftDate: calc.nextShiftDateIso,
      daysCount: days,
      shift: employee.defaultShift,
      reason:
        folgaReason.trim() ||
        `Folga marcada na escala (${days} ${days === 1 ? 'dia' : 'dias'} · Próximo plantão: ${
          calc.nextShiftDateFormatted
        }).`,
      createdAt: new Date().toISOString(),
    };

    onRegisterAbsenceOrLeave(employee.id, newRec, 'F');
    setActiveSubModal('NONE');
    setFolgaReason('');
    setFolgaDays(1);
    setFeedbackMsg(
      `Folga (F) salva na escala! Próximo plantão será em ${calc.nextShiftDateFormatted}.`
    );
    setTimeout(() => setFeedbackMsg(null), 4000);
  };

  const handleConfirmFalta = (e: React.FormEvent) => {
    e.preventDefault();
    if (!employee) return;

    const newRec: AbsenceRecord = {
      id: `falta-${Date.now()}`,
      employeeId: employee.id,
      type: 'FALTA',
      startDate: faltaDate,
      daysCount: 1,
      shift: faltaShift,
      reason: faltaReason.trim() || 'Falta registrada no prontuário do colaborador.',
      createdAt: new Date().toISOString(),
    };

    onRegisterAbsenceOrLeave(employee.id, newRec, 'FA');
    setActiveSubModal('NONE');
    setFaltaReason('');
    setFeedbackMsg('Falta (FA) registrada e refletida automaticamente na escala!');
    setTimeout(() => setFeedbackMsg(null), 3500);
  };

  const handleConfirmBh = (e: React.FormEvent) => {
    e.preventDefault();
    if (!employee) return;

    const days = Math.max(1, Math.min(30, Number(bhDays) || 1));
    const hoursPerDay = Math.max(0.5, Number(bhHoursPerDay) || fullShiftHours);
    const totalDeduct = Math.round(days * hoursPerDay * 100) / 100;
    const replacedFaltas = getCoveredFaltaDates(bhDate, days);
    const calc = calculateLeaveAndNextShift(employee, state.schedules, bhDate, days);

    const periodLabel =
      bhPeriodMode === 'DIA_TODO'
        ? `Dia Todo (${formatDecimalHoursPtBr(hoursPerDay)}/dia)`
        : bhPeriodMode === 'MEIO_PERIODO'
        ? `Meio Período (${formatDecimalHoursPtBr(hoursPerDay)}/dia)`
        : `Período Personalizado (${formatDecimalHoursPtBr(hoursPerDay)}/dia)`;

    const newRec: AbsenceRecord = {
      id: `bh-prontuario-${Date.now()}`,
      employeeId: employee.id,
      type: 'BANCO_HORAS',
      startDate: calc.startDateIso,
      endDate: calc.endDateIso,
      nextShiftDate: calc.nextShiftDateIso,
      daysCount: days,
      hoursDuration: totalDeduct,
      timeTrackingSubType: 'FOLGA_BH',
      shift: employee.defaultShift,
      reason:
        bhReason.trim() ||
        `Banco de Horas (BH — ${periodLabel}) · Desconto de -${formatDecimalHoursPtBr(
          totalDeduct
        )} do Banco de Horas · Próximo plantão: ${calc.nextShiftDateFormatted}${
          replacedFaltas.length > 0 ? ' · Falta anterior retirada automaticamente' : ''
        }`,
      createdAt: new Date().toISOString(),
    };

    onRegisterAbsenceOrLeave(employee.id, newRec, 'BH', -totalDeduct);
    setHourBankBalance((prevBal) => Math.round((prevBal - totalDeduct) * 100) / 100);
    setActiveSubModal('NONE');
    setBhReason('');
    setBhDays(1);
    setFeedbackMsg(
      replacedFaltas.length > 0
        ? `Falta retirada e convertida em Banco de Horas (BH)! Descontado -${formatDecimalHoursPtBr(
            totalDeduct
          )} do saldo.`
        : `Banco de Horas (BH) marcado na escala! Descontado -${formatDecimalHoursPtBr(
            totalDeduct
          )} do saldo.`
    );
    setTimeout(() => setFeedbackMsg(null), 5000);
  };

  const handleConfirmAtestado = (e: React.FormEvent) => {
    e.preventDefault();
    if (!employee) return;

    const days = Math.max(1, Math.min(120, Number(atestadoDays) || 1));
    const replacedFaltas = getCoveredFaltaDates(atestadoStartDate, days);
    const calc = calculateLeaveAndNextShift(
      employee,
      state.schedules,
      atestadoStartDate,
      days
    );

    const newRec: AbsenceRecord = {
      id: `atestado-${Date.now()}`,
      employeeId: employee.id,
      type: 'ATESTADO',
      startDate: calc.startDateIso,
      endDate: calc.endDateIso,
      nextShiftDate: calc.nextShiftDateIso,
      daysCount: days,
      shift: employee.defaultShift,
      cid: atestadoCid.trim() || undefined,
      reason:
        atestadoReason.trim() ||
        `Atestado Médico (${days} ${days === 1 ? 'dia' : 'dias'} · Acaba em ${
          calc.endDateFormatted
        } · Próximo plantão: ${calc.nextShiftDateFormatted})${
          atestadoCid ? ` · CID ${atestadoCid}` : ''
        }${replacedFaltas.length > 0 ? ' · Falta anterior retirada e abonada por atestado' : ''}`,
      attachmentName: attachmentName || undefined,
      attachmentBase64: attachmentBase64 || undefined,
      attachmentMimeType: attachmentMimeType || undefined,
      createdAt: new Date().toISOString(),
    };

    onRegisterAbsenceOrLeave(employee.id, newRec, 'AT');
    setActiveSubModal('NONE');
    setAtestadoCid('');
    setAtestadoReason('');
    setAttachmentName('');
    setAttachmentBase64('');
    setFeedbackMsg(
      replacedFaltas.length > 0
        ? `Falta retirada automaticamente e salva como Atestado Médico (AT)! Acaba em ${calc.endDateFormatted} e o próximo plantão será em ${calc.nextShiftDateFormatted}.`
        : `Atestado salvo! Acaba em ${calc.endDateFormatted} e o próximo plantão será em ${calc.nextShiftDateFormatted}.`
    );
    setTimeout(() => setFeedbackMsg(null), 5000);
  };

  const handleConfirmFerias = (e: React.FormEvent) => {
    e.preventDefault();
    if (!employee) return;

    const startObj = new Date(feriasStartDate + 'T00:00:00');
    const endObj = new Date(feriasEndDate + 'T00:00:00');
    const diffDays = Math.max(
      1,
      Math.round((endObj.getTime() - startObj.getTime()) / (1000 * 60 * 60 * 24)) + 1
    );
    const calc = calculateLeaveAndNextShift(
      employee,
      state.schedules,
      feriasStartDate,
      diffDays
    );

    const newRec: AbsenceRecord = {
      id: `ferias-${Date.now()}`,
      employeeId: employee.id,
      type: 'FERIAS',
      startDate: calc.startDateIso,
      endDate: calc.endDateIso,
      nextShiftDate: calc.nextShiftDateIso,
      daysCount: diffDays,
      reason:
        feriasReason.trim() ||
        `Férias programadas (${diffDays} dias · Acaba em ${calc.endDateFormatted} · Retorno ao plantão: ${calc.nextShiftDateFormatted}).`,
      createdAt: new Date().toISOString(),
    };

    onRegisterAbsenceOrLeave(employee.id, newRec, 'FE');
    setActiveSubModal('NONE');
    setFeedbackMsg(
      `Férias programadas! Acaba em ${calc.endDateFormatted} e o retorno ao plantão será em ${calc.nextShiftDateFormatted}.`
    );
    setTimeout(() => setFeedbackMsg(null), 5000);
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-3 md:p-6 overflow-y-auto no-print">
      <div className="bg-white rounded-[12px] max-w-3xl w-full border border-[#E7E2D9] shadow-2xl overflow-hidden my-auto max-h-[92vh] flex flex-col">
        {/* Cabeçalho do Prontuário */}
        <div className="bg-white text-[#1C1917] px-6 py-4 flex items-center justify-between shrink-0 border-b border-[#E7E2D9]">
          <div>
            <span className="ep-micro">
              {isNew
                ? 'Cadastro de Profissional Hospitalar'
                : 'Prontuário Individual e Gestão de Ausências'}
            </span>
            <h2 className="font-display text-lg font-semibold text-[#1C1917]">
              {isNew ? 'Novo Colaborador' : employee.name}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-lg text-[#57534E] hover:text-[#1C1917] hover:bg-[#F7F5F0] cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Corpo rolável */}
        <div className="p-5 md:p-6 overflow-y-auto space-y-6">
          {feedbackMsg && (
            <div className="p-3.5 rounded-xl bg-teal-50 border border-teal-200 text-teal-900 text-xs font-bold flex items-center gap-2">
              <Check className="w-4 h-4 text-teal-600 shrink-0" />
              <span>{feedbackMsg}</span>
            </div>
          )}

          {/* Barra Rápida de Ações de Ausência (Apenas para colaborador já cadastrado) */}
          {!isNew && (
            <div className="bg-slate-50 rounded-2xl p-4 border border-slate-200 space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-bold text-slate-700">
                  Lançamento Rápido na Escala (Reflete Imediatamente)
                </h3>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2">
                <button
                  type="button"
                  onClick={() => setActiveSubModal('FOLGA')}
                  className={`flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg border text-xs font-medium transition-colors cursor-pointer ${
                    activeSubModal === 'FOLGA'
                      ? 'bg-teal-50 border-teal-700 text-teal-800'
                      : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  <Calendar className="w-4 h-4 shrink-0 text-slate-500" />
                  <span>Marcar Folga</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setBhPeriodMode('DIA_TODO');
                    setBhHoursPerDay(fullShiftHours);
                    setActiveSubModal('BH');
                  }}
                  className={`flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg border text-xs font-medium transition-colors cursor-pointer ${
                    activeSubModal === 'BH'
                      ? 'bg-teal-50 border-teal-700 text-teal-800'
                      : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  <Clock className="w-4 h-4 shrink-0 text-teal-700" />
                  <span>Marcar BH</span>
                </button>

                <button
                  type="button"
                  onClick={() => setActiveSubModal('FALTA')}
                  className={`flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg border text-xs font-medium transition-colors cursor-pointer ${
                    activeSubModal === 'FALTA'
                      ? 'bg-rose-50 border-rose-600 text-rose-700'
                      : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  <UserX className="w-4 h-4 shrink-0 text-rose-600" />
                  <span>Registrar Falta</span>
                </button>

                <button
                  type="button"
                  onClick={() => setActiveSubModal('ATESTADO')}
                  className={`flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg border text-xs font-medium transition-colors cursor-pointer ${
                    activeSubModal === 'ATESTADO'
                      ? 'bg-sky-50 border-sky-600 text-sky-700'
                      : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  <FileWarning className="w-4 h-4 shrink-0 text-sky-600" />
                  <span>Anexar Atestado</span>
                </button>

                <button
                  type="button"
                  onClick={() => setActiveSubModal('FERIAS')}
                  className={`flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg border text-xs font-medium transition-colors cursor-pointer ${
                    activeSubModal === 'FERIAS'
                      ? 'bg-sky-50 border-sky-600 text-sky-700'
                      : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  <Plane className="w-4 h-4 shrink-0 text-sky-600" />
                  <span>Programar Férias</span>
                </button>
              </div>

              {/* Sub-formulário Roxo de Marcar BH (Banco de Horas do Dia / Meio Período / Personalizado) */}
              {activeSubModal === 'BH' && (
                <form
                  onSubmit={handleConfirmBh}
                  className="mt-3 p-4 rounded-[10px] bg-white border border-[#E7E2D9] space-y-3.5"
                >
                  <div className="flex items-center justify-between">
                    <div>
                      <h4 className="font-display text-xs font-semibold text-[#0C3A3E] flex items-center gap-1.5">
                        <Clock className="w-4 h-4 text-[#0C3A3E]" />
                        <span>
                          Marcar Folga por Banco de Horas (Marca BH na Escala e Desconta do Saldo)
                        </span>
                      </h4>
                      <p className="text-[11px] text-slate-600 mt-0.5">
                        Escolha o dia e se o colaborador tirou o dia todo, meio período ou horas
                        específicas pelo Banco de Horas.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setActiveSubModal('NONE')}
                      className="text-xs text-slate-500 hover:text-slate-800 cursor-pointer"
                    >
                      Fechar
                    </button>
                  </div>

                  {/* Aviso se havia falta registrada nesta data */}
                  {(() => {
                    const coveredFaltas = getCoveredFaltaDates(bhDate, bhDays);
                    if (coveredFaltas.length === 0) return null;
                    return (
                      <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-300 text-emerald-950 text-xs font-semibold flex items-center gap-2">
                        <Check className="w-4 h-4 text-emerald-600 shrink-0" />
                        <span>
                          Falta detectada em{' '}
                          <strong>
                            {coveredFaltas.map((d) => formatDateWithWeekdayPtBr(d)).join(', ')}
                          </strong>
                          ! Ao confirmar, o sistema vai retirar a Falta automaticamente e salvar o
                          dia como Banco de Horas (BH).
                        </span>
                      </div>
                    );
                  })()}

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        Data do Banco de Horas (BH)
                      </label>
                      <input
                        type="date"
                        required
                        value={bhDate}
                        onChange={(e) => setBhDate(e.target.value)}
                        className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white text-base text-slate-900"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        Quantidade de Dias
                      </label>
                      <div className="flex items-center gap-2">
                        <input
                          type="number"
                          min={1}
                          max={30}
                          required
                          value={bhDays}
                          onChange={(e) =>
                            setBhDays(Math.max(1, Number(e.target.value) || 1))
                          }
                          className="w-24 px-3 py-2 rounded-xl border border-slate-300 bg-white text-base text-slate-900 tabular-nums"
                        />
                        <div className="flex items-center gap-1">
                          {[1, 2, 3].map((dNum) => (
                            <button
                              key={dNum}
                              type="button"
                              onClick={() => setBhDays(dNum)}
                              className={`px-2.5 py-1.5 rounded-lg text-xs font-bold border cursor-pointer ${
                                bhDays === dNum
                                  ? 'bg-[#0C3A3E] text-white border-[#0C3A3E]'
                                  : 'bg-slate-50 text-slate-700 border-slate-300 hover:bg-slate-100'
                              }`}
                            >
                              {dNum}d
                            </button>
                          ))}
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* Escolha: Dia Todo, Meio Período ou Horas Personalizadas */}
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                      Período do Banco de Horas
                    </label>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          setBhPeriodMode('DIA_TODO');
                          setBhHoursPerDay(fullShiftHours);
                        }}
                        className={`p-3 rounded-xl border text-left transition-all cursor-pointer ${
                          bhPeriodMode === 'DIA_TODO'
                            ? 'bg-[#0C3A3E] text-white border-[#0C3A3E] shadow-xs'
                            : 'bg-white text-slate-800 border-[#E7E2D9] hover:bg-[#F7F5F0]'
                        }`}
                      >
                        <span className="text-xs font-bold block">
                          Dia Todo (-{formatDecimalHoursPtBr(fullShiftHours)})
                        </span>
                        <span
                          className={`text-[11px] block mt-0.5 ${
                            bhPeriodMode === 'DIA_TODO' ? 'text-white/70' : 'text-slate-500'
                          }`}
                        >
                          Não veio no dia · Desconta plantão completo
                        </span>
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          setBhPeriodMode('MEIO_PERIODO');
                          setBhHoursPerDay(Math.round((fullShiftHours / 2) * 100) / 100);
                        }}
                        className={`p-3 rounded-xl border text-left transition-all cursor-pointer ${
                          bhPeriodMode === 'MEIO_PERIODO'
                            ? 'bg-[#0C3A3E] text-white border-[#0C3A3E] shadow-xs'
                            : 'bg-white text-slate-800 border-[#E7E2D9] hover:bg-[#F7F5F0]'
                        }`}
                      >
                        <span className="text-xs font-bold block">
                          Meio Período (-{formatDecimalHoursPtBr(fullShiftHours / 2)})
                        </span>
                        <span
                          className={`text-[11px] block mt-0.5 ${
                            bhPeriodMode === 'MEIO_PERIODO' ? 'text-white/70' : 'text-slate-500'
                          }`}
                        >
                          Manhã ou Tarde · Desconta metade do plantão
                        </span>
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          setBhPeriodMode('PERSONALIZADO');
                        }}
                        className={`p-3 rounded-xl border text-left transition-all cursor-pointer ${
                          bhPeriodMode === 'PERSONALIZADO'
                            ? 'bg-[#0C3A3E] text-white border-[#0C3A3E] shadow-xs'
                            : 'bg-white text-slate-800 border-[#E7E2D9] hover:bg-[#F7F5F0]'
                        }`}
                      >
                        <span className="text-xs font-bold block">Horas Personalizadas</span>
                        <span
                          className={`text-[11px] block mt-0.5 ${
                            bhPeriodMode === 'PERSONALIZADO' ? 'text-white/70' : 'text-slate-500'
                          }`}
                        >
                          Digite exatamente quantas horas descontar
                        </span>
                      </button>
                    </div>
                  </div>

                  {/* Horas a descontar + Resumo do Saldo de BH */}
                  {(() => {
                    const totalDeduct =
                      Math.round(
                        Math.max(1, bhDays) * Math.max(0.5, Number(bhHoursPerDay) || 0) * 100
                      ) / 100;
                    const projectedBal =
                      Math.round((hourBankBalance - totalDeduct) * 100) / 100;
                    return (
                      <div className="p-3.5 rounded-[10px] bg-[#EAF4F3] border border-[#E7E2D9] grid grid-cols-1 sm:grid-cols-3 gap-3 items-center">
                        <div>
                          <label className="block text-[11px] font-bold text-[#0C3A3E] mb-1">
                            Horas descontadas por dia
                          </label>
                          <div className="flex items-center gap-1.5">
                            <input
                              type="number"
                              step="0.5"
                              min="0.5"
                              max="24"
                              value={bhHoursPerDay}
                              onChange={(e) => {
                                setBhPeriodMode('PERSONALIZADO');
                                setBhHoursPerDay(Math.max(0.5, Number(e.target.value) || 1));
                              }}
                              className="w-24 px-3 py-1.5 rounded-lg border border-[#E7E2D9] bg-white text-base font-bold text-[#1C1917] tabular-nums"
                            />
                            <span className="text-xs font-bold text-[#0C3A3E]">horas/dia</span>
                          </div>
                        </div>

                        <div>
                          <span className="text-[11px] font-bold text-[#0C3A3E] block">
                            Desconto Total no Banco:
                          </span>
                          <span className="text-sm font-extrabold text-rose-600 tabular-nums">
                            -{formatDecimalHoursPtBr(totalDeduct)}
                          </span>
                        </div>

                        <div>
                          <span className="text-[11px] font-bold text-[#0C3A3E] block">
                            Saldo do Colaborador:
                          </span>
                          <div className="flex items-center gap-1.5 text-xs font-bold tabular-nums">
                            <span className="text-slate-600">
                              {formatHourBankBalance(hourBankBalance)}
                            </span>
                            <span className="text-slate-400">→</span>
                            <span
                              className={
                                projectedBal >= 0 ? 'text-teal-700' : 'text-rose-700'
                              }
                            >
                              {formatHourBankBalance(projectedBal)}
                            </span>
                          </div>
                        </div>
                      </div>
                    );
                  })()}

                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      Observação / Motivo do BH (opcional)
                    </label>
                    <input
                      type="text"
                      value={bhReason}
                      onChange={(e) => setBhReason(e.target.value)}
                      placeholder="Ex: Folga abonada por Banco de Horas (não veio no dia / meio período)..."
                      className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white text-base text-slate-900"
                    />
                  </div>

                  <div className="flex justify-end">
                    <button
                      type="submit"
                      className="px-4 py-2.5 rounded-lg bg-[#0C3A3E] hover:bg-[#147A7C] text-white text-xs font-bold cursor-pointer shadow-xs"
                    >
                      Confirmar BH na Escala e Descontar Horas
                    </button>
                  </div>
                </form>
              )}

              {/* Sub-formulário de Marcar Folga */}
              {activeSubModal === 'FOLGA' && (
                <form
                  onSubmit={handleConfirmFolga}
                  className="mt-3 p-4 rounded-xl bg-white border border-emerald-200 space-y-3"
                >
                  <div className="flex items-center justify-between">
                    <h4 className="text-xs font-bold text-emerald-900">
                      Marcar Folga na Escala (Marca F e grava no histórico)
                    </h4>
                    <button
                      type="button"
                      onClick={() => setActiveSubModal('NONE')}
                      className="text-xs text-slate-500 hover:text-slate-800 cursor-pointer"
                    >
                      Fechar
                    </button>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        Data da Folga
                      </label>
                      <input
                        type="date"
                        required
                        value={folgaDate}
                        onChange={(e) => setFolgaDate(e.target.value)}
                        className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white text-base text-slate-900"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        Quantidade de Dias de Folga
                      </label>
                      <div className="flex items-center gap-2">
                        <input
                          type="number"
                          min={1}
                          max={30}
                          required
                          value={folgaDays}
                          onChange={(e) =>
                            setFolgaDays(Math.max(1, Number(e.target.value) || 1))
                          }
                          className="w-24 px-3 py-2 rounded-xl border border-slate-300 bg-white text-base text-slate-900 tabular-nums"
                        />
                        <div className="flex items-center gap-1">
                          {[1, 2, 3].map((dNum) => (
                            <button
                              key={dNum}
                              type="button"
                              onClick={() => setFolgaDays(dNum)}
                              className={`px-2.5 py-1.5 rounded-lg text-xs font-bold border cursor-pointer ${
                                folgaDays === dNum
                                  ? 'bg-emerald-600 text-white border-emerald-700'
                                  : 'bg-slate-50 text-slate-700 border-slate-300 hover:bg-slate-100'
                              }`}
                            >
                              {dNum}d
                            </button>
                          ))}
                        </div>
                      </div>
                    </div>
                  </div>

                  {employee && (() => {
                    const liveCalc = calculateLeaveAndNextShift(
                      employee,
                      state.schedules,
                      folgaDate,
                      folgaDays
                    );
                    return (
                      <div className="p-3 rounded-xl bg-emerald-50/80 border border-emerald-200 grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                        <div>
                          <span className="text-[11px] font-bold text-emerald-800 block">
                            Dia(s) de Folga:
                          </span>
                          <span className="font-bold text-slate-900">
                            {liveCalc.startDateFormatted}
                            {liveCalc.daysCount > 1 ? ` até ${liveCalc.endDateFormatted}` : ''}
                          </span>
                        </div>
                        <div>
                          <span className="text-[11px] font-bold text-teal-800 block">
                            Próximo Plantão de Retorno:
                          </span>
                          <span className="font-bold text-teal-950">
                            {liveCalc.nextShiftDateFormatted} · {liveCalc.nextShiftLabel}
                          </span>
                        </div>
                      </div>
                    );
                  })()}

                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      Observação / Motivo da Folga (opcional)
                    </label>
                    <input
                      type="text"
                      value={folgaReason}
                      onChange={(e) => setFolgaReason(e.target.value)}
                      placeholder="Ex: Folga concedida pela supervisão, compensação de plantão..."
                      className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white text-base text-slate-900"
                    />
                  </div>
                  <div className="flex justify-end">
                    <button
                      type="submit"
                      className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold cursor-pointer"
                    >
                      Confirmar Folga na Escala
                    </button>
                  </div>
                </form>
              )}

              {/* Sub-formulário de Registrar Falta */}
              {activeSubModal === 'FALTA' && (
                <form
                  onSubmit={handleConfirmFalta}
                  className="mt-3 p-4 rounded-xl bg-white border border-red-200 space-y-3"
                >
                  <div className="flex items-center justify-between">
                    <h4 className="text-xs font-bold text-red-800">
                      Registrar Falta ao Plantão (Marca FA na Escala)
                    </h4>
                    <button
                      type="button"
                      onClick={() => setActiveSubModal('NONE')}
                      className="text-xs text-slate-500 hover:text-slate-800"
                    >
                      Fechar
                    </button>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        Data da Falta
                      </label>
                      <input
                        type="date"
                        required
                        value={faltaDate}
                        onChange={(e) => setFaltaDate(e.target.value)}
                        className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white text-base text-slate-900"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        Turno
                      </label>
                      <select
                        value={faltaShift}
                        onChange={(e) =>
                          setFaltaShift(e.target.value as 'Diurno' | 'Noturno')
                        }
                        className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white text-base text-slate-900"
                      >
                        <option value="Diurno">Diurno</option>
                        <option value="Noturno">Noturno</option>
                      </select>
                    </div>
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      Justificativa / Observação da Supervisão
                    </label>
                    <input
                      type="text"
                      value={faltaReason}
                      onChange={(e) => setFaltaReason(e.target.value)}
                      placeholder="Ex: Não compareceu ao plantão e comunicou atraso..."
                      className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white text-base text-slate-900"
                    />
                  </div>
                  <div className="flex justify-end">
                    <button
                      type="submit"
                      className="px-4 py-2 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-bold cursor-pointer"
                    >
                      Confirmar Falta na Escala
                    </button>
                  </div>
                </form>
              )}

              {/* Sub-formulário de Anexar Atestado Médico */}
              {activeSubModal === 'ATESTADO' && (
                <form
                  onSubmit={handleConfirmAtestado}
                  className="mt-3 p-4 rounded-xl bg-white border border-amber-300 space-y-3"
                >
                  <div className="flex items-center justify-between">
                    <h4 className="text-xs font-bold text-amber-900">
                      Anexar Atestado Médico (Marca todos os dias como AT)
                    </h4>
                    <button
                      type="button"
                      onClick={() => setActiveSubModal('NONE')}
                      className="text-xs text-slate-500 hover:text-slate-800"
                    >
                      Fechar
                    </button>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        Data de Início
                      </label>
                      <input
                        type="date"
                        required
                        value={atestadoStartDate}
                        onChange={(e) => setAtestadoStartDate(e.target.value)}
                        className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white text-base text-slate-900"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        Dias de Afastamento
                      </label>
                      <input
                        type="number"
                        min={1}
                        max={60}
                        required
                        value={atestadoDays}
                        onChange={(e) => setAtestadoDays(Number(e.target.value))}
                        className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white text-base text-slate-900 tabular-nums"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        CID / Código (opcional)
                      </label>
                      <input
                        type="text"
                        value={atestadoCid}
                        onChange={(e) => setAtestadoCid(e.target.value)}
                        placeholder="Ex: J06.9 ou M54.5"
                        className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white text-base text-slate-900"
                      />
                    </div>
                  </div>

                  {/* Aviso se havia falta registrada nesta data que será substituída pelo Atestado */}
                  {(() => {
                    const coveredFaltas = getCoveredFaltaDates(atestadoStartDate, atestadoDays);
                    if (coveredFaltas.length === 0) return null;
                    return (
                      <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-300 text-emerald-950 text-xs font-semibold flex items-center gap-2">
                        <Check className="w-4 h-4 text-emerald-600 shrink-0" />
                        <span>
                          Falta registrada em{' '}
                          <strong>
                            {coveredFaltas.map((d) => formatDateWithWeekdayPtBr(d)).join(', ')}
                          </strong>{' '}
                          detectada! Ao salvar, o sistema vai retirar a Falta automaticamente e
                          salvar o dia como Atestado Médico (AT).
                        </span>
                      </div>
                    );
                  })()}

                  {/* Resumo Automático: Que dia acaba e Qual é o Próximo Plantão */}
                  {employee && (() => {
                    const liveCalc = calculateLeaveAndNextShift(
                      employee,
                      state.schedules,
                      atestadoStartDate,
                      atestadoDays
                    );
                    return (
                      <div className="p-3.5 rounded-xl bg-teal-50/90 border border-teal-300 grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                        <div>
                          <span className="text-[11px] font-bold text-amber-800 block">
                            Que dia o atestado acaba (Último dia):
                          </span>
                          <span className="font-bold text-slate-900">
                            {liveCalc.endDateFormatted} ({liveCalc.daysCount}{' '}
                            {liveCalc.daysCount === 1 ? 'dia' : 'dias'})
                          </span>
                        </div>
                        <div>
                          <span className="text-[11px] font-bold text-teal-800 block">
                            Próximo Plantão de Retorno (pela Escala):
                          </span>
                          <span className="font-bold text-teal-950">
                            {liveCalc.nextShiftDateFormatted} · {liveCalc.nextShiftLabel}
                          </span>
                        </div>
                      </div>
                    );
                  })()}

                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      Motivo / Observação Clínica
                    </label>
                    <input
                      type="text"
                      value={atestadoReason}
                      onChange={(e) => setAtestadoReason(e.target.value)}
                      placeholder="Ex: Atestado entregue via WhatsApp e validado pelo RH"
                      className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white text-base text-slate-900"
                    />
                  </div>

                  {/* Upload para tirar foto pelo celular ou anexar PDF/Word/Excel/Imagem */}
                  <div className="p-3 rounded-xl bg-amber-50/60 border border-amber-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div className="text-xs text-amber-900">
                      <p className="font-bold">Anexo do Atestado (Foto, PDF, Word ou Excel)</p>
                      <p className="text-[11px] text-amber-800">
                        {attachmentName
                          ? `Anexo carregado: ${attachmentName}`
                          : 'Tire uma foto pelo celular ou anexe arquivo PDF, Word, Excel ou Imagem'}
                      </p>
                    </div>
                    <label className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl bg-white border border-amber-300 hover:bg-amber-100 text-amber-900 text-xs font-bold cursor-pointer shrink-0">
                      <Paperclip className="w-3.5 h-3.5" />
                      <span>Anexar Arquivo / Foto</span>
                      <input
                        type="file"
                        accept=".pdf,.doc,.docx,.xls,.xlsx,.csv,image/*,application/pdf,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                        onChange={handleCertificateFileUpload}
                        className="hidden"
                      />
                    </label>
                  </div>

                  <div className="flex justify-end">
                    <button
                      type="submit"
                      className="px-4 py-2 rounded-xl bg-amber-500 hover:bg-amber-600 text-white text-xs font-bold cursor-pointer"
                    >
                      Salvar Atestado e Marcar {atestadoDays} Dias na Escala
                    </button>
                  </div>
                </form>
              )}

              {/* Sub-formulário de Programar Férias */}
              {activeSubModal === 'FERIAS' && (
                <form
                  onSubmit={handleConfirmFerias}
                  className="mt-3 p-4 rounded-xl bg-white border border-cyan-300 space-y-3"
                >
                  <div className="flex items-center justify-between">
                    <h4 className="text-xs font-bold text-cyan-900">
                      Programar Período de Férias (Marca FE na Escala)
                    </h4>
                    <button
                      type="button"
                      onClick={() => setActiveSubModal('NONE')}
                      className="text-xs text-slate-500 hover:text-slate-800"
                    >
                      Fechar
                    </button>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        Data de Início
                      </label>
                      <input
                        type="date"
                        required
                        value={feriasStartDate}
                        onChange={(e) => setFeriasStartDate(e.target.value)}
                        className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white text-base text-slate-900"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        Data de Término
                      </label>
                      <input
                        type="date"
                        required
                        value={feriasEndDate}
                        onChange={(e) => setFeriasEndDate(e.target.value)}
                        className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white text-base text-slate-900"
                      />
                    </div>
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      Observação
                    </label>
                    <input
                      type="text"
                      value={feriasReason}
                      onChange={(e) => setFeriasReason(e.target.value)}
                      className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white text-base text-slate-900"
                    />
                  </div>
                  <div className="flex justify-end">
                    <button
                      type="submit"
                      className="px-4 py-2 rounded-xl bg-cyan-600 hover:bg-cyan-700 text-white text-xs font-bold cursor-pointer"
                    >
                      Programar Férias na Escala
                    </button>
                  </div>
                </form>
              )}
            </div>
          )}

          {/* Formulário Principal de Dados Cadastrais e Banco de Horas */}
          <form onSubmit={handleSaveProfile} className="space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 p-4 rounded-2xl bg-slate-50 border border-slate-200">
              <div className="flex items-center gap-3.5">
                <div className="w-14 h-14 rounded-full bg-teal-700 text-white font-bold flex items-center justify-center overflow-hidden shrink-0">
                  {avatarBase64 ? (
                    <img
                      src={avatarBase64}
                      alt={name}
                      referrerPolicy="no-referrer"
                      className="w-full h-full object-cover"
                    />
                  ) : (
                    <Camera className="w-5 h-5" />
                  )}
                </div>
                <div>
                  <label className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white border border-slate-300 hover:bg-slate-100 text-xs font-semibold text-slate-800 cursor-pointer">
                    <Camera className="w-3.5 h-3.5 text-teal-600" />
                    <span>Foto do Colaborador</span>
                    <input
                      type="file"
                      accept="image/*"
                      onChange={handleAvatarUpload}
                      className="hidden"
                    />
                  </label>
                  <p className="text-[11px] text-slate-500 mt-1">
                    Opcional · Exibido nos cards de plantão
                  </p>
                </div>
              </div>

              {/* Controle de Saldo do Banco de Horas (+/-) */}
              <div className="bg-white px-4 py-2.5 rounded-xl border border-slate-200 flex items-center justify-between sm:justify-end gap-4">
                <div>
                  <span className="block text-[11px] font-bold text-slate-500">
                    Saldo Banco de Horas
                  </span>
                  <span
                    className={`text-base font-bold tabular-nums ${
                      hourBankBalance > 0
                        ? 'text-teal-700'
                        : hourBankBalance < 0
                        ? 'text-rose-700'
                        : 'text-slate-800'
                    }`}
                  >
                    {formatHourBankBalance(hourBankBalance)}
                  </span>
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setHourBankBalance((b) => b - 1)}
                    className="w-8 h-8 rounded-lg border border-slate-300 hover:bg-slate-100 flex items-center justify-center text-slate-700 cursor-pointer"
                    title="Subtrair 1 hora"
                  >
                    <Minus className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setHourBankBalance((b) => b + 1)}
                    className="w-8 h-8 rounded-lg border border-slate-300 hover:bg-slate-100 flex items-center justify-center text-slate-700 cursor-pointer"
                    title="Somar 1 hora"
                  >
                    <Plus className="w-4 h-4" />
                  </button>
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  Nome Completo do Colaborador *
                </label>
                <input
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Digite o nome completo do colaborador"
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 bg-white text-base text-slate-900"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  Matrícula / Registro Profissional (opcional)
                </label>
                <input
                  type="text"
                  value={registrationNumber}
                  onChange={(e) => setRegistrationNumber(e.target.value)}
                  placeholder="Digite o registro ou matrícula"
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 bg-white text-base text-slate-900"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-2">
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">
                    Função / Cargo *
                  </label>
                  <select
                    required
                    value={role}
                    onChange={(e) => handleRoleChange(e.target.value)}
                    className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 bg-white text-base text-slate-900"
                  >
                    <option value="" disabled>
                      Escolha a função...
                    </option>
                    {allRoles.map((r) => (
                      <option key={r} value={r}>
                        {r}
                      </option>
                    ))}
                    <option value="NOVA_FUNCAO">+ Digitar outra função...</option>
                  </select>
                </div>

                {role === 'NOVA_FUNCAO' && (
                  <div>
                    <label className="block text-xs font-bold text-slate-700 mb-1">
                      Nome da Nova Função *
                    </label>
                    <input
                      type="text"
                      required
                      value={customRoleInput}
                      onChange={(e) => setCustomRoleInput(e.target.value)}
                      placeholder="Digite o nome da função"
                      className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 bg-white text-base text-slate-900"
                    />
                  </div>
                )}
              </div>

              <div className="space-y-2">
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">
                    Setor / Unidade de Lotação *
                  </label>
                  <select
                    required
                    value={unitId}
                    onChange={(e) => {
                      const val = e.target.value;
                      setUnitId(val);
                      if (val === '__CREATE_ALMOXARIFADO__' || val === '__CREATE_RECEBIMENTO__') {
                        setNewUnitShiftMode('SEG_SEX');
                      } else if (val === '__CREATE_CUSTOM_UNIT__') {
                        setNewUnitShiftMode(regime === '5x2' ? 'SEG_SEX' : '24H');
                      } else {
                        const found = state.units.find((u) => u.id === val);
                        if (found) setNewUnitShiftMode(found.shiftMode);
                      }
                    }}
                    className="appearance-none w-full min-w-0 max-w-full box-border bg-white border border-slate-300 rounded-lg px-3 py-2 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-700"
                  >
                    {state.units.map((u) => (
                      <option key={u.id} value={u.id}>
                        {u.name}
                      </option>
                    ))}
                    {!hasAlmoxarifadoUnit && (
                      <option value="__CREATE_ALMOXARIFADO__">
                        + Adicionar setor: Almoxarifado
                      </option>
                    )}
                    {!hasRecebimentoUnit && (
                      <option value="__CREATE_RECEBIMENTO__">
                        + Adicionar setor: Recebimento
                      </option>
                    )}
                    <option value="__CREATE_CUSTOM_UNIT__">
                      + Cadastrar novo setor / unidade...
                    </option>
                  </select>
                </div>

                {(unitId === '__CREATE_ALMOXARIFADO__' ||
                  unitId === '__CREATE_RECEBIMENTO__' ||
                  unitId === '__CREATE_CUSTOM_UNIT__') && (
                  <div className="p-3 rounded-xl bg-teal-50/70 border border-teal-200 space-y-2.5">
                    {unitId === '__CREATE_CUSTOM_UNIT__' ? (
                      <div>
                        <label className="block text-xs font-bold text-teal-900 mb-1">
                          Nome do Novo Setor / Unidade *
                        </label>
                        <input
                          type="text"
                          required
                          value={newUnitNameInput}
                          onChange={(e) => setNewUnitNameInput(e.target.value)}
                          placeholder="Ex: Recebimento, Almoxarifado..."
                          className="appearance-none w-full min-w-0 max-w-full box-border bg-white border border-teal-300 rounded-lg px-3 py-2 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-700"
                        />
                      </div>
                    ) : (
                      <p className="text-xs font-bold text-teal-900">
                        O setor{' '}
                        <span className="underline">
                          {unitId === '__CREATE_ALMOXARIFADO__'
                            ? 'Almoxarifado'
                            : 'Recebimento'}
                        </span>{' '}
                        será criado automaticamente e exibido na tela de Início!
                      </p>
                    )}
                  </div>
                )}

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Horário de Funcionamento do Setor
                  </label>
                  <select
                    value={newUnitShiftMode}
                    onChange={(e) =>
                      setNewUnitShiftMode(e.target.value as UnitShiftMode)
                    }
                    className="appearance-none w-full min-w-0 max-w-full box-border bg-white border border-slate-300 rounded-lg px-3 py-2 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-700"
                  >
                    <option value="24H">24h (Diurno + Noturno)</option>
                    <option value="DIURNO">Apenas Diurno (Todos os dias)</option>
                    <option value="SEG_SEX">
                      Segunda a Sexta (5x2 — Sem alerta de déficit no fim de semana)
                    </option>
                    <option value="NOTURNO">Apenas Noturno</option>
                  </select>
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  Turno Padrão
                </label>
                <select
                  value={defaultShift}
                  onChange={(e) => {
                    const sh = e.target.value as 'Diurno' | 'Noturno';
                    setDefaultShift(sh);
                    if (sh === 'Noturno' && workHours === '07:00 às 19:00') {
                      setWorkHours('19:00 às 07:00');
                    } else if (sh === 'Diurno' && workHours === '19:00 às 07:00') {
                      setWorkHours('07:00 às 19:00');
                    }
                  }}
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 bg-white text-base text-slate-900"
                >
                  <option value="Diurno">Diurno</option>
                  <option value="Noturno">Noturno</option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  Horário Padrão
                </label>
                <input
                  type="text"
                  list="work-hours-list"
                  value={workHours}
                  onChange={(e) => setWorkHours(e.target.value)}
                  placeholder="Ex: 07:00 às 19:00"
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 bg-white text-base text-slate-900"
                />
                <datalist id="work-hours-list">
                  {WORK_HOURS_PRESETS.map((wh) => (
                    <option key={wh} value={wh} />
                  ))}
                </datalist>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  Regime de Escala
                </label>
                <select
                  value={regime}
                  onChange={(e) => setRegime(e.target.value as ScheduleRegime)}
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 bg-white text-base text-slate-900"
                >
                  {Object.entries(REGIME_LABELS).map(([k, label]) => (
                    <option key={k} value={k}>
                      {label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {/* Dados Complementares Cadastrais & Profissionais */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-1 [&>*]:min-w-0">
              <div className="min-w-0">
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Telefone / WhatsApp (opcional)
                </label>
                <input
                  type="tel"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  placeholder="Ex: (11) 99999-0000"
                  className="appearance-none w-full min-w-0 max-w-full box-border bg-white border border-slate-300 rounded-lg px-3 py-2 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-700 tabular-nums"
                />
              </div>

              <div className="min-w-0">
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  E-mail Institucional / Pessoal (opcional)
                </label>
                <input
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="colaborador@hospital.com"
                  className="appearance-none w-full min-w-0 max-w-full box-border bg-white border border-slate-300 rounded-lg px-3 py-2 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-700"
                />
              </div>

              <div className="min-w-0">
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Data de Admissão (opcional)
                </label>
                <input
                  type="date"
                  value={admissionDate}
                  onChange={(e) => setAdmissionDate(e.target.value)}
                  className="appearance-none w-full min-w-0 max-w-full box-border bg-white border border-slate-300 rounded-lg px-3 py-2 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-700 tabular-nums"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Observações do Setor / Restrições ou Preferências de Plantão (opcional)
              </label>
              <input
                type="text"
                value={sectorNotes}
                onChange={(e) => setSectorNotes(e.target.value)}
                placeholder="Ex: Apoio na Farmácia Satélite UTI, preferência por plantões pares, treinamento concluído..."
                className="appearance-none w-full min-w-0 max-w-full box-border bg-white border border-slate-300 rounded-lg px-3 py-2 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-700"
              />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-4 border-t border-slate-200">
              {!isNew && onDeleteEmployee ? (
                <button
                  type="button"
                  onClick={() => {
                    onDeleteEmployee(employee.id);
                    onClose();
                  }}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-white border border-slate-300 text-xs font-medium text-rose-700 hover:bg-rose-50 cursor-pointer"
                >
                  <Trash2 className="w-4 h-4" />
                  <span>Desativar Colaborador</span>
                </button>
              ) : (
                <div />
              )}

              <div className="flex items-center gap-2.5">
                <button
                  type="button"
                  onClick={onClose}
                  className="px-4 py-2 rounded-lg bg-white border border-slate-300 text-slate-700 text-xs font-medium hover:bg-slate-50 cursor-pointer"
                >
                  Fechar
                </button>
                <button
                  type="submit"
                  className="inline-flex items-center gap-2 px-5 py-2 rounded-lg bg-[#0C3A3E] hover:bg-[#147A7C] text-white text-xs font-semibold transition-colors cursor-pointer"
                >
                  <Save className="w-4 h-4" />
                  <span>{isNew ? 'Cadastrar na Equipe' : 'Salvar Alterações'}</span>
                </button>
              </div>
            </div>
          </form>

          {/* Resumo da Escala do Colaborador no Ciclo Quinzenal Atual */}
          {!isNew && employee && (() => {
            const cycleYear = now.getDate() < 16
              ? (now.getMonth() === 0 ? now.getFullYear() - 1 : now.getFullYear())
              : now.getFullYear();
            const cycleMonth0 = now.getDate() < 16
              ? (now.getMonth() === 0 ? 11 : now.getMonth() - 1)
              : now.getMonth();
            const slots = buildFortnightCycleSlots(cycleYear, cycleMonth0, 'CYCLE_16_15_FULL');

            let countD = 0;
            let countN = 0;
            let countF = 0;
            let countBH = 0;
            let countAT = 0;
            let countFA = 0;
            let countFE = 0;

            slots.forEach((slot) => {
              const st =
                state.schedules[slot.ymKey]?.[employee.id]?.[slot.day]?.status ||
                computeRegimeShiftForDay(employee, slot.year, slot.monthIndex0, slot.day);
              if (st === 'D' || st === 'TR') countD++;
              else if (st === 'N') countN++;
              else if (st === 'F') countF++;
              else if (st === 'BH') countBH++;
              else if (st === 'AT') countAT++;
              else if (st === 'FA') countFA++;
              else if (st === 'FE') countFE++;
            });

            return (
              <div className="p-4 rounded-2xl bg-slate-50 border border-slate-200 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-xs font-extrabold text-slate-900 uppercase tracking-wider">
                      Resumo de Escala no Ciclo Quinzenal Atual (16 a 15)
                    </h3>
                    <p className="text-[11px] text-slate-500">
                      Contagem consolidada de plantões, folgas, banco de horas e ausências deste colaborador
                    </p>
                  </div>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2 text-center">
                  <div className="p-2 rounded-xl bg-white border border-slate-200">
                    <span className="text-[10px] font-bold text-teal-700 block">Diurnos (D)</span>
                    <span className="text-sm font-extrabold text-slate-900 tabular-nums">{countD}</span>
                  </div>
                  <div className="p-2 rounded-xl bg-white border border-slate-200">
                    <span className="text-[10px] font-bold text-indigo-700 block">Noturnos (N)</span>
                    <span className="text-sm font-extrabold text-slate-900 tabular-nums">{countN}</span>
                  </div>
                  <div className="p-2 rounded-xl bg-white border border-slate-200">
                    <span className="text-[10px] font-bold text-slate-600 block">Folgas (F)</span>
                    <span className="text-sm font-extrabold text-slate-900 tabular-nums">{countF}</span>
                  </div>
                  <div className="p-2 rounded-xl bg-white border border-slate-200">
                    <span className="text-[10px] font-bold text-[#147A7C] block">Banco (BH)</span>
                    <span className="text-sm font-extrabold text-[#0C3A3E] tabular-nums">{countBH}</span>
                  </div>
                  <div className="p-2 rounded-xl bg-white border border-slate-200">
                    <span className="text-[10px] font-bold text-amber-700 block">Atestados (AT)</span>
                    <span className="text-sm font-extrabold text-amber-800 tabular-nums">{countAT}</span>
                  </div>
                  <div className="p-2 rounded-xl bg-white border border-slate-200">
                    <span className="text-[10px] font-bold text-red-700 block">Faltas (FA)</span>
                    <span className="text-sm font-extrabold text-red-700 tabular-nums">{countFA}</span>
                  </div>
                  <div className="p-2 rounded-xl bg-white border border-slate-200">
                    <span className="text-[10px] font-bold text-cyan-700 block">Férias (FE)</span>
                    <span className="text-sm font-extrabold text-cyan-800 tabular-nums">{countFE}</span>
                  </div>
                </div>
              </div>
            );
          })()}

          {/* Histórico Cronológico Consolidado do Colaborador (Com Agrupamento de Ausências Consecutivas) */}
          {!isNew && (
            <div className="pt-4 border-t border-slate-200 space-y-3">
              {(() => {
                // Agrupa registros consecutivos do mesmo tipo (FERIAS, ATESTADO, FOLGA, FALTA, BANCO_HORAS)
                const groupableTypes = new Set([
                  'FERIAS',
                  'ATESTADO',
                  'FOLGA',
                  'FALTA',
                  'BANCO_HORAS',
                ]);

                const getEndIso = (rec: AbsenceRecord) => {
                  if (rec.endDate && rec.endDate >= rec.startDate) return rec.endDate;
                  const days = Math.max(1, Number(rec.daysCount) || 1);
                  const expanded = expandIsoDateRange(rec.startDate, days);
                  return expanded[expanded.length - 1] || rec.startDate;
                };

                const nextDayIso = (iso: string) => {
                  const expanded = expandIsoDateRange(iso, 2);
                  return expanded[1] || iso;
                };

                const diffDaysInclusive = (startIso: string, endIso: string) => {
                  const s = new Date(startIso + 'T00:00:00');
                  const e = new Date(endIso + 'T00:00:00');
                  return Math.max(1, Math.round((e.getTime() - s.getTime()) / 86400000) + 1);
                };

                const formatShortPtBr = (iso: string) => {
                  const [y, m, d] = iso.split('-');
                  return `${d}/${m}/${y}`;
                };

                // Ordena por startDate crescente para detectar dias consecutivos e depois exibe do mais recente ao mais antigo
                const chronological = [...(employee.history || [])].sort((a, b) =>
                  a.startDate.localeCompare(b.startDate)
                );

                interface ConsolidatedHistoryGroup {
                  groupId: string;
                  type: AbsenceRecord['type'];
                  startDate: string;
                  endDate: string;
                  daysCount: number;
                  records: AbsenceRecord[];
                }

                const groups: ConsolidatedHistoryGroup[] = [];

                chronological.forEach((rec) => {
                  const recEnd = getEndIso(rec);
                  const lastGroup = groups[groups.length - 1];

                  if (
                    lastGroup &&
                    groupableTypes.has(rec.type) &&
                    lastGroup.type === rec.type &&
                    rec.startDate <= nextDayIso(lastGroup.endDate)
                  ) {
                    const mergedEnd = recEnd > lastGroup.endDate ? recEnd : lastGroup.endDate;
                    lastGroup.endDate = mergedEnd;
                    lastGroup.daysCount = diffDaysInclusive(lastGroup.startDate, mergedEnd);
                    lastGroup.records.push(rec);
                  } else {
                    groups.push({
                      groupId: rec.id,
                      type: rec.type,
                      startDate: rec.startDate,
                      endDate: recEnd,
                      daysCount: diffDaysInclusive(rec.startDate, recEnd),
                      records: [rec],
                    });
                  }
                });

                const displayGroups = groups.reverse();

                return (
                  <>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h3 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
                        <Clock className="w-4 h-4 text-teal-700" />
                        <span>
                          Histórico de Ausências, Férias, Atestados e Banco de Horas (
                          {displayGroups.length}{' '}
                          {displayGroups.length === 1 ? 'período' : 'períodos'})
                        </span>
                      </h3>
                      {employee.history.length > displayGroups.length && (
                        <span className="text-xs text-slate-500 tabular-nums">
                          {employee.history.length} registros agrupados por intervalo contínuo
                        </span>
                      )}
                    </div>

                    {displayGroups.length === 0 ? (
                      <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-500 text-center">
                        Nenhuma ocorrência de folga, falta, atestado ou permuta registrada para este
                        profissional.
                      </div>
                    ) : (
                      <div className="space-y-2">
                        {displayGroups.map((group) => {
                          const primaryRec = group.records[0];
                          const isGroupedMultiple = group.records.length > 1;
                          const isExpanded = expandedHistoryGroupIds.includes(group.groupId);

                          const badgeStyle =
                            group.type === 'BANCO_HORAS'
                              ? 'bg-teal-50 text-teal-700 border border-teal-200'
                              : group.type === 'FOLGA'
                              ? 'bg-slate-100 text-slate-600 border border-slate-200'
                              : group.type === 'FALTA'
                              ? 'bg-rose-50 text-rose-700 border border-rose-200'
                              : group.type === 'ATESTADO' || group.type === 'FERIAS'
                              ? 'bg-sky-50 text-sky-700 border border-sky-200'
                              : 'bg-indigo-50 text-indigo-700 border border-indigo-200';

                          const typeHumanLabel =
                            group.type === 'FERIAS'
                              ? 'Férias'
                              : group.type === 'ATESTADO'
                              ? 'Atestado Médico'
                              : group.type === 'FOLGA'
                              ? 'Folga'
                              : group.type === 'FALTA'
                              ? 'Falta'
                              : group.type === 'BANCO_HORAS'
                              ? 'Banco de Horas (BH)'
                              : group.type === 'TROCA'
                              ? 'Permuta / Troca'
                              : group.type;

                          const recordWithAttachment =
                            group.records.find((r) => Boolean(r.attachmentBase64)) || primaryRec;
                          const groupCid = group.records.find((r) => Boolean(r.cid))?.cid;

                          return (
                            <div
                              key={group.groupId}
                              className="p-3.5 rounded-xl border border-slate-200 bg-white space-y-2.5"
                            >
                              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                                <div className="space-y-1">
                                  <div className="flex flex-wrap items-center gap-2">
                                    <span
                                      className={`rounded-md px-2 py-0.5 text-xs font-semibold ${badgeStyle}`}
                                    >
                                      {typeHumanLabel}
                                    </span>
                                    <span className="text-xs font-semibold text-slate-900 tabular-nums">
                                      {group.daysCount > 1
                                        ? `${formatShortPtBr(group.startDate)} a ${formatShortPtBr(
                                            group.endDate
                                          )} (${group.daysCount} dias)`
                                        : `${formatDateWithWeekdayPtBr(group.startDate)} (1 dia)`}
                                    </span>
                                    {groupCid && (
                                      <span className="text-xs font-semibold text-slate-600 tabular-nums">
                                        · CID: {groupCid}
                                      </span>
                                    )}
                                  </div>

                                  {(group.type === 'ATESTADO' || group.type === 'FERIAS') &&
                                    employee &&
                                    (() => {
                                      const recCalc = calculateLeaveAndNextShift(
                                        employee,
                                        state.schedules,
                                        group.startDate,
                                        group.daysCount
                                      );
                                      return (
                                        <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600 bg-slate-50 px-2.5 py-1 rounded-lg border border-slate-200 tabular-nums">
                                          <span>
                                            Término: <strong className="text-slate-900">{recCalc.endDateFormatted}</strong>
                                          </span>
                                          <span aria-hidden="true">·</span>
                                          <span>
                                            Próximo Plantão:{' '}
                                            <strong className="text-teal-700">
                                              {recCalc.nextShiftDateFormatted}
                                            </strong>
                                          </span>
                                        </div>
                                      );
                                    })()}

                                  <p className="text-xs text-slate-600">{primaryRec.reason}</p>
                                  <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                                    <span>
                                      Responsável:{' '}
                                      <strong className="text-slate-700">
                                        {primaryRec.registeredBy ||
                                          state.manager.name ||
                                          'Gestor Responsável'}
                                      </strong>
                                    </span>
                                    {primaryRec.createdAt && (
                                      <>
                                        <span>·</span>
                                        <span className="tabular-nums">
                                          {new Date(primaryRec.createdAt).toLocaleString('pt-BR')}
                                        </span>
                                      </>
                                    )}
                                  </div>
                                </div>

                                <div className="flex flex-wrap items-center gap-2 shrink-0">
                                  {isGroupedMultiple && (
                                    <button
                                      type="button"
                                      onClick={() => toggleHistoryGroupExpand(group.groupId)}
                                      className="px-2.5 py-1.5 rounded-lg bg-white border border-slate-300 text-slate-700 hover:bg-slate-50 text-xs font-medium cursor-pointer tabular-nums"
                                    >
                                      {isExpanded
                                        ? 'Ocultar dias'
                                        : `Detalhar (${group.records.length} dias)`}
                                    </button>
                                  )}

                                  {group.type === 'FALTA' && (
                                    <>
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setAtestadoStartDate(group.startDate);
                                          setAtestadoDays(group.daysCount || 1);
                                          setActiveSubModal('ATESTADO');
                                        }}
                                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white border border-slate-300 hover:bg-slate-50 text-slate-700 text-xs font-medium cursor-pointer"
                                      >
                                        <FileWarning className="w-3.5 h-3.5 text-sky-600" />
                                        <span>Entregou Atestado</span>
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setBhDate(group.startDate);
                                          setBhDays(group.daysCount || 1);
                                          setBhPeriodMode('DIA_TODO');
                                          setBhHoursPerDay(fullShiftHours);
                                          setActiveSubModal('BH');
                                        }}
                                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white border border-slate-300 hover:bg-slate-50 text-slate-700 text-xs font-medium cursor-pointer"
                                      >
                                        <Clock className="w-3.5 h-3.5 text-teal-700" />
                                        <span>Converter em BH</span>
                                      </button>
                                    </>
                                  )}

                                  {recordWithAttachment.attachmentBase64 && (
                                    <>
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setPreviewRecord(recordWithAttachment);
                                          setActiveSubModal('PREVIEW_ANEXO');
                                        }}
                                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white border border-slate-300 hover:bg-slate-50 text-xs font-medium text-slate-700 cursor-pointer"
                                      >
                                        <Eye className="w-3.5 h-3.5 text-teal-700" />
                                        <span>Ver Atestado</span>
                                      </button>

                                      <a
                                        href={recordWithAttachment.attachmentBase64}
                                        download={
                                          recordWithAttachment.attachmentName ||
                                          `atestado_${recordWithAttachment.startDate}.png`
                                        }
                                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white border border-slate-300 text-slate-700 text-xs font-medium hover:bg-slate-50"
                                      >
                                        <Download className="w-3.5 h-3.5" />
                                      </a>
                                    </>
                                  )}
                                </div>
                              </div>

                              {isGroupedMultiple && isExpanded && (
                                <div className="pt-2 border-t border-slate-100 divide-y divide-slate-100">
                                  {group.records.map((subRec) => (
                                    <div
                                      key={subRec.id}
                                      className="py-1.5 flex items-center justify-between text-xs text-slate-600 tabular-nums"
                                    >
                                      <span>
                                        {formatDateWithWeekdayPtBr(subRec.startDate)} ·{' '}
                                        {subRec.reason}
                                      </span>
                                      <span className="text-slate-400">
                                        {subRec.daysCount || 1}d
                                      </span>
                                    </div>
                                  ))}
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </>
                );
              })()}
            </div>
          )}

          {/* Visualizador de Anexo de Atestado Médico */}
          {activeSubModal === 'PREVIEW_ANEXO' && previewRecord?.attachmentBase64 && (
            <div className="p-4 rounded-[10px] bg-white text-[#1C1917] border border-[#E7E2D9] space-y-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <FileText className="w-4 h-4 text-[#0C3A3E]" />
                  <span className="text-xs font-bold">
                    Anexo: {previewRecord.attachmentName || 'Documento Digitalizado'}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setActiveSubModal('NONE')}
                  className="text-xs text-[#57534E] hover:text-[#1C1917] cursor-pointer"
                >
                  Fechar Visualização
                </button>
              </div>
              <div className="bg-white rounded-xl p-2 max-h-[320px] overflow-auto flex justify-center">
                {previewRecord.attachmentMimeType === 'application/pdf' ? (
                  <iframe
                    src={previewRecord.attachmentBase64}
                    title="Visualização de Atestado PDF"
                    className="w-full h-64 border-0"
                  />
                ) : (
                  <img
                    src={previewRecord.attachmentBase64}
                    alt="Atestado Médico Anexado"
                    referrerPolicy="no-referrer"
                    className="max-h-[290px] w-auto object-contain rounded"
                  />
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
