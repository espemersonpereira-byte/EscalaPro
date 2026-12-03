/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useEffect, useRef, useState } from 'react';
import {
  AbsenceRecord,
  AccessControlConfig,
  AccessRole,
  Employee,
  EscalaProState,
  HospitalUnit,
  ManagerProfile,
  NavigationContext,
  PageId,
  PushNotificationConfig,
  ScheduleCellData,
  ScheduleRegime,
  ShiftStatus,
  UserAccount,
  MonthlyScheduleMap,
} from './types';
import {
  appendAuditLog,
  applyAbsenceToSchedules,
  computeRegimeShiftForDay,
  createDemoEscalaProState,
  deduplicateEscalaProState,
  expandIsoDateRange,
  formatIsoDate,
  generateAutomaticScheduleForMonth,
  getEffectiveAccessContext,
  getYearMonthKey,
  parseIsoDateParts,
  reapplyEmployeeHistoryToSchedules,
  removeCoveredFaltasFromHistory,
  resolveHourBankBalanceBetweenRecords,
  storageService,
} from './services/storageService';
import {
  auth,
  deleteUserAccountFromCloud,
  loadWorkspaceFromFirestore,
  mergeTwoEscalaProStates,
  signOutFirebase,
  subscribeToFirebaseAuth,
  syncWorkspaceToFirestore,
} from './services/firebaseService';
import { Logo } from './components/Logo';
import { SplashScreen } from './components/SplashScreen';
import { AuthScreen } from './components/AuthScreen';
import { OnboardingModal } from './components/OnboardingModal';
import { DashboardPage } from './components/DashboardPage';
import { SchedulePage } from './components/SchedulePage';
import { CollaboratorsPage } from './components/CollaboratorsPage';
import { HourBankPage } from './components/HourBankPage';
import { ImportExportPage } from './components/ImportExportPage';
import { SettingsPage } from './components/SettingsPage';
import { EmployeeModal } from './components/EmployeeModal';
import { QuickLeaveWizardModal } from './components/QuickLeaveWizardModal';
import { usePWAInstall } from './hooks/usePWAInstall';
import {
  Building2,
  CalendarDays,
  CheckCircle2,
  Clock,
  Cloud,
  Download,
  FileUp,
  FileWarning,
  LayoutDashboard,
  LogOut,
  Menu,
  RefreshCw,
  Settings,
  ShieldCheck,
  UserCheck,
  UserPlus,
  Users,
  WifiOff,
  X,
} from 'lucide-react';

const NAV_ITEMS: {
  id: PageId;
  label: string;
  shortLabel: string;
  group: 'OPERACAO' | 'GESTAO' | 'ADMIN';
  icon: React.FC<{ className?: string }>;
  allowCollaborator?: boolean;
}[] = [
  { id: 'inicio', label: 'Início', shortLabel: 'Início', group: 'OPERACAO', icon: LayoutDashboard, allowCollaborator: true },
  { id: 'escala', label: 'Escalas', shortLabel: 'Escalas', group: 'OPERACAO', icon: CalendarDays, allowCollaborator: true },
  { id: 'colaboradores', label: 'Funcionários', shortLabel: 'Equipe', group: 'OPERACAO', icon: Users, allowCollaborator: true },
  { id: 'setores', label: 'Setores', shortLabel: 'Setores', group: 'OPERACAO', icon: Building2, allowCollaborator: false },
  { id: 'banco_horas', label: 'Ocorrências', shortLabel: 'Ocorrências', group: 'GESTAO', icon: Clock, allowCollaborator: true },
  { id: 'importar', label: 'Relatórios', shortLabel: 'Relatórios', group: 'GESTAO', icon: FileUp, allowCollaborator: false },
  { id: 'administracao', label: 'Administração', shortLabel: 'Admin', group: 'ADMIN', icon: ShieldCheck, allowCollaborator: false },
  { id: 'configuracoes', label: 'Perfil', shortLabel: 'Perfil', group: 'ADMIN', icon: UserCheck, allowCollaborator: true },
];

