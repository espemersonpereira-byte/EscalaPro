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
  hasCompletedManagerProfile,
  parseIsoDateParts,
  reapplyEmployeeHistoryToSchedules,
  removeCoveredFaltasFromHistory,
  resolveHourBankBalanceBetweenRecords,
  storageService,
} from './services/storageService';
import {
  auth,
  deleteUserAccountFromCloud,
  loadUserProfileFromFirestore,
  loadWorkspaceFromFirestore,
  mergeTwoEscalaProStates,
  saveUserProfileToFirestore,
  signOutFirebase,
  subscribeToFirebaseAuth,
  syncWorkspaceToFirestore,
  waitForFirebaseAuthReady,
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
  RefreshCw,
  Settings,
  UserPlus,
  Users,
  WifiOff,
} from 'lucide-react';

const NAV_ITEMS: { id: PageId; label: string; shortLabel: string; icon: React.FC<{ className?: string }> }[] = [
  { id: 'inicio', label: 'Início · Plantão Hoje', shortLabel: 'Início', icon: LayoutDashboard },
  { id: 'escala', label: 'Escala Mensal', shortLabel: 'Escala', icon: CalendarDays },
  { id: 'colaboradores', label: 'Colaboradores', shortLabel: 'Equipe', icon: Users },
  { id: 'banco_horas', label: 'Banco de Horas', shortLabel: 'Banco', icon: Clock },
  { id: 'importar', label: 'Importar / Exportar', shortLabel: 'Arquivos', icon: FileUp },
  { id: 'configuracoes', label: 'Configurações', shortLabel: 'Ajustes', icon: Settings },
];

