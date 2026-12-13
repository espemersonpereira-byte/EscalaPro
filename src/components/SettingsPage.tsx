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
  UnitShiftMode,
  UserAccount,
} from '../types';
import { usePWAInstall } from '../hooks/usePWAInstall';
import { Logo } from './Logo';
import {
  Bell,
  Building2,
  CalendarCheck,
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
  onUpdateManagerAndUnits: (
    manager: ManagerProfile,
    units: HospitalUnit[]
  ) => Promise<boolean> | void;
  onUpdatePushConfig: (pushConfig: PushNotificationConfig) => void;
  onUpdateAccessControl?: (updates: Partial<AccessControlConfig>) => void;
  onLoadDemoData: () => void;
  onOpenNewEmployeeForUnit?: (unitId: string) => void;
}

export const SettingsPage: React.FC<SettingsPageProps> = ({
  state,
  currentUser,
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

  const [activeSettingsTab, setActiveSettingsTab] = useState<'PERFIL' | 'NOTIFICACOES' | 'SOBRE'>(
    'PERFIL'
  );

  const [name, setName] = useState(state.manager.name);
  const [hospitalName, setHospitalName] = useState(state.manager.hospitalName);
  const [role, setRole] = useState(state.manager.role);
  const [sectorName, setSectorName] = useState(state.manager.sectorName);
  const [avatarBase64, setAvatarBase64] = useState(state.manager.avatarBase64);
  const [units, setUnits] = useState<HospitalUnit[]>(state.units);

  const [pushConfig, setPushConfig] = useState<PushNotificationConfig>(state.pushConfig);
  const [saveFeedback, setSaveFeedback] = useState<string | null>(null);
  const [isSavingProfile, setIsSavingProfile] = useState<boolean>(false);
  const [pushFeedback, setPushFeedback] = useState<string | null>(null);
  const [confirmingDeleteAccount, setConfirmingDeleteAccount] = useState(false);
  const [isDeletingAccount, setIsDeletingAccount] = useState(false);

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
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement('canvas');
        const maxSize = 200;
        let width = img.width;
        let height = img.height;
        if (width > height) {
          if (width > maxSize) {
            height *= maxSize / width;
            width = maxSize;
          }
        } else if (height > maxSize) {
          width *= maxSize / height;
          height = maxSize;
        }
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        ctx?.drawImage(img, 0, 0, width, height);
        setAvatarBase64(canvas.toDataURL('image/jpeg', 0.8));
      };
      if (typeof ev.target?.result === 'string') {
        img.src = ev.target.result;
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
      `Setor "${presetName}" adicionado! Ele já está disponível nas escalas, no painel inicial e no cadastro de colaboradores.`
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
        ? `Setor "${removedUnit.name}" removido da sua estrutura.`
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
        if (value === 'DIURNO' || value === 'SEG_SEX') updated.minStaffNight = 0;
        if (value === 'NOTURNO') updated.minStaffDay = 0;
      }
      return updated;
    });
    setUnits(nextUnits);
    if (field === 'shiftMode') {
      syncValidUnitsToApp(nextUnits);
    }
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    const validUnits = units
      .map((u) => ({ ...u, name: u.name.trim() }))
      .filter((u) => u.name.length > 0);
    const finalUnits = validUnits.length > 0 ? validUnits : state.units;
    setUnits(finalUnits);
    setIsSavingProfile(true);
    try {
      const savedInCloud = await onUpdateManagerAndUnits(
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
      setSaveFeedback(
        savedInCloud === false
          ? 'Perfil salvo localmente neste aparelho. Será sincronizado na nuvem assim que houver conexão.'
          : 'Perfil e setores salvos e sincronizados na nuvem com sucesso!'
      );
      setTimeout(() => setSaveFeedback(null), 4000);
    } finally {
      setIsSavingProfile(false);
    }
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

      {/* BARRA DE ABAS SIMPLIFICADA (3 ABAS LIMPAS) */}
      <div className="grid grid-cols-3 gap-1 sm:gap-1.5 bg-white p-1 sm:p-1.5 rounded-2xl border border-slate-200/80 shadow-xs">
        <button
          type="button"
          onClick={() => setActiveSettingsTab('PERFIL')}
          className={`flex items-center justify-center gap-1 sm:gap-2 py-2.5 px-1.5 sm:px-3 rounded-xl text-[11px] sm:text-xs font-bold transition-all cursor-pointer min-w-0 ${
            activeSettingsTab === 'PERFIL'
              ? 'bg-[#0C3A3E] text-white shadow-xs'
              : 'text-slate-600 hover:text-slate-900 hover:bg-slate-50'
          }`}
        >
          <UserCheck className="w-3.5 h-3.5 sm:w-4 sm:h-4 shrink-0" />
          <span className="truncate">
            <span className="sm:hidden">Perfil</span>
            <span className="hidden sm:inline">Perfil &amp; Unidades</span>
          </span>
        </button>

        <button
          type="button"
          onClick={() => setActiveSettingsTab('NOTIFICACOES')}
          className={`flex items-center justify-center gap-1 sm:gap-2 py-2.5 px-1.5 sm:px-3 rounded-xl text-[11px] sm:text-xs font-bold transition-all cursor-pointer min-w-0 ${
            activeSettingsTab === 'NOTIFICACOES'
              ? 'bg-[#0C3A3E] text-white shadow-xs'
              : 'text-slate-600 hover:text-slate-900 hover:bg-slate-50'
          }`}
        >
          <Bell className="w-3.5 h-3.5 sm:w-4 sm:h-4 shrink-0" />
          <span className="truncate">
            <span className="sm:hidden">Alertas</span>
            <span className="hidden sm:inline">Notificações &amp; App</span>
          </span>
        </button>

        <button
          type="button"
          onClick={() => setActiveSettingsTab('SOBRE')}
          className={`flex items-center justify-center gap-1 sm:gap-2 py-2.5 px-1.5 sm:px-3 rounded-xl text-[11px] sm:text-xs font-bold transition-all cursor-pointer min-w-0 ${
            activeSettingsTab === 'SOBRE'
              ? 'bg-[#0C3A3E] text-white shadow-xs'
              : 'text-slate-600 hover:text-slate-900 hover:bg-slate-50'
          }`}
        >
          <Info className="w-3.5 h-3.5 sm:w-4 sm:h-4 shrink-0" />
          <span className="truncate">
            <span className="sm:hidden">Sobre</span>
            <span className="hidden sm:inline">Sobre o App</span>
          </span>
        </button>
      </div>

      {/* ABA 1: PERFIL, SETORES & PERFIL DE ACESSO */}
      {activeSettingsTab === 'PERFIL' && (
        <div className="space-y-6">
          {/* CONTA DO USUÁRIO LOGADO */}
          {currentUser && (
            <section className="bg-white text-[#1C1917] rounded-[10px] border border-[#E7E2D9] p-5 space-y-4 shadow-xs">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div className="flex items-center gap-3.5">
                  <div className="w-11 h-11 rounded-full bg-[#0C3A3E] text-white flex items-center justify-center font-display font-semibold text-sm shrink-0">
                    {(currentUser.name || 'U').slice(0, 2).toUpperCase()}
                  </div>
                  <div>
                    <div className="flex items-center gap-2">
                      <h2 className="text-sm md:text-base font-display font-semibold text-[#1C1917]">
                        {currentUser.name}
                      </h2>
                      <span className="px-2 py-0.5 rounded bg-[#EAF4F3] text-[#0C3A3E] border border-[#E7E2D9] text-[10px] font-bold">
                        Sincronizado na Nuvem
                      </span>
                    </div>
                    <p className="text-xs text-[#57534E]">{currentUser.email}</p>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2.5 shrink-0">
                  {onLogout && (
                    <button
                      type="button"
                      onClick={onLogout}
                      className="inline-flex items-center justify-center gap-2 px-4 py-2 rounded-xl bg-white hover:bg-[#F7F5F0] text-[#1C1917] border border-[#E7E2D9] text-xs font-bold transition-colors cursor-pointer"
                    >
                      <LogOut className="w-4 h-4" />
                      <span>Trocar de Conta / Sair</span>
                    </button>
                  )}

                  {onDeleteAccount && (
                    <button
                      type="button"
                      onClick={() => setConfirmingDeleteAccount((prev) => !prev)}
                      className="inline-flex items-center justify-center gap-2 px-4 py-2 rounded-xl bg-white hover:bg-[#FEF2F2] text-[#B91C1C] border border-[#E7E2D9] text-xs font-bold transition-colors cursor-pointer"
                    >
                      <Trash2 className="w-4 h-4" />
                      <span>Apagar Minha Conta</span>
                    </button>
                  )}
                </div>
              </div>

              {confirmingDeleteAccount && onDeleteAccount && (
                <div className="p-4 rounded-xl bg-[#FEF2F2] border border-[#FECACA] flex flex-col md:flex-row md:items-center justify-between gap-4">
                  <div>
                    <h3 className="text-xs md:text-sm font-bold text-[#B91C1C]">
                      Tem certeza que deseja apagar sua conta ({currentUser.email})?
                    </h3>
                    <p className="text-xs text-[#57534E] mt-0.5">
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
                      className="px-3.5 py-2 rounded-lg bg-white hover:bg-[#F7F5F0] text-[#1C1917] border border-[#E7E2D9] text-xs font-bold cursor-pointer"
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
                      className="px-4 py-2 rounded-lg bg-[#B91C1C] hover:opacity-90 text-white text-xs font-bold cursor-pointer disabled:opacity-60"
                    >
                      {isDeletingAccount ? 'Apagando Conta...' : 'Sim, Apagar Conta'}
                    </button>
                  </div>
                </div>
              )}
            </section>
          )}

          {/* FORMULÁRIO DE PERFIL DO GESTOR E UNIDADES */}
          <form onSubmit={handleSaveSettings} className="space-y-6">
            <section className="bg-white rounded-2xl border border-slate-200/80 shadow-xs p-5 md:p-6 space-y-5">
              <div className="flex items-center gap-2.5 border-b border-slate-100 pb-4">
                <UserCheck className="w-5 h-5 text-teal-600" />
                <h2 className="font-display text-[15px] font-semibold text-[#1C1917]">
                  Perfil do Gestor e Identificação do Hospital
                </h2>
              </div>

              <div className="flex flex-col sm:flex-row items-center gap-4 p-4 rounded-2xl bg-slate-50 border border-slate-200">
                <div className="w-16 h-16 rounded-full bg-[#0C3A3E] text-white flex items-center justify-center overflow-hidden border-2 border-[#147A7C] shrink-0">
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
                    <Camera className="w-4 h-4 text-teal-600" />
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
                    className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 bg-white text-base text-slate-900 focus:outline-none focus:border-teal-600"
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
                    className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 bg-white text-base text-slate-900 focus:outline-none focus:border-teal-600"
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
                    className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 bg-white text-base text-slate-900 focus:outline-none focus:border-teal-600"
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
                    className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 bg-white text-base text-slate-900 focus:outline-none focus:border-teal-600"
                  />
                  <datalist id="sectors-preset">
                    {PRE_REGISTERED_SECTORS.map((s) => (
                      <option key={s} value={s} />
                    ))}
                  </datalist>
                </div>
              </div>

              {/* UNIDADES / SETORES E LOTAÇÃO MÍNIMA */}
              <div className="pt-4 border-t border-slate-100 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="font-display text-sm font-semibold text-[#1C1917] flex items-center gap-2">
                      <Building2 className="w-4 h-4 text-teal-600" />
                      <span>Setores / Unidades e Cobertura Mínima</span>
                    </h3>
                    <p className="text-xs text-slate-500">
                      Adicione ou edite suas unidades e a quantidade mínima de colaboradores por turno
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {!units.some((u) => u.name.trim().toLowerCase() === 'recebimento') && (
                      <button
                        type="button"
                        onClick={() => handleQuickAddPresetUnit('Recebimento', 'SEG_SEX')}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white border border-slate-300 text-slate-700 hover:bg-slate-50 text-xs font-medium cursor-pointer"
                      >
                        <Plus className="w-3.5 h-3.5 text-teal-700" />
                        <span>+ Recebimento (Seg a Sex)</span>
                      </button>
                    )}
                    {!units.some((u) => u.name.trim().toLowerCase() === 'almoxarifado') && (
                      <button
                        type="button"
                        onClick={() => handleQuickAddPresetUnit('Almoxarifado', 'SEG_SEX')}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white border border-slate-300 text-slate-700 hover:bg-slate-50 text-xs font-medium cursor-pointer"
                      >
                        <Plus className="w-3.5 h-3.5 text-teal-700" />
                        <span>+ Almoxarifado (Seg a Sex)</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={handleAddUnit}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-[#0C3A3E] hover:bg-[#147A7C] text-white text-xs font-bold cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>Adicionar Setor</span>
                    </button>
                  </div>
                </div>

                <div className="space-y-3">
                  {units.map((u, idx) => {
                    const unitEmployeeCount = state.employees.filter(
                      (e) => e.active && e.unitId === u.id
                    ).length;
                    return (
                      <div
                        key={u.id}
                        className="p-3.5 rounded-2xl bg-slate-50 border border-slate-200 space-y-3"
                      >
                        <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
                          <div className="md:col-span-5">
                            <label className="block text-xs font-bold text-slate-700 mb-1">
                              Nome da Unidade #{idx + 1}
                            </label>
                            <input
                              type="text"
                              required
                              value={u.name}
                              onChange={(e) => handleUnitChange(u.id, 'name', e.target.value)}
                              onBlur={() => syncValidUnitsToApp(units)}
                              placeholder="Ex: Recebimento, Farmácia Central, Pronto Socorro..."
                              className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white text-base text-slate-900"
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
                              className="appearance-none w-full min-w-0 max-w-full box-border bg-white border border-slate-300 rounded-lg px-3 py-2 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-700"
                            >
                              <option value="24H">24h (Diurno + Noturno)</option>
                              <option value="DIURNO">Apenas Diurno (Todos os dias)</option>
                              <option value="SEG_SEX">Segunda a Sexta (Diurno 5x2)</option>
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
                              max={30}
                              disabled={u.shiftMode === 'NOTURNO'}
                              value={u.minStaffDay}
                              onChange={(e) =>
                                handleUnitChange(u.id, 'minStaffDay', Number(e.target.value))
                              }
                              onBlur={() => syncValidUnitsToApp(units)}
                              className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white text-sm text-slate-900 tabular-nums disabled:bg-slate-100"
                            />
                          </div>

                          <div className="md:col-span-1">
                            <label className="block text-xs font-bold text-slate-700 mb-1">
                              Mín. Not.
                            </label>
                            <input
                              type="number"
                              min={0}
                              max={30}
                              disabled={u.shiftMode === 'DIURNO' || u.shiftMode === 'SEG_SEX'}
                              value={u.minStaffNight}
                              onChange={(e) =>
                                handleUnitChange(u.id, 'minStaffNight', Number(e.target.value))
                              }
                              onBlur={() => syncValidUnitsToApp(units)}
                              className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white text-sm text-slate-900 tabular-nums disabled:bg-slate-100"
                            />
                          </div>

                          <div className="md:col-span-1 flex justify-end">
                            <button
                              type="button"
                              disabled={units.length <= 1}
                              onClick={() => handleRemoveUnit(u.id)}
                              className="p-2 rounded-xl border border-red-200 text-red-600 hover:bg-red-50 disabled:opacity-30 cursor-pointer"
                              title="Remover setor"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </div>
                        </div>

                        {u.name.trim().length > 0 && (
                          <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-200/70">
                            <span className="text-xs text-slate-500 font-medium">
                              Colaboradores ativos em{' '}
                              <strong className="text-slate-700">{u.name}</strong>:{' '}
                              <span className="font-bold text-teal-700">{unitEmployeeCount}</span>
                            </span>
                            {onOpenNewEmployeeForUnit && (
                              <button
                                type="button"
                                onClick={() => onOpenNewEmployeeForUnit(u.id)}
                                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white hover:bg-teal-50 text-teal-800 border border-teal-300 text-xs font-bold cursor-pointer transition-colors"
                              >
                                <UserPlus className="w-3.5 h-3.5 text-teal-600" />
                                <span>+ Cadastrar Colaborador em {u.name}</span>
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>

              <div className="flex justify-end pt-4 border-t border-slate-100">
                <button
                  type="submit"
                  disabled={isSavingProfile}
                  className="inline-flex items-center gap-2 px-6 py-3 rounded-xl bg-[#0C3A3E] hover:bg-[#147A7C] disabled:opacity-60 text-white text-sm font-bold transition-colors shadow-xs cursor-pointer"
                >
                  <Save className="w-4 h-4" />
                  <span>{isSavingProfile ? 'Salvando na nuvem...' : 'Salvar Perfil e Setores'}</span>
                </button>
              </div>
            </section>
          </form>

          {/* PERFIL DE ACESSO (ADMIN / LÍDER / COLABORADOR) — APENAS NO PERFIL */}
          {onUpdateAccessControl && (
            <section className="bg-white rounded-2xl border border-slate-200/80 shadow-xs p-5 md:p-6 space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 pb-3">
                <div className="flex items-center gap-2.5">
                  <ShieldCheck className="w-5 h-5 text-teal-600" />
                  <div>
                    <h2 className="text-base font-extrabold text-slate-900">
                      Perfil de Visualização do Sistema
                    </h2>
                    <p className="text-xs text-slate-500">
                      Alterne entre Administrador, Líder de Setor ou Colaborador
                    </p>
                  </div>
                </div>
                <span className="px-3 py-1 rounded-xl bg-teal-50 border border-teal-200 text-teal-800 text-xs font-bold">
                  Ativo: {ACCESS_ROLE_LABELS[state.accessControl?.activeViewRole || 'ADMINISTRADOR']}
                </span>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                {(
                  [
                    {
                      roleKey: 'ADMINISTRADOR' as AccessRole,
                      title: 'Administrador',
                      desc: 'Acesso completo a todos os setores, escalas, colaboradores e banco de horas.',
                    },
                    {
                      roleKey: 'LIDER' as AccessRole,
                      title: 'Líder de Setor',
                      desc: 'Foco operacional restrito aos setores sob sua responsabilidade.',
                    },
                    {
                      roleKey: 'COLABORADOR' as AccessRole,
                      title: 'Colaborador',
                      desc: 'Consulta rápida da própria escala mensal e saldo do banco de horas.',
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
                          ? 'bg-[#0C3A3E] text-white border-[#0C3A3E] shadow-xs'
                          : 'bg-slate-50 text-slate-800 border-slate-200 hover:bg-slate-100'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-bold">{item.title}</span>
                        {isCurrent && (
                          <span className="px-2 py-0.5 rounded bg-[#147A7C] text-white text-[10px] font-bold">
                            ATIVO
                          </span>
                        )}
                      </div>
                      <p
                        className={`text-xs mt-1.5 leading-relaxed ${
                          isCurrent ? 'text-white/70' : 'text-slate-600'
                        }`}
                      >
                        {item.desc}
                      </p>
                    </button>
                  );
                })}
              </div>
            </section>
          )}
        </div>
      )}

      {/* ABA 2: NOTIFICAÇÕES PUSH & APLICATIVO */}
      {activeSettingsTab === 'NOTIFICACOES' && (
        <section className="bg-white rounded-2xl border border-slate-200/80 shadow-xs p-5 md:p-6 space-y-5">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-slate-100 pb-4">
            <div className="flex items-center gap-3">
              <div className="w-11 h-11 rounded-[10px] bg-white border border-[#E7E2D9] text-[#0C3A3E] flex items-center justify-center shrink-0">
                <Bell className="w-5 h-5" />
              </div>
              <div>
                <h2 className="font-display text-[15px] font-semibold text-[#1C1917]">
                  Notificações Push e Aplicativo Nativo
                </h2>
                <p className="text-xs text-slate-500">
                  Alertas em tempo real mesmo com a tela do celular bloqueada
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
                <span className="font-bold text-teal-700">
                  {swActive ? 'Ativo' : 'Registrando...'}
                </span>
              </div>
            </div>
          </div>

          {pushFeedback && (
            <div className="p-3.5 rounded-xl bg-teal-50 border border-teal-200 text-teal-950 text-xs font-bold">
              {pushFeedback}
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <button
              type="button"
              onClick={handleActivatePush}
              className="flex items-center justify-center gap-2 px-4 py-3 rounded-xl bg-[#0C3A3E] hover:bg-[#147A7C] text-white text-xs font-bold transition-colors cursor-pointer"
            >
              <ShieldCheck className="w-4 h-4" />
              <span>Ativar Notificações neste Aparelho</span>
            </button>

            <button
              type="button"
              onClick={() => handleTestLockScreenNotification(0)}
              className="flex items-center justify-center gap-2 px-4 py-3 rounded-xl bg-[#0C3A3E] hover:bg-[#147A7C] text-white text-xs font-bold transition-colors cursor-pointer"
            >
              <Bell className="w-4 h-4 text-[#A9CED0]" />
              <span>Testar Notificação Imediata</span>
            </button>

            <button
              type="button"
              onClick={() => handleTestLockScreenNotification(5000)}
              className="flex items-center justify-center gap-2 px-4 py-3 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-xs font-bold transition-colors cursor-pointer"
            >
              <Smartphone className="w-4 h-4 text-teal-600" />
              <span>Testar na Tela Bloqueada (5s)</span>
            </button>
          </div>

          <div className="p-4 rounded-[10px] bg-white text-[#1C1917] border border-[#E7E2D9] flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="flex items-start gap-3">
              <Smartphone className="w-5 h-5 text-[#0C3A3E] shrink-0 mt-0.5" />
              <div>
                <h4 className="text-xs font-bold text-[#1C1917]">
                  Instalação como Aplicativo no Dispositivo
                </h4>
                {isInstalled ? (
                  <p className="text-xs text-[#15803D] mt-0.5">
                    O EscalaPro já está instalado e rodando em modo aplicativo!
                  </p>
                ) : isIOS ? (
                  <p className="text-xs text-[#57534E] mt-0.5">
                    No iPhone / iOS: Toque em Compartilhar no Safari e escolha &quot;Adicionar à Tela de Início&quot;.
                  </p>
                ) : (
                  <p className="text-xs text-[#57534E] mt-0.5">
                    Instale na tela inicial para acesso rápido e funcionamento mesmo sem sinal de internet.
                  </p>
                )}
              </div>
            </div>

            {!isInstalled && isInstallable && (
              <button
                type="button"
                onClick={installApp}
                className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-[#0C3A3E] hover:bg-[#147A7C] text-white text-xs font-bold cursor-pointer shrink-0"
              >
                <Download className="w-4 h-4" />
                <span>Instalar Aplicativo</span>
              </button>
            )}
          </div>
        </section>
      )}

      {/* ABA 3: SOBRE O APP */}
      {activeSettingsTab === 'SOBRE' && (
        <section className="bg-white rounded-2xl border border-slate-200/80 shadow-xs p-6 md:p-8 space-y-6">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-slate-100 pb-6">
            <div className="flex items-center gap-4">
              <Logo size={54} />
              <div>
                <div className="flex items-center gap-2">
                  <h2 className="font-display text-xl font-bold text-[#1C1917]">
                    Escala<span className="text-teal-600">Pro</span>
                  </h2>
                  <span className="px-2.5 py-0.5 rounded-md bg-teal-50 text-teal-800 border border-teal-200 text-xs font-bold">
                    Versão Cloud & PWA
                  </span>
                </div>
                <p className="text-xs text-slate-500 mt-1">
                  Sistema Inteligente de Gestão de Escalas, Plantões, Banco de Horas e Equipes Hospitalares
                </p>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="p-5 rounded-2xl bg-slate-50 border border-slate-200 space-y-2">
              <div className="w-10 h-10 rounded-lg bg-white border border-[#E7E2D9] text-[#0C3A3E] flex items-center justify-center">
                <Cloud className="w-5 h-5" />
              </div>
              <h3 className="font-display text-sm font-semibold text-[#1C1917]">
                Sincronização Automática & Modo Offline
              </h3>
              <p className="text-xs text-slate-600 leading-relaxed">
                Sua conta salva automaticamente todas as suas unidades, colaboradores, escalas e
                ocorrências na nuvem. Ao abrir o aplicativo no computador ou no celular, seus dados
                são sincronizados em tempo real.
              </p>
            </div>

            <div className="p-5 rounded-2xl bg-slate-50 border border-slate-200 space-y-2">
              <div className="w-10 h-10 rounded-lg bg-white border border-[#E7E2D9] text-[#0C3A3E] flex items-center justify-center">
                <Users className="w-5 h-5" />
              </div>
              <h3 className="font-display text-sm font-semibold text-[#1C1917]">
                Gestão Multi-Setor e Direcionamento Rápido
              </h3>
              <p className="text-xs text-slate-600 leading-relaxed">
                Cadastre múltiplos setores com funcionamento 24h, Diurno ou Noturno e direcione
                colaboradores entre setores em qualquer dia da escala com um clique.
              </p>
            </div>

            <div className="p-5 rounded-2xl bg-slate-50 border border-slate-200 space-y-2">
              <div className="w-10 h-10 rounded-xl bg-amber-500 text-white flex items-center justify-center">
                <CalendarCheck className="w-5 h-5" />
              </div>
              <h3 className="font-display text-sm font-semibold text-[#1C1917]">
                Cálculo Automático de Retorno e Atestados
              </h3>
              <p className="text-xs text-slate-600 leading-relaxed">
                Ao registrar atestados médicos, declarações de horas, faltas ou férias, o sistema
                atualiza a grade mensal automaticamente e calcula o dia exato de retorno ao plantão.
              </p>
            </div>

            <div className="p-5 rounded-2xl bg-slate-50 border border-slate-200 space-y-2">
              <div className="w-10 h-10 rounded-xl bg-indigo-600 text-white flex items-center justify-center">
                <FileSpreadsheet className="w-5 h-5" />
              </div>
              <h3 className="font-display text-sm font-semibold text-[#1C1917]">
                Importação e Exportação Completa
              </h3>
              <p className="text-xs text-slate-600 leading-relaxed">
                Importe e exporte escalas e listas de colaboradores a partir de planilhas Excel
                (.xlsx / .csv), documentos Word (.docx), PDF ou backup JSON completo.
              </p>
            </div>
          </div>
        </section>
      )}
    </div>
  );
};