export default function App() {
  const [showSplash, setShowSplash] = useState<boolean>(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState<boolean>(false);
  const [currentUser, setCurrentUser] = useState<UserAccount | null>(() =>
    storageService.getActiveSessionAccount()
  );
  const [state, setState] = useState<EscalaProState>(() => {
    const activeAcc = storageService.getActiveSessionAccount();
    return activeAcc
      ? storageService.loadStateForUser(activeAcc)
      : storageService.loadState();
  });
  const [isOnline, setIsOnline] = useState<boolean>(
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );
  const [cloudSyncStatus, setCloudSyncStatus] = useState<'idle' | 'syncing' | 'synced'>('idle');
  const [isCloudHydrating, setIsCloudHydrating] = useState<boolean>(false);
  const [syncNoticeMsg, setSyncNoticeMsg] = useState<string | null>(null);
  const [isCheckingVerification, setIsCheckingVerification] = useState<boolean>(false);
  const syncTimeoutRef = useRef<number | null>(null);
  const isPushingRef = useRef<boolean>(false);
  const isHydratingRef = useRef<boolean>(false);
  const hydratedUidRef = useRef<string | null>(null);
  const hydratedFirestoreUidRef = useRef<string | null>(null);
  const mutationVersionRef = useRef<number>(0);
  const syncedVersionRef = useRef<number>(0);
  const latestStateRef = useRef<EscalaProState>(state);
  const latestUserRef = useRef<UserAccount | null>(currentUser);
  latestStateRef.current = state;
  latestUserRef.current = currentUser;

  const commitUserMutation = (updater: (prev: EscalaProState) => EscalaProState) => {
    mutationVersionRef.current += 1;
    setState((prev) => updater(prev));
  };

  const [navContext, setNavContext] = useState<NavigationContext>({
    activePage: 'inicio',
    collaboratorStatusFilter: 'TODOS',
    selectedUnitFilter: 'TODAS',
    selectedShiftFilter: 'TODOS',
    selectedRoleFilter: 'TODAS',
    onlyUncoveredDaysInSchedule: false,
    selectedEmployeeId: null,
    highlightAbsencesReport: false,
  });

  // Controle do modal de Prontuário Individual (null = fechado, 'NEW' = novo colaborador, ou employeeId)
  const [modalEmployeeTarget, setModalEmployeeTarget] = useState<string | 'NEW' | null>(
    null
  );
  const [newEmployeeUnitId, setNewEmployeeUnitId] = useState<string | null>(null);

  // Controle do Assistente Guiado de Folga / Atestado / Horas / Falta / Férias
  const [quickWizardConfig, setQuickWizardConfig] = useState<{
    open: boolean;
    employeeId: string | null;
    initialType: 'FOLGA' | 'ATESTADO' | 'DECLARACAO_HORAS' | 'FALTA' | 'FERIAS';
    initialStartDateIso?: string;
  }>({
    open: false,
    employeeId: null,
    initialType: 'ATESTADO',
  });

  const { isInstallable, isInstalled, installApp } = usePWAInstall();

  const normalizeEmpLookup = (name: string) =>
    String(name || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .trim()
      .replace(/\s+/g, ' ');

  const preserveHourBankFromSibling = (
    chosenState: EscalaProState,
    otherState: EscalaProState
  ): { state: EscalaProState; preservedAny: boolean } => {
    if (!otherState.employees || otherState.employees.length === 0) {
      return { state: chosenState, preservedAny: false };
    }
    let preservedAny = false;
    const byId = new Map(otherState.employees.map((e) => [e.id, e]));
    const byName = new Map(otherState.employees.map((e) => [normalizeEmpLookup(e.name), e]));

    const nextEmployees = chosenState.employees.map((emp) => {
      const sibling = byId.get(emp.id) || byName.get(normalizeEmpLookup(emp.name));
      if (!sibling) return emp;
      const resolvedBal = resolveHourBankBalanceBetweenRecords(emp, sibling);
      if (resolvedBal !== (Number(emp.hourBankBalance) || 0)) {
        preservedAny = true;
        const existingLogIds = new Set((emp.history || []).map((h) => h.id));
        const missingHbLogs = (sibling.history || []).filter(
          (h) =>
            !existingLogIds.has(h.id) &&
            (h.type === 'HORA_EXTRA' || h.type === 'BANCO_HORAS' || h.type === 'DECLARACAO_HORAS')
        );
        return {
          ...emp,
          hourBankBalance: resolvedBal,
          history: [...missingHbLogs, ...(emp.history || [])],
        };
      }
      return emp;
    });

    if (!preservedAny) {
      return { state: chosenState, preservedAny: false };
    }
    return {
      state: deduplicateEscalaProState({
        ...chosenState,
        employees: nextEmployees,
        lastUpdated: new Date().toISOString(),
      }),
      preservedAny: true,
    };
  };

  const hydrateCloudAccount = async (account: UserAccount, forceManualSync = false) => {
    const hasFirebaseAuthNow = Boolean(auth.currentUser && auth.currentUser.uid === account.uid);

    if (
      !forceManualSync &&
      isHydratingRef.current &&
      hydratedUidRef.current === account.uid
    ) {
      return;
    }
    if (
      !forceManualSync &&
      hydratedFirestoreUidRef.current === account.uid
    ) {
      return;
    }

    isHydratingRef.current = true;
    hydratedUidRef.current = account.uid;
    if (hasFirebaseAuthNow) {
      hydratedFirestoreUidRef.current = account.uid;
    }

    try {
      let localUserState = storageService.loadStateForUser(account);
      const orphaned = storageService.findOrphanedLocalWorkspace(account.uid);

      if (
        !localUserState.manager.onboardingCompleted &&
        localUserState.employees.length === 0 &&
        orphaned
      ) {
        localUserState = orphaned.state;
        storageService.saveStateForUser(account.uid, localUserState);
        try {
          localStorage.removeItem(orphaned.storageKey);
        } catch {
          // ignora erro ao limpar chave legada
        }
      } else if (orphaned && orphaned.state.employees.length > 0) {
        localUserState = mergeTwoEscalaProStates(localUserState, orphaned.state);
        storageService.saveStateForUser(account.uid, localUserState);
      }

      setState(localUserState);

      if (!localUserState.manager.onboardingCompleted) {
        setIsCloudHydrating(true);
      }
      setCloudSyncStatus('syncing');

      // Consulta primeiro a nuvem (Firestore + espelho) para verificar se há dados mais novos vindos de outro aparelho (Celular ou PC)
      const remoteState = await loadWorkspaceFromFirestore(account.uid, account.email);

      if (remoteState) {
        const rawLocalTime = new Date(localUserState.lastUpdated || 0).getTime();
        const rawRemoteTime = new Date(remoteState.lastUpdated || 0).getTime();
        const localTime = Number.isFinite(rawLocalTime) ? rawLocalTime : 0;
        const remoteTime = Number.isFinite(rawRemoteTime) ? rawRemoteTime : 0;
        const localEmpCount = localUserState.employees.length;
        const remoteEmpCount = remoteState.employees.length;

        const baseWinner =
          localEmpCount === 0 && remoteEmpCount > 0
            ? deduplicateEscalaProState(remoteState)
            : remoteEmpCount === 0 && localEmpCount > 0
            ? deduplicateEscalaProState(localUserState)
            : remoteTime > localTime
            ? deduplicateEscalaProState(remoteState)
            : deduplicateEscalaProState(localUserState);

        const losingSide =
          baseWinner === remoteState || remoteTime > localTime
            ? localUserState
            : remoteState;
        const { state: finalState, preservedAny } = preserveHourBankFromSibling(
          baseWinner,
          losingSide
        );

        // Marca versão sincronizada para impedir push redundante gerado pela própria hidratação
        syncedVersionRef.current = mutationVersionRef.current;
        storageService.saveStateForUser(account.uid, finalState);
        setState(finalState);

        if (orphaned) {
          try {
            localStorage.removeItem(orphaned.storageKey);
          } catch {
            // ignora
          }
        }

        const mergedAccount: UserAccount = {
          ...account,
          emailVerified: true,
          name: finalState.manager.name || account.name,
          hospitalName: finalState.manager.hospitalName || account.hospitalName,
          sectorName: finalState.manager.sectorName || account.sectorName,
          role: finalState.manager.role || account.role,
          units: finalState.units.length > 0 ? finalState.units : account.units,
        };
        storageService.saveRegisteredAccountMetadata(mergedAccount);
        storageService.setActiveSessionAccount(mergedAccount);
        setCurrentUser(mergedAccount);

        // Só reenvia para a nuvem se o estado local tinha alterações mais novas, saldos preservados ou sincronização manual
        const shouldPushUp =
          forceManualSync ||
          preservedAny ||
          localTime > remoteTime ||
          (remoteEmpCount === 0 && localEmpCount > 0) ||
          Boolean(orphaned);

        if (shouldPushUp) {
          await syncWorkspaceToFirestore(
            mergedAccount.uid,
            finalState,
            mergedAccount.email,
            mergedAccount
          );
        }
        setCloudSyncStatus('synced');
      } else if (localUserState.manager.onboardingCompleted) {
        const pushed = await syncWorkspaceToFirestore(
          account.uid,
          localUserState,
          account.email,
          account
        );
        setCloudSyncStatus(pushed ? 'synced' : 'idle');
      } else {
        setCloudSyncStatus('idle');
      }
    } catch (err) {
      console.error('Aviso na sincronização com a nuvem:', err);
      setCloudSyncStatus('idle');
    } finally {
      isHydratingRef.current = false;
      setIsCloudHydrating(false);
    }
  };

  // Hidrata e sincroniza automaticamente na abertura do App (mesmo para sessões já ativas no celular ou PC)
  useEffect(() => {
    const activeAcc = storageService.getActiveSessionAccount();
    if (activeAcc && hydratedUidRef.current !== activeAcc.uid) {
      hydrateCloudAccount(activeAcc);
    }
  }, []);

  // Escuta autenticação Firebase (Google ou E-mail/Senha) em qualquer dispositivo e busca Firestore assim que auth estiver pronto
  useEffect(() => {
    const unsubscribe = subscribeToFirebaseAuth(async (fbUser) => {
      if (!fbUser) return;
      const activeAcc = storageService.getActiveSessionAccount();
      const fbEmailClean = (fbUser.email || '').trim().toLowerCase();
      const activeEmailClean = (activeAcc?.email || '').trim().toLowerCase();

      // Só mantém sessão local legada se for de OUTRO e-mail; se for o mesmo e-mail, unifica na conta Firebase
      if (
        activeAcc &&
        activeAcc.authMode === 'account-credentials' &&
        activeAcc.uid.startsWith('usr_') &&
        activeEmailClean !== fbEmailClean
      ) {
        return;
      }

      if (!activeAcc || activeAcc.uid === fbUser.uid || activeEmailClean === fbEmailClean) {
        const isGoogle = fbUser.providerData.some((p) => p.providerId === 'google.com');
        const fbAcc: UserAccount = {
          uid: fbUser.uid,
          name: fbUser.displayName || activeAcc?.name || '',
          email: fbUser.email || activeAcc?.email || '',
          photoURL: fbUser.photoURL || undefined,
          authMode: isGoogle ? 'firebase-google' : 'firebase-email',
          emailVerified: true,
          hospitalName: activeAcc?.hospitalName || '',
          sectorName: activeAcc?.sectorName || '',
          role: activeAcc?.role || '',
          units: activeAcc?.units || [],
          createdAt: activeAcc?.createdAt || new Date().toISOString(),
        };
        if (activeAcc && activeAcc.uid !== fbUser.uid && activeAcc.uid.startsWith('usr_')) {
          const oldState = storageService.loadStateForUser(activeAcc);
          storageService.saveStateForUser(fbUser.uid, oldState);
          storageService.removeLocalAccountRecord(activeAcc.uid);
        }
        storageService.saveRegisteredAccountMetadata(fbAcc);
        storageService.setActiveSessionAccount(fbAcc);
        setCurrentUser(fbAcc);

        if (hydratedFirestoreUidRef.current !== fbUser.uid) {
          await hydrateCloudAccount(fbAcc);
        }
      }
    });
    return () => unsubscribe();
  }, []);

  // Salva automaticamente no cache offline do usuário e envia para a nuvem somente após alterações reais do usuário
  useEffect(() => {
    if (!currentUser) return;
    storageService.saveStateForUser(currentUser.uid, state);
    const updatedAccMeta: UserAccount = {
      ...currentUser,
      emailVerified: true,
      name: state.manager.name || currentUser.name,
      hospitalName: state.manager.hospitalName || currentUser.hospitalName,
      sectorName: state.manager.sectorName || currentUser.sectorName,
      role: state.manager.role || currentUser.role,
      units: state.units.length > 0 ? state.units : currentUser.units,
    };
    storageService.saveRegisteredAccountMetadata(updatedAccMeta);

    if (mutationVersionRef.current > syncedVersionRef.current && !isHydratingRef.current) {
      const targetVersion = mutationVersionRef.current;
      if (syncTimeoutRef.current) {
        window.clearTimeout(syncTimeoutRef.current);
      }
      setCloudSyncStatus('syncing');
      isPushingRef.current = true;
      syncTimeoutRef.current = window.setTimeout(() => {
        syncTimeoutRef.current = null;
        const stampedState: EscalaProState = {
          ...state,
          lastUpdated: state.lastUpdated || new Date().toISOString(),
        };
        syncWorkspaceToFirestore(currentUser.uid, stampedState, currentUser.email, updatedAccMeta)
          .then((ok) => {
            if (ok) {
              syncedVersionRef.current = Math.max(syncedVersionRef.current, targetVersion);
            }
            setCloudSyncStatus(ok ? 'synced' : 'idle');
          })
          .catch((err) => {
            console.error('Erro ao sincronizar estado com a nuvem:', err);
            setCloudSyncStatus('idle');
          })
          .finally(() => {
            isPushingRef.current = false;
          });
      }, 250);
    }
  }, [state, currentUser]);

  // Garante envio imediato ao Firestore caso o usuário feche ou troque de aba logo após alterar saldo/escala
  useEffect(() => {
    const flushPendingSync = () => {
      if (
        syncTimeoutRef.current &&
        latestUserRef.current &&
        mutationVersionRef.current > syncedVersionRef.current
      ) {
        window.clearTimeout(syncTimeoutRef.current);
        syncTimeoutRef.current = null;
        const user = latestUserRef.current;
        const st = latestStateRef.current;
        const targetVersion = mutationVersionRef.current;
        syncWorkspaceToFirestore(user.uid, st, user.email, user)
          .then((ok) => {
            if (ok) syncedVersionRef.current = Math.max(syncedVersionRef.current, targetVersion);
          })
          .catch(() => {});
      }
    };
    const handleVisibility = () => {
      if (document.visibilityState === 'hidden') {
        flushPendingSync();
      }
    };
    window.addEventListener('pagehide', flushPendingSync);
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      window.removeEventListener('pagehide', flushPendingSync);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, []);

  // Monitora status online/offline e cliques em notificações Push do Service Worker
  useEffect(() => {
    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    const params = new URLSearchParams(window.location.search);
    const pageParam = params.get('page') as PageId | null;
    if (
      pageParam &&
      ['inicio', 'escala', 'colaboradores', 'banco_horas', 'importar', 'configuracoes'].includes(
        pageParam
      )
    ) {
      setNavContext((prev) => ({ ...prev, activePage: pageParam }));
    }

    const handleSwMessage = (event: MessageEvent) => {
      if (event.data && event.data.type === 'NOTIFICATION_CLICK') {
        setNavContext((prev) => ({ ...prev, activePage: 'escala' }));
      }
    };

    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.addEventListener('message', handleSwMessage);
    }

    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      if ('serviceWorker' in navigator) {
        navigator.serviceWorker.removeEventListener('message', handleSwMessage);
      }
    };
  }, []);

  const updateNav = (updates: Partial<NavigationContext>) => {
    setNavContext((prev) => ({ ...prev, ...updates }));
  };

  // Quando o usuário entra ou se cadastra na tela de acesso
  const handleUserAuthenticated = async (account: UserAccount, startWithDemo = false) => {
    hydratedUidRef.current = null;
    hydratedFirestoreUidRef.current = null;
    setCurrentUser(account);
    if (startWithDemo) {
      const demo = createDemoEscalaProState();
      const customizedDemo: EscalaProState = {
        ...demo,
        manager: {
          ...demo.manager,
          name: account.name || demo.manager.name,
          hospitalName: account.hospitalName || demo.manager.hospitalName,
          sectorName: account.sectorName || demo.manager.sectorName,
          role: account.role || demo.manager.role,
          onboardingCompleted: true,
        },
      };
      mutationVersionRef.current += 1;
      storageService.saveStateForUser(account.uid, customizedDemo);
      setState(customizedDemo);
      return;
    }

    await hydrateCloudAccount(account, true);
  };

  // Sincronização manual instantânea (botão Sincronizar no topo)
  const handleManualCloudSync = async () => {
    if (!currentUser) return;
    setIsCheckingVerification(true);
    setSyncNoticeMsg(null);
    try {
      await hydrateCloudAccount(currentUser, true);
      setSyncNoticeMsg(
        `Sincronização concluída! Sua conta (${currentUser.email}) está atualizada entre Celular e PC.`
      );
      setTimeout(() => setSyncNoticeMsg(null), 4500);
    } catch {
      setSyncNoticeMsg('Não foi possível sincronizar agora. Verifique sua conexão.');
    } finally {
      setIsCheckingVerification(false);
    }
  };

  // Encerra a sessão atual para permitir entrada ou cadastro de outro usuário
  const handleLogout = async () => {
    hydratedUidRef.current = null;
    hydratedFirestoreUidRef.current = null;
    isHydratingRef.current = false;
    storageService.setActiveSessionAccount(null);
    setCurrentUser(null);
    setCloudSyncStatus('idle');
    await signOutFirebase();
  };

  // Apaga completamente a conta do usuário (nuvem + local) para permitir novo cadastro do zero
  const handleDeleteAccount = async () => {
    if (!currentUser) return;
    if (syncTimeoutRef.current) {
      window.clearTimeout(syncTimeoutRef.current);
      syncTimeoutRef.current = null;
    }
    const uidToDelete = currentUser.uid;
    const emailToDelete = currentUser.email;
    hydratedUidRef.current = null;
    hydratedFirestoreUidRef.current = null;
    isHydratingRef.current = false;

    await deleteUserAccountFromCloud(uidToDelete, emailToDelete);
    const blankState = storageService.deleteUserAccountCompletely(uidToDelete, emailToDelete);
    setState(blankState);
    setCurrentUser(null);
    setCloudSyncStatus('idle');
  };

  // Conclusão do Onboarding
  const handleCompleteOnboarding = (manager: ManagerProfile, units: HospitalUnit[]) => {
    commitUserMutation((prev) => ({
      ...prev,
      manager: {
        ...manager,
        onboardingCompleted: true,
      },
      units,
      lastUpdated: new Date().toISOString(),
    }));
  };

  // Carrega dados hospitalares de demonstração
  const handleLoadDemoData = () => {
    const demo = createDemoEscalaProState();
    commitUserMutation((prev) => ({
      ...demo,
      manager: {
        ...demo.manager,
        name: prev.manager.name || currentUser?.name || demo.manager.name,
        hospitalName: prev.manager.hospitalName || currentUser?.hospitalName || demo.manager.hospitalName,
        onboardingCompleted: true,
      },
      lastUpdated: new Date().toISOString(),
    }));
    setNavContext((prev) => ({
      ...prev,
      activePage: 'inicio',
      selectedUnitFilter: 'TODAS',
    }));
  };

  const accessContext = getEffectiveAccessContext(state, currentUser);

  const verifyBackendPermission = (
    action: 'VIEW' | 'EDIT_SCHEDULE' | 'EDIT_EMPLOYEE' | 'MANAGE_SETTINGS',
    targetUnitId?: string
  ) => {
    fetch('/api/rbac/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        role: accessContext.role,
        allowedUnitIds: accessContext.allowedUnitIds,
        targetUnitId,
        action,
      }),
    }).catch(() => {});
  };

  const notifyPermissionDenied = (msg: string) => {
    setSyncNoticeMsg(msg);
    setTimeout(() => setSyncNoticeMsg(null), 5000);
  };

  const handleUpdateAccessControl = (updates: Partial<AccessControlConfig>) => {
    commitUserMutation((prev) => {
      const currentAc = prev.accessControl || {
        activeViewRole: 'ADMINISTRADOR',
        activeLeaderUnitIds: prev.units.slice(0, 1).map((u) => u.id),
        activeCollaboratorEmployeeId: prev.employees.find((e) => e.active)?.id,
        teamMembers: [],
      };
      const nextAc: AccessControlConfig = {
        ...currentAc,
        ...updates,
      };
      return {
        ...prev,
        accessControl: nextAc,
        lastUpdated: new Date().toISOString(),
      };
    });
  };

  // Geração automática de escala mensal
  const handleGenerateAutoSchedule = (year: number, monthIndex0: number) => {
    if (accessContext.isReadOnlyCollaborator) {
      verifyBackendPermission('EDIT_SCHEDULE');
      notifyPermissionDenied(
        'Acesso restrito: O perfil COLABORADOR possui permissão apenas para consulta da própria escala e ocorrências.'
      );
      return;
    }
    verifyBackendPermission('EDIT_SCHEDULE');
    commitUserMutation((prev) => {
      const ctx = getEffectiveAccessContext(prev, currentUser);
      const targetEmps =
        ctx.role === 'LIDER'
          ? prev.employees.filter((e) => ctx.allowedUnitIds.includes(e.unitId))
          : prev.employees;
      const updatedSchedules = generateAutomaticScheduleForMonth(
        targetEmps,
        prev.schedules,
        year,
        monthIndex0,
        true
      );
      const nextLogs = appendAuditLog(prev.auditLogs, {
        responsibleName: ctx.actorName,
        responsibleRole: ctx.role,
        actionType: 'GERACAO_AUTOMATICA',
        details: `Geração/atualização automática da escala (${monthIndex0 + 1}/${year}) para ${
          targetEmps.filter((e) => e.active).length
        } colaboradores.`,
      });
      return {
        ...prev,
        schedules: updatedSchedules,
        auditLogs: nextLogs,
        lastUpdated: new Date().toISOString(),
      };
    });
  };

  // Edição rápida de célula da escala (incluindo permuta dupla, remanejamento de setor do dia e banco de horas)
  const handleUpdateScheduleCell = (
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
  ) => {
    const targetEmpCheck = state.employees.find((e) => e.id === employeeId);
    if (!accessContext.canEditEmployee(targetEmpCheck)) {
      verifyBackendPermission('EDIT_SCHEDULE', targetEmpCheck?.unitId);
      notifyPermissionDenied(
        accessContext.isReadOnlyCollaborator
          ? 'Permissão negada: O perfil COLABORADOR não pode alterar a escala.'
          : 'Permissão negada: Como LÍDER, você só pode editar colaboradores dos setores sob sua responsabilidade.'
      );
      return;
    }
    verifyBackendPermission('EDIT_SCHEDULE', targetEmpCheck?.unitId);

    commitUserMutation((prev) => {
      const ctx = getEffectiveAccessContext(prev, currentUser);
      const nowIso = new Date().toISOString();
      const ymKey = getYearMonthKey(year, monthIndex0);
      const nextSchedules = { ...prev.schedules };
      const monthMap = { ...(nextSchedules[ymKey] || {}) };
      const empMap = { ...(monthMap[employeeId] || {}) };
      const primaryEmp = prev.employees.find((e) => e.id === employeeId);
      const previousStatus =
        empMap[day]?.status ||
        (primaryEmp
          ? computeRegimeShiftForDay(primaryEmp, year, monthIndex0, day)
          : undefined);

      empMap[day] = {
        ...cellData,
        updatedBy: ctx.actorName,
        updatedAt: nowIso,
      };
      monthMap[employeeId] = empMap;

      // Se for permuta, atualiza também o colega na mesma data e na data de devolução
      if (extraOptions?.swapPartnerId) {
        const partnerId = extraOptions.swapPartnerId;
        const partnerMap = { ...(monthMap[partnerId] || {}) };
        partnerMap[day] = {
          status: 'TR',
          swapWithEmployeeId: employeeId,
          swapWithEmployeeName: primaryEmp?.name,
          swapReturnDate: extraOptions.swapReturnDate,
          note: `Cobrindo plantão de ${primaryEmp?.name || 'colega'}`,
          updatedBy: ctx.actorName,
          updatedAt: nowIso,
        };
        monthMap[partnerId] = partnerMap;

        if (extraOptions.swapReturnDate) {
          const ret = parseIsoDateParts(extraOptions.swapReturnDate);
          const retKey = getYearMonthKey(ret.year, ret.monthIndex0);
          const retMonthMap =
            retKey === ymKey ? monthMap : { ...(nextSchedules[retKey] || {}) };

          const empRetMap = { ...(retMonthMap[employeeId] || {}) };
          empRetMap[ret.day] = {
            status: 'TR',
            swapWithEmployeeId: partnerId,
            note: `Devolução de permuta do dia ${day}/${monthIndex0 + 1}`,
            updatedBy: ctx.actorName,
            updatedAt: nowIso,
          };
          retMonthMap[employeeId] = empRetMap;
          nextSchedules[retKey] = retMonthMap;
        }
      }

      nextSchedules[ymKey] = monthMap;

      // Atualiza histórico e saldo de banco de horas do colaborador
      // Se a célula da escala mudou para Atestado (AT), BH, Folga (F) ou Plantão (M/T/N), remove eventual FALTA registrada nessa mesma data
      const targetDateIso = formatIsoDate(year, monthIndex0, day);
      const stampedRecord = extraOptions?.historyRecord
        ? {
            ...extraOptions.historyRecord,
            registeredBy: extraOptions.historyRecord.registeredBy || ctx.actorName,
            registeredByRole: extraOptions.historyRecord.registeredByRole || ctx.role,
          }
        : undefined;

      const nextEmployees = prev.employees.map((emp) => {
        if (emp.id !== employeeId) return emp;
        const newBalance =
          Math.round((emp.hourBankBalance + (extraOptions?.extraHoursDelta || 0)) * 100) / 100;
        const cleanedHistory =
          cellData.status !== 'FA'
            ? removeCoveredFaltasFromHistory(emp.history, targetDateIso, 1).nextHistory
            : emp.history;
        const newHistory = stampedRecord
          ? [stampedRecord, ...cleanedHistory]
          : cleanedHistory;
        return {
          ...emp,
          hourBankBalance: newBalance,
          history: newHistory,
        };
      });

      const unitObj = prev.units.find(
        (u) => u.id === (cellData.unitOverrideId || primaryEmp?.unitId)
      );
      const nextLogs = appendAuditLog(prev.auditLogs, {
        responsibleName: ctx.actorName,
        responsibleRole: ctx.role,
        actionType:
          cellData.status === 'TR'
            ? 'PERMUTA'
            : cellData.status === 'AT'
            ? 'ATESTADO'
            : cellData.status === 'FA'
            ? 'FALTA'
            : cellData.status === 'BH'
            ? 'BANCO_HORAS'
            : cellData.status === 'FE'
            ? 'FERIAS'
            : 'EDICAO_CELULA',
        employeeId,
        employeeName: primaryEmp?.name,
        unitId: unitObj?.id,
        unitName: unitObj?.name,
        targetDate: targetDateIso,
        previousStatus,
        newStatus: cellData.status,
        details: `${primaryEmp?.name || 'Colaborador'} em ${String(day).padStart(2, '0')}/${String(
          monthIndex0 + 1
        ).padStart(2, '0')}: ${previousStatus || '-'} → ${cellData.status}${
          cellData.note ? ` (${cellData.note})` : ''
        }`,
      });

      return {
        ...prev,
        employees: nextEmployees,
        schedules: nextSchedules,
        auditLogs: nextLogs,
        lastUpdated: nowIso,
      };
    });
  };

  // Salva novo colaborador ou atualiza colaborador existente
  const handleSaveEmployee = (
    emp: Employee,
    newCustomRole?: string,
    newUnitToCreate?: HospitalUnit
  ) => {
    if (!accessContext.canEditUnit(emp.unitId)) {
      verifyBackendPermission('EDIT_EMPLOYEE', emp.unitId);
      notifyPermissionDenied(
        accessContext.isReadOnlyCollaborator
          ? 'Permissão negada: O perfil COLABORADOR possui acesso somente leitura.'
          : 'Permissão negada: Como LÍDER, você só pode cadastrar ou editar profissionais nos setores sob sua responsabilidade.'
      );
      return;
    }
    verifyBackendPermission('EDIT_EMPLOYEE', emp.unitId);

    commitUserMutation((prev) => {
      const ctx = getEffectiveAccessContext(prev, currentUser);
      const existingEmp = prev.employees.find((e) => e.id === emp.id);
      const exists = Boolean(existingEmp);
      const nextEmployees = exists
        ? prev.employees.map((e) => (e.id === emp.id ? emp : e))
        : [...prev.employees, emp];

      const nextCustomRoles =
        newCustomRole && !prev.customRoles.includes(newCustomRole)
          ? [...prev.customRoles, newCustomRole]
          : prev.customRoles;

      const nextUnits =
        newUnitToCreate && !prev.units.some((u) => u.id === newUnitToCreate.id)
          ? [...prev.units, newUnitToCreate]
          : prev.units;

      const now = new Date();
      // Só gera escala automática para o colaborador salvo se ele for novo ou se mudou de regime/turno, preservando todas as folgas e marcações dos demais colaboradores
      const shouldGenerateForTarget =
        !existingEmp ||
        existingEmp.regime !== emp.regime ||
        existingEmp.defaultShift !== emp.defaultShift;

      const nextSchedules = shouldGenerateForTarget
        ? generateAutomaticScheduleForMonth(
            [emp],
            prev.schedules,
            now.getFullYear(),
            now.getMonth(),
            true
          )
        : reapplyEmployeeHistoryToSchedules(nextEmployees, prev.schedules);

      const unitObj = nextUnits.find((u) => u.id === emp.unitId);
      const nextLogs = appendAuditLog(prev.auditLogs, {
        responsibleName: ctx.actorName,
        responsibleRole: ctx.role,
        actionType: 'CADASTRO_COLABORADOR',
        employeeId: emp.id,
        employeeName: emp.name,
        unitId: emp.unitId,
        unitName: unitObj?.name,
        details: `${exists ? 'Atualização cadastral' : 'Novo cadastro'}: ${emp.name} (${emp.role} · ${
          unitObj?.name || 'Setor'
        })`,
      });

      return deduplicateEscalaProState({
        ...prev,
        units: nextUnits,
        customRoles: nextCustomRoles,
        employees: nextEmployees,
        schedules: nextSchedules,
        auditLogs: nextLogs,
        lastUpdated: new Date().toISOString(),
      });
    });
  };

  const handleDeleteEmployee = (employeeId: string) => {
    const targetEmp = state.employees.find((e) => e.id === employeeId);
    if (!accessContext.canEditEmployee(targetEmp)) {
      verifyBackendPermission('EDIT_EMPLOYEE', targetEmp?.unitId);
      notifyPermissionDenied(
        'Permissão negada: Você não possui autorização para remover colaboradores deste setor.'
      );
      return;
    }
    verifyBackendPermission('EDIT_EMPLOYEE', targetEmp?.unitId);
    commitUserMutation((prev) => {
      const ctx = getEffectiveAccessContext(prev, currentUser);
      const empToDelete = prev.employees.find((e) => e.id === employeeId);
      const nextLogs = appendAuditLog(prev.auditLogs, {
        responsibleName: ctx.actorName,
        responsibleRole: ctx.role,
        actionType: 'CADASTRO_COLABORADOR',
        employeeId,
        employeeName: empToDelete?.name,
        details: `Remoção de cadastro do colaborador ${empToDelete?.name || employeeId}.`,
      });
      return deduplicateEscalaProState({
        ...prev,
        employees: prev.employees.filter((e) => e.id !== employeeId),
        auditLogs: nextLogs,
        lastUpdated: new Date().toISOString(),
      });
    });
  };

  // Registra Folga (F), Falta (FA), Atestado Médico (AT), Férias (FE) ou Banco de Horas (BH) a partir do Prontuário
  const handleRegisterAbsenceOrLeave = (
    employeeId: string,
    record: AbsenceRecord,
    statusToApply: 'F' | 'FA' | 'AT' | 'FE' | 'BH',
    hourBankDelta?: number
  ) => {
    const targetEmp = state.employees.find((e) => e.id === employeeId);
    if (!accessContext.canEditEmployee(targetEmp)) {
      verifyBackendPermission('EDIT_EMPLOYEE', targetEmp?.unitId);
      notifyPermissionDenied(
        'Permissão negada: Perfil atual não possui permissão para lançar ocorrências neste setor.'
      );
      return;
    }
    verifyBackendPermission('EDIT_EMPLOYEE', targetEmp?.unitId);

    commitUserMutation((prev) => {
      const ctx = getEffectiveAccessContext(prev, currentUser);
      const stampedRecord: AbsenceRecord = {
        ...record,
        registeredBy: record.registeredBy || ctx.actorName,
        registeredByRole: record.registeredByRole || ctx.role,
      };
      const empTarget = prev.employees.find((e) => e.id === employeeId);

      const nextEmployees = prev.employees.map((emp) => {
        if (emp.id !== employeeId) return emp;
        const cleanedHistory =
          statusToApply !== 'FA'
            ? removeCoveredFaltasFromHistory(emp.history, stampedRecord.startDate, stampedRecord.daysCount)
                .nextHistory
            : emp.history;
        const nextBal =
          Math.round((emp.hourBankBalance + (hourBankDelta || 0)) * 100) / 100;
        return {
          ...emp,
          hourBankBalance: nextBal,
          history: [stampedRecord, ...cleanedHistory],
        };
      });

      let nextSchedules = applyAbsenceToSchedules(
        prev.schedules,
        employeeId,
        stampedRecord.startDate,
        stampedRecord.daysCount,
        statusToApply,
        stampedRecord.reason
      );

      // Se for BH (Banco de Horas), grava também as horas descontadas na(s) célula(s) da escala
      if (statusToApply === 'BH') {
        const coveredDates = expandIsoDateRange(stampedRecord.startDate, stampedRecord.daysCount);
        const perDayDelta =
          hourBankDelta !== undefined && coveredDates.length > 0
            ? Math.round((hourBankDelta / coveredDates.length) * 100) / 100
            : hourBankDelta;
        coveredDates.forEach((isoDate) => {
          const { year, monthIndex0, day } = parseIsoDateParts(isoDate);
          const ymKey = getYearMonthKey(year, monthIndex0);
          const monthMap = { ...(nextSchedules[ymKey] || {}) };
          const empMap = { ...(monthMap[employeeId] || {}) };
          const existingCell = empMap[day] || { status: 'BH' as ShiftStatus };
          empMap[day] = {
            ...existingCell,
            status: 'BH',
            note: stampedRecord.reason,
            extraHours: perDayDelta,
            timeTrackingSubType: stampedRecord.timeTrackingSubType || 'FOLGA_BH',
            updatedBy: ctx.actorName,
            updatedAt: new Date().toISOString(),
          };
          monthMap[employeeId] = empMap;
          nextSchedules = {
            ...nextSchedules,
            [ymKey]: monthMap,
          };
        });
      }

      const nextLogs = appendAuditLog(prev.auditLogs, {
        responsibleName: ctx.actorName,
        responsibleRole: ctx.role,
        actionType:
          statusToApply === 'AT'
            ? 'ATESTADO'
            : statusToApply === 'FA'
            ? 'FALTA'
            : statusToApply === 'FE'
            ? 'FERIAS'
            : statusToApply === 'BH'
            ? 'BANCO_HORAS'
            : 'FOLGA',
        employeeId,
        employeeName: empTarget?.name,
        targetDate: stampedRecord.startDate,
        newStatus: statusToApply,
        details: `${empTarget?.name || 'Colaborador'}: ${stampedRecord.type} a partir de ${
          stampedRecord.startDate
        } (${stampedRecord.daysCount}d) — ${stampedRecord.reason}`,
      });

      return {
        ...prev,
        employees: nextEmployees,
        schedules: nextSchedules,
        auditLogs: nextLogs,
        lastUpdated: new Date().toISOString(),
      };
    });
  };

  const handleOpenQuickLeaveWizard = (
    employeeId: string | null = null,
    initialType: 'FOLGA' | 'ATESTADO' | 'DECLARACAO_HORAS' | 'FALTA' | 'FERIAS' = 'ATESTADO',
    initialStartDateIso?: string
  ) => {
    if (accessContext.isReadOnlyCollaborator) {
      notifyPermissionDenied(
        'Acesso somente leitura: O perfil COLABORADOR não pode registrar novos lançamentos administrativos.'
      );
      return;
    }
    setQuickWizardConfig({
      open: true,
      employeeId,
      initialType,
      initialStartDateIso,
    });
  };

  // Aplica Folga, Atestado Médico, Declaração de Horas, Controle de Horário, Falta, Férias ou Banco do Dia (BH)
  const handleApplyLeaveOrOccurrence = (params: {
    employeeId: string;
    record: AbsenceRecord;
    scheduleStatusToApply?: 'F' | 'AT' | 'FA' | 'FE' | 'BH';
    hourBankDelta?: number;
  }) => {
    const checkEmp = state.employees.find((e) => e.id === params.employeeId);
    if (!accessContext.canEditEmployee(checkEmp)) {
      verifyBackendPermission('EDIT_EMPLOYEE', checkEmp?.unitId);
      notifyPermissionDenied(
        'Permissão negada: Você só pode lançar ocorrências para colaboradores dos setores autorizados ao seu perfil.'
      );
      return;
    }
    verifyBackendPermission('EDIT_EMPLOYEE', checkEmp?.unitId);

    commitUserMutation((prev) => {
      const ctx = getEffectiveAccessContext(prev, currentUser);
      const nowIso = new Date().toISOString();
      const targetEmp = prev.employees.find((e) => e.id === params.employeeId);
      const stampedRecord: AbsenceRecord = {
        ...params.record,
        registeredBy: params.record.registeredBy || ctx.actorName,
        registeredByRole: params.record.registeredByRole || ctx.role,
      };

      const nextEmployees = prev.employees.map((emp) => {
        if (emp.id !== params.employeeId) return emp;
        const nextBal =
          Math.round((emp.hourBankBalance + (params.hourBankDelta || 0)) * 100) / 100;
        const cleanedHistory =
          stampedRecord.type !== 'FALTA'
            ? removeCoveredFaltasFromHistory(
                emp.history,
                stampedRecord.startDate,
                stampedRecord.daysCount
              ).nextHistory
            : emp.history;
        return {
          ...emp,
          hourBankBalance: nextBal,
          history: [stampedRecord, ...cleanedHistory],
        };
      });

      let nextSchedules = prev.schedules;

      if (params.scheduleStatusToApply && params.scheduleStatusToApply !== 'BH') {
        nextSchedules = applyAbsenceToSchedules(
          prev.schedules,
          params.employeeId,
          stampedRecord.startDate,
          stampedRecord.daysCount,
          params.scheduleStatusToApply,
          stampedRecord.reason
        );
      } else if (
        targetEmp &&
        (stampedRecord.type === 'DECLARACAO_HORAS' ||
          stampedRecord.type === 'HORA_EXTRA' ||
          stampedRecord.type === 'BANCO_HORAS' ||
          params.scheduleStatusToApply === 'BH')
      ) {
        const coveredDates = expandIsoDateRange(
          stampedRecord.startDate,
          stampedRecord.daysCount || 1
        );
        const perDayDelta =
          params.hourBankDelta !== undefined && coveredDates.length > 0
            ? Math.round((params.hourBankDelta / coveredDates.length) * 100) / 100
            : params.hourBankDelta;

        coveredDates.forEach((isoDate) => {
          const { year, monthIndex0, day } = parseIsoDateParts(isoDate);
          const ymKey = getYearMonthKey(year, monthIndex0);
          const monthMap = { ...(nextSchedules[ymKey] || {}) };
          const empMap = { ...(monthMap[params.employeeId] || {}) };
          const existingCell = empMap[day];
          const defaultStatus = computeRegimeShiftForDay(targetEmp, year, monthIndex0, day);

          empMap[day] = {
            ...(existingCell || {}),
            status:
              params.scheduleStatusToApply === 'BH'
                ? 'BH'
                : existingCell?.status === 'FA'
                ? defaultStatus
                : existingCell?.status || defaultStatus,
            note: stampedRecord.reason,
            extraHours:
              perDayDelta !== undefined && perDayDelta !== 0
                ? params.scheduleStatusToApply === 'BH'
                  ? perDayDelta
                  : Math.round(((existingCell?.extraHours || 0) + perDayDelta) * 100) / 100
                : existingCell?.extraHours,
            timeTrackingSubType: stampedRecord.timeTrackingSubType,
            plannedStartTime: stampedRecord.plannedStartTime,
            plannedEndTime: stampedRecord.plannedEndTime,
            actualStartTime: stampedRecord.actualStartTime,
            actualEndTime: stampedRecord.actualEndTime,
            declarationDelivered: stampedRecord.declarationDelivered,
            abonedHours:
              (params.hourBankDelta || 0) === 0 && stampedRecord.hoursDuration
                ? stampedRecord.hoursDuration
                : existingCell?.abonedHours,
            updatedBy: ctx.actorName,
            updatedAt: nowIso,
          };
          monthMap[params.employeeId] = empMap;
          nextSchedules = {
            ...nextSchedules,
            [ymKey]: monthMap,
          };
        });
      }

      const nextLogs = appendAuditLog(prev.auditLogs, {
        responsibleName: ctx.actorName,
        responsibleRole: ctx.role,
        actionType:
          stampedRecord.type === 'ATESTADO'
            ? 'ATESTADO'
            : stampedRecord.type === 'FALTA'
            ? 'FALTA'
            : stampedRecord.type === 'FERIAS'
            ? 'FERIAS'
            : stampedRecord.type === 'BANCO_HORAS'
            ? 'BANCO_HORAS'
            : stampedRecord.type === 'HORA_EXTRA'
            ? 'HORA_EXTRA'
            : stampedRecord.type === 'DECLARACAO_HORAS'
            ? 'DECLARACAO_HORAS'
            : 'FOLGA',
        employeeId: params.employeeId,
        employeeName: targetEmp?.name,
        unitId: targetEmp?.unitId,
        targetDate: stampedRecord.startDate,
        newStatus: params.scheduleStatusToApply,
        details: `${targetEmp?.name || 'Colaborador'} (${stampedRecord.startDate}): ${
          stampedRecord.reason
        }`,
      });

      return {
        ...prev,
        employees: nextEmployees,
        schedules: nextSchedules,
        auditLogs: nextLogs,
        lastUpdated: nowIso,
      };
    });
  };

  // Alterna o status de entrega física da Declaração de Horas (Entregue <-> Pendente entregar papel)
  const handleToggleDeclarationDelivered = (employeeId: string, recordId: string) => {
    const checkEmp = state.employees.find((e) => e.id === employeeId);
    if (!accessContext.canEditEmployee(checkEmp)) {
      notifyPermissionDenied('Permissão negada para alterar registros deste setor.');
      return;
    }
    commitUserMutation((prev) => {
      let updatedDateIso = '';
      let updatedDelivered = true;
      let updatedReason = '';

      const nextEmployees = prev.employees.map((emp) => {
        if (emp.id !== employeeId) return emp;
        const nextHistory = (emp.history || []).map((rec) => {
          if (rec.id !== recordId) return rec;
          const nextDeliv = !rec.declarationDelivered;
          updatedDateIso = rec.startDate;
          updatedDelivered = nextDeliv;
          let cleanReason = rec.reason
            .replace(/·\s*Declaração Entregue/gi, '')
            .replace(/·\s*Pendente entregar declaração/gi, '')
            .trim();
          cleanReason = `${cleanReason} · ${
            nextDeliv ? 'Declaração Entregue' : 'Pendente entregar declaração'
          }`;
          updatedReason = cleanReason;
          return {
            ...rec,
            declarationDelivered: nextDeliv,
            reason: cleanReason,
          };
        });
        return {
          ...emp,
          history: nextHistory,
        };
      });

      let nextSchedules = prev.schedules;
      if (updatedDateIso) {
        const { year, monthIndex0, day } = parseIsoDateParts(updatedDateIso);
        const ymKey = getYearMonthKey(year, monthIndex0);
        const existingCell = prev.schedules[ymKey]?.[employeeId]?.[day];
        if (existingCell) {
          const monthMap = { ...(prev.schedules[ymKey] || {}) };
          const empMap = { ...(monthMap[employeeId] || {}) };
          empMap[day] = {
            ...existingCell,
            declarationDelivered: updatedDelivered,
            note: updatedReason || existingCell.note,
          };
          monthMap[employeeId] = empMap;
          nextSchedules = {
            ...prev.schedules,
            [ymKey]: monthMap,
          };
        }
      }

      return {
        ...prev,
        employees: nextEmployees,
        schedules: nextSchedules,
        lastUpdated: new Date().toISOString(),
      };
    });
  };

  // Exclui um lançamento de horário/declaração e estorna eventual impacto no Banco de Horas
  const handleDeleteTimeRecord = (employeeId: string, recordId: string) => {
    const checkEmp = state.employees.find((e) => e.id === employeeId);
    if (!accessContext.canEditEmployee(checkEmp)) {
      notifyPermissionDenied('Permissão negada para excluir registros deste setor.');
      return;
    }
    commitUserMutation((prev) => {
      const nextEmployees = prev.employees.map((emp) => {
        if (emp.id !== employeeId) return emp;
        const targetRec = (emp.history || []).find((r) => r.id === recordId);
        if (!targetRec) return emp;
        const revertDelta = -(Number(targetRec.extraHours) || 0);
        const nextBal = Math.round((emp.hourBankBalance + revertDelta) * 100) / 100;
        return {
          ...emp,
          hourBankBalance: nextBal,
          history: (emp.history || []).filter((r) => r.id !== recordId),
        };
      });

      return {
        ...prev,
        employees: nextEmployees,
        lastUpdated: new Date().toISOString(),
      };
    });
  };

  // Importa lote de colaboradores do Assistente de Arquivos e gera a escala deles
  const handleImportEmployeesBatch = (newEmployees: Employee[]) => {
    if (accessContext.isReadOnlyCollaborator) {
      notifyPermissionDenied('Permissão negada: O perfil COLABORADOR não pode importar cadastros.');
      return;
    }
    commitUserMutation((prev) => {
      const ctx = getEffectiveAccessContext(prev, currentUser);
      const combined = [...prev.employees, ...newEmployees];
      const now = new Date();
      const updatedSchedules = generateAutomaticScheduleForMonth(
        combined,
        prev.schedules,
        now.getFullYear(),
        now.getMonth(),
        true
      );
      const nextLogs = appendAuditLog(prev.auditLogs, {
        responsibleName: ctx.actorName,
        responsibleRole: ctx.role,
        actionType: 'CADASTRO_COLABORADOR',
        details: `Importação em lote de ${newEmployees.length} colaboradores via arquivo.`,
      });
      return deduplicateEscalaProState({
        ...prev,
        employees: combined,
        schedules: updatedSchedules,
        auditLogs: nextLogs,
        lastUpdated: new Date().toISOString(),
      });
    });
  };

  // Aplica escala importada diretamente na página de Escalas (copiando dia a dia cada plantão/folga do arquivo)
  const handleApplyImportedSchedule = (
    items: {
      employeeId?: string;
      newEmployee?: Employee;
      updatedRegime?: ScheduleRegime;
      updatedShift?: 'Diurno' | 'Noturno';
      updatedWorkHours?: string;
      hourBankDelta?: number;
      cells: { ymKey: string; day: number; status: ShiftStatus; note?: string }[];
    }[]
  ) => {
    if (accessContext.isReadOnlyCollaborator) {
      notifyPermissionDenied('Permissão negada: O perfil COLABORADOR não pode importar escalas.');
      return;
    }
    commitUserMutation((prev) => {
      const ctx = getEffectiveAccessContext(prev, currentUser);
      const nowIso = new Date().toISOString();
      let nextEmployees = [...prev.employees];
      const nextSchedules: MonthlyScheduleMap = { ...prev.schedules };

      // Clona profundamente os meses que serão afetados
      const touchedMonths = new Set<string>();
      for (const item of items) {
        for (const c of item.cells) {
          touchedMonths.add(c.ymKey);
        }
      }
      for (const ym of touchedMonths) {
        nextSchedules[ym] = { ...(nextSchedules[ym] || {}) };
      }

      for (const item of items) {
        let targetEmpId = item.employeeId || '';

        if (targetEmpId) {
          nextEmployees = nextEmployees.map((emp) => {
            if (emp.id !== targetEmpId) return emp;
            const currentBal = Number(emp.hourBankBalance) || 0;
            const delta = Number(item.hourBankDelta) || 0;
            return {
              ...emp,
              regime: item.updatedRegime || emp.regime,
              defaultShift: item.updatedShift || emp.defaultShift,
              workHours: item.updatedWorkHours || emp.workHours,
              hourBankBalance: Math.round((currentBal + delta) * 100) / 100,
            };
          });
        } else if (item.newEmployee) {
          targetEmpId = item.newEmployee.id;
          nextEmployees.push(item.newEmployee);
        }

        if (!targetEmpId) continue;

        for (const cell of item.cells) {
          if (!nextSchedules[cell.ymKey]) {
            nextSchedules[cell.ymKey] = {};
          }
          if (!nextSchedules[cell.ymKey][targetEmpId]) {
            nextSchedules[cell.ymKey][targetEmpId] = {};
          } else {
            nextSchedules[cell.ymKey][targetEmpId] = {
              ...nextSchedules[cell.ymKey][targetEmpId],
            };
          }

          const existingCell = nextSchedules[cell.ymKey][targetEmpId][cell.day];
          nextSchedules[cell.ymKey][targetEmpId][cell.day] = {
            ...(existingCell || {}),
            status: cell.status,
            note: cell.note || existingCell?.note || 'Importado da escala',
            updatedBy: ctx.actorName,
            updatedAt: nowIso,
          };
        }
      }

      const nextLogs = appendAuditLog(prev.auditLogs, {
        responsibleName: ctx.actorName,
        responsibleRole: ctx.role,
        actionType: 'IMPORTACAO_ESCALA',
        details: `Importação direta de escala concluída para ${items.length} colaboradores.`,
      });

      return deduplicateEscalaProState({
        ...prev,
        employees: nextEmployees,
        schedules: nextSchedules,
        auditLogs: nextLogs,
        lastUpdated: nowIso,
      });
    });
  };

  // Aplica lote de saldos do Importador Inteligente de Banco de Horas (vinculando pelo nome aos colaboradores existentes)
  const handleApplyHourBankBatch = (
    updates: {
      employeeId?: string;
      newEmployee?: Employee;
      hoursValue: number;
      mode: 'REPLACE' | 'ADD';
      reason: string;
    }[]
  ) => {
    if (accessContext.isReadOnlyCollaborator) {
      notifyPermissionDenied('Permissão negada: O perfil COLABORADOR não pode alterar saldos.');
      return;
    }
    commitUserMutation((prev) => {
      const ctx = getEffectiveAccessContext(prev, currentUser);
      const todayIso = new Date().toISOString().slice(0, 10);
      let nextEmployees = [...prev.employees];
      const newlyCreated: Employee[] = [];

      for (const item of updates) {
        if (item.employeeId) {
          nextEmployees = nextEmployees.map((emp) => {
            if (emp.id !== item.employeeId) return emp;
            const currentBal = Number(emp.hourBankBalance) || 0;
            const newBal =
              item.mode === 'ADD'
                ? Math.round((currentBal + item.hoursValue) * 100) / 100
                : Math.round(item.hoursValue * 100) / 100;
            const delta = Math.round((newBal - currentBal) * 100) / 100;

            const logRecord: AbsenceRecord = {
              id: `hb-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
              employeeId: emp.id,
              type: 'HORA_EXTRA',
              startDate: todayIso,
              daysCount: 1,
              reason: item.reason,
              extraHours: delta,
              registeredBy: ctx.actorName,
              registeredByRole: ctx.role,
              createdAt: new Date().toISOString(),
            };

            return {
              ...emp,
              hourBankBalance: newBal,
              history: [logRecord, ...(emp.history || [])],
            };
          });
        } else if (item.newEmployee) {
          const logRecord: AbsenceRecord = {
            id: `hb-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            employeeId: item.newEmployee.id,
            type: 'HORA_EXTRA',
            startDate: todayIso,
            daysCount: 1,
            reason: item.reason,
            extraHours: item.hoursValue,
            registeredBy: ctx.actorName,
            registeredByRole: ctx.role,
            createdAt: new Date().toISOString(),
          };
          const empWithHistory: Employee = {
            ...item.newEmployee,
            history: [logRecord],
          };
          nextEmployees.push(empWithHistory);
          newlyCreated.push(empWithHistory);
        }
      }

      const now = new Date();
      const nextSchedules =
        newlyCreated.length > 0
          ? generateAutomaticScheduleForMonth(
              newlyCreated,
              prev.schedules,
              now.getFullYear(),
              now.getMonth(),
              true
            )
          : prev.schedules;

      const nextLogs = appendAuditLog(prev.auditLogs, {
        responsibleName: ctx.actorName,
        responsibleRole: ctx.role,
        actionType: 'BANCO_HORAS',
        details: `Importação/atualização em lote de Banco de Horas para ${updates.length} colaboradores.`,
      });

      return deduplicateEscalaProState({
        ...prev,
        employees: nextEmployees,
        schedules: nextSchedules,
        auditLogs: nextLogs,
        lastUpdated: new Date().toISOString(),
      });
    });
  };

  // Atualiza individualmente o saldo de Banco de Horas de um colaborador
  const handleUpdateSingleEmployeeHourBank = (
    employeeId: string,
    newBalance: number,
    deltaHours: number,
    reason: string
  ) => {
    const checkEmp = state.employees.find((e) => e.id === employeeId);
    if (!accessContext.canEditEmployee(checkEmp)) {
      notifyPermissionDenied(
        'Permissão negada: Você não possui permissão para ajustar o Banco de Horas deste colaborador.'
      );
      return;
    }
    commitUserMutation((prev) => {
      const ctx = getEffectiveAccessContext(prev, currentUser);
      const todayIso = new Date().toISOString().slice(0, 10);
      const targetEmp = prev.employees.find((e) => e.id === employeeId);
      const nextEmployees = prev.employees.map((emp) => {
        if (emp.id !== employeeId) return emp;
        const logRecord: AbsenceRecord = {
          id: `hb-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          employeeId: emp.id,
          type: 'HORA_EXTRA',
          startDate: todayIso,
          daysCount: 1,
          reason,
          extraHours: deltaHours,
          registeredBy: ctx.actorName,
          registeredByRole: ctx.role,
          createdAt: new Date().toISOString(),
        };
        return {
          ...emp,
          hourBankBalance: Math.round(newBalance * 100) / 100,
          history: [logRecord, ...(emp.history || [])],
        };
      });

      const nextLogs = appendAuditLog(prev.auditLogs, {
        responsibleName: ctx.actorName,
        responsibleRole: ctx.role,
        actionType: 'BANCO_HORAS',
        employeeId,
        employeeName: targetEmp?.name,
        targetDate: todayIso,
        details: `Ajuste de Banco de Horas de ${targetEmp?.name || 'Colaborador'}: ${
          deltaHours >= 0 ? `+${deltaHours}h` : `${deltaHours}h`
        } (${reason})`,
      });

      return {
        ...prev,
        employees: nextEmployees,
        auditLogs: nextLogs,
        lastUpdated: new Date().toISOString(),
      };
    });
  };

  const handleUpdateManagerAndUnits = (
    manager: ManagerProfile,
    units: HospitalUnit[]
  ) => {
    if (!accessContext.canManageSettings) {
      verifyBackendPermission('MANAGE_SETTINGS');
      notifyPermissionDenied(
        'Apenas o perfil ADMINISTRADOR pode alterar os setores globais e configurações da instituição.'
      );
      return;
    }
    verifyBackendPermission('MANAGE_SETTINGS');
    commitUserMutation((prev) => {
      const ctx = getEffectiveAccessContext(prev, currentUser);
      const validIds = new Set(units.map((u) => u.id));
      const fallbackUnitId = units[0]?.id || 'unit-default-1';

      // Se uma unidade/setor foi removida, realoca seus colaboradores para uma unidade de mesmo nome ou para a primeira unidade restante
      const remappedEmployees = prev.employees.map((emp) => {
        if (validIds.has(emp.unitId)) return emp;
        const oldUnit = prev.units.find((u) => u.id === emp.unitId);
        const sameNameUnit = oldUnit
          ? units.find(
              (u) =>
                u.name.trim().toLowerCase() === oldUnit.name.trim().toLowerCase()
            )
          : undefined;
        return {
          ...emp,
          unitId: sameNameUnit?.id || fallbackUnitId,
        };
      });

      const nextLogs = appendAuditLog(prev.auditLogs, {
        responsibleName: ctx.actorName,
        responsibleRole: ctx.role,
        actionType: 'CONFIGURACAO',
        details: `Atualização institucional: ${manager.hospitalName} (${units.length} unidades ativas).`,
      });

      return deduplicateEscalaProState({
        ...prev,
        manager,
        units,
        employees: remappedEmployees,
        auditLogs: nextLogs,
        lastUpdated: new Date().toISOString(),
      });
    });
  };

  const handleUpdatePushConfig = (pushConfig: PushNotificationConfig) => {
    commitUserMutation((prev) => ({
      ...prev,
      pushConfig,
      lastUpdated: new Date().toISOString(),
    }));
  };

  if (showSplash) {
    return <SplashScreen onComplete={() => setShowSplash(false)} />;
  }

  if (!currentUser) {
    return <AuthScreen onAuthenticated={handleUserAuthenticated} />;
  }

  if (isCloudHydrating && !state.manager.onboardingCompleted) {
    return (
      <div className="min-h-screen bg-[#f8fafc] text-slate-900 flex flex-col items-center justify-center p-6 text-center">
        <div className="bg-white border border-slate-200/90 shadow-sm rounded-3xl p-7 max-w-sm w-full flex flex-col items-center">
          <Logo size={52} />
          <p className="mt-4 text-sm font-extrabold text-slate-900 tracking-tight">
            Carregando seu ambiente hospitalar...
          </p>
          <p className="mt-1 text-xs text-slate-500">
            Sincronizando setores, funcionários e escalas da sua conta
          </p>
          <div className="mt-4 w-full h-1.5 bg-slate-100 rounded-full overflow-hidden">
            <div className="h-full w-2/3 bg-blue-600 rounded-full animate-pulse" />
          </div>
        </div>
      </div>
    );
  }

  if (!state.manager.onboardingCompleted) {
    return (
      <OnboardingModal
        initialManager={{
          ...state.manager,
          name: state.manager.name || currentUser.name,
          hospitalName: state.manager.hospitalName || currentUser.hospitalName || '',
          sectorName: state.manager.sectorName || currentUser.sectorName || '',
          role: state.manager.role || currentUser.role || '',
        }}
        initialUnits={state.units}
        onCompleteOnboarding={handleCompleteOnboarding}
        onBackToAuth={handleLogout}
        onLoadDemoData={handleLoadDemoData}
      />
    );
  }

  const selectedModalEmployee: Employee | null =
    modalEmployeeTarget && modalEmployeeTarget !== 'NEW'
      ? state.employees.find((e) => e.id === modalEmployeeTarget) || null
      : null;

  const visibleNavItems = NAV_ITEMS.filter((item) =>
    accessContext.isReadOnlyCollaborator ? item.allowCollaborator : true
  );

  const primaryMobileTabIds: PageId[] = ['inicio', 'escala', 'colaboradores', 'banco_horas'];
  const primaryMobileTabs = NAV_ITEMS.filter((item) => primaryMobileTabIds.includes(item.id));
  const isSecondaryMobilePageActive = !primaryMobileTabIds.includes(navContext.activePage);

  return (
    <div className="min-h-screen w-full max-w-full overflow-x-clip bg-[#f8fafc] text-[#0f172a] flex flex-col md:flex-row">
      {/* MENU LATERAL FIXO À ESQUERDA (DESKTOP >= 768px) — IDENTIDADE SAAS HOSPITALAR CLARA E SOFISTICADA */}
      <aside className="no-print hidden md:flex md:w-64 md:flex-col md:fixed md:inset-y-0 bg-white text-slate-800 border-r border-slate-200/90 z-30 shadow-2xs">
        <div className="px-5 py-4 flex items-center gap-3 border-b border-slate-100">
          <Logo size={38} />
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <span className="text-lg font-extrabold tracking-tight text-slate-900 block truncate">
                Escala<span className="text-blue-600">Pro</span>
              </span>
              <span className="px-1.5 py-0.5 rounded bg-blue-50 text-blue-700 border border-blue-200/70 text-[9px] font-extrabold uppercase tracking-wider">
                SaaS
              </span>
            </div>
            <span className="text-[11px] font-medium text-slate-500 block truncate">
              {state.manager.hospitalName || 'Gestão Hospitalar'}
            </span>
          </div>
        </div>

        <nav className="flex-1 px-3 py-4 space-y-5 overflow-y-auto">
          {(
            [
              { key: 'OPERACAO', title: 'Operação & Plantão' },
              { key: 'GESTAO', title: 'Ocorrências & Relatórios' },
              { key: 'ADMIN', title: 'Administração & Conta' },
            ] as const
          ).map((group) => {
            const items = visibleNavItems.filter((i) => i.group === group.key);
            if (items.length === 0) return null;
            return (
              <div key={group.key} className="space-y-1">
                <p className="px-3 text-[10px] font-extrabold uppercase tracking-wider text-slate-400">
                  {group.title}
                </p>
                {items.map((item) => {
                  const Icon = item.icon;
                  const isActive = navContext.activePage === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => updateNav({ activePage: item.id })}
                      className={`w-full flex items-center justify-between gap-2.5 px-3 py-2.5 rounded-xl text-xs font-bold transition-all cursor-pointer whitespace-nowrap ${
                        isActive
                          ? 'bg-blue-600 text-white shadow-xs'
                          : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                      }`}
                    >
                      <span className="flex items-center gap-2.5 min-w-0">
                        <Icon
                          className={`w-4 h-4 shrink-0 ${
                            isActive ? 'text-white' : 'text-slate-400'
                          }`}
                        />
                        <span className="truncate">{item.label}</span>
                      </span>
                      {item.id === 'setores' && (
                        <span
                          className={`px-1.5 py-0.5 rounded-md text-[10px] font-extrabold tabular-nums ${
                            isActive
                              ? 'bg-blue-700 text-white'
                              : 'bg-slate-100 text-slate-600'
                          }`}
                        >
                          {state.units.length}
                        </span>
                      )}
                      {item.id === 'colaboradores' && (
                        <span
                          className={`px-1.5 py-0.5 rounded-md text-[10px] font-extrabold tabular-nums ${
                            isActive
                              ? 'bg-blue-700 text-white'
                              : 'bg-slate-100 text-slate-600'
                          }`}
                        >
                          {state.employees.filter((e) => e.active).length}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            );
          })}
        </nav>

        <div className="p-3.5 border-t border-slate-200/80 bg-slate-50/60 space-y-2">
          {!accessContext.isReadOnlyCollaborator && (
            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                onClick={() => handleOpenQuickLeaveWizard(null, 'ATESTADO')}
                className="flex items-center justify-center gap-1.5 px-2.5 py-2 rounded-xl bg-amber-50 hover:bg-amber-100 text-amber-900 border border-amber-200/90 text-[11px] font-bold transition-colors cursor-pointer"
                title="Registrar Atestado, Folga BH, Falta ou Declaração"
              >
                <FileWarning className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                <span className="truncate">+ Ocorrência</span>
              </button>

              <button
                type="button"
                onClick={() => setModalEmployeeTarget('NEW')}
                className="flex items-center justify-center gap-1.5 px-2.5 py-2 rounded-xl bg-blue-50 hover:bg-blue-100 text-blue-800 border border-blue-200/90 text-[11px] font-bold transition-colors cursor-pointer"
                title="Cadastrar Novo Funcionário"
              >
                <UserPlus className="w-3.5 h-3.5 text-blue-600 shrink-0" />
                <span className="truncate">+ Funcionário</span>
              </button>
            </div>
          )}

          {!isInstalled && isInstallable && (
            <button
              type="button"
              onClick={installApp}
              className="w-full flex items-center justify-center gap-2 px-3 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold cursor-pointer"
            >
              <Download className="w-3.5 h-3.5 text-blue-400 shrink-0" />
              <span className="truncate">Instalar Aplicativo</span>
            </button>
          )}

          {/* Conta Conectada & Botão Trocar de Usuário */}
          <div className="pt-2 border-t border-slate-200/80 flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => updateNav({ activePage: 'configuracoes' })}
              className="min-w-0 text-left flex items-center gap-2.5 flex-1 hover:opacity-80 cursor-pointer"
            >
              <div className="w-8 h-8 rounded-xl bg-blue-600 text-white flex items-center justify-center font-extrabold text-xs shrink-0">
                {(state.manager.name || currentUser.name || 'G').slice(0, 2).toUpperCase()}
              </div>
              <div className="min-w-0">
                <p className="text-xs font-extrabold text-slate-900 truncate">
                  {state.manager.name || currentUser.name}
                </p>
                <p className="text-[10px] text-slate-500 truncate flex items-center gap-1">
                  <Cloud className="w-3 h-3 shrink-0 text-blue-600" />
                  <span className="truncate">{currentUser.email}</span>
                </p>
              </div>
            </button>
            <button
              type="button"
              onClick={handleLogout}
              title="Trocar de Usuário / Sair"
              className="p-2 rounded-xl bg-white hover:bg-red-50 text-slate-500 hover:text-red-600 border border-slate-200 transition-colors cursor-pointer shrink-0"
            >
              <LogOut className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </aside>

      {/* ÁREA PRINCIPAL (Desktop com margem esquerda w-64 e min-w-0 para nunca cortar na direita) */}
      <div className="flex-1 min-w-0 w-full max-w-full md:pl-64 flex flex-col min-h-screen overflow-x-clip">
        {/* TOP BAR SAAS HOSPITALAR */}
        <header className="no-print sticky top-0 z-20 bg-white/95 backdrop-blur-md border-b border-slate-200/90 pt-safe w-full max-w-full shadow-2xs">
          {(isCloudHydrating || cloudSyncStatus === 'syncing') && (
            <div className="h-0.5 w-full bg-blue-100 overflow-hidden">
              <div className="h-full w-1/2 bg-blue-600 animate-pulse" />
            </div>
          )}
          <div className="px-3.5 sm:px-4 md:px-6 min-h-[60px] md:min-h-[68px] py-2 flex items-center justify-between gap-2 sm:gap-3 w-full max-w-full">
            {/* Zona 1: Identificação Oficial do Hospital, Setor e Gestor */}
            <div className="flex items-center gap-2.5 sm:gap-3 min-w-0 flex-1">
              <div className="md:hidden shrink-0">
                <Logo size={32} />
              </div>
              <div className="hidden md:flex w-10 h-10 rounded-xl bg-blue-50 border border-blue-200/80 items-center justify-center text-blue-600 shrink-0">
                <Building2 className="w-5 h-5" />
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-sm md:text-base font-extrabold text-slate-900 truncate leading-tight">
                    {state.manager.hospitalName || 'Hospital / Instituição de Saúde'}
                  </span>
                  <span className="hidden sm:inline-flex items-center px-2 py-0.5 rounded-md bg-blue-50 border border-blue-200/80 text-blue-800 text-[11px] font-bold">
                    {state.manager.sectorName || 'Gestão Geral'}
                  </span>
                  <span className="hidden lg:inline-flex items-center px-2 py-0.5 rounded-md bg-slate-100 text-slate-700 text-[11px] font-semibold">
                    {state.units.length} {state.units.length === 1 ? 'setor' : 'setores'} ·{' '}
                    {state.employees.filter((e) => e.active).length} funcionários ativos
                  </span>
                </div>
                <div className="flex items-center gap-2 text-[11px] text-slate-500 truncate leading-tight mt-0.5">
                  <span className="font-semibold text-slate-700 truncate">
                    {state.manager.name || currentUser.name}
                  </span>
                  <span className="hidden sm:inline">·</span>
                  <span className="hidden sm:inline truncate">
                    {state.manager.role || 'Coordenação de Escalas'}
                  </span>
                  <span className="hidden md:inline text-emerald-700 font-semibold">
                    · {cloudSyncStatus === 'syncing' || isCloudHydrating ? 'Sincronizando...' : 'Sincronizado'}
                  </span>
                </div>
              </div>
            </div>

            {/* Zona 2: Seletor de Perfil RBAC + Sincronizar + Ação Primária */}
            <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
              {!isOnline && (
                <span className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-amber-50 border border-amber-200 text-xs font-bold text-amber-800">
                  <WifiOff className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">Offline</span>
                </span>
              )}

              {/* Seletor rápido de Perfil de Acesso (RBAC) */}
              <div className="flex items-center gap-1 bg-slate-100 hover:bg-slate-200/70 border border-slate-200 rounded-xl px-2.5 py-1.5 transition-colors">
                <ShieldCheck className="w-3.5 h-3.5 text-blue-600 shrink-0 hidden sm:block" />
                <select
                  aria-label="Perfil de Acesso RBAC"
                  value={accessContext.role}
                  onChange={(e) =>
                    handleUpdateAccessControl({
                      activeViewRole: e.target.value as AccessRole,
                    })
                  }
                  className="bg-transparent text-xs font-bold text-slate-800 focus:outline-none cursor-pointer pr-1"
                >
                  <option value="ADMINISTRADOR">Perfil: Administrador</option>
                  <option value="LIDER">Perfil: Líder de Setor</option>
                  <option value="COLABORADOR">Perfil: Funcionário</option>
                </select>
              </div>

              <button
                type="button"
                onClick={handleManualCloudSync}
                disabled={isCheckingVerification}
                title="Sincronizar dados entre Computador e Celular"
                className="inline-flex items-center justify-center gap-1.5 px-2.5 py-2 rounded-xl bg-white hover:bg-blue-50 text-slate-700 hover:text-blue-700 border border-slate-200 text-xs font-bold transition-colors cursor-pointer disabled:opacity-60 shrink-0"
              >
                <RefreshCw
                  className={`w-3.5 h-3.5 text-blue-600 ${
                    isCheckingVerification ? 'animate-spin' : ''
                  }`}
                />
                <span className="hidden sm:inline">Sincronizar</span>
              </button>

              {!accessContext.isReadOnlyCollaborator && (
                <button
                  type="button"
                  onClick={() => {
                    setNewEmployeeUnitId(
                      accessContext.isLeader ? accessContext.allowedUnitIds[0] || null : null
                    );
                    setModalEmployeeTarget('NEW');
                  }}
                  className="px-3.5 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold transition-colors whitespace-nowrap shrink-0 shadow-2xs cursor-pointer"
                >
                  + Funcionário
                </button>
              )}
            </div>
          </div>

          {/* Barra contextual de escopo RBAC quando em modo LÍDER ou COLABORADOR */}
          {accessContext.role !== 'ADMINISTRADOR' && (
            <div className="px-3.5 sm:px-6 py-2 bg-slate-900 text-white text-xs flex flex-wrap items-center justify-between gap-2 border-t border-slate-800">
              {accessContext.role === 'LIDER' ? (
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-bold text-blue-300">
                    Modo Líder de Setor Ativo:
                  </span>
                  <span className="text-slate-300">
                    Gestão restrita aos setores selecionados:
                  </span>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {state.units.map((u) => {
                      const checked = accessContext.allowedUnitIds.includes(u.id);
                      return (
                        <button
                          key={u.id}
                          type="button"
                          onClick={() => {
                            const curr = accessContext.allowedUnitIds;
                            const next = checked
                              ? curr.length > 1
                                ? curr.filter((id) => id !== u.id)
                                : curr
                              : [...curr, u.id];
                            handleUpdateAccessControl({ activeLeaderUnitIds: next });
                          }}
                          className={`px-2 py-0.5 rounded-md text-[11px] font-bold transition-colors cursor-pointer ${
                            checked
                              ? 'bg-blue-600 text-white'
                              : 'bg-slate-800 text-slate-400 hover:text-white'
                          }`}
                        >
                          {checked ? '✓ ' : ''}
                          {u.name}
                        </button>
                      );
                    })}
                  </div>
                </div>
              ) : (
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-bold text-amber-300">
                    Modo Funcionário (Consulta Individual):
                  </span>
                  <span className="text-slate-300">Visualizando como:</span>
                  <select
                    value={accessContext.linkedEmployeeId || ''}
                    onChange={(e) => {
                      const empId = e.target.value;
                      handleUpdateAccessControl({
                        activeCollaboratorEmployeeId: empId,
                      });
                    }}
                    className="bg-slate-800 border border-slate-700 text-white rounded-lg px-2 py-1 text-xs font-bold"
                  >
                    {state.employees
                      .filter((e) => e.active)
                      .map((emp) => (
                        <option key={emp.id} value={emp.id}>
                          {emp.name} ({emp.role})
                        </option>
                      ))}
                  </select>
                  {accessContext.linkedEmployeeId && (
                    <button
                      type="button"
                      onClick={() => setModalEmployeeTarget(accessContext.linkedEmployeeId!)}
                      className="px-2.5 py-1 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-[11px] font-bold cursor-pointer"
                    >
                      Minha Ficha & Escala
                    </button>
                  )}
                </div>
              )}
              <button
                type="button"
                onClick={() =>
                  handleUpdateAccessControl({ activeViewRole: 'ADMINISTRADOR' })
                }
                className="text-[11px] font-bold text-slate-300 hover:text-white underline cursor-pointer"
              >
                Voltar para Administrador Total
              </button>
            </div>
          )}
        </header>

        {/* CONTEÚDO DA TELA ATIVA (Aproveita até 1600px no Desktop para grade estilo Excel) */}
        <main className="flex-1 min-w-0 p-3.5 sm:p-4 md:p-6 pb-24 md:pb-10 max-w-[1600px] w-full mx-auto space-y-5 overflow-x-clip">
          {syncNoticeMsg && (
            <div className="no-print p-3.5 rounded-2xl bg-blue-50 border border-blue-200 text-blue-950 text-xs font-semibold flex items-center gap-2 shadow-2xs">
              <CheckCircle2 className="w-4 h-4 text-blue-600 shrink-0" />
              <span>{syncNoticeMsg}</span>
            </div>
          )}

          {navContext.activePage === 'inicio' && (
            <DashboardPage
              state={state}
              onNavigate={updateNav}
              onOpenEmployeeModal={(empId) => {
                setNewEmployeeUnitId(null);
                setModalEmployeeTarget(empId);
              }}
              onOpenNewEmployeeForUnit={(unitId) => {
                setNewEmployeeUnitId(unitId);
                setModalEmployeeTarget('NEW');
              }}
              onOpenQuickLeaveWizard={handleOpenQuickLeaveWizard}
              onUpdateScheduleCell={handleUpdateScheduleCell}
            />
          )}

          {navContext.activePage === 'escala' && (
            <SchedulePage
              state={state}
              navContext={navContext}
              onUpdateNav={updateNav}
              onGenerateAutoSchedule={handleGenerateAutoSchedule}
              onUpdateScheduleCell={handleUpdateScheduleCell}
              onApplyImportedSchedule={handleApplyImportedSchedule}
              onOpenEmployeeModal={(empId) => {
                setNewEmployeeUnitId(null);
                setModalEmployeeTarget(empId);
              }}
            />
          )}

          {navContext.activePage === 'colaboradores' && (
            <CollaboratorsPage
              state={state}
              navContext={navContext}
              onUpdateNav={updateNav}
              onOpenEmployeeModal={(empId) => {
                setNewEmployeeUnitId(
                  navContext.selectedUnitFilter !== 'TODAS' ? navContext.selectedUnitFilter : null
                );
                setModalEmployeeTarget(empId || 'NEW');
              }}
              onOpenQuickLeaveWizard={handleOpenQuickLeaveWizard}
            />
          )}

          {navContext.activePage === 'banco_horas' && (
            <HourBankPage
              state={state}
              onApplyHourBankBatch={handleApplyHourBankBatch}
              onUpdateSingleEmployeeHourBank={handleUpdateSingleEmployeeHourBank}
              onApplyLeaveOrOccurrence={handleApplyLeaveOrOccurrence}
              onToggleDeclarationDelivered={handleToggleDeclarationDelivered}
              onDeleteTimeRecord={handleDeleteTimeRecord}
            />
          )}

          {navContext.activePage === 'importar' && (
            <ImportExportPage
              state={state}
              onImportEmployeesBatch={handleImportEmployeesBatch}
              onRestoreBackupState={(restored) =>
                commitUserMutation(() => ({
                  ...deduplicateEscalaProState(restored),
                  lastUpdated: new Date().toISOString(),
                }))
              }
              onNavigate={updateNav}
            />
          )}

          {(navContext.activePage === 'setores' ||
            navContext.activePage === 'administracao' ||
            navContext.activePage === 'configuracoes') && (
            <SettingsPage
              state={state}
              currentUser={currentUser}
              initialSection={
                navContext.activePage === 'setores'
                  ? 'SETORES'
                  : navContext.activePage === 'administracao'
                  ? 'ADMINISTRACAO'
                  : 'PERFIL'
              }
              onNavigate={updateNav}
              onLogout={handleLogout}
              onDeleteAccount={handleDeleteAccount}
              onUpdateManagerAndUnits={handleUpdateManagerAndUnits}
              onUpdatePushConfig={handleUpdatePushConfig}
              onUpdateAccessControl={handleUpdateAccessControl}
              onLoadDemoData={handleLoadDemoData}
              onOpenNewEmployeeForUnit={(unitId) => {
                setNewEmployeeUnitId(unitId);
                setModalEmployeeTarget('NEW');
              }}
            />
          )}
        </main>
      </div>

      {/* GAVETA DE MENU MOBILE (BOTTOM SHEET PARA SETORES, RELATÓRIOS, ADMINISTRAÇÃO E PERFIL) */}
      {mobileMenuOpen && (
        <div
          className="no-print md:hidden fixed inset-0 z-40 bg-slate-900/50 backdrop-blur-xs flex flex-col justify-end"
          onClick={() => setMobileMenuOpen(false)}
        >
          <div
            className="bg-white rounded-t-3xl border-t border-slate-200 p-4 pb-24 space-y-4 max-h-[82vh] overflow-y-auto shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <div className="flex items-center gap-2.5">
                <Logo size={28} />
                <div>
                  <p className="text-sm font-extrabold text-slate-900">
                    Módulos do Escala<span className="text-blue-600">Pro</span>
                  </p>
                  <p className="text-[11px] text-slate-500">
                    {state.manager.hospitalName || 'Gestão Hospitalar'}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                className="p-2 rounded-xl bg-slate-100 text-slate-600 hover:bg-slate-200 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {!accessContext.isReadOnlyCollaborator && (
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setMobileMenuOpen(false);
                    handleOpenQuickLeaveWizard(null, 'ATESTADO');
                  }}
                  className="flex items-center justify-center gap-2 p-3 rounded-2xl bg-amber-50 text-amber-900 border border-amber-200 text-xs font-extrabold cursor-pointer"
                >
                  <FileWarning className="w-4 h-4 text-amber-600 shrink-0" />
                  <span>+ Atestado / BH</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMobileMenuOpen(false);
                    setModalEmployeeTarget('NEW');
                  }}
                  className="flex items-center justify-center gap-2 p-3 rounded-2xl bg-blue-600 text-white text-xs font-extrabold cursor-pointer"
                >
                  <UserPlus className="w-4 h-4 shrink-0" />
                  <span>+ Funcionário</span>
                </button>
              </div>
            )}

            <div className="grid grid-cols-2 gap-2">
              {visibleNavItems.map((item) => {
                const Icon = item.icon;
                const isActive = navContext.activePage === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      updateNav({ activePage: item.id });
                      setMobileMenuOpen(false);
                    }}
                    className={`flex items-center gap-2.5 p-3 rounded-2xl border text-left text-xs font-bold transition-colors cursor-pointer ${
                      isActive
                        ? 'bg-blue-600 text-white border-blue-700'
                        : 'bg-slate-50 text-slate-800 border-slate-200 hover:bg-slate-100'
                    }`}
                  >
                    <Icon className="w-4 h-4 shrink-0" />
                    <span className="truncate">{item.label}</span>
                  </button>
                );
              })}
            </div>

            <div className="pt-2 border-t border-slate-100 flex items-center justify-between gap-2">
              <div className="min-w-0">
                <p className="text-xs font-bold text-slate-900 truncate">
                  {state.manager.name || currentUser.name}
                </p>
                <p className="text-[11px] text-slate-500 truncate">{currentUser.email}</p>
              </div>
              <button
                type="button"
                onClick={handleLogout}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-red-50 text-red-700 border border-red-200 text-xs font-bold cursor-pointer"
              >
                <LogOut className="w-3.5 h-3.5" />
                <span>Sair</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* BARRA DE NAVEGAÇÃO INFERIOR FIXA (5 ABAS ERGONÔMICAS NO MOBILE < 768px) */}
      <nav className="no-print md:hidden fixed bottom-0 left-0 right-0 z-30 bg-white/95 backdrop-blur-md border-t border-slate-200/90 pb-safe shadow-sm">
        <div className="grid grid-cols-5 items-center h-16">
          {primaryMobileTabs.map((item) => {
            const Icon = item.icon;
            const isActive = navContext.activePage === item.id && !mobileMenuOpen;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setMobileMenuOpen(false);
                  updateNav({ activePage: item.id });
                }}
                className={`flex flex-col items-center justify-center h-full min-h-[44px] transition-colors cursor-pointer ${
                  isActive ? 'text-blue-600' : 'text-slate-500 hover:text-slate-900'
                }`}
              >
                <Icon className="w-4 h-4" />
                <span className="text-[10px] font-extrabold tracking-tight mt-1 whitespace-nowrap">
                  {item.shortLabel}
                </span>
              </button>
            );
          })}
          <button
            type="button"
            onClick={() => setMobileMenuOpen((prev) => !prev)}
            className={`flex flex-col items-center justify-center h-full min-h-[44px] transition-colors cursor-pointer ${
              mobileMenuOpen || isSecondaryMobilePageActive
                ? 'text-blue-600'
                : 'text-slate-500 hover:text-slate-900'
            }`}
          >
            <Menu className="w-4 h-4" />
            <span className="text-[10px] font-extrabold tracking-tight mt-1 whitespace-nowrap">
              Mais
            </span>
          </button>
        </div>
      </nav>

      {/* MODAL GLOBAL DE PRONTUÁRIO / FICHA DO COLABORADOR */}
      {modalEmployeeTarget !== null && (
        <EmployeeModal
          state={state}
          employee={selectedModalEmployee}
          initialUnitId={newEmployeeUnitId}
          onClose={() => {
            setNewEmployeeUnitId(null);
            setModalEmployeeTarget(null);
          }}
          onSaveEmployee={handleSaveEmployee}
          onDeleteEmployee={handleDeleteEmployee}
          onRegisterAbsenceOrLeave={handleRegisterAbsenceOrLeave}
        />
      )}

      {/* ASSISTENTE GUIADO DE LANÇAMENTO MANUAL DE ATESTADO / HORAS / FALTA / FÉRIAS */}
      {quickWizardConfig.open && (
        <QuickLeaveWizardModal
          state={state}
          initialEmployeeId={quickWizardConfig.employeeId}
          initialType={quickWizardConfig.initialType}
          initialStartDateIso={quickWizardConfig.initialStartDateIso}
          onClose={() =>
            setQuickWizardConfig((prev) => ({
              ...prev,
              open: false,
            }))
          }
          onApplyLeaveOrOccurrence={handleApplyLeaveOrOccurrence}
        />
      )}
    </div>
  );
}
