import React, { useEffect, useState } from 'react';
import {
  ACCESS_ROLE_LABELS,
  AccessControlConfig,
  AccessRole,
  EscalaProState,
  HospitalUnit,
  ManagerProfile,
  NavigationContext,
  PRE_REGISTERED_MANAGER_ROLES,
  PRE_REGISTERED_SECTORS,
  PushNotificationConfig,
  TeamAccessMember,
  UnitShiftMode,
  UserAccount,
} from '../types';
import { usePWAInstall } from '../hooks/usePWAInstall';
import { Logo } from './Logo';
import {
  Bell,
  Building2,
  CalendarCheck,
  CalendarDays,
  Camera,
  CheckCircle2,
  Cloud,
  Download,
  FileSpreadsheet,
  Info,
  LogOut,
  Plus,
  Save,
  ShieldCheck,
  Smartphone,
  Trash2,
  UserCheck,
  UserPlus,
  Users,
} from 'lucide-react';

export type SettingsSectionTab = 'SETORES' | 'ADMINISTRACAO' | 'PERFIL' | 'NOTIFICACOES' | 'SOBRE';

interface SettingsPageProps {
  state: EscalaProState;
  currentUser?: UserAccount | null;
  initialSection?: SettingsSectionTab;
  onNavigate?: (updates: Partial<NavigationContext>) => void;
  onLogout?: () => void;
  onDeleteAccount?: () => Promise<void> | void;
  onUpdateManagerAndUnits: (manager: ManagerProfile, units: HospitalUnit[]) => void;
  onUpdatePushConfig: (pushConfig: PushNotificationConfig) => void;
  onUpdateAccessControl?: (updates: Partial<AccessControlConfig>) => void;
  onLoadDemoData: () => void;
  onOpenNewEmployeeForUnit?: (unitId: string) => void;
}