export default function App() {
  const [showSplash, setShowSplash] = useState<boolean>(false);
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
  const [isAuthReady, setIsAuthReady] = useState<boolean>(false);
  const [resolvedProfileUid, setResolvedProfileUid] = useState<string | null>(null);
  const [isCloudHydrating, setIsCloudHydrating] = useState<boolean>(() =>
    Boolean(storageService.getActiveSessionAccount())
  );
  const [syncNoticeMsg, setSyncNoticeMsg] = useState<string | null>(null);
  const [isCheckingVerification, setIsCheckingVerification] = useState<boolean>(false);
  const syncTimeoutRef = useRef<number | null>(null);
  const isPushingRef = useRef<boolean>(false);
  const isHydratingRef = useRef<boolean>(false);
  const authFlowInProgressRef = useRef<boolean>(false);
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
      setResolvedProfileUid(account.uid);
      setIsCloudHydrating(false);
      return;
    }

    isHydratingRef.current = true;
    hydratedUidRef.current = account.uid;
    setIsCloudHydrating(true);
    setCloudSyncStatus('syncing');

    let finalAccountUid = account.uid;

    try {
      // Aguarda a inicialização do Firebase Auth antes de consultar o perfil na nuvem pelo UID
      let fbUser = auth.currentUser;
      if (!fbUser && account.authMode !== 'account-credentials') {
        fbUser = await waitForFirebaseAuthReady();
      }

      const effectiveUid =
        fbUser &&
        (fbUser.uid === account.uid ||
          (fbUser.email &&
            account.email &&
            fbUser.email.trim().toLowerCase() === account.email.trim().toLowerCase()))
          ? fbUser.uid
          : account.uid;

      finalAccountUid = effectiveUid;

      const effectiveAccount: UserAccount =
        effectiveUid !== account.uid
          ? {
              ...account,
              uid: effectiveUid,
              email: fbUser?.email || account.email,
              photoURL: fbUser?.photoURL || account.photoURL,
            }
          : account;

      const hasFirebaseAuthNow = Boolean(
        auth.currentUser && auth.currentUser.uid === effectiveUid
      );
      if (hasFirebaseAuthNow) {
        hydratedFirestoreUidRef.current = effectiveUid;
      }

      // Inspeciona cache local existente sem apagar nada
      const existingDirectLocal = storageService.peekLocalStateForUser(effectiveUid);
      const legacyLocalForOldUid =
        effectiveUid !== account.uid
          ? storageService.peekLocalStateForUser(account.uid)
          : null;
      const orphaned = storageService.findOrphanedLocalWorkspace(effectiveUid);

      let localUserState =
        existingDirectLocal ||
        legacyLocalForOldUid ||
        storageService.loadStateForUser(effectiveAccount);

      const localHasCompletedProfile =
        hasCompletedManagerProfile(localUserState.manager, localUserState.units) ||
        localUserState.employees.length > 0;

      if (!localHasCompletedProfile && orphaned) {
        localUserState = orphaned.state;
      } else if (orphaned && orphaned.state.employees.length > 0) {
        localUserState = mergeTwoEscalaProStates(localUserState, orphaned.state);
      }

      // Consulta o perfil na nuvem (/users/{uid}) e o workspace completo (/workspaces/{uid} + espelho) pelo UID
      const [cloudProfile, remoteWorkspace] = await Promise.all([
        hasFirebaseAuthNow ? loadUserProfileFromFirestore(effectiveUid) : Promise.resolve(null),
        loadWorkspaceFromFirestore(effectiveUid, effectiveAccount.email),
      ]);

      const remoteWorkspaceHasProfile = Boolean(
        remoteWorkspace &&
          (hasCompletedManagerProfile(remoteWorkspace.manager, remoteWorkspace.units) ||
            remoteWorkspace.employees.length > 0)
      );
      const cloudProfileExists = Boolean(cloudProfile?.exists || remoteWorkspaceHasProfile);

      if (cloudProfileExists) {
        // Monta o estado autoritativo vindo da nuvem (combinando /users/{uid} e /workspaces/{uid})
        let remoteState: EscalaProState;
        if (remoteWorkspace) {
          const cloudMgr = cloudProfile?.exists ? cloudProfile.manager : undefined;
          const cloudUnits =
            cloudProfile?.exists && cloudProfile.units.length > 0 ? cloudProfile.units : [];
          remoteState = deduplicateEscalaProState({
            ...remoteWorkspace,
            manager: {
              ...remoteWorkspace.manager,
              name: remoteWorkspace.manager.name || cloudMgr?.name || effectiveAccount.name || '',
              hospitalName:
                remoteWorkspace.manager.hospitalName ||
                cloudMgr?.hospitalName ||
                effectiveAccount.hospitalName ||
                '',
              role: remoteWorkspace.manager.role || cloudMgr?.role || effectiveAccount.role || '',
              sectorName:
                remoteWorkspace.manager.sectorName ||
                cloudMgr?.sectorName ||
                effectiveAccount.sectorName ||
                '',
              avatarBase64:
                remoteWorkspace.manager.avatarBase64 || localUserState.manager.avatarBase64 || '',
              onboardingCompleted: true,
            },
            units: remoteWorkspace.units.length > 0 ? remoteWorkspace.units : cloudUnits,
          });
        } else {
          remoteState = deduplicateEscalaProState({
            ...localUserState,
            manager: {
              ...cloudProfile!.manager,
              avatarBase64: localUserState.manager.avatarBase64 || '',
              onboardingCompleted: true,
            },
            units:
              cloudProfile!.units.length > 0 ? cloudProfile!.units : localUserState.units,
            lastUpdated: cloudProfile!.updatedAt || new Date().toISOString(),
          });
        }

        const rawLocalTime = new Date(localUserState.lastUpdated || 0).getTime();
        const rawRemoteTime = new Date(remoteState.lastUpdated || 0).getTime();
        const localTime = Number.isFinite(rawLocalTime) ? rawLocalTime : 0;
        const remoteTime = Number.isFinite(rawRemoteTime) ? rawRemoteTime : 0;
        const localEmpCount = localUserState.employees.length;
        const remoteEmpCount = remoteState.employees.length;
        const localProfileReady = hasCompletedManagerProfile(
          localUserState.manager,
          localUserState.units
        );

        let baseWinner: EscalaProState;
        let losingSide: EscalaProState;

        if (!localProfileReady && localEmpCount === 0) {
          // Aparelho novo / cache vazio: perfil da nuvem sempre prevalece
          baseWinner = remoteState;
          losingSide = localUserState;
        } else if (localEmpCount === 0 && remoteEmpCount > 0) {
          baseWinner = remoteState;
          losingSide = localUserState;
        } else if (remoteEmpCount === 0 && localEmpCount > 0) {
          baseWinner = mergeTwoEscalaProStates(remoteState, localUserState);
          losingSide = remoteState;
        } else if (remoteTime >= localTime) {
          baseWinner = remoteState;
          losingSide = localUserState;
        } else {
          baseWinner = localUserState;
          losingSide = remoteState;
        }

        const { state: preservedState, preservedAny } = preserveHourBankFromSibling(
          baseWinner,
          losingSide
        );

        const finalState = deduplicateEscalaProState({
          ...preservedState,
          manager: {
            ...preservedState.manager,
            name: preservedState.manager.name || remoteState.manager.name,
            hospitalName:
              preservedState.manager.hospitalName || remoteState.manager.hospitalName,
            role: preservedState.manager.role || remoteState.manager.role,
            sectorName: preservedState.manager.sectorName || remoteState.manager.sectorName,
            avatarBase64:
              preservedState.manager.avatarBase64 || localUserState.manager.avatarBase64 || '',
            onboardingCompleted: true,
          },
          units:
            preservedState.units.length > 0 ? preservedState.units : remoteState.units,
        });

        // Marca versão sincronizada para impedir push redundante gerado pela própria hidratação
        syncedVersionRef.current = mutationVersionRef.current;
        storageService.saveStateForUser(effectiveUid, finalState);
        setState(finalState);

        const mergedAccount: UserAccount = {
          ...effectiveAccount,
          emailVerified: true,
          name: finalState.manager.name || effectiveAccount.name,
          hospitalName: finalState.manager.hospitalName || effectiveAccount.hospitalName,
          sectorName: finalState.manager.sectorName || effectiveAccount.sectorName,
          role: finalState.manager.role || effectiveAccount.role,
          units: finalState.units.length > 0 ? finalState.units : effectiveAccount.units,
        };
        storageService.saveRegisteredAccountMetadata(mergedAccount);
        storageService.setActiveSessionAccount(mergedAccount);
        setCurrentUser(mergedAccount);

        const needsProfileBackfill = Boolean(
          hasFirebaseAuthNow && (!cloudProfile || cloudProfile.source !== 'users')
        );
        const shouldPushUp =
          forceManualSync ||
          preservedAny ||
          (localProfileReady && localTime > remoteTime) ||
          (remoteEmpCount === 0 && localEmpCount > 0) ||
          needsProfileBackfill;

        if (shouldPushUp) {
          if (hasFirebaseAuthNow) {
            await saveUserProfileToFirestore(
              mergedAccount.uid,
              finalState.manager,
              finalState.units,
              mergedAccount.email
            ).catch((err) => {
              console.warn('Aviso ao atualizar perfil na nuvem durante hidratação:', err);
            });
          }
          await syncWorkspaceToFirestore(
            mergedAccount.uid,
            finalState,
            mergedAccount.email,
            mergedAccount
          );
        }
        setCloudSyncStatus('synced');
      } else {
        // Perfil não existe ainda na nuvem: verifica se existe perfil local neste aparelho para migrar (sem apagar nada)
        const hasLocalProfileToMigrate =
          hasCompletedManagerProfile(localUserState.manager, localUserState.units) ||
          localUserState.employees.length > 0 ||
          hasCompletedManagerProfile(
            {
              name: effectiveAccount.name,
              hospitalName: effectiveAccount.hospitalName,
              role: effectiveAccount.role,
              sectorName: effectiveAccount.sectorName,
              onboardingCompleted: false,
            },
            effectiveAccount.units
          );

        if (hasLocalProfileToMigrate) {
          const migratedState = deduplicateEscalaProState({
            ...localUserState,
            manager: {
              ...localUserState.manager,
              name: localUserState.manager.name || effectiveAccount.name || '',
              hospitalName:
                localUserState.manager.hospitalName || effectiveAccount.hospitalName || '',
              role: localUserState.manager.role || effectiveAccount.role || '',
              sectorName: localUserState.manager.sectorName || effectiveAccount.sectorName || '',
              onboardingCompleted: true,
            },
            units:
              localUserState.units.length > 0
                ? localUserState.units
                : effectiveAccount.units || [],
            lastUpdated:
              localUserState.lastUpdated &&
              new Date(localUserState.lastUpdated).getTime() > 0
                ? localUserState.lastUpdated
                : new Date().toISOString(),
          });

          const migratedAccount: UserAccount = {
            ...effectiveAccount,
            emailVerified: true,
            name: migratedState.manager.name || effectiveAccount.name,
            hospitalName: migratedState.manager.hospitalName || effectiveAccount.hospitalName,
            sectorName: migratedState.manager.sectorName || effectiveAccount.sectorName,
            role: migratedState.manager.role || effectiveAccount.role,
            units: migratedState.units.length > 0 ? migratedState.units : effectiveAccount.units,
          };

          syncedVersionRef.current = mutationVersionRef.current;
          storageService.saveStateForUser(effectiveUid, migratedState);
          storageService.saveRegisteredAccountMetadata(migratedAccount);
          storageService.setActiveSessionAccount(migratedAccount);
          setState(migratedState);
          setCurrentUser(migratedAccount);

          let pushedProfile = false;
          if (hasFirebaseAuthNow) {
            pushedProfile = await saveUserProfileToFirestore(
              migratedAccount.uid,
              migratedState.manager,
              migratedState.units,
              migratedAccount.email
            ).catch((err) => {
              console.warn('Aviso ao migrar perfil local para a nuvem:', err);
              return false;
            });
          }
          const pushedWorkspace = await syncWorkspaceToFirestore(
            migratedAccount.uid,
            migratedState,
            migratedAccount.email,
            migratedAccount
          );
          setCloudSyncStatus(pushedProfile || pushedWorkspace ? 'synced' : 'idle');
        } else {
          // Confirmado que não existe perfil na nuvem nem localmente: permite exibir a tela de configuração inicial
          syncedVersionRef.current = mutationVersionRef.current;
          setState(localUserState);
          setCurrentUser(effectiveAccount);
          setCloudSyncStatus('idle');
        }
      }
    } catch (err) {
      console.error('Aviso na sincronização com a nuvem:', err);
      setCloudSyncStatus('idle');
    } finally {
      isHydratingRef.current = false;
      setResolvedProfileUid(finalAccountUid);
      setIsCloudHydrating(false);
    }
  };

  // Escuta autenticação Firebase (Google ou E-mail/Senha) em qualquer dispositivo e aguarda auth pronto antes de decidir onboarding
  useEffect(() => {
    const unsubscribe = subscribeToFirebaseAuth(async (fbUser) => {
      setIsAuthReady(true);

      // Enquanto AuthScreen está conduzindo login/cadastro, evita corrida de estado
      if (authFlowInProgressRef.current) {
        return;
      }

      const activeAcc = storageService.getActiveSessionAccount();

      if (!fbUser) {
        // Caso exista sessão local legada (sem Firebase Auth), hidrata normalmente;
        // caso contrário, aguarda o usuário autenticar na AuthScreen
        if (activeAcc && activeAcc.authMode === 'account-credentials') {
          if (hydratedUidRef.current !== activeAcc.uid) {
            await hydrateCloudAccount(activeAcc);
          } else {
            setResolvedProfileUid(activeAcc.uid);
            setIsCloudHydrating(false);
          }
        } else if (activeAcc) {
          // Sessão antiga em cache sem autenticação Firebase ativa: limpa para exigir login real
          storageService.setActiveSessionAccount(null);
          setCurrentUser(null);
          setResolvedProfileUid(null);
          setIsCloudHydrating(false);
        } else {
          setIsCloudHydrating(false);
        }
        return;
      }

      const fbEmailClean = (fbUser.email || '').trim().toLowerCase();
      const activeEmailClean = (activeAcc?.email || '').trim().toLowerCase();

      // Só mantém sessão local legada se for de OUTRO e-mail; se for o mesmo e-mail, unifica na conta Firebase
      if (
        activeAcc &&
        activeAcc.authMode === 'account-credentials' &&
        activeAcc.uid.startsWith('usr_') &&
        activeEmailClean !== fbEmailClean
      ) {
        if (hydratedUidRef.current !== activeAcc.uid) {
          await hydrateCloudAccount(activeAcc);
        }
        return;
      }

      if (!activeAcc || activeAcc.uid === fbUser.uid || activeEmailClean === fbEmailClean) {
        const isGoogle = fbUser.providerData.some((p) => p.providerId === 'google.com');
        const savedMeta = storageService
          .listRegisteredAccounts()
          .find(
            (a) =>
              a.uid === fbUser.uid ||
              (fbEmailClean && a.email.trim().toLowerCase() === fbEmailClean)
          );
        const fbAcc: UserAccount = {
          uid: fbUser.uid,
          name: activeAcc?.name || savedMeta?.name || fbUser.displayName || '',
          email: fbUser.email || activeAcc?.email || savedMeta?.email || '',
          photoURL: fbUser.photoURL || undefined,
          authMode: isGoogle ? 'firebase-google' : 'firebase-email',
          emailVerified: true,
          hospitalName: activeAcc?.hospitalName || savedMeta?.hospitalName || '',
          sectorName: activeAcc?.sectorName || savedMeta?.sectorName || '',
          role: activeAcc?.role || savedMeta?.role || '',
          units:
            activeAcc?.units && activeAcc.units.length > 0
              ? activeAcc.units
              : savedMeta?.units || [],
          createdAt: activeAcc?.createdAt || savedMeta?.createdAt || new Date().toISOString(),
        };

        // Migra cache local de conta antiga (usr_...) para o UID Firebase sem apagar nada
        if (activeAcc && activeAcc.uid !== fbUser.uid && activeAcc.uid.startsWith('usr_')) {
          const oldState = storageService.peekLocalStateForUser(activeAcc.uid);
          if (oldState && !storageService.peekLocalStateForUser(fbUser.uid)) {
            storageService.saveStateForUser(fbUser.uid, oldState);
          }
        }

        storageService.saveRegisteredAccountMetadata(fbAcc);
        storageService.setActiveSessionAccount(fbAcc);

        if (hydratedFirestoreUidRef.current !== fbUser.uid) {
          setIsCloudHydrating(true);
          setCurrentUser(fbAcc);
          await hydrateCloudAccount(fbAcc);
        } else {
          setCurrentUser(fbAcc);
          setResolvedProfileUid(fbUser.uid);
          setIsCloudHydrating(false);
        }
      }
    });
    return () => unsubscribe();
  }, []);

  // Salva automaticamente no cache local de apoio e sincroniza com a nuvem após alterações reais do usuário
  useEffect(() => {
    if (!currentUser) return;

    const hasRealDataToCache =
      state.manager.onboardingCompleted ||
      state.employees.length > 0 ||
      hasCompletedManagerProfile(state.manager, state.units);

    if (hasRealDataToCache && (!isHydratingRef.current || resolvedProfileUid === currentUser.uid)) {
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
      storageService.setActiveSessionAccount(updatedAccMeta);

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
    }
  }, [state, currentUser, resolvedProfileUid]);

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
    setIsAuthReady(true);
    setResolvedProfileUid(null);
    setIsCloudHydrating(true);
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
      setResolvedProfileUid(account.uid);
      setIsCloudHydrating(false);
      await saveUserProfileToFirestore(
        account.uid,
        customizedDemo.manager,
        customizedDemo.units,
        account.email
      ).catch(() => {});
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
    setResolvedProfileUid(null);
    setIsCloudHydrating(false);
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
    setResolvedProfileUid(null);
    setIsCloudHydrating(false);

    await deleteUserAccountFromCloud(uidToDelete, emailToDelete);
    const blankState = storageService.deleteUserAccountCompletely(uidToDelete, emailToDelete);
    setState(blankState);
    setCurrentUser(null);
    setCloudSyncStatus('idle');
  };

  // Conclusão do Onboarding: grava imediatamente o perfil na nuvem (/users/{uid} + /workspaces/{uid}) e mantém cache local de apoio
  const handleCompleteOnboarding = (manager: ManagerProfile, units: HospitalUnit[]) => {
    const nowIso = new Date().toISOString();
    const completedManager: ManagerProfile = {
      ...manager,
      onboardingCompleted: true,
    };

    const nextState = deduplicateEscalaProState({
      ...latestStateRef.current,
      manager: completedManager,
      units,
      lastUpdated: nowIso,
    });

    commitUserMutation(() => nextState);
    const targetVersion = mutationVersionRef.current;

    if (currentUser) {
      if (syncTimeoutRef.current) {
        window.clearTimeout(syncTimeoutRef.current);
        syncTimeoutRef.current = null;
      }
      const updatedAccount: UserAccount = {
        ...currentUser,
        emailVerified: true,
        name: completedManager.name || currentUser.name,
        hospitalName: completedManager.hospitalName || currentUser.hospitalName,
        sectorName: completedManager.sectorName || currentUser.sectorName,
        role: completedManager.role || currentUser.role,
        units: nextState.units,
      };
      storageService.saveStateForUser(updatedAccount.uid, nextState);
      storageService.saveRegisteredAccountMetadata(updatedAccount);
      storageService.setActiveSessionAccount(updatedAccount);
      setCurrentUser(updatedAccount);
      setResolvedProfileUid(updatedAccount.uid);

      setCloudSyncStatus('syncing');
      Promise.all([
        saveUserProfileToFirestore(
          updatedAccount.uid,
          completedManager,
          nextState.units,
          updatedAccount.email
        ),
        syncWorkspaceToFirestore(
          updatedAccount.uid,
          nextState,
          updatedAccount.email,
          updatedAccount
        ),
      ])
        .then(([profileOk, wsOk]) => {
          if (profileOk || wsOk) {
            syncedVersionRef.current = Math.max(syncedVersionRef.current, targetVersion);
          }
          setCloudSyncStatus(profileOk || wsOk ? 'synced' : 'idle');
        })
        .catch((err) => {
          console.error('Erro ao salvar perfil inicial na nuvem:', err);
          setCloudSyncStatus('idle');
        });
    }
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

      const nextUnits = newUnitToCreate
        ? prev.units.some((u) => u.id === newUnitToCreate.id)
          ? prev.units.map((u) => (u.id === newUnitToCreate.id ? newUnitToCreate : u))
          : [...prev.units, newUnitToCreate]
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

  const handleUpdateManagerAndUnits = async (
    manager: ManagerProfile,
    units: HospitalUnit[]
  ): Promise<boolean> => {
    if (!accessContext.canManageSettings) {
      verifyBackendPermission('MANAGE_SETTINGS');
      notifyPermissionDenied(
        'Apenas o perfil ADMINISTRADOR pode alterar os setores globais e configurações da instituição.'
      );
      return false;
    }
    verifyBackendPermission('MANAGE_SETTINGS');

    const prev = latestStateRef.current;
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

    const nextManager: ManagerProfile = {
      ...manager,
      onboardingCompleted: true,
    };

    const nextState = deduplicateEscalaProState({
      ...prev,
      manager: nextManager,
      units,
      employees: remappedEmployees,
      auditLogs: nextLogs,
      lastUpdated: new Date().toISOString(),
    });

    commitUserMutation(() => nextState);
    const targetVersion = mutationVersionRef.current;

    if (!currentUser) {
      return false;
    }

    if (syncTimeoutRef.current) {
      window.clearTimeout(syncTimeoutRef.current);
      syncTimeoutRef.current = null;
    }

    const updatedAccount: UserAccount = {
      ...currentUser,
      emailVerified: true,
      name: nextManager.name || currentUser.name,
      hospitalName: nextManager.hospitalName || currentUser.hospitalName,
      sectorName: nextManager.sectorName || currentUser.sectorName,
      role: nextManager.role || currentUser.role,
      units: nextState.units,
    };

    storageService.saveStateForUser(updatedAccount.uid, nextState);
    storageService.saveRegisteredAccountMetadata(updatedAccount);
    storageService.setActiveSessionAccount(updatedAccount);
    setCurrentUser(updatedAccount);

    setCloudSyncStatus('syncing');
    try {
      const [profileSaved, workspaceSaved] = await Promise.all([
        saveUserProfileToFirestore(
          updatedAccount.uid,
          nextManager,
          nextState.units,
          updatedAccount.email
        ),
        syncWorkspaceToFirestore(
          updatedAccount.uid,
          nextState,
          updatedAccount.email,
          updatedAccount
        ),
      ]);
      const ok = Boolean(profileSaved || workspaceSaved);
      if (ok) {
        syncedVersionRef.current = Math.max(syncedVersionRef.current, targetVersion);
      }
      setCloudSyncStatus(ok ? 'synced' : 'idle');
      return ok;
    } catch (err) {
      console.error('Erro ao salvar alterações de perfil na nuvem:', err);
      setCloudSyncStatus('idle');
      return false;
    }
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

  // Aguarda inicialização do Firebase Auth antes de decidir entre AuthScreen, Onboarding ou App
  if (!isAuthReady && !currentUser) {
    return (
      <div className="min-h-screen bg-[#f8fafc] text-slate-900 flex flex-col items-center justify-center p-6 text-center">
        <div className="bg-white border border-slate-200 shadow-sm rounded-3xl p-7 max-w-sm w-full flex flex-col items-center">
          <Logo size={52} />
          <p className="mt-4 text-sm font-bold text-slate-900 tracking-tight">
            Verificando sua conta...
          </p>
          <p className="mt-1 text-xs text-slate-500">
            Conectando com segurança à nuvem
          </p>
        </div>
      </div>
    );
  }

  if (!currentUser) {
    return (
      <AuthScreen
        onAuthenticated={handleUserAuthenticated}
        onAuthFlowChange={(inProgress) => {
          authFlowInProgressRef.current = inProgress;
        }}
      />
    );
  }

  // Nunca exibe o Onboarding antes do Firebase Auth estar pronto e do perfil na nuvem ter sido consultado para este UID
  const isWaitingCloudProfile =
    !isAuthReady ||
    isCloudHydrating ||
    resolvedProfileUid !== currentUser.uid;

  if (isWaitingCloudProfile && !state.manager.onboardingCompleted) {
    return (
      <div className="min-h-screen bg-[#f8fafc] text-slate-900 flex flex-col items-center justify-center p-6 text-center">
        <div className="bg-white border border-slate-200 shadow-sm rounded-3xl p-7 max-w-sm w-full flex flex-col items-center">
          <Logo size={52} />
          <p className="mt-4 text-sm font-bold text-slate-900 tracking-tight">
            Sincronizando sua conta...
          </p>
          <p className="mt-1 text-xs text-slate-500">
            Carregando seu perfil, unidades, colaboradores e escalas da nuvem
          </p>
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

  return (
    <div className="min-h-screen w-full max-w-full overflow-x-clip bg-slate-50 text-slate-900 antialiased flex flex-col md:flex-row">
      {/* MENU LATERAL FIXO À ESQUERDA (DESKTOP >= 768px) */}
      <aside className="no-print hidden md:flex md:w-52 xl:w-56 md:flex-col md:fixed md:inset-y-0 bg-[#0C3A3E] text-white border-r border-[#0C3A3E] z-30">
        <div className="p-4 flex items-center gap-3 border-b border-white/10">
          <Logo size={34} />
          <div className="min-w-0">
            <span className="text-base font-semibold tracking-tight text-white block truncate">
              Escala<span className="text-[#A9CED0]">Pro</span>
            </span>
            <span className="text-xs text-white/60 block truncate">
              {state.manager.sectorName || 'Gestão'} Hospitalar
            </span>
          </div>
        </div>

        <nav className="flex-1 p-3 space-y-1 overflow-y-auto">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const isActive = navContext.activePage === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => updateNav({ activePage: item.id })}
                className={`w-full flex items-center gap-2.5 px-3 py-2.5 rounded-lg text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                  isActive
                    ? 'bg-[#147A7C] text-white font-semibold'
                    : 'text-white/70 hover:bg-white/10 hover:text-white'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                <span className="truncate">{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="p-3.5 border-t border-white/10 space-y-2">
          {!isInstalled && isInstallable && (
            <button
              type="button"
              onClick={installApp}
              className="w-full flex items-center justify-center gap-2 px-3 py-2 rounded-lg bg-white/10 hover:bg-white/20 text-white border border-slate-700 text-xs font-medium cursor-pointer"
            >
              <Download className="w-3.5 h-3.5 text-[#A9CED0] shrink-0" />
              <span className="truncate">Instalar App</span>
            </button>
          )}

          {/* Conta Conectada & Botão Trocar de Usuário */}
          <div className="pt-1 flex items-center justify-between gap-2">
            <div className="min-w-0">
              <p className="text-xs font-semibold text-white truncate">
                {state.manager.name || currentUser.name}
              </p>
              <p className="text-[11px] text-white/60 truncate flex items-center gap-1">
                <Cloud className="w-3 h-3 shrink-0 text-[#A9CED0]" />
                <span className="truncate">{currentUser.email}</span>
              </p>
            </div>
            <button
              type="button"
              onClick={handleLogout}
              title="Trocar de Usuário / Sair"
              className="p-2 rounded-lg bg-white/10 hover:bg-white/20 text-white/70 hover:text-white transition-colors cursor-pointer shrink-0"
            >
              <LogOut className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </aside>

      {/* ÁREA PRINCIPAL (Desktop com margem esquerda sincronizada ao menu lateral) */}
      <div className="flex-1 min-w-0 w-full max-w-full md:pl-52 xl:pl-56 flex flex-col min-h-screen overflow-x-clip">
        {/* TOP BAR CONTEXTUAL LIMPA (Sem botão global + Colaborador) */}
        <header className="no-print sticky top-0 z-20 bg-white/95 backdrop-blur-md border-b border-slate-200 pt-safe w-full max-w-full">
          <div className="px-3.5 sm:px-4 md:px-6 h-14 flex items-center justify-between gap-2 sm:gap-3 w-full max-w-full">
            {/* Identificação simples do Hospital e Setor */}
            <div className="flex items-center gap-2.5 min-w-0 flex-1">
              <div className="md:hidden shrink-0">
                <Logo size={28} />
              </div>
              <div className="hidden md:flex w-8 h-8 rounded-lg bg-slate-100 border border-slate-200 items-center justify-center text-slate-700 shrink-0">
                <Building2 className="w-4 h-4" />
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-semibold tracking-tight text-slate-900 truncate">
                    {state.manager.hospitalName || 'Hospital / Instituição de Saúde'}
                  </span>
                  <span className="hidden sm:inline text-xs text-slate-400">·</span>
                  <span className="hidden sm:inline text-xs font-medium text-teal-700 truncate">
                    {state.manager.sectorName || 'Geral'}
                  </span>
                </div>
                <p className="text-xs text-slate-500 truncate leading-tight">
                  {state.manager.name || currentUser.name}
                  {state.manager.role ? ` · ${state.manager.role}` : ''}
                </p>
              </div>
            </div>

            {/* Status / Sincronização discreta à direita */}
            <div className="flex items-center gap-2 shrink-0">
              {!isOnline && (
                <span className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 bg-amber-50 border border-amber-200 text-xs font-semibold text-amber-700">
                  <WifiOff className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">Offline</span>
                </span>
              )}

              <button
                type="button"
                onClick={handleManualCloudSync}
                disabled={isCheckingVerification}
                title="Sincronizar dados"
                className="inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg bg-white border border-slate-300 text-slate-700 hover:bg-slate-50 text-xs font-medium transition-colors cursor-pointer disabled:opacity-60 shrink-0"
              >
                <RefreshCw
                  className={`w-3.5 h-3.5 text-slate-500 ${
                    isCheckingVerification ? 'animate-spin text-teal-700' : ''
                  }`}
                />
                <span className="hidden sm:inline">Sincronizar</span>
              </button>
            </div>
          </div>
        </header>

        {/* CONTEÚDO DA TELA ATIVA */}
        <main
          className={`flex-1 min-w-0 w-full mx-auto overflow-x-clip ${
            navContext.activePage === 'escala'
              ? 'p-2 sm:p-3 md:px-2.5 md:py-3 pb-24 md:pb-4 max-w-none space-y-3'
              : 'p-3.5 sm:p-4 md:p-6 pb-24 md:pb-10 max-w-[1440px] space-y-5'
          }`}
        >
          {syncNoticeMsg && (
            <div className="no-print p-3 rounded-xl bg-white border border-slate-200 text-slate-800 text-xs font-medium flex items-center gap-2 shadow-xs">
              <CheckCircle2 className="w-4 h-4 text-teal-700 shrink-0" />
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

      {/* BARRA DE NAVEGAÇÃO INFERIOR FIXA (6 ABAS DIRETAS NO MOBILE < 768px) */}
      <nav className="no-print md:hidden fixed bottom-0 left-0 right-0 z-30 bg-white/95 backdrop-blur-md border-t border-slate-200 pb-safe">
        <div className="grid grid-cols-6 items-center h-15">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const isActive = navContext.activePage === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => updateNav({ activePage: item.id })}
                className={`flex flex-col items-center justify-center h-full min-h-[44px] transition-colors cursor-pointer ${
                  isActive ? 'text-teal-700 font-semibold' : 'text-slate-500 hover:text-slate-900 font-medium'
                }`}
              >
                <Icon className="w-4 h-4" />
                <span className="text-[10px] tracking-tight mt-1 whitespace-nowrap">
                  {item.shortLabel}
                </span>
              </button>
            );
          })}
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