export const SettingsPage: React.FC<SettingsPageProps> = ({
  state,
  currentUser,
  initialSection = 'PERFIL',
  onNavigate,
  onLogout,
  onDeleteAccount,
  onUpdateManagerAndUnits,
  onUpdatePushConfig,
  onUpdateAccessControl,
  onOpenNewEmployeeForUnit,
}) => {
  const {
    isInstallable,
    isInstalled,
    isIOS,
    swActive,
    notificationPermission,
    installApp,
    requestPushPermission,
    triggerTestNotification,
  } = usePWAInstall();

  const [activeSettingsTab, setActiveSettingsTab] = useState<SettingsSectionTab>(initialSection);

  useEffect(() => {
    setActiveSettingsTab(initialSection);
  }, [initialSection]);

  const [name, setName] = useState(state.manager.name);
  const [hospitalName, setHospitalName] = useState(state.manager.hospitalName);
  const [role, setRole] = useState(state.manager.role);
  const [sectorName, setSectorName] = useState(state.manager.sectorName);
  const [avatarBase64, setAvatarBase64] = useState(state.manager.avatarBase64);
  const [units, setUnits] = useState<HospitalUnit[]>(state.units);

  const [pushConfig, setPushConfig] = useState<PushNotificationConfig>(state.pushConfig);
  const [saveFeedback, setSaveFeedback] = useState<string | null>(null);
  const [pushFeedback, setPushFeedback] = useState<string | null>(null);
  const [confirmingDeleteAccount, setConfirmingDeleteAccount] = useState(false);
  const [isDeletingAccount, setIsDeletingAccount] = useState(false);

  // Novo membro da equipe / líder de setor (RBAC)
  const [newMemberName, setNewMemberName] = useState('');
  const [newMemberEmail, setNewMemberEmail] = useState('');
  const [newMemberRole, setNewMemberRole] = useState<AccessRole>('LIDER');
  const [newMemberUnitIds, setNewMemberUnitIds] = useState<string[]>(() =>
    state.units[0] ? [state.units[0].id] : []
  );

  // Mantém a lista de setores em sincronia caso duplicatas sejam limpas ou atualizadas pela nuvem
  useEffect(() => {
    setUnits((prev) => {
      const emptyDrafts = prev.filter((u) => u.name.trim().length === 0);
      return [...state.units, ...emptyDrafts];
    });
  }, [state.units]);

  useEffect(() => {
    setName(state.manager.name);
    setHospitalName(state.manager.hospitalName);
    setRole(state.manager.role);
    setSectorName(state.manager.sectorName);
    setAvatarBase64(state.manager.avatarBase64);
  }, [
    state.manager.name,
    state.manager.hospitalName,
    state.manager.role,
    state.manager.sectorName,
    state.manager.avatarBase64,
  ]);

  const handlePhotoUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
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

  const syncValidUnitsToApp = (candidateUnits: HospitalUnit[]) => {
    const validUnits = candidateUnits
      .map((u) => ({ ...u, name: u.name.trim() }))
      .filter((u) => u.name.length > 0);
    if (validUnits.length === 0) return;
    onUpdateManagerAndUnits(
      {
        name: name.trim() || state.manager.name,
        hospitalName: hospitalName.trim() || state.manager.hospitalName,
        role: role.trim() || state.manager.role,
        sectorName: sectorName.trim() || state.manager.sectorName,
        avatarBase64,
        onboardingCompleted: true,
      },
      validUnits
    );
  };

  const handleAddUnit = () => {
    const newUnit: HospitalUnit = {
      id: `unit-${Date.now()}`,
      name: '',
      shiftMode: '24H',
      minStaffDay: 2,
      minStaffNight: 1,
    };
    setUnits((prev) => [...prev, newUnit]);
  };

  const handleQuickAddPresetUnit = (presetName: string, mode: UnitShiftMode = 'DIURNO') => {
    const exists = units.some(
      (u) => u.name.trim().toLowerCase() === presetName.trim().toLowerCase()
    );
    if (exists) return;
    const newUnit: HospitalUnit = {
      id: `unit-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
      name: presetName,
      shiftMode: mode,
      minStaffDay: 1,
      minStaffNight: mode === '24H' ? 1 : 0,
    };
    const nextUnits = [...units, newUnit];
    setUnits(nextUnits);
    syncValidUnitsToApp(nextUnits);
    setSaveFeedback(
      `Setor "${presetName}" adicionado! Ele já está disponível nas escalas, no painel inicial e no cadastro de funcionários.`
    );
    setTimeout(() => setSaveFeedback(null), 4000);
  };

  const handleRemoveUnit = (unitId: string) => {
    if (units.length <= 1) return;
    const removedUnit = units.find((u) => u.id === unitId);
    const nextUnits = units.filter((u) => u.id !== unitId);
    setUnits(nextUnits);
    syncValidUnitsToApp(nextUnits);
    setSaveFeedback(
      removedUnit?.name
        ? `Setor "${removedUnit.name}" removido da estrutura hospitalar.`
        : 'Setor removido com sucesso!'
    );
    setTimeout(() => setSaveFeedback(null), 4000);
  };

  const handleUnitChange = <K extends keyof HospitalUnit>(
    unitId: string,
    field: K,
    value: HospitalUnit[K]
  ) => {
    const nextUnits = units.map((u) => {
      if (u.id !== unitId) return u;
      const updated = { ...u, [field]: value };
      if (field === 'shiftMode') {
        if (value === 'DIURNO') updated.minStaffNight = 0;
        if (value === 'NOTURNO') updated.minStaffDay = 0;
      }
      return updated;
    });
    setUnits(nextUnits);
    syncValidUnitsToApp(nextUnits);
  };

  const handleSaveSettings = (e: React.FormEvent) => {
    e.preventDefault();
    const validUnits = units
      .map((u) => ({ ...u, name: u.name.trim() }))
      .filter((u) => u.name.length > 0);
    const finalUnits = validUnits.length > 0 ? validUnits : state.units;
    setUnits(finalUnits);
    onUpdateManagerAndUnits(
      {
        name: name.trim(),
        hospitalName: hospitalName.trim(),
        role: role.trim(),
        sectorName: sectorName.trim(),
        avatarBase64,
        onboardingCompleted: true,
      },
      finalUnits
    );
    onUpdatePushConfig(pushConfig);
    setSaveFeedback('Alterações salvas e sincronizadas com sucesso na sua conta!');
    setTimeout(() => setSaveFeedback(null), 4000);
  };

  const handleAddTeamMemberPermission = (e: React.FormEvent) => {
    e.preventDefault();
    if (!onUpdateAccessControl || !newMemberName.trim() || !newMemberEmail.trim()) return;
    const existingMembers = state.accessControl?.teamMembers || [];
    const newEntry: TeamAccessMember = {
      id: `perm-${Date.now()}`,
      name: newMemberName.trim(),
      email: newMemberEmail.trim().toLowerCase(),
      accessRole: newMemberRole,
      allowedUnitIds:
        newMemberRole === 'ADMINISTRADOR'
          ? state.units.map((u) => u.id)
          : newMemberUnitIds.length > 0
          ? newMemberUnitIds
          : state.units[0]
          ? [state.units[0].id]
          : [],
      active: true,
      createdAt: new Date().toISOString(),
    };
    onUpdateAccessControl({
      teamMembers: [...existingMembers, newEntry],
    });
    setNewMemberName('');
    setNewMemberEmail('');
    setSaveFeedback(
      `Permissão de ${ACCESS_ROLE_LABELS[newMemberRole]} cadastrada para ${newEntry.name} (${newEntry.email}).`
    );
    setTimeout(() => setSaveFeedback(null), 4000);
  };

  const handleRemoveTeamMemberPermission = (memberId: string) => {
    if (!onUpdateAccessControl) return;
    const existingMembers = state.accessControl?.teamMembers || [];
    onUpdateAccessControl({
      teamMembers: existingMembers.filter((m) => m.id !== memberId),
    });
  };

  const handleActivatePush = async () => {
    const result = await requestPushPermission();
    if (result === 'granted') {
      const next = { ...pushConfig, enabled: true };
      setPushConfig(next);
      onUpdatePushConfig(next);
      setPushFeedback(
        'Permissão concedida! Notificações na tela bloqueada ativadas neste dispositivo.'
      );
    } else {
      setPushFeedback(
        'A permissão de notificação foi bloqueada ou negada pelo navegador. Verifique as permissões do site.'
      );
    }
    setTimeout(() => setPushFeedback(null), 5000);
  };

  const handleTestLockScreenNotification = async (delayMs: number) => {
    const res = await triggerTestNotification(
      `EscalaPro · ${hospitalName || 'Alerta de Plantão'}`,
      `Atenção ${name || 'Gestor'}: Verificação de cobertura de turno do setor ${sectorName} concluída. Toque para abrir a escala.`,
      delayMs
    );
    setPushFeedback(res.message);
    setTimeout(() => setPushFeedback(null), 6500);
  };

  const permissionLabel =
    notificationPermission === 'granted'
      ? 'Concedida'
      : notificationPermission === 'denied'
      ? 'Bloqueada'
      : 'Pendente';

  return (
    <div className="space-y-6">
      {saveFeedback && (
        <div className="p-4 rounded-2xl bg-emerald-50 border border-emerald-200 text-emerald-900 text-xs font-bold flex items-center gap-2 shadow-xs">
          <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
          <span>{saveFeedback}</span>
        </div>
      )}

      {/* BARRA DE NAVEGAÇÃO INTERNA DOS MÓDULOS DE ESTRUTURA, ADMINISTRAÇÃO E PERFIL */}
      <div className="grid grid-cols-2 sm:grid-cols-5 gap-1.5 bg-white p-1.5 rounded-2xl border border-slate-200/90 shadow-xs">
        <button
          type="button"
          onClick={() => setActiveSettingsTab('SETORES')}
          className={`flex items-center justify-center gap-2 py-2.5 px-3 rounded-xl text-xs font-bold transition-all cursor-pointer ${
            activeSettingsTab === 'SETORES'
              ? 'bg-blue-600 text-white shadow-xs'
              : 'text-slate-600 hover:text-slate-900 hover:bg-slate-50'
          }`}
        >
          <Building2 className="w-4 h-4 shrink-0" />
          <span className="truncate">Setores & Lotação</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveSettingsTab('ADMINISTRACAO')}
          className={`flex items-center justify-center gap-2 py-2.5 px-3 rounded-xl text-xs font-bold transition-all cursor-pointer ${
            activeSettingsTab === 'ADMINISTRACAO'
              ? 'bg-blue-600 text-white shadow-xs'
              : 'text-slate-600 hover:text-slate-900 hover:bg-slate-50'
          }`}
        >
          <ShieldCheck className="w-4 h-4 shrink-0" />
          <span className="truncate">Administração & RBAC</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveSettingsTab('PERFIL')}
          className={`flex items-center justify-center gap-2 py-2.5 px-3 rounded-xl text-xs font-bold transition-all cursor-pointer ${
            activeSettingsTab === 'PERFIL'
              ? 'bg-blue-600 text-white shadow-xs'
              : 'text-slate-600 hover:text-slate-900 hover:bg-slate-50'
          }`}
        >
          <UserCheck className="w-4 h-4 shrink-0" />
          <span className="truncate">Perfil & Hospital</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveSettingsTab('NOTIFICACOES')}
          className={`flex items-center justify-center gap-2 py-2.5 px-3 rounded-xl text-xs font-bold transition-all cursor-pointer ${
            activeSettingsTab === 'NOTIFICACOES'
              ? 'bg-blue-600 text-white shadow-xs'
              : 'text-slate-600 hover:text-slate-900 hover:bg-slate-50'
          }`}
        >
          <Bell className="w-4 h-4 shrink-0" />
          <span className="truncate">Notificações & PWA</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveSettingsTab('SOBRE')}
          className={`col-span-2 sm:col-span-1 flex items-center justify-center gap-2 py-2.5 px-3 rounded-xl text-xs font-bold transition-all cursor-pointer ${
            activeSettingsTab === 'SOBRE'
              ? 'bg-blue-600 text-white shadow-xs'
              : 'text-slate-600 hover:text-slate-900 hover:bg-slate-50'
          }`}
        >
          <Info className="w-4 h-4 shrink-0" />
          <span className="truncate">Sobre o Sistema</span>
        </button>
      </div>

      {/* ABA 1: GESTÃO DE SETORES E DIMENSIONAMENTO MÍNIMO */}
      {activeSettingsTab === 'SETORES' && (
        <form onSubmit={handleSaveSettings} className="space-y-6">
          <section className="bg-white rounded-2xl border border-slate-200/90 shadow-xs p-5 md:p-6 space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-4">
              <div className="flex items-center gap-3">
                <div className="w-11 h-11 rounded-2xl bg-blue-50 border border-blue-200/80 text-blue-600 flex items-center justify-center shrink-0">
                  <Building2 className="w-5 h-5" />
                </div>
                <div>
                  <h2 className="text-lg font-extrabold text-slate-900">
                    Setores Hospitalares e Dimensionamento ({units.length})
                  </h2>
                  <p className="text-xs text-slate-500">
                    Configure os setores, regime de funcionamento (24h, Diurno ou Noturno) e o quadro mínimo exigido por turno
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {!units.some((u) => u.name.trim().toLowerCase() === 'recebimento') && (
                  <button
                    type="button"
                    onClick={() => handleQuickAddPresetUnit('Recebimento', 'DIURNO')}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-blue-50 hover:bg-blue-100 text-blue-700 border border-blue-200 text-xs font-bold cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>+ Recebimento</span>
                  </button>
                )}
                {!units.some((u) => u.name.trim().toLowerCase() === 'almoxarifado') && (
                  <button
                    type="button"
                    onClick={() => handleQuickAddPresetUnit('Almoxarifado', 'DIURNO')}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-blue-50 hover:bg-blue-100 text-blue-700 border border-blue-200 text-xs font-bold cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>+ Almoxarifado</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleAddUnit}
                  className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold shadow-xs cursor-pointer"
                >
                  <Plus className="w-4 h-4" />
                  <span>Novo Setor / Unidade</span>
                </button>
              </div>
            </div>

            <div className="space-y-3">
              {units.map((u, idx) => {
                const unitEmployees = state.employees.filter(
                  (e) => e.active && e.unitId === u.id
                );
                const dayCount = unitEmployees.filter((e) => e.defaultShift === 'Diurno').length;
                const nightCount = unitEmployees.filter((e) => e.defaultShift === 'Noturno').length;
                return (
                  <div
                    key={u.id}
                    className="p-4 rounded-2xl bg-slate-50/80 border border-slate-200/90 space-y-3 hover:border-blue-200 transition-colors"
                  >
                    <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
                      <div className="md:col-span-5">
                        <label className="block text-xs font-bold text-slate-700 mb-1">
                          Nome do Setor / Unidade #{idx + 1}
                        </label>
                        <input
                          type="text"
                          required
                          value={u.name}
                          onChange={(e) => handleUnitChange(u.id, 'name', e.target.value)}
                          placeholder="Ex: Farmácia Central, UTI Adulto, Recebimento..."
                          className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 bg-white text-base text-slate-900 focus:outline-none focus:border-blue-600"
                        />
                      </div>

                      <div className="md:col-span-3">
                        <label className="block text-xs font-bold text-slate-700 mb-1">
                          Funcionamento
                        </label>
                        <select
                          value={u.shiftMode}
                          onChange={(e) =>
                            handleUnitChange(u.id, 'shiftMode', e.target.value as UnitShiftMode)
                          }
                          className="w-full px-3 py-2.5 rounded-xl border border-slate-300 bg-white text-base text-slate-900 focus:outline-none focus:border-blue-600"
                        >
                          <option value="24H">24h (Diurno + Noturno)</option>
                          <option value="DIURNO">Apenas Diurno</option>
                          <option value="NOTURNO">Apenas Noturno</option>
                        </select>
                      </div>

                      <div className="md:col-span-2">
                        <label className="block text-xs font-bold text-slate-700 mb-1">
                          Mín. Diurno
                        </label>
                        <input
                          type="number"
                          min={0}
                          max={50}
                          disabled={u.shiftMode === 'NOTURNO'}
                          value={u.minStaffDay}
                          onChange={(e) =>
                            handleUnitChange(u.id, 'minStaffDay', Number(e.target.value))
                          }
                          className="w-full px-3 py-2.5 rounded-xl border border-slate-300 bg-white text-base text-slate-900 tabular-nums disabled:bg-slate-100"
                        />
                      </div>

                      <div className="md:col-span-1">
                        <label className="block text-xs font-bold text-slate-700 mb-1">
                          Mín. Not.
                        </label>
                        <input
                          type="number"
                          min={0}
                          max={50}
                          disabled={u.shiftMode === 'DIURNO'}
                          value={u.minStaffNight}
                          onChange={(e) =>
                            handleUnitChange(u.id, 'minStaffNight', Number(e.target.value))
                          }
                          className="w-full px-3 py-2.5 rounded-xl border border-slate-300 bg-white text-base text-slate-900 tabular-nums disabled:bg-slate-100"
                        />
                      </div>

                      <div className="md:col-span-1 flex justify-end">
                        <button
                          type="button"
                          disabled={units.length <= 1}
                          onClick={() => handleRemoveUnit(u.id)}
                          className="p-2.5 rounded-xl border border-red-200 text-red-600 hover:bg-red-50 disabled:opacity-30 cursor-pointer"
                          title="Remover setor"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </div>

                    {u.name.trim().length > 0 && (
                      <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-slate-200/80 text-xs">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="px-2.5 py-1 rounded-lg bg-white border border-slate-200 font-bold text-slate-800">
                            {unitEmployees.length} funcionário(s) ativo(s)
                          </span>
                          <span className="px-2.5 py-1 rounded-lg bg-blue-50 border border-blue-200/70 font-semibold text-blue-800">
                            Diurno: {dayCount} · Meta mín: {u.minStaffDay}/dia
                          </span>
                          {u.shiftMode !== 'DIURNO' && (
                            <span className="px-2.5 py-1 rounded-lg bg-slate-200/70 border border-slate-300 font-semibold text-slate-800">
                              Noturno: {nightCount} · Meta mín: {u.minStaffNight}/noite
                            </span>
                          )}
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                          {onNavigate && (
                            <>
                              <button
                                type="button"
                                onClick={() =>
                                  onNavigate({
                                    activePage: 'escala',
                                    selectedUnitFilter: u.id,
                                  })
                                }
                                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white hover:bg-slate-100 text-slate-700 border border-slate-200 font-bold cursor-pointer"
                              >
                                <CalendarDays className="w-3.5 h-3.5 text-blue-600" />
                                <span>Abrir Escala do Setor</span>
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  onNavigate({
                                    activePage: 'colaboradores',
                                    selectedUnitFilter: u.id,
                                  })
                                }
                                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white hover:bg-slate-100 text-slate-700 border border-slate-200 font-bold cursor-pointer"
                              >
                                <Users className="w-3.5 h-3.5 text-blue-600" />
                                <span>Ver Equipe</span>
                              </button>
                            </>
                          )}
                          {onOpenNewEmployeeForUnit && (
                            <button
                              type="button"
                              onClick={() => onOpenNewEmployeeForUnit(u.id)}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white font-bold cursor-pointer"
                            >
                              <UserPlus className="w-3.5 h-3.5" />
                              <span>+ Funcionário em {u.name}</span>
                            </button>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            <div className="flex justify-end pt-4 border-t border-slate-100">
              <button
                type="submit"
                className="inline-flex items-center gap-2 px-6 py-3 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-sm font-bold transition-colors shadow-xs cursor-pointer"
              >
                <Save className="w-4 h-4" />
                <span>Salvar Estrutura de Setores</span>
              </button>
            </div>
          </section>
        </form>
      )}

      {/* ABA 2: ADMINISTRAÇÃO, PERMISSÕES RBAC E LÍDERES DE SETOR */}
      {activeSettingsTab === 'ADMINISTRACAO' && (
        <div className="space-y-6">
          {onUpdateAccessControl && (
            <section className="bg-white rounded-2xl border border-slate-200/90 shadow-xs p-5 md:p-6 space-y-5">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 pb-4">
                <div className="flex items-center gap-3">
                  <div className="w-11 h-11 rounded-2xl bg-blue-50 border border-blue-200/80 text-blue-600 flex items-center justify-center shrink-0">
                    <ShieldCheck className="w-5 h-5" />
                  </div>
                  <div>
                    <h2 className="text-lg font-extrabold text-slate-900">
                      Controle de Acesso e Perfis (RBAC Hospitalar)
                    </h2>
                    <p className="text-xs text-slate-500">
                      Alterne a visualização ou defina líderes responsáveis por setores específicos
                    </p>
                  </div>
                </div>
                <span className="px-3 py-1.5 rounded-xl bg-blue-50 border border-blue-200 text-blue-800 text-xs font-extrabold">
                  Perfil Ativo:{' '}
                  {ACCESS_ROLE_LABELS[state.accessControl?.activeViewRole || 'ADMINISTRADOR']}
                </span>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                {(
                  [
                    {
                      roleKey: 'ADMINISTRADOR' as AccessRole,
                      title: 'ADMINISTRADOR',
                      desc: 'Acesso completo a todos os módulos, setores, funcionários, banco de horas, escalas e administração.',
                    },
                    {
                      roleKey: 'LIDER' as AccessRole,
                      title: 'LÍDER DE SETOR',
                      desc: 'Gestão operacional restrita exclusivamente aos setores hospitalares sob sua responsabilidade.',
                    },
                    {
                      roleKey: 'COLABORADOR' as AccessRole,
                      title: 'FUNCIONÁRIO',
                      desc: 'Visualização somente leitura da própria escala mensal, banco de horas e prontuário individual.',
                    },
                  ]
                ).map((item) => {
                  const isCurrent =
                    (state.accessControl?.activeViewRole || 'ADMINISTRADOR') === item.roleKey;
                  return (
                    <button
                      key={item.roleKey}
                      type="button"
                      onClick={() =>
                        onUpdateAccessControl({
                          activeViewRole: item.roleKey,
                          activeLeaderUnitIds:
                            state.accessControl?.activeLeaderUnitIds &&
                            state.accessControl.activeLeaderUnitIds.length > 0
                              ? state.accessControl.activeLeaderUnitIds
                              : state.units.map((u) => u.id),
                          activeCollaboratorEmployeeId:
                            state.accessControl?.activeCollaboratorEmployeeId ||
                            state.employees.find((e) => e.active)?.id ||
                            undefined,
                        })
                      }
                      className={`p-4 rounded-2xl border text-left transition-all cursor-pointer ${
                        isCurrent
                          ? 'bg-blue-600 text-white border-blue-700 shadow-sm'
                          : 'bg-slate-50 text-slate-800 border-slate-200 hover:bg-slate-100'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-extrabold">{item.title}</span>
                        {isCurrent && (
                          <span className="px-2 py-0.5 rounded bg-white text-blue-700 text-[10px] font-extrabold">
                            ATIVO
                          </span>
                        )}
                      </div>
                      <p
                        className={`text-xs mt-1.5 leading-relaxed ${
                          isCurrent ? 'text-blue-100' : 'text-slate-600'
                        }`}
                      >
                        {item.desc}
                      </p>
                    </button>
                  );
                })}
              </div>

              {/* CADASTRO DE LÍDERES E PERMISSÕES POR SETOR */}
              <div className="pt-4 border-t border-slate-100 space-y-4">
                <div>
                  <h3 className="text-sm font-extrabold text-slate-900">
                    Credenciamento de Líderes de Setor e Usuários Autorizados
                  </h3>
                  <p className="text-xs text-slate-500">
                    Vincule e-mails de coordenadores, supervisores ou funcionários aos seus respectivos setores
                  </p>
                </div>

                <form
                  onSubmit={handleAddTeamMemberPermission}
                  className="p-4 rounded-2xl bg-slate-50 border border-slate-200 space-y-3"
                >
                  <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
                    <div className="md:col-span-4">
                      <label className="block text-xs font-bold text-slate-700 mb-1">
                        Nome do Profissional / Líder
                      </label>
                      <input
                        type="text"
                        required
                        value={newMemberName}
                        onChange={(e) => setNewMemberName(e.target.value)}
                        placeholder="Ex: Dra. Juliana Martins"
                        className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white text-base text-slate-900"
                      />
                    </div>
                    <div className="md:col-span-4">
                      <label className="block text-xs font-bold text-slate-700 mb-1">
                        E-mail Corporativo
                      </label>
                      <input
                        type="email"
                        required
                        value={newMemberEmail}
                        onChange={(e) => setNewMemberEmail(e.target.value)}
                        placeholder="email@hospital.com.br"
                        className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white text-base text-slate-900"
                      />
                    </div>
                    <div className="md:col-span-2">
                      <label className="block text-xs font-bold text-slate-700 mb-1">
                        Nível de Acesso
                      </label>
                      <select
                        value={newMemberRole}
                        onChange={(e) => setNewMemberRole(e.target.value as AccessRole)}
                        className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white text-base text-slate-900"
                      >
                        <option value="LIDER">Líder de Setor</option>
                        <option value="ADMINISTRADOR">Administrador</option>
                        <option value="COLABORADOR">Funcionário</option>
                      </select>
                    </div>
                    <div className="md:col-span-2">
                      <button
                        type="submit"
                        className="w-full flex items-center justify-center gap-1.5 px-3 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold cursor-pointer"
                      >
                        <Plus className="w-4 h-4" />
                        <span>Autorizar</span>
                      </button>
                    </div>
                  </div>

                  {newMemberRole !== 'ADMINISTRADOR' && (
                    <div className="pt-2">
                      <span className="block text-[11px] font-bold text-slate-600 mb-1.5">
                        Setores liberados para este perfil:
                      </span>
                      <div className="flex flex-wrap gap-1.5">
                        {state.units.map((u) => {
                          const checked = newMemberUnitIds.includes(u.id);
                          return (
                            <button
                              key={u.id}
                              type="button"
                              onClick={() =>
                                setNewMemberUnitIds((prev) =>
                                  checked
                                    ? prev.length > 1
                                      ? prev.filter((id) => id !== u.id)
                                      : prev
                                    : [...prev, u.id]
                                )
                              }
                              className={`px-2.5 py-1 rounded-lg text-xs font-bold border transition-colors cursor-pointer ${
                                checked
                                  ? 'bg-blue-600 text-white border-blue-700'
                                  : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
                              }`}
                            >
                              {checked ? '✓ ' : ''}
                              {u.name}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </form>

                {/* Lista de membros cadastrados */}
                {(state.accessControl?.teamMembers || []).length > 0 && (
                  <div className="space-y-2">
                    {(state.accessControl?.teamMembers || []).map((member) => {
                      const unitNames = state.units
                        .filter((u) => member.allowedUnitIds.includes(u.id))
                        .map((u) => u.name)
                        .join(', ');
                      return (
                        <div
                          key={member.id}
                          className="p-3.5 rounded-xl bg-white border border-slate-200 flex flex-wrap items-center justify-between gap-3"
                        >
                          <div>
                            <div className="flex items-center gap-2">
                              <span className="text-xs font-extrabold text-slate-900">
                                {member.name}
                              </span>
                              <span className="px-2 py-0.5 rounded-md bg-blue-50 text-blue-700 border border-blue-200 text-[10px] font-bold">
                                {ACCESS_ROLE_LABELS[member.accessRole]}
                              </span>
                            </div>
                            <p className="text-[11px] text-slate-500 mt-0.5">
                              {member.email} · Setores:{' '}
                              <strong className="text-slate-700">
                                {member.accessRole === 'ADMINISTRADOR'
                                  ? 'Todos os setores'
                                  : unitNames || 'Geral'}
                              </strong>
                            </p>
                          </div>
                          <button
                            type="button"
                            onClick={() => handleRemoveTeamMemberPermission(member.id)}
                            className="p-2 rounded-lg text-red-600 hover:bg-red-50 border border-red-200/70 text-xs font-bold cursor-pointer"
                            title="Revogar acesso"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </section>
          )}
        </div>
      )}

      {/* ABA 3: PERFIL DO GESTOR, DADOS DO HOSPITAL E CONTA */}
      {activeSettingsTab === 'PERFIL' && (
        <div className="space-y-6">
          {/* CONTA DO USUÁRIO LOGADO, TROCAR DE CONTA & APAGAR CONTA */}
          {currentUser && (
            <section className="bg-slate-900 text-white rounded-2xl border border-slate-800 p-5 space-y-4 shadow-xs">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div className="flex items-center gap-3.5">
                  <div className="w-11 h-11 rounded-2xl bg-blue-600 text-white flex items-center justify-center font-bold text-sm shrink-0">
                    {(currentUser.name || 'U').slice(0, 2).toUpperCase()}
                  </div>
                  <div>
                    <div className="flex items-center gap-2">
                      <h2 className="text-sm md:text-base font-bold text-white">
                        {currentUser.name}
                      </h2>
                      <span className="px-2 py-0.5 rounded bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 text-[10px] font-bold">
                        Conta Sincronizada
                      </span>
                    </div>
                    <p className="text-xs text-slate-400">{currentUser.email}</p>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2.5 shrink-0">
                  {onLogout && (
                    <button
                      type="button"
                      onClick={onLogout}
                      className="inline-flex items-center justify-center gap-2 px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 text-xs font-bold transition-colors cursor-pointer"
                    >
                      <LogOut className="w-4 h-4" />
                      <span>Trocar de Conta / Sair</span>
                    </button>
                  )}

                  {onDeleteAccount && (
                    <button
                      type="button"
                      onClick={() => setConfirmingDeleteAccount((prev) => !prev)}
                      className="inline-flex items-center justify-center gap-2 px-4 py-2 rounded-xl bg-red-950/70 hover:bg-red-900 text-red-200 border border-red-800/80 text-xs font-bold transition-colors cursor-pointer"
                    >
                      <Trash2 className="w-4 h-4" />
                      <span>Apagar Minha Conta</span>
                    </button>
                  )}
                </div>
              </div>

              {confirmingDeleteAccount && onDeleteAccount && (
                <div className="p-4 rounded-xl bg-red-950/60 border border-red-800/80 flex flex-col md:flex-row md:items-center justify-between gap-4">
                  <div>
                    <h3 className="text-xs md:text-sm font-bold text-red-200">
                      Tem certeza que deseja apagar sua conta ({currentUser.email})?
                    </h3>
                    <p className="text-xs text-red-300/90 mt-0.5">
                      Todos os setores, colaboradores e escalas vinculados a esta conta serão
                      apagados na nuvem e neste aparelho, permitindo que você se cadastre novamente
                      do zero.
                    </p>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      disabled={isDeletingAccount}
                      onClick={() => setConfirmingDeleteAccount(false)}
                      className="px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-bold cursor-pointer"
                    >
                      Cancelar
                    </button>
                    <button
                      type="button"
                      disabled={isDeletingAccount}
                      onClick={async () => {
                        setIsDeletingAccount(true);
                        try {
                          await onDeleteAccount();
                        } finally {
                          setIsDeletingAccount(false);
                        }
                      }}
                      className="px-4 py-2 rounded-xl bg-red-600 hover:bg-red-500 text-white text-xs font-bold cursor-pointer disabled:opacity-60"
                    >
                      {isDeletingAccount ? 'Apagando Conta...' : 'Sim, Apagar Conta e Recadastrar'}
                    </button>
                  </div>
                </div>
              )}
            </section>
          )}

          <form onSubmit={handleSaveSettings} className="space-y-6">
            <section className="bg-white rounded-2xl border border-slate-200/90 shadow-xs p-5 md:p-6 space-y-5">
              <div className="flex items-center gap-2.5 border-b border-slate-100 pb-4">
                <UserCheck className="w-5 h-5 text-blue-600" />
                <h2 className="text-lg font-extrabold text-slate-900">
                  Perfil do Gestor e Identificação do Hospital
                </h2>
              </div>

              <div className="flex flex-col sm:flex-row items-center gap-4 p-4 rounded-2xl bg-slate-50 border border-slate-200">
                <div className="w-16 h-16 rounded-full bg-slate-900 text-white flex items-center justify-center overflow-hidden border-2 border-blue-600 shrink-0">
                  {avatarBase64 ? (
                    <img
                      src={avatarBase64}
                      alt={name}
                      referrerPolicy="no-referrer"
                      className="w-full h-full object-cover"
                    />
                  ) : (
                    <Camera className="w-6 h-6 text-slate-400" />
                  )}
                </div>
                <div>
                  <label className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl bg-white border border-slate-300 hover:bg-slate-100 text-xs font-bold text-slate-800 cursor-pointer">
                    <Camera className="w-4 h-4 text-blue-600" />
                    <span>Alterar Foto de Perfil</span>
                    <input
                      type="file"
                      accept="image/*"
                      onChange={handlePhotoUpload}
                      className="hidden"
                    />
                  </label>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">
                    Seu Nome Completo
                  </label>
                  <input
                    type="text"
                    required
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="Digite seu nome"
                    className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 bg-white text-base text-slate-900 focus:outline-none focus:border-blue-600"
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">
                    Hospital / Instituição de Saúde
                  </label>
                  <input
                    type="text"
                    required
                    value={hospitalName}
                    onChange={(e) => setHospitalName(e.target.value)}
                    placeholder="Nome da instituição"
                    className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 bg-white text-base text-slate-900 focus:outline-none focus:border-blue-600"
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">
                    Cargo / Função de Liderança
                  </label>
                  <input
                    type="text"
                    list="manager-roles-preset"
                    value={role}
                    onChange={(e) => setRole(e.target.value)}
                    placeholder="Escolha ou digite seu cargo"
                    className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 bg-white text-base text-slate-900 focus:outline-none focus:border-blue-600"
                  />
                  <datalist id="manager-roles-preset">
                    {PRE_REGISTERED_MANAGER_ROLES.map((r) => (
                      <option key={r} value={r} />
                    ))}
                  </datalist>
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">
                    Departamento / Setor Principal
                  </label>
                  <input
                    type="text"
                    list="sectors-preset"
                    value={sectorName}
                    onChange={(e) => setSectorName(e.target.value)}
                    placeholder="Escolha ou digite seu setor"
                    className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 bg-white text-base text-slate-900 focus:outline-none focus:border-blue-600"
                  />
                  <datalist id="sectors-preset">
                    {PRE_REGISTERED_SECTORS.map((s) => (
                      <option key={s} value={s} />
                    ))}
                  </datalist>
                </div>
              </div>

              <div className="flex justify-end pt-4 border-t border-slate-100">
                <button
                  type="submit"
                  className="inline-flex items-center gap-2 px-6 py-3 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-sm font-bold transition-colors shadow-xs cursor-pointer"
                >
                  <Save className="w-4 h-4" />
                  <span>Salvar Perfil</span>
                </button>
              </div>
            </section>
          </form>
        </div>
      )}

      {/* ABA 4: NOTIFICAÇÕES PUSH & INSTALAÇÃO PWA */}
      {activeSettingsTab === 'NOTIFICACOES' && (
        <section className="bg-white rounded-2xl border border-slate-200/90 shadow-xs p-5 md:p-6 space-y-5">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-slate-100 pb-4">
            <div className="flex items-center gap-3">
              <div className="w-11 h-11 rounded-2xl bg-blue-600 text-white flex items-center justify-center shrink-0">
                <Bell className="w-5 h-5" />
              </div>
              <div>
                <h2 className="text-lg font-extrabold text-slate-900">
                  Central de Notificações Push e Aplicativo Nativo
                </h2>
                <p className="text-xs text-slate-500">
                  Alertas em tempo real via Service Worker mesmo com a tela do celular bloqueada
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-3 text-xs">
              <div className="px-3 py-1.5 rounded-xl bg-slate-100 border border-slate-200 font-semibold text-slate-700">
                Permissão:{' '}
                <span
                  className={`font-bold ${
                    notificationPermission === 'granted'
                      ? 'text-emerald-700'
                      : notificationPermission === 'denied'
                      ? 'text-red-600'
                      : 'text-amber-700'
                  }`}
                >
                  {permissionLabel}
                </span>
              </div>

              <div className="px-3 py-1.5 rounded-xl bg-slate-100 border border-slate-200 font-semibold text-slate-700">
                Service Worker:{' '}
                <span className="font-bold text-blue-700">
                  {swActive ? 'Ativo' : 'Registrando...'}
                </span>
              </div>
            </div>
          </div>

          {pushFeedback && (
            <div className="p-3.5 rounded-xl bg-blue-50 border border-blue-200 text-blue-950 text-xs font-bold">
              {pushFeedback}
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <button
              type="button"
              onClick={handleActivatePush}
              className="flex items-center justify-center gap-2 px-4 py-3 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold transition-colors cursor-pointer"
            >
              <ShieldCheck className="w-4 h-4" />
              <span>Ativar Notificações neste Aparelho</span>
            </button>

            <button
              type="button"
              onClick={() => handleTestLockScreenNotification(0)}
              className="flex items-center justify-center gap-2 px-4 py-3 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold transition-colors cursor-pointer"
            >
              <Bell className="w-4 h-4 text-blue-400" />
              <span>Testar Notificação Imediata</span>
            </button>

            <button
              type="button"
              onClick={() => handleTestLockScreenNotification(5000)}
              className="flex items-center justify-center gap-2 px-4 py-3 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-xs font-bold transition-colors cursor-pointer"
            >
              <Smartphone className="w-4 h-4 text-blue-600" />
              <span>Testar na Tela Bloqueada (5s)</span>
            </button>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 pt-2">
            <div className="space-y-2.5 bg-slate-50 p-4 rounded-2xl border border-slate-200">
              <h3 className="text-xs font-bold text-slate-800">
                Regras Automáticas de Alerta
              </h3>

              <label className="flex items-center gap-2.5 text-xs text-slate-700 cursor-pointer py-1">
                <input
                  type="checkbox"
                  checked={pushConfig.alertUncoveredShift1hBefore}
                  onChange={(e) =>
                    setPushConfig((p) => ({
                      ...p,
                      alertUncoveredShift1hBefore: e.target.checked,
                    }))
                  }
                  className="w-4 h-4 accent-blue-600 rounded"
                />
                <span>
                  Avisar 1h antes da troca de turno se houver posto descoberto na unidade
                </span>
              </label>

              <label className="flex items-center gap-2.5 text-xs text-slate-700 cursor-pointer py-1">
                <input
                  type="checkbox"
                  checked={pushConfig.dailySummaryAt0630}
                  onChange={(e) =>
                    setPushConfig((p) => ({
                      ...p,
                      dailySummaryAt0630: e.target.checked,
                    }))
                  }
                  className="w-4 h-4 accent-blue-600 rounded"
                />
                <span>Enviar resumo diário do plantão às 06:30</span>
              </label>

              <label className="flex items-center gap-2.5 text-xs text-slate-700 cursor-pointer py-1">
                <input
                  type="checkbox"
                  checked={pushConfig.instantCertificateAlert}
                  onChange={(e) =>
                    setPushConfig((p) => ({
                      ...p,
                      instantCertificateAlert: e.target.checked,
                    }))
                  }
                  className="w-4 h-4 accent-blue-600 rounded"
                />
                <span>Notificar imediatamente ao lançar atestado médico ou falta</span>
              </label>
            </div>

            <div className="space-y-2 bg-slate-50 p-4 rounded-2xl border border-slate-200">
              <label className="block text-xs font-bold text-slate-800">
                URL de Webhook / Chave VAPID Pública (Opcional)
              </label>
              <input
                type="text"
                value={pushConfig.webhookOrVapidKey}
                onChange={(e) =>
                  setPushConfig((p) => ({ ...p, webhookOrVapidKey: e.target.value }))
                }
                placeholder="Cole sua chave VAPID ou endpoint Webhook"
                className="w-full px-3.5 py-2 rounded-xl border border-slate-300 bg-white text-base text-slate-900"
              />
            </div>
          </div>

          <div className="p-4 rounded-2xl bg-slate-900 text-white flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="flex items-start gap-3">
              <Smartphone className="w-5 h-5 text-blue-400 shrink-0 mt-0.5" />
              <div>
                <h4 className="text-xs font-bold text-white">
                  Instalação como Aplicativo no Dispositivo
                </h4>
                {isInstalled ? (
                  <p className="text-xs text-emerald-400 mt-0.5">
                    O EscalaPro já está instalado e rodando em modo aplicativo!
                  </p>
                ) : isIOS ? (
                  <p className="text-xs text-slate-300 mt-0.5">
                    No iPhone / iOS: Toque em Compartilhar no Safari e escolha &quot;Adicionar à Tela de Início&quot;.
                  </p>
                ) : (
                  <p className="text-xs text-slate-300 mt-0.5">
                    Instale na tela inicial para acesso rápido e funcionamento mesmo sem sinal de internet.
                  </p>
                )}
              </div>
            </div>

            {!isInstalled && isInstallable && (
              <button
                type="button"
                onClick={installApp}
                className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold cursor-pointer shrink-0"
              >
                <Download className="w-4 h-4" />
                <span>Instalar Aplicativo</span>
              </button>
            )}
          </div>
        </section>
      )}

      {/* ABA 5: TELA EXCLUSIVA "SOBRE O SISTEMA" */}
      {activeSettingsTab === 'SOBRE' && (
        <section className="bg-white rounded-2xl border border-slate-200/90 shadow-xs p-6 md:p-8 space-y-6">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-slate-100 pb-6">
            <div className="flex items-center gap-4">
              <Logo size={54} />
              <div>
                <div className="flex items-center gap-2">
                  <h2 className="text-xl font-extrabold text-slate-900">
                    Escala<span className="text-blue-600">Pro</span> Enterprise
                  </h2>
                  <span className="px-2.5 py-0.5 rounded-md bg-blue-50 text-blue-800 border border-blue-200 text-xs font-bold">
                    SaaS Hospitalar Cloud & PWA
                  </span>
                </div>
                <p className="text-xs text-slate-500 mt-1">
                  Plataforma Profissional de Dimensionamento, Escalas Mensais e Gestão de Equipes Hospitalares
                </p>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="p-5 rounded-2xl bg-slate-50 border border-slate-200 space-y-2">
              <div className="w-10 h-10 rounded-xl bg-blue-600 text-white flex items-center justify-center">
                <Cloud className="w-5 h-5" />
              </div>
              <h3 className="text-sm font-bold text-slate-900">
                Sincronização Automática & Modo Offline
              </h3>
              <p className="text-xs text-slate-600 leading-relaxed">
                Sua conta salva automaticamente todas as suas unidades, colaboradores, escalas e
                ocorências na nuvem. Ao abrir o aplicativo no computador ou no celular, seus dados
                são sincronizados em tempo real.
              </p>
            </div>

            <div className="p-5 rounded-2xl bg-slate-50 border border-slate-200 space-y-2">
              <div className="w-10 h-10 rounded-xl bg-slate-900 text-blue-400 flex items-center justify-center">
                <Users className="w-5 h-5" />
              </div>
              <h3 className="text-sm font-bold text-slate-900">
                Controle de Acesso por Perfis (RBAC)
              </h3>
              <p className="text-xs text-slate-600 leading-relaxed">
                Suporte integrado aos perfis de Administrador, Líder de Setor (com acesso restrito
                aos setores designados) e Funcionário (consulta rápida da própria escala e banco de
                horas).
              </p>
            </div>

            <div className="p-5 rounded-2xl bg-slate-50 border border-slate-200 space-y-2">
              <div className="w-10 h-10 rounded-xl bg-amber-500 text-white flex items-center justify-center">
                <CalendarCheck className="w-5 h-5" />
              </div>
              <h3 className="text-sm font-bold text-slate-900">
                Cálculo Automático de Afastamentos e Cobertura
              </h3>
              <p className="text-xs text-slate-600 leading-relaxed">
                Ao registrar atestados médicos, declarações de horas, faltas, folgas BH ou férias, o
                sistema atualiza a grade mensal automaticamente e calcula o dia exato de retorno ao
                plantão conforme o regime (12x36, 5x2 ou 6x1).
              </p>
            </div>

            <div className="p-5 rounded-2xl bg-slate-50 border border-slate-200 space-y-2">
              <div className="w-10 h-10 rounded-xl bg-indigo-600 text-white flex items-center justify-center">
                <FileSpreadsheet className="w-5 h-5" />
              </div>
              <h3 className="text-sm font-bold text-slate-900">
                Grade Estilo Excel no Computador & Experiência Mobile Dedicada
              </h3>
              <p className="text-xs text-slate-600 leading-relaxed">
                Visão matricial completa de alta densidade no desktop e consulta rápida por dia ou
                por funcionário no celular, com importação e exportação em PDF, Word, Excel e JSON.
              </p>
            </div>
          </div>
        </section>
      )}
    </div>
  );
};
